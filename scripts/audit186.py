import hashlib,json,os,sys,subprocess as sp,runpy,pathlib
from pathlib import Path as P
R=P.cwd();mac=sys.platform=='darwin';target='macos' if mac else 'windows'
info=json.loads((R/'audit-input/candidate.json').read_bytes())
def digest(p):return hashlib.file_digest(open(p,'rb'),'sha256').hexdigest()
out=R/'audit-report';out.mkdir(exist_ok=True)
api=R/'scripts/core836';sys.path.insert(0,str(api))
if sys.argv[1]=='unpack':
 expected=('591afdef52162831015bcf796f2dda1fc93523509ef691835a0ec608943929a8','9376fa75c460925a1b2fbe9a6c88bf82654cab1e1be55c11a73aa8e90e4b7acc') if mac else ('a99533aeb2d14c3cb82ef3e5f40753e0af202ef2214b240ce9ccf8988fd7fa4b','54350b604f7031a89948444e0722803a1b29901d497c4b1290f5c10b7a1eff3b')
 p=R/'audit-input'/info['installer'];z=R/'audit-input'/info['source']['name']
 assert (digest(p),digest(z))==expected==(info['sha256'],info['source']['sha256'])
 assert (info['version'],info['core'],info['commit'],info['target'])==('1.8.6','8.37.0','54dd6d04edc13b4fc5833784568bf6079020bc69',target)
 d=R/'audit-payload';d.mkdir();a=runpy.run_path(str(api/'package-candidate.py'))['extract'](p,d,target)
 assert digest(a)==info['asar'];(R/'audit-asar.txt').write_text(str(a),encoding='utf8');sys.exit(0)
a=(R/'audit-asar.txt').read_text(encoding='utf8')
exe=sp.check_output(['node','-p',"require('./audit-tools/node_modules/electron')"],text=True).splitlines()[-1].strip()
if sys.argv[1] in ('preview','paint'):
 sp.run([exe,str(R/'scripts'/('audit-'+sys.argv[1]+'186.cjs')),a,str(out)],check=True,timeout=125)
 sys.exit(0)
if sys.argv[1]=='ui':
 src=(R/'scripts/capture-ui-electron.cjs').read_text(encoding='utf8')
 old="cfg.version!=='1.6.9'||cfg.signalProtocolVersion!=='8.29.0-alpha.1'"
 assert src.count(old)==1
 src=src.replace(old,"cfg.haituoVersion!=='1.8.6'||cfg.version!=='8.37.0'||cfg.signalProtocolVersion!=='8.37.0'")
elif sys.argv[1]=='menu':
 src="""const e=require('electron');e.protocol.registerSchemesAsPrivileged([{scheme:'attachment',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);e.app.on('window-all-closed',()=>{});e.app.whenReady().then(()=>require('./context-menu-electron.cjs')(e,process.argv[2])).then(r=>{console.log(JSON.stringify(r));e.app.exit(0)},err=>{console.error(err);e.app.exit(1)});"""
else:
 src="""const e=require('electron'),path=require('path'),assert=require('assert/strict');e.app.on('window-all-closed',()=>{});e.app.whenReady().then(async()=>{const win=new e.BrowserWindow({width:640,height:480,show:true});await win.loadURL('data:text/html,<body style="background:linear-gradient(45deg,red,blue)">Capture fixture</body>');await new Promise(r=>setTimeout(r,500));let image;if(process.platform==='darwin')image=await require(path.join(process.argv[2],'js/haituo-screen-capture.js')).captureMac(e,e.screen.getPrimaryDisplay());else{const list=await e.desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:960,height:720}});assert(list.length);image=list[0].thumbnail}const b=image.toBitmap(),colors=new Set();for(let i=0;i<b.length;i+=64)colors.add(b.readUInt32LE(i));assert(!image.isEmpty()&&colors.size>8);console.log(JSON.stringify({capture:true,size:image.getSize(),colors:colors.size,context:'CI display, not end-user permission'}));e.app.exit(0)}).catch(err=>{console.error(err);e.app.exit(1)})"""
script=R/'scripts'/('audit-native-'+sys.argv[1]+'.cjs');script.write_text(src,encoding='utf8')
sp.run([exe,str(script),a,str(out)],check=True,timeout=125)
if sys.argv[1]=='ui':
 report=json.loads((out/'capture-ui-report.json').read_bytes());assert report['ok'] and report['ui']['captureClipboard']
