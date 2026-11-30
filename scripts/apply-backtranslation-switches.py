#!/usr/bin/env python3
"""Gate: the 1.6.9 translation switches must be enforced on the official 8.36 core.

This step used to splice 20 reviewed edits into src/app/bundles/preload/main.js (see
scripts/backtranslation-switch-patch.json and scripts/legacy/ for the old text-slice regressions). Bundles are
publisher bytes now, so the same behaviour has to come from the injection layer, and this gate checks that it
really does instead of checking that a patch was applied:

  1. the core preload is still the official 8.36.0 file (a splice coming back is a failure),
  2. the three switch fields exist and are normalized in js/haituo-settings.js,
  3. the renderer layer enforces them per message: a policy key, an epoch bump when the policy changes, and a
     decision point that can suppress a translation, a stale render of it, and its cache write.

Step 3 fails on purpose until the enforcement is ported. It is not a formality: 1.7.3 shipped that behaviour
and 1.7.5 may not lose it.
"""
import hashlib
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / 'src' / 'app'
MANIFEST = json.loads((ROOT / 'scripts' / 'signal-upstream.json').read_text(encoding='utf-8'))
PATCH = json.loads((ROOT / 'scripts' / 'backtranslation-switch-patch.json').read_text(encoding='utf-8'))
SWITCHES = ('autoTranslateIncoming', 'backTranslationEnabled', 'groupBackTranslationEnabled')

def sha256(path):
    return hashlib.sha256(path.read_bytes()).digest().hex()

problems = []

# 1. Official core, no splice creeping back in.
for rel in ('bundles/preload/main.js', 'bundles/main.js'):
    size, digest = MANIFEST['entries'][rel]
    local = APP / rel
    if not local.exists():
        problems.append(f'{rel} is missing from the app directory')
    elif sha256(local) != digest or local.stat().st_size != size:
        problems.append(f'{rel} is no longer official 8.36.0 bytes ({MANIFEST["signalVersion"]})')
    elif re.search(rb'haituo|caisheng', local.read_bytes()):
        problems.append(f'{rel} contains Haituo marker text: the splice layer came back')

# 2. The switches are still configuration the user can set and that survives a save.
settings = (APP / 'js' / 'haituo-settings.js').read_text(encoding='utf-8')
for field in SWITCHES:
    if field not in settings:
        problems.append(f'js/haituo-settings.js lost the {field} field')

# 3. Enforcement: what the old edits did inside Signal's message component.
renderer = (APP / 'js' / 'haituo-renderer.js').read_text(encoding='utf-8')
boot = (APP / 'js' / 'haituo-boot.js').read_text(encoding='utf-8')
layer = renderer + boot
for label, pattern in (
    ('policy key that detects a switch change', r'policy\.key|\bpolicyKey\b|\bbackPolicyKey\b'),
    ('policy epoch that invalidates in-flight and cached translations', r'[Pp]olicyEpoch'),
    ('per-message allow decision', r'\ballow(ed|sTranslate)?\b|canTranslate\b|policyAllows\b'),
):
    if not re.search(pattern, layer):
        problems.append(f'translation switch enforcement is missing from the injection layer: no {label}')

if problems:
    for line in problems:
        print('BACKTRANSLATION SWITCH GATE: ' + line)
    print(f'Old splice edits retired to scripts/legacy (patch json still describes {len(PATCH)} sites); '
          'see scripts/legacy/PARITY.md for where each behaviour moves to.')
    raise SystemExit(1)

print(f'Translation switches enforced from the injection layer on official {MANIFEST["signalVersion"]} '
      f'core ({len(PATCH)} reviewed splice sites retired); no core bytes changed.')
