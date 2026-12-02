#!/usr/bin/env python3
"""Build from editable src/app only; never restore an old repository or archive."""
import argparse, hashlib, io, json, os, pathlib, platform, plistlib, shutil, subprocess, sys, tarfile, urllib.request, urllib.error, time
ROOT = pathlib.Path(__file__).resolve().parent.parent
os.chdir(ROOT)
CFG = json.loads((ROOT/'project.json').read_text(encoding='utf-8'))

def run(args, **kwargs):
    args = [str(v) for v in args]
    if os.name == 'nt' and args[0] in ('npm', 'node'):
        # CreateProcess does not apply PATHEXT, so a bare 'node'/'npm' only
        # works when the .exe is on PATH; resolve .cmd shims explicitly.
        binary = shutil.which(args[0])
        args = [binary or args[0] + ('.cmd' if args[0] == 'npm' else ''), *args[1:]]
    print('Running:', ' '.join(args), flush=True)
    subprocess.run(args, check=True, **kwargs)

def npm_git_flag():
    # npm ≥12 refuses git dependencies unless explicitly allowed; npm ≤11 has
    # no such switch. Detect the major version so both install paths work.
    if os.name == 'nt':
        binary = shutil.which('npm.cmd') or shutil.which('npm') or 'npm.cmd'
    else:
        binary = shutil.which('npm') or 'npm'
    try:
        version = subprocess.run([binary, '--version'], capture_output=True, text=True, check=True).stdout.strip()
    except Exception:
        return []
    return ['--allow-git=all'] if int(version.split('.')[0]) >= 12 else []

def fetch(url):
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=90) as response:
                return response.read()
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            if isinstance(error, urllib.error.HTTPError) and error.code not in [408,429,500,502,503,504]:
                raise
            if attempt == 3:
                raise
            print(f'Temporary dependency download failure; retry {attempt+1}/3: {url}',flush=True)
            time.sleep(2 ** (attempt + 1))

def install_archive(data, dest, prefix=''):
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        for member in archive.getmembers():
            if not member.isfile() or not member.name.startswith(prefix):
                continue
            target = dest/member.name[len(prefix):]
            if not target.resolve().is_relative_to(dest.resolve()):
                raise ValueError('Unsafe archive member')
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.extractfile(member).read())
            target.chmod(member.mode)

def check_staged_modules(app):
    """Fail while staging is cheap: every declared module must be on disk, natives with their binary.

    Signal's package.json declares four `workspace:*` dependencies whose resolved contents only exist inside
    Signal's monorepo, so no installer fills them here — prepare() stages them straight out of src/app/node_modules
    and re-fetches the native ones from registry tarballs. If a tarball ever arrives without prebuilds, or a
    folder stops being tracked, the installer inherits a crash on first start. The cheapest moment to learn that
    is before packaging, not at the runtime gate 15 minutes later.
    """
    metadata = json.loads((app/'package.json').read_text(encoding='utf-8'))
    mods = app/'node_modules'
    declared = sorted(set(metadata.get('dependencies') or {}) | set(metadata.get('optionalDependencies') or []))
    absent = [name for name in declared if not (mods/name/'package.json').exists()]
    silent = [name for name in REQUIRED_NATIVE_MODULES
              if not (mods/name).is_dir() or not any(f.suffix == '.node' for f in (mods/name).rglob('*.node'))]
    print(f'staged {len(declared) - len(absent)}/{len(declared)} declared modules, '
          f'{sum(1 for f in mods.rglob("*.node"))} native binaries on disk', flush=True)
    if absent or silent:
        lines = ['The staged app folder cannot run Signal:']
        if absent:
            lines.append(f'  no package.json for: {", ".join(absent)}')
        if silent:
            lines.append(f'  no .node binary under: {", ".join(silent)}')
        raise SystemExit('\n'.join(lines))

