"""Build on the target OS, unpack the FINAL installer and verify runnable payload. Never publish."""
from platform_lock import load as platform_lock
import argparse
import hashlib
import json
import os
import pathlib
import platform
import plistlib
import runpy
import shutil
import struct
import subprocess
import sys
import tempfile
from update_policy import production

P = pathlib.Path
HERE = P(__file__).resolve().parent
ROOT = HERE.parents[1]
INPUT = ROOT / '.upstream-inputs'
APP = INPUT / 'macos/staging/app'
CAND = ROOT / '.build/core-port/candidate'
OUT = ROOT / '.build/core836-final'
DONOR = '9915aa5b18c20661e57eaa914b3f0bbda5064879'
VERSION = '1.8.9'
CORE = '8.37.0'
ELEC = '45.4.1'
LOCK = platform_lock()
PATCHED = {'bundles/main.js', 'bundles/preload/main.js', 'bundles/preload/wrapper.js'}
META = {'main':'bundles/main.js','version':CORE,'signalProtocolVersion':CORE,'haituoVersion':VERSION}
HOOK = b'HAITUO_WINDOWS_RUNTIME'
BADGES = {
    'bundles/preload/main.js': ('当前版本 1.5.0`','海拓 1.5.0`'),
    'js/caisheng-webview-preload.js': ('海拓 1.5.0 翻译设置',)
}

def stamp_badges(app):
    out = {}
    for rel, labels in BADGES.items():
        source = ((ROOT/'src/app') if rel.startswith('js/') else CAND)/rel
        raw = source.read_bytes()
        if rel in LOCK['sealed']:
            require(hashlib.sha256(raw).hexdigest()==LOCK['sealed'][rel],'Bad sealed source: '+rel)
        new = raw
        for label in labels:
            old = label.encode()
            require(raw.count(old)==1,'Ambiguous or missing release label: '+rel)
            new = new.replace(old,label.replace('1.5.0',VERSION).encode())
        require((app/rel).read_bytes() in (raw,new),'Unexpected staged release-label input: '+rel)
        (app/rel).write_bytes(new)
        out[rel]=hashlib.sha256(new).hexdigest()
    return out

def require(ok, why):
    if not ok:
        raise ValueError(why)

def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def git(path, *args):
    return subprocess.check_output(['git','-C',path,*args]).decode().strip()

def verify_arm64(binary):
    require(binary.is_file(), 'Missing compiled helper: '+str(binary))
    # Xcode lipo consumes all tokens after -verify_arch as architecture names.
    subprocess.run(['lipo',binary,'-verify_arch','arm64'],check=True)

def expected(app, target):
    expected = {}
    for rel, (_, h) in LOCK['upstream'].items():
        expected[rel] = digest(CAND/rel) if rel in PATCHED else h
    rel='config/production.json'
    original=(ROOT/'.build/core-port'/CORE/rel).read_bytes()
    expected[rel]=hashlib.sha256(production(original,LOCK['upstream'][rel][1])).hexdigest()
    expected.update(LOCK['sealed'])
    expected.update(stamp_badges(app))
    if target=='windows':
        expected.pop('native/WindowHelper.cs')
        expected['native/HaituoWindowHelper.exe'] = digest(app/'native/HaituoWindowHelper.exe')
    else:
        for name in ('haituo-ocr','haituo-screen-capture'):
            binary = app/'native'/name
            verify_arm64(binary)
            expected['native/'+name]=digest(binary)
    for rel in ('background.html','stylesheets/manifest.css'):
        expected[rel]=digest(app/rel)
    # Do not use the just-unpacked tarball to define its own expected bindings.
    # All these production files have independently tracked counterparts in the pinned 8.36 donor.
    lib='node_modules/@signalapp/libsignal-client/dist'
    reference=ROOT/'.build/official-app'
    refs={p.relative_to(reference).as_posix():digest(p) for p in (reference/lib).rglob('*.js')}
    require(set(refs)=={p.relative_to(app).as_posix() for p in (app/lib).rglob('*.js')},'Libsignal binding set differs from pin')
    expected.update(refs)
    if target=='macos':
        # Check that the production runtime JS supply actually survives packaging.
        for path in (reference/'node_modules').rglob('*'):
            if path.is_file() and path.suffix in {'.js','.mjs','.cjs'}:
                expected[path.relative_to(reference).as_posix()]=digest(path)
    for path in (app/'node_modules').rglob('*.node'):
        rel=path.relative_to(app).as_posix()
        expected[rel]=LOCK['platformArchives'][target]['unpacked'][rel][1]
    require(any(k.startswith('node_modules/@signalapp/libsignal-client/dist/') for k in expected),'libsignal bindings missing')
    require(set(p.relative_to(app).as_posix() for p in (app/'js').rglob('*') if p.is_file())
            == {k for k in LOCK['sealed'] if k.startswith('js/')},'Unexpected or missing runtime JS integration')
    for rel, h in expected.items():
        require(digest(app/rel)==h, 'Staging digest changed: '+rel)
    for rel in PATCHED:
        require(HOOK not in (app/rel).read_bytes(), 'Test hook in '+rel)
    for name in ('sqlcipher','libsignal-client','ringrtc'):
        require(any(k.startswith('node_modules/@signalapp/'+name+'/') and k.endswith('.node') for k in expected),
                'No native binary: '+name)
    return expected

