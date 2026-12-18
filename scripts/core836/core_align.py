"""Map splice anchors from one official Signal core onto its upgraded twin.

The port scripts mount Haituo slices into the official bundle with byte-exact
literals.  Those literals describe the *core*, so a core upgrade invalidates
them while the Haituo slices stay valid.  Re-deriving them by hand is how
features silently vanished in earlier upgrades, so this module carries every
anchor across positionally and reports anything it cannot place.

Minified cores rename all short identifiers between releases, so raw byte grams
do not survive and fixed-stride anchors fall out of phase.  Quoted literals --
IPC channels, log strings, CSS class names -- do survive and are discriminative,
which makes them an exact, sparse skeleton to hang spans on.

Usage:
  python core_align.py inventory      # classify every literal a port script uses
  python core_align.py rebase         # relocate stale anchors, self-tested first
  python core_align.py probe --literal 'f.app.getPath(`userData`)' --span 0,1
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import struct
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
WORKSPACE = ROOT.parent
BUILD = ROOT / '.build'

# Each official core, from whichever source holds it.  'git' is the pristine
# bundle an upgrade line was anchored on; 'asar' is a vendor installer payload.
CORES = {
    '8.39.1': {'dir': BUILD / 'core-src' / '8.39.1' / 'windows' / 'app'},
    '8.39.2': {'dir': BUILD / 'core-src' / '8.39.2' / 'windows' / 'app'},
    '8.29.0-alpha.1': {'asar': WORKSPACE / 'core' / '829' / 'app.asar'},
    '8.36.0': {'git': '038e5a10b53a0ab91a19b6cd0ac15172169363c4'},
    '8.37.0': {'dir': BUILD / 'core-port' / '8.37.0'},
    '8.38.0-beta.1': {'dir': BUILD / 'core-src-r2' / '8.38.0-beta.1' / 'windows' / 'app'},
}
BUNDLES = ['bundles/main.js', 'bundles/preload/main.js']
CACHE = BUILD / 'core-align'
OLD_DEFAULT = '8.37.0'
NEW_DEFAULT = '8.38.0-beta.1'
SLICES_DEFAULT = 'acba10a49ebf7039f22a631a29417d5ff8862da8'
SPAN_LIMIT = 40000


def asar_files(asar: Path):
    raw = asar.read_bytes()
    _, header_size, _, string_size = struct.unpack_from('<4I', raw)
    tree = json.loads(raw[16:16 + string_size].decode('utf-8'))
    base = 8 + header_size
    out = {}

    def visit(node, prefix):
        for name, item in node.get('files', {}).items():
            rel = prefix + name
            if 'files' in item:
                visit(item, rel + '/')
            elif 'offset' in item:
                start = base + int(item['offset'])
                out[rel] = raw[start:start + int(item['size'])]
    visit(tree, '')
    return out


def core_bundle(version: str, rel: str) -> bytes:
    slot = CACHE / version
    slot.mkdir(parents=True, exist_ok=True)
    dest = slot / rel.replace('/', '__')
    if dest.is_file():
        return dest.read_bytes()
    spec = CORES[version]
    if 'git' in spec:
        data = subprocess.check_output(['git', 'show', spec['git'] + ':src/app/' + rel], cwd=ROOT)
    elif 'dir' in spec:
        data = (spec['dir'] / rel).read_bytes()
    else:
        data = asar_files(spec['asar'])[rel]
    dest.write_bytes(data)
    return data


TRIPLE = re.compile(rb'"""(.*?)"""', re.S)
SIMPLE = re.compile(rb"b('(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\")", re.S)
ESCAPES = re.compile(rb'\\([\s\S])')
SWITCH = {ord('n'): b'\n', ord('r'): b'\r', ord('t'): b'\t', ord('0'): b'\0', ord('\n'): b'\n'}


def _unescape(m):
    return SWITCH.get(m.group(1), m.group(1))


def harvest(script: Path):
    """Every byte literal a port script could use as an anchor or a slice."""
    text = script.read_bytes()
    found = [ESCAPES.sub(_unescape, m.group(1)) for m in TRIPLE.finditer(text)]
    for match in SIMPLE.finditer(text):
        found.append(ESCAPES.sub(_unescape, match.group(1)[1:-1]))
    return [lit for lit in found if len(lit) >= 14 and re.search(rb'[{}\(`]', lit)]


def collect(old_version: str, new_version: str, base_for_slices: str, scripts):
    """Tag each script literal as a core anchor, a Haituo slice, or unexplained."""
    cores = {rel: (core_bundle(old_version, rel), core_bundle(new_version, rel)) for rel in BUNDLES}
    slices = {}
    if base_for_slices:
        for rel in BUNDLES:
            slices[rel] = subprocess.check_output(['git', 'show', base_for_slices + ':src/app/' + rel], cwd=ROOT)
    rows, seen = [], set()
    for script in scripts:
        for lit in harvest(script):
            if (script.name, lit) in seen:
                continue
            seen.add((script.name, lit))
            old = [rel for rel in BUNDLES if cores[rel][0].count(lit)]
            new = [rel for rel in BUNDLES if cores[rel][1].count(lit)]
            slc = [rel for rel in BUNDLES if rel in slices and slices[rel].count(lit)]
            if new and not old:
                kind = 'ALREADY-NEW'
            elif old and new:
                kind = 'SURVIVES'
            elif len(old) == 1:
                kind = 'STALE'
            elif slc:
                kind = 'SLICE'
            else:
                kind = 'UNKNOWN'
            rows.append({'script': script.name, 'kind': kind, 'bytes': lit,
                         'bundle': (old or new or slc or [''])[0]})
    return rows


def render(rows):
    return [{k: (v.decode('utf-8', 'replace') if k == 'bytes' else v) for k, v in row.items()} for row in rows]


TOK = re.compile(rb'[A-Za-z_$][\w$]*|\s+|\S')
LITERAL_TOKEN = re.compile(rb'`[^`\n]{3,140}`|"[^"\n]{3,140}"|\'[^\'\n]{3,140}\'')


def _lis(pairs):
    """Longest monotone chain of (old, new) literal anchors, with predecessors."""
    from bisect import bisect_left
    items = sorted(pairs)
    tails, tail_idx, prev = [], [], [-1] * len(items)
    for i, (_, b) in enumerate(items):
        at = bisect_left(tails, b)
        if at:
            prev[i] = tail_idx[at - 1]
        if at == len(tails):
            tails.append(b)
            tail_idx.append(i)
        else:
            tails[at] = b
            tail_idx[at] = i
    if not tails:
        return []
    walk, out = tail_idx[-1], []
    while walk >= 0:
        out.append(items[walk])
        walk = prev[walk]
    return out[::-1]


class Align:
    """Positional mapping of one official bundle onto its upgraded twin."""

    def __init__(self, old: bytes, new: bytes):
        self.old, self.new = old, new
        once = {}
        for m in LITERAL_TOKEN.finditer(new):
            key = m.group()
            once[key] = -1 if key in once else m.start()
        pairs = []
        for m in LITERAL_TOKEN.finditer(old):
            at = once.get(m.group(), 0)
            if at > 0:
                pairs.append((m.start(), at))
        self.skeleton = _lis(pairs)

    def bracket(self, start: int, end: int, margin: int = 96):
        """Skeleton literals on both sides of the span, so alignment has context."""
        from bisect import bisect_left
        if not hasattr(self, 'positions'):
            self.positions = [a for a, _ in self.skeleton]
        left = bisect_left(self.positions, start - margin)
        right = bisect_left(self.positions, end + margin)
        lo = self.skeleton[left - 1] if left else (0, 0)
        hi = self.skeleton[right] if right < len(self.skeleton) else (len(self.old), len(self.new))
        return lo, hi

    def map(self, start: int, end: int):
        lo, hi = self.bracket(start, end)
        i0, j0, i1, j1 = lo[0], lo[1], hi[0], hi[1]
        if i1 - i0 > SPAN_LIMIT or j1 - j0 > SPAN_LIMIT:
            return None
        import difflib
        a = TOK.findall(self.old[i0:i1])
        b = TOK.findall(self.new[j0:j1])
        spans_a, spans_b = _spans(a, i0), _spans(b, j0)
        moved = {}
        for x, y, size in difflib.SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks():
            for step in range(size):
                moved[x + step] = y + step
        ia = _search(spans_a, start)
        ib = _search(spans_a, max(start, end - 1))
        left = _translate(spans_a, spans_b, moved, ia, start)
        right = _translate(spans_a, spans_b, moved, ib, end)
        if left is None or right is None or left > right:
            return None
        return left, right, i1 - i0

    def hits(self, data: bytes, literal: bytes, limit: int = 2):
        out, at = [], data.find(literal)
        while at >= 0:
            out.append(at)
            if len(out) >= limit:
                break
            at = data.find(literal, at + 1)
        return out

    def by_position(self, literal: bytes, max_grow: int = 300):
        """Relocate purely through the skeleton, ignoring verbatim survival."""
        found = self.hits(self.old, literal)
        if len(found) != 1:
            return {'found_old': len(found), 'mapped': False}
        at = found[0]
        span = self.map(at, at + len(literal))
        if not span:
            return {'found_old': 1, 'mapped': False}
        lo, hi, window = span
        text = self.new[lo:hi]
        grow = 0
        while self.new.count(text) > 1 and grow < max_grow:
            grow += 8
            text = self.new[max(0, lo - grow):min(len(self.new), hi + grow)]
        return {'found_old': 1, 'mapped': True, 'new': text, 'old_at': at, 'new_at': self.new.find(text),
                'unique': self.new.count(text) == 1, 'grew': grow, 'window': window,
                'score': _similarity(literal, text)}

    def rebase(self, literal: bytes):
        """The core text a port script should use for this anchor after the upgrade."""
        found = self.hits(self.new, literal)
        if len(found) == 1:
            return {'found_old': 1, 'mapped': True, 'new': literal, 'exact': True, 'unique': True,
                    'old_at': self.old.find(literal), 'new_at': found[0], 'score': 1.0}
        got = self.by_position(literal)
        got.setdefault('exact', False)
        return got


def _spans(tokens, at):
    out = []
    for tok in tokens:
        out.append((at, at + len(tok)))
        at += len(tok)
    return out


def _search(spans, at):
    lo, hi = 0, len(spans)
    while lo < hi:
        mid = (lo + hi) // 2
        if spans[mid][0] <= at:
            lo = mid + 1
        else:
            hi = mid
    return max(0, lo - 1)


def _translate(spans_a, spans_b, moved, idx, at):
    """New-core byte offset matching old-core byte offset `at`, mid-token included."""
    for probe in range(idx, idx + 3):
        if probe >= len(spans_a) or not spans_a[probe][0] <= at <= spans_a[probe][1]:
            continue
        target = _around(moved, probe)
        if target is None:
            continue
        return spans_b[target][0] + min(at - spans_a[probe][0], spans_b[target][1] - spans_b[target][0])
    return None


def _around(moved, want, radius=2):
    if want is None:
        return None
    for step in range(radius + 1):
        for idx in ((want - step) if step else want, want + step):
            if idx in moved:
                return moved[idx]
    return None


def _similarity(a: bytes, b: bytes) -> float:
    from difflib import SequenceMatcher
    return round(SequenceMatcher(None, a, b, autojunk=False).ratio(), 3)


def engines(old_version, new_version):
    return {rel: Align(core_bundle(old_version, rel), core_bundle(new_version, rel)) for rel in BUNDLES}


def preview(value, limit=96):
    return (value or '').decode('utf-8', 'replace')[:limit].replace('\n', '\\n')


def rebase_command(args, rows):
    """Self-test on anchors that survived verbatim, then relocate the stale ones."""
    cache = engines(args.old, args.new)
    checked = wrong = 0
    misses, stale = [], []
    for row in rows:
        if row['bundle'] not in cache:
            continue
        if row['kind'] == 'SURVIVES':
            got = cache[row['bundle']].by_position(row['bytes'])
            checked += 1
            if not got.get('mapped') or got['new'] != row['bytes']:
                wrong += 1
                misses.append((row, got))
        elif row['kind'] == 'STALE':
            stale.append((row, cache[row['bundle']].rebase(row['bytes'])))
    print('\nengine self-test on surviving anchors: %d checked, %d misplaced (%.1f%% exact)'
          % (checked, wrong, 100.0 * (checked - wrong) / max(1, checked)))
    for row, got in misses[:10]:
        print('  MISS %-22s old=%s' % (row['script'], preview(row['bytes'], 64)))
        print('       got=%s' % (preview(got.get('new'), 64) if got.get('mapped') else 'UNMAPPED'))
    print('\nstale anchors to re-point: %d' % len(stale))
    table = {}
    for row, got in stale:
        literal = row['bytes']
        print('  %-22s unique=%-5s score=%-6s %s' % (row['script'], got.get('unique'), got.get('score'),
              preview(literal, 60)))
        print('     -> %s' % (preview(got.get('new'), 96) if got.get('mapped') else 'UNMAPPED'))
        table[hashlib.sha256(literal).hexdigest()[:16]] = {
            'script': row['script'], 'bundle': row['bundle'], 'old': preview(literal, 4000),
            'new': preview(got.get('new'), 4000) if got.get('mapped') else None,
            'unique': bool(got.get('unique')), 'exact': bool(got.get('exact')), 'score': got.get('score')}
    CACHE.mkdir(parents=True, exist_ok=True)
    target = CACHE / ('anchors-%s.json' % args.new)
    target.write_text(json.dumps(table, ensure_ascii=False, indent=1), encoding='utf-8')
    print('\nwritten', target)
    return 0 if checked and wrong * 5 <= checked else 1


def probe_command(args):
    rel = args.bundle or BUNDLES[0]
    cache = Align(core_bundle(args.old, rel), core_bundle(args.new, rel))
    literal = args.literal.encode('utf-8')
    found = cache.hits(cache.old, literal, 3)
    print('%s: %d occurrence(s) in %s, %d in %s' % (rel, len(found), args.old, cache.new.count(literal), args.new))
    if len(found) != 1:
        return 1
    if args.span:
        lo, hi = (int(x) for x in args.span.split(','))
        span = cache.map(found[0] + lo, found[0] + hi)
        if not span:
            print('unmapped (no skeleton bracket)')
            return 1
        print('%s  ->  %s' % (preview(literal[lo:hi], 40), preview(cache.new[span[0]:span[1]], 40)))
        return 0
    got = cache.rebase(literal)
    print(preview(got.get('new'), 240) if got.get('mapped') else 'UNMAPPED')
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('command', choices=['inventory', 'rebase', 'probe'])
    ap.add_argument('--old', default=OLD_DEFAULT)
    ap.add_argument('--new', default=NEW_DEFAULT)
    ap.add_argument('--slices', default=SLICES_DEFAULT)
    ap.add_argument('--bundle', default='')
    ap.add_argument('--literal', default='')
    ap.add_argument('--span', default='', help='byte range inside the literal, e.g. 0,1')
    ap.add_argument('--only', default='', help='filter inventory rows by literal substring')
    args = ap.parse_args(argv)

    if args.command == 'probe':
        return probe_command(args)

    for rel in BUNDLES:
        for ver in (args.old, args.new):
            print('%-16s %-24s %10d bytes  sha256=%s' % (ver, rel, len(core_bundle(ver, rel)),
                  hashlib.sha256(core_bundle(ver, rel)).hexdigest()[:16]))
    rows = collect(args.old, args.new, args.slices, sorted(HERE.glob('*.py')))
    counts = {}
    for row in rows:
        counts[row['kind']] = counts.get(row['kind'], 0) + 1
    print('\nliteral inventory:', ', '.join('%s=%d' % kv for kv in sorted(counts.items())))
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE / 'inventory.json').write_text(json.dumps(render(rows), ensure_ascii=False, indent=1), encoding='utf-8')
    if args.command == 'rebase':
        return rebase_command(args, rows)
    for kind in ('STALE', 'ALREADY-NEW'):
        hits = [r for r in rows if r['kind'] == kind and args.only in r['bytes'].decode('utf-8', 'replace')]
        if hits:
            print('\n== %s (%d) ==' % (kind, len(hits)))
            for r in hits:
                print('  %-26s %s' % (r['script'], preview(r['bytes'], 110)))
    print('\nwritten', CACHE / 'inventory.json')
    return 0


if __name__ == '__main__':
    sys.exit(main())
