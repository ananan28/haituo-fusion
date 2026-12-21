"""Prepare a disposable staging lock only after both native signature jobs have succeeded."""
import json, pathlib, sys
p=pathlib.Path
path=p('scripts/core836/lock.json')
lock=json.loads(path.read_bytes())
assert lock['base']=='acba10a49ebf7039f22a631a29417d5ff8862da8'
lock.update(signal='8.39.3',officialCommit='1b0f205b9acb6282e16eaaca960da6d01c88fbf5',electron='45.8.2',libsignal='0.109.3')
for platform,artifact,arch in [('macos','macOS','mac-arm64'),('windows','Windows','win-x64')]:
    root=p('.receipts')/('Official-stable-input-receipt-'+artifact)
    v=json.loads((root/'verified.json').read_bytes())
    i=json.loads((root/'inventory.json').read_bytes())
    assert (v['source'],v['osarch'],v['version'],v['libsignal'])==(lock['officialCommit'],arch,lock['signal'],lock['libsignal'])
    name='signal-desktop-'+arch+'-8.39.3.'+('zip' if platform=='macos' else 'exe')
    assert v['url']=='https://updates.signal.org/desktop/'+name
    bundles=i['bundles']; assert bundles['bundles/main.js'][1]==v['mainSHA256']
    if platform=='macos':lock['upstream']=bundles
    assert set(bundles)==set(lock['upstream'])
    lock['platformArchives'][platform]=dict(file=name,url=v['url'],bytes=v['bytes'],sha256=v['archiveSHA256'],sha512_b64=v['archiveSHA512'],asarSha256=v['asarSHA256'],unpacked=i['unpacked'],overrides={k:v for k,v in bundles.items() if v!=lock['upstream'][k]})
path.write_bytes((json.dumps(lock,indent=2)+'\n').encode('utf-8'))
