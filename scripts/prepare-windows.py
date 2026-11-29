from pathlib import Path
import json,runpy
version=json.loads(Path('project.json').read_text(encoding='utf-8'))['versions']['windows']
app=Path('macos/staging/app')
p=app/'package.json';pkg=json.loads(p.read_text(encoding='utf-8'))
# project.json is the single authority for the split, so the two sides have to be checked against it
# rather than read from each other. On a clean stage the bundle's own version field still holds the
# underlying protocol version, and it must agree with project.json before anything is stamped. Once a
# stage has been stamped the protocol version already lives in its own key, so a second pass keeps it
# and only re-stamps the Haituo release version - otherwise re-staging would record 1.7.3 as the
# Signal protocol version and patch-network.py would fail on a tree that is otherwise healthy.
protocol=json.loads(Path('project.json').read_text(encoding='utf-8'))['signalProtocolVersion']
if 'signalProtocolVersion' in pkg:
    assert pkg['signalProtocolVersion']==protocol,'staged protocol version drifted: '+str(pkg['signalProtocolVersion'])
else:
    assert pkg['version']==protocol,'staging bundle version '+str(pkg['version'])+' disagrees with project.json signalProtocolVersion '+protocol
    pkg['signalProtocolVersion']=pkg['version']
pkg['version']=version
p.write_text(json.dumps(pkg,ensure_ascii=False,indent=2),encoding='utf-8')
runpy.run_path('scripts/patch-network.py',run_name='__main__')
runpy.run_path('scripts/patch-startup.py',run_name='__main__')
# The runtime test hook is injected by build.py into a separate test build
# after the release package is verified clean; release staging never has it.
