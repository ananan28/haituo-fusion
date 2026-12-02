"""Portable regression tests: real Git restores and packed/unpacked byte extraction."""
import importlib.util
import json
import pathlib
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile
from source_snapshot import create

P=pathlib.Path
spec=importlib.util.spec_from_file_location('pack',P(__file__).with_name('package-candidate.py'))
pack=importlib.util.module_from_spec(spec)
spec.loader.exec_module(pack)

class Packages(unittest.TestCase):
 def test_lipo_checks_compiled_input_before_arch_list(self):
    with tempfile.TemporaryDirectory() as d:
        helper=P(d)/'haituo-ocr'
        with patch.object(pack.subprocess,'run') as proc:
            with self.assertRaisesRegex(ValueError,'Missing compiled'): pack.verify_arm64(helper)
            proc.assert_not_called()
            helper.touch()
            proc.side_effect=subprocess.CalledProcessError(1,'lipo')
            with self.assertRaises(subprocess.CalledProcessError): pack.verify_arm64(helper)
            proc.assert_called_once_with(['lipo',helper,'-verify_arch','arm64'],check=True)

 def test_stale_visible_badges_are_stamped_and_no_other_bytes_change(self):
    oldroot,oldcand,oldlock=pack.ROOT,pack.CAND,pack.LOCK
    with tempfile.TemporaryDirectory() as t:
        root=P(t); app=root/'app'; pack.ROOT=root; pack.CAND=root/'cand'; pack.LOCK={'sealed':{}}
        try:
            for rel,labels in pack.BADGES.items():
                raw=('keep\r\n'+'\r\n'.join(labels)+'\nkeep').encode()
                source=(pack.CAND if rel.startswith('bundles/') else root/'src/app')/rel
                source.parent.mkdir(parents=True);source.write_bytes(raw)
                dest=app/rel;dest.parent.mkdir(parents=True);dest.write_bytes(raw)
                if rel.startswith('js/'): pack.LOCK['sealed'][rel]=pack.digest(source)
            expected=pack.stamp_badges(app)
            self.assertEqual(expected,pack.stamp_badges(app))
            for rel in expected:
                self.assertNotIn(b'1.5.0',(app/rel).read_bytes());self.assertIn(b'keep\r\n',(app/rel).read_bytes())
            dest.write_bytes(dest.read_bytes()+b'//unexpected')
            with self.assertRaisesRegex(ValueError,'input'): pack.stamp_badges(app)
        finally: pack.ROOT,pack.CAND,pack.LOCK=oldroot,oldcand,oldlock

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