def prepare(target):
    app = ROOT/'macos/staging/app'
    if app.exists():
        shutil.rmtree(app)
    shutil.copytree(ROOT/'src/app', app, symlinks=True)
    mods = app/'node_modules'
    native = CFG['native'][target]
    for name in native:
        dest = mods/name
        version = json.loads((dest/'package.json').read_text(encoding='utf-8'))['version']
        meta = json.loads(fetch('https://registry.npmjs.org/'+name.replace('/', '%2f')+'/'+version))
        data = fetch(meta['dist']['tarball'])
        assert hashlib.sha1(data).hexdigest() == meta['dist']['shasum'], name
        install_archive(data, dest, 'package/')
    dest = mods/'@signalapp/ringrtc'
    pkg = json.loads((dest/'package.json').read_text(encoding='utf-8'))
    data = fetch(pkg['config']['prebuildUrl'].replace('${npm_package_version}', pkg['version']))
    assert hashlib.sha256(data).hexdigest() == pkg['config']['prebuildChecksum']
    install_archive(data, dest)
    tools = ROOT/'.build/tools'
    tools.mkdir(parents=True, exist_ok=True)
    # Deterministic tool install: the committed lockfile pins the full
    # transitive tree so a fresh machine resolves the exact same versions.
    deps = {
        'electron-builder': CFG['tools']['electron-builder'],
        '@electron/packager': CFG['tools']['packager'],
        'tar': CFG['tools']['tar'],
    }
    (tools/'package.json').write_text(json.dumps({'private': True, 'dependencies': deps}, indent=2), encoding='utf-8')
    committed_lock = ROOT/'scripts/tools-package-lock.json'
    if not committed_lock.exists():
        raise SystemExit('scripts/tools-package-lock.json is missing; restore it from the repository — it pins the build-tool dependency tree.')
    shutil.copy2(committed_lock, tools/'package-lock.json')
    run(['npm','ci','--prefix',tools,'--ignore-scripts','--no-audit','--no-fund',*npm_git_flag()])
    nested = dest/'node_modules'
    nested.mkdir(exist_ok=True)
    for path in (tools/'node_modules').iterdir():
        if path.name in ['tar','@isaacs','chownr','minipass','minizlib','yallist']:
            if path.is_dir():
                shutil.copytree(path, nested/path.name, dirs_exist_ok=True)
    if target == 'macos':
        run(['swiftc','-O',app/'native/haituo-ocr.swift','-o',app/'native/haituo-ocr'])
        run(['swiftc','-parse-as-library','-O','-target','arm64-apple-macos13.0',app/'native/haituo-screen-capture.swift','-o',app/'native/haituo-screen-capture'])
    if target == 'windows':
        # Windows used to stage a re-spliced bundle here (scripts/prepare-windows.py). The core is official
        # bytes now, so staging is just the copy above plus the natives fetched below; scripts/test-project.py
        # and the runtime hook still exercise the same packaging path.
        pass
    run(['node','scripts/test-native-ocr.cjs',app])
    check_staged_modules(app)
    # check_staged_modules proves the files are on disk; this proves they actually load. bundles/main.js
    # requires its module list at top level, so one addon that cannot find its .node inside the staged folder
    # is an installer whose main process dies before a window exists (CI run 46383524639, Windows).
    run(['node','scripts/staged-native-load.cjs',app])
    stamp_versions(app, target)
    # Both preloads Electron loads at page level, syntax-checked inside the staged tree: a missing
    # js/haituo-page-preload.js is not a cosmetic loss — it is the window of a release whose page cannot reach the
    # main process at all, because background.html's CSP refuses the protocol route (run 46394220306).
    for rel in ['js/caisheng-webview-preload.js', 'js/haituo-page-preload.js']:
        run(['node', '--check', app / rel])
    check_official_bundles(app)
    return app, tools

UPSTREAM = json.loads((ROOT/'scripts/signal-upstream.json').read_text(encoding='utf-8'))
# The two files Electron actually loads out of bundles/. Neither is edited by this build any more, which is
# the whole point of the injection architecture: features live in js/haituo-*.js and the boot/bridge/renderer
# layers, and scripts/check-signal-frozen.py guarantees the core is official.
OFFICIAL_BUNDLES = ['bundles/main.js','bundles/preload/main.js']
# The three modules Signal cannot open a window without, and each one only works if its platform binary came
# along: sqlcipher and libsignal load through node-gyp-build out of prebuilds/<platform>/, ringrtc through the
# archive prepare() fetches from the package's own prebuildUrl. The publisher's 1.6.9 archive is the proof this
# matters — its app.asar held 20 such binaries across six platforms each, because a message database that
# cannot load is not a chat client.
REQUIRED_NATIVE_MODULES = ['@signalapp/sqlcipher', '@signalapp/libsignal-client', '@signalapp/ringrtc']
_NODE_GRAMMAR = None

