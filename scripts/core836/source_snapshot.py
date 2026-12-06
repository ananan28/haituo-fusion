"""Self-contained source pack for the candidate, 1.6.9 base and exact packaging donor.
No remote URL/credentials/other branches, untracked files or chat data are exported.
"""
import json
import os
from pathlib import Path
import subprocess as sp
from zipfile import ZIP_STORED, ZipFile
import tempfile

RESTORE='''"""Restore into a new directory; requires Git and Python 3.11+ only."""
import json, pathlib, subprocess, sys
base=pathlib.Path(__file__).resolve().parent
m=json.loads((base/'source-inputs.json').read_bytes())
dest=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'haituo').resolve()
dest.mkdir(parents=True,exist_ok=False)
def git(*args,**kw):
    return subprocess.run(['git','-C',dest,*args],check=True,**kw)
git('init','--quiet')
git('config','core.autocrlf','false')
with (base/'source-objects.pack').open('rb') as pack:
    git('index-pack','--stdin',stdin=pack)
(dest/'.git/shallow').write_text(''.join(x+'\\n' for x in sorted(set(m['commits'].values()))),encoding='ascii')
for name,sha in m['commits'].items():
    git('update-ref','refs/heads/'+name,sha)
git('checkout','-q','candidate')
git('worktree','add','--detach',str(dest/'.upstream-inputs'),m['commits']['inputs'])
git('fsck','--full','--no-dangling')
print('Restored exact editable trees; build instructions: scripts/core836/PACKAGE.md')
'''

def create(root,donor,out,head,base,inputs,target,release):
    commits={'candidate':head,'baseline':base,'inputs':inputs}
    donor_objs=sp.check_output(['git','-C',donor,'rev-parse','--path-format=absolute','--git-path','objects'],text=True).strip()
    env=dict(os.environ,GIT_ALTERNATE_OBJECT_DIRECTORIES=donor_objs)
    def git(*args,**kw):
        return sp.check_output(['git','-C',root,*args],env=env,**kw)
    objects=set()
    for ref in set(commits.values()):
        objects.add(ref.encode())
        objects.add(git('rev-parse',ref+'^{tree}').strip())
        objects.update(git('ls-tree','-r','-t','--format=%(objectname)',ref).splitlines())
    name='Haituo-'+release+'-'+('macOS' if target=='macos' else 'Windows')+'-Source-'+head[:8]+'.zip'
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        pack=Path(tmp)/'source-objects.pack'
        with pack.open('wb') as f:
            sp.run(['git','-C',root,'pack-objects','--stdout'],env=env,input=b'\n'.join(sorted(objects))+b'\n',stdout=f,check=True)
        # index-pack verifies all deltas and object IDs, not just container ZIP CRCs.
        sp.run(['git','index-pack',pack],cwd=tmp,check=True)
        result=Path(out)/name
        with ZipFile(result,'x',ZIP_STORED,allowZip64=True) as z:
            z.write(pack,pack.name)
            z.writestr('restore.py',RESTORE)
            z.writestr('source-inputs.json',json.dumps({'commits':commits,'release':release,'platform':target},indent=2))
            z.writestr('README.txt','Unzip then run: python restore.py haituo\nThe restored Git worktree contains editable application/build sources and the pinned donor. See scripts/core836/PACKAGE.md. First native build downloads platform dependencies; original upstream TypeScript is not reconstructed from the compiled distribution.\n')
        with ZipFile(result) as z:
            if z.testzip() is not None:
                raise ValueError('Source ZIP corrupt')
    return result
