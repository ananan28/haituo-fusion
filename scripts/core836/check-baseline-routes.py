"""Check transport channel coverage of the original app; not an end-to-end feature test."""
from pathlib import Path
import re, subprocess, sys, json
from port_shell import ROOT, BASE

entry = 'bundles/main.js'
baseline = subprocess.check_output(['git','show', BASE+':src/app/'+entry],cwd=ROOT)
candidate = (ROOT/'.build/core-port/candidate'/entry).read_bytes()
pat = rb'''\.(?:handle|on)\(\s*[`'"](caisheng:[\w-]+)[`'"]'''
channels=set(re.findall(pat,baseline))
if len(channels)<28:
    sys.exit('Baseline IPC extraction changed')
quoted = set(re.findall(rb'''[`'"](caisheng:[\w-]+)[`'"]''',candidate))
# The embedded child controller registers its handlers in a loop, keeping the
# caisheng namespace separate from literal action names.
missing = sorted(s.decode() for s in channels - quoted if not (
    b"'caisheng:'+" in candidate and re.search(rb"""['"`]"""+re.escape(s[9:])+rb"""['"`]""",candidate)
))
print(json.dumps({'baseline':BASE,'checkedChannelNames':len(channels),'missing':missing,'meaning':'names only; runtime gates remain mandatory'}))
if missing:
    sys.exit('Original app channels missing from candidate')
