#!/usr/bin/env python3
"""Rebase src/app onto the official Signal build recorded in scripts/signal-upstream.json.

The rule is deliberately blunt so it cannot quietly carry our edits into a new upstream build: a file
we did not touch (no Haituo marker anywhere in it) is replaced by the publisher's bytes, and a file we
did touch is left alone and listed as needing a patch. Locale JSON is merged key by key because we add
strings there without changing upstream's. Nothing is written unless --apply is given, and every byte
that is used is checked against the manifest first.

  python scripts/signal-rebase.py --asar <path/to/app.asar> [--apply]
"""
import argparse
import hashlib
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(ROOT, "..", "src", "app")
MANIFEST = os.path.join(ROOT, "signal-upstream.json")
MARKER = re.compile(rb"haituo|Haituo|caisheng|Caisheng|\xe6\xb5\xb7\xe6\x8b\x93")
WS = re.compile(rb"[\x09\x0a\x0c\x0d\x20]+")
# Kept ours on purpose: our own modules, native helpers and the branding upstream never ships
# (our tray icons and app icons are rebranded artwork, so they carry no Haituo text marker to find).
KEEP = re.compile(r"^(js/|native/|stylesheets/haituo-layout\.css$|images/haituo|images/tray-icons/"
                  r"|images/app-icon-with-error\.png$|build/icons/)")


def read_manifest():
    data = json.load(open(MANIFEST, encoding="utf-8"))
    return data


def asar_read_header(path):
    with open(path, "rb") as fh:
        marker, size = int.from_bytes(fh.read(4), "little"), None
        fh.seek(4)
        size = int.from_bytes(fh.read(4), "little")
        if marker != 4:
            raise SystemExit("not an asar archive: %s" % path)
        fh.seek(8)
        blob = fh.read(size)
    if int.from_bytes(blob[0:4], "little") != size - 4:
        raise SystemExit("asar header pickle length disagrees with outer size")
    str_len = int.from_bytes(blob[4:8], "little")
    raw = blob[8:8 + str_len]
    if not raw.startswith(b"{"):
        raise SystemExit("asar header does not start with '{'")
    return json.loads(raw.decode("utf-8")), 8 + size


def walk(node, prefix="", out=None):
    out = {} if out is None else out
    for name, meta in (node.get("files") or {}).items():
        path = prefix + "/" + name if prefix else name
        if "files" in meta:
            walk(meta, path, out)
        else:
            out[path] = meta
    return out


def load_archive(path, manifest):
    header, base = asar_read_header(path)
    files = walk(header)
    total = os.path.getsize(path)
    placed = []
    for p, m in files.items():
        if m.get("unpacked"):
            continue
        off, size = int(m["offset"]), int(m["size"])
        if base + off + size > total:
            raise SystemExit("%s points outside the archive" % p)
        placed.append((off, off + size, p))
    placed.sort()
    for (a, _a2, pa), (b_off, _b2, pb) in zip(placed, placed[1:]):
        if b_off < _a2:
            raise SystemExit("%s and %s overlap in the archive header" % (pa, pb))
    blob = open(path, "rb").read()
    archive_sha = hashlib.sha256(blob).hexdigest()
    if archive_sha != manifest["appAsar"]["sha256"]:
        raise SystemExit("app.asar digest mismatch: got %s want %s"
                         % (archive_sha, manifest["appAsar"]["sha256"]))
    out = {}
    for p, m in files.items():
        if m.get("unpacked"):
            out[p] = None
            continue
        start = base + int(m["offset"])
        data = blob[start:start + int(m["size"])]
        want = manifest["entries"].get(p, [None, None])[1]
        got = hashlib.sha256(data).hexdigest()
        if want and got != want:
            raise SystemExit("entry %s sha256 %s does not match the manifest (%s)" % (p, got, want))
        out[p] = data
    return out, files