def node_parses_await_using():
    """Ask this runner's node whether it knows 'await using', instead of assuming either answer.

    Signal 8.36.0's preload uses it three times — raw bytes 377423, 380030 and 989825 of
    bundles/preload/main.js, all in the save-attachment path — and V8 only gained explicit resource
    management after the 12.4 that Node 22.23.2 ships, so `node --check` on the publisher's own valid bytes
    printed `SyntaxError: Unexpected identifier 't'` on both build runners in run 46361594184. The shipped
    runtime is electron 44.1.0 (project.json tools.electron), whose V8 is much newer; the "does it run"
    verdict belongs to scripts/run-capture-ui.py, which boots the staged app.
    """
    global _NODE_GRAMMAR
    if _NODE_GRAMMAR is None:
        probe = ROOT/'.build/node-syntax-probe.js'
        probe.parent.mkdir(parents=True, exist_ok=True)
        probe.write_text('async function h(){await using x={async [Symbol.asyncDispose](){}}};h();',encoding='utf-8')
        # A machine with no node on PATH (a desktop checkout, which is where most of this is read) has to answer
        # "this toolchain cannot parse-check" rather than raise: the byte hash below is the check that matters,
        # and it ran to completion on every one of those machines until this probe was added.
        try:
            _NODE_GRAMMAR = subprocess.run([shutil.which('node') or 'node','--check',str(probe)],capture_output=True).returncode == 0
        except FileNotFoundError:
            _NODE_GRAMMAR = False
        probe.unlink()
    return _NODE_GRAMMAR

def check_official_bundles(app):
    """Prove the staged core is the committed core is Signal's core, then parse it when the toolchain can.

    For a file this build must not touch, "does it parse" is the weaker question: it passes on any
    syntax-preserving damage — a truncated tail, a re-encoded chunk, the CRLF checkout that run 46361594184
    caught on Windows (its 'module-message__author' measured 502 positions late) — and it fails on bytes
    that are fine. Hashing both copies against scripts/signal-upstream.json catches all of that, on every
    platform, and keeps the offsets the preflight suites and the anchors rest on honest.
    """
    for rel in OFFICIAL_BUNDLES:
        entry = UPSTREAM['entries'].get(rel)
        if not entry:
            raise SystemExit(f'{rel} is missing from scripts/signal-upstream.json; the Signal core cannot be verified')
        size, digest = entry
        for label, path in (('repository',ROOT/'src/app'/rel),('staged',app/rel)):
            data = path.read_bytes()
            got = hashlib.sha256(data).hexdigest()
            if len(data) != size or got != digest:
                raise SystemExit(f'{label} {rel} is not Signal {UPSTREAM["signalVersion"]} bytes any more: '
                                 f'{len(data)} {got}, the manifest says {size} {digest}')
        if node_parses_await_using():
            run(['node','--check',app/rel])
        else:
            print(f'{rel} verified byte-for-byte against scripts/signal-upstream.json; node --check skipped because '
                  f'this node predates "await using", which Signal 8.36.0 ships (electron {CFG["tools"]["electron"]} parses it)',flush=True)

def stamp_versions(app, target):
    """Give a staged app directory its release identity. Split out of prepare() so a test can run the real
    stamping code instead of re-deriving it; scripts/capture-ui-electron.cjs then checks the same result
    inside the shipped asar."""
    import re
    release = CFG['versions'][target]
    pkgpath = app/'package.json'
    pkg = json.loads(pkgpath.read_text(encoding='utf-8'))
    # Signal reads its own version out of this file for the registration UA, so pkg['version'] stays the
    # publisher's number; haituoVersion is what the installer metadata and the settings badge carry.
    pkg['signalProtocolVersion'] = CFG['signalProtocolVersion']
    pkg['haituoVersion'] = release
    pkgpath.write_text(json.dumps(pkg, ensure_ascii=False, indent=2), encoding='utf-8')
    # The badge lives in our own preload (its header reads "海拓 X.Y.Z 翻译设置"). bundles/** are official bytes
    # and must stay that way, so only js/ is rewritten — and the substitution is asserted, because a silent
    # no-op would ship a stale version and nothing else would notice.
    for rel in ['js/caisheng-webview-preload.js']:
        target_file = app/rel
        text = target_file.read_text(encoding='utf-8')
        text = re.sub(r'(当前版本 |海拓 )\d+\.\d+\.\d+', lambda m: m.group(1) + release, text)
        if release not in text:
            # ASCII only: this fires on a Windows runner where a non-ASCII SystemExit message arrives as mojibake.
            raise SystemExit(f'{rel} lost its "Haituo <version>" settings badge text, cannot stamp {release}')
        target_file.write_text(text, encoding='utf-8')
    return release

