"""Portable regression tests: real Git restores and packed/unpacked byte extraction."""
import importlib.util
import json
import pathlib
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
from source_snapshot import create

P=pathlib.Path
spec=importlib.util.spec_from_file_location('pack',P(__file__).with_name('package-candidate.py'))
pack=importlib.util.module_from_spec(spec)
spec.loader.exec_module(pack)

class Packages(unittest.TestCase):
 def test_asar_offset_and_unpacked(self):
    with tempfile.TemporaryDirectory() as t:
        root=P(t); a=root/'app.asar'
        outer={'files':{'a':{'size':3,'offset':'2'},'nested':{'files':{'b':{'unpacked':True,'size':2}}}}}
        hdr=json.dumps(outer,separators=(',',':')).encode();pad=b'\0'*((-len(hdr))%4)
        a.write_bytes(struct.pack('<4I',4,len(hdr)+len(pad)+8,len(hdr)+len(pad)+4,len(hdr))+hdr+pad+b'xxABC')
        b=root/'app.asar.unpacked/nested/b';b.parent.mkdir(parents=True);b.write_bytes(b'YZ')
        ar=pack.Asar(a)
        self.assertEqual(ar.read('a'),b'ABC')
        self.assertEqual(ar.read('nested/b'),b'YZ')
        b.write_bytes(b'X')
        with self.assertRaisesRegex(ValueError,'size mismatch'): ar.read('nested/b')
        a.write_bytes(a.read_bytes()[:-1])
        with self.assertRaisesRegex(ValueError,'extent'): ar.read('a')
 def test_source_offline_restore_three_exact_trees(self):
    with tempfile.TemporaryDirectory() as t:
        root=P(t)
        def make(repo,n):
            repo.mkdir();subprocess.run(['git','init','-q',repo],check=True)
            out=[]
            for i in range(n):
                (repo/'source.txt').write_text(repo.name+str(i))
                subprocess.run(['git','-C',repo,'add','source.txt'],check=True)
                subprocess.run(['git','-C',repo,'-c','user.name=fixture','-c','user.email=test@example.invalid','commit','-qm','fixture'],check=True)
                out.append(subprocess.check_output(['git','-C',repo,'rev-parse','HEAD'],text=True).strip())
            return out
        repo=root/'main';donor=root/'donor'; base,head=make(repo,2);inputsha,=make(donor,1)
        with zipfile.ZipFile(create(repo,donor,root,head,base,inputsha,'macos','0.0.1')) as z:
            z.extractall(root/'src')
        dest=root/'restored'
        subprocess.run([sys.executable,root/'src/restore.py',dest],check=True)
        self.assertEqual((dest/'source.txt').read_text(),'main1')
        self.assertEqual((dest/'.upstream-inputs/source.txt').read_text(),'donor0')
        self.assertEqual(subprocess.check_output(['git','-C',dest,'show',base+':source.txt']),b'main0')

if __name__=='__main__':
    unittest.main()
