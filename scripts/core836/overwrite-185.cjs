'use strict';
// Disposable runners only. Install both releases into the same product directory; no uninstall between them.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict');
if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted')throw Error('Disposable native runner required');
const cwd=process.cwd(),root=fs.mkdtempSync(path.join(os.tmpdir(),'ht-inplace-')),mac=process.platform==='darwin',dest=path.join(root,'product');
const sleep=n=>new Promise(r=>setTimeout(r,n)),run=(cmd,args)=>cp.execFileSync(cmd,args,{stdio:'inherit',timeout:240000});
fs.mkdirSync(dest);const tokens=crypto.randomBytes(18).toString('hex');
const oldVersion=process.env.HAITUO_UPGRADE_FROM||'1.8.5',oldCommits={'1.8.5':'895e52437a9da85473129561215f3c1f583fb134','1.8.9':'7f13b8d0c8f7af604273aecdba018d92189bcbe5'};
assert(Object.hasOwn(oldCommits,oldVersion));let before,previousState;
function witness(stage){
 const data=mac?path.join(os.homedir(),'Library','Application Support'):process.env.APPDATA;
 const file=path.join(data,'Haituo','translation-settings.json');
 const raw=fs.existsSync(file)?fs.readFileSync(file):null;let sealed=false;
 try{sealed=JSON.parse(raw).haituoEncrypted===1}catch{}
 const states=['海拓','haituo','Signal'].map(n=>{try{const v=JSON.parse(fs.readFileSync(path.join(data,n,'Local State')));return v.os_crypt?.encrypted_key||'present-no-key'}catch{return null}});
 console.log(stage,{settingsExist:!!raw,encrypted:sealed,sameCiphertext:!!before&&!!raw&&raw.equals(before),localState:states.map((v,i)=>({exists:!!v,same:!!v&&v===previousState?.[i]}))});
 if(stage==='old-closed'){before=raw;previousState=states}
}
function macPid(exe){
 // Identify the installed executable by its open Mach-O file, not ps display text.
 // LaunchServices can canonicalize /var to /private/var or change argv[0].
 const file=fs.realpathSync(exe);
 const out=cp.spawnSync('/usr/sbin/lsof',['-nP','-a','-d','txt','-t',file],{encoding:'utf8',timeout:5000});
 const ids=[...new Set((out.stdout||'').split(/\s+/).filter(x=>/^[1-9]\d*$/.test(x)).map(Number))];
 if(ids.length===1)return ids[0];
 if(ids.length>1){
  const listener=cp.spawnSync('/usr/sbin/lsof',['-nP','-a','-p',ids.join(','),'-iTCP:19347','-sTCP:LISTEN','-t'],{encoding:'utf8',timeout:5000});
  const owners=[...new Set((listener.stdout||'').trim().split(/\s+/).map(Number).filter(x=>ids.includes(x)))];
  if(owners.length===1)return owners[0];
 }
 return null;
}
let oldDb;
function databaseIdentity(pid){
 const rows=(cp.spawnSync('/bin/ps',['-axo','pid=,ppid='],{encoding:'utf8'}).stdout||'').trim().split('\n').map(l=>l.trim().split(/\s+/).map(Number));
 const family=new Set([pid]);for(let n=0;n<=rows.length;n++){const size=family.size;for(const [child,parent] of rows)if(family.has(parent))family.add(child);if(size===family.size)break}
 const out=cp.spawnSync('/usr/sbin/lsof',['-a','-p',[...family].join(','),'-Fn'],{encoding:'utf8',timeout:5000});
 const names=(out.stdout||'').split('\n').filter(l=>l.startsWith('n/')&&l.endsWith('/sql/db.sqlite'));
 const keys=new Set(names.map(l=>{const st=fs.statSync(l.slice(1));assert(st.isFile()&&st.size>0);return st.dev+':'+st.ino}));
 return keys.size===1?[...keys][0]:null;
}
function diagnose(pid){
 if(!pid)return {running:false};
 // Classify stack symbols only; never publish the sample, paths, or arguments.
 const p=cp.spawnSync('/usr/bin/sample',[String(pid),'1','10','-file','/dev/stdout'],{encoding:'utf8',timeout:6000,maxBuffer:16*1024*1024});
 const sample=p.stdout||'';
 return {running:true,sampled:sample.includes('Call graph'),keychain:/SecKeychainFindGenericPassword|SecItemCopyMatching|SecKeychainItemCopyContent/.test(sample),modal:/runModalForWindow|runModalSession|NSAlert.*runModal/.test(sample)};
}
function compareInstalledIdentity(oldApp,newApp){
 function inspect(bundle){
  const result=cp.spawnSync('/usr/bin/codesign',['-d','--verbose=4','-r-',bundle],{encoding:'utf8',timeout:5000});
  assert.equal(result.status,0,'Cannot inspect installed signing identity');
  const info=(result.stdout||'')+'\n'+(result.stderr||'');
  const plist=cp.spawnSync('/usr/bin/plutil',['-convert','json','-o','-',path.join(bundle,'Contents/Info.plist')],{encoding:'utf8'});
  assert.equal(plist.status,0,'Cannot inspect installed bundle identity');
  return {adhoc:/^Signature=adhoc$/m.test(info),team:info.match(/^TeamIdentifier=(.*)$/m)?.[1],props:JSON.parse(plist.stdout)};
 }
 const old=inspect(oldApp),next=inspect(newApp);
 // Ask Security.framework for the effective requirement, including implicit ad-hoc ones.
 const program=`
import Foundation
import Security
func checked(_ s: OSStatus) { if s != errSecSuccess { fputs("Security.framework status "+String(s)+"\\n", stderr); exit(1) } }
let flags = SecCSFlags(rawValue: 0)
func inspectCode(_ path: String) -> (SecStaticCode, SecRequirement) {
 var code: SecStaticCode?
 checked(SecStaticCodeCreateWithPath(URL(fileURLWithPath:path) as CFURL,flags,&code))
 var requirement: SecRequirement?
 checked(SecCodeCopyDesignatedRequirement(code!,flags,&requirement))
 checked(SecStaticCodeCheckValidity(code!,flags,requirement!))
 return (code!,requirement!)
}
let old=inspectCode(CommandLine.arguments[1]), new=inspectCode(CommandLine.arguments[2])
let status=SecStaticCodeCheckValidity(new.0,flags,old.1)
if status != errSecCSReqFailed { checked(status) }
print(status == errSecSuccess ? "match" : "different")
`;
 const check=cp.spawnSync('/usr/bin/swift',['-',oldApp,newApp],{input:program,encoding:'utf8',timeout:90000});
 assert.equal(check.status,0,'Native signing requirement check failed: '+String(check.stderr||'').slice(-500));
 const comparison=check.stdout.trim();assert(['match','different'].includes(comparison),'Unreadable signing requirement result');
 console.log('Installed identity comparison',JSON.stringify({oldAdHoc:old.adhoc,newAdHoc:next.adhoc,teamEqual:old.team===next.team,newMeetsOldRequirement:comparison==='match',plistEqual:Object.fromEntries(['CFBundleIdentifier','CFBundleExecutable','CFBundleName','CFBundleDisplayName','CrProductDirName'].map(k=>[k,old.props[k]===next.props[k]]))}));
}
async function phase(dir,version,readOnly=false){
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'candidate.json'))),file=path.join(dir,meta.installer);
 assert.equal(meta.version,version);assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),meta.sha256);
 if(version===oldVersion)assert.equal(meta.commit,oldCommits[oldVersion]);
 else {assert.equal(meta.commit,process.env.GITHUB_SHA);assert.equal(meta.core,'8.39.3');assert.equal(meta.baseline,'acba10a49ebf7039f22a631a29417d5ff8862da8')}
 let exe;if(readOnly){exe=mac?require('./boot-smoke.cjs').resolveRuntime(path.join(dest,'海拓.app'),'darwin').binary:path.join(dest,'海拓.exe')}else if(mac){
  const mnt=fs.mkdtempSync(path.join(root,'mnt'));run('hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mnt,file]);
  const bundle=path.join(dest,'海拓.app');try{if(fs.existsSync(bundle))fs.renameSync(bundle,path.join(root,'previous.app'));run('ditto',[path.join(mnt,'海拓.app'),bundle])}finally{run('hdiutil',['detach',mnt])}
  if(version!==oldVersion)compareInstalledIdentity(path.join(root,'previous.app'),bundle);
  exe=require('./boot-smoke.cjs').resolveRuntime(bundle,'darwin').binary;
 }else{run(file,['/S','/D='+dest]);exe=path.join(dest,'海拓.exe')}
 witness(version+' prelaunch');console.log('Starting installed app',version,readOnly?'reopen':'first launch');const args=['--remote-debugging-address=127.0.0.1','--remote-debugging-port=19347'];
 // Launch the installed app as Finder does so normal macOS authorization UI is available.
 // -W waits for this instance. No authorization prompts are dismissed or approved here.
 const macLogs=mac?require('./upgrade-log-witness.cjs'):null;
 const launchLogs=macLogs?.baseline(['海拓','Haituo','haituo','Signal'].map(n=>path.join(os.homedir(),'Library','Application Support',n,'logs','main.log')).filter((v,i,a)=>a.findIndex(x=>x.toLowerCase()===v.toLowerCase())===i));
 const proc=mac?cp.spawn('/usr/bin/open',['-n','-W',path.join(dest,'海拓.app'),'--args',...args],{stdio:'ignore'}):cp.spawn(exe,args,{stdio:'ignore'});
 const signalProcess=sig=>{if(!mac)return proc.kill(sig);const pid=macPid(exe);if(pid)try{process.kill(pid,sig)}catch(e){if(e.code!=='ESRCH')throw e}};let done=false,primaryError=false,stage="wait-main-page";
 proc.once('exit',()=>done=true);
 try{
  const {listing,connect,until,close}=require('./signals-native.cjs');
  const page=await until(async()=>{try{return (await listing())[0]}catch{return null}},90000,'Installed app did not open');console.log('Main page ready',version);const client=await connect(page);
  stage="wait-preload";const ctx=await until(()=>client.ownContext(),45000,'Installed preload unavailable');
  const ev=async expr=>{const r=await client.rpc('Runtime.evaluate',{contextId:ctx,expression:expr,awaitPromise:true,returnByValue:true});assert.ok(!r.exceptionDetails,'Renderer call failed');return r.result.value};
  if(mac){
   stage="identify-installed-process";const pid=await until(()=>macPid(exe),10000,'Cannot identify the installed Mach-O process');
   stage="verify-open-database";const db=await until(()=>databaseIdentity(pid),15000,'Installed app did not open its encrypted profile database');
   if(!oldDb){assert(version===oldVersion&&!readOnly);oldDb=db}else assert.equal(db,oldDb,'Upgrade opened a different database file');
  }
  stage="write-or-read-settings";
  if(version===oldVersion&&!readOnly){
    assert.equal((await ev('window.SignalContext.caishengSetTranslationConfig('+JSON.stringify({chatFontSize:18,incomingBubbleLinked:false,incomingBubbleColor:'#124569',outgoingBubbleColor:'#652431',groqApiKey:tokens})+')')).ok,true);
    await ev('localStorage.setItem("ht-inplace-fixture","present")');
  }
  witness(version+' read');const view=await ev('window.SignalContext.caishengGetTranslationConfig()');assert.equal(view.chatFontSize,18);assert.equal(view.incomingBubbleColor,'#124569');assert.equal(view.outgoingBubbleColor,'#652431');assert.equal(view.groqApiKey,'__HAITUO_REDACTED__:groqApiKey');
  stage="check-persisted-session-marker";assert.equal(await ev('localStorage.getItem("ht-inplace-fixture")'),'present');stage="normal-quit";await ev("setTimeout(()=>window.IPC.shutdown(),25);true");close();
  for(let i=0;!done&&i<200;i++)await sleep(100);
  assert.ok(done,'Normal app Quit did not finish before update');
  witness(version===oldVersion?'old-closed':'new-closed');console.log(version,'installed in same directory: original settings and browser storage readable');
 }catch(err){primaryError=true;if(mac)console.error("Startup witness",JSON.stringify({...diagnose(macPid(exe)),launchLog:macLogs.snapshot(launchLogs)}));console.error('First upgrade failure:',version,readOnly?'reopen':'first launch',stage,err.code||err.name);throw err}finally{
  require('./signals-native.cjs').close();if(!done){if(mac)signalProcess('SIGTERM');else cp.spawnSync('taskkill',['/PID',String(proc.pid),'/T','/F'],{stdio:'ignore'});}
  for(let i=0;!done&&i<100;i++)await sleep(100);if(!done){signalProcess('SIGKILL');if(mac)proc.kill('SIGKILL');if(!primaryError)throw Error('Installed app did not exit');console.error('Cleanup also required a forced exit on the disposable runner')}
 }
}
(async()=>{await phase(path.join(cwd,'.build/old185'),oldVersion);await phase(path.join(cwd,'.build/old185'),oldVersion,true);await phase(path.join(cwd,'.build/core836-final'),'1.9.13');await phase(path.join(cwd,'.build/core836-final'),'1.9.13',true)})().catch(e=>{console.error(e.message);process.exitCode=1});
