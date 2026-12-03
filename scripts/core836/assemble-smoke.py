"""Prepare a throwaway full Signal application for a native startup probe; no installers."""
import hashlib,json,os,pathlib,runpy,shutil,sys
ROOT=pathlib.Path(__file__).resolve().parents[2]
donor=ROOT/'.upstream-inputs'
tools=runpy.run_path(str(donor/'scripts/build.py'))
target='macos' if sys.platform=='darwin' else 'windows'
if sys.platform not in ('win32','darwin'):raise SystemExit('Native runner required')
app,_=tools['prepare'](target)
from update_policy import production
config_rel='config/production.json'
pin=json.loads(pathlib.Path(__file__).with_name('lock.json').read_bytes())['upstream'][config_rel][1]
config=app/config_rel
config.write_bytes(production(config.read_bytes(),pin))
base=ROOT/'src/app'
prepared=ROOT/'.build/core-port/candidate'
# The versioned donor supplies the official core and native dependency set ONLY.
# Discard every donor desktop integration module, even one sharing a filename.
shutil.rmtree(app/'js')
shutil.copytree(base/'js',app/'js')
for f in ['bundles/main.js','bundles/preload/main.js','bundles/preload/wrapper.js']:shutil.copy2(prepared/f,app/f)
pkg=json.loads((app/'package.json').read_bytes())
assert pkg['signalProtocolVersion']=='8.36.0'
pkg['main']='bundles/main.js';pkg['version']='8.36.0'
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
print('Candidate native app staged; original shell modules and layout restored; Signal 8.36.0 native dependencies ready.')
