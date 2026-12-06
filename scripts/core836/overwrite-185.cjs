'use strict';
// Disposable runners only. Install both releases into the same product directory; no uninstall between them.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict');
if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted')throw Error('Disposable native runner required');
const cwd=process.cwd(),root=fs.mkdtempSync(path.join(os.tmpdir(),'ht-inplace-')),mac=process.platform==='darwin',dest=path.join(root,'product');
const sleep=n=>new Promise(r=>setTimeout(r,n)),run=(cmd,args)=>cp.execFileSync(cmd,args,{stdio:'inherit',timeout:240000});
fs.mkdirSync(dest);const tokens=crypto.randomBytes(18).toString('hex');
async function phase(dir,version){
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'candidate.json'))),file=path.join(dir,meta.installer);
 assert.equal(meta.version,version);assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),meta.sha256);
 if(version==='1.8.5')assert.equal(meta.commit,'895e52437a9da85473129561215f3c1f583fb134');
 let exe;if(mac){
  const mnt=fs.mkdtempSync(path.join(root,'mnt'));run('hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mnt,file]);
  const bundle=path.join(dest,'海拓.app');try{if(fs.existsSync(bundle))fs.renameSync(bundle,path.join(root,'previous.app'));run('ditto',[path.join(mnt,'海拓.app'),bundle])}finally{run('hdiutil',['detach',mnt])}
  exe=require('./boot-smoke.cjs').resolveRuntime(bundle,'darwin').binary;
 }else{run(file,['/S','/D='+dest]);exe=path.join(dest,'海拓.exe')}
 const proc=cp.spawn(exe,['--remote-debugging-address=127.0.0.1','--remote-debugging-port=19347'],{stdio:'ignore'});let done=false;
 proc.once('exit',()=>done=true);
 try{
  const {listing,connect,until,close}=require('./signals-native.cjs');
  const page=await until(async()=>{try{return (await listing())[0]}catch{return null}},90000,'Installed app did not open');const client=await connect(page);
  const ctx=await until(()=>client.ownContext(),45000,'Installed preload unavailable');
  const ev=async expr=>{const r=await client.rpc('Runtime.evaluate',{contextId:ctx,expression:expr,awaitPromise:true,returnByValue:true});assert.ok(!r.exceptionDetails,'Renderer call failed');return r.result.value};
  if(version==='1.8.5'){
    assert.equal((await ev('window.SignalContext.caishengSetTranslationConfig('+JSON.stringify({chatFontSize:18,incomingBubbleLinked:false,incomingBubbleColor:'#124569',outgoingBubbleColor:'#652431',groqApiKey:tokens})+')')).ok,true);
    await ev('localStorage.setItem("ht-inplace-fixture","present")');
  }
  const view=await ev('window.SignalContext.caishengGetTranslationConfig()');assert.equal(view.chatFontSize,18);assert.equal(view.incomingBubbleColor,'#124569');assert.equal(view.outgoingBubbleColor,'#652431');assert.equal(view.groqApiKey,'__HAITUO_REDACTED__:groqApiKey');
  assert.equal(await ev('localStorage.getItem("ht-inplace-fixture")'),'present');close();console.log(version,'installed in same directory: original settings and browser storage readable');
 }finally{
  if(!done){if(mac)proc.kill('SIGTERM');else cp.spawnSync('taskkill',['/PID',String(proc.pid),'/T','/F'],{stdio:'ignore'});}
  for(let i=0;!done&&i<100;i++)await sleep(100);assert.ok(done,'Previous app still running');
 }
}
(async()=>{await phase(path.join(cwd,'.build/old185'),'1.8.5');await phase(path.join(cwd,'.build/core836-final'),'1.8.10')})().catch(e=>{console.error(e.message);process.exitCode=1});