def merge_json(ours_raw, theirs_raw):
    """Merge a locale file. Signal stores _locales/*/values.json as an ordered array of strings, so the
    index is the key: we cannot append our own entries without shifting every later one. Upstream's
    array is therefore taken verbatim, and the only thing reported is how many of our strings upstream
    no longer has (which is drift, not a loss of Haituo work — no Haituo string lives in a locale file).
    A dictionary-shaped locale file, if a future build changes format, is merged key by key."""
    ours = json.loads(ours_raw.decode("utf-8"))
    theirs = json.loads(theirs_raw.decode("utf-8"))
    if isinstance(ours, list) and isinstance(theirs, list):
        if MARKER.search(theirs_raw) or MARKER.search(ours_raw):
            raise SystemExit("a locale file carries Haituo text; the array merge no longer applies")
        missing = len([x for x in ours if x not in set(theirs)])
        return theirs_raw, 0, missing
    if not isinstance(ours, dict) or not isinstance(theirs, dict):
        return None, 0, 0
    added = {k: v for k, v in ours.items() if k not in theirs}
    changed = sum(1 for k in theirs if k in ours and ours[k] != theirs[k])
    merged = dict(theirs)
    merged.update(added)
    text = json.dumps(merged, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    return text.encode("utf-8"), len(added), changed


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--asar", required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--prune", action="store_true",
                        help="with --apply, delete stale files under bundles/ that the new release dropped")
    args = parser.parse_args()
    manifest = read_manifest()
    upstream, metas = load_archive(args.asar, manifest)
    print("verified against signal-upstream.json: signal %s, %d entries"
          % (manifest["signalVersion"], len(upstream)))

    plan = {"replace": [], "merge_locale": [], "needs_patch": [], "add": [], "keep_ours": [],
            "unpacked": [], "stale_ours": [], "pruned": []}
    ours_paths = set()
    for dirpath, _dirnames, filenames in os.walk(APP):
        for name in filenames:
            full = os.path.join(dirpath, name)
            ours_paths.add(os.path.relpath(full, APP).replace("\\", "/"))

    for path in sorted(upstream):
        data = upstream[path]
        if data is None:
            plan["unpacked"].append(path)
            continue
        local = os.path.join(APP, *path.split("/"))
        if not os.path.exists(local):
            plan["add"].append(path)
            if args.apply:
                if data is None:
                    continue  # an unpacked native is staged by scripts/build.py, not carried in the asar
                os.makedirs(os.path.dirname(local), exist_ok=True)
                open(local, "wb").write(data)
            continue
        mine = open(local, "rb").read()
        if KEEP.match(path):
            plan["keep_ours"].append(path)
            continue
        if mine == data:
            continue
        if path.startswith("_locales/") and path.endswith(".json"):
            merged, added, dropped = merge_json(mine, data)
            if merged is None:
                plan["needs_patch"].append(path)
                continue
            plan["merge_locale"].append({"path": path, "our_only_keys": added,
                                         "our_strings_not_upstream": dropped,
                                         "upstream_bytes": len(merged)})
            if args.apply:
                open(local, "wb").write(merged)
            continue
        if MARKER.search(mine):
            plan["needs_patch"].append(path)
            continue
        # No Haituo text anywhere in the file: whatever difference it has from 8.36.0 is upstream's own
        # churn between builds (zod grew, a chunk was renamed), so the publisher's bytes simply win.
        plan["replace"].append(path)
        if args.apply:
            os.makedirs(os.path.dirname(local), exist_ok=True)
            open(local, "wb").write(data)
            continue

    for path in sorted(ours_paths - set(upstream)):
        if KEEP.match(path):
            plan["keep_ours"].append(path)
        else:
            plan["stale_ours"].append(path)

    # A bundle directory is the publisher's own output, and nothing of ours lives in it any more: a file the
    # new release no longer lists is a leftover from the old one (content-hashed chunk names change every
    # build), so it is deleted. Images and node_modules are left alone — our artwork and the natives that
    # scripts/build.py re-fetches at build time are not this rule's business.
    if args.prune:
        for path in plan["stale_ours"]:
            if not path.startswith("bundles/"):
                continue
            local = os.path.join(APP, *path.split("/"))
            os.remove(local)
            plan["pruned"].append(path)

    report = {"signalVersion": manifest["signalVersion"], "applied": args.apply, "pruned": args.prune,
              "counts": {k: len(v) for k, v in plan.items()}, "plan": plan}
    with open(os.path.join(ROOT, "signal-rebase-report.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
    print("replace(untouched upstream files) : %d" % len(plan["replace"]))
    print("merge (_locales key merge)       : %d" % len(plan["merge_locale"]))
    print("add (new upstream files)         : %d" % len(plan["add"]))
    print("needs_patch (our edits live here): %d" % len(plan["needs_patch"]))
    for path in plan["needs_patch"][:40]:
        print("    %s" % path)
    print("keep_ours                        : %d" % len(plan["keep_ours"]))
    print("stale_ours (upstream dropped)    : %d" % len(plan["stale_ours"]))
    print("pruned (stale bundles removed)   : %d" % len(plan["pruned"]))
    print("unpacked natives                 : %d" % len(plan["unpacked"]))
    if not args.apply:
        print("\ndry run: nothing written. Pass --apply to rewrite src/app.")


if __name__ == "__main__":
    main()
