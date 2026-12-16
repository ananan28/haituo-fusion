// A separate network gate for the authentic guest. No URL queries, user text, screenshots or QR data leave the process.
'use strict';
const assert=require('node:assert/strict');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const site='https://web.whatsapp.com';
const networkCode=s=>String(s||'').match(/\bERR_(?:INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|CONNECTION_TIMED_OUT|CONNECTION_REFUSED|CONNECTION_RESET|NETWORK_UNREACHABLE|ADDRESS_UNREACHABLE|TIMED_OUT)\b/)?.[0];
// This function is serialised into the guest's main world. Never read the QR payload, contact list or message text.
function markers(){
 const visible=n=>{if(!n||!n.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;const r=n.getBoundingClientRect();return r.width>32&&r.height>32&&r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight};
 if(document.visibilityState!=='visible'||location.origin!=='https://web.whatsapp.com'||globalThis.process?.versions?.electron||typeof globalThis.require?.resolve==='function')return null;
 const find=sel=>{
  const nodes=Array.from(document.querySelectorAll(sel));
  const current=nodes.find(visible);if(current)return current;
  // A short desktop can place the login panel below the fold.
  const candidate=nodes.find(el=>el.checkVisibility()&&el.getBoundingClientRect().width>32);
  if(candidate)candidate.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
  return nodes.find(visible);
 };
 const qr=find('[data-ref] canvas,canvas[aria-label*="QR" i],[data-testid*="qrcode" i] canvas,[data-ref] svg,[data-testid*="qrcode" i] svg');
 const chat=find('#pane-side [role="grid"],#pane-side [role="list"],#pane-side [role="row"],[data-testid="chat-list"]');
 const n=qr||chat;if(!n)return null;const r=n.getBoundingClientRect();
 return {kind:qr?'qr':'chat',x:r.x,y:r.y,width:r.width,height:r.height};
}
function paintStats(image){const b=image.resize({width:96,height:96}).toBitmap();let dark=0,light=0,sum=0,sq=0,n=0;
 for(let i=0;i<b.length;i+=4){const y=(b[i]*0.114+b[i+1]*0.587+b[i+2]*0.299);dark+=y<80;light+=y>180;sum+=y;sq+=y*y;n++}
 return {contrast:Math.sqrt(Math.max(0,sq/n-(sum/n)**2)),dark:dark/n,light:light/n}
}
async function verify({win,getGuest,ready,state,session,host,partition,other}){
 const end=Date.now()+105000;let code;let authPage=false,painted=false,kind=null,attached=false,secure=false;
 const origin=()=>{try{return new URL(getGuest().getURL()).origin===site}catch{return false}};
 while(Date.now()<end){await sleep(450);const g=getGuest();if(!g||g.isDestroyed())continue;
  if(!attached){assert.strictEqual(g.session,session);assert.notEqual(session.getStoragePath(),null);assert.notEqual(session.getStoragePath(),other.getStoragePath());assert.equal(host.lookup(session),'whatsapp-fixture');assert.equal(host.lookup(other),undefined);
   const prefs=state.prefs||{};secure=prefs.sandbox===true&&prefs.contextIsolation===true&&prefs.nodeIntegration===false&&require('node:path').basename(prefs.preload||'')==='caisheng-webview-preload.js';assert.ok(secure,'unexpected guest preferences');attached=true}
  if(!origin())continue;let hit;try{hit=await g.executeJavaScript('('+markers.toString()+')()')}catch{continue}if(!hit)continue;authPage=true;kind=hit.kind;
  // capturePage coords are host DIPs; screenshots are never saved or printed. Account display can be obscured by a sibling.
  const pos=await win.webContents.executeJavaScript(`(()=>{const w=[...document.querySelectorAll('webview')].find(e=>e.partition===${JSON.stringify(partition)}||e.getAttribute('partition')===${JSON.stringify(partition)});if(!w||!w.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return null;const r=w.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()`);
  if(!pos||hit.x+hit.width>pos.width+1||hit.y+hit.height>pos.height+1)continue;
  const area={x:Math.ceil(pos.x+hit.x),y:Math.ceil(pos.y+hit.y),width:Math.floor(hit.width)-1,height:Math.floor(hit.height)-1};const stats=paintStats(await win.webContents.capturePage(area));
  painted=hit.kind==='qr'?stats.dark>.05&&stats.light>.05&&stats.contrast>38:stats.contrast>8;
  if(painted&&ready())break
 }
 if(!(authPage&&painted&&ready())){
  // Only aggregate counts and boolean UI markers from a fresh signed-out fixture.
  if(origin())try{
   const summary=await getGuest().executeJavaScript('('+function(){
    const body=document.body?.innerText||'';
    return {ready:document.readyState,visible:document.visibilityState,chars:body.length,
     linkPhone:/link with phone|phone number|使用手机号|电话号码|手机号码/i.test(body),
     update:/update|not supported|newer|unsupported|不支持|更新浏览器/i.test(body),
     retry:/retry|try again|重试|reload/i.test(body),
     loading:/loading|加载中/i.test(body),
     login:/log in|sign in|linked devices|登录|关联设备/i.test(body),
     counts:['canvas','svg','img','input','button','[data-ref]','[aria-label*=QR i]','[role=button]'].map(s=>document.querySelectorAll(s).length)};
   }.toString()+')()');
   console.log('WA_LOGIN_VIEW '+JSON.stringify(summary))
  }catch{console.log('WA_LOGIN_VIEW unavailable')}
  // Classify only confirmed transport failures; a renderer failure, HTTP denial, changed selector, or blank widget is not called a network outage.
  try{const res=await other.fetch(site+'/',{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(8000)});await res.body?.cancel()}catch(e){code=networkCode(e?.cause?.message)||networkCode(e.message)}
 }
 const outcome=authPage&&painted&&ready()?'PASS':code&&(!authPage&&attached)&&(!state.mainError||state.mainError===code)?'NETWORK_UNAVAILABLE':'FAIL';
 // No personally identifiable information is included. Coarse error names only.
 console.log('WA_LIVE '+JSON.stringify({outcome,attached,secure,preloadReady:ready(),authPage,painted,kind,mainError:state.mainError||null,controlNetwork:code||null,realAccount:'UNTESTED',source:'live-network'}));
 return outcome==='PASS'?0:outcome==='NETWORK_UNAVAILABLE'?2:1;
}
module.exports={verify,networkCode,paintStats,markers};
