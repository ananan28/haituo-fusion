// Isolated probe: authentic 1.6.9 React shell, Electron guest and guest preload; synthetic WhatsApp content.
const {app,BrowserWindow,session}=require('electron'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'), deps=process.env.PROBE_MODULES, out=path.join(root,'.build/core-port');
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'ht169-ui-'));app.setPath('userData',scratch);
const fixture='<html><body style="margin:0;background:#136639;color:white;font-size:32px">Offline WhatsApp guest</body></html>';
const partition='persist:caisheng-whatsapp-fixture';
const fail=setTimeout(()=>{console.error('Native shell verification timed out');app.exit(1)},60000);
app.whenReady().then(async()=>{
 const s=session.fromPartition(partition);
 s.protocol.handle('https',r=>new URL(r.url).hostname==='web.whatsapp.com'?new Response(fixture,{headers:{'content-type':'text/html'}}):new Response(null,{status:403}));
 const win=new BrowserWindow({width:850,height:620,show:true,webPreferences:{nodeIntegration:true,contextIsolation:false,webviewTag:true}});
 const file=path.join(scratch,'host.html');fs.writeFileSync(file,'<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; frame-src https://web.whatsapp.com"><style>html,body,#app{margin:0;height:100%}.CaishengPlatformShell__content{position:absolute;inset:100px 0 0}.CaishengPlatformShell__webview{position:absolute;inset:0;width:100%;height:100%}</style></head><body><div id="app"></div></body></html>');
 const boot=require(path.join(root,'src/app/js/haituo-wa-bootstrap.js')).createBootstrap({app,webContents:require('electron').webContents,preloadPath:path.join(root,'src/app/js/caisheng-webview-preload.js')});
 let guest;
 win.webContents.on('will-attach-webview',(event,p,q)=>{if(q.partition!==partition||new URL(q.src).hostname!=='web.whatsapp.com'){event.preventDefault();return}boot.prepare(p,q);boot.installSession(s,q.src)});
 win.webContents.on('did-attach-webview',(_,g)=>{guest=g;boot.attach(g,win.webContents)});
 await win.loadFile(file);
 await win.webContents.executeJavaScript('('+function(deps,source){
 const react=require(deps+'/react'),jsx=require(deps+'/react/jsx-runtime'),dom=require(deps+'/react-dom/client');
 window.SignalContext=new Proxy({caishengIsChildProfile:false},{get:(o,k)=>k in o?o[k]:()=>Promise.resolve({})});
 localStorage.setItem('caisheng.lastWorkspace','whatsapp-fixture');
 localStorage.setItem('caisheng.workspaces.v3',JSON.stringify([{id:'whatsapp-fixture',platformId:'whatsapp',label:'fixture',createdAt:1}]));
 const wrap=require(source)({o:x=>x,n:f=>{let done=false;return()=>{if(!done){done=true;f()}}}},{A:()=>react,k:()=>jsx});
 dom.createRoot(document.getElementById('app')).render(wrap(jsx.jsx('div',{children:'Synthetic Signal'})));
 }.toString()+')('+JSON.stringify(deps)+','+JSON.stringify(path.join(out,'shell-contract.cjs'))+')');
 const until=Date.now()+35000;let shown=false;
 while(Date.now()<until){await new Promise(r=>setTimeout(r,200));if(!guest||guest.isDestroyed()||!guest.getURL().startsWith('https://web.whatsapp.com/'))continue;
 try{shown=await guest.executeJavaScript('document.visibilityState==="visible" && document.body.innerText.includes("Offline WhatsApp guest")');}catch{}if(shown)break}
 assert.ok(shown,'visible guest never loaded');assert.strictEqual(guest.session,s);
 let pixels=false;for(let i=0;i<20&&!pixels;i++){const image=await win.webContents.capturePage();const b=image.toBitmap();let count=0;for(let i=0;i<b.length;i+=4)if(b[i]===57&&b[i+1]===102&&b[i+2]===19)count++;pixels=count>12000;if(pixels)fs.writeFileSync(path.join(out,'shell-guest.png'),image.toPNG());else await new Promise(r=>setTimeout(r,150))}
 assert.ok(pixels,'guest content exists but not painted on host');console.log('Original shell guest verified in host screenshot. Real WhatsApp network and Signal native child not tested.');clearTimeout(fail);app.exit(0)
}).catch(e=>{console.error(e);clearTimeout(fail);app.exit(1)});
