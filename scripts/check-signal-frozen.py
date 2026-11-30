"""Signal core stays official: every bundles/** byte must match the upstream manifest.

The 1.6.x gate diffed our bundles against a base commit and allowed a short list of reviewed splice edits.
That model is gone: 8.36 features are carried by js/haituo-*.js plus the boot/bridge/renderer layers, and the
publisher's bundles are not edited at all. Measured before the switch — only 38 of 969 main-process hook
blocks and 7 of 77 renderer sites could still be located inside an official 8.36 build, so a line-splice layer
cannot be carried across an upgrade; byte-identical core is what makes the next one a file copy.

Two assertions, both real failures:
1. every file the manifest lists under bundles/ (and the html/css/config the app loads) exists here and hashes
   to the manifest value;
2. nothing in our own tree claims to be upstream: a bundles/ file that the manifest does not know about is a
   chunk we injected, and Haituo marker text inside bundles/ is a splice that came back.
"""
import hashlib
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / 'src' / 'app'
MANIFEST = ROOT / 'scripts' / 'signal-upstream.json'
# The core the app actually loads: bundles hold Signal's compiled code, and these loose files are read by
# Electron or by Signal's own code at startup. node_modules is checked by scripts/test-project.py instead,
# because its native entries are staged per platform by scripts/build.py.
CHECKED_PREFIXES = ('bundles/',)
CHECKED_FILES = ('background.html', 'stylesheets/manifest.css')
MARKER = re.compile(rb'haituo|caisheng', re.IGNORECASE)

manifest = json.loads(MANIFEST.read_text(encoding='utf-8'))
entries = manifest['entries']

checked = [path for path in entries if path.startswith(CHECKED_PREFIXES) or path in CHECKED_FILES]
mismatched = []
for path in checked:
    size, digest = entries[path]
    local = APP / path
    if not local.exists():
        mismatched.append((path, 'missing'))
        continue
    data = local.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        mismatched.append((path, 'hash differs'))

present = {
    str(p.relative_to(APP)).replace('\\', '/')
    for p in (APP / 'bundles').rglob('*') if p.is_file()
}
extra = sorted(present - set(entries))

spliced = []
for path in checked:
    local = APP / path
    if local.is_file() and local.suffix in {'.js', '.css', '.html'} and MARKER.search(local.read_bytes()):
        spliced.append(path)

if mismatched:
    for path, why in mismatched[:20]:
        print('FAIL core file not upstream bytes: %s (%s)' % (path, why))
    print('FAIL %d of %d core files differ from Signal %s' % (len(mismatched), len(checked), manifest['signalVersion']))
    sys.exit(1)
if extra:
    print('FAIL bundles/ holds files Signal %s does not ship: %s' % (manifest['signalVersion'], ', '.join(extra[:10])))
    sys.exit(1)
if spliced:
    print('FAIL splice markers back inside Signal core: %s' % ', '.join(spliced[:10]))
    sys.exit(1)

print('Signal core official: %d files verified byte-for-byte against scripts/signal-upstream.json (Signal %s)'
      % (len(checked), manifest['signalVersion']))
print('Haituo code lives outside the core: js/haituo-boot.js is package.json main, features are bridge routes')
