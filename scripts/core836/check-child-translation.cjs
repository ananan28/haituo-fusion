'use strict';
// Exercise the same captured Electron handler registry, authenticated parent IPC, child snapshot and
// legacy message lookup as the product, in a real subprocess. Only Electron APIs/network are doubles.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),Module=require('node:module'),{EventEmitter}=require('node:events');
if(!process.send){
 const {fork}=require('node:child_process'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ht-child-gate-'));
 const p=fork(__filename,[path.resolve(process.argv[2]),tmp,'--caisheng-profile=signal-gate'],{stdio:['ignore','inherit','inherit','ipc']});
 const timer=setTimeout(()=>{p.kill();process.exitCode=1},15000);
 const pending=new Map();let id=0,configVersion=2,configSnapshot;const confirmed=new Set();
 const ask=(channel,...args)=>new Promise((res,rej)=>{const n=++id;pending.set(n,m=>m.ok?res(m.value):rej(Error(m.reason||'Blocked channel')));p.send({type:'ht836:invoke',id:n,request:true,channel,args,configVersion,configSnapshot})});
 p.on('message',async m=>{if(m.type==='ht836:config-applied'){confirmed.add(m.version);return}if(m.type==='ht836:result'){pending.get(m.id)?.(m);pending.delete(m.id);return}if(m.type!=='fixture-ready')return;
 try{
  p.send({type:'haituo-global-settings-update',config:{__v:2,targetLanguage:'en',autoTranslateIncoming:true,chatTranslationProvider:'google-free',translationPools:{primary:[{provider:'google-free',enabled:true}],backup:[]}}});
  assert.equal((await ask('caisheng:get-translation-config')).targetLanguage,'en');
  for(const [idx,[source,target,translation]] of [['Beautiful','zh-CN','很美'],['Do you like growing plants?','zh-CN','你喜欢种植物吗？'],['你好','en','Hello']].entries()){
   const v=await ask('caisheng:translate',{text:source,messageId:'fixture-'+idx,targetLanguage:target,purpose:idx===2?'input':'chat',localMessageRecord:true,provider:'google-free'});
   assert.equal(v.text,translation);
  }
  // One backend missed the settings push. Refuse stale auth before any network
  // request, then replay the trusted snapshot on a normal message invocation.
  configVersion=3;
  const payload={text:'Uncached incoming fixture',targetLanguage:'zh-CN',messageId:'auth-repair',purpose:'chat',localMessageRecord:true,provider:'google-free',endpoint:'https://outdated.invalid',apiKey:'stale-fixture',model:'stale'};
  await assert.rejects(ask('caisheng:translate',payload),e=>e.message==='SYNC');
  configSnapshot={__v:3,chatTranslationProvider:'openai',apiKey:'paid-fixture',endpoint:'https://paid.example.invalid/v1',model:'current-fixture'};
  const corrected=await ask('caisheng:translate',payload);
  assert.equal(corrected.text,'已恢复');assert.equal(corrected.provider,'openai');assert(confirmed.has(3));
  configSnapshot=undefined;
  p.send({type:'haituo-global-settings-update',config:{__v:2,chatTranslationProvider:'google-free'}});
  const second=await ask('caisheng:translate',{...payload,text:'Different uncached chat',messageId:'auth-repair-2'});
  assert.equal(second.text,'已恢复');assert.equal(second.provider,'openai');
  assert.equal(typeof(await ask('caisheng:get-translation-shortcut')),'string');
  for(const [fixture,expected] of [['401','AUTH401'],['403','AUTH403'],['aggregate','AUTH']]){
   await assert.rejects(ask('caisheng:translate',{simulateError:fixture}),e=>e.message===expected);
  }
  console.log('Child IPC PASS: isolated backend, settings, both reported English messages, outgoing English and shortcut settings; simulated provider.');
 }catch(e){console.error(e.message);process.exitCode=1}finally{p.disconnect()}
 });
 p.on('exit',code=>{clearTimeout(timer);if(code!==0)process.exitCode=1;fs.rmSync(tmp,{recursive:true,force:true})});
}else{
 const [factory,tmp]=process.argv.slice(2),ipc=new EventEmitter(),wc={mainFrame:{url:'about:blank'},session:{},send(){},isDestroyed:()=>false};
 ipc.handle=()=>{};ipc.removeHandler=()=>{};const registry=require('../../src/app/js/haituo-inprocess-ipc.js').capture(ipc);
 const E={app:Object.assign(new EventEmitter(),{getPath:()=>tmp,isReady:()=>true,setActivationPolicy:value=>assert.equal(value,'accessory'),whenReady:()=>Promise.resolve(),exit:code=>process.exit(code)}),ipcMain:ipc,webContents:{getAllWebContents:()=>[wc]},nativeTheme:{},safeStorage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()},session:{fromPartition(){return {fetch:async(url,init)=>{
 const u=new URL(url);if(u.hostname==='paid.example.invalid'){
 assert.equal(u.pathname,'/v1/chat/completions');assert.equal(new Headers(init.headers).get('Authorization'),'Bearer paid-fixture');
 assert.equal(JSON.parse(init.body).model,'current-fixture');
 return new Response(JSON.stringify({choices:[{message:{content:'已恢复'}}]}));
 }
 const p=u.searchParams;
 const msg={'Beautiful':['zh-CN','很美'],'Do you like growing plants?':['zh-CN','你喜欢种植物吗？'],'你好':['en','Hello']}[p.get('q')];assert(msg);assert.equal(p.get('tl'),msg[0]);return new Response(JSON.stringify([[[msg[1]]]]),{status:200})}}}}};
 const account=require('./signal-accounts.cjs')(E,{getRoot:()=>({webContents:wc}),getEntry:()=> 'file:///fixture/background.html',closeDB:async()=>{},dispatch:(ch,args,ev)=>{
  const s=args[0]?.simulateError;
  if(s==='401')throw Object.assign(Error('private test detail'),{status:401});
  if(s==='403')throw Error('HTTP 403: private test detail');
  if(s==='aggregate')throw Error('HTTP 401; HTTP 403');
  return registry.dispatch(ch,args,ev);
 }},()=>({}));
 const filename=path.resolve(__dirname,'../../src/app/bundles/__gate.cjs'),boot=new Module(filename,module);boot.filename=filename;boot.paths=Module._nodeModulePaths(path.dirname(filename));boot._compile(fs.readFileSync(factory,'utf8'),filename);
 boot.exports({electron:E,log:console,profile:'signal-gate',workspaceForSession:()=>undefined,setTheme:()=>{},accounts:account});
 process.send({type:'fixture-ready'});
}