# Marker unique to the injected windows/runtime-test-hook.js. The release
# check must NOT scan for HAITUO_MESSAGE_TEST: that env var is read by
# product code (message-test protocol handlers live in main.js), so scanning
# for it would flag every legitimate build and make the sanity check a
# tautology.
WINDOWS_TEST_HOOK_MARKERS = [b'HAITUO_WINDOWS_RUNTIME']

def inject_windows_test_hook(app):
    target = app/'bundles/main.js'
    hook = (ROOT/'windows/runtime-test-hook.js').read_text(encoding='utf-8')
    target.write_text(target.read_text(encoding='utf-8')+'\n'+hook, encoding='utf-8')
    run(['node','--check',target])

def windows_unpacked_asar():
    return ROOT/'windows/out/win-unpacked/resources/app.asar'

def check_windows_package(marker_present):
    # Inspect the final asar that ships in the installer, not the source
    # switches: the release package must never contain the runtime test hook.
    data = windows_unpacked_asar().read_bytes()
    found = any(marker in data for marker in WINDOWS_TEST_HOOK_MARKERS)
    if marker_present and not found:
        raise SystemExit('Test build sanity check failed: runtime test hook missing from app.asar')
    if not marker_present and found:
        raise SystemExit('Release package check failed: runtime test hook present in the final app.asar')

def asar_paths(archive):
    """Every path an app.asar stores, directories included, read from its own directory header.

    The container is a Pickle: four little-endian uint32 (block size, header size, header object size, string
    size) and then the uncompressed JSON tree, whose "files" objects nest one level per path segment. Only the
    string size is trusted for the slice; if the archive ever grows a checksum field the window is widened and
    json.raw_decode still stops exactly at the header's closing brace. Grepping the whole file for a module
    name instead would match the string inside a bundled require() call, which is how a gate becomes a
    tautology — that is precisely why the last Windows build could pass a "the code is in there" check while
    shipping a node_modules-free archive.
    """
    data = archive.read_bytes()
    start = data.find(b'{"files":')
    if start < 0:
        raise SystemExit(f'{archive.name} has no asar directory header — is it really an asar?')
    declared = int.from_bytes(data[start - 4:start], 'little') if start >= 4 else 0
    for size in (declared, len(data) - start):
        if size <= 0 or start + size > len(data):
            continue
        try:
            header, _ = json.JSONDecoder().raw_decode(data[start:start + size].decode('utf-8'))
        except (UnicodeDecodeError, ValueError):
            continue
        if isinstance(header, dict) and 'files' in header:
            paths = set()

            def walk(node, prefix):
                for name, child in (node.get('files') or {}).items():
                    path = f'{prefix}/{name}' if prefix else name
                    paths.add(path)
                    walk(child, path)

            walk(header, '')
            return paths
    raise SystemExit(f'Cannot parse the asar directory header of {archive}')


def check_asar_contents(archive, app, label):
    """Refuse an installer that cannot start: the archive must carry every module the app declares."""
    paths = asar_paths(archive)
    metadata = json.loads((app/'package.json').read_text(encoding='utf-8'))
    declared = sorted(set(metadata.get('dependencies') or {}) | set(metadata.get('optionalDependencies') or {}))
    missing = [name for name in declared if f'node_modules/{name}' not in paths]
    archived = set()
    for path in paths:
        parts = path.split('/')
        if parts[0] != 'node_modules' or len(parts) < 2 or parts[1].startswith('.'):
            continue
        archived.add(parts[1] + '/' + parts[2] if parts[1].startswith('@') and len(parts) > 2 else parts[1])
    no_binary = [f'node_modules/{name}' for name in REQUIRED_NATIVE_MODULES
                 if not any(p.startswith(f'node_modules/{name}/') and p.endswith('.node') for p in paths)]
    print(f'{label} app.asar holds {len(paths)} paths and {len(archived)} node_modules packages '
          f'({len(declared)} declared by the app)', flush=True)
    if missing or no_binary:
        lines = [f'The {label} app.asar is not runnable, so it is not a candidate for delivery:']
        if missing:
            lines.append(f'  declared modules missing from the archive: {", ".join(missing)}')
            lines.append(f'  packages the archive does hold: {", ".join(sorted(archived))}')
        if no_binary:
            lines.append(f'  modules with no .node binary in the archive: {", ".join(no_binary)}')
        raise SystemExit('\n'.join(lines))


