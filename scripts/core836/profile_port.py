"""Carry forward the original per-account data and IPC boundaries before 8.36 opens Signal SQL."""
from pathlib import Path
import subprocess
import json
import hashlib
from port_shell import ROOT, BASE, HERE
def attach(raw):
    # The original app reads the child flag before opening config.json. Keep stock
    # 8.36 selection on the main account; never fall back to that DB for a malformed child.
    a=b'let cd;if(r.t.has(`storagePath`)?'
    new=b'''const htArg=process.argv.filter(x=>x.startsWith('--caisheng-profile='));if(htArg.length>1)throw Error('Ambiguous Signal account');const htId=htArg.length?htArg[0].slice('--caisheng-profile='.length):'signal-main';if(!/^signal-[a-zA-Z0-9_-]{1,64}$/.test(htId))throw Error('Invalid Signal account');let cd;if(htId!=='signal-main'?cd=s.join(f.app.getPath('appData'),'Haituo','SignalProfiles',htId):r.t.has(`storagePath`)?'''
    if raw.count(a)!=1:raise ValueError('8.36 config initialization changed')
    raw=raw.replace(a,new)
    # Verify a flag on a trusted child is the ONLY change from the 8.36 wrapper.
    rel='bundles/preload/wrapper.js'
    original=subprocess.check_output(['git','show',BASE+':src/app/'+rel],cwd=ROOT)
    upstream=(ROOT/'.build/core-port/8.36.0'/rel).read_bytes()
    length,digest=json.loads((HERE/'lock.json').read_bytes())['upstream'][rel]
    if len(upstream)!=length or hashlib.sha256(upstream).hexdigest()!=digest:raise ValueError('Unexpected 8.36 wrapper')
    hook=b"process.argv.includes(`--caisheng-inprocess`)&&require('../../js/haituo-inprocess-ipc.js').wrapRenderer(t.ipcRenderer);"
    if original.count(hook)!=1 or original.replace(hook,b'').strip()!=upstream.strip():raise ValueError('Original child IPC hook is not the only change to the Signal preload wrapper')
    out=ROOT/'.build/core-port/candidate'/rel
    out.parent.mkdir(parents=True,exist_ok=True)
    out.write_bytes(original)
    return raw
