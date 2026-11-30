"""Static gate: every literal a suite searches for inside a publisher bundle must still be there.

The suites that slice spliced Haituo text out of bundles/main.js were written against 1.6.9 bytes. On the
official 8.36.0 core those needles are gone, so the suite cannot pass and the behaviour it pinned has to move
to the injection layer. This reports exactly which suite still depends on which missing needle, without
running any test.
"""
import io, os, sys

BUNDLE_FILES = ['src/app/bundles/main.js', 'src/app/bundles/preload/main.js', 'src/app/bundles/workers/sql.js']
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(path):
    full = os.path.join(ROOT, path)
    return io.open(full, encoding='utf-8', errors='replace').read() if os.path.exists(full) else ''


def string_at(src, i):
    """Return the JS string literal starting at src[i] (a quote char), or None."""
    quote = src[i]
    if quote not in "'\"`":
        return None
    out = []
    j = i + 1
    while j < len(src):
        c = src[j]
        if c == '\\':
            nxt = src[j + 1] if j + 1 < len(src) else ''
            out.append({'n': '\n', 't': '\t', 'r': '\r', '\\': '\\', "'": "'", '"': '"', '`': '`'}.get(nxt, '\\' + nxt))
            j += 2
            continue
        if c == quote:
            return ''.join(out), j + 1
        if c == '\n' and quote != '`':
            return None
        out.append(c)
        j += 1
    return None


def needles(src):
    found = []
    for marker in ('indexOf(', 'includes(', 'assert.match(', 'search('):
        start = 0
        while True:
            k = src.find(marker, start)
            if k < 0:
                break
            j = k + len(marker)
            while j < len(src) and src[j] in ' \n':
                j += 1
            got = string_at(src, j)
            if got:
                value, end = got
                if len(value) >= 8 and not value.startswith('http'):
                    found.append(value)
            start = k + len(marker)
    return found


def main(argv):
    targets = argv or sorted(
        os.path.basename(p) for p in os.listdir(os.path.join(ROOT, 'scripts'))
        if p.endswith('.test.cjs') or p.endswith('.dom.cjs'))
    bundles = {name: read(name) for name in BUNDLE_FILES}
    total_missing = 0
    for name in targets:
        path = os.path.join(ROOT, 'scripts', name)
        if not os.path.exists(path):
            continue
        src = read(os.path.join('scripts', name))
        if 'bundles' not in src:
            continue
        list_missing = []
        present = []
        for value in sorted(set(needles(src))):
            # Only needles that look like code, not file paths or messages, identify bundle text.
            if any(bundles[b] and value in bundles[b] for b in bundles):
                present.append(value)
            elif any(token in value for token in ('function ', 'const ', '=>', 'caisheng', 'haituo', 'Haituo', '{')):
                list_missing.append(value)
        if list_missing:
            total_missing += len(list_missing)
            print('%-34s bundle-code needles present=%d  MISSING=%d' % (name, len(present), len(list_missing)))
            for value in list_missing[:6]:
                print('      missing: ' + value[:100].replace('\n', '\\n'))
    print('---')
    print('total missing bundle needles: %d' % total_missing)
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
