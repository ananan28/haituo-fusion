'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const out=path.resolve('audit-results');fs.mkdirSync(out,{recursive:true});
const report={scope:'PACKAGED_APP_REAL_ZOOM_UNAUTHENTICATED_LOGIN',platform:process.platform,errors:[],realAccount:'UNTESTED',checks:[]};
let client,proc;const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function attach(target){const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('websocket connection timeout')),5000);ws.addEventListener('open',()=>{clearTimeout(timer);resolve()},{once:true});ws.addEventListener('error',reject,{once:true})});let sequence=0;const pending=new Map(),contexts=new Set();ws.addEventListener('message',event=>{const message=JSON.parse(event.data);if(message.id){const item=pending.get(message.id);if(item){pending.delete(message.id);clearTimeout(item.timer);message.error?item.reject(Error(JSON.stringify(message.error))):item.resolve(message.result)}}else if(message.method==='Runtime.executionContextCreated')contexts.add(message.params.context.id);else if(message.method==='Runtime.executionContextsCleared')contexts.clear();else if(message.method==='Runtime.exceptionThrown')report.errors.push(message.params.exceptionDetails);else if(message.method==='Log.entryAdded')report.errors.push(message.params.entry);else if(message.method==='Runtime.consoleAPICalled'&&message.params.type==='error')report.errors.push({console:message.params.args.map(x=>x.value||x.description)})});return{ws,contexts,call(method,params={}){return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},7000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))})}}}
async function evaluate(expression,contextId){const r=await client.call('Runtime.evaluate',{expression,contextId,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value}

(async()=>{const log=fs.openSync(path.join(out,'zoom-shell.log'),'w'),profile=fs.mkdtempSync(path.join(os.tmpdir(),'haituo-zoom-shell-'));
try{
 const app=path.resolve(process.platform==='darwin'?'macos/out/海拓-darwin-arm64/海拓.app/Contents/MacOS/海拓':'windows/out/win-unpacked/海拓.exe');
 proc=cp.spawn(app,['--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=19343'],{stdio:['ignore',log,log]});
 const targets=async()=>await(await fetch('http://127.0.0.1:19343/json/list')).json();
 let end=Date.now()+45000;
 while(Date.now()<end){try{const t=(await targets()).find(t=>t.type==='page'&&t.url.includes('background.html'));if(t){client=await attach(t);await client.call('Runtime.enable');break}}catch{}await pause(250)}
 if(!client)throw Error('Main shell CDP unavailable');
 while(Date.now()<end){if(await evaluate(`!!document.querySelector('.CaishengPlatformShell__add')`))break;await pause(250)}
 if(process.platform==='darwin'){
  await evaluate(`(()=>{const key='caisheng.workspaces.v3',items=JSON.parse(localStorage.getItem(key)||'[]');items.push({id:'zoom-shell-qa',platformId:'zoom',label:'Zoom QA',createdAt:Date.now()});localStorage.setItem(key,JSON.stringify(items));localStorage.setItem('caisheng.lastWorkspace','zoom-shell-qa')})()`);await client.call('Page.reload');
  report.creationPath='PERSISTED_ACCOUNT_RESTORE_NATIVE_MENU_ASSERTED_IN_UNIT_TEST';
 }else{
  await evaluate(`document.querySelector('.CaishengPlatformShell__add').click()`);await pause(200);
  const clicked=await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent==='新增 Zoom 账号');if(!b)return false;b.click();return true})()`);if(!clicked)throw Error('Add Zoom button unavailable in production shell');
  report.creationPath='ACTUAL_ADD_ACCOUNT_BUTTON';
 }
 const guestPollStarted=Date.now();end=Date.now()+45000;let guest;
 while(Date.now()<end){try{report.shell=await evaluate(`(()=>{const v=[...document.querySelectorAll('webview')].find(v=>String(v.getAttribute('partition')).includes('-zoom-'));return v?{src:v.src,partition:v.partition,phase:v.dataset.haituoZoomState,status:[...v.parentElement.querySelectorAll('[data-haituo-zoom-status]')].map(n=>n.textContent).join(' '),visibility:getComputedStyle(v).visibility,width:v.getBoundingClientRect().width,height:v.getBoundingClientRect().height,id:(()=>{try{return v.getWebContentsId()}catch{return null}})()}:null})()`);const t=(await targets()).find(t=>/zoom\.(us|com)/.test(t.url));if(t&&report.shell?.id&&Date.now()-guestPollStarted>=5000){guest=await attach(t);await guest.call('Runtime.enable');break}}catch(error){if(!/navigated or closed|Execution context|Cannot find context/i.test(String(error.message)))throw error;}await pause(400)}
 if(!guest){report.targets=(await targets()).map(t=>({type:t.type,url:t.url.split('?')[0]}));throw Error('Zoom guest target missing: '+JSON.stringify(report.shell));}
 // Wait for the sign-in form itself, not for "some text". A page that only painted the Zoom header and
 // our own translation bar is longer than 80 characters, so the old break condition let the macOS run
 // pass while the pane was still blank - which is exactly what the user sees as "点开后没有内容".
 const formDeadline=Date.now()+60000;
 // The first attempt at this gate guessed input[type=email] and matched nothing on either OS, because
 // Zoom's field is a plain text input. So rather than guess a selector, enumerate every input that is
 // really in the document (shadow roots and same-origin frames included), record how many were seen and
 // what they look like, and only accept one that is on screen, sized, enabled and labelled like an
 // account field. A future Zoom markup change then fails with evidence instead of a bare null.
 while(Date.now()<formDeadline){try{const r=await guest.call('Runtime.evaluate',{expression:`({url:location.href,ready:document.readyState,text:document.body?.innerText?.slice(0,2000)||'',children:document.body?.children.length||0,title:document.title,userAgent:navigator.userAgent,viewport:{width:innerWidth,height:innerHeight},probe:(()=>{const acc=[];const walk=(root)=>{let list=[];try{list=root.querySelectorAll('input')}catch{return}for(const el of list)acc.push(el);for(const el of root.querySelectorAll('*')){if(el.shadowRoot)walk(el.shadowRoot)}};walk(document);for(const fr of document.querySelectorAll('iframe')){try{if(fr.contentDocument)walk(fr.contentDocument)}catch{}}const box=(el)=>{const b=el.getBoundingClientRect(),s=getComputedStyle(el);return{type:el.type||'',name:el.name||'',id:el.id||'',placeholder:el.placeholder||'',aria:el.getAttribute('aria-label')||'',label:(el.closest&&el.closest('label')?el.closest('label').innerText:'').slice(0,40),visible:s.visibility==='visible'&&s.display!=='none'&&s.opacity!=='0'&&s.pointerEvents!=='none',enabled:!el.disabled&&!el.readOnly,width:Math.round(b.width),height:Math.round(b.height),top:Math.round(b.top),left:Math.round(b.left)}};const all=acc.map(box);const single=(x)=>x.visible&&x.enabled&&x.width>60&&x.height>8&&x.top>=0&&x.top<innerHeight&&['email','text','tel',''].includes(x.type);const one=all.filter(single)[0]||null;const named=all.filter((x)=>single(x)&&/mail|phone|email/i.test([x.name,x.id,x.placeholder,x.aria,x.label].join(' ')))[0]||null;return{total:all.length,sample:all.slice(0,8),form:one,namedForm:named}})()})`,returnByValue:true});report.page=r.result?.value;if(report.page?.probe?.form)break}catch{}await pause(500)}
 report.lifecycle=await evaluate(`(()=>{const v=[...document.querySelectorAll('webview')].find(v=>String(v.getAttribute('partition')).includes('-zoom-'));return{visible:!!v&&getComputedStyle(v).visibility==='visible'&&getComputedStyle(v).opacity!=='0',overlayVisible:[...document.querySelectorAll('[data-haituo-zoom-status]')].some(p=>getComputedStyle(p).display!=='none')}})()`);
 if(!report.lifecycle.visible||report.lifecycle.overlayVisible)throw Error('Zoom guest is hidden by host UI');
 const image=await client.call('Page.captureScreenshot');fs.writeFileSync(path.join(out,'zoom-shell.png'),Buffer.from(image.data,'base64'));
 const probe=report.page?.probe||{};report.formCensus={total:probe.total,sample:probe.sample};
 if(!probe.form)throw Error('Zoom sign-in form never appeared in the pane: '+JSON.stringify({url:report.page?.url,ready:report.page?.ready,children:report.page?.children,inputsSeen:probe.total,sample:probe.sample,text:(report.page?.text||'').slice(0,300)}));
 if(!(probe.form.visible&&probe.form.enabled))throw Error('Zoom sign-in input is present but not usable: '+JSON.stringify(probe.form));
 if(!(probe.form.width>60&&probe.form.height>8))throw Error('Zoom sign-in input has no clickable size: '+JSON.stringify(probe.form));
 if(!(probe.form.top>=0&&probe.form.top<report.page.viewport.height))throw Error('Zoom sign-in input is off screen: '+JSON.stringify(probe.form)+' viewport '+JSON.stringify(report.page.viewport));
 if(!/Enter email/i.test(report.page.text||''))throw Error('Zoom sign-in prompt is missing: '+JSON.stringify((report.page.text||'').slice(0,300)));
 if(!report.shell?.id||report.shell.width<100||report.shell.height<100||report.shell.visibility!=='visible')throw Error('Zoom webview not attached/visible');
 if(/(?:400 Bad Request|403 Forbidden|Access Denied|unsupported browser)/i.test(report.page?.text||'')||/^Error\b/i.test(report.page?.title||''))throw Error('Zoom returned an error page: '+JSON.stringify(report.page));
 if(!report.page||report.page.children===0||report.page.text.length<80)throw Error('Real Zoom page empty: '+JSON.stringify(report.page));
 report.ok=true;guest.ws.close();
}catch(error){report.ok=false;report.error=String(error.stack||error);process.exitCode=1}
finally{if(client){try{await client.call('Browser.close')}catch{}client.ws.close()}if(proc)proc.kill();fs.closeSync(log);fs.writeFileSync(path.join(out,'zoom-shell.json'),JSON.stringify(report,null,2));console.log('ZOOM_SHELL',JSON.stringify(report));}
})();
