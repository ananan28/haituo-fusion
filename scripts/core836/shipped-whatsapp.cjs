// Drive the installed shell, not a stand-in. Only permitted with an empty CI test profile.
'use strict';
const {markers}=require('./live-whatsapp.cjs'),{grid,compare}=require('./wa-raster.cjs');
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
async function physical(pid,r,v){
 if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Main process identity unavailable');
 const script=require('node:path').join(__dirname,'wa-screen.ps1'),num=n=>{if(!Number.isFinite(n))throw Error('Invalid capture geometry');return String(n)};
 const {stdout}=await require('node:util').promisify(require('node:child_process').execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',script,'-AppId',String(pid),'-CssX',num(r.x),'-CssY',num(r.y),'-CssW',num(r.width),'-CssH',num(r.height),'-ViewportW',num(v.w),'-ViewportH',num(v.h)],{windowsHide:true,timeout:12000,maxBuffer:16384}).catch(()=>{throw Error('Native desktop read unavailable')});
 const miss=/^ERR:(NO_HWND|HIDDEN|MINIMIZED|NO_CLIENT_BOUNDS|BAD_SCALE|NO_CALIBRATION)$/.exec(stdout.trim());if(miss)return {reason:miss[1]};const m=/^([01]) ([A-Za-z0-9+/=]+)$/.exec(stdout.trim());if(!m)throw Error('Invalid framebuffer witness');
 return {owner:m[1]==='1',samples:Array.from(Buffer.from(m[2],'base64'))};
}
async function run(evaluate,{temporaryProfile,activePort,appPid}){
 if(!temporaryProfile||process.env.GITHUB_ACTIONS!=='true'||!Number.isInteger(activePort)||activePort<1||activePort>65535)throw Error('A disposable CI inspector is required');
 const list=async()=>(await (await fetch('http://127.0.0.1:'+activePort+'/json/list',{signal:AbortSignal.timeout(2500)})).json());
 const hostRow=(await list()).find(x=>x.type==='page'&&/^file:/.test(x.url)&&/\/app\.asar\/background\.html(?:[?#]|$)/i.test(x.url));if(!hostRow)throw Error('Shipped host target absent');
 const host=await cdp(hostRow.webSocketDebuggerUrl);let g,guestId;let privacy;let phase='initial',state={},kind=null,variance=0,openFixture=false,paint={};
 const safe=(outcome)=>console.log('SHIPPED_WA_LIVE '+JSON.stringify({outcome,phase,...state,x:undefined,y:undefined,guestTarget:!!g,kind,variance,paint,realAccount:'UNTESTED'}));
 try{
  const clean=await evaluate(`(()=>{const v=JSON.parse(localStorage.getItem('caisheng.workspaces.v3')||'[]');return Array.isArray(v)&&v.every(x=>x.id==='signal-main')&&!!document.querySelector('.CaishengPlatformShell__add')})()`);if(!clean)throw Error('Expected clean shell workspace');
  if(process.platform==='win32'){
   // Opt in to a desktop capture through Signal's own preference on the
   // disposable CI profile. Restore the exact prior value even on failure.
   const ctxs=[];const sock=new WebSocket(hostRow.webSocketDebuggerUrl);await new Promise((ok,fail)=>{sock.onopen=ok;sock.onerror=fail});let seq=0;const waiting=new Map();
   sock.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.executionContextCreated')ctxs.push(m.params.context.id);waiting.get(m.id)?.(m)};
   const cmd=(method,params={})=>new Promise((ok,fail)=>{const id=++seq,t=setTimeout(()=>{waiting.delete(id);fail(Error('Test privacy setting timed out'))},4000);waiting.set(id,r=>{clearTimeout(t);waiting.delete(id);r.error?fail(Error('Test privacy setting unavailable')):ok(r.result)});sock.send(JSON.stringify({id,method,params}))});
   await cmd('Runtime.enable');let settingCtx;
   for(const contextId of ctxs){const r=await cmd('Runtime.evaluate',{contextId,expression:"typeof window.Events?.getContentProtection==='function' && typeof window.Events?.setContentProtection==='function'",returnByValue:true});if(r.result?.value===true){settingCtx=contextId;break}}
   if(!settingCtx){sock.close();throw Error('Signal screen privacy setting not ready')}
   const setting=async(expression)=>{const r=await cmd('Runtime.evaluate',{contextId:settingCtx,expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error('Signal screen privacy preference failed');return r.result.value};
   const prior=await setting('window.Events.getContentProtection()');if(typeof prior!=='boolean'){sock.close();throw Error('Unreadable screen privacy preference')}
   privacy=async()=>{try{if(prior)await setting('window.Events.setContentProtection(true)')}finally{sock.close()}};
   if(prior)await setting('window.Events.setContentProtection(false)');if(await setting('window.Events.getContentProtection()')!==false)throw Error('Test profile did not allow screenshots');
   console.log('Disposable screenshot preference, previously protected:',prior);
   await evaluate('document.title='+JSON.stringify('HaituoGate-'+appPid));
   phase='windows-open-add-menu';await evaluate("document.querySelector('.CaishengPlatformShell__add').click()");
   let clicked=false;for(let i=0;i<24&&!clicked;i++){await delay(200);clicked=await evaluate(`(()=>{const b=[...document.querySelectorAll('.CaishengPlatformShell__picker button')].find(n=>n.textContent.includes('WhatsApp'));if(!b||b.disabled)return false;b.click();return true})()`)}
   if(!clicked)throw Error('Original Add Account menu did not offer WhatsApp');openFixture=true;
  }else{
   phase='mac-restore-workspace';
   // The Mac picker is an OS menu. Test the second supported path: startup with an existing legacy tab.
   // Model a returning workspace: write to THIS local app origin before reload.
   // No document-start injector or post-mount repair: the shell must restore it itself.
   const seeded=await evaluate(`(()=>{if(location.protocol!=='file:'||!location.pathname.endsWith('/background.html'))return false;const k='caisheng.workspaces.v3',id='whatsapp-fixture';const prior=JSON.parse(localStorage.getItem(k)||'[]');if(!Array.isArray(prior)||prior.some(x=>x.id!=='signal-main'))return false;localStorage.setItem(k,JSON.stringify([...prior,{id,platformId:'whatsapp',label:'fixture',createdAt:1}]));localStorage.setItem('caisheng.lastWorkspace',id);return JSON.parse(localStorage.getItem(k)).some(x=>x.id===id)&&localStorage.getItem('caisheng.lastWorkspace')===id})()`);
   if(!seeded)throw Error('Unable to seed and read back test workspace on the packaged app origin');
   await host.call('Page.enable',{});await host.call('Page.reload',{ignoreCache:false});
   for(let i=0;i<80;i++){await delay(260);try{state=await evaluate('('+inspectShell.toString()+')()');if(state.tabs===1&&state.stored){openFixture=true;break}}catch{}}
   if(!openFixture)throw Error('Old workspace did not produce a WhatsApp tab');
  }
  await host.call('Page.bringToFront');phase='select-visible-tab';let lastLog='';let clicked=false;
  const end=Date.now()+110000;
  while(Date.now()<end){await delay(400);state=await evaluate('('+inspectShell.toString()+')()');
   if(state.tabs===1&&!clicked){clicked=await evaluate(`(()=>{const b=document.querySelector('button[data-caisheng-tab-workspace^="whatsapp-"]');if(!b)return false;b.click();return true})()`);continue}
   const sig=[state.shell,state.stored,state.selected,state.tabs,state.guest,state.active,state.partition,state.visible,state.width,state.height,!!g].join('|');
   if(sig!==lastLog){safe('PROGRESS');lastLog=sig}
   if(!state.guest||!state.active||!state.partition||!state.visible||state.width<150||state.height<150)continue;
   phase='real-whatsapp-qr-or-chat';
   let hit;try{const rows=(await list()).filter(x=>['webview','page'].includes(x.type)&&new URL(x.url||'about:blank').origin==='https://web.whatsapp.com');if(rows.length!==1)continue;
    if(guestId!==rows[0].id){g?.close();g=await cdp(rows[0].webSocketDebuggerUrl);guestId=rows[0].id}
    const v=await g.call('Runtime.evaluate',{expression:'(()=>{const hit=('+markers.toString()+')();return hit?{...hit,vw:innerWidth,vh:innerHeight}:{kind:"waiting",ready:document.readyState,visible:document.visibilityState,canvas:!!document.querySelector("canvas"),unsupported:/unsupported|not supported|browser.*update|update.*browser|不支持|更新浏览器/i.test(document.body?.innerText||""),hasLayout:!!document.body?.childElementCount,status:performance.getEntriesByType("navigation")[0]?.responseStatus,asciiProduct:navigator.userAgent.includes(" Haituo/"),category:(t=>({browser:/Chrome|Opera|Safari|Firefox|浏览器/i.test(t),update:/upgrade|update|更新|升级/i.test(t),screen:/screen|window|small|屏幕|窗口/i.test(t),loading:/loading|加载/i.test(t),browserPage:/browser|unsupported/i.test(location.pathname),offline:/internet|offline|网络/i.test(t),cookies:/cookie|storage/i.test(t),error:/something|wrong|error|错误|出错/i.test(t),desktop:/desktop|download|下载/i.test(t),links:[...document.links].map(a=>/chrome|firefox|safari|edge|opera/i.test(a.href)),hasWorker:!!navigator.serviceWorker?.controller}))(document.body?.innerText||""),textLength:document.body?.innerText?.length,hasLogin:/log in|linked devices|phone number|登录|二维码|关联设备/i.test(document.body?.innerText||""),networkError:/failed|unavailable|network|retry|reload|重试|无法连接|网络错误/i.test(document.body?.innerText||""),appRoot:!!document.getElementById("app"),scripts:document.scripts.length,images:document.images.length,frames:document.querySelectorAll("iframe").length,svg:document.querySelectorAll("svg").length,buttons:document.querySelectorAll("button").length,inputs:document.querySelectorAll("input").length,resources:performance.getEntriesByType("resource").length,online:navigator.onLine}})()',returnByValue:true});hit=v.result?.value;
   }catch{g?.close();g=null;guestId=null;continue}if(!hit)continue;
   kind=hit.kind;if(kind==='waiting'){if(JSON.stringify(hit)!==JSON.stringify(paint))console.log('VIEW',JSON.stringify(hit));paint=hit;continue}if(!['qr','chat'].includes(kind))continue;
   phase='host-composited-site';const r={x:state.x+hit.x,y:state.y+hit.y,width:hit.width,height:hit.height};
   const hostView=await evaluate(`(()=>{const n=document.elementFromPoint(${r.x+r.width*.5},${r.y+r.height*.5});return {w:innerWidth,h:innerHeight,hit:n?.tagName==='WEBVIEW',overlay:n?.closest('.app-loading-screen')?'loading':n?.closest('[role=dialog]')?'dialog':n?.closest('.CaishengPlatformShell__signal')?'signal':n?.closest('.CaishengPlatformShell__settings')?'settings':n?.closest('.CaishengPlatformShell__content')?'workspace':'outside-workspace',tag:n?.tagName?.replace(/[^A-Z-]/g,'').slice(0,30)||'none',pageX:Math.round(scrollX),pageY:Math.round(scrollY)}})()`);
   // Capture the full viewport without a clip: clipping with default captureBeyondViewport
   // can temporarily re-layout embedded surfaces. Crop in RAM, mapping CSS to actual PNG dimensions.
   if(process.platform==='win32')await evaluate(`(()=>{for(const [i,color] of ['rgb(251,17,211)','rgb(13,243,179)'].entries()){
     const id='ht-ci-origin-'+i;if(document.getElementById(id))continue;const n=document.createElement('div');n.id=id;
     n.style.cssText='position:fixed!important;top:6px!important;left:'+(i?214:14)+'px!important;width:8px!important;height:8px!important;background:'+color+'!important;pointer-events:none!important;z-index:2147483647!important';document.body.append(n)}return true})()`);
   const opts={format:'png',fromSurface:true,captureBeyondViewport:false};
   const ref=grid((await g.call('Page.captureScreenshot',opts)).data,hit,{w:hit.vw,h:hit.vh});
   const comp=compare(ref,grid((await host.call('Page.captureScreenshot',opts)).data,r,hostView));
   paint={...comp,hit:hostView.hit,topTag:hostView.tag,overlay:hostView.overlay,cssRegion:{x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)},viewport:{w:hostView.w,h:hostView.h}};
   variance=comp.variance;let accepted=false;
   const match=m=>m.referenceVariance>120&&m.variance>100&&m.correlation>=0.70;
   if(process.platform==='win32'){phase='physical-desktop';try{const screen=await physical(appPid,r,hostView);if(screen.reason){paint.screen={unavailable:screen.reason}}else{const real=compare(ref,screen.samples);paint.screen={...real,owner:screen.owner};accepted=screen.owner&&match(real)}}catch{paint.screen={unavailable:true}}}
   else accepted=match(comp);
   if(!accepted||!hostView.hit){safe('PIXEL_MISMATCH');await delay(1200);continue}
   safe('PASS');return;
  }
  throw Error('Did not see a painted WhatsApp login/chat surface');
 }catch(e){safe('FAIL');throw e}
 finally{
  try{await privacy?.()}finally{g?.close();host.close()}
  // Restore only the single fixture record on the disposable runner for the following five-Signal test.
  if(openFixture){try{await evaluate(`(()=>{const list=JSON.parse(localStorage.getItem('caisheng.workspaces.v3')||'[]'),wa=list.filter(x=>x.platformId==='whatsapp');if(wa.length!==1||list.some(x=>x.id!=='signal-main'&&x!==wa[0]))return;document.querySelector('button[data-caisheng-tab-workspace="signal-main"]')?.click();localStorage.setItem('caisheng.workspaces.v3',JSON.stringify(list.filter(x=>x!==wa[0])));localStorage.setItem('caisheng.lastWorkspace','signal-main')})()`)}catch{}}
 }
}
module.exports={run};
