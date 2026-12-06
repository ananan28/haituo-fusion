'use strict';
// Exercise the exact app extracted from the installer. `electron <directory>` sets
// app.isPackaged=false and Signal then requests development _locales/*/messages.json;
// the production distribution intentionally ships keys.json + values.json instead.
const cp=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const root=path.resolve(__dirname,'../..'),delay=t=>new Promise(r=>setTimeout(r,t));
function resolveRuntime(entry,platform){
 if(platform==='win32'){
  if(!/\.exe$/i.test(entry)||!fs.statSync(entry).isFile())throw Error('Extracted Windows executable missing');
  return {binary:entry,resources:path.join(path.dirname(entry),'resources')};
 }
 if(platform==='darwin'){
  const bundleContents=path.join(entry,'Contents');
  const exe=cp.execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleExecutable',path.join(bundleContents,'Info.plist')],{encoding:'utf8'}).trim();
  if(!exe||path.basename(exe)!==exe)throw Error('Invalid packaged CFBundleExecutable');
  const binary=path.join(bundleContents,'MacOS',exe);
  fs.accessSync(binary,fs.constants.X_OK);
  return {binary,resources:path.join(bundleContents,'Resources')};
 }
 throw Error('A matching native macOS or Windows runner is required');
}
function shippedPage(url){
 try{
  const u=new URL(url);
  return u.protocol==='file:'&&/(?:^|\/)resources\/app\.asar\/background\.html$/i.test(decodeURIComponent(u.pathname));
 }catch{return false}
}
const labels=['MODULE_NOT_FOUND','ReferenceError','TypeError','SyntaxError','ENOENT','EACCES','EPERM','SQLITE','preload-error','ERR_FILE_NOT_FOUND','ERR_BLOCKED_BY_CSP','uncaughtException','UnhandledPromiseRejection','loading screen','No handler registered','not available','not a function','is not defined','Database startup error'];
function classify(input,found){
 const s=String(input);
 for(const token of labels)if(s.toLowerCase().includes(token.toLowerCase()))found.add(token);
 // Only disclose known product basenames/tokens. Absolute paths, profile IDs,
 // full CDP URLs, arbitrary log lines and account identifiers never reach CI.
 if(/ENOENT|MODULE_NOT_FOUND|ERR_FILE_NOT_FOUND/i.test(s)){
  const safe=s.replaceAll('\\','/');
  for(const m of safe.matchAll(/(?:_locales\/(?:[a-z]{2,3}(?:-[a-zA-Z]{2,4})?\/)?(?:messages|values|keys)\.json|(?:dns-fallback|available-locales|country-display-names|optional-resources|emoji-data|package)\.json|preload\.bundle\.cache|background\.html|@signalapp\/(?:sqlcipher|ringrtc|libsignal-client))/g))found.add(m[0]);
 }
}
async function waitForTarget(read,proc,diagnoses,checkLaunch){
 const until=Date.now()+100000;
 let cdp=false,packagedPage=false;
 while(Date.now()<until){
  checkLaunch();
  if(proc.exitCode!==null||proc.signalCode!==null)throw Error('Native application exited before shell: '+String(proc.exitCode??proc.signalCode));
  try{
   const rows=await read();cdp=true;
   for(const row of rows)if(row.type==='page'){
    if(shippedPage(row.url))return row;
    if(String(row.url).includes('app.asar/'))packagedPage=true;
   }
  }catch{}
  await delay(280);
 }
 throw Error('Packaged Signal background page missing: '+JSON.stringify({cdp,packagedPage,diagnoses:[...diagnoses]}));
}
async function runSignalPanes(port,appPid){
 const script=path.join(__dirname,process.env.HAITUO_NATIVE_GATE==='paid-asr'?'paid-asr-native.cjs':process.env.HAITUO_NATIVE_GATE==='child-translation'?'child-translation-native.cjs':'signals-native.cjs');
 if(!fs.existsSync(script))throw Error('Packaged Signal pane gate missing');
 await new Promise((resolve,reject)=>{
  const p=cp.spawn(process.execPath,[script,'http://127.0.0.1:'+port],{stdio:['ignore','inherit','inherit'],env:{...process.env,HAITUO_GATE_HOST_PID:String(appPid)}});
  const timer=setTimeout(()=>{p.kill();reject(Error('Packaged Signal pane gate exceeded 6 minutes'))},360000);
  p.once('error',()=>{clearTimeout(timer);reject(Error('Packaged Signal pane gate could not launch'))});
  p.once('exit',(code)=>{clearTimeout(timer);if(code===0)resolve();else reject(Error('Packaged Signal pane gate failed'))});
 });
}
async function run(){
 const payload=path.join(root,'.build/core836-final/payload');
 const entry=process.argv[2]?path.resolve(process.argv[2]):path.join(payload,process.platform==='win32'?'海拓.exe':'海拓.app');
 const {binary,resources}=resolveRuntime(entry,process.platform);
 if(!fs.statSync(path.join(resources,'app.asar')).isFile())throw Error('Missing app.asar in extracted installer');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ht-169-core-')),diagnoses=new Set();
 let socket,proc;
 try{
  if(process.env.HAITUO_NATIVE_GATE==='signal'){
   const probe=cp.spawnSync(binary,['--user-data-dir='+tmp,'--caisheng-profile=signal-orphan-test'],{stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:20000});
   if(probe.error||probe.status!==0||!String(probe.stderr).includes('ignored detached Signal helper'))throw Error('Detached Signal launch did not exit cleanly before profile startup');
   console.log('Detached child startup: exited cleanly before selecting a Signal database');
  }
  // Port zero prevents accepting a stale successful process from another probe.
  proc=cp.spawn(binary,['--user-data-dir='+tmp,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--enable-logging=stderr'],{stdio:['ignore','pipe','pipe'],env:{...process.env,NODE_ENV:'production'}});
  let spawnError,announcedPort,activePort;
  proc.once('error',e=>{spawnError=e.code||'spawn failed'});
  for(const stream of [proc.stdout,proc.stderr]){let remainder='';stream.setEncoding('utf8');stream.on('data',chunk=>{
   const rows=(remainder+chunk).split(/\r?\n/);remainder=rows.pop().slice(-8192);for(const line of rows){classify(line,diagnoses);const m=/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(line);if(m)announcedPort=Number(m[1])}
  });stream.on('end',()=>classify(remainder,diagnoses))}
  const target=await waitForTarget(async()=>{
   const port=announcedPort||Number(fs.readFileSync(path.join(tmp,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0]);
   if(!Number.isInteger(port)||port<1||port>65535)throw Error('No active inspector');
   activePort=port;
   return (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1800)})).json();
  },proc,diagnoses,()=>{if(spawnError)throw Error('Native launch error: '+spawnError)});
  socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res,rej)=>{const timer=setTimeout(()=>rej(Error('CDP handshake timed out')),6000);socket.onopen=()=>{clearTimeout(timer);res()};socket.onerror=()=>{clearTimeout(timer);rej(Error('CDP handshake failed'))}});
  let id=0,waiting=new Map();
  socket.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.method==='Runtime.exceptionThrown')classify(m.params.exceptionDetails.exception?.description,diagnoses);if(waiting.has(m.id)){const cb=waiting.get(m.id);waiting.delete(m.id);cb(m)}};
  socket.send(JSON.stringify({id:++id,method:'Runtime.enable'}));
  async function evaluate(expression){const k=++id;let timer;try{return await new Promise((res,rej)=>{timer=setTimeout(()=>{waiting.delete(k);rej(Error('CDP read timed out'))},4000);waiting.set(k,v=>{if(v.result?.exceptionDetails||v.error)rej(Error('renderer evaluation failed'));else res(v.result?.result?.value)});socket.send(JSON.stringify({id:k,method:'Runtime.evaluate',params:{expression,returnByValue:true}}))})}finally{clearTimeout(timer)}}
  let state={};const deadline=Date.now()+55000;while(Date.now()<deadline){
   state=await evaluate("(()=>({ready:document.readyState,shell:!!document.querySelector('.CaishengPlatformShell'),rail:!!document.querySelector('button[data-caisheng-tab-workspace]'),native:!!document.querySelector('.CaishengPlatformShell__signal'),body:!!document.body?.innerText?.trim(),loading:!!document.querySelector('.app-loading-screen'),rootNodes:document.body?.childElementCount}))()");
   if(state.shell&&state.rail&&state.native&&state.body){
    const report={platform:process.platform,shippedAsar:true,...state};
    const file=path.join(root,'.build/core-port/native-boot.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');
    console.log('FULL_NATIVE_836_ORIGINAL_SHELL',JSON.stringify(report));
    // Both interaction checks run only on a disposable hosted runner. An ordinary
    // user's computer may already have linked profiles outside --user-data-dir.
    if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted')throw Error('Interaction gates require a disposable GitHub-hosted runner');
    if(!['signal','child-translation','paid-asr'].includes(process.env.HAITUO_NATIVE_GATE))await require('./shipped-whatsapp.cjs').run(evaluate,{temporaryProfile:true,activePort,appPid:proc.pid});
    // The second gate must observe this same product, not a substitute local UI.
    if(process.env.HAITUO_NATIVE_GATE!=='whatsapp')await runSignalPanes(activePort,proc.pid);
    return;
   }
   await delay(350);
  }
  throw Error('8.36 native root did not render original workspace: '+JSON.stringify(state));
 }catch(e){throw Error(e.message+' '+JSON.stringify([...diagnoses]))}
 finally{
  socket?.close();
  if(proc?.pid&&proc.exitCode===null){if(process.platform==='win32')cp.spawnSync('taskkill',['/PID',String(proc.pid),'/T','/F'],{stdio:'ignore',timeout:8000});else proc.kill()}
  try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:150})}catch{console.warn('Temporary synthetic profile cleanup deferred')}
 }
}
if(require.main===module)run().catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={shippedPage,classify,resolveRuntime};