def check_windows_asar_contents(app=None):
    app = app or ROOT/'macos/staging/app'
    check_asar_contents(windows_unpacked_asar(), app, 'Windows')

def ensure_electron_dist():
    # Download the Electron runtime ourselves with verification instead of
    # letting electron-builder's multipart downloader fetch it: a corrupt
    # download manifests far later as a missing electron.exe during rename.
    # electron-builder treats this directory as its download cache, so once
    # the verified zip exists no network access is needed for this step.
    import zipfile
    version = CFG['tools']['electron']
    dist = ROOT/'.build/electron-dist'
    dist.mkdir(parents=True, exist_ok=True)
    zip_name = f'electron-v{version}-win32-x64.zip'
    target = dist/zip_name
    if target.exists():
        try:
            with zipfile.ZipFile(target) as archive:
                assert 'electron.exe' in archive.namelist() and archive.testzip() is None
            return dist
        except Exception:
            target.unlink()
    url = f'https://github.com/electron/electron/releases/download/v{version}/{zip_name}'
    print(f'Downloading Electron runtime {version} (verified, single stream): {url}', flush=True)
    data = fetch(url)
    staging = target.with_name(zip_name + '.part')
    staging.write_bytes(data)
    with zipfile.ZipFile(staging) as archive:
        assert 'electron.exe' in archive.namelist() and archive.testzip() is None, 'electron runtime zip failed verification'
    staging.rename(target)
    print(f'Electron runtime verified: {target} ({len(data)} bytes)', flush=True)
    return dist

