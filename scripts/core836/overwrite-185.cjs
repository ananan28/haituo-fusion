'use strict';
// Disposable runners only. Install both releases into the same product directory; no uninstall between them.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict');
if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted')throw Error('Disposable native runner required');
const cwd=process.cwd(),root=fs.mkdtempSync(path.join(os.tmpdir(),'ht-inplace-')),mac=process.platform==='darwin',dest=path.join(root,'product');
const sleep=n=>new Promise(r=>setTimeout(r,n)),run=(cmd,args)=>cp.execFileSync(cmd,args,{stdio:'inherit',timeout:240000});
fs.mkdirSync(dest);const tokens=crypto.randomBytes(18).toString('hex');
let before,previousState;
function witness(stage){
 const data=mac?path.join(os.homedir(),'Library','Application Support'):process.env.APPDATA;
 const file=path.join(data,'Haituo','translation-settings.json');
 const raw=fs.existsSync(file)?fs.readFileSync(file):null;let sealed=false;
 try{sealed=JSON.parse(raw).haituoEncrypted===1}catch{}
 const states=['海拓','haituo','Signal'].map(n=>{try{const v=JSON.parse(fs.readFileSync(path.join(data,n,'Local State')));return v.os_crypt?.encrypted_key||'present-no-key'}catch{return null}});
 console.log(stage,{settingsExist:!!raw,encrypted:sealed,sameCiphertext:!!before&&!!raw&&raw.equals(before),localState:states.map((v,i)=>({exists:!!v,same:!!v&&v===previousState?.[i]}))});
 if(stage==='old-closed'){before=raw;previousState=states}
}
async function phase(dir,version,readOnly=false){
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'candidate.json'))),file=path.join(dir,meta.installer);
 assert.equal(meta.version,version);assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),meta.sha256);
 if(version==='1.8.5')assert.equal(meta.commit,'895e52437a9da85473129561215f3c1f583fb134');
 let exe;if(readOnly){exe=mac?require('./boot-smoke.cjs').resolveRuntime(path.join(dest,'海拓.app'),'darwin').binary:path.join(dest,'海拓.exe')}else if(mac){
  const mnt=fs.mkdtempSync(path.join(root,'mnt'));run('hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mnt,file]);
  const bundle=path.join(dest,'海拓.app');try{if(fs.existsSync(bundle))fs.renameSync(bundle,path.join(root,'previous.app'));run('ditto',[path.join(mnt,'海拓.app'),bundle])}finally{run('hdiutil',['detach',mnt])}
  exe=require('./boot-smoke.cjs').resolveRuntime(bundle,'darwin').binary;
 }else{run(file,['/S','/D='+dest]);exe=path.join(dest,'海拓.exe')}
 witness(version+' prelaunch');console.log('Starting installed app',version,readOnly?'reopen':'first launch');const proc=cp.spawn(exe,['--remote-debugging-address=127.0.0.1','--remote-debugging-port=19347'],{stdio:'ignore'});let done=false;
 proc.once('exit',()=>done=true);
 try{
  const {listing,connect,until,close}=require('./signals-native.cjs');
  const page=await until(async()=>{try{return (await listing())[0]}catch{return null}},90000,'Installed app did not open');console.log('Main page ready',version);const client=await connect(page);
  const ctx=await until(()=>client.ownContext(),45000,'Installed preload unavailable');
  const ev=async expr=>{const r=await client.rpc('Runtime.evaluate',{contextId:ctx,expression:expr,awaitPromise:true,returnByValue:true});assert.ok(!r.exceptionDetails,'Renderer call failed');return r.result.value};
  if(version==='1.8.5'&&!readOnly){
    assert.equal((await ev('window.SignalContext.caishengSetTranslationConfig('+JSON.stringify({chatFontSize:18,incomingBubbleLinked:false,incomingBubbleColor:'#124569',outgoingBubbleColor:'#652431',groqApiKey:tokens})+')')).ok,true);
    await ev('localStorage.setItem("ht-inplace-fixture","present")');
  }
  witness(version+' read');const view=await ev('window.SignalContext.caishengGetTranslationConfig()');assert.equal(view.chatFontSize,18);assert.equal(view.incomingBubbleColor,'#124569');assert.equal(view.outgoingBubbleColor,'#652431');assert.equal(view.groqApiKey,'__HAITUO_REDACTED__:groqApiKey');
  assert.equal(await ev('localStorage.getItem("ht-inplace-fixture")'),'present');await ev("setTimeout(()=>window.IPC.shutdown(),25);true");close();
  for(let i=0;!done&&i<200;i++)await sleep(100);
  assert.ok(done,'Normal app Quit did not finish before update');
  witness(version==='1.8.5'?'old-closed':'new-closed');console.log(version,'installed in same directory: original settings and browser storage readable');
 }catch(err){
  console.log('Failed at:',err.message.replace(/[^A-Za-z0-9 .:-]/g,'').slice(0,110));
  if(mac&&!done){
    const out=path.join(root,'process-sample.txt');cp.spawnSync('sample',[String(proc.pid),'2','-file',out],{timeout:12000,stdio:'ignore'});
    if(fs.existsSync(out)){const trace=fs.readFileSync(out,'utf8');console.log('Startup stack categories',Object.fromEntries(['SecItemCopyMatching','SecKeychain','securityd','KeychainPassword','OSCrypt','safeStorage','NSAlert','sqlite3','DPSNextEvent','SecTrust'].map(k=>[k,trace.includes(k)])));fs.unlinkSync(out)}
    const evidence=path.join(os.homedir(),'Library/Application Support/海拓/logs');try{
     const logs=fs.readdirSync(evidence).filter(f=>f.endsWith('.log')).map(f=>fs.readFileSync(path.join(evidence,f),'utf8')).join('');
     console.log('Log categories only:',Object.fromEntries(['decryption failed','keychain','Database startup error','Failed to decrypt','DatabaseError','Failed to get key','Corrupt','Unable to'].map(t=>[t,logs.toLowerCase().includes(t.toLowerCase())])));
    }catch{}
  }throw err;
 }finally{
  require('./signals-native.cjs').close();if(!done){if(mac)proc.kill('SIGTERM');else cp.spawnSync('taskkill',['/PID',String(proc.pid),'/T','/F'],{stdio:'ignore'});}
  for(let i=0;!done&&i<100;i++)await sleep(100);if(!done){proc.kill('SIGKILL');throw Error('Installed app did not exit')}
 }
}
(async()=>{await phase(path.join(cwd,'.build/old185'),'1.8.5');await phase(path.join(cwd,'.build/old185'),'1.8.5',true);await phase(path.join(cwd,'.build/core836-final'),'1.8.10')})().catch(e=>{console.error(e.message);process.exitCode=1});
