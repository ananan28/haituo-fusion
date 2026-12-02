'use strict';
// Windows integration: five independent, unlinked Signal profiles; native focus and OS input untested.
// Uses a dedicated CI profile and records no message text or credentials.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
if(process.platform!=='win32'||process.env.GITHUB_ACTIONS!=='true')throw Error('This test requires the isolated Windows CI runner');
const app=path.resolve('windows/out/win-unpacked/海拓.exe'),out=path.resolve('audit-results'),profile=path.join(process.env.RUNNER_TEMP||os.tmpdir(),'haituo-multisignal-ci');
fs.mkdirSync(out,{recursive:true});fs.mkdirSync(profile,{recursive:true});
const ids=Array.from({length:5},(_,i)=>`signal-ci-multi-${i+1}`),report={platform:process.platform,realAccounts:'UNTESTED',profiles:ids.length,checks:[],events:[],launches:[],externalFocus:{status:'UNTESTED'},screenCapture:{status:'UNTESTED',files:[]},nativeInput:{status:'UNTESTED'}};
const pause=ms=>new Promise(r=>setTimeout(r,ms));let root,proc,log;const clients=new Map(),panes=new Map();
// Every /json/list poll goes through this: an unbounded fetch inside a `catch{}` is how a wedged main thread becomes
// a step killed at its 12-minute budget with no verdict at all (see scripts/cdp-read.cjs).
const {cdpList,pageTargets}=require('./cdp-read.cjs');
async function attach(target){
 const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('CDP connect timeout')),10000);ws.addEventListener('open',()=>{clearTimeout(timer);resolve()},{once:true});ws.addEventListener('error',reject,{once:true})});
 let seq=0;const pending=new Map(),contexts=new Set();
 ws.addEventListener('message',event=>{const msg=JSON.parse(event.data);if(msg.id){const item=pending.get(msg.id);if(item){pending.delete(msg.id);clearTimeout(item.timer);msg.error?item.reject(Error(JSON.stringify(msg.error))):item.resolve(msg.result)}}else if(msg.method==='Runtime.executionContextCreated')contexts.add(msg.params.context.id);else if(msg.method==='Runtime.executionContextsCleared')contexts.clear()});
 return{ws,contexts,call(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))})}};
}
async function evaluate(client,expression,contextId){const r=await client.call('Runtime.evaluate',{expression,contextId,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value}
/* The door is window.Haituo.call, not window.SignalContext.caisheng*. The splice era hung launch/stop/isChildProfile
 * and the translation calls off SignalContext, and none of those names survive on the 8.36.0 core (measured over
 * src/app/js and the shipped bundles/preload/main.js: all eight return 0), so this suite could only ever report
 * "Root SignalContext unavailable" without launching anything. scripts/inprocess-native-check.cjs proved this door
 * end to end in run 46408720227.
 */
async function api(name,payload){for(const id of root.contexts){try{if(await evaluate(root,"typeof window.Haituo?.call==='function'",id))return await evaluate(root,`window.Haituo.call(${JSON.stringify(name)},${JSON.stringify(payload===undefined?null:payload)})`,id)}catch(error){if(!/context|destroyed/i.test(String(error)))throw error}}throw Error('TEST_BLOCKED: the shell window has no injected Haituo world, so nothing can be asked of it')}
async function rootReady(){const began=Date.now(),deadline=began+45000;let silent=0,silentMs=0,seen='endpoint never listed a page';
 /* The read is bounded and counted. Before this, one silent /json/list would park the step until GitHub killed it,
  * and the bare `catch{}` meant the run could not even say how many reads had failed: 'Root CDP page unavailable'
  * left "the app never started" and "the app stopped answering CDP" as one indistinguishable outcome.
  */
 while(Date.now()<deadline){const read=await cdpList(19343,4000);if(!read.ok){silent+=1;silentMs+=read.ms;seen='endpoint did not answer ('+read.error+')'}else{const target=pageTargets(read.rows)[0];if(target){root=await attach(target);await root.call('Runtime.enable');break}seen='no background.html among '+read.rows.map(x=>String(x.type)).join(',')}await pause(300)}
 if(!root)throw Error('Root CDP page unavailable — '+seen+' | '+silent+' reads gave up, '+silentMs+'ms of them, after '+((Date.now()-began)/1000).toFixed(1)+'s');
 while(Date.now()<deadline){try{if(await evaluate(root,"!!document.querySelector('.CaishengPlatformShell') && ![...document.querySelectorAll('.app-loading-screen')].some(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden')"))return}catch{}await pause(400)}throw Error('Main shell did not start')}
async function select(id){await evaluate(root,`document.querySelector(${JSON.stringify('button[data-caisheng-tab-workspace="'+id+'"]')})?.click()`);const deadline=Date.now()+15000;while(Date.now()<deadline){if(await evaluate(root,`document.querySelector(${JSON.stringify('button[data-caisheng-tab-workspace="'+id+'"]')})?.getAttribute('aria-pressed')==='true'`))return;await pause(150)}throw Error('Tab did not select: '+id)}
async function findChild(id){
 /* A pane is this account's when the main process says so: js/haituo-boot.js publishes window.Haituo.profile from
  * contents.__haituoChildProfile (js/haituo-child-routes.js:1043) and mirrors it onto <html data-haituo-profile>.
  * The splice-era probe (SignalContext.caishengIsChildProfile + config.userDataPath) has no counterpart on 8.36.0,
  * so it could only ever time out. */
 const identityProbe="(()=>{const h=window.Haituo,el=document.documentElement,d=el?.dataset||{};return{profile:h?.profile||d.haituoProfile||el?.getAttribute('data-haituo-boot')||null,partition:h?.partition||d.haituoSessionPartition||null,proof:h?.partitionProof||d.haituoPartitionProof||null,storage:h?.storagePath||d.haituoStoragePath||null,askedFor:h?.expectedPartition||d.haituoExpectedPartition||null,contentsId:h?.contentsId??null,token:!!h?.token,haituo:typeof h,loading:!!document.querySelector('.app-loading-screen')}})()";
 const began=Date.now(),deadline=began+65000;let seen=[];const listFailures=[];let silent=0,silentMs=0;
 while(Date.now()<deadline){
  /* Counted, bounded, and never mistaken for an empty app: a read that does not answer used to leave `targets=[]`,
   * which the failure sentence below then reported as "no pages", i.e. as a product finding that was never measured.
   */
  const listing=await cdpList(19343,4000);
  if(!listing.ok){silent+=1;silentMs+=listing.ms;listFailures.push({at:Date.now()-began,ms:listing.ms,error:listing.error});await pause(500);continue}
  const targets=listing.rows;
  for(const target of targets.filter(t=>t.type==='page'&&t.url.includes('background.html')&&t.webSocketDebuggerUrl!==root.ws.url&&!([...clients.values()].some(v=>v.ws.url===t.webSocketDebuggerUrl)))){
   let c,retain=false;try{c=await attach(target);await c.call('Runtime.enable');let match=false;
    for(const contextId of c.contexts){try{const value=await evaluate(c,identityProbe,contextId);if(value?.profile===id&&!value.loading){match=true;panes.set(id,value);break}if(value?.profile)seen.push({page:(target.title||'').slice(0,40),...value})}catch{}}
    if(match){retain=true;return c;}
   }catch{}finally{if(c&&!retain&&c.ws.readyState===WebSocket.OPEN)c.ws.close()}
  }
  await pause(500);
 }
 /* "did not initialize" alone could not tell an account that never started from one whose pane started but whose
  * identity was never published, which is the difference between a product bug and a blind test. */
 throw Error('Child profile did not initialize: '+id+' | pages seen: '+JSON.stringify(seen.slice(-6)).slice(0,900)
  +' | /json/list reads that did not answer: '+silent+' ('+silentMs+'ms total, last '+JSON.stringify(listFailures.slice(-3)).slice(0,300)+')');
}
async function inspect(id,stage,saveImage=false){
 const c=clients.get(id);if(!c||c.ws.readyState!==WebSocket.OPEN)throw Error('Child renderer missing: '+id);
 const read=()=>evaluate(c,`(()=>{const b=document.body,t=b?.innerText||'',x=Math.max(1,Math.floor(innerWidth/2)),y=Math.max(1,Math.floor(innerHeight/2)),at=document.elementFromPoint(x,y);return {marker:b?.dataset.haituoMultiSignalMarker,visibility:document.visibilityState,width:innerWidth,height:innerHeight,textLength:t.trim().length,bodyVisible:!!b&&getComputedStyle(b).visibility==='visible'&&getComputedStyle(b).display!=='none',hitElement:!!at,loading:!!document.querySelector('.app-loading-screen')}})()`);
 /* The claim being tested is "the account I just picked is on screen", not "it was on screen in the first frame",
  * so a tab click gets a bounded settle window and every field that never arrived is named. Run 46473021331 failed
  * here with only document.visibilityState wrong, which is the difference between the main process never marking
  * the pane visible (js/haituo-child-routes.js:syncVisibility), the widget refusing to show it, and the shell
  * window not being able to paint — so the failure now quotes the main process's own witness (route child-panes)
  * and the pane's focus record instead of guessing. Nothing here relaxes the gate: the same fields still throw. */
  const failed=s=>[s.marker!==id&&'marker',s.visibility!=='visible'&&'visibility',s.width<100&&'width',s.height<100&&'height',s.textLength<10&&'textLength',!s.bodyVisible&&'bodyVisible',!s.hitElement&&'hitElement',s.loading&&'loading'].filter(Boolean);
  const began=Date.now();let state=null,bad=[];const readFailures=[];
  /* One dropped read is not a verdict either way. Each evaluate carries a 15s ceiling, so a single stalled read used
   * to escape as a bare `CDP timeout Runtime.evaluate` and the pane never got its settle window — which is the worst
   * place to lose it, because this is the step that decides whether a switched account is really on screen. The
   * fields, the window and the throw are unchanged; a read that answered nothing is counted and printed instead. */
  const poll=async()=>{try{state=await read();bad=failed(state)}catch(error){readFailures.push(String(error&&error.message||error).slice(0,70))}};
  await poll();
  while((!state||bad.length)&&Date.now()<began+6000){await pause(250);await poll()}
  if(!state)throw Error('Selected child never answered CDP within 6s: '+id+' | reads that failed: '+JSON.stringify(readFailures.slice(-6)).slice(0,400));
  if(bad.length){
   const witness=await api('child-panes').catch(error=>({error:String(error&&error.message||error).slice(0,120)}));
   fs.writeFileSync(path.join(out,"selected-pane-stack.json"),JSON.stringify({stage,attachedViews:witness?.attachedViews,frame:witness?.frame},null,2));
   const page=await evaluate(c,`(()=>{let s=null;try{s=typeof window.haituoPageBridge?.state==='function'?window.haituoPageBridge.state():null}catch{}return{focusFlag:document.documentElement?.dataset?.haituoFocus??null,focusPushes:s?.focusPushes??null,focusActive:s?.focusActive??null,door:typeof window.Haituo?.call}})()`).catch(error=>({error:String(error&&error.message||error).slice(0,120)}));
   /* A throw used to be the last thing this step said, and run 46494328177 proved that is not enough: the sentence
    * named the field (visibility) and the witness (declared true, widget shown, rail rectangle, painted text) but
    * nothing in the artifact showed what the user would have seen, so the occlusion question had to be re-litigated
    * from the code. The screenshot, the pane's own identity row and the page count are all collected on the failure
    * path only — the gate below is unchanged and still throws with the same fields.
    */
   let shot=null;
   try{const image=await c.call('Page.captureScreenshot',{format:'png'});const bytes=Buffer.from(image.data,'base64');
    const file=`multi-${id}-${stage}-FAILED.png`;fs.writeFileSync(path.join(out,file),bytes);shot={file,bytes:bytes.length};
   }catch(error){shot={error:String(error&&error.message||error).slice(0,90)}}
   const listing=await cdpList(19343,4000);
   const pages=listing.ok?{rows:listing.rows.length,background:listing.rows.filter(t=>t.type==='page'&&String(t.url).includes('background.html')).length}
    :{unreadable:String(listing.error).slice(0,90),ms:listing.ms};
   /* `frame` is lifted out of the witness and placed before the long fields because this sentence is capped: run
    * 46516052978 carried the whole witness and the artifact still lost the one reading that says whether Chromium
    * was drawing the pane at all. The gate above it is untouched. */
   throw Error('Selected child not usable: '+JSON.stringify({id,stage,waitedMs:Date.now()-began,failedFields:bad,frame:witness?.frame??null,readFailures:readFailures.slice(-4),screenshot:shot,identity:panes.get(id)||null,childPages:pages,...state,witness,page}).slice(0,2600));
  }
  if(Date.now()>began+500)state.settleMs=Date.now()-began;
 await evaluate(c,`window.__haituoMultiMouse=0;document.addEventListener('mousemove',()=>window.__haituoMultiMouse++,{once:true})`);
 await c.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:Math.floor(state.width/2),y:Math.floor(state.height/2)});await pause(100);
 if(!(await evaluate(c,'window.__haituoMultiMouse > 0')))throw Error('Selected child did not receive a test pointer event: '+id);
 if(saveImage){const shot=await c.call('Page.captureScreenshot',{format:'png'});const bytes=Buffer.from(shot.data,'base64');if(bytes.length<1000)throw Error('Child screenshot unexpectedly small: '+id);fs.writeFileSync(path.join(out,`multi-${id}-${stage}.png`),bytes);state.screenshotBytes=bytes.length;
  if(false){
   const file=path.join(out,`screen-${id}-${stage}.png`),capture=cp.spawnSync('/usr/sbin/screencapture',['-x','-t','png',file],{timeout:10000,stdio:'pipe'});
   if(capture.status===0&&fs.existsSync(file)&&fs.statSync(file).size>1000){report.screenCapture.status='CAPTURED';report.screenCapture.files.push(path.basename(file))}
   else if(report.screenCapture.status!=='CAPTURED')report.screenCapture={status:'UNTESTED',files:[],reason:'macOS screen capture unavailable on CI runner'};
  }
 }
 report.events.push({id,stage,...state});
}
function frontmost(){const r=cp.spawnSync('/usr/bin/osascript',['-e','tell application "System Events" to get name of first application process whose frontmost is true'],{encoding:'utf8',timeout:10000});return r.status===0?r.stdout.trim():null}
async function externalFocusTest(id){
 const previous=frontmost();const finder=cp.spawnSync('/usr/bin/osascript',['-e','tell application "Finder" to activate'],{encoding:'utf8',timeout:10000});await pause(700);const away=frontmost();
 if(finder.status!==0||!away||away===previous){report.externalFocus={status:'UNTESTED',reason:'Finder activation/frontmost state unavailable on CI runner'};return}
 const restore=cp.spawnSync('/usr/bin/open',['-a',app],{encoding:'utf8',timeout:10000});await pause(1200);const back=frontmost();
 if(restore.status!==0||!back||back===away){report.externalFocus={status:'UNTESTED',reason:'Unable to verify application returned to foreground'};return}
 await inspect(id,'external-return',true);report.externalFocus={status:'PASS',away,back};
}
async function nativePointerTest(id){
 if(report.externalFocus.status!=='PASS'){report.nativeInput={status:'UNTESTED',reason:'Application foreground could not be verified'};return}
 const file=path.join(out,'multi-native-click.swift'),binary=path.join(out,'multi-native-click');
 fs.writeFileSync(file,`import Foundation\nimport ApplicationServices\nimport Darwin\nguard AXIsProcessTrusted() else { exit(2) }\nguard CommandLine.arguments.count == 3, let x = Double(CommandLine.arguments[1]), let y = Double(CommandLine.arguments[2]) else { exit(3) }\nlet pt = CGPoint(x: x, y: y)\nfor kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] { guard let e = CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: pt, mouseButton: .left) else { exit(4) }; e.post(tap: .cghidEventTap); usleep(100000) }\n`);
 const build=cp.spawnSync('/usr/bin/swiftc',[file,'-o',binary],{timeout:60000,stdio:'pipe'});if(build.status!==0){report.nativeInput={status:'UNTESTED',reason:'Could not compile native input probe'};return}
 const query=cp.spawnSync('/usr/bin/osascript',['-e','tell application "System Events" to tell process "海拓" to get {position of front window, size of front window}'],{encoding:'utf8',timeout:10000});
 const numbers=(query.stdout||'').match(/-?\d+/g)?.map(Number)||[];
 if(query.status!==0||numbers.length!==4||numbers[2]<200||numbers[3]<200){report.nativeInput={status:'UNTESTED',reason:'macOS window geometry/accessibility unavailable'};return}
 const c=clients.get(id);await evaluate(c,`window.__haituoNativeDown=0;document.addEventListener('mousedown',()=>window.__haituoNativeDown++,{once:true})`);
 const click=cp.spawnSync(binary,[String(Math.round(numbers[0]+numbers[2]*.65)),String(Math.round(numbers[1]+numbers[3]*.62))],{timeout:10000,stdio:'pipe'});
 if(click.status===2){report.nativeInput={status:'UNTESTED',reason:'macOS Accessibility permission unavailable'};return}
 if(click.status!==0){report.nativeInput={status:'UNTESTED',reason:'Native input probe failed'};return}
 await pause(450);const delivered=await evaluate(c,'window.__haituoNativeDown > 0');
 if(!delivered)throw Error('OS-level mouse click did not reach the selected Signal view');
 report.nativeInput={status:'PASS',event:'mousedown'};
}
(async()=>{try{
 /* HAITUO_BOOT_LOG=1 is what makes the pane's own story readable afterwards: src/app/js/haituo-child-routes.js logs
  * every visibility decision (and every re-assert) through that flag, and without it a page that stayed hidden could
  * only be described from the outside. Same reason scripts/inprocess-native-check.cjs:219 sets it.
  */
 log=fs.openSync(path.join(out,'multi-signal-startup.log'),'w');proc=cp.spawn(app,['--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=19343'],{stdio:['ignore',log,log],env:{...process.env,HAITUO_BOOT_LOG:'1'}});await rootReady();
 await evaluate(root,`(()=>{const list=JSON.parse(localStorage.getItem('caisheng.workspaces.v3')||'[]').filter(x=>!${JSON.stringify(ids)}.includes(x.id));for(const [i,id] of ${JSON.stringify(ids)}.entries())list.push({id,platformId:'signal',label:'CI Signal '+(i+1),createdAt:Date.now()});localStorage.setItem('caisheng.workspaces.v3',JSON.stringify(list));localStorage.setItem('caisheng.lastWorkspace','signal-main')})()`);
 await root.call('Page.reload');let deadline=Date.now()+30000;while(Date.now()<deadline){try{if(await evaluate(root,`!!document.querySelector(${JSON.stringify('button[data-caisheng-tab-workspace="'+ids[4]+'"]')})`))break}catch{}await pause(300)}
 for(const id of ids){const launch=await api('launch-signal-profile',{id}).catch(error=>({ok:false,error:String(error&&error.message||error)}));report.launches.push({id,launch});await select(id);const c=await findChild(id);clients.set(id,c);await evaluate(c,`document.body.dataset.haituoMultiSignalMarker=${JSON.stringify(id)}`);await pause(350);await inspect(id,'initial',true)}
 if(new Set([...clients.values()].map(c=>c.ws.url)).size!==5)throw Error('Signal profiles did not use five distinct renderers: '+JSON.stringify(ids.map(i=>({id:i,url:clients.get(i)?.ws.url}))));
 /* Five renderers is not five accounts: two panes on one session read the same SQLCipher file, so one login would
  * silently be both. This is the same storage-isolation gate scripts/inprocess-native-check.cjs holds for one. */
 const panesFor=ids.map(i=>({id:i,...(panes.get(i)||{})}));
 if(panesFor.some((p,i)=>p.partition!==`persist:haituo-signal-${ids[i]}`||!['session-identity','storage-path'].includes(p.proof)))throw Error('Embedded accounts are not each proven to own their storage partition: '+JSON.stringify(panesFor));
 report.checks.push({id:'FIVE-INDEPENDENT-CHILD-VIEWS',ok:true,count:clients.size,panes:panesFor,launches:report.launches});
 for(let round=0;round<3;round++)for(const id of (round%2?[...ids].reverse():ids)){await select(id);await pause(450);await inspect(id,`switch-${round+1}`,round===2)}
 report.checks.push({id:'FIFTEEN-ACCOUNT-SWITCHES',ok:true,count:15});
 const current=ids[ids.length-1];await select(current);await pause(300);
 await evaluate(root,"document.querySelector('.CaishengPlatformShell__settingsButton').click()");await pause(450);await evaluate(root,"document.querySelector('.CaishengPlatformShell__settingsButton').click()");await pause(600);await inspect(current,'settings-return',true);report.checks.push({id:'OPEN-CLOSE-SETTINGS',ok:true});
 report.externalFocus={status:'UNTESTED',reason:'Windows native focus test not implemented'};report.nativeInput={status:'UNTESTED',reason:'Windows system-level pointer not tested'};
 /* The harness proving it left evidence. A five-account pass over a log nobody can read is not evidence, and on
  * Windows this file is also the only place the repair ladder's own words land (`became visible after N repair(s)` /
  * `declared visible but its own page still reads hidden [flag > resize > re-attach(…)]`), which is the difference
  * between a fixed bug and a run that merely stopped printing.
  */
 const logFile=path.join(out,'multi-signal-startup.log');const logBytes=fs.statSync(logFile).size;
 const logFd=fs.openSync(logFile,'r');const head=Buffer.alloc(Math.min(logBytes,400000));fs.readSync(logFd,head,0,head.length,0);fs.closeSync(logFd);
 const read=head.toString('utf8');const grab=(pattern,limit=5)=>(read.match(pattern)||[]).slice(0,limit).map(line=>line.slice(0,700));
 const bootLines=(read.match(/\[haituo-boot\]/gu)||[]).length;
 report.checks.push({id:'STARTUP-EVIDENCE-WRITTEN',
  ok:logBytes>1000&&bootLines>20&&/renderer layer injected/u.test(read),
  bytes:logBytes,bootLines,
  attachLines:grab(/will-attach-webview handler attached to window[^\n]*/gu,8),
  visibleRepairs:grab(/inprocess pane \([^)\n]*\) became visible after[^\n]*/gu),
  stuckPanes:grab(/inprocess pane \([^)\n]*\) is declared visible but[^\n]*/gu),
  /* The stuck line alone says a pane was declared visible and stayed hidden; the witness lines that follow it are what
   * say who was covering it. They are grabbed separately because the layer prints one per pane on purpose (the boot
   * logger cuts a message at 912 characters) and a single 5-line cap would drop exactly the panes a five-account run
   * is being run to find.
   */
  stuckWitness:grab(/inprocess pane \([^)\n]*\) witness[^\n]*/gu,32),
  /* The protected settings store is the other story this log holds: 1.6.9's five-account run refused no writes, while
   * run 46529710946 spent the whole session unable to save a setting (72 failed decrypts, 288 refused writes) because
   * the recovery that was supposed to run after app ready had no caller in 1.7.5. Counts, not contents: these lines
   * name a file, and a settings line can carry a key.
   */
  settingsDecryptFailures:(read.match(/decryption failed for/gu)||[]).length,
  refusedSettingsWrites:(read.match(/refusing to overwrite/gu)||[]).length,
  settingsRecovery:grab(/haituo: [^\n]*(stayed undecryptable on Windows|quarantined as|restoring settings from backup)[^\n]*/gu,6)});
}catch(error){report.fatal=String(error.stack||error)}finally{
 if(root){for(const id of ids)try{await api('stop-signal-profile',{id})}catch{}try{await root.call('Browser.close')}catch{}try{root.ws.close()}catch{}}
 for(const c of clients.values())try{c.ws.close()}catch{}if(log!==undefined)fs.closeSync(log);
 report.ok=!report.fatal&&report.checks.length===4&&report.checks.every(c=>c.ok);fs.writeFileSync(path.join(out,'multi-signal-report.json'),JSON.stringify(report,null,2));console.log('MULTI_SIGNAL_SUMMARY',JSON.stringify(report));process.exitCode=report.ok?0:1;
}})();