def windows_builder_config(app, dist):
    """The electron-builder document for the Windows installer, returned as one value so a test can read it.

    Run 46362886323 died on this dictionary: `configuration has an unknown property 'version'`. electron-builder
    validates its config against a schema whose root has no version key at all (app-builder-lib 26.0.12
    package/scheme.json, 85 root properties, additionalProperties=false), so a version we invent there is not
    ignored — it stops the build. The release number still reaches the installer, through a different door:
    appInfo.buildVersion is a config key, and NsisTarget.js:376 writes `FileVersion "${appInfo.buildVersion}"`
    while winPackager.js:131 falls back to it for the executable's version.

    What does NOT change is appInfo.version, which is the staged package.json's version — 8.36.0, the number
    Signal builds its registration UA from, and the file non-negotiable 1 forbids us to rewrite. Anything that
    still reads appInfo.version (`${version}` in a name template, ProductVersion at NsisTarget.js:373, the
    Add/Remove-Programs DisplayVersion) therefore reports the protocol core. That is why the artifact name below
    spells the release out instead of interpolating ${version}: the delivered file has to be
    Haituo-1.7.5-Windows-x64-Setup.exe, and scripts/version-model.test.cjs reads this dictionary to prove it.

    `files` is not decoration — it is the reason the installer can open a database at all. Run 46365991383
    packaged a Windows app.asar with no node_modules in it, so the very first thing Signal's main process does,
    `require('@signalapp/sqlcipher')`, threw MODULE_NOT_FOUND at step 9. Without a `files` key electron-builder
    adds `!**/node_modules/**` (fileMatcher.js:126-137) and instead copies dependency folders from a tree it
    computes by shelling out `npm list -a --include prod --include optional --omit dev --json`
    (npmNodeModulesCollector.js:13-15, appFileCopier.js:146-147). That collector walks npm's own resolved edges,
    and four of Signal's ten dependencies are published as `workspace:*` — a monorepo protocol that means
    "whatever the Signal workspace held". Outside that workspace npm cannot produce an edge for them, so nothing
    on that side of the tree is collected, and the exclusion drops the rest.

    The escape hatch that comment used to describe — adding a `files` *pattern* mentioning node_modules, which
    makes electron-builder splice its exclusion before it (issue #1741) — does not work, and run 46368561311 is
    what proved it: with `files: ['**/*', <a node_modules pattern>]` the archive still came out at 936 paths and
    zero node_modules packages. The reason is one level below the patterns. `computeFileSets` (appFileCopier.js:
    104-113) walks the app folder with `walk(from, filter)`, and that filter returns false for the entry literally
    named node_modules (util/filter.js:43) because createFilter hard-codes it; `walk` then drops any directory the
    filter rejects without entering it (builder-util/src/fs.ts:114). The root folder is therefore pruned before
    any inclusive pattern can be considered, so no spelling inside `files: [...]` as a string can reach it.

    The door that does work is the object form of a `files` entry. Each `{from,to,filter}` item becomes its own
    FileMatcher whose `from` is resolved against the app dir (fileMatcher.js:245-246), so the walk starts *inside*
    node_modules and the relative paths begin at the package names — the hard-coded rejection never fires.
    `getDestinationPath` (appFileCopier.js:24-31) then re-bases those paths under `app.asar/node_modules`, and
    asarUtil re-relativises them against the archive root (asar/asarUtil.js:119), which is where Signal's require
    looks. `getNodeModuleFileMatcher` takes only negated string patterns and skips mappings whose `from` is not
    the app root (fileMatcher.js:196-208), so this entry cannot smuggle an exclusion into the npm-collected set
    either; the default matcher keeps its `!**/node_modules/**` and the two routes never duplicate.
    """
    release = CFG['versions']['windows']
    return {
        'appId':'com.haituo.desktop','productName':'海拓',
        # Haituo's release number, for the installer's FileVersion. Not the app's own version: that stays
        # Signal's, in the staged package.json, where Signal reads it for its user agent.
        'buildVersion':release,
        'protocols':[{'name':'Haituo Signal verification','schemes':['sgnl','signalcaptcha']}],
        'directories':{'app':str(app),'output':'windows/out','buildResources':str(ROOT/'windows/installer')},
        'electronVersion':CFG['tools']['electron'],'electronDist':str(dist),'npmRebuild':False,
        # See the docstring: the mapping is what keeps node_modules in the archive. A string pattern cannot.
        'files':['**/*',{'from':'node_modules','to':'node_modules','filter':['**/*']}],
        'asar':True,'asarUnpack':['**/*.node','**/*.dll','native/*.exe','native/*.ps1'],
        'win':{'target':[{'target':'nsis','arch':['x64']}],
               'icon':str(app/'build/icons/win/icon.ico'),'signAndEditExecutable':False},
        'nsis':{'include':str(ROOT/'windows/installer/installer.nsh'),'deleteAppDataOnUninstall':False,'oneClick':False,'perMachine':False,'allowToChangeInstallationDirectory':True,
                'createDesktopShortcut':True,
                # Control-panel entry. Its default is `${productName} ${version}`, and ${version} is the version in
                # the staged package.json — deliberately Signal's, because Signal builds its registration user
                # agent from that field. Left alone, Add/Remove Programs would read 海拓 8.36.0 while the file name,
                # the FileVersion and the settings badge all say 1.7.5.
                'uninstallDisplayName':'海拓 '+release,
                # Literal, not ${version}: see the docstring. ${arch} and ${ext} are still electron-builder's macros.
                'artifactName':'Haituo-'+release+'-Windows-${arch}-Setup.${ext}'}
    }

def windows(app, tools):
    run([sys.executable,'scripts/prepare-helper.py'])
    run(['powershell.exe','-NoProfile','-ExecutionPolicy','Bypass','-File','scripts/test-uninstall.ps1'])
    builder = windows_builder_config(app, ensure_electron_dist())
    p = ROOT/'.build/windows-builder.json'
    p.write_text(json.dumps(builder, ensure_ascii=False, indent=2), encoding='utf-8')
    env = {**os.environ,'CSC_IDENTITY_AUTO_DISCOVERY':'false'}
    run(['node',tools/'node_modules/electron-builder/cli.js','--config',p,'--win','--x64','--publish','never'],env=env)

