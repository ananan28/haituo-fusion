// Isolated native probe: authentic 1.6.9 shell, guest and preload. Synthetic by default; --live-whatsapp reaches the real website.
const {app,BrowserWindow,session}=require('electron'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'), deps=process.env.PROBE_MODULES, out=path.join(root,'.build/core-port');
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'ht169-ui-'));app.setPath('userData',scratch);process.once('exit',()=>{try{fs.rmSync(scratch,{recursive:true,force:true,maxRetries:3,retryDelay:100})}catch{}});
const fixture='<html><body style="margin:0;background:#136639;color:white;font-size:32px">Offline WhatsApp guest</body></html>';
const partition='persist:caisheng-whatsapp-fixture';
const live=process.argv.includes('--live-whatsapp'), liveProbe=require('./live-whatsapp.cjs'), state={mainError:null};let preloadReady=false;
const fail=setTimeout(()=>{console.error('Native shell verification timed out');app.exit(1)},live?150000:60000);
app.whenReady().then(async()=>{
 if(live){
  require('./product-header.cjs')(app);
  const ua=app.userAgentFallback;
  assert.ok(!ua.includes(' 海拓/')&&!ua.includes(' Haituo/'));
  assert.ok(ua.includes(' Chrome/'+process.versions.chrome+' Electron/'+process.versions.electron+' '));
 }
 const s=session.fromPartition(partition);
 if(!live)s.protocol.handle('https',r=>new URL(r.url).hostname==='web.whatsapp.com'?new Response(fixture,{headers:{'content-type':'text/html'}}):new Response(null,{status:403}));
 const win=new BrowserWindow({width:850,height:620,show:true,webPreferences:{nodeIntegration:true,contextIsolation:false,webviewTag:true}});
 const file=path.join(scratch,'host.html');
 fs.cpSync(path.join(root,'src/app/stylesheets'),path.join(scratch,'stylesheets'),{recursive:true});
 fs.writeFileSync(file,`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; frame-src https://web.whatsapp.com"><link rel="stylesheet" href="./stylesheets/manifest.css"><link rel="stylesheet" href="./stylesheets/haituo-layout.css"></head><body><div id="app"></div></body></html>`);
 const electron=require('electron'),base=path.join(root,'src/app');
 const host=require(path.join(out,'candidate/bundles/probe-host.cjs'))({app:{getAppPath:()=>base},session,webContents:electron.webContents,shell:live?{openExternal:async()=>{}}:electron.shell},path,base,live?{info(){},warn(){},error(){}}:console);
 let guest;
 win.webContents.on('will-attach-webview',(ev,p,params)=>{host.attach(ev,p,params);if(live&&!ev.defaultPrevented&&params.partition===partition)state.prefs={sandbox:p.sandbox,contextIsolation:p.contextIsolation,nodeIntegration:p.nodeIntegration,preload:p.preload}});
 win.webContents.on('did-attach-webview',(ev,g)=>{guest=g;g.on('ipc-message',(_,ch,p)=>{if(ch==='haituo-wa-preload-ready'&&p?.hooksReady===true&&p.url===g.getURL())preloadReady=true});g.on('did-start-navigation',(_,url,sameDocument,isMainFrame)=>{if(isMainFrame&&!sameDocument)preloadReady=false});g.on('did-fail-load',(_,code,desc,url,main)=>{if(main&&code!==-3)state.mainError=liveProbe.networkCode(desc)||'OTHER'});host.track(ev,g)});
 await win.loadFile(file);
 await win.webContents.executeJavaScript('('+function(deps,source){
 const react=require(deps+'/react'),jsx=require(deps+'/react/jsx-runtime'),dom=require(deps+'/react-dom/client');
 window.SignalContext=new Proxy({caishengIsChildProfile:false},{get:(o,k)=>k in o?o[k]:()=>Promise.resolve({})});
 localStorage.setItem('caisheng.lastWorkspace','whatsapp-fixture');
 localStorage.setItem('caisheng.workspaces.v3',JSON.stringify([{id:'whatsapp-fixture',platformId:'whatsapp',label:'fixture',createdAt:1}]));
 const wrap=require(source)({o:x=>x,n:f=>{let done=false;return()=>{if(!done){done=true;f()}}}},{A:()=>react,k:()=>jsx});
 dom.createRoot(document.getElementById('app')).render(wrap(jsx.jsx('div',{children:'Synthetic Signal'})));
 }.toString()+')('+JSON.stringify(deps)+','+JSON.stringify(path.join(out,'shell-contract.cjs'))+')');
 if(live){const code=await liveProbe.verify({win,getGuest:()=>guest,ready:()=>preloadReady,state,session:s,host,partition,other:session.fromPartition('persist:caisheng-whatsapp-control')});clearTimeout(fail);app.exit(code);return}
 const until=Date.now()+35000;let shown=false;
 while(Date.now()<until){await new Promise(r=>setTimeout(r,200));if(!guest||guest.isDestroyed()||!guest.getURL().startsWith('https://web.whatsapp.com/'))continue;
 try{shown=await guest.executeJavaScript('document.visibilityState==="visible" && document.body.innerText.includes("Offline WhatsApp guest")');}catch{}if(shown)break}
 assert.ok(shown,'visible guest never loaded');assert.strictEqual(guest.session,s);
 let pixels=false;for(let i=0;i<20&&!pixels;i++){let image;
  try { image=await win.webContents.capturePage(); }
  catch(e) {
   // The compositor can have no readable surface on its first capture. Keep the
   // existing sample budget and require a later real screenshot to pass.
   if(String(e?.message??e)!=='UnknownVizError')throw e;
   console.warn('Host capture has no surface yet, sample '+(i+1)+'/20');
   await new Promise(r=>setTimeout(r,150));continue;
  }
  const b=image.toBitmap();let count=0;for(let i=0;i<b.length;i+=4)if(b[i]===57&&b[i+1]===102&&b[i+2]===19)count++;pixels=count>12000;if(pixels)fs.writeFileSync(path.join(out,'shell-guest.png'),image.toPNG());else await new Promise(r=>setTimeout(r,150))}
 assert.ok(pixels,'guest content exists but not painted on host');console.log('Original shell guest verified in host screenshot. Real WhatsApp network and Signal native child not tested.');clearTimeout(fail);app.exit(0)
}).catch(e=>{console.error(live?'Live guest harness failed ('+(e.code||e.name||'error')+')':e);clearTimeout(fail);app.exit(1)});