class Asar:
    """Read Electron Pickle/ASAR, including external native objects (never execute)."""
    def __init__(self,path):
        self.path=path
        self.nodes={}
        with path.open('rb') as f:
            _, header_size, _, n=struct.unpack('<4I',f.read(16))
            self.base=8+header_size
            require(16+n <= self.base <= path.stat().st_size,'Invalid asar header')
            tree=json.loads(f.read(n))
        def walk(files,prefix):
            for name,v in files.items():
                require(name not in ('.','..','') and not any(c in name for c in '/\\:\x00'),'Invalid ASAR path')
                key=prefix+name
                if 'files' in v:
                    walk(v['files'],key+'/')
                else:
                    self.nodes[key]=v
        walk(tree['files'],'')
    def read(self,key):
        node=self.nodes[key]
        if node.get('unpacked'):
            data=(P(str(self.path)+'.unpacked')/key).read_bytes()
        else:
            with self.path.open('rb') as f:
                start=int(node['offset'])
                size=int(node['size'])
                require(0<=start and 0<=size and self.base+start+size<=self.path.stat().st_size,'Invalid ASAR extent: '+key)
                f.seek(self.base+start)
                data=f.read(size)
        require(len(data)==node['size'],'ASAR size mismatch: '+key)
        return data

def shipped_runtime(payload,target):
    if target=='macos':
        bundle=payload/'海拓.app/Contents'
        info=plistlib.loads((bundle/'Info.plist').read_bytes())
        exe=bundle/'MacOS'/info['CFBundleExecutable']
    else:
        exe=payload/'海拓.exe'
    raw=subprocess.check_output([exe,'-p',"JSON.stringify({electron:process.versions.electron,platform:process.platform,arch:process.arch})"],
                                env={**os.environ,'ELECTRON_RUN_AS_NODE':'1'},timeout=45,text=True)
    versions=json.loads(raw)
    expected={'electron':ELEC,'platform':'darwin' if target=='macos' else 'win32','arch':'arm64' if target=='macos' else 'x64'}
    require(versions==expected, 'Wrong shipped runtime: '+repr(versions))
    return versions

def inspect(archive, expected_files):
    require({k for k in archive.nodes if k.startswith('js/')} ==
            {k for k in expected_files if k.startswith('js/')}, 'Wrong shipped JS modules')
    require({k for k in archive.nodes if k.startswith('bundles/')} ==
            {k for k in LOCK['upstream'] if k.startswith('bundles/')}, 'Wrong shipped bundle set (probe/boot code?)')
    require(json.loads(archive.read('config/production.json'))['updatesEnabled'] is False,'Upstream updater enabled in installer')
    require(json.loads(archive.read('config/local-production.json')).get('updatesEnabled',False) is False,'Local override enables upstream updater')
    fields=json.loads(archive.read('package.json'))
    for k,v in META.items():
        require(fields.get(k)==v,'Wrong shipped package.json '+k)
    require(fields['dependencies']['@signalapp/libsignal-client']==json.loads(
        archive.read('node_modules/@signalapp/libsignal-client/package.json'))['version'],'Wrong shipped libsignal version')
    rows={}
    for rel,h in sorted(expected_files.items()):
        actual=hashlib.sha256(archive.read(rel)).hexdigest()
        print(f'{rel} shipped_sha256={actual} expected_sha256={h} match={str(actual==h).lower()}',flush=True)
        require(actual==h,'Shipped content mismatch: '+rel)
        rows[rel]=actual
    return rows

def extract(installer,payload,target):
    if target=='macos':
        with tempfile.TemporaryDirectory() as mnt:
            subprocess.run(['hdiutil','attach','-readonly','-nobrowse','-mountpoint',mnt,installer],check=True)
            try:
                bundle=payload/'海拓.app'
                subprocess.run(['ditto',P(mnt)/bundle.name,bundle],check=True)
            finally:
                subprocess.run(['hdiutil','detach',mnt],check=True)
        subprocess.run(['codesign','--verify','--deep','--strict',bundle],check=True)
        require(plistlib.loads((bundle/'Contents/Info.plist').read_bytes())['CFBundleShortVersionString']==VERSION,'Wrong Finder version')
        return bundle/'Contents/Resources/app.asar'
    seven=shutil.which('7z') or shutil.which('7za')
    if not seven:
        seven=str(INPUT/'.build/tools/node_modules/7zip-bin/win/x64/7za.exe')
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([seven,'x','-y','-o'+tmp,installer,'$PLUGINSDIR/app-64.7z'],check=True)
        subprocess.run([seven,'x','-y','-o'+str(payload),P(tmp)/'$PLUGINSDIR/app-64.7z'],check=True)
    require((payload/'海拓.exe').is_file(),'Missing shipped Windows application')
    return payload/'resources/app.asar'

