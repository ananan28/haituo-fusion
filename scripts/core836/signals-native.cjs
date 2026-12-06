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
 async function childContext(id){
  for(const c of contexts.values()){
   if(c.auxData?.isDefault)continue;
   try{const r=await rpc('Runtime.evaluate',{contextId:c.id,expression:"window.SignalContext?.caishengIsChildProfile===true && JSON.parse(window.SignalContext.config.argv).includes("+JSON.stringify('--caisheng-profile='+id)+")",returnByValue:true});if(r.result?.value===true)return c.id}catch{}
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
 return {dispose(){sockets.delete(ws);ws.close()},ev,rpc,childMatches:childContext,childContext,ownContext,selectChild};
}
async function until(action,ms,label){const deadline=Date.now()+ms;while(Date.now()<deadline){try{const v=await action();if(v)return v}catch{}await delay(260)}throw Error(label)}
module.exports={listing,connect,until,close:()=>{for(const ws of sockets)ws.close()}};
const frame=`(async()=>{if(document.visibilityState!=='visible'||!document.body?.innerText?.trim()||document.querySelector('.CaishengPlatformShell,.app-loading-screen'))return null;const p=performance.now();const n=await new Promise(resolve=>{let n=0;const t=setTimeout(()=>resolve(n),550);requestAnimationFrame(function f(){if(++n<2){requestAnimationFrame(f)}else{clearTimeout(t);resolve(n)}})});return {painted:n,visible:document.visibilityState==='visible',width:innerWidth,height:innerHeight,screenX,screenY,ms:Math.round(performance.now()-p)}})()`;
if(require.main===module)(async()=>{
 const targets=await listing();assert.equal(targets.length,1,'Fresh runner required');const main=await connect(targets[0]);const maps=new Map([[targets[0].id,main]]);
 const attached=new Map(),phases=[];
 async function choose(id){assert.equal(await main.selectChild(id),true,'Cannot select a child on this host')}
 async function inspect(index,phase){await choose(ids[index]);let page=attached.get(index);
  if(!page){page=await until(async()=>{for(const row of await listing()){if(row.id===targets[0].id)continue;
   let p=maps.get(row.id);if(!p){p=await connect(row);maps.set(row.id,p)}
   if(await p.childMatches(ids[index])&&await p.ev("document.visibilityState==='visible'")&&![...attached.values()].includes(p))return p}
  },75000,'Embedded child renderer unavailable at fixture '+(index+1));attached.set(index,page)}
  const state=await until(async()=>{const s=await page.ev(frame);return s?.painted>=2&&s.width>120&&s.height>120&&s.visible?s:null},22000,'Embedded Signal pane failed visibility/paint at fixture '+(index+1)+' '+phase);
  assert.equal(state.visible,true);
  await until(async()=>await page.ev(`(()=>{if(document.visibilityState!=='visible')return 'not-visible';if(document.querySelector('.app-loading-screen'))return 'signal-splash';const svg=document.querySelector('svg.module-InstallScreenQrCodeNotScannedStep__qr-code__code');if(!svg)return document.querySelector('[class*="__qr-code__error-message"]')?'provisioning-error':'no-qr';const r=svg.getBoundingClientRect();return r.width>20&&r.height>20&&(svg.querySelector('g:first-of-type > path')?.getAttribute('d')||'').length>1000?'qr-painted':'empty-qr'})()`)==='qr-painted',85000,'Child did not paint its pairing QR: '+(index+1));
  for(const [other,investigate] of attached)if(other!==index)assert.equal(await investigate.ev("document.visibilityState"),'hidden','Multiple visible account surfaces');
  const png=await page.rpc('Page.captureScreenshot',{format:'png',fromSurface:true});const stats=require('./signal-frame.cjs')(png.data);
  assert.ok(stats.bytes>128&&stats.variance>1,'Selected native account painted a blank surface');
  phases.push({pane:index+1,phase,painted:state.painted,visible:state.visible,...stats});return state;
 }
 for(let i=0;i<ids.length;i++)await inspect(i,'initial');
 for(let i=ids.length-2;i>=0;i--)await inspect(i,'switch-back');
 for(let i=1;i<ids.length;i++)await inspect(i,'switch-forward');
 // Read actual renderer screen coordinates on both sides of a native OS move.
 const position='({left:screenX,top:screenY})',b=await main.ev(position);
 const child=attached.get(4),before=await child.ev(frame);assert(before?.painted>0);
 const pid=Number(process.env.HAITUO_GATE_HOST_PID);assert(Number.isSafeInteger(pid)&&pid>0);
 if(process.platform==='win32')await main.ev('document.title='+JSON.stringify('HaituoGate-'+pid));
 const cp=require('node:child_process'),path=require('node:path');
 function native(action){
  const args=process.platform==='win32'?['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',path.join(__dirname,'move-gate.ps1'),String(pid),action]:[path.join(__dirname,'move-gate.swift'),String(pid),action];
  const r=cp.spawnSync(process.platform==='win32'?'powershell.exe':'swift',args,{timeout:60000});assert.equal(r.status,0,'Native '+action+' failed: '+String(r.stderr||'').slice(-250));return String(r.stdout||'').trim();
 }
 async function pointer(){
  await child.ev("window.__gatePoint=null;if(!window.__gateTracking){window.__gateTracking=true;window.addEventListener('mousemove',e=>{if(e.isTrusted)window.__gatePoint={x:e.clientX,y:e.clientY,sx:e.screenX,sy:e.screenY}},{capture:true})}true");
  const reply=native('point');
  if(process.platform!=='win32')return until(()=>child.ev('window.__gatePoint'),5000,'OS pointer did not reach selected Signal pane');
  assert.match(reply,/^-?\d+,-?\d+$/,'Expected measured Win32 cursor coordinates');
  const [px,py]=reply.split(',').map(Number);
  // Do not mistake the 5px priming move for the final trusted event.
  // The disposable Windows runner uses one primary display (origin 0,0).
  return until(async()=>{const p=await child.ev('window.__gatePoint && ({...window.__gatePoint,scale:devicePixelRatio})');
   return p && p.scale>0 && Math.abs(p.sx*p.scale-px)<=1 && Math.abs(p.sy*p.scale-py)<=1?p:null;
  },5000,'Final OS cursor location did not reach selected Signal pane');
 }
 const oldPoint=await pointer();native('move');
 const rb=await until(async()=>{const v=await main.ev(position);return Math.abs(v.left-b.left)>=8&&Math.abs(v.top-b.top)>=8?v:null},7000,'Native host did not move');
 const newPoint=await pointer(),cur=await child.ev(frame);
 const after=!!cur&&cur.painted>0&&Math.abs(newPoint.x-oldPoint.x)<=2&&Math.abs(newPoint.y-oldPoint.y)<=2&&Math.abs((newPoint.sx-oldPoint.sx)-(rb.left-b.left))<=2&&Math.abs((newPoint.sy-oldPoint.sy)-(rb.top-b.top))<=2;
 console.log('Native motion',JSON.stringify({host:[rb.left-b.left,rb.top-b.top],pointerScreen:[newPoint.sx-oldPoint.sx,newPoint.sy-oldPoint.sy],childLocal:[newPoint.x-oldPoint.x,newPoint.y-oldPoint.y]}));
 assert.equal(after,true);
 const previousTarget=[...maps].find(([,p])=>p===child)[0], ctx=await child.childContext(ids[4]);assert(ctx);
 const req=await child.rpc('Runtime.evaluate',{contextId:ctx,expression:"window.SignalContext.restartApp();true",returnByValue:true});
 assert.equal(req.result?.value,true);
 // Never click/select/relaunch the tab here: the parent must restore the SAME
 // child by itself, and remain the same MainWindow/CDP target throughout.
 const replacement=await until(async()=>{
  const rows=await listing();if(!rows.some(x=>x.id===targets[0].id)||rows.some(x=>x.id===previousTarget))return null;
  for(const row of rows){if(maps.has(row.id))continue;const p=await connect(row);
   if(await p.childMatches(ids[4])&&await p.ev("document.visibilityState==='visible'")){maps.set(row.id,p);return p}
   // The replacement may appear on CDP before its isolated preload is ready.
   p.dispose();
  }
 },155000,'The host did not restore the same Signal account after its restart request');
 attached.set(4,replacement);await inspect(4,'after-owned-restart');
 console.log('NATIVE_836_SIGNAL_ACCOUNTS '+JSON.stringify({panes:5,phases,windowMove:'passed',realAccounts:'UNTESTED',realSendReceive:'UNTESTED'}));
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>{for(const ws of sockets)ws.close()});
