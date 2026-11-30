'use strict';
// Opt-in real Electron integration using six isolated, offline guest sessions.
// No real account, stored cookie, credential, or chat is used by this fixture.
async function run({electron,bootstrap,preloadPath,reportPath,waitForAppReady,shutdown}){
 const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
 const {app,BrowserWindow,session}=electron,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const report={scope:'REAL_ELECTRON_SIX_WEBVIEWS_SYNTHETIC_PAGES',realAccount:'UNTESTED',versions:process.versions,checks:[],errors:[],events:[],stages:[]};let host;
 const guests=new Map,fixtures=new Map,slowTimers=new Set,pendingSlow=new Set;
 const releaseSlow=()=>{for(const release of pendingSlow)release()};
 /* Run 46520964203 measured that `bounded` alone was not enough: the guest renderer died with `killed, exit code 2`
  * again and the artifact still had no `wa-guest-startup.json`, only the captured stdout. The reason is that a
  * report written in the `finally` belongs to a process that reaches the `finally`, and this step ends two other
  * ways too — scripts/wa-guest-native-check.cjs sends SIGTERM at its 90 s ceiling, and Electron can take the whole
  * process down with a dead renderer. So the verdict is now written as it is learned: every check, every crash,
  * and a 2 s heartbeat. A killed step then loses the tail of a run instead of the entire answer, which is what has
  * made this step undiagnosable three runs in a row.
  */
 const began=Date.now();
 const persist=()=>{report.elapsedMs=Date.now()-began;try{fs.mkdirSync(path.dirname(reportPath),{recursive:true});fs.writeFileSync(reportPath,JSON.stringify(report,null,2))}catch{}};
 const heartbeat=setInterval(persist,2000);if(heartbeat.unref)heartbeat.unref();
 const stage=label=>{report.stages.push({label,ms:Date.now()-began});persist()};
 const check=(id,ok,result)=>{report.checks.push({id,ok,result});persist();if(!ok)throw Error(id+' failed: '+JSON.stringify(result))};
 // The launcher kills at 90 s and app launch plus teardown is not free, so the fixture gives itself less than the
 // ceiling it is measured against; scripts/wa-guest-boot.test.cjs pins the two numbers against each other.
 const DEADLINE_MS=60000;
 const left=()=>Math.max(0,DEADLINE_MS-(Date.now()-began));
 const requireBudget=(ms,label)=>{if(left()<ms)throw Error('fixture budget exhausted before '+label+': '+left()+'ms of '+DEADLINE_MS+'ms left after '+String(report.stages.map(s=>s.label).join('>')||'start'))};
 async function until(work,label,timeout=25000,describe=null){const budget=Math.min(timeout,left());const end=Date.now()+budget;while(Date.now()<end){if(await work())return;await wait(50)}throw Error(label+' timeout after '+budget+'ms (fixture budget '+DEADLINE_MS+'ms, stages '+String(report.stages.map(s=>s.label).join('>')||'start')+'): '+JSON.stringify(describe?describe():{}).slice(0,600))}
 /* Run 46516052978, macOS step 13: an `executeJavaScript`/`loadURL` await on a renderer that is gone never settles,
  * so the catch and the report write in the finally were never reached. Every renderer read goes through here: a
  * bounded read that fails is a sentence in the report, an unbounded one is a dead step with no evidence. The 1 s
  * floor exists because a race that fires in 0 ms would report a healthy renderer as a dead one; the phase guards
  * above are what keep the whole fixture inside its ceiling, not a longer per-read timer.
  */
 const bounded=(promise,label,ms=20000)=>{const budget=Math.max(1000,Math.min(ms,left()));return Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(Error(label+' did not answer in '+budget+'ms')),budget))])};
 let crashProbe=null;
 /* Run 46524251997, macOS step 13: the captured stdout ends with `[haituo-boot] layer: WhatsApp guest renderer exited;
  * isolated recovery` and then `Render process is gone: Error: Reason: killed, Exit Code: 2`, but the report the
  * per-guest listener had been persisting every 2s carried no `render-process-gone` event for any of the six slots.
  * Two different things produce that: a renderer the fixture does not hold died (the frozen core owns the shell
  * window too), or the guest's own listener never ran. Only a witness on the app-level event can tell them apart,
  * because that is the one event both of the shipped handlers are already listening to. It fingerprints each death
  * with which slot held that contents, what Electron called it and what it was showing.
  */
 const deaths=[];
 app.on('render-process-gone',(_event,contents,details)=>{
  const held=[...guests.values()].find(x=>x.guest===contents);let type=null,url='';
  /* Each read is guarded on its own: a contents that is already torn down can still answer getType() and throw on getURL(),
   * and losing the type with the url is how run 46524251997 would have read a guest as an unknown renderer.
   */
  try{type=contents?.getType?.()||null}catch{type='(unreadable)'}
  try{url=String(contents?.getURL?.()||'')}catch{url='(unreadable)'}
  deaths.push({slot:held?held.slot:null,contentsId:contents?.id??null,type,url:url.slice(0,80),reason:details?.reason||'unknown',exitCode:details?.exitCode??null,ms:Date.now()-began});
  report.deaths=deaths;persist();
 });
 try{
  /* The host exists before the gate is asked for the production door, and it says so on itself.
   * js/haituo-boot.js looks for a live window carrying the layer's will-attach-webview listener, so the fixture must
   * own a window before it can be answered. Run 46508587299 measured the door asking while the shell was still there;
   * runs 46508587299 and 46512013351 then measured this accessor's list coming back empty for a window the same
   * process had created a minute earlier (the witness said count:0, rows:[], with the boot log's own tracked window
   * list at 4 and mainWindow still held) — so the fallback alone could not fire: the host is invisible to the same
   * read as the shell. Making the fixture's verdict depend on the shell's lifetime would turn this step into a
   * window-survival test; instead the gate scans every window boot knows, prefers the app's own window over this one,
   * and the boot log says which it used. The fallback is not a weaker claim about the door: this window is a real
   * BrowserWindow, and it carries the production listener only because the layer attaches it to every window Electron
   * creates.
   */
  host=new BrowserWindow({show:true,width:900,height:700,webPreferences:{partition:'persist:haituo-wa-fixture-host-'+Date.now(),webviewTag:true,sandbox:true,contextIsolation:true,nodeIntegration:false}});
  host.__haituoFixtureHost=true;
  const attachHandler=await waitForAppReady();if(typeof attachHandler!=='function')throw Error('Production attach handler unavailable');
  for(let slot=0;slot<6;slot++){
   const partition='persist:caisheng-whatsapp-startup-fixture-'+Date.now()+'-'+slot,url='https://web.whatsapp.com/haituo-startup-fixture?slot='+slot,guestSession=session.fromPartition(partition);
   guestSession.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36');
   guestSession.protocol.handle('https',request=>{
    if(new URL(request.url).pathname==='/slow.png')return new Promise(resolve=>{const release=()=>{clearTimeout(timer);slowTimers.delete(timer);pendingSlow.delete(release);resolve(new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64'),{headers:{'content-type':'image/png'}}))};const timer=setTimeout(release,60000);slowTimers.add(timer);pendingSlow.add(release)});
    return new Response('<!doctype html><html><body><div id="main">Guest startup fixture '+slot+'</div><script>window.firstScript={hooksReady:window.__haituoWACreationHooks===true,nodeIntegration:typeof require};</script>'+(slot===0?'<img src="/slow.png">':'')+'</body></html>',{headers:{'content-type':'text/html'}});
   });
   bootstrap.installSession(guestSession,url);fixtures.set(partition,{slot,url});
  }
  // Only THIS disposable offline host replaces the app's main-window guard. The production listener stays reachable
  // through `attachHandler`, which the gate took off a live window above, so the fixture exercises it rather than
  // reimplementing it.
  host.webContents.removeAllListeners('will-attach-webview');
  host.webContents.on('will-attach-webview',(event,prefs,params)=>{const fixture=fixtures.get(params.partition);if(!fixture||params.src!==fixture.url){event.preventDefault();report.errors.push('Fixture attach allowlist rejected');return}attachHandler(event,prefs,params);if(event.defaultPrevented)report.errors.push('Production attach rejected slot '+fixture.slot)});
  host.webContents.on('did-attach-webview',(_event,guest)=>{
   const fixture=[...fixtures].find(([partition])=>session.fromPartition(partition)===guest.session)?.[1];if(!fixture){report.errors.push('Unexpected guest session');return}
   const state={guest,...fixture,dom:0,handshakes:0,loads:0,crashes:0};guests.set(fixture.slot,state);
   /* Every listener is put on the guest BEFORE the layer is handed it. Run 46524251997 froze the report with no
    * `render-process-gone` entry although the step's log said the layer's own crash isolation fired, so the ordering
    * here is now a fact the suite can pin rather than an assumption: if bootstrap.attach ever takes the guest over
    * (or throws on the way), this fixture still holds whatever the renderer did.
    */
   guest.on('dom-ready',()=>{state.dom++;report.events.push({type:'dom-ready',slot:state.slot,count:state.dom})});
   guest.on('did-finish-load',()=>state.loads++);
   guest.on('ipc-message',(_e,channel,value)=>{if(channel==='haituo-wa-preload-ready'&&value?.hooksReady===true)state.handshakes++});
   guest.on('render-process-gone',(_e,details)=>{state.crashes++;report.events.push({type:'render-process-gone',slot:state.slot,reason:details?.reason||'unknown',exitCode:details?.exitCode??null});persist()});
   guest.on('preload-error',(_e,_file,error)=>{report.errors.push('slot '+state.slot+': '+String(error.message));persist()});
   guest.setBackgroundThrottling(false);bootstrap.attach(guest,host.webContents);
  });
  const html=[...fixtures].map(([partition,{slot,url}])=>'<webview data-caisheng-workspace="fixture-'+slot+'" data-haituo-active="'+(slot===0)+'" style="position:absolute;inset:0;width:880px;height:650px;visibility:'+(slot===0?'visible':'hidden')+'" partition="'+partition+'" preload="'+pathToFileURL(preloadPath).href+'" src="'+url+'"></webview>').join('');
  // Load an empty host first: on Windows, awaiting a host that contains
  // initial webviews also waits for their outstanding resources.
  await bounded(host.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<!doctype html><html><body></body></html>')),'host document load',15000);
  await bounded(host.webContents.executeJavaScript('document.body.innerHTML='+JSON.stringify(html)+';true'),'host webview insertion',15000);
  const slotState=()=>({attached:guests.size,slots:[...guests.values()].map(x=>({slot:x.slot,dom:x.dom,handshakes:x.handshakes,loads:x.loads,crashes:x.crashes}))});
  /* Recorded into the report, not only into a timeout witness, because run 46524251997 counted 120
   * `WA sandbox preload + isolated observer ready` lines for 24 documents. That multiplier is either the preload
   * announcing per frame or the layer listening to the same guest several times, and the fixture's own counter is
   * what separates them: `handshakes` is this file's ipc-message listener, which can only fire once per document.
   * Five log lines against handshakes:1 is a repeated registration; five against handshakes:5 is the preload.
   */
  const snapshot=()=>{report.slots=[...guests.values()].map(x=>({slot:x.slot,dom:x.dom,handshakes:x.handshakes,loads:x.loads,crashes:x.crashes}));persist()};
  await until(()=>guests.size===6&&[...guests.values()].every(x=>x.dom&&x.handshakes),'six guest initialization',25000,slotState);stage('six-initialized');snapshot();
  // At 13s a pending image still prevents did-finish-load. It must not block a
  // document whose isolated preload and DOM already work (the old 12s gate did). The image is served to a 60s
  // timer below, so any wait past a few seconds proves the same thing; it is clamped to what the rest of the run
  // still needs so one slow phase cannot spend the launcher's whole ceiling and lose the report.
  const slowWait=Math.min(13000,Math.max(4000,left()-40000));report.slowWaitMs=slowWait;
  await wait(slowWait);
  requireBudget(8000,'the slow-resource gate');
  const slow=guests.get(0),panels=await bounded(host.webContents.executeJavaScript("document.querySelectorAll('[data-haituo-wa-startup]').length"),'host panel count');
  check('SLOW-RESOURCE-NO-STARTUP-OVERLAY',slow.dom>0&&slow.handshakes>0&&slow.loads===0&&panels===0,{dom:slow.dom,handshakes:slow.handshakes,loads:slow.loads,panels});
  releaseSlow();await until(()=>slow.loads>0,'released slow resource',25000,()=>({slot:slow.slot,loads:slow.loads,crashes:slow.crashes,dom:slow.dom}));
  requireBudget(14000,'the six page reads');
  for(const state of guests.values()){
   const page=await bounded(state.guest.executeJavaScript('({url:location.href,body:document.body.innerText,firstScript:window.firstScript})'),'guest '+state.slot+' page read'),prefs=state.guest.getLastWebPreferences();
   check('GUEST-'+state.slot+'-SANDBOX-PRELOAD',prefs.sandbox===true&&prefs.contextIsolation===true&&prefs.nodeIntegration===false&&page.url===state.url&&page.body.includes('Guest startup fixture')&&page.firstScript?.nodeIntegration==='undefined'&&page.firstScript?.hooksReady===false,{page,sandbox:prefs.sandbox});
  }
  stage('six-page-reads');
  for(let round=0;round<3;round++){

   requireBudget(12000,'reload round '+round);
   const before=[...guests.values()].map(x=>[x,x.dom]),priorLoads=slow.loads;
   await bounded(host.webContents.executeJavaScript(`(()=>{for(const [index,node] of [...document.querySelectorAll('webview')].entries()){node.dataset.haituoActive=String(index===${round%6});node.style.visibility=index===${round%6}?'visible':'hidden';node.reload()}})()`),'host reload round '+round);
   await until(()=>before.every(([state,count])=>state.dom>count),'six guest reload '+round,25000,slotState);stage('reloaded-'+round);
   const count=await bounded(host.webContents.executeJavaScript("document.querySelectorAll('[data-haituo-wa-startup]').length"),'host panel count round '+round);check('SIX-GUEST-RELOAD-'+round,count===0,{panels:count,guests:guests.size});releaseSlow();await until(()=>slow.loads>priorLoads,'reloaded slow resource',25000,()=>({slot:slow.slot,loads:slow.loads,crashes:slow.crashes,dom:slow.dom}));
  }
  snapshot();requireBudget(26000,'the crash-recovery round');
  const crashed=guests.get(5),before=crashed.dom,others=[...guests.values()].filter(x=>x!==crashed).map(x=>[x,x.dom]);
  /* Run 46524251997 froze the report at elapsedMs 14,956 — the stage `reloaded-2` — while the launcher killed the
   * child at 90,000ms. A run that is merely awaiting a promise that never settles keeps servicing its 2s heartbeat,
   * so a frozen heartbeat means the main process stopped turning over. These three stamps place that precisely:
   * armedMs is written before the call, callReturnedMs only if the synchronous call came back, and loopTickMs keeps
   * moving for as long as the loop still turns. armedMs without callReturnedMs is a block inside Electron's crash
   * call; callReturnedMs with loopTickMs running to the kill is a live loop waiting on something silent.
   */
  report.crashRound={slot:5,beforeDom:before,armedMs:Date.now()-began};persist();
  crashProbe=setInterval(()=>{report.crashRound.loopTickMs=Date.now()-began;persist()},250);if(crashProbe.unref)crashProbe.unref();
  crashed.guest.forcefullyCrashRenderer();
  report.crashRound.callReturnedMs=Date.now()-began;persist();
  await until(()=>crashed.crashes===1&&crashed.dom>before,'crashed guest automatic recovery',25000,()=>({crashes:crashed.crashes,dom:crashed.dom,before,reasons:report.events.filter(x=>x.type==='render-process-gone').slice(-3)}));
  report.crashRound.recoveredMs=Date.now()-began;clearInterval(crashProbe);crashProbe=null;persist();
  check('CRASH-RECOVERY-ACCOUNT-ISOLATION',others.every(([state,count])=>state.dom===count&&state.crashes===0),{crashes:crashed.crashes,recoveredDOM:crashed.dom,otherDOM:others.map(([state])=>state.dom)});
  const finalPanels=await bounded(host.webContents.executeJavaScript("document.querySelectorAll('[data-haituo-wa-startup]').length"),'host panel count after recovery');check('RECOVERY-CLEARS-ERROR-OVERLAY',finalPanels===0,{panels:finalPanels});
  snapshot();report.ok=!report.errors.length&&report.checks.every(x=>x.ok);
 }catch(error){report.ok=false;report.fatal=String(error.stack||error)}finally{
  host?.destroy();releaseSlow();for(const timer of slowTimers)clearTimeout(timer);
  // The verdict is written before teardown, then again after it. 1.6.9 awaited a handle it owned (E_.close() on
  // the bundle's Database); on the frozen 8.36.0 core the only way to close that database is the app's own quit
  // path, which may end this process on its own — and a step that lost its report that way would read as a 90s
  // harness timeout instead of the checks it actually ran. The second write is the authoritative one. The
  // heartbeat stops here so a finished step cannot keep the loop alive for a write that already happened.
  clearInterval(heartbeat);if(crashProbe)clearInterval(crashProbe);
  persist();console.log('WA_GUEST_STARTUP_REPORT',JSON.stringify(report));
  try{await shutdown();report.teardownClosed=true}catch(error){report.ok=false;report.teardownError=String(error.stack||error)}
  persist();console.log('WA_GUEST_STARTUP_REPORT_FINAL',JSON.stringify(report));
  app.exit(report.ok?0:1);
 }
}
module.exports={run};
