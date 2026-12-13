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
    anchor=b'gz(),JBr=n.j(),YBr=e=>(0,JBr.jsx)(hz,{children:(0,JBr.jsx)(Jge,{store:e,children:(0,JBr.jsx)(KBr,{children:(0,JBr.jsx)(IBr,{})})})})'
    if src.count(anchor)!=1 or b'Vx.useInsertionEffect' not in src or b'Vx=e.o(n.M(),1)' not in src:
        raise ValueError('Unexpected 8.38 stable React root or React binding')
    return src.replace(anchor,anchor.replace(b'gz(),JBr=n.j(),',b'gz();const wrap169='+module+b'(e,{A:n.M,k:n.j,i:n.i});JBr=n.j(),').replace(b'children:(0,JBr.jsx)(IBr,{})',b'children:wrap169((0,JBr.jsx)(IBr,{}))'))
