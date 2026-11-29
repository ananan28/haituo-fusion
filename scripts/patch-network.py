"""Keep the underlying Signal protocol version separate from Haituo branding."""
from pathlib import Path
import json
app=Path('macos/staging/app')
pkg=json.loads((app/'package.json').read_text(encoding='utf-8'))
assert pkg['signalProtocolVersion']=='8.29.0-alpha.1'
p=app/'bundles/main.js';s=p.read_text(encoding='utf-8')

def separate(s,old,new,what):
    # The Zoom line's reviewed source already carries the separated form, so a second run must not
    # fail on a missing pre-patch anchor. Recognizing the finished form keeps the gate honest: if
    # neither the input nor the output of this edit is present, the bundle is not what we think it
    # is and the build has to stop.
    if s.count(new)==1: return s
    assert s.count(old)==1, 'Signal version separation anchor drift ('+what+'); neither form found'
    return s.replace(old,new,1)

s=separate(s,'        version: p.app.getVersion(),','        version: re.signalProtocolVersion,','version field')
s=separate(s,'"User-Agent": n.Ot(re.version)','"User-Agent": n.Ot(re.signalProtocolVersion)','login user-agent')
assert s.count('signalProtocolVersion')==2, 'the two separation sites drifted: '+str(s.count('signalProtocolVersion'))
p.write_text(s,encoding='utf-8')
print('Signal protocol version preserved independently of Haituo release version')
