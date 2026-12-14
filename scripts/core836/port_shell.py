"""Link the original React shell at the pinned Signal core mount, not in a second window."""
from pathlib import Path
import json
import re
import subprocess
import sys

BASE = 'acba10a49ebf7039f22a631a29417d5ff8862da8'
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
from core_align import Align, core_bundle

LOCK = json.loads((HERE / 'lock.json').read_text(encoding='utf-8'))
CORE = LOCK['signal']
ANCHOR_BASE = LOCK['anchorBase']
STAGED = ROOT / '.build' / 'core-port' / CORE

# Module-scope identifiers the injected code borrows from the core, recorded per
# bundle because webpack renumberes them on every release and the same short name
# can mean different things in two bundles.
ALIASES = {}
alias_file = HERE / ('aliases-%s.json' % CORE)
if alias_file.is_file():
    ALIASES = json.loads(alias_file.read_text(encoding='utf-8'))


def between(data, start, stop):
    if data.count(start) != 1 or data.count(stop) != 1:
        raise ValueError('Shell source anchors changed')
    a = data.index(start)
    b = data.index(stop, a)
    return data[a:b]


_RESOLVERS = {}


def anchors(rel):
    """Adapt every core literal a port script uses from ANCHOR_BASE to CORE."""
    if rel not in _RESOLVERS:
        _RESOLVERS[rel] = Align(core_bundle(ANCHOR_BASE, rel), (STAGED / rel).read_bytes())
    align = _RESOLVERS[rel]

    def pick(literal):
        if align.old.count(literal) != 1:
            return literal                       # a 1.6.9 slice marker, not a core anchor
        got = align.rebase(literal)
        if not got.get('mapped') or not got.get('unique'):
            raise ValueError('Anchor cannot be placed on %s: %r' % (CORE, literal[:90]))
        if not got.get('exact'):
            quoted = [q for q in re.findall(rb'[`"\']([^`"\']{4,60})[`"\']', literal)]
            if quoted and not all(q in got['new'] for q in quoted):
                raise ValueError('Anchor drifted onto different text on %s: %r -> %r'
                                 % (CORE, literal[:70], got['new'][:70]))
            if not quoted and got['score'] < 0.7:
                raise ValueError('Anchor relocated with low confidence on %s: %r -> %r'
                                 % (CORE, literal[:70], got['new'][:70]))
        return got['new']
    return pick


def sub(rel, blob):
    """Rewrite the core identifiers an injected blob borrows, or fail on unknowns."""
    table = ALIASES.get(rel, {})
    for name, replacement in table.items():
        blob = re.sub(rb'(?<![$\w.])' + re.escape(name.encode()) + rb'(?![\w$])',
                      replacement.encode(), blob)
    return blob


def link(src, old, temp):
    helpers = subprocess.check_output(['git', 'show', BASE + ':src/app/bundles/chunks/notifications.std-OkEDVWTL.js'], cwd=ROOT)
    partition = between(helpers, b'function qn(e)', b'function er(e,t){let n=t&&t.cache')
    shell = between(old, b'    function lCr()', b'    }), k9, OCr, kCr = e.n(') + b'    });'
    # Use the embedded browser's actual platform and version for WhatsApp.
    ua=b'useragent: TCr,'
    if shell.count(ua)!=1:raise ValueError('Guest useragent binding changed')
    shell=shell.replace(ua,b'...(e.platformId === "whatsapp" ? {} : {useragent: TCr}),')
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
