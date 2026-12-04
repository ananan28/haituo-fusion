"""Link the original React shell at the pinned Signal 8.36 app mount, not in a second window."""
from pathlib import Path
import json
import subprocess
BASE = 'acba10a49ebf7039f22a631a29417d5ff8862da8'
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def between(data, start, stop):
    if data.count(start) != 1 or data.count(stop) != 1:
        raise ValueError('Shell source anchors changed')
    a = data.index(start)
    b = data.index(stop, a)
    return data[a:b]


def link(src, old, temp):
    helpers = subprocess.check_output(['git', 'show', BASE + ':src/app/bundles/chunks/notifications.std-OkEDVWTL.js'], cwd=ROOT)
    partition = between(helpers, b'function qn(e)', b'function er(e,t){let n=t&&t.cache')
    shell = between(old, b'    function lCr()', b'    }), k9, OCr, kCr = e.n(') + b'    });'
    support = []
    for p in json.loads((HERE/'shell-spans.json').read_text()):
        d = old[p['start']:p['end']]
        support.append(d if not p['kind'] else p['kind'].encode()+b' '+d+b';')
    module = (b'(function(e,upstream){'+partition+
              b'const n={z:upstream.A,R:upstream.k,B:Jn,G:Zn,H:$n,U:qn,V:Yn};\n'+
              b'\n'.join(support)+b'\n'+shell+
              b'\nDCr();return function(signal){return window.SignalContext.caishengIsChildProfile?signal:O9.jsx(uCr,{children:O9.jsx(SCr,{signal})})}})')
    fixture = temp/'shell.cjs'
    fixture.write_bytes(b'module.exports='+module+b';')
    subprocess.run(['node',str(HERE/'check-shell.cjs'),str(fixture)],check=True)
    (ROOT/'.build/core-port/shell-contract.cjs').write_bytes(fixture.read_bytes())
    anchor=b'IL(),cHr=n.k(),lHr=e=>(0,cHr.jsx)(FL,{children:(0,cHr.jsx)(Knt,{store:e,children:(0,cHr.jsx)(oHr,{children:(0,cHr.jsx)(XVr,{})})})})'
    if src.count(anchor)!=1:
        raise ValueError('Unexpected Signal 8.36 React mount')
    return src.replace(anchor,anchor.replace(b'IL(),cHr=n.k(),',b'IL();const wrap169='+module+b'(e,n);cHr=n.k(),').replace(b'children:(0,cHr.jsx)(XVr,{})',b'children:wrap169((0,cHr.jsx)(XVr,{}))'))
