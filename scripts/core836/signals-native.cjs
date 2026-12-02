'use strict';
// Run against boot-smoke's disposable production build, never against a user's workspace.
const assert=require('node:assert/strict');
const endpoint=new URL(process.argv[2]||'http://127.0.0.1:19347');
if(process.env.CI!=='true'||endpoint.hostname!=='127.0.0.1'||endpoint.protocol!=='http:')throw Error('Only temporary CI loopback runner allowed');
const delay=n=>new Promise(r=>setTimeout(r,n));
const sockets=new Set(),ids=Array.from({length:5},(_,i)=>'signal-native-fixture-'+(i+1));
async function listing(){return (await (await fetch(new URL('/json/list',endpoint),{signal:AbortSignal.timeout(3500)})).json()).filter(r=>r.type==='page'&&String(r.url).split('?')[0].endsWith('/background.html'))}
async function connect(target){
 const ws=new WebSocket(target.webSocketDebuggerUrl);sockets.add(ws);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
 const pending=new Map(),contexts=new Map();let k=0;
 ws.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.method==='Runtime.executionContextCreated')contexts.set(m.params.context.id,m.params.context);
 if(m.method==='Runtime.executionContextDestroyed')contexts.delete(m.params.executionContextId);
 if(m.method==='Runtime.executionContextsCleared')contexts.clear();
 pending.get(m.id)?.(m)};
 function rpc(method,params={},ms=7000){const id=++k;return new Promise((r,j)=>{const timer=setTimeout(()=>{pending.delete(id);j(Error('CDP timed out '+method))},ms);pending.set(id,m=>{clearTimeout(timer);pending.delete(id);m.error?j(Error('CDP failed '+method)):r(m.result)});ws.send(JSON.stringify({id,method,params}))})}
 async function ev(expression,ms){const r=await rpc('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},ms);if(r.exceptionDetails)throw Error('Native Signal renderer evaluation failed');return r.result?.value}
 await rpc('Runtime.enable');
 async function childMatches(id){
  for(const c of contexts.values()){
   if(c.auxData?.isDefault)continue;
   try{const r=await rpc('Runtime.evaluate',{contextId:c.id,expression:"window.SignalContext?.caishengIsChildProfile===true && JSON.parse(window.SignalContext.config.argv).includes("+JSON.stringify('--caisheng-profile='+id)+")",returnByValue:true});if(r.result?.value===true)return true}catch{}
  }return false
 }
 async function ownContext(){
  for(const c of contexts.values()){
   if(c.auxData?.isDefault)continue;
   const r=await rpc('Runtime.evaluate',{contextId:c.id,expression:"typeof window.SignalContext?.caishengLaunchSignalProfile==='function' && window.SignalContext.caishengIsChildProfile===false",returnByValue:true});
   if(r.result?.value)return c.id;
  }
 }
 async function selectChild(id){const ctx=await ownContext();if(!ctx)return false;
  const expr="(async()=>{const s=window.SignalContext; const id="+JSON.stringify(id)+"; await s.caishengLaunchSignalProfile(id); await s.caishengSyncSignalProfile({id,x:0,y:150,width:innerWidth,height:innerHeight-150});return true})()";
  const r=await rpc('Runtime.evaluate',{contextId:ctx,expression:expr,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error('Host child selection failed');return r.result?.value===true;
 }
 return {ev,rpc,childMatches,selectChild};
}
async function until(action,ms,label){const deadline=Date.now()+ms;while(Date.now()<deadline){try{const v=await action();if(v)return v}catch{}await delay(260)}throw Error(label)}

(async()=>{
 const targets=await listing();assert.equal(targets.length,1,'Fresh runner required');const main=await connect(targets[0]);const seen=new Map();
 const selected=ids.slice(0,3);
 for(const [seq,id] of [...selected,selected[0]].entries()){
  assert.equal(await main.selectChild(id),true,'Host context not available');
  let state='no-child-document';
  await until(async()=>{
   for(const row of await listing()){
    if(row.id===targets[0].id)continue;
    let p=seen.get(row.id);if(!p){p=await connect(row);seen.set(row.id,p)}
    if(!await p.childMatches(id))continue;
    const s=await p.ev(`(()=>{if(document.visibilityState!=='visible')return 'not-visible';if(document.querySelector('.app-loading-screen'))return 'signal-splash';const svg=document.querySelector('svg.module-InstallScreenQrCodeNotScannedStep__qr-code__code');if(!svg)return document.querySelector('[class*="__qr-code__error-message"]')?'provisioning-error':'no-qr';const r=svg.getBoundingClientRect();return r.width>20&&r.height>20&&(svg.querySelector('g:first-of-type > path')?.getAttribute('d')||'').length>1000?'qr-painted':'empty-qr'})()`);
    if(state!==s){state=s;console.log('fixture',seq+1,state)}
    return state==='qr-painted'
   }
  },85000,'No visible pairing QR at fixture '+(seq+1));
 }
 console.log('3 distinct unpaired accounts and a return visit displayed QR; no QR content recorded');
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>{for(const ws of sockets)ws.close()});