def build(source):
    require((sys.platform, platform.machine().lower()) in [('darwin','arm64'),('win32','amd64'),('win32','x86_64')],'Native Mac arm64 / Windows x64 required')
    target='macos' if sys.platform=='darwin' else 'windows'
    commit=git(ROOT,'rev-parse','HEAD')
    for repo in (ROOT,INPUT):
        require(not git(repo,'status','--porcelain','--untracked-files=no'),'Tracked source changes: '+str(repo))
    require(git(INPUT,'rev-parse','HEAD')==DONOR,'Unpinned donor checkout')
    require(not git(ROOT,'ls-files','--others','--exclude-standard','--','scripts/core836'), 'Untracked port scripts')
    # Never let a failed invocation leave an earlier verified payload at the canonical path.
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)
    # The pinned functions here package an existing directory. NEVER call prepare() again:
    # doing so would silently swap the adapted candidate back to the donor shell.
    api=runpy.run_path(str(INPUT/'scripts/build.py'))
    require(LOCK['electron']==ELEC,'Wrong Electron pin')
    api['CFG']['tools']['electron']=ELEC
    if target=='macos':
        # This directory is already a complete official production distribution.
        # Running npm dependency pruning against publisher workspace metadata attempts
        # to install/remove modules that Signal bundled at compile time.
        original_run=api['run']
        def run_pinned(args,**kwargs):
            if len(args)>1 and str(args[0])=='node' and '@electron/packager/' in str(args[1]):
                args=[*args,'--no-prune']
            return original_run(args,**kwargs)
        api['macos'].__globals__['run']=run_pinned
    api['CFG']['versions'][target]=VERSION
    pkgpath=APP/'package.json'
    pkg=json.loads(pkgpath.read_bytes())
    for k in ('version','main','signalProtocolVersion'):
        require(pkg.get(k)==META[k],'Wrong input package.json '+k)
    pkg['haituoVersion']=VERSION
    pkgpath.write_text(json.dumps(pkg,ensure_ascii=False),encoding='utf8')
    if target=='windows':
        # Rebuild from locked source even on a repeated invocation; never trust an old .exe.
        shutil.copy2(ROOT/'src/app/native/WindowHelper.cs',APP/'native/WindowHelper.cs')
        require(digest(APP/'native/WindowHelper.cs')==LOCK['sealed']['native/WindowHelper.cs'],'Unexpected WindowHelper.cs')
        subprocess.run([sys.executable,INPUT/'scripts/prepare-helper.py'],cwd=INPUT,check=True)
    exp=expected(APP,target)
    installer=INPUT/target/'out'/('海拓-'+VERSION+'-arm64.dmg' if target=='macos' else 'Haituo-'+VERSION+'-Windows-x64-Setup.exe')
    installer.unlink(missing_ok=True)
    api[target](APP,INPUT/'.build/tools')
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        work=P(tmp)
        payload=work/'payload'
        payload.mkdir()
        archive=extract(installer,payload,target)
        runtime=shipped_runtime(payload,target)
        api['check_asar_contents'](archive,APP,target)
        archive_reader=Asar(archive)
        rows=inspect(archive_reader,exp)
        voice_reader=work/'shipped-preload-for-voice.cjs'
        voice_reader.write_bytes(archive_reader.read('bundles/preload/main.js'))
        subprocess.run(['node',ROOT/'scripts/core836/check-signal-voice-read.cjs',voice_reader],check=True,timeout=45)
        main_for_adapters=work/'installed-main-adapters.cjs'
        main_for_adapters.write_bytes(archive_reader.read('bundles/main.js'))
        subprocess.run(['node',ROOT/'scripts/core836/check-text-adapters.cjs',main_for_adapters,APP],check=True,timeout=45)
        name='Haituo-'+VERSION+'-'+('macOS-arm64' if target=='macos' else 'Windows-x64-Setup')+'-'+commit[:8]+installer.suffix
        final=work/name
        shutil.copy2(installer,final)
        require(digest(final)==digest(installer),'Candidate copy mismatch')
        record={'status':'bytes-verified-only','releaseApproval':False,'commit':commit,'baseline':LOCK['base'],
                'donor':DONOR,'version':VERSION,'core':CORE,'electron':ELEC,'target':target,'shippedRuntime':runtime,
                'installer':name,'sha256':digest(final),'asar':digest(archive),'files':rows,
                'upstreamSignalCommit':LOCK['officialCommit'],'upstreamArchive':LOCK['platformArchives'][target]['sha256'],
                'nativeAccountAcceptance':'UNTESTED_BY_PACKAGING'}
        if source:
            from source_snapshot import create
            src=create(ROOT,INPUT,work,commit,LOCK['base'],DONOR,target,VERSION)
            record['source']={'name':src.name,'sha256':digest(src)}
        (work/'candidate.json').write_text(json.dumps(record,indent=2,ensure_ascii=False)+'\n',encoding='utf8')
        for p in list(work.iterdir()):
            p.rename(OUT/p.name)
    print(f'Verified installer payload only: {name} {record["sha256"]}')

if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8',errors='backslashreplace')
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--source',action='store_true',help='Also archive an offline checkout of the exact three source inputs')
    build(p.parse_args().source)
