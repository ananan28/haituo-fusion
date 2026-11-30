'use strict';
// Opt-in real Electron integration using six isolated, offline guest sessions.
// No real account, stored cookie, credential, or chat is used by this fixture.
async function run({electron,bootstrap,preloadPath,reportPath,waitForAppReady,shutdown}){
 const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
 const {app,BrowserWindow,session}=electron,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const report={scope:'REAL_ELECTRON_SIX_WEBVIEWS_SYNTHETIC_PAGES',realAccount:'UNTESTED',versions:process.versions,checks:[],errors:[],events:[]};let host;
 const guests=new Map,fixtures=new Map,slowTimers=new Set,pendingSlow=new Set;
 const releaseSlow=()=>{for(const release of pendingSlow)release()};
 const check=(id,ok,result)=>{report.checks.push({id,ok,result});if(!ok)throw Error(id+' failed: '+JSON.stringify(result))};
 async function until(work,label,timeout=25000,describe=null){const end=Date.now()+timeout;while(Date.now()<end){if(await work())return;await wait(50)}throw Error(label+' timeout after '+timeout+'ms: '+JSON.stringify(describe?describe():{}).slice(0,700))}
 /* Run 46516052978, macOS step 13: the door gate answered, six guests were created, a guest renderer died with
  * `killed, exit code 2`, and the step ended as `WA_GUEST_TEST_TIMEOUT` with no report file at all — because an
  * `executeJavaScript`/`loadURL` await on a renderer that is gone never settles, so the catch and the report write
  * in the finally were never reached. Every renderer read in this fixture goes through here instead: a bounded read
  * that fails is a sentence in the report, an unbounded one is a dead hour of CI.
  */
 const bounded=(promise,label,ms=20000)=>Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(Error(label+' did not answer in '+ms+'ms')),ms))]);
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
   guest.setBackgroundThrottling(false);bootstrap.attach(guest,host.webContents);
   guest.on('dom-ready',()=>{state.dom++;report.events.push({type:'dom-ready',slot:state.slot,count:state.dom})});
   guest.on('did-finish-load',()=>state.loads++);
   guest.on('ipc-message',(_e,channel,value)=>{if(channel==='haituo-wa-preload-ready'&&value?.hooksReady===true)state.handshakes++});
   guest.on('render-process-gone',(_e,details)=>{state.crashes++;report.events.push({type:'render-process-gone',slot:state.slot,reason:details?.reason||'unknown',exitCode:details?.exitCode??null})});
   guest.on('preload-error',(_e,_file,error)=>report.errors.push('slot '+state.slot+': '+String(error.message)));
  });
  const html=[...fixtures].map(([partition,{slot,url}])=>'<webview data-caisheng-workspace="fixture-'+slot+'" data-haituo-active="'+(slot===0)+'" style="position:absolute;inset:0;width:880px;height:650px;visibility:'+(slot===0?'visible':'hidden')+'" partition="'+partition+'" preload="'+pathToFileURL(preloadPath).href+'" src="'+url+'"></webview>').join('');
  // Load an empty host first: on Windows, awaiting a host that contains
  // initial webviews also waits for their outstanding resources.
  await bounded(host.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<!doctype html><html><body></body></html>')),'host document load',15000);
  await bounded(host.webContents.executeJavaScript('document.body.innerHTML='+JSON.stringify(html)+';true'),'host webview insertion',15000);
  const slotState=()=>({attached:guests.size,slots:[...guests.values()].map(x=>({slot:x.slot,dom:x.dom,handshakes:x.handshakes,loads:x.loads,crashes:x.crashes}))});
  await until(()=>guests.size===6&&[...guests.values()].every(x=>x.dom&&x.handshakes),'six guest initialization',25000,slotState);
  // At 13s a pending image still prevents did-finish-load. It must not block a
  // document whose isolated preload and DOM already work (the old 12s gate did).
  await wait(13000);
  const slow=guests.get(0),panels=await bounded(host.webContents.executeJavaScript("document.querySelectorAll('[data-haituo-wa-startup]').length"),'host panel count');
  check('SLOW-RESOURCE-NO-STARTUP-OVERLAY',slow.dom>0&&slow.handshakes>0&&slow.loads===0&&panels===0,{dom:slow.dom,handshakes:slow.handshakes,loads:slow.loads,panels});
  releaseSlow();await until(()=>slow.loads>0,'released slow resource',25000,()=>({slot:slow.slot,loads:slow.loads,crashes:slow.crashes,dom:slow.dom}));
  for(const state of guests.values()){
   const page=await bounded(state.guest.executeJavaScript('({url:location.href,body:document.body.innerText,firstScript:window.firstScript})'),'guest '+state.slot+' page read'),prefs=state.guest.getLastWebPreferences();
   check('GUEST-'+state.slot+'-SANDBOX-PRELOAD',prefs.sandbox===true&&prefs.contextIsolation===true&&prefs.nodeIntegration===false&&page.url===state.url&&page.body.includes('Guest startup fixture')&&page.firstScript?.nodeIntegration==='undefined'&&page.firstScript?.hooksReady===false,{page,sandbox:prefs.sandbox});
  }
  for(let round=0;round<3;round++){
   const before=[...guests.values()].map(x=>[x,x.dom]),priorLoads=slow.loads;
   await bounded(host.webContents.executeJavaScript(`(()=>{for(const [index,node] of [...document.querySelectorAll('webview')].entries()){node.dataset.haituoActive=String(index===${round%6});node.style.visibility=index===${round%6}?'visible':'hidden';node.reload()}})()`),'host reload round '+round);
   await until(()=>before.every(([state,count])=>state.dom>count),'six guest reload '+round,25000,slotState);
   const count=await bounded(host.webContents.executeJavaScript("document.querySelectorAll('[data-haituo-wa-startup]').length"),'host panel count round '+round);check('SIX-GUEST-RELOAD-'+round,count===0,{panels:count,guests:guests.size});releaseSlow();await until(()=>slow.loads>priorLoads,'reloaded slow resource',25000,()=>({slot:slow.slot,loads:slow.loads,crashes:slow.crashes,dom:slow.dom}));
  }
  const crashed=guests.get(5),before=crashed.dom,others=[...guests.values()].filter(x=>x!==crashed).map(x=>[x,x.dom]);
  crashed.guest.forcefullyCrashRenderer();await until(()=>crashed.crashes===1&&crashed.dom>before,'crashed guest automatic recovery',25000,()=>({crashes:crashed.crashes,dom:crashed.dom,before,reasons:report.events.filter(x=>x.type==='render-process-gone').slice(-3)}));
  check('CRASH-RECOVERY-ACCOUNT-ISOLATION',others.every(([state,count])=>state.dom===count&&state.crashes===0),{crashes:crashed.crashes,recoveredDOM:crashed.dom,otherDOM:others.map(([state])=>state.dom)});
  const finalPanels=await bounded(host.webContents.executeJavaScript("document.querySelectorAll('[data-haituo-wa-startup]').length"),'host panel count after recovery');check('RECOVERY-CLEARS-ERROR-OVERLAY',finalPanels===0,{panels:finalPanels});
  report.ok=!report.errors.length&&report.checks.every(x=>x.ok);
 }catch(error){report.ok=false;report.fatal=String(error.stack||error)}finally{
  host?.destroy();releaseSlow();for(const timer of slowTimers)clearTimeout(timer);
  // The verdict is written before teardown, then again after it. 1.6.9 awaited a handle it owned (E_.close() on
  // the bundle's Database); on the frozen 8.36.0 core the only way to close that database is the app's own quit
  // path, which may end this process on its own — and a step that lost its report that way would read as a 90s
  // harness timeout instead of the checks it actually ran. The second write is the authoritative one.
  const persist=()=>{fs.mkdirSync(path.dirname(reportPath),{recursive:true});fs.writeFileSync(reportPath,JSON.stringify(report,null,2));console.log('WA_GUEST_STARTUP_REPORT',JSON.stringify(report))};
  persist();
  try{await shutdown();report.teardownClosed=true}catch(error){report.ok=false;report.teardownError=String(error.stack||error)}
  persist();
  app.exit(report.ok?0:1);
 }
}
module.exports={run};
