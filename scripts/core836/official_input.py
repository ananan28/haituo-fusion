"""Fetch a locked, complete official desktop distribution without starting Signal."""
import argparse, hashlib, json, pathlib, shutil, struct, subprocess, sys, tempfile, zipfile
P = pathlib.Path
HERE=P(__file__).resolve().parent
ROOT=HERE.parents[1]
LOCK=json.loads((HERE/'lock.json').read_bytes())

def require(flag,reason):
    if not flag: raise ValueError(reason)

def extract(target,source,destination):
    pin=LOCK['platformArchives'][target]
    require(source.stat().st_size==pin['bytes'],'Wrong archive size')
    with source.open('rb') as f:
        require(hashlib.file_digest(f,'sha256').hexdigest()==pin['sha256'],'Wrong official archive SHA256')
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        tmp=P(tmp)
        resources=tmp/'resources';resources.mkdir()
        if target=='macos':
            prefix='Signal.app/Contents/Resources/'
            with zipfile.ZipFile(source) as z:
                for info in z.infolist():
                    if not info.filename.startswith(prefix):continue
                    rel=info.filename[len(prefix):]
                    if rel!='app.asar' and not rel.startswith('app.asar.unpacked/'):continue
                    path=resources/rel
                    require(path.resolve().is_relative_to(resources),'Unsafe ZIP entry')
                    if info.is_dir():continue
                    path.parent.mkdir(parents=True,exist_ok=True)
                    with z.open(info) as src,path.open('xb') as dst:shutil.copyfileobj(src,dst)
        else:
            seven=shutil.which('7z') or shutil.which('7za')
            require(seven,'7-Zip required for the official Windows archive')
            # Signal now distributes architecture-specific NSIS executables. Different
            # 7-Zip handlers expose either the nested 7z or its payload directly.
            subprocess.run([seven,'x','-y','-o'+str(tmp),str(source.resolve()),'$PLUGINSDIR/app-64.7z','resources/app.asar','resources/app.asar.unpacked/*'],check=True)
            nested=tmp/'$PLUGINSDIR/app-64.7z'
            if nested.exists():subprocess.run([seven,'x','-y','-o'+str(tmp),str(nested),'resources/app.asar','resources/app.asar.unpacked/*'],check=True)
        raw=(resources/'app.asar').read_bytes()
        require(hashlib.sha256(raw).hexdigest()==pin['asarSha256'],'Wrong official ASAR')
        _,h,_,n=struct.unpack_from('<4I',raw);base=8+h
        require(16+n<=base<=len(raw),'Bad ASAR header')
        out=tmp/'app';out.mkdir()
        def walk(files,where):
            for name,node in files.items():
                require(name not in ('','.','..') and not any(ch in name for ch in '/\\:\x00'),'Invalid ASAR path')
                p=where/name
                if 'files' in node: p.mkdir();walk(node['files'],p);continue
                require('link' not in node,'Unexpected ASAR link')
                size=node['size']
                if node.get('unpacked'):
                    # Platform signing changes native file sizes after ASAR metadata was generated.
                    # Verify the final distributed bytes against the separately locked inventory.
                    rel=p.relative_to(out).as_posix();size,h=pin['unpacked'][rel]
                    b=(resources/'app.asar.unpacked'/rel).read_bytes()
                    require(hashlib.sha256(b).hexdigest()==h,'Wrong native file: '+rel)
                else:
                    start=base+int(node['offset']);require(base<=start<=start+size<=len(raw),'Bad ASAR offset')
                    b=raw[start:start+size]
                require(len(b)==size,'Bad ASAR entry size');p.write_bytes(b)
                if node.get('executable'):p.chmod(0o755)
        walk(json.loads(raw[16:16+n])['files'],out)
        require(json.loads((out/'package.json').read_bytes())['version']==LOCK['signal'],'Wrong packaged desktop version')
        require(json.loads((out/'node_modules/@signalapp/libsignal-client/package.json').read_bytes())['version']==LOCK['libsignal'],'Wrong native binding version')
        if destination.exists():raise ValueError('Destination exists: '+str(destination))
        out.rename(destination)

if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('--target',choices=['macos','windows'],default='macos' if sys.platform=='darwin' else 'windows');ap.add_argument('--archive',type=P);ap.add_argument('--destination',type=P,default=ROOT/'.build/official-app')
    a=ap.parse_args();a.destination.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=a.destination.parent) as temp:
        pin=LOCK['platformArchives'][a.target];f=a.archive
        if not f:
            f=P(temp)/pin['file']
            subprocess.run(['curl','--fail','--location','--silent','--show-error',
                            '--proto','=https','--proto-redir','=https','--connect-timeout','20',
                            '--max-time','300','--retry','2','--output',str(f),pin['url']],check=True)
        extract(a.target,f,a.destination)
    print('Verified complete official',a.target,LOCK['signal'],pin['sha256'])
