#!/usr/bin/env python3
"""Apply scripts/signal-patch.json onto the publisher's Signal bytes and put the result in src/app.

This is the whole Haituo patch layer: every line we add to a file Signal ships is recorded here as an
operation with the anchor it sits on. Two modes:

  python scripts/signal-patch.py --asar <path/to/app.asar> --verify   # is src/app exactly this?
  python scripts/signal-patch.py --asar <path/to/app.asar> --apply    # rewrite those files

Both modes fail closed. An anchor that does not match exactly once in the official bytes stops the build,
because the alternative is shipping a patch silently dropped into the wrong function. That is what makes
a Signal version bump safe: the day upstream moves a site, the build says so instead of producing an app
that lost a feature.
"""
import argparse
import hashlib
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(ROOT, "..", "src", "app")
sys.path.insert(0, ROOT)
import signal_anchor as anchor  # noqa: E402  (same directory, shipped together)

WS = re.compile(rb"[\x09\x0a\x0c\x0d\x20]+")


def read_manifest():
    return json.load(open(os.path.join(ROOT, "signal-upstream.json"), encoding="utf-8"))


def asar_entries(path, manifest):
    """(path -> bytes) for the packed files of a verified app.asar, refusing a mismatched archive."""
    with open(path, "rb") as fh:
        if int.from_bytes(fh.read(4), "little") != 4:
            raise SystemExit("not an asar archive: %s" % path)
        fh.seek(4)
        size = int.from_bytes(fh.read(4), "little")
        fh.seek(8)
        blob = fh.read(size)
    if int.from_bytes(blob[0:4], "little") != size - 4:
        raise SystemExit("asar header pickle length disagrees with outer size")
    str_len = int.from_bytes(blob[4:8], "little")
    header = json.loads(blob[8:8 + str_len].decode("utf-8"))
    base = 8 + size
    archive = open(path, "rb").read()
    if hashlib.sha256(archive).hexdigest() != manifest["appAsar"]["sha256"]:
        raise SystemExit("app.asar digest mismatch, refusing to patch an unverified archive")

    out = {}

    def walk(node, prefix):
        for name, meta in (node.get("files") or {}).items():
            path_name = prefix + "/" + name if prefix else name
            if "files" in meta:
                walk(meta, path_name)
            elif not meta.get("unpacked"):
                start = base + int(meta["offset"])
                data = archive[start:start + int(meta["size"])]
                want = manifest["entries"].get(path_name, [None, None])[1]
                if want and hashlib.sha256(data).hexdigest() != want:
                    raise SystemExit("entry %s is not the bytes the manifest recorded" % path_name)
                out[path_name] = data

    walk(header, "")
    return out


def strip(text):
    return WS.sub(b"", text).decode("utf-8", "replace")


def apply_ops(name, upstream_text, ops, text_for_search):
    """Run the ops for one file in order, keeping byte offsets valid as the text grows."""
    data = upstream_text
    for op in ops:
        kind = op["op"]
        if kind == "append":
            data = data.rstrip("\n") + "\n" + op["code"].rstrip("\n") + "\n"
            continue
        if kind == "replace":
            count = data.count(op["find"])
            if count != 1:
                raise SystemExit("%s: replace %s finds %d copies of its text, expected exactly 1"
                                 % (name, op["id"], count))
            data = data.replace(op["find"], op["replace"], 1)
            continue
        if kind not in ("insert", "substitute"):
            raise SystemExit("%s: unknown op %r in %s" % (name, kind, op["id"]))
        try:
            start, end = anchor.find_unique(text_for_search(data), op["anchor"])
        except anchor.AnchorError as error:
            raise SystemExit("%s: %s (%s) -> %s" % (name, op["id"], kind, error))
        if kind == "insert":
            at = end if op.get("side", "after") == "after" else start
            data = data[:at] + op["code"] + data[at:]
        else:
            data = data[:start] + op["code"] + data[end:]
    return data


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--asar", required=True)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if args.verify == args.apply:
        raise SystemExit("pass exactly one of --verify or --apply")
    if not args.asar.endswith("app.asar"):
        raise SystemExit("--asar must point at app.asar itself")
    manifest = read_manifest()
    patch = json.load(open(os.path.join(ROOT, "signal-patch.json"), encoding="utf-8"))
    if patch["signalVersion"] != manifest["signalVersion"]:
        raise SystemExit("signal-patch.json is for %s but the manifest says %s"
                         % (patch["signalVersion"], manifest["signalVersion"]))
    upstream = asar_entries(args.asar, manifest)
    by_file = {}
    for op in patch["ops"]:
        by_file.setdefault(op["file"], []).append(op)

    built = {}
    for name, ops in by_file.items():
        if name not in upstream:
            raise SystemExit("signal-patch.json patches %s, which the official bundle does not ship" % name)
        source = upstream[name].decode("utf-8")
        # Anchors are written against the whitespace-free minified text, so offsets are resolved there
        # and mapped back by rebuilding the file from the patched minified text each time.
        built[name] = apply_ops(name, strip(upstream[name].encode("utf-8")), ops,
                                lambda data: strip(data.encode("utf-8")))
        built[name] = built[name] if name.endswith(".js") else built[name]
        print("built %-34s %9d bytes from %d ops" % (name, len(built[name]), len(ops)))

    problems = []
    for name, data in sorted(built.items()):
        local = os.path.join(APP, *name.split("/"))
        mine = open(local, encoding="utf-8").read() if os.path.exists(local) else None
        if mine == data:
            print("match   %s" % name)
            continue
        where = next((i for i in range(min(len(mine or ""), len(data))) if (mine or "")[i] != data[i]),
                     min(len(mine or ""), len(data)))
        problems.append((name, len(mine or ""), len(data), where,
                         (mine or "")[max(0, where - 60):where + 60], data[max(0, where - 60):where + 60]))
    if problems:
        for name, ours, theirs, where, ours_context, theirs_context in problems:
            print("DIFFERS %s: src/app has %d bytes, patch layer produces %d, first difference at %d"
                  % (name, ours, theirs, where))
            print("    src/app : %r" % ours_context)
            print("    patched : %r" % theirs_context)
        if args.verify:
            raise SystemExit("src/app is not the patch layer applied to Signal %s" % manifest["signalVersion"])
    if args.apply:
        for name, data in built.items():
            local = os.path.join(APP, *name.split("/"))
            with open(local, "wb") as fh:
                fh.write(data.encode("utf-8"))
            print("wrote %s" % local)
        print("applied %d ops across %d files" % (len(patch["ops"]), len(built)))
    elif problems:
        raise SystemExit("dry run found differences, pass --apply to write them")
    else:
        print("everything matches; nothing written")


if __name__ == "__main__":
    main()
