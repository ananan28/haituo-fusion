'use strict';
const E=require('electron'),{app,BrowserWindow}=E,assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'haituo-native-'));
app.setPath('userData',tmp);app.setPath('sessionData',tmp);
const fail=err=>{console.error(err.stack||err);app.exit(1)};
setTimeout(()=>fail(Error('native account checks timed out')),35000).unref();
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
 const root=new BrowserWindow({show:false,webPreferences:{webviewTag:true}});
 const wc=root.webContents;
 await root.loadURL('data:text/html,<body></body>');
 const sessions=new WeakMap(),guests=new Map(),configured=new Set();
 const host=require(path.resolve('.build/core-port/candidate/bundles/probe-host.cjs'))({
  app:{getAppPath:()=>path.resolve('src/app')},session:E.session,webContents:E.webContents,shell:E.shell
 },path,path.resolve('src/app'),console,sessions);
 const api=require('./workspace-ops.cjs')({electron:E,accounts:{onChildMessage(){}},getRoot:()=>root,entry:()=>wc.getURL(),workspaceForSession:s=>sessions.get(s)},{});
 E.ipcMain.handle('caisheng:get-translation-config',ev=>{configured.add(sessions.get(ev.sender.session));return {hideTranslationBox:true}});
 for(const platform of ['whatsapp','telegram']){
  const site=platform==='whatsapp'?'https://web.whatsapp.com':'https://web.telegram.org';
  const id=platform+'-old';
  let rejected=false;
  host.attach({preventDefault(){rejected=true}},{},{partition:'persist:caisheng-'+id,src:site+'/?haituoWorkspace='+platform+'-other'});
  assert(rejected,'URL must not select a different account');
 }
 wc.on('will-attach-webview',(ev,prefs,params)=>host.attach(ev,prefs,params));
 for(const id of ['whatsapp-old','whatsapp-new','telegram-old','telegram-new']){
  const partition='persist:caisheng-'+id,s=E.session.fromPartition(partition);
  const site=id.startsWith('whatsapp-')?'https://web.whatsapp.com':'https://web.telegram.org';
  const src=site+(id.startsWith('whatsapp-')?'/?haituoWorkspace='+id:'/k/');
  s.preconnect=()=>{};
  s.protocol.handle('https',()=>new Response('<!doctype html><html><body>offline account</body></html>',{headers:{'content-type':'text/html'}}));
  const ready=new Promise((resolve,reject)=>wc.once('did-attach-webview',(_,guest)=>{
   try{assert.equal(guest.session,s);assert.equal(sessions.get(s),id);assert(api.track(wc,guest));guest.once('dom-ready',()=>resolve(guest))}catch(e){reject(e)}
  }));
  await wc.executeJavaScript('(()=>{const v=document.createElement("webview");v.partition='+JSON.stringify(partition)+';v.src='+JSON.stringify(src)+';document.body.append(v)})()');
  const guest=await ready;
  guests.set(id,guest);
  const ua=guest.getUserAgent();
  assert(ua.includes(process.platform==='darwin'?'Macintosh':'Windows NT'));assert(ua.includes('Chrome/'+process.versions.chrome));
  assert.equal(await guest.executeJavaScript('localStorage.getItem("test")'),null);
  await guest.executeJavaScript('(async()=>{const value='+JSON.stringify(id)+';localStorage.setItem("test",value);document.cookie="fixture="+value+";path=/;secure";await (await caches.open("fixture")).put("/record",new Response(value))})()');
 }
 const ids=Array.from(guests.values(),g=>g.getOSProcessId());
 assert(ids.every(v=>v>0));assert.equal(new Set(ids).size,4);assert.equal(configured.size,4);
 const read=guest=>guest.executeJavaScript('(async()=>[localStorage.getItem("test"),document.cookie,await (await caches.match("/record"))?.text()||null])()');
 for(const [id,g] of guests)assert.deepEqual(await read(g),[id,'fixture='+id,id]);
 for(const id of ['whatsapp-new','telegram-new']){
  const s=guests.get(id).session;
  await s.clearStorageData();await s.clearCache();await s.closeAllConnections();
  assert.deepEqual(await read(guests.get(id)),[null,'',null]);
  const other=id.replace('new','old');
  assert.deepEqual(await read(guests.get(other)),[other,'fixture='+other,other]);
 }
 for(const guest of guests.values())guest.session.protocol.unhandle('https');
 root.destroy();
 await new Promise(resolve=>setTimeout(resolve,350));
 console.log(JSON.stringify({platform:process.platform,ids,configRoutes:configured.size,scopedClear:true,sameEmbeddedPath:true}));
 app.exit(0);
}).catch(fail);
