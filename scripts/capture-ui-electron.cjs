'use strict';
const e=require('electron'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const resources=process.argv[2],out=process.argv[3],report={checks:[],errors:[],installedAppTCC:'UNTESTED: CI helper/harness permission does not prove installed application permission'};
e.protocol.registerSchemesAsPrivileged([{scheme:'attachment',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
e.app.on('window-all-closed',()=>{}); // Keep the harness alive until the report is written.
const guard=setTimeout(()=>{console.error('CAPTURE_UI_TIMEOUT');e.app.exit(1)},90000);
(async()=>{await e.app.whenReady();fs.mkdirSync(out,{recursive:true});
 const cfg=JSON.parse(fs.readFileSync(path.join(resources,'package.json'),'utf8'));
 // Three identities must stay apart in the shipped app: package.json version is Signal's own number (the
 // registration UA reads it), haituoVersion is the release we stamp on installers and the settings badge, and
 // the core bundles are the publisher's unedited bytes. Values come from scripts/signal-upstream.json so the
// gate cannot drift from the pinned core.
 const upstream=JSON.parse(fs.readFileSync(path.join(__dirname,'signal-upstream.json'),'utf8'));
 const release=cfg.haituoVersion;
 if(cfg.version!==upstream.signalVersion)throw Error('Packaged package.json lost Signal\'s version: '+cfg.version);
 if(cfg.signalProtocolVersion!==upstream.signalVersion)throw Error('signalProtocolVersion mismatch: '+cfg.signalProtocolVersion);
 if(!/^\d+\.\d+\.\d+$/u.test(release||'')||release===cfg.version)throw Error('Haituo release version not separated from the protocol version: '+JSON.stringify(cfg));
 const badge=fs.readFileSync(path.join(resources,'js/caisheng-webview-preload.js'),'utf8');
 if(!badge.includes(`海拓 ${release} `))throw Error('Settings badge does not show the release version '+release);
 const mainJs=path.join(resources,'bundles/main.js');
 const mainDigest=require('node:crypto').createHash('sha256').update(fs.readFileSync(mainJs)).digest('hex');
 const listed=upstream.entries['bundles/main.js'];
 if(!listed||listed[1]!==mainDigest)throw Error('Shipped Signal core is not official bytes: '+mainDigest);
 report.checks.push({id:'PACKAGED-VERSION',ok:true,haituoVersion:release,version:cfg.version,signalProtocolVersion:cfg.signalProtocolVersion,core:'official'});
 const {createController}=require(path.join(resources,'js/haituo-screenshot.js'));
 const controller=createController({electron:e,getConfig:()=>({}),requestJSON:async()=>{throw Error('UI test must not call an API')}});
 report.ui=await controller.verifyUI(out);report.checks.push({id:'NATIVE-CAPTURE-EDITOR-AND-BILINGUAL-UI',ok:true,result:report.ui});
 report.primaryDisplay=e.screen.getPrimaryDisplay();
 if(process.platform==='darwin'){
  const binary=path.join(resources.replace(/app\.asar$/,'app.asar.unpacked'),'native/haituo-screen-capture'),run=promisify(execFile);
  const probe=JSON.parse((await run(binary,['--probe'],{timeout:10000,encoding:'utf8'})).stdout);
  report.nativePermission=probe;
  if(probe.permission==='granted'){
   const folder=fs.mkdtempSync(path.join(os.tmpdir(),'haituo-capture-qa-'));
   try{const display=e.screen.getPrimaryDisplay(),file=path.join(folder,'fixture.png');const result=JSON.parse((await run(binary,[String(display.id),String(Math.round(display.bounds.width*display.scaleFactor)),String(Math.round(display.bounds.height*display.scaleFactor)),file],{timeout:30000,encoding:'utf8'})).stdout);const image=e.nativeImage.createFromBuffer(fs.readFileSync(file));if(result.ok!==true||image.isEmpty())throw Error('Native screen capture failed');report.checks.push({id:'MAC-NATIVE-SCREEN-CAPTURE-CLI',ok:true,displayId:result.displayId,size:image.getSize()});}
   finally{fs.rmSync(folder,{recursive:true,force:true})}
  }else report.nativeScreenCapture='UNTESTED: CI screen recording permission not granted';
 }
 report.signalContextMenu=await require('./context-menu-electron.cjs')(e,resources);report.checks.push({id:'SIGNAL-NATIVE-CONTEXT-MENU-VIEWS',ok:true,result:report.signalContextMenu});
 report.ok=true;
})().catch(error=>{report.ok=false;report.errors.push(String(error.stack||error))}).finally(()=>{clearTimeout(guard);fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'capture-ui-report.json'),JSON.stringify(report,null,2));console.log('CAPTURE_UI_REPORT',JSON.stringify(report));e.app.exit(report.ok?0:1)});
