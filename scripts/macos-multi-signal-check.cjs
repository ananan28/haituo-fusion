'use strict';
// Native macOS integration: five independent, unlinked Signal profiles.
// Uses a dedicated CI profile and records no message text or credentials.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
if(process.platform!=='darwin'||process.env.GITHUB_ACTIONS!=='true')throw Error('This test requires the isolated macOS CI runner');
const app=path.resolve('macos/out/海拓-darwin-arm64/海拓.app'),out=path.resolve('audit-results'),profile=path.join(process.env.RUNNER_TEMP||os.tmpdir(),'haituo-multisignal-ci');
fs.mkdirSync(out,{recursive:true});fs.mkdirSync(profile,{recursive:true});
const ids=Array.from({length:5},(_,i)=>`signal-ci-multi-${i+1}`),report={platform:process.platform,realAccounts:'UNTESTED',profiles:ids.length,checks:[],events:[],launches:[],startup:[],externalFocus:{status:'UNTESTED'},screenCapture:{status:'UNTESTED',files:[]},nativeInput:{status:'UNTESTED'}};
const pause=ms=>new Promise(r=>setTimeout(r,ms));let root,proc,log;const clients=new Map(),panes=new Map();
// Same bounded /json/list read as the other harnesses (scripts/cdp-read.cjs): an unbounded fetch here can only hang.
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
async function awaitCdpPage(ms){
 const deadline=Date.now()+ms;let silent=0,silentMs=0,seen='endpoint never listed a page';
 // Bounded + counted, same reason as scripts/inprocess-native-check.cjs: an unbounded fetch here can only hang, and
 // a step killed by GitHub's budget with no log reads as "the app never started".
 while(Date.now()<deadline){const read=await cdpList(19343,4000);if(!read.ok){silent+=1;silentMs+=read.ms;seen='endpoint did not answer ('+read.error+')'}else{const target=pageTargets(read.rows)[0];if(target)return{target};seen='no background.html among '+read.rows.map(x=>String(x.type)).join(',')}await pause(300)}
 return{last:Error(seen+' | '+silent+' reads gave up, '+silentMs+'ms of them')}
}
function macExecutable(){const dir=path.join(app,'Contents/MacOS');try{const[name]=fs.readdirSync(dir).filter(n=>!n.startsWith('.'));if(name)return path.join(dir,name)}catch{}return null}
/* Every run of this branch wrote a 0-byte multi-signal-startup.log, because /usr/bin/open starts the bundle through
 * launchd: the app inherits neither this process's environment (so HAITUO_BOOT_LOG never reached js/haituo-boot.js:25)
 * nor its stdout (so nothing had anywhere to be written to). scripts/inprocess-native-check.cjs proved the fix in
 * run 46408720227 — execute the bundle's own binary first and keep LaunchServices as the fallback — and the order is
 * recorded in report.startup so a failure says which launcher was reached.
 */
async function startApp(){
 const args=['--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=19343'];
 const attempts=[{mode:'direct-exec',binary:macExecutable()},{mode:'launchservices-open',binary:'/usr/bin/open'}].filter(item=>item.binary);
 let last;
 for(const attempt of attempts){
  const argv=attempt.mode==='launchservices-open'?['-n','-a',app,'--args',...args]:[...args,'--enable-logging=stderr'];
  proc=cp.spawn(attempt.binary,argv,{stdio:['ignore',log,log],env:{...process.env,HAITUO_BOOT_LOG:'1'}});
  const item={mode:attempt.mode,binary:attempt.binary,pid:proc.pid,page:false};
  proc.on('exit',(code,signal)=>{item.exitCode=code;item.signal=signal;if(attempt.mode==='launchservices-open')item.note='exit code belongs to /usr/bin/open, which returns once launchd accepts the bundle: 0 says nothing about the app'});
  report.startup.push(item);
  const wait=await awaitCdpPage(attempt.mode==='launchservices-open'?15000:30000);last=wait.last;
  if(wait.target){item.page=true;root=await attach(wait.target);await root.call('Runtime.enable');return}
  item.fetchError=String(wait&&wait.last||'no page target').slice(0,200);
  try{proc.kill('SIGKILL')}catch{}
  await pause(1500);
 }
 throw Error('Root CDP page unavailable — '+last+' | startup='+JSON.stringify(report.startup));
}
async function rootReady(){const deadline=Date.now()+45000;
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
  // A silent read used to leave `targets=[]`, which this function then reported as "no pages" — a product finding
  // that was never measured. It is counted instead, and named in the throw.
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
 const state=await evaluate(c,`(()=>{const b=document.body,t=b?.innerText||'',x=Math.max(1,Math.floor(innerWidth/2)),y=Math.max(1,Math.floor(innerHeight/2)),at=document.elementFromPoint(x,y);return {marker:b?.dataset.haituoMultiSignalMarker,visibility:document.visibilityState,width:innerWidth,height:innerHeight,textLength:t.trim().length,bodyVisible:!!b&&getComputedStyle(b).visibility==='visible'&&getComputedStyle(b).display!=='none',hitElement:!!at,loading:!!document.querySelector('.app-loading-screen')}})()`);
 if(state.marker!==id||state.visibility!=='visible'||state.width<100||state.height<100||state.textLength<10||!state.bodyVisible||!state.hitElement||state.loading)throw Error('Selected child not usable: '+JSON.stringify({id,stage,...state}));
 await evaluate(c,`window.__haituoMultiMouse=0;document.addEventListener('mousemove',()=>window.__haituoMultiMouse++,{once:true})`);
 await c.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:Math.floor(state.width/2),y:Math.floor(state.height/2)});await pause(100);
 if(!(await evaluate(c,'window.__haituoMultiMouse > 0')))throw Error('Selected child did not receive a test pointer event: '+id);
 if(saveImage){const shot=await c.call('Page.captureScreenshot',{format:'png'});const bytes=Buffer.from(shot.data,'base64');if(bytes.length<1000)throw Error('Child screenshot unexpectedly small: '+id);fs.writeFileSync(path.join(out,`multi-${id}-${stage}.png`),bytes);state.screenshotBytes=bytes.length;
  if(stage==='switch-3'||stage==='external-return'){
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
 log=fs.openSync(path.join(out,'multi-signal-startup.log'),'w');await startApp();await rootReady();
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
 await externalFocusTest(current);await nativePointerTest(current);
 /* The harness proving it left evidence: four runs of this step reported a clean five-account pass with a 0-byte
  * startup log, which is the same as saying nothing when a pane later reads hidden. The check is on the bytes, not
  * on the launcher's exit code, because /usr/bin/open exits 0 for a bundle that never printed a line. Same shape as
  * scripts/windows-multi-signal-check.cjs so the two platforms' artifacts read the same way.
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
