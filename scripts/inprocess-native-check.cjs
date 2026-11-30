'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
delete process.env.HAITUO_INPROCESS; // Verify ordinary launch defaults to embedded views.
const mac=process.platform==='darwin',out=path.resolve('audit-results'),profile=process.env.HAITUO_NATIVE_PROFILE||(process.env.GITHUB_ACTIONS==='true'?path.join(process.env.RUNNER_TEMP||os.tmpdir(),'haituo-native-162'):fs.mkdtempSync(path.join(os.tmpdir(),'haituo-fresh-')));
fs.mkdirSync(out,{recursive:true});fs.mkdirSync(profile,{recursive:true});const report={platform:process.platform,checks:[],errors:[],settingsInventory:[]};
const app=path.resolve(mac?'macos/out/海拓-darwin-arm64/海拓.app':'windows/out/win-unpacked/海拓.exe');
const pause=ms=>new Promise(r=>setTimeout(r,ms));let proc,client,log;
let previousTranslationSettings;
let fixtureCalls=0; const fixtureServer=require("node:http").createServer((req,res)=>{req.resume();req.on("end",()=>{fixtureCalls++;res.setHeader("content-type","application/json");res.end(JSON.stringify({choices:[{finish_reason:"stop",message:{content:"原消息下方的常驻译文"}}]}))})});
async function attach(target){const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('websocket connection timeout')),5000);ws.addEventListener('open',()=>{clearTimeout(timer);resolve()},{once:true});ws.addEventListener('error',reject,{once:true})});let sequence=0;const pending=new Map(),contexts=new Set();ws.addEventListener('message',event=>{const message=JSON.parse(event.data);if(message.id){const item=pending.get(message.id);if(item){pending.delete(message.id);clearTimeout(item.timer);message.error?item.reject(Error(JSON.stringify(message.error))):item.resolve(message.result)}}else if(message.method==='Runtime.executionContextCreated')contexts.add(message.params.context.id);else if(message.method==='Runtime.executionContextsCleared')contexts.clear();else if(message.method==='Runtime.exceptionThrown')report.errors.push(message.params.exceptionDetails);else if(message.method==='Log.entryAdded')report.errors.push(message.params.entry);else if(message.method==='Runtime.consoleAPICalled'&&message.params.type==='error')report.errors.push({console:message.params.args.map(x=>x.value||x.description)})});return{ws,contexts,call(method,params={}){return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},7000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))})}}}
async function evaluate(expression,contextId){const r=await client.call('Runtime.evaluate',{expression,contextId,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value}
/* Ask the worlds in the right order. Run 46394220306 answered BRIDGE-BOOT-INFO-ROUNDTRIP from a context that
 * satisfied only the SignalContext half of the old single probe, so window.Haituo was undefined there and the check
 * died on "Cannot read properties of undefined (reading 'call')" — a harness bug hiding the real one, which was the
 * document CSP refusing every fetch to haituo-bridge://. The world with our layer is the one worth finding first.
 */
async function apiEvaluate(expression){const probe=async(script,id)=>{try{return await evaluate(script,id)===true}catch{return false}};for(const id of client.contexts)if(await probe(DOOR_HAITUO,id))return await evaluate(expression,id);for(const id of client.contexts)if(await probe(DOOR_CORE,id))return await evaluate(expression,id);const worlds=[];for(const id of client.contexts)worlds.push({id:String(id),haituo:await probe(DOOR_HAITUO,id),signalContext:await probe(DOOR_CORE,id)});throw Error('TEST_BLOCKED: no injected Haituo world and no SignalContext among the '+client.contexts.size+' inspected execution contexts: '+JSON.stringify(worlds))}
/* =========================================== two doors, two script worlds, and a probe must be read at the right one
 * `window.Haituo.call` belongs to the injected layer (js/haituo-page-preload.js);
 * `window.SignalContext.activeWindowService` belongs to the publisher's own renderer API
 * (src/app/bundles/preload/main.js, measured: code unit 34407 builds `gt={activeWindowService:$e,config:De,…}` and
 * code unit 35999 finishes with `window.SignalContext=yt`). They are not the same execution context, so asking one
 * world for the other's global does not return undefined because the product is broken — it returns undefined
 * because the probe knocked on the wrong door. Run 46458737146 is the proof: CHILD-FOCUS-SERVICE used apiEvaluate,
 * which prefers the Haituo world whenever one exists, and died with
 * `TypeError: Cannot read properties of undefined (reading 'activeWindowService')` while the service was live.
 * `coreEvaluate` therefore names the door it needs, measures every world before choosing one, and says so when none
 * has it. The door a check uses is never inferred from whichever world happened to come first.
 */
const DOOR_HAITUO="typeof window.Haituo?.call==='function'";
const DOOR_CORE="typeof window.SignalContext?.activeWindowService?.isActive==='function'";
async function pickWorld(target,door){const seen=[];for(const id of target.contexts){let ok=false;try{const r=await target.call('Runtime.evaluate',{expression:door,contextId:id,returnByValue:true});ok=r.result?.value===true}catch{}if(ok)return{id,seen};seen.push(String(id))}return null}
async function coreEvaluate(target,expression,label){
 const world=await pickWorld(target,DOOR_CORE);
 if(!world)throw Error('TEST_BLOCKED: no world of '+(label||'this window')+' exposes window.SignalContext.activeWindowService.isActive (inspected '+target.contexts.size+' execution contexts)');
 const r=await target.call('Runtime.evaluate',{expression,contextId:world.id,returnByValue:true,awaitPromise:true});
 if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
 return r.result?.value;
}
async function readPartition(target){for(const id of target.contexts){try{const r=await target.call('Runtime.evaluate',{expression:`window.Haituo?.partition||''`,contextId:id,returnByValue:true});if(String(r.result?.value||''))return r.result.value}catch{}}return null}
/* =========================================== the door the 1.7.5 renderer actually has
 * The splice era hung the main-process API off window.SignalContext: caishengGetTranslationConfig,
 * caishengSetTranslationConfig, caishengLaunchSignalProfile, caishengSyncSignalProfile, caishengEditAccountLabel,
 * caishengRefreshSignalProfile, caishengStopSignalProfile, caishengIsChildProfile. None of them exist any more —
 * measured over src/app/js and the shipped bundles/preload/main.js, all eight come back 0 — so a check that
 * asked for them threw TEST_BLOCKED before it tested anything, and the snapshot reported bridge:false for a
 * release whose bridge does work. What the injected world really has is window.Haituo.call(name, payload), which
 * haituo-bridge answers over the privileged scheme. Same routes, same assertions, real door.
 *
 * SignalContext itself is Signal's own contextBridge and stays live for what Signal exposes there
 * (activeWindowService at bundles/preload/main.js:34407), which is why the focus check keeps using it.
 */
async function bridgeCall(name,payload){const value=await apiEvaluate(`window.Haituo.call(${JSON.stringify(name)},${JSON.stringify(payload===undefined?null:payload)})`);if(value&&value.ok===false&&value.error)throw Error('bridge '+name+': '+String(value.error).slice(0,200));return value}
const snapshot=`(()=>{const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';return{shell:!!document.querySelector('.CaishengPlatformShell'),loading:[...document.querySelectorAll('.app-loading-screen')].some(visible),installed:[...document.querySelectorAll('[class*=InstallScreen],.inbox')].some(visible),visibility:document.visibilityState,settings:!!document.querySelector('.CaishengPlatformShell__settings'),bridge:typeof window.Haituo?.call==='function',bootMarker:document.documentElement.getAttribute('data-haituo-boot'),badge:!!document.getElementById('haituo-boot-badge'),badgeText:(document.getElementById('haituo-boot-badge')||{}).textContent||null,bridgeError:window.Haituo?.bridgeError||null,bootState:window.Haituo?.bootState||null,partition:window.Haituo?.partition||null,strips:document.querySelectorAll('.CaishengMessageTranslation').length,haituo:typeof window.Haituo,call:typeof window.Haituo?.call,profile:window.Haituo?.profile||null,pending:(window.Haituo?.boot?.pendingFeatures||[]).join(','),bootInfo:window.Haituo?.boot?{release:window.Haituo.boot.release,electron:window.Haituo.boot.electron,signal:window.Haituo.boot.signalProtocolVersion}:null,transport:window.Haituo?.transport||null,door:window.haituoPagePreload?.door||null,doorSignalPreload:window.haituoPagePreload?.signalPreload||null,doorRelay:window.haituoPagePreload?.relay||null}})()`;
/* The boot notes are the cheapest reading of a layer that came up half-done: haituo-boot.js prints one line per
 * hook (scheme wrap, single-instance wrap, BrowserWindow wrap, each injection) and every one of them goes to
 * stderr, so the difference between "workbench=no" and "renderer injection failed: …" is the difference between
 * a missing module and a payload that threw on the real page. Read them whether or not the start failed.
 */
function bootNotes(logFile){try{const lines=fs.readFileSync(logFile,'utf8').split(/\r?\n/).filter(line=>/\[haituo/u.test(line));return {count:lines.length,head:lines.slice(0,12).map(line=>head(line,260)),tail:lines.slice(-14).map(line=>head(line,260))}}catch(e){return 'unreadable: '+e.message}}
function scrub(text){return String(text).replace(/Bearer\s+[A-Za-z0-9_.-]+/g,'Bearer [redacted]').replace(/((?:token|apiKey|api_key|secret|authorization|password)["']?\s*[:=]\s*)[^,}\s"]+/gi,'$1[redacted]').slice(0,300)}
/* report.errors is filled straight from CDP events, so its members are exceptionDetails and Log.entry objects —
 * and the summary line printed ["[object Object]","[object Object]"…six times for run 46386410508, which is a
 * bug report nobody can read. Every page error therefore gets one human sentence here, with the source location
 * Signal's own bundle is kind enough to name.
 */
function describeError(entry){
  if(entry===null||entry===undefined)return String(entry);
  if(typeof entry==='string')return entry;
  if(entry instanceof Error)return String(entry.stack||entry.message||entry);
  try{
    if(entry.console)return 'console.error: '+entry.console.join(' ');
    // Log.entryAdded first: it carries source/level and, unlike an exceptionDetails, its `text` is the message.
    if(entry.source!==undefined||entry.level!==undefined)return (entry.level||'page')+' ['+(entry.source||'log')+'] '+String(entry.text||'')+(entry.url?' @'+String(entry.url).split('/').pop()+':'+String(entry.lineNumber??'?'):'');
    // Runtime.exceptionThrown: exceptionDetails carries either an exception object or a bare text (a parse or
    // eval failure), plus the frame and stack that says where.
    if(entry.exception||entry.stackTrace||entry.lineNumber!==undefined){
      const where=entry.url?String(entry.url).split('/').pop()+':'+String(entry.lineNumber??'?'):'page';
      const detail=entry.exception?.description?String(entry.exception.description).split('\n').slice(0,3).join(' | '):String(entry.text||'uncaught exception');
      return 'uncaught at '+where+': '+detail;
    }
    if(entry.params?.exceptionDetails)return describeError(entry.params.exceptionDetails);
    return JSON.stringify(entry).slice(0,240);
  }catch{return 'unreadable error object'}
}
/* ================================== how the packaged app gets started, and what a failure has to say about it
 * Run 46362886323 lost MAIN-DEFAULT-EMBEDDED-START with 'Application page unavailable: TypeError: fetch failed'
 * and an audit-results/inprocess-0.log of exactly 0 bytes — nineteen seconds after scripts/run-capture-ui.py had
 * driven the same staged app through every screen it checks. That report cannot distinguish three different
 * products: a .app that never launched, one that launched and exited, and one that launched and hung. The reason
 * is the launcher. /usr/bin/open hands the bundle to launchd and returns, so the application's stdout and stderr
 * go to the system log, never to the descriptor we opened — the zero-byte log is a property of `open`, not news
 * about the app.
 * So the packaged binary is exec'd directly first, which is how every automation drives an Electron bundle and
 * the only way its own output reaches us; the Finder path `open` represents is retried second, because that is
 * the path the user actually takes and it must keep working. Neither attempt lowers the bar: still no
 * background.html page, still a failed check. What changed is that the failure now carries the process list, the
 * listener probe, the exit code, the tail of the app's log and the tail of Signal's own startup logs, so the next
 * reading of this line says what happened instead of when we gave up.
 */
function macExecutable(){const dir=path.join(app,'Contents/MacOS');try{const[name]=fs.readdirSync(dir).filter(n=>!n.startsWith('.'));if(name)return path.join(dir,name)}catch{}return null}
// One bounded /json/list read for every CDP HTTP poll in this harness; see scripts/cdp-read.cjs for why an
// unbounded fetch is what made run 46482457764 die with nothing printed.
const {cdpList,pageTargets}=require('./cdp-read.cjs');
async function waitForPage(ms,port){let last;const until=Date.now()+ms;while(Date.now()<until){const read=await cdpList(port||19342,4000);const target=pageTargets(read.rows)[0]||null;if(target)return{target};last=read.ok?Error('no background.html page: '+read.rows.map(x=>x.type+' '+String(x.url).slice(0,60)).join(', ').slice(0,200)):Error('CDP endpoint did not answer ('+read.error+' after '+read.ms+'ms)');await pause(250)}return{last}}
function sh(file,args,timeoutMs){try{const r=cp.spawnSync(file,args,{encoding:'utf8',timeout:timeoutMs||15000,maxBuffer:8*1024*1024});const text=[r.stdout,r.stderr].filter(Boolean).join('\n');return r.error?('spawn failed: '+r.error.message):(('exit '+String(r.status)+'\n')+text)}catch(e){return 'probe failed: '+e.message}}
function head(text,limit){const flat=String(text).replace(/\s+\n/g,'\n').trim();return flat.length>limit?flat.slice(0,limit)+'…':flat}
// A sample is a diagnostic, never a new way to overrun the step: `sample` is capped at 12s here, while the
// post-mortem in macDeepDive keeps its full 30s because by then nothing else is waiting on the clock.
function mainThreadSample(pid,timeoutMs=12000){const raw=sh('sample',[String(pid),'1','-mayDie'],timeoutMs);const lines=raw.split('\n');const at=lines.findIndex(line=>line.startsWith('Trace back'));const body=(at<0?lines:lines.slice(at)).join('\n');const frames=body.split('\n').filter(line=>/^\s+\d+\s+\S/.test(line)||line.startsWith('    Thread')).slice(0,26).join('\n');return head(frames||body,1800)}
/* A launch that fails with an empty log and no child processes has three possible causes, and the report has to
 * tell them apart: the bundle is refused by the system (signature, Info.plist, TCC), the bundle starts and hangs
 * inside its own code, or the bundle is fine and only the DevTools listener is missing. Run 46368561311 could not
 * answer any of the three, because the two probes it had were the ones that do not work on a runner: `lsof`
 * exited non-zero and the log tail was taken from Signal's own Application Support directory instead of the
 * --user-data-dir that was passed. So: a socket connect for the port (no external binary), `ps` state plus
 * `sample` stacks for whatever is alive, the bundle's own signing and helper inventory, the crash-report
 * directory, and one decisive control — the same packaged app.asar handed to the raw Electron runtime that
 * scripts/run-capture-ui.py already proved starts in this job. Bundle or content, that is the question.
 */
function probePort(port){return new Promise(resolve=>{const net=require('node:net');const sock=net.connect({host:'127.0.0.1',port});const done=value=>{sock.destroy();resolve(value)};sock.setTimeout(1500);sock.once('connect',()=>done('listening'));sock.once('timeout',()=>done('no answer within 1500ms'));sock.once('error',e=>done('connect refused: '+e.code))})}
async function macDeepDive(logFile){const evidence={};const rows=(cp.execFileSync('ps',['-axo','pid=,stat=,etime=,command='],{encoding:'utf8',timeout:15000})).split('\n');
 const mine=rows.filter(line=>line.includes('--user-data-dir='+profile));evidence.processes=mine.map(line=>head(line,460)).slice(0,8);
 const pids=mine.map(line=>Number(line.trim().split(/\s+/)[0])).filter(Boolean);
 evidence.sampleByPid={};for(const pid of pids.slice(0,3))evidence.sampleByPid[pid]=mainThreadSample(pid,30000);
 try{const dir=path.join(app,'Contents');evidence.bundle={executable:macExecutable(),frameworks:(()=>{try{return fs.readdirSync(path.join(dir,'Frameworks')).slice(0,12)}catch(e){return 'unreadable: '+e.message}})(),helpers:(()=>{const out=[];for(const name of fs.readdirSync(path.join(dir,'Frameworks')))if(name.endsWith('.app'))for(const inner of (function(){try{return fs.readdirSync(path.join(dir,'Frameworks',name,'Contents','MacOS'))}catch{return[]}})())out.push(name+'/'+inner);return out.slice(0,10)})(),unpacked:(()=>{try{return fs.readdirSync(path.join(dir,'Resources/app.asar.unpacked')).slice(0,8)}catch(e){return 'absent: '+e.message}})(),asarBytes:(()=>{try{return fs.statSync(path.join(dir,'Resources/app.asar')).size}catch(e){return 'unreadable'}})()}}catch(e){evidence.bundle='inventory failed: '+e.message}
 evidence.codesign=head(sh('codesign',['-dvvv',app],15000),700);
 evidence.gatekeeper=head(sh('spctl',['-a','-vv','-t','exec',app],15000),300);
 evidence.verify=head(sh('codesign',['--verify','--verbose=2',app],20000),600);
 try{const dir=path.join(os.homedir(),'Library/Logs/DiagnosticReports');const names=fs.readdirSync(dir).filter(name=>/海拓|Electron|helper/i.test(name)).slice(-4);evidence.crashReports=names.map(name=>{const file=path.join(dir,name);const body=fs.readFileSync(file,'utf8');return{name,ageSeconds:Math.round((Date.now()-fs.statSync(file).mtimeMs)/1000),termination:head((body.match(/Exception Type[\s\S]{0,260}/)||[''])[0],300)}})}catch(e){evidence.crashReports='unreadable: '+e.message}
 evidence.systemLog=head(sh('/usr/bin/log',['show','--style','compact','--last','3m','--predicate','process == "海拓" || eventMessage CONTAINS "海拓"'],45000).split('\n').slice(-14).join('\n'),1400);
 const firstPid=mine.length?Number(mine[0].trim().split(/\s+/)[0]):0;
 const ask='tell application "System Events" to get name of every window of (every process whose unix id is '+firstPid;
 evidence.dialog=firstPid?head(sh('osascript',['-e',ask],12000),220):'no live process';
 evidence.rawRuntime=await rawRuntimeProbe();
 evidence.logBytes=(()=>{try{return fs.statSync(logFile).size}catch(e){return 'unreadable'}})();
 return evidence}
async function rawRuntimeProbe(){const runtime=path.resolve('.build/capture-qa-runtime/Electron.app/Contents/MacOS/Electron');const archive=path.join(app,'Contents/Resources/app.asar');
 if(!fs.existsSync(runtime)||!fs.existsSync(archive))return 'control unavailable: '+(fs.existsSync(runtime)?'asar':'runtime')+' missing';
 const probeProfile=path.join(os.tmpdir(),'haituo-raw-probe-'+process.pid);fs.mkdirSync(probeProfile,{recursive:true});
 const logFile=path.join(out,'raw-runtime-probe.log');const fd=fs.openSync(logFile,'w');
 const proc=cp.spawn(runtime,[archive,'--user-data-dir='+probeProfile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=19343'],{stdio:['ignore',fd,fd]});
 let target=null;let silent=0;const until=Date.now()+12000;const began=Date.now();
 // Bounded like every other /json/list read (see cdpList): this probe is the step that answers "is the endpoint
 // alive at all", so a read that never returns would hang the whole check instead of reporting a dead endpoint.
 while(Date.now()<until){const read=await cdpList(19343,3000);if(!read.ok)silent+=1;target=read.rows.find(x=>x.type==='page')||null;if(target)break;await pause(300)}
 if(!target)console.log('PROBE_NO_PAGE_TARGET silent_reads:'+String(silent)+' of '+((Date.now()-began)/1000).toFixed(1)+'s');
 const listener=await probePort(19343);
 try{process.kill(proc.pid,'SIGKILL')}catch{}
 fs.closeSync(fd);let tail='';try{tail=head(fs.readFileSync(logFile,'utf8').split('\n').slice(-12).join('\n'),900)}catch{}
 return {pid:proc.pid,page:target?String(target.url).slice(0,120):null,listener,exitCode:proc.exitCode,logTail:tail}}
/* ============================ the two Windows controls: launcher, injection, or the embedded-view branch
 * Run 46381501982 is the first where macOS passes MAIN-DEFAULT-EMBEDDED-START while Windows still loses its page.
 * The Windows evidence says: process alive (84.5MB, no exit code at diagnose time), stderr stops after Signal's
 * own config banner — a banner that only exists because js/haituo-boot.js required bundles/main.js, so boot ran —
 * and nothing listens on 19342. Three causes fit that and need different fixes: the packaged launcher (renamed
 * exe, manifest, asar layout), the injection layer's own startup, and the embedded-view path boot turns on
 * because the harness unsets HAITUO_INPROCESS. Two controls separate them:
 *   raw-runtime — the same app.asar handed to the electron.exe scripts/run-capture-ui.py already downloaded,
 *                 which is macOS's rawRuntimeProbe moved to Windows and separates launcher from content;
 *   no-inprocess — the packaged exe with HAITUO_INPROCESS=0, i.e. 1.6.9's separate-process path, which separates
 *                  the embedded-view branch from everything that runs before it.
 * Both run with HAITUO_BOOT_LOG=1, so a control that still gets no page reports the last boot note it reached.
 * Neither control lowers the bar: MAIN-DEFAULT-EMBEDDED-START still fails on the ordinary launch, and these rows
 * only explain it.
 */
function runControl(name,port,envOverrides,binary,prepend){
  return new Promise(async resolve=>{
    const ctrlProfile=path.join(process.env.RUNNER_TEMP||os.tmpdir(),'haituo-ctrl-'+name);
    fs.mkdirSync(ctrlProfile,{recursive:true});
    const logFile=path.join(out,'control-'+name+'.log');const fd=fs.openSync(logFile,'w');
    const argv=(prepend||[]).concat(['--user-data-dir='+ctrlProfile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+String(port),'--enable-logging=stderr']);
    const child=cp.spawn(binary,argv,{stdio:['ignore',fd,fd],env:{...process.env,HAITUO_BOOT_LOG:'1',...envOverrides}});
    const wait=await waitForPage(25000,port);
    const listener=await probePort(port);
    cp.spawnSync('taskkill',['/PID',String(child.pid),'/T','/F'],{timeout:20000,stdio:'ignore'});
    try{process.kill(child.pid,'SIGKILL')}catch{}
    await pause(400);fs.closeSync(fd);
    let body='';try{body=fs.readFileSync(logFile,'utf8')}catch(e){body='unreadable: '+e.message}
    const lines=body.split(/\r?\n/);const notes=lines.filter(line=>/\[haituo/u.test(line));
    return resolve({port,binary:binary.endsWith('.exe')?path.basename(binary):binary,page:wait.target?String(wait.target.url).slice(0,140):null,fetchError:String(wait.last||'no page target').slice(0,160),listener,exitCode:child.exitCode,signal:child.signal,logBytes:body.length,bootNoteCount:notes.length,bootNotesTail:notes.slice(-8).map(line=>head(line,220)),tail:head(lines.slice(-18).join('\n'),1200)});
  });
}
async function windowsControls(){
  const evidence={};
  try{evidence.noInprocess=await runControl('no-inprocess',19344,{HAITUO_INPROCESS:'0'},app)}catch(e){evidence.noInprocess='control failed: '+e.message}
  try{
    const runtime=path.resolve('.build/capture-qa-runtime/electron.exe');
    const archive=path.join(path.dirname(app),'resources','app.asar');
    if(!fs.existsSync(runtime)||!fs.existsSync(archive))evidence.rawRuntime='control unavailable: '+(fs.existsSync(runtime)?'asar':'runtime')+' missing';
    else evidence.rawRuntime=await runControl('raw-runtime',19345,{},runtime,[archive]);
  }catch(e){evidence.rawRuntime='control failed: '+e.message}
  return evidence}
async function diagnose(logFile){const evidence={launch:report.launch,logTail:''};try{evidence.logTail=fs.readFileSync(logFile,'utf8').split('\n').slice(-60).join('\n').slice(0,6000)}catch(e){evidence.logTail='unreadable: '+e.message}
  try{const body=fs.readFileSync(logFile,'utf8');const lines=body.split(/\r?\n/);const notes=lines.filter(line=>/\[haituo/u.test(line));evidence.logBytes=body.length;evidence.logHead=head(lines.slice(0,40).join('\n'),1600);evidence.bootNoteCount=notes.length;evidence.bootNotes=notes.slice(0,16).map(line=>head(line,240));evidence.bootNotesTail=notes.slice(-12).map(line=>head(line,240))}catch(e){evidence.logHead='unreadable: '+e.message}
 try{
  if(mac){const ps=cp.execSync('ps -axo pid=,command=',{encoding:'utf8'});evidence.processes=ps.split('\n').filter(line=>line.includes(app)||line.includes('--user-data-dir='+profile)).map(line=>line.trim().slice(0,460)).slice(0,10)}
  else{
   /* tasklist cannot answer this question: none of its columns carry a command line, so filtering its output for
    * --user-data-dir reported "no processes" for an app that was alive and hanging. Run 46371314173 read that
    * empty list as evidence the bundle never launched, and it did not: the process was there, stuck. CIM does
    * carry the command line, and the profile reaches the script through the environment the way
    * windowsProcessInventory already passes the executable path.
    */
   const script="[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like ('*'+$env:HAITUO_QA_MATCH+'*') } | ForEach-Object { [PSCustomObject]@{pid=$_.ProcessId;parent=$_.ParentProcessId;rssMB=[Math]::Round([double]$_.WorkingSetSize/1MB,1);command=$_.CommandLine} }) | ConvertTo-Json -Compress -Depth 3";
   const text=cp.execFileSync('powershell.exe',['-NoProfile','-Command',script],{encoding:'utf8',timeout:20000,env:{...process.env,HAITUO_QA_MATCH:'--user-data-dir='+profile}}).trim().replace(/^\uFEFF/,'');
   const rows=JSON.parse(text||'[]');evidence.processes=(Array.isArray(rows)?rows:[rows]).map(row=>'pid '+row.pid+' parent '+row.parent+' rss '+row.rssMB+'MB :: '+head(row.command,380)).slice(0,10);
   /* Alive with no DevTools listener is two different failures, and only one of them is "the code never ran":
    * a process whose UI thread is pumping a modal error dialog is stuck inside Electron's main-process exception
    * handler, a process with no window at all is stuck somewhere before createWindow. Get-Process answers that
    * without an external binary, and Responding says whether the message loop is even drained.
    */
   const pids=(Array.isArray(rows)?rows:[rows]).map(row=>row.pid).filter(Boolean);
   evidence.windows=(()=>{
    if(!pids.length)return 'no live process';
    const script="[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); $out=@(); foreach($id in ($env:HAITUO_QA_PIDS -split ',')){ try{ $p=Get-Process -Id $id -ErrorAction Stop; $out+=[PSCustomObject]@{pid=[int]$id;title=$p.MainWindowTitle;responding=$p.Responding;threads=$p.Threads.Count;handles=$p.HandleCount} }catch{ $out+=[PSCustomObject]@{pid=[int]$id;gone=$true} } }; $out | ConvertTo-Json -Compress -Depth 3";
    try{const json=cp.execFileSync('powershell.exe',['-NoProfile','-Command',script],{encoding:'utf8',timeout:20000,env:{...process.env,HAITUO_QA_PIDS:pids.join(',')}}).trim().replace(/^\uFEFF/,'');return head(json,1400)}catch(e){return 'probe failed: '+e.message}
   })();
  }
 }catch(e){evidence.processes='probe failed: '+e.message}
 evidence.listener19342=mac?await probePort(19342):(()=>{try{const socks=cp.execSync('netstat -ano -p tcp',{encoding:'utf8'});return socks.split('\n').filter(line=>line.includes('19342')).map(line=>line.trim().slice(0,200)).slice(0,6)}catch(e){return 'probe failed: '+e.message}})();
 try{collectStartupLogs();evidence.startup=(report.startupLogs||[]).map(item=>({name:item.name,tail:String(item.tail).replace(/\s+/g,' ').slice(0,600)})).slice(0,4)}catch(e){evidence.startup='unreadable: '+e.message}
 if(mac){try{evidence.deep=await macDeepDive(logFile)}catch(e){evidence.deep='deep dive failed: '+e.message}}
 else{evidence.devtools19342=await probePort(19342);try{evidence.controls=await windowsControls()}catch(e){evidence.controls='controls failed: '+e.message}}
 return JSON.stringify(evidence)}
async function start(){const logFile=path.join(out,'inprocess-'+report.checks.length+'.log');report.logFile=logFile;log=fs.openSync(logFile,'w');const args=['--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=19342','--enable-logging=stderr'];report.launch=[];const attempts=mac?[{mode:'direct-exec',binary:macExecutable()},{mode:'launchservices-open',binary:'/usr/bin/open'}].filter(item=>item.binary):[{mode:'direct-exec',binary:app}];let last;
 for(const attempt of attempts){const started=Date.now();const argv=attempt.mode==='launchservices-open'?['-n','-a',app,'--args',...args]:args;proc=cp.spawn(attempt.binary,argv,{stdio:['ignore',log,log],env:{...process.env,HAITUO_BOOT_LOG:'1'}});const item={mode:attempt.mode,binary:attempt.binary,pid:proc.pid,page:false};proc.on('exit',(code,signal)=>{item.exitCode=code;item.signal=signal;item.livedMs=Date.now()-started;if(attempt.mode==='launchservices-open')item.note='exit code is /usr/bin/open\'s: it returns once launchd accepts the bundle, so 0 here says nothing about the app'});report.launch.push(item);const wait=await waitForPage(attempt.mode==='launchservices-open'?15000:25000);last=wait.last;if(wait.target){item.page=true;item.pageMs=Date.now()-started;client=await attach(wait.target);client.wsUrl=wait.target.webSocketDebuggerUrl;await client.call('Runtime.enable');await client.call('Log.enable');break}item.fetchError=String(wait&&wait.last||'no page target').slice(0,200)}
 if(!client){let detail;try{detail=await diagnose(logFile)}catch(e){detail='diagnostics failed: '+e.message}throw Error('Application page unavailable: '+last+' | '+detail)}
 let state;const deadline=Date.now()+30000;while(Date.now()<deadline){state=await evaluate(snapshot);if(state.shell&&state.installed&&!state.loading)break;await pause(500)}return state}

function fileEvidence(stage){const item={stage,profile,files:[]};const roots=[profile,path.join(os.homedir(),'Library/Application Support/Haituo'),path.join(process.env.APPDATA||os.tmpdir(),'Haituo')];for(const base of roots){for(const name of ['Local State','config.json','translation-settings.json']){const file=path.join(base,name);if(fs.existsSync(file)){const bytes=fs.readFileSync(file);let data;try{data=JSON.parse(bytes)}catch{}item.files.push({file,size:bytes.length,hash:require('node:crypto').createHash('sha256').update(bytes).digest('hex'),encrypted:data?.haituoEncrypted===1,cryptoKeyHash:data?.os_crypt?.encrypted_key?require('node:crypto').createHash('sha256').update(data.os_crypt.encrypted_key).digest('hex'):undefined})}}}report.files??=[];report.files.push(item)}
/* The embedded account's own data directory, i.e. the userData js/haituo-boot.js redirects for a child process.
 * Both platform spellings are listed because the same helper has to work on either runner, and the caller picks the
 * one that actually holds a database. This is NOT the pane's session partition: the pane (shell process, its own
 * persist:haituo-signal-<id> session) and the backend process (its own userData) are two storages, and an
 * attachment file belongs to the second one — the core's `attachment://` handler resolves the disposition against
 * `app.getPath('userData')`, which for a child is this directory.
 */
function childProfileRoots(id){
 return [path.join(os.homedir(),'Library/Application Support/Haituo/SignalProfiles',id),path.join(process.env.APPDATA||os.tmpdir(),'Haituo/SignalProfiles',id)];
}
function collectStartupLogs(){
 const childRoots=childProfileRoots('signal-ci-inprocess');
 /* Two different storages have to exist for an embedded account, and only reading both tells them apart: the child
  * PROCESS keeps its SQLCipher database under Haituo/SignalProfiles/<id> (js/haituo-boot.js redirects userData),
  * while the embedded PANE lives in the shell process and owns the partitioned session under the shell's own
  * --user-data-dir. Run 46408720227 proved the first (exists:true) while every page answered partition:null, so
  * the second one is measured directly here instead of inferred from a page.
  */
 /* Electron names the folder itself — MakePartitionName(partition) drops the `persist:` prefix and sanitises what a
  * filesystem cannot hold (a colon on Windows) — so the directory is listed instead of a spelling being assumed:
  * probing `Partitions/persist:haituo-signal-…` reported exists:false for a session that did exist.
  */
 const partitionsDir=path.join(profile,'Partitions');let partitionEntries=[];try{partitionEntries=fs.readdirSync(partitionsDir)}catch{partitionEntries=[]}
 const partitionRoot=path.join(partitionsDir,'haituo-signal-signal-ci-inprocess');
 report.childDatabases=childRoots.map(root=>({root,exists:fs.existsSync(path.join(root,'sql/db.sqlite'))})).concat([{root:partitionRoot,exists:fs.existsSync(partitionRoot),role:"embedded pane session (shell process)"}]);
 report.partitions={dir:partitionsDir,entries:partitionEntries,isolated:partitionEntries.filter(name=>name.includes('haituo-signal'))};
 const logTargets=[...childRoots.map(root=>({dir:path.join(root,'logs'),role:'embedded account process (its own SignalProfiles folder)'})),{dir:path.join(profile,'logs'),role:'CI --user-data-dir'},{dir:path.join(os.homedir(),'Library/Application Support/Haituo/logs'),role:'Haituo app-data logs (macOS default userData)'},{dir:path.join(process.env.APPDATA||os.tmpdir(),'Haituo/logs'),role:'Haituo app-data logs (Windows default userData)'}];
 report.startupLogs=[];
 /* Which process wrote a file is the whole question when a run says "the app quit": the shell and the embedded
  * backend are the same binary, log into folders with the same file names (app.log, main.log), and one of them is
  * supposed to exit here while the other is not. A `name` alone cannot tell them apart — run 46488161005's
  * CHILD-PROFILE-STOP had a full `before-quit … quit event` sequence in one of two identically named main.log
  * tails and no way to say whose it was. The folder, the size and the first lines are kept: haituo-boot prints
  * `BrowserWindow wrapped, profile=<id>` near the top of every process, which names the author outright.
  */
 for(const item of logTargets)if(fs.existsSync(item.dir))for(const name of fs.readdirSync(item.dir))if(/\.(?:log|json)$/.test(name))try{const file=path.join(item.dir,name);const body=fs.readFileSync(file,'utf8').replace(/Bearer\s+[A-Za-z0-9_.-]+/g,'Bearer [redacted]');fs.writeFileSync(path.join(out,'startup-'+report.startupLogs.length+'.log'),body);report.startupLogs.push({name,role:item.role,file,size:body.length,head:body.split('\n').slice(0,8).join('\n'),tail:body.split('\n').slice(-45).join('\n')})}catch{}
}
async function stop(){if(client){try{await client.call('Browser.close')}catch{}try{client.ws.close()}catch{}client=null}await pause(700);if(!mac&&proc?.pid){cp.spawnSync('taskkill',['/PID',String(proc.pid),'/T','/F'],{timeout:10000,stdio:'ignore'})}if(mac){const lines=cp.execFileSync('ps',['-axo','pid=,command='],{encoding:'utf8'}).split('\n');for(const line of lines)if(line.includes('--user-data-dir='+profile)){const pid=Number(line.trim().split(/\s+/)[0]);try{process.kill(pid,'SIGTERM')}catch{}}}if(log!==undefined){fs.closeSync(log);log=undefined}}
function windowsProcessInventory(){
 const script="[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:HAITUO_QA_PROCESS_EXE } | ForEach-Object { $kind='main'; if($_.CommandLine -match '--type=renderer'){$kind='renderer'}elseif($_.CommandLine -match '--type=gpu-process'){$kind='gpu'}elseif($_.CommandLine -match '--type=utility'){$kind='utility'}elseif($_.CommandLine -match '--caisheng-profile='){$kind='signal-backend'}; [PSCustomObject]@{pid=$_.ProcessId;parent=$_.ParentProcessId;kind=$kind;workingSetMB=[Math]::Round([double]$_.WorkingSetSize/1MB,1)} }) | ConvertTo-Json -Compress";
 const text=cp.execFileSync('powershell.exe',['-NoProfile','-Command',script],{encoding:'utf8',timeout:15000,env:{...process.env,HAITUO_QA_PROCESS_EXE:app}}).trim().replace(/^\uFEFF/,'');const rows=JSON.parse(text||'[]');return Array.isArray(rows)?rows:[rows];
}
/* The same inventory on both platforms. The PowerShell version above could only run on Windows, so run
 * 46458737146 skipped STOPPED-PROFILE-HAS-NO-BACKEND-PROCESS on macOS entirely: a backend that outlived its
 * account would have been invisible there. `ps -axo pid=,ppid=,args=` carries the same three distinguishing
 * switches (--caisheng-profile=, --type=…) inside argv[0..n], and the bundle's own binary lives under
 * <海拓.app>/Contents/MacOS, so a row belongs to this product only when its command starts with that path —
 * the runner's other Electron processes stay out.
 */
const macBinary=mac?path.join(app,'Contents','MacOS'):null;
function processInventory(){
 if(!mac)return windowsProcessInventory();
 const text=cp.execFileSync('/bin/ps',['-axo','pid=,ppid=,args='],{encoding:'utf8',timeout:15000});
 const rows=[];
 for(const line of text.split('\n')){
  const m=/^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);if(!m)continue;
  const args=m[3];if(!args.startsWith(macBinary))continue;
  const tail=args.slice(macBinary.length);
  // `/--type=/.u.test(…)` is what run 46465009368 died on: a stray dot turns the flag into a property read and
  // every row becomes Cannot read properties of undefined (reading 'test'). node --check cannot see that, and
  // only the darwin branch runs this function, so the mac build was the first time it executed at all.
  const kind=/--type=renderer/u.test(tail)?'renderer':/--type=gpu-process/u.test(tail)?'gpu':/--type=utility/u.test(tail)?'utility':/--type=/u.test(tail)?'other-child':/--caisheng-profile=/u.test(tail)?'signal-backend':'main';
  rows.push({pid:Number(m[1]),parent:Number(m[2]),kind,workingSetMB:null,args:head(tail,140)});
 }
 return rows;
}
/* The product's own browser process, for a stack sample when the CDP endpoint stops answering. Chromium serves
 * /json/list on that main thread, so "the endpoint went silent" and "the main thread is blocked" are the same
 * event observed from two sides — and the sample is the only thing that says which code it is blocked in.
 */
function mainPid(){try{const row=processInventory().find(x=>x.kind==='main');return row?row.pid:null}catch{return null}}
/* Run 46473021331 was killed by the step's own four-minute budget and left nothing on disk, so the CI log could
 * not say which check was running. Every check now stamps itself, prints one line as it finishes (the log survives
 * a kill where the report file does not) and rewrites the report, so a timeout names the check that was still
 * inside report.running rather than the whole suite. */
function dumpReport(){try{fs.writeFileSync(path.join(out,'inprocess-native.json'),JSON.stringify(report,null,2))}catch{}}
function redact(text){return String(text).replace(/Bearer\s+[A-Za-z0-9_.-]+/g,'Bearer [redacted]').replace(/((?:token|apiKey|api_key|secret|authorization|password)["']?\s*[:=]\s*)[^,}\s"]+/gi,'$1[redacted]').slice(0,4000)}
async function check(id,work){const began=Date.now();report.running={id,startedAt:new Date().toISOString()};dumpReport();console.log('INPROCESS_CHECK_START',id);try{const result=await work();report.checks.push({id,ok:true,ms:Date.now()-began,result});console.log('INPROCESS_CHECK',id,'ok',Date.now()-began+'ms')}catch(e){report.checks.push({id,ok:false,ms:Date.now()-began,error:redact(e&&e.stack||e)});console.log('INPROCESS_CHECK',id,'FAIL',Date.now()-began+'ms',redact(e&&e.message||e).slice(0,200))}report.running=null;report.checkMs=report.checkMs?report.checkMs+(Date.now()-began):Date.now()-began;dumpReport()}(async()=>{try{
 await check('MAIN-DEFAULT-EMBEDDED-START',async()=>{const state=await start();report.bootNotes=bootNotes(report.logFile);if(!state.installed||state.loading)throw Error(JSON.stringify(state));return state});
 /* ================================================ the round trip every feature depends on
  * Nothing in the injection layer reaches the main process except window.Haituo.call, so if this fetch fails the
  * product has no translation, no panel and no rail, however complete the DOM looks. Run 46386410508 could not
  * tell that apart from a harness reading the wrong field: it reported bridge:false because bridge was defined
  * as window.SignalContext.caishengGetTranslationConfig, a splice-era name that no longer exists. This check asks
  * the route the page really calls and prints both the answer and the sentence the user would see.
  */
 await check('BRIDGE-BOOT-INFO-ROUNDTRIP',async()=>{
  const info=await bridgeCall('boot-info');
  if(!info||typeof info!=='object')throw Error('boot-info answered '+JSON.stringify(info).slice(0,200));
  if(!info.release)throw Error('boot-info has no release, so the scheme handler never ran: '+JSON.stringify(info).slice(0,300));
  if(info.profile!=='signal-main')throw Error('boot-info reports profile '+info.profile);
  const state=await evaluate(snapshot);
  if(state.bridgeError)throw Error('the page reports the bridge failed: '+state.bridgeError);
  if(!state.badge)throw Error('no boot badge was painted, so the injected string did not run to its end');
  /* Which door answered, and whether the other one was refused. This is the gate the whole release hung on: run
   * 46394220306 carried 12 CSP refusals in report.errors and a badge reading 未连上主程序：Failed to fetch, and
   * nothing in the suite read those two facts together. src/app/background.html is byte-frozen by
   * scripts/check-signal-frozen.py, so a page cannot be given a fetch route here — the window has to load
   * js/haituo-page-preload.js, which is what these three assertions check.
   */
  const refused=report.errors.map(entry=>String(describeError(entry))).filter(line=>/haituo-bridge:\/\//u.test(line)&&/Content Security Policy/u.test(line));
  if(refused.length)throw Error(refused.length+' page request(s) were refused by the document CSP: '+refused[0].slice(0,220));
  if(state.door!=='contextBridge'&&state.door!=='window')throw Error('this window has no haituoPageBridge door (door='+(state.door||'none')+', signalPreload='+(state.doorSignalPreload||'none')+', transport='+state.transport+'): js/haituo-page-preload.js is not its preload');
  if(state.transport!=='ipc')throw Error('the page reported transport='+state.transport+', not ipc: it used the CSP-refused protocol fallback');
  return{release:info.release,signalProtocolVersion:info.signalProtocolVersion,electron:info.electron,windows:info.windows,pending:info.pendingFeatures,badge:state.badgeText,bootInfo:state.bootInfo,transport:state.transport,door:state.door,doorRelay:state.doorRelay};
 });
 if(client){
  if(mac&&process.env.GITHUB_ACTIONS==='true')await check('SEED-ISOLATED-TEST-SETTINGS',async()=>{
   const before=await bridgeCall('caisheng.get-translation-config');
   const poolEntries=[...(before.translationPools?.primary||[]),...(before.translationPools?.backup||[])];
   if(before.googleCloudApiKey||poolEntries.some(entry=>entry.apiKey))throw Error('Fixture refuses to overwrite existing credentials');
   previousTranslationSettings={googleCloudApiKey:before.googleCloudApiKey||'',inputTranslationProvider:before.inputTranslationProvider,translationPools:before.translationPools||null};
   const version=before.__v;
   await bridgeCall('caisheng.set-translation-config',{googleCloudApiKey:'CI-FAKE-GOOGLE-KEY',inputTranslationProvider:'google-cloud',translationPools:{primary:[{provider:'google-cloud',apiKey:'CI-FAKE-POOL-KEY'}],backup:[]},__v:version});
   return{isolatedFixture:true};
  });
  await check('CHILD-PROFILE-CREATE',async()=>{
   // Register a real shell workspace, then reload its persisted UI state.
   // A phantom IPC-only profile leaves React on the main tab; ResizeObserver
   // can legitimately hide that profile and invalidate a focus comparison.
   await evaluate(`(()=>{const key='caisheng.workspaces.v3',items=JSON.parse(localStorage.getItem(key)||'[]').filter(x=>x.id!=='signal-ci-inprocess');items.push({id:'signal-ci-inprocess',platformId:'signal',label:'CI embedded account',createdAt:Date.now()});localStorage.setItem(key,JSON.stringify(items));localStorage.setItem('caisheng.lastWorkspace','signal-main')})()`);
   await client.call('Page.reload');const deadline=Date.now()+30000;
   while(Date.now()<deadline){try{if(await evaluate(`!!document.querySelector('button[data-caisheng-tab-workspace="signal-ci-inprocess"]')`))return{registered:true}}catch{}await pause(250)}
   throw Error('Persisted child workspace did not appear in the shell');
  });
  await check('CHILD-PROFILE-SELECT',async()=>{
   await evaluate(`document.querySelector('button[data-caisheng-tab-workspace="signal-ci-inprocess"]').click()`);
   const deadline=Date.now()+10000;while(Date.now()<deadline){if(await evaluate(`document.querySelector('button[data-caisheng-tab-workspace="signal-ci-inprocess"]')?.getAttribute('aria-pressed')==='true'`))return{selectedInUI:true};await pause(100)}throw Error('Child tab was not selected in the actual shell');
  });
  let childClient;
  const childPages=[];
  await check('CHILD-VIEW-BOOTSTRAP-AND-SQL',async()=>{
   const deadline=Date.now()+45000;
   // Ask the page everything at once, because "Embedded pages seen: []" and "partition:null" were both dead ends:
   // which account this page is (Haituo.profile, from contents.__haituoChildProfile), which session it really got
   // and how that was proven (Haituo.partition/partitionProof — the main process compares the Session object and
   // reads ses.storagePath, because electron 44.1.0 has no `session.partition` property), which session it was
   // built for (expectedPartition), the folder that session owns (storagePath), and whether the injection finished
   // (token). The <html> data attributes carry the same measured strings for a world whose window.Haituo is not
   // reachable; they are the same facts, not a looser test.
   const probe=`(()=>{const d=(document.documentElement&&document.documentElement.dataset)||{},h=window.Haituo,p=h?.partition||d.haituoSessionPartition||'';return{child:(h?.profile||d.haituoProfile)==='signal-ci-inprocess',profile:h?.profile||d.haituoProfile||null,partition:p||null,proof:h?.partitionProof||d.haituoPartitionProof||null,storage:h?.storagePath||d.haituoStoragePath||null,askedFor:h?.expectedPartition||d.haituoExpectedPartition||null,hasToken:!!h?.token,contentsId:h?.contentsId??null,haituo:typeof h,loading:!!document.querySelector('.app-loading-screen'),body:document.body?document.body.innerText.slice(-300):''}})()`;
   const listSilent=[];
   while(Date.now()<deadline){
    const listing=await cdpList(19342,4000);
    if(!listing.ok){listSilent.push({at:Date.now()-(deadline-45000),ms:listing.ms,error:listing.error});if(mac&&listSilent.length===3){const pid=mainPid();if(pid)listSilent.push({mainThreadSample:mainThreadSample(pid),pid})}await pause(500);continue}
    const targets=listing.rows;
    for(const target of targets.filter(x=>x.type==='page'&&x.url.includes('background.html'))){
      if(target.webSocketDebuggerUrl===client.ws.url)continue;
      const other=await attach(target);await other.call('Runtime.enable');
      let identity;for(const contextId of other.contexts){try{const response=await other.call('Runtime.evaluate',{expression:probe,contextId,returnByValue:true});identity=response.result?.value;if(identity?.child){childClient=other;if(identity.loading)break;if(!identity.partition?.includes('signal-ci-inprocess')||!['session-identity','storage-path'].includes(identity.proof))throw Error('Child pane never proved it owns an isolated partition: '+JSON.stringify(identity));return identity;}}catch(error){if(error.message.startsWith('Child pane never proved'))throw error;}}
      // What the other pages looked like, so a timeout says which half failed: no view at all, a view with no
      // injected layer, a view on the shell's own session, or a view that is still loading.
      childPages.push({url:String(target.url||'').slice(0,120),type:target.type,profile:identity?.profile||null,partition:identity?.partition||null,proof:identity?.proof||null,storage:identity?.storage||null,askedFor:identity?.askedFor||null,hasToken:!!identity?.hasToken,haituo:identity?.haituo||null,loading:!!identity?.loading,tail:head(identity?.body||'',120)});
      if(other!==childClient)other.ws.close();
    }
    await pause(500);
   }
   throw Error('Child profile never reached an initialized renderer. Embedded pages seen: '+JSON.stringify(childPages.slice(-6)).slice(0,1200)+' | boot notes: '+JSON.stringify((report.bootNotes&&report.bootNotes.tail||[]).slice(-4)).slice(0,500)
     // A silent endpoint and an endpoint that lists no child page are different products of a different bug, so the
     // read failures are reported separately instead of showing up as "Embedded pages seen: []".
     +' | /json/list reads that did not answer: '+JSON.stringify(listSilent.slice(-8)).slice(0,2200));
  });
  if(childClient){
   if(mac&&process.env.GITHUB_ACTIONS==='true')await check('CHILD-CONFIG-READY-BEFORE-RENDERER',async()=>{
    if(!previousTranslationSettings)throw Error('Isolated config was not seeded');
    let cfg;
    for(const contextId of childClient.contexts){try{const r=await childClient.call('Runtime.evaluate',{expression:`window.Haituo?.call('caisheng.get-translation-config',null)`,contextId,returnByValue:true,awaitPromise:true});if(r.result?.value?.inputTranslationProvider){cfg=r.result.value;break}}catch{}}
    if(cfg?.inputTranslationProvider!=='google-cloud'||!String(cfg.googleCloudApiKey||'').startsWith('__HAITUO_REDACTED__')||!String(cfg.translationPools?.primary?.[0]?.apiKey||'').startsWith('__HAITUO_REDACTED__'))throw Error('Child did not receive redacted Google configuration before use');
    return{inputProvider:'google-cloud',googleKeyPresent:true,poolKeyPresent:true,rendererSecretsRedacted:true};
   });
   await check('CHILD-LAUNCH-IDEMPOTENT-PROCESS-INVENTORY',async()=>{
    // Windows proved this in run 46458737146. The inventory now exists for the macOS bundle too, so the second
    // launch is pinned on both platforms instead of only on the one where PowerShell could run.
    await bridgeCall('launch-signal-profile',{id:'signal-ci-inprocess'});await bridgeCall('launch-signal-profile',{id:'signal-ci-inprocess'});
    const rows=processInventory(),backends=rows.filter(x=>x.kind==='signal-backend');if(backends.length!==1)throw Error('Repeated launch did not retain exactly one backend: '+JSON.stringify(rows));return{platform:process.platform,backends:backends.length,processes:rows};
   });
   await check('CHILD-FOCUS-SERVICE',async()=>{
    // Let the hidden backend's legacy 10s focus timer fire; it must not
    // overwrite the actual parent/view focus state. Reset document activity on
    // both sides before comparing: Signal also has a separate 15s idle cutoff.
    await pause(10500);
    const selectedInUI=await evaluate(`document.querySelector('button[data-caisheng-tab-workspace="signal-ci-inprocess"]')?.getAttribute('aria-pressed')==='true'`);if(!selectedInUI)throw Error('Focus comparison requires the child tab to be selected');
    // Both sides are asked through the core's own world, so the comparison is between the same measurement taken by
    // the same API in two windows — see the DOOR_CORE note above (run 46458737146 read the shell in the injected
    // world, where window.SignalContext is legitimately absent, and called that a product failure).
    const readActive=target=>coreEvaluate(target,`(()=>{document.dispatchEvent(new MouseEvent('mousemove',{bubbles:true}));return window.SignalContext.activeWindowService.isActive()})()`,target===client?'the shell window':'the embedded pane');
    /* The witness js/haituo-page-preload.js step 2b leaves inside the pane: how many focus verdicts the shell
     * published and the last one. Run 46465009368 measured parentActive:false against childActive:true on both
     * platforms, and the reason was not a page lying about focus — syncVisibility, the only caller of
     * publishFocus, ran on tab changes and never on the shell's own focus/blur, so the pane kept the last verdict
     * it was given. That is invisible unless the pane reports what it was told, because a pane that was never
     * pushed reads isActive()===exactly like a pane correctly told it is not the active window.
     */
    const witness=(await childClient.call('Runtime.evaluate',{expression:`(()=>{const d=(document.documentElement&&document.documentElement.dataset)||{},s=(window.haituoPageBridge&&window.haituoPageBridge.state)?window.haituoPageBridge.state():{};return{pushes:s.focusPushes??0,active:typeof s.focusActive==='boolean'?s.focusActive:(d.haituoFocus===undefined?null:d.haituoFocus==='true'),marker:d.haituoFocus??null,relay:s.relay||null,door:s.door||null}})()`,returnByValue:true}).catch(()=>({}))).result?.value||{};
    if(!witness.pushes)throw Error('the shell never published a focus verdict to this pane (pushes=0, marker='+JSON.stringify(witness.marker)+', relay='+witness.relay+', door='+witness.door+') — the pane would then be answering from its own hidden window, not from 海拓');
    if(typeof witness.active!=='boolean')throw Error('the pane recorded no focus value: '+JSON.stringify(witness));
    const parentActive=await readActive(client);
    const childPartition=await readPartition(childClient);
    if(!String(childPartition||'').includes('signal-ci-inprocess'))throw Error('The pane whose focus is being compared never identified its own partition, got '+JSON.stringify(childPartition));
    const childActive=await readActive(childClient);
    if(childActive!==witness.active)throw Error('the pane reports isActive()='+childActive+' but was last told '+witness.active+': Signal\'s ActiveWindowService is not reading the channel the shell publishes — '+JSON.stringify(witness));
    if(typeof parentActive!=='boolean'||typeof childActive!=='boolean'||childActive!==parentActive)throw Error('Embedded focus does not match parent '+JSON.stringify({parentActive,childActive,childPartition,selectedInUI,witness}));return{parentActive,childActive,selectedInUI,childPartition,pushes:witness.pushes,publishedActive:witness.active,door:'window.SignalContext.activeWindowService.isActive(), read in the world that owns it'};
   });
   await check('CHILD-VIEW-BOUNDS-UPDATE',async()=>{
    const sizes=[];
    for(const bounds of [{x:20,y:90,width:360,height:300},{x:30,y:80,width:420,height:320}]){
      await bridgeCall('sync-signal-profile',{id:'signal-ci-inprocess',...bounds,keepVisible:true});await pause(150);
      const result=await childClient.call('Runtime.evaluate',{expression:'({width:innerWidth,height:innerHeight})',returnByValue:true});
      const actual=result.result?.value;if(actual.width!==bounds.width||actual.height!==bounds.height)throw Error('Subview bounds mismatch '+JSON.stringify({bounds,actual}));sizes.push(actual);
    }
    return sizes;
   });
   await check('CHILD-TAB-AWAY-AND-BACK',async()=>{
    await childClient.call('Runtime.evaluate',{expression:`document.body.dataset.haituoNoReloadMarker='focus-cycle-fixture'`,returnByValue:true});
    const observed=[];
    for(let i=0;i<3;i++){
     await evaluate(`document.querySelector('button[data-caisheng-tab-workspace="signal-main"]').click()`);await pause(300);
     if(!await evaluate(`document.querySelector('button[data-caisheng-tab-workspace="signal-main"]')?.getAttribute('aria-pressed')==='true'`))throw Error('Main tab did not activate');
     await evaluate(`document.querySelector('button[data-caisheng-tab-workspace="signal-ci-inprocess"]').click()`);await pause(700);
     if(!await evaluate(`document.querySelector('button[data-caisheng-tab-workspace="signal-ci-inprocess"]')?.getAttribute('aria-pressed')==='true'`))throw Error('Child tab did not reactivate');
     const value=(await childClient.call('Runtime.evaluate',{expression:`({marker:document.body?.dataset.haituoNoReloadMarker,visibility:document.visibilityState,width:innerWidth,height:innerHeight,body:!!document.body})`,returnByValue:true})).result?.value;
     if(value?.marker!=='focus-cycle-fixture'||!value.body||value.width<1||value.height<1||value.visibility!=='visible')throw Error('Child view did not return without reload: '+JSON.stringify(value));
     observed.push(value);
    }
    return {cycles:observed.length,sameRenderer:true,states:observed};
   });
   await check('CHILD-ACCOUNT-LABEL-IN-VIEW',async()=>{
    const operation=bridgeCall('edit-account-label',{id:'signal-ci-inprocess',platformId:'signal',label:'Fixture label'}).then(value=>({value}),error=>({error}));
    let shown;const deadline=Date.now()+2000;
    while(Date.now()<deadline){shown=await childClient.call('Runtime.evaluate',{expression:`!!document.querySelector('#haituo-account-label-overlay input')`,returnByValue:true});if(shown.result?.value)break;await pause(50);}
    if(!shown?.result?.value)throw Error('Account label overlay was not shown in embedded view');
    await childClient.call('Runtime.evaluate',{expression:`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`,returnByValue:true});
    const result=await operation;if(result.error)throw result.error;if(result.value!==null)throw Error('Account label cancel did not return null');return{shown:true,cancelled:true};
   });
   await check('CHILD-PARTITION-MEDIA-AND-SYMBOL-FONT',async()=>{
    /* Two storages, and the fixture has to go into the right one.
     * The PANE is isolated by session: the view is created with `partition: 'persist:haituo-signal-<id>'`
     * (js/haituo-child-routes.js launchProfile) and Electron keeps that session under <user-data-dir>/Partitions/
     * <name>, where <name> is MakePartitionName(partition) — the `persist:` prefix dropped
     * (electron_api_session.cc:1744) and what the filesystem cannot hold sanitised. The page publishes what its own
     * Session says (partition, the proof behind it, storagePath) because the splice-era
     * SignalContext.config.userDataPath is gone: measured 0 occurrences of `userDataPath` in the renderer bundle.
     * `attachment://`, though, is not resolved against the pane's session. The core joins the disposition directory
     * onto the userData of the process that registered the handler (bundles/main.js code unit 119835
     * `f.protocol.handle('attachment',Ot)`, and inside Ot `join(c,…)` with c one of
     * attachments/drafts/stickers/avatarData), and for an embedded account that process is the backend, whose
     * userData is Haituo/SignalProfiles/<id>. Writing the fixture into the partition folder would therefore prove
     * nothing: the pane would be served from — or refused by — files it does not own. So the media fixtures are
     * written where the backend keeps them, and the pane folder stays measured as the session-isolation proof.
     */
    let identity=null;
    for(const contextId of childClient.contexts){try{const r=await childClient.call('Runtime.evaluate',{expression:`(()=>{const h=window.Haituo;return{partition:h?.partition||null,proof:h?.partitionProof||null,storage:h?.storagePath||null}})()`,contextId,returnByValue:true});if(r.result?.value?.partition){identity=r.result.value;break}}catch{}}
    if(!identity?.partition?.startsWith('persist:haituo-signal-'))throw Error('Child page published no isolated partition, got '+JSON.stringify(identity));
    if(!['session-identity','storage-path'].includes(identity.proof))throw Error('The child partition was never proven, got '+JSON.stringify(identity));
    const partition=identity.partition;
    const paneRoot=identity.storage||path.join(profile,'Partitions',partition.replace(/^persist:/u,''));
    if(!fs.existsSync(paneRoot))throw Error('Refuse media fixture: the pane session directory is absent at '+paneRoot);
    if(!paneRoot.includes('signal-ci-inprocess'))throw Error('Refuse media fixture outside isolated profile: '+paneRoot);
    const root=childProfileRoots('signal-ci-inprocess').find(dir=>fs.existsSync(path.join(dir,'sql','db.sqlite')));
    if(!root)throw Error('The embedded account owns no database directory, so it has no attachment store to serve from: '+JSON.stringify(childProfileRoots('signal-ci-inprocess')));
    /* The shell must own none of these file names. That is what makes the result mean "served by this account's
     * backend": a pane answered by the shell's own handlers could not find the fixture, and a fixture present in
     * both stores could not tell the two apart.
     */
    const shadowed=['attachments.noindex','drafts.noindex','stickers.noindex','avatars.noindex']
      .map(dir=>path.join(profile,dir,'haituo-media-ci.png')).filter(file=>fs.existsSync(file));
    if(shadowed.length)throw Error('Refuse media fixture: the shell already owns '+shadowed[0]+', so the two stores could not be told apart');
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64');
    const fixtures=[['attachment','attachments.noindex'],['draft','drafts.noindex'],['sticker','stickers.noindex'],['avatarData','avatars.noindex']];
    const fontUrl='asset:///fonts/signal-symbols/SignalSymbolsVariable.woff2';
    try{
     for(const [kind,dir] of fixtures){fs.mkdirSync(path.join(root,dir),{recursive:true});fs.writeFileSync(path.join(root,dir,'haituo-media-ci.png'),png)}
     /* Each request is measured and kept, rather than the first throw escaping as one anonymous
      * `NetworkError: A network error occurred.` — which is exactly how run 46458737146 reported this, on both
      * platforms, leaving the reader to guess between the `asset` font and the four `attachment` dispositions.
      * They are different schemes with the same constraint: an Electron protocol handler belongs to one session
      * (docs/api/protocol.md: "if you define a `partition` or `session` on your browserWindow's webPreferences …
      * your custom protocol will not work if you just use electron.protocol.XXX"), while bundles/main.js registers
      * all three that way (measured: `f.protocol.handle('emoji',…)` code unit 581703, `…('asset',…)` 583475,
      * `f.protocol.handle('attachment',Ot)` 119835). So the pane on persist:haituo-signal-<id> is servable only if
      * js/haituo-signal-media.js install() registered on that session and the backend answered with the handler
      * capture() recorded in installChild(). A missing registration here is a product gap, not a fixture problem.
      */
     const expression=`(async()=>{
      const measure={font:{url:${JSON.stringify(fontUrl)}},images:[]};
      try{
       const font=await new FontFace('HaituoSymbolProbe','url("${fontUrl}")').load();document.fonts.add(font);
       measure.font={url:${JSON.stringify(fontUrl)},ok:font.status==='loaded',status:font.status};
      }catch(error){measure.font={url:${JSON.stringify(fontUrl)},ok:false,error:String(error.name+': '+error.message)}}
      for(const disposition of ['attachment','draft','sticker','avatarData']){
       const url='attachment://v1/haituo-media-ci.png?contentType=image%2Fpng&size=${png.length}&disposition='+disposition;
       try{
        const response=await fetch(url);const bytes=await response.arrayBuffer();
        const image=new Image();image.src=url;await image.decode();
        measure.images.push({disposition,url,ok:response.ok&&response.headers.get('content-type')==='image/png'&&bytes.byteLength===${png.length}&&image.naturalWidth===1,status:response.status,contentType:response.headers.get('content-type'),bytes:bytes.byteLength,width:image.naturalWidth});
       }catch(error){measure.images.push({disposition,url,ok:false,error:String(error.name+': '+error.message)})}
      }
      return measure;
     })()`;
     const result=await childClient.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
     if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
     const measured=result.result?.value||{};
     const failures=[];
     if(!measured.font||measured.font.ok!==true)failures.push(Object.assign({scheme:'asset',what:'symbol font'},measured.font||{ok:false,error:'the page returned no measurement for it'}));
     for(const entry of measured.images||[])if(entry.ok!==true)failures.push(Object.assign({scheme:'attachment'},entry));
     if(failures.length)throw Error('Embedded pane on '+partition+' could not load its own files: '+JSON.stringify(failures).slice(0,700)
       +' | measured: '+JSON.stringify(measured).slice(0,600)
       +' | what to fix: the pane session must carry the backend\'s own attachment/asset handlers (js/haituo-signal-media.js install + js/haituo-child-routes.js installChild capture)');
     return{font:measured.font,images:measured.images,servedFrom:root,paneSessionRoot:paneRoot,fixtureOnly:true,realAccountSend:'UNTESTED'};
    }finally{for(const [,dir] of fixtures)fs.rmSync(path.join(root,dir,'haituo-media-ci.png'),{force:true})}
   });
   await check('CHILD-VIEW-SCREENSHOT',async()=>{const screenshot=await childClient.call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(out,'inprocess-child.png'),Buffer.from(screenshot.data,'base64'));return{file:'inprocess-child.png'}});
   childClient.ws.close();
  }
  await check('CHILD-PROFILE-REFRESH',async()=>{
   // Every /json/list read in this block is bounded by cdpList. Run 46482457764's macOS job was killed at the step's
   // 220s budget with INPROCESS_CHECK_START CHILD-PROFILE-REFRESH as the last line, which an unbounded fetch is the
   // only way to produce: the 30s deadline under it cannot interrupt a socket read that never returns.
   const opening=await cdpList(19342,4000);
   // Without a baseline the "new page" filter would classify the pre-refresh pane as the refreshed one, so this is a
   // harness-state failure and says so rather than reporting a wrong product verdict.
   if(!opening.ok)throw Error('CDP endpoint did not answer before the refresh ('+opening.error+' after '+opening.ms+'ms), so there is no page list to diff against');
   const before=opening.rows.filter(x=>x.type==='page'&&x.url.includes('background.html')).map(x=>x.webSocketDebuggerUrl);
   const refreshBegan=Date.now();
   const result=await bridgeCall('refresh-signal-profile',{id:'signal-ci-inprocess'});if(!result?.ok)throw Error('Embedded profile refresh failed: '+JSON.stringify(result).slice(0,200));
   const refreshMs=Date.now()-refreshBegan;
   const deadline=Date.now()+30000;
   const seen=[];
   const listSilent=[];
   /* Which new page refused the CDP handshake, and how many times. A target that is mid-reload answers nothing for
    * a while and attach() gives every call 7000ms, so one such page used to abort the whole check: run
    * 46465009368 reported `Error: CDP timeout Runtime.enable` on macOS in the same list where another page was
    * alive and readable. Skipping it is not a weakened gate — the loop still has to find a refreshed pane that
    * reports the isolated partition before the deadline, and whatever stayed silent is named in the failure below,
    * along with whether it was still listed at the end (a pane whose renderer never boots) or gone (a target the
    * refresh retired, which the harness must not die on).
    */
   const stalled=new Map();
   while(Date.now()<deadline){
    const listing=await cdpList(19342,4000);
    /* A read that does not answer is counted, not fatal, and not silently treated as "no pages": the loop keeps
     * polling to its deadline because the pane can come back, and the failure sentence below reports how many reads
     * were silent and how long the third one cost, together with a stack sample of the main process — the process
     * that serves this endpoint. */
    if(!listing.ok){listSilent.push({at:Date.now()-refreshBegan,ms:listing.ms,error:listing.error});if(listSilent.length===3&&mac){const pid=mainPid();listSilent.push({pid,sample:pid?mainThreadSample(pid):'no main process found'})}await pause(250);continue}
    const targets=listing.rows;
    if(Date.now()>=deadline)break;
    for(const target of targets.filter(x=>x.type==='page'&&x.url.includes('background.html')&&!before.includes(x.webSocketDebuggerUrl))){
      /* The deadline has to be read inside these loops, not only at the top of the round: attach() waits 5000ms for
       * a handshake and every call 7000ms, so one round over six half-dead targets could cost minutes and the check
       * would be killed by the step's own budget instead of reporting. Run 46477572027 spent 229000ms here. */
      if(Date.now()>=deadline)break;
      const targetBegan=Date.now();
      const refreshProbe=`(()=>{const d=(document.documentElement&&document.documentElement.dataset)||{},h=window.Haituo;return{child:(h?.profile||d.haituoProfile)==='signal-ci-inprocess',profile:h?.profile||d.haituoProfile||null,partition:h?.partition||d.haituoSessionPartition||null,proof:h?.partitionProof||d.haituoPartitionProof||null,storage:h?.storagePath||d.haituoStoragePath||null,askedFor:h?.expectedPartition||d.haituoExpectedPartition||null,hasToken:!!h?.token,haituo:typeof h,loading:!!document.querySelector('.app-loading-screen')}})()`;
      let other=null;
      try{
        other=await attach(target);
        await other.call('Runtime.enable');
        for(const contextId of other.contexts){if(Date.now()>=deadline)break;const response=await other.call('Runtime.evaluate',{expression:refreshProbe,contextId,returnByValue:true});const identity=response.result?.value;if(identity?.child&&!identity.loading&&['session-identity','storage-path'].includes(identity.proof)&&identity.partition?.includes('signal-ci-inprocess'))return{restarted:true,partition:identity.partition,proof:identity.proof,storage:identity.storage};seen.push({url:String(target.url||'').slice(0,90),...identity});}
      }catch(error){
        const key=String(target.webSocketDebuggerUrl);
        const note=String(error&&error.message||error).slice(0,60);
        const hits=stalled.get(key)||{url:String(target.url||'').slice(0,90),note,hits:0,ms:0};
        hits.hits+=1;hits.note=note;
        // Carrying the seconds each silent target actually cost is what tells the next reader whether this check is
        // slow because the app is slow or because the harness kept knocking on a dead page.
        hits.ms=(hits.ms||0)+(Date.now()-targetBegan);
        stalled.set(key,hits);
      }finally{if(other)try{other.ws.close()}catch{}}
    }
    await pause(250);
   }
   const closing=await cdpList(19342,4000);
   const listed=closing.ok?new Set(closing.rows.filter(x=>x.type==='page'&&x.url.includes('background.html')).map(x=>x.webSocketDebuggerUrl)):null;
   // Say which new page was looked at and what it reported, so "did not initialize" names the half that failed:
   // no new page at all (the refresh never reloaded a pane), a pane with no injected layer (haituo/hasToken), or a
   // pane whose session is not the isolated one (partition/askedFor).
   throw Error('Refreshed embedded renderer did not initialize. New pages seen: '+JSON.stringify(seen.slice(-4)).slice(0,700)
     +' | pages that never answered CDP: '+JSON.stringify([...stalled.entries()].map(([key,item])=>({...item,stillListed:listed?listed.has(key):'endpoint-silent',key:key.slice(-24)}))).slice(0,500)
     +' | /json/list reads that did not answer: '+JSON.stringify(listSilent.slice(-8)).slice(0,2400)
     +' | pages before refresh: '+before.length
     +' | refresh-signal-profile call: '+refreshMs+'ms, check elapsed: '+(Date.now()-refreshBegan)+'ms of 30000ms deadline');
  });
  await check('SWITCH-BACK-TO-MAIN',async()=>{await evaluate(`document.querySelector('button[data-caisheng-tab-workspace="signal-main"]').click()`);await pause(200);if(!await evaluate(`document.querySelector('button[data-caisheng-tab-workspace="signal-main"]')?.getAttribute('aria-pressed')==='true'`))throw Error('Main tab was not selected');return{selectedInUI:true}});
  await check('CHILD-PROFILE-STOP',async()=>{
   /* stopEmbeddedProfile gives the backend 6s to close its own database before it terminates the process
    * (js/haituo-child-routes.js:1123), which sits right against this harness's 7s per-call CDP ceiling. Run
    * 46458737146 lost that race on macOS: `CDP timeout Runtime.evaluate`, and the settings restore in the finally
    * block then reported its own TEST_BLOCKED over the top of it, so the run named neither problem. The call is
    * therefore left running in the page and its outcome polled for. The gate is unchanged — the route still has to
    * answer exactly `true`, meaning the backend exited on its own — and the marker travels on the <html> dataset
    * rather than a JS global, because that is the one place both script worlds of this document can see it (the
    * same reason CHILD-VIEW-BOOTSTRAP publishes its identity there).
    */
   await apiEvaluate(`(()=>{const el=document.documentElement;el.dataset.haituoStop='pending';const at=Date.now();window.Haituo.call('stop-signal-profile',{id:'signal-ci-inprocess'}).then(v=>{el.dataset.haituoStop='done|'+String(v)+'|'+(Date.now()-at)+'ms'},e=>{el.dataset.haituoStop='error|'+String(e&&e.message||e).slice(0,140)+'|'+(Date.now()-at)+'ms'});return true})()`);
   const deadline=Date.now()+40000;let marker=null;const backendsWhileWaiting=[];const unreadable=[];
   /* One un answered read has three possible authors, and run 46488161005 could not tell them apart: the browser
    * process stopped serving DevTools, the shell's renderer stopped running tasks, or this websocket was pointed at
    * a target that had already gone. Those three need different fixes — the first is the product's main thread, the
    * second its renderer, the third this harness — so the first dropped read is answered with a second, independent
    * measurement: list the targets from the HTTP endpoint, and if this page is still listed, connect a fresh
    * DevTools session to it and read the same dataset attribute. A fresh connection that answers means this socket
    * or target is the problem; one that times out with a live process list means the page really is stuck.
    */
   let probe=null;
   const probePage=async()=>{
    if(probe)return;
    /* The probe itself must not be the reason the gate misses the marker: a fresh connect plus one read can cost
     * twelve seconds of the forty, so it only runs while that much window is still ahead of it.
     */
    if(Date.now()+14000>deadline){probe={skipped:'less than 14s of the polling window was left'};return}
    const item={at:Date.now()-(deadline-40000)};
    const read=await cdpList(19342,2500);
    if(!read.ok)item.endpoint='silent: '+read.error+' after '+read.ms+'ms';
    else{
     const pages=pageTargets(read.rows);
     item.endpoint='answered, '+read.rows.length+' targets and '+pages.length+' background.html pages';
     const same=pages.find(x=>x.webSocketDebuggerUrl===client.wsUrl);
     item.stillListed=Boolean(same);
     if(same){
      let fresh='not attempted';
      try{
       const second=await attach(same);
       const answer=await second.call('Runtime.evaluate',{expression:`document.documentElement.dataset.haituoStop||'(empty)'`,returnByValue:true});
       fresh=String(answer?.result?.value);
       try{second.ws.close()}catch{}
      }catch(error){fresh='fresh session could not read it either: '+String(error&&error.message||error).slice(0,70)}
      item.freshRead=fresh;
     }
    }
    const rows=processInventory();
    item.processes={main:rows.filter(x=>x.kind==='main').length,renderers:rows.filter(x=>x.kind==='renderer').length,backends:rows.filter(x=>x.kind==='signal-backend').length};
    probe=item;
   };
   while(Date.now()<deadline){
    /* A failed read is not the verdict. Run 46482457764 (Windows) lost this check at 13617ms with a bare
     * `CDP timeout Runtime.evaluate`: one 7s read through the shell's contents timed out — the same main thread that
     * is busy tearing the backend down — and the exception escaped the loop, so the run never learned that the
     * route answers `done|true|…` a few seconds later. Polling past a dropped read keeps the gate exactly as hard:
     * the marker still has to say done|true, and now the count of dropped reads is printed too.
     */
    try{marker=await evaluate(`(()=>{const v=document.documentElement.dataset.haituoStop||'';return v&&v!=='pending'?v:null})()`)}
    catch(error){unreadable.push({at:Date.now()-(deadline-40000),error:String(error&&error.message||error).slice(0,60)});await probePage()}
    if(marker)break;
    backendsWhileWaiting.push(processInventory().filter(x=>x.kind==='signal-backend').length);
    await pause(500);
   }
   if(!marker)throw Error('stop-signal-profile never answered within 40s; backend processes seen while waiting: '+JSON.stringify(backendsWhileWaiting.slice(-12))+' | reads that timed out: '+JSON.stringify(unreadable.slice(-10)).slice(0,900)+' | after the first dropped read: '+JSON.stringify(probe).slice(0,600));
   const [state,value,elapsed]=String(marker).split('|');
   if(state==='error')throw Error('stop-signal-profile rejected: '+value+' (after '+elapsed+')');
   if(state!=='done'||value!=='true')throw Error('Child backend did not shut down gracefully: '+String(marker).slice(0,200));
   return{graceful:true,elapsed,backendsWhileWaiting:backendsWhileWaiting.slice(-6)};
  });
  await check('STOPPED-PROFILE-HAS-NO-BACKEND-PROCESS',async()=>{
   const deadline=Date.now()+20000;let rows=processInventory();
   while(Date.now()<deadline&&rows.some(x=>x.kind==='signal-backend')){await pause(500);rows=processInventory()}
   const left=rows.filter(x=>x.kind==='signal-backend');
   if(left.length)throw Error('Stopped profile still owns a backend process: '+JSON.stringify(left).slice(0,400));
   return{platform:process.platform,backends:0,mainProcesses:rows.filter(x=>x.kind==='main').length,renderers:rows.filter(x=>x.kind==='renderer').length,rows};
  });
 }
}catch(error){report.fatal=String(error.stack||error)}finally{
 if(previousTranslationSettings&&client)try{
  /* The settings restore is cleanup, and it used to write report.fatal over whatever the failing check had just
   * recorded — run 46458737146 on macOS reported only
   * `TEST_BLOCKED: no injected Haituo world and no SignalContext among the 2 inspected execution contexts`, which
   * was true of this call and said nothing about CHILD-PROFILE-STOP losing the harness's 7s CDP ceiling. The
   * primary failure is now kept and this is added to it, and the page is given a moment to answer again before the
   * cleanup itself is called a failure. Not restoring the seeded settings is still fatal: it is the machine's own
   * CI profile, but a run that cannot undo what it did must not read as clean.
   */
  let current=null;
  for(let attempt=0;attempt<4&&!current;attempt++){try{current=await bridgeCall('caisheng.get-translation-config')}catch{await pause(2500)}}
  if(!current)throw Error('the page never answered again, so the seeded translation settings could not be read back');
  await bridgeCall('caisheng.set-translation-config',{...previousTranslationSettings,__v:current.__v});
 }catch(error){const line='SETTINGS-RESTORE: '+String(error.message||error);report.fatal=report.fatal?report.fatal+'\n'+line:line}
 collectStartupLogs();await stop();report.ok=!report.fatal&&report.checks.every(x=>x.ok);const pageErrors=(report.errors||[]).map(entry=>scrub(describeError(entry)));const counts=new Map();for(const line of pageErrors)counts.set(line,(counts.get(line)||0)+1);report.pageErrorSummary=[...counts].map(([line,count])=>count+'× '+line).sort((a,b)=>b.localeCompare(a)).slice(0,12);fs.writeFileSync(path.join(out,'inprocess-native.json'),JSON.stringify(report,null,2));console.log('INPROCESS_NATIVE_SUMMARY',JSON.stringify({ok:report.ok,checks:report.checks,fatal:report.fatal,bootNotes:report.bootNotes,pageErrors:pageErrors.length,pageErrorSummary:report.pageErrorSummary,childDatabases:report.childDatabases,partitions:report.partitions,startupLogs:report.startupLogs.map(x=>x.role+' / '+x.name+' / '+x.size+'B')}));process.exitCode=report.ok?0:1}})();
