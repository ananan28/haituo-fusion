"""Prepare a throwaway full Signal application for a native startup probe; no installers."""
from platform_lock import load as platform_lock
import hashlib,json,os,pathlib,runpy,shutil,sys
ROOT=pathlib.Path(__file__).resolve().parents[2]
donor=ROOT/'.upstream-inputs'
tools=runpy.run_path(str(donor/'scripts/build.py'))
target='macos' if sys.platform=='darwin' else 'windows'
if sys.platform not in ('win32','darwin'):raise SystemExit('Native runner required')
# Use the publisher's complete target-specific payload, with its matching signed
# native modules. The 8.36 donor supplies build tools and installer artwork only.
official=ROOT/'.build/official-app'
app=donor/'macos/staging/app'
if app.exists(): shutil.rmtree(app)
shutil.copytree(official,app)
for name in ['native','build/icons']:
    shutil.copytree(ROOT/'src/app'/name,app/name,dirs_exist_ok=True)
tool_dir=donor/'.build/tools';tool_dir.mkdir(parents=True,exist_ok=True)
tool_lock=donor/'scripts/tools-package-lock.json'
shutil.copy2(tool_lock,tool_dir/'package-lock.json')
(tool_dir/'package.json').write_text(json.dumps({'private':True,'dependencies':json.loads(tool_lock.read_bytes())['packages']['']['dependencies']}))
tools['run'](['npm','ci','--prefix',tool_dir,'--ignore-scripts','--no-audit','--no-fund',*tools['npm_git_flag']()])
if target=='macos':
    tools['run'](['swiftc','-O',app/'native/haituo-ocr.swift','-o',app/'native/haituo-ocr'])
    tools['run'](['swiftc','-parse-as-library','-O','-target','arm64-apple-macos13.0',app/'native/haituo-screen-capture.swift','-o',app/'native/haituo-screen-capture'])
if target=='windows':
    # fs-xattr is a darwin-only optional dependency omitted from the actual signed Windows app.
    meta=json.loads((app/'package.json').read_bytes())
    assert meta['optionalDependencies']=={'fs-xattr':'0.4.0'} and not (app/'node_modules/fs-xattr').exists()
    del meta['optionalDependencies']['fs-xattr']
    (app/'package.json').write_text(json.dumps(meta,ensure_ascii=False),encoding='utf8')
from update_policy import production
config_rel='config/production.json'
pin=platform_lock()['upstream'][config_rel][1]
config=app/config_rel
config.write_bytes(production(config.read_bytes(),pin))
base=ROOT/'src/app'
prepared=ROOT/'.build/core-port/candidate'
# The versioned donor supplies the official core and native dependency set ONLY.
# Discard every donor desktop integration module, even one sharing a filename.
if (app/'js').exists():shutil.rmtree(app/'js')
shutil.copytree(base/'js',app/'js')
for f in ['bundles/main.js','bundles/preload/main.js','bundles/preload/wrapper.js']:shutil.copy2(prepared/f,app/f)
pkg=json.loads((app/'package.json').read_bytes())
assert pkg['version']=='8.38.0' and pkg['dependencies']['@signalapp/libsignal-client']=='0.108.8'
# Electron derives storage identity from package metadata before Javascript starts.
# Restore only the 1.8.5 brand; keep Signal's actual core version and native dependencies.
identity=json.loads((donor/'src/app/package.json').read_bytes())
for k,v in {'name':'haituo','productName':'海拓','desktopName':'haituo.desktop'}.items():
    assert identity[k]==v,'Unexpected old desktop identity'
    pkg[k]=identity[k]
pkg['signalProtocolVersion']=pkg['version']
pkg['main']='bundles/main.js';pkg['version']='8.38.0'
pkg.pop('haituoVersion',None)
(app/'package.json').write_text(json.dumps(pkg,ensure_ascii=False),encoding='utf-8')
# Keep the upstream HTML and CSP, adding only the local shell stylesheet.
up=(app/'background.html').read_text(encoding='utf-8')
old=(base/'background.html').read_text(encoding='utf-8')
line='    <link href="stylesheets/haituo-layout.css" rel="stylesheet" type="text/css" />\n'
anchor='    <link href="stylesheets/tailwind.css"'
assert old.count(line)==1 and up.count(anchor)==1 and line not in up
(app/'background.html').write_text(up.replace(anchor,line+anchor),encoding='utf-8')
shutil.copy2(base/'stylesheets/haituo-layout.css',app/'stylesheets/haituo-layout.css')
css=(base/'stylesheets/manifest.css').read_bytes()
start=b'.CaishengPlatformShell{display:flex;flex-direction:column;height:100vh'
assert css.count(start)==1
with (app/'stylesheets/manifest.css').open('ab') as cssout:cssout.write(b'\n'+css[css.index(start):])
for f in (base/'images').glob('haituo*'):
 if f.is_file():shutil.copy2(f,app/'images'/f.name)
cache=app/'preload.bundle.cache'
cache.unlink(missing_ok=True)
from native_layout import configure, verify
configure(tools,target)
verify(app,platform_lock(target),target)
tools['check_staged_modules'](app)
tools['run'](['node','scripts/test-native-ocr.cjs',app])
tools['run'](['node',donor/'scripts/staged-native-load.cjs',app])

electron=ROOT/'.build/probe/node_modules/electron/dist'/('Electron.app/Contents/MacOS/Electron' if target=='macos' else 'electron.exe')
receipt=ROOT/'.build/libsignal-load.json'
receipt.unlink(missing_ok=True)
try:
    tools['run']([electron,ROOT/'scripts/core836/check-libsignal-load.cjs',app,receipt],env={**os.environ,'ELECTRON_RUN_AS_NODE':'1'})
finally:
    if receipt.exists(): print(receipt.read_text(encoding='utf8'),flush=True)
if json.loads(receipt.read_bytes()).get('ok') is not True: raise RuntimeError('Native load did not complete')

print('Candidate native app staged; original shell modules and layout restored; Signal 8.38.0 native dependencies ready.')
