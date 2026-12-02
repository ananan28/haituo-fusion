// Drive the installed shell, not a stand-in. Only permitted with an empty CI test profile.
'use strict';
const {markers}=require('./live-whatsapp.cjs'),pixels=require('./signal-frame.cjs');
const delay=n=>new Promise(r=>setTimeout(r,n));
async function cdp(url){
 const u=new URL(url);if(u.hostname!=='127.0.0.1'||u.protocol!=='ws:')throw Error('Invalid inspector target');
 const ws=new WebSocket(u),wait=new Map();let seq=0;await new Promise((resolve,reject)=>{let t=setTimeout(()=>{ws.close();reject(Error('Inspector connect timeout'))},3500);ws.onopen=()=>{clearTimeout(t);resolve()};ws.onerror=()=>{clearTimeout(t);reject(Error('Inspector unavailable'))}});
 ws.onmessage=e=>{const m=JSON.parse(e.data);wait.get(m.id)?.(m)};
 return {close:()=>ws.close(),call:(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;const t=setTimeout(()=>{wait.delete(id);reject(Error('Inspector command timeout'))},4500);
 wait.set(id,m=>{clearTimeout(t);wait.delete(id);m.error?reject(Error('Inspector command failed')):resolve(m.result)});ws.send(JSON.stringify({method,params,id}))})};
}
function inspectShell(){
 const shell=document.querySelector('.CaishengPlatformShell'),tabs=[...document.querySelectorAll('button[data-caisheng-tab-workspace^="whatsapp-"]')],id=tabs[0]?.getAttribute('data-caisheng-tab-workspace');
 const w=id&&[...document.querySelectorAll('webview')].find(w=>w.getAttribute('data-caisheng-workspace')===id),r=w?.getBoundingClientRect();
 let stored=false,selected=false;try{stored=JSON.parse(localStorage.getItem('caisheng.workspaces.v3')||'[]').some(e=>e.platformId==='whatsapp');selected=id&&localStorage.getItem('caisheng.lastWorkspace')===id}catch{}
 return {shell:!!shell,stored,selected:!!selected,tabs:tabs.length,guest:!!w,active:w?.getAttribute('data-haituo-active')==='true',partition:!!w&&w.getAttribute('partition')==='persist:caisheng-'+id,visible:!!w&&w.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}),width:Math.round(r?.width||0),height:Math.round(r?.height||0),x:r?.x||0,y:r?.y||0};
}
async function run(evaluate,{temporaryProfile,activePort}){
 if(!temporaryProfile||process.env.GITHUB_ACTIONS!=='true'||!Number.isInteger(activePort)||activePort<1||activePort>65535)throw Error('A disposable CI inspector is required');
 const list=async()=>(await (await fetch('http://127.0.0.1:'+activePort+'/json/list',{signal:AbortSignal.timeout(2500)})).json());
 const hostRow=(await list()).find(x=>x.type==='page'&&/^file:/.test(x.url)&&/\/app\.asar\/background\.html(?:[?#]|$)/i.test(x.url));if(!hostRow)throw Error('Shipped host target absent');
 const host=await cdp(hostRow.webSocketDebuggerUrl);let g,guestId;let phase='initial',state={},kind=null,variance=0,openFixture=false;
 const safe=(outcome)=>console.log('SHIPPED_WA_LIVE '+JSON.stringify({outcome,phase,...state,x:undefined,y:undefined,guestTarget:!!g,kind,variance,realAccount:'UNTESTED'}));
 try{
  const clean=await evaluate(`(()=>{const v=JSON.parse(localStorage.getItem('caisheng.workspaces.v3')||'[]');return Array.isArray(v)&&v.every(x=>x.id==='signal-main')&&!!document.querySelector('.CaishengPlatformShell__add')})()`);if(!clean)throw Error('Expected clean shell workspace');
  if(process.platform==='win32'){
   phase='windows-open-add-menu';await evaluate("document.querySelector('.CaishengPlatformShell__add').click()");
   let clicked=false;for(let i=0;i<24&&!clicked;i++){await delay(200);clicked=await evaluate(`(()=>{const b=[...document.querySelectorAll('.CaishengPlatformShell__picker button')].find(n=>n.textContent.includes('WhatsApp'));if(!b||b.disabled)return false;b.click();return true})()`)}
   if(!clicked)throw Error('Original Add Account menu did not offer WhatsApp');openFixture=true;
  }else{
   phase='mac-restore-workspace';
   // The Mac picker is an OS menu. Test the second supported path: startup with an existing legacy tab.
   // Seed before the React mount in the local host only. A passive effect from a previous mount can otherwise overwrite lastWorkspace.
   const seed=await host.call('Page.addScriptToEvaluateOnNewDocument',{source:`if(location.protocol==='file:'&&location.pathname.endsWith('/background.html')){localStorage.setItem('caisheng.workspaces.v3',JSON.stringify([{id:'whatsapp-fixture',platformId:'whatsapp',label:'fixture',createdAt:1}]));localStorage.setItem('caisheng.lastWorkspace','whatsapp-fixture')}`});
   try{await host.call('Page.reload',{ignoreCache:false});for(let i=0;i<80;i++){await delay(260);try{state=await evaluate('('+inspectShell.toString()+')()');if(state.tabs===1){openFixture=true;break}}catch{}}}
   finally{await host.call('Page.removeScriptToEvaluateOnNewDocument',{identifier:seed.identifier})}
   if(!openFixture)throw Error('Old workspace did not produce a WhatsApp tab');
  }
  phase='select-visible-tab';let lastLog='';let clicked=false;
  const end=Date.now()+110000;
  while(Date.now()<end){await delay(400);state=await evaluate('('+inspectShell.toString()+')()');
   if(state.tabs===1&&!clicked){clicked=await evaluate(`(()=>{const b=document.querySelector('button[data-caisheng-tab-workspace^="whatsapp-"]');if(!b)return false;b.click();return true})()`);continue}
   const sig=[state.shell,state.stored,state.selected,state.tabs,state.guest,state.active,state.partition,state.visible,state.width,state.height,!!g].join('|');
   if(sig!==lastLog){safe('PROGRESS');lastLog=sig}
   if(!state.guest||!state.active||!state.partition||!state.visible||state.width<150||state.height<150)continue;
   phase='real-whatsapp-qr-or-chat';
   let hit;try{const rows=(await list()).filter(x=>['webview','page'].includes(x.type)&&new URL(x.url||'about:blank').origin==='https://web.whatsapp.com');if(rows.length!==1)continue;
    if(guestId!==rows[0].id){g?.close();g=await cdp(rows[0].webSocketDebuggerUrl);guestId=rows[0].id}
    const v=await g.call('Runtime.evaluate',{expression:'('+markers.toString()+')()',returnByValue:true});hit=v.result?.value;
   }catch{g?.close();g=null;guestId=null;continue}if(!hit)continue;
   kind=hit.kind;if(!['qr','chat'].includes(kind))continue;
   phase='host-composited-site';const png=await host.call('Page.captureScreenshot',{format:'png',fromSurface:true,clip:{x:state.x+hit.x,y:state.y+hit.y,width:Math.floor(hit.width),height:Math.floor(hit.height),scale:1}});
   variance=pixels(png.data).variance; // Never persist or log screenshots of the QR code.
   if(variance<(kind==='qr'?1200:64))continue;
   safe('PASS');return;
  }
  throw Error('Did not see a painted WhatsApp login/chat surface');
 }catch(e){safe('FAIL');throw e}
 finally{
  g?.close();host.close();
  // Restore only the single fixture record on the disposable runner for the following five-Signal test.
  if(openFixture){try{await evaluate(`(()=>{const list=JSON.parse(localStorage.getItem('caisheng.workspaces.v3')||'[]'),wa=list.filter(x=>x.platformId==='whatsapp');if(wa.length!==1||list.some(x=>x.id!=='signal-main'&&x!==wa[0]))return;document.querySelector('button[data-caisheng-tab-workspace="signal-main"]')?.click();localStorage.setItem('caisheng.workspaces.v3',JSON.stringify(list.filter(x=>x!==wa[0])));localStorage.setItem('caisheng.lastWorkspace','signal-main')})()`)}catch{}}
 }
}
module.exports={run};