def macos(app, tools):
    run([sys.executable,'scripts/test-uninstall-macos.py'])
    iconset = ROOT/'.build/haituo.iconset'
    shutil.rmtree(iconset, ignore_errors=True)
    iconset.mkdir(parents=True)
    for size in [16,32,128,256,512]:
        for scale in [1,2]:
            label = f'icon_{size}x{size}'+('@2x' if scale==2 else '')+'.png'
            run(['sips','-z',size*scale,size*scale,app/'build/icons/png/512x512.png','--out',iconset/label])
    icon = ROOT/'.build/haituo.icns'
    run(['iconutil','-c','icns',iconset,'-o',icon])
    version = CFG['versions']['macos']
    packager = tools/'node_modules/@electron/packager'
    package = json.loads((packager/'package.json').read_text(encoding='utf-8'))
    binary = package['bin']
    if isinstance(binary, dict): binary = next(iter(binary.values()))
    run(['node',packager/binary,app,'海拓',
         '--platform=darwin','--arch=arm64','--electron-version='+CFG['tools']['electron'],
         '--build-version='+version,'--icon='+str(icon),
         '--app-bundle-id=com.haituo.desktop','--out=macos/out','--overwrite',
         '--asar.unpack={**/*.node,native/haituo-ocr,native/haituo-screen-capture}','--extend-info=macos/Info.plist'])
    bundle = ROOT/'macos/out/海拓-darwin-arm64/海拓.app'
    ocr_dest = bundle/'Contents/Resources/app.asar.unpacked/native/haituo-ocr'
    ocr_dest.parent.mkdir(parents=True,exist_ok=True)
    shutil.copy2(app/'native/haituo-ocr',ocr_dest)
    ocr_dest.chmod(0o755)
    capture_dest = bundle/'Contents/Resources/app.asar.unpacked/native/haituo-screen-capture'
    shutil.copy2(app/'native/haituo-screen-capture',capture_dest)
    capture_dest.chmod(0o755)
    # Same gate as Windows, for the same reason: an archive without @signalapp/sqlcipher opens, shows a window,
    # and cannot read a single conversation. macOS reaches node_modules by a different route — @electron/packager
    # copies the whole staged folder instead of consulting electron-builder's npm-list collector — so this is the
    # place that proves the route still holds rather than assuming it from the platform difference.
    check_asar_contents(bundle/'Contents/Resources/app.asar',app,'macOS')
    p = bundle/'Contents/Info.plist'
    info = plistlib.loads(p.read_bytes());info['LSUIElement']=False;info.pop('LSBackgroundOnly',None)
    # Finder's "版本" and app.getVersion()-adjacent metadata carry the Haituo release number; the packaged
    # package.json keeps Signal's protocol version, which scripts/capture-ui-electron.cjs verifies.
    info['CFBundleShortVersionString']=version;info['CFBundleVersion']=version
    info['CFBundleURLTypes']=[{'CFBundleURLName':'Haituo Signal verification','CFBundleURLSchemes':['sgnl','signalcaptcha']}]
    p.write_bytes(plistlib.dumps(info))
    run(['codesign','--force','--deep','--sign','-','--entitlements','macos/entitlements.plist',bundle])
    run(['codesign','--verify','--deep','--strict',bundle])
    image = ROOT/'macos/image'
    shutil.rmtree(image,ignore_errors=True);image.mkdir(parents=True)
    shutil.copytree(bundle,image/'海拓.app',symlinks=True)
    (image/'Applications').symlink_to('/Applications')
    dmg = ROOT/f'macos/out/海拓-{version}-arm64.dmg'
    for attempt in range(3):
        try:
            run(['hdiutil','create','-volname','海拓-'+version,'-srcfolder',image,'-ov','-format','UDZO',dmg])
            break
        except subprocess.CalledProcessError:
            if attempt==2:raise
            import time
            time.sleep(2)
    # Verified, not assumed present: a dmg that cannot be read back is not a deliverable. The retry is for the
    # runner, not for the image — run 46402442363 died here with
    #   hdiutil: verify: unable to recognize "…海拓-1.7.5-arm64.dmg" as a disk image. (Resource temporarily unavailable)
    # fifty milliseconds after create() printed `created:`, while the volume was still being attached/detached. The
    # same command on the same bytes a moment later succeeds, so the gate waits instead of shipping nothing; if the
    # image is genuinely unreadable every attempt fails and the build still stops.
    import time
    for attempt in range(4):
        try:
            run(['hdiutil','verify',dmg])
            break
        except subprocess.CalledProcessError:
            if attempt==3:raise
            print(f'hdiutil verify failed (attempt {attempt+1} of 4), retrying in 5s',flush=True)
            time.sleep(5)

