'use strict';
const E=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),os=require('node:os');
const runtime=require('./account-process.cjs')(E),base=path.resolve('.build/core-port/candidate/bundles');
const arg=process.argv.find(v=>v.startsWith('--haituo-web-account='));
const root=arg?process.env.HT_FIXTURE:fs.mkdtempSync(path.join(os.tmpdir(),'ht-account-test-'));
if(!root||!path.basename(root).startsWith('ht-account-test-'))throw Error('Missing fixture');
E.app.setPath('appData',root);
const exit=e=>{console.error(e?.stack||e);E.app.exit(1)};
setTimeout(()=>exit('fixture timed out'),80000).unref();
if(arg){
 const id=arg.split('=')[1];
 E.app.setAppPath(path.resolve('src/app'));
 const host=require(path.join(base,'probe-host.cjs')),routes=require(path.join(base,'probe-routes.cjs'));
 runtime.child(id,host,routes,{
  async setup(s,site){
   s.preconnect=()=>{};
   s.protocol.handle('https',req=>new Response('<!doctype html><meta charset="UTF-8"><div id="main"><footer><div contenteditable="true" role="textbox" style="width:400px;height:50px"></div></footer></div>',{headers:{'content-type':'text/html'}}));
  },
  async ready(g,flush){
   try{
    const initial=await g.executeJavaScript('localStorage.getItem("fixture")');
    await g.executeJavaScript('localStorage.setItem("fixture",'+JSON.stringify(id)+')');flush();
    const inspect=async()=>{
     const value=await g.executeJavaScript('document.querySelector("footer div").innerText');
     const actual=await g.executeJavaScript('localStorage.getItem("fixture")');
     const toolbar=await g.executeJavaScript('!!document.querySelector("#haituo-wa-translator-toggle")');
     process.send({type:'probe',id,initial,actual,toolbar,value,visible:E.BrowserWindow.getAllWindows().some(w=>w.isVisible()),pid:process.pid,renderer:g.getOSProcessId(),folder:E.app.getPath('sessionData')});
    };
    process.on('message',m=>{if(m.type==='inspect')inspect().catch(exit)});
    await new Promise(r=>setTimeout(r,950));await inspect();
   }catch(e){exit(e)}
  }
 }).catch(exit);
}else{
 process.env.HT_FIXTURE=root;E.app.setPath('userData',root);
 E.app.whenReady().then(async()=>{
  const records=new Map(),snapshots=new Map(),sessions=new WeakMap(),routes=new Set();
  const win=new E.BrowserWindow({show:false,width:800,height:500,webPreferences:{nodeIntegration:true,sandbox:false,contextIsolation:false,backgroundThrottling:false}});
  const html=path.join(root,'fixture.html');
  fs.writeFileSync(html,'<!doctype html><body style="margin:0"><div id="app"></div></body>');
  await win.loadFile(html);
  const owner=runtime.owner({root:()=>win,entry:()=>win.webContents.getURL(),bind:(s,id)=>sessions.set(s,id),
   dispatch:(channel,event)=>{
    const id=sessions.get(event.sender.session);assert(id);
    if(channel==='caisheng:get-translation-config'){routes.add(id);return {hideTranslationBox:true,autoTranslateIncoming:false}}
    throw Error('unexpected '+channel);
   },
   spawn:(exe,args,options)=>{
    const id=args.at(-1).split('=')[1];
    const child=require('node:child_process').spawn(exe,[__filename,args.at(-1)],{...options,stdio:['ignore','ignore','inherit','ipc']});
    records.set(id,child);child.on('message',m=>{if(m.type==='probe')snapshots.set(id,m)});
    return child;
   }});
  const snapshot=async id=>{for(let i=0;i<140&&!snapshots.has(id);i++)await new Promise(r=>setTimeout(r,100));assert(snapshots.has(id),'no snapshot '+id);return snapshots.get(id)};
  const a='whatsapp-first',b='whatsapp-second',c='telegram-third';
  try{
   assert.throws(()=>owner.open('whatsapp-../invalid'));
   await Promise.all([a,b,c].map(id=>owner.open(id,id)));
   const results=await Promise.all([a,b,c].map(snapshot));
   console.log('isolated',JSON.stringify(results.map(x=>[x.id,x.pid,x.renderer,x.toolbar])));
   assert.equal(new Set(results.flatMap(v=>[v.pid,v.renderer])).size,6);
   assert.equal(new Set(results.map(v=>v.folder)).size,3);
   for(const row of results){assert.equal(row.initial,null);assert.equal(row.actual,row.id);assert(routes.has(row.id),'no config IPC '+row.id)}
   assert(results[0].toolbar&&results[1].toolbar);
   assert(results.every(row=>!row.visible),'unexpected separate login window');
   assert.equal((await owner.open(a)).pid,results[0].pid);
   const emitted=fs.readFileSync(path.join(base,'preload/main.js'),'utf8');
   const component=emitted.slice(emitted.indexOf('function htAccountAction('),emitted.indexOf('function SCr({signal: e})'));
   const deps=process.env.PROBE_MODULES||path.resolve('.build/account-probe/node_modules');
   const js=code=>win.webContents.executeJavaScript(code);
   await js('(()=>{const u=require("electron"),D9=require('+JSON.stringify(deps+'/react')+'),dom=require('+JSON.stringify(deps+'/react-dom/client')+');'+component+
     'const view=dom.createRoot(document.getElementById("app"));window.mount=id=>view.render(D9.createElement(HaituoInlineAccount,{account:{id},active:true,ready:()=>{}}));window.mount("whatsapp-first")})()');
   const until=async code=>{for(let i=0;i<80;i++){if(await js(code))return;await new Promise(r=>setTimeout(r,100))}throw Error('surface did not settle: '+code)};
   await until('document.querySelector("canvas")?.width>400&&document.querySelector("button")?.hidden');
   const mouse=type=>win.webContents.sendInputEvent({type,button:'left',x:40,y:20,clickCount:1});
   mouse('mouseDown');mouse('mouseUp');
   await new Promise(r=>setTimeout(r,180));
   await js('(()=>{let k=document.querySelector("textarea");k.dispatchEvent(new CompositionEvent("compositionstart"));k.value="测试消息";k.dispatchEvent(new CompositionEvent("compositionend"))})()');
   await new Promise(r=>setTimeout(r,300));
   snapshots.delete(a);records.get(a).send({type:'inspect'});
   assert.equal((await snapshot(a)).value,'测试消息');
   await js('window.mount("whatsapp-second")');
   await until('document.querySelector("[data-haituo-inline=whatsapp-second] button")?.hidden');
   console.log('PASS embedded desktop panel including pointer and composed text without visible child windows');
   snapshots.clear();
   const first=records.get(a);
   await new Promise(resolve=>{first.once('exit',resolve);first.kill()});
   records.get(b).send({type:'inspect'});
   const other=await snapshot(b);assert.equal(other.actual,b);assert.equal(other.pid,results[1].pid);
   await owner.open(a);const restarted=await snapshot(a);
   assert.notEqual(restarted.pid,results[0].pid);assert.equal(restarted.initial,a);
   console.log('PASS separate browser/renderer PIDs, original preload, per-account storage, config relay, crash containment and restart');
  }finally{await owner.closeAll()}
  E.app.exit(0);
 }).catch(exit);
}