def run_windows_tests(app, tools):
    # The release installer is built and verified clean first. Tests then run
    # against a separate hooked build so the shipped artifact never contains
    # the runtime test hook. Both the installer and win-unpacked of the test
    # build are discarded afterwards and the release outputs restored, so the
    # uploaded artifacts always match the verified release package.
    release_dir = ROOT/'windows/out-release'
    shutil.rmtree(release_dir, ignore_errors=True)
    release_dir.mkdir(parents=True)
    unpacked = ROOT/'windows/out/win-unpacked'
    release_unpacked = release_dir/'win-unpacked'
    for artifact in (ROOT/'windows/out').glob('*Setup.exe'):
        artifact.rename(release_dir/artifact.name)
    if unpacked.exists():
        unpacked.rename(release_unpacked)
    try:
        inject_windows_test_hook(app)
        windows(app, tools)
        check_windows_package(marker_present=True)
        check_windows_asar_contents(app)
        run([sys.executable,'scripts/test-project.py','--target','windows'])
    finally:
        for artifact in (ROOT/'windows/out').glob('*Setup.exe'):
            artifact.unlink()
        shutil.rmtree(unpacked, ignore_errors=True)
        if release_unpacked.exists():
            release_unpacked.rename(unpacked)
        for artifact in release_dir.glob('*Setup.exe'):
            artifact.rename(ROOT/'windows/out'/artifact.name)
        shutil.rmtree(release_dir, ignore_errors=True)

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--target',choices=['windows','macos'])
    parser.add_argument('--stamp-versions',metavar='APPDIR',help='apply the release/protocol version stamp to a staged app directory and exit')
    parser.add_argument('--check-bundles',metavar='APPDIR',help='verify a staged app directory still holds Signal\'s official core bytes and exit')
    parser.add_argument('--windows-config-json',metavar='APPDIR',
        help='print the electron-builder document windows() would submit and exit (no download, no build)')
    parser.add_argument('--test',action='store_true')
    parser.add_argument('--runtime-tests-only',action='store_true',
        help='skip prepare/build; run the runtime test phase against the staged app from a prior build')
    args=parser.parse_args()
    if args.windows_config_json:
        # The only thing on stdout, so scripts/version-model.test.cjs can JSON.parse it. The app directory and
        # the electron cache path are inputs, never measured: the test is about the document's keys and names.
        # ensure_ascii=True is not decoration: a Windows console answers a pipe in the active code page, so the
        # product name arrived at the suite as mojibake and any assertion about its text could not be made.
        print(json.dumps(windows_builder_config(pathlib.Path(args.windows_config_json),'.build/electron-dist'),
                         ensure_ascii=True))
        return
    if args.stamp_versions:
        print('stamped', stamp_versions(pathlib.Path(args.stamp_versions), args.target or 'windows'))
        return
    if args.check_bundles:
        check_official_bundles(pathlib.Path(args.check_bundles))
        return
    if not args.target:
        raise SystemExit('--target windows|macos is required (or use --stamp-versions).')
    if (args.target=='windows' and sys.platform!='win32') or (args.target=='macos' and sys.platform!='darwin'):
        raise SystemExit('Use a matching Windows x64 or macOS ARM64 machine.')
    if args.target=='macos' and platform.machine()!='arm64':
        raise SystemExit('Mac 构建需要 Apple Silicon（arm64）机器，避免产出架构不匹配的原生组件。')
    if args.runtime_tests_only:
        app=ROOT/'macos/staging/app';tools=ROOT/'.build/tools'
        if not app.exists() or not tools.exists():
            raise SystemExit('--runtime-tests-only requires the staged app from a previous build run.')
        if args.target=='windows':
            run_windows_tests(app, tools)
        else:
            run([sys.executable,'scripts/test-project.py','--target','macos'])
        return
    app,tools=prepare(args.target)
    globals()[args.target](app,tools)
    if args.target=='windows':
        check_windows_package(marker_present=False)
        check_windows_asar_contents(app)
    if args.test:
        if args.target=='windows':
            run_windows_tests(app, tools)
        else:
            run([sys.executable,'scripts/test-project.py','--target','macos'])

if __name__=='__main__':main()
