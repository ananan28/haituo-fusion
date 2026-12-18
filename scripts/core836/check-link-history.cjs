'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync(process.argv[2],'utf8');
const a=code.indexOf('async function Fkn('),b=code.indexOf('async function Ikn(',a);
assert(a>0&&b>a);
let now=0,steps=[],calls=0;
const env={Date:{now:()=>now},AbortSignal,setTimeout:fnTimer,clearTimeout,
 t:{$n:1000,eo:()=>null},wMn:{or:()=>null},
 jG:async opts=>{
  assert.equal(opts.call,'transferArchive');assert.equal(opts.httpType,'GET');
  assert.match(opts.urlParameters,/^\?timeout=([1-9]|[12]\d|30)$/);
  assert.ok(opts.abortSignal);calls++;
  if(calls>20)throw Error('unbounded requests');
  const value=steps.shift();
  if(value instanceof Error)throw value;
  return value?{response:{status:200},data:value}:{response:{status:204}};
 }};
function fnTimer(fn,ms){now+=ms;return setTimeout(fn,0)}
const run=vm.runInNewContext('('+code.slice(a,b)+')',env);
(async()=>{
 const archive={cdn:2,key:'fixture'};
 // Execute the shipped private download method against simulated disk and CDN.
 const begin=code.indexOf('async#d({downloadPath'),end=code.indexOf('async#f(){if(window.ConversationController',begin);
 assert(begin>0&&end>begin);
 let bytes=0,imports=0,attempts=[],failure,interrupt=false;
 class NL extends Error{} class PL extends NL{} class DownloadFailed extends NL{}
 const disk=new Map([['password','fixture']]);
 const fixture={AbortController,PL,NL,sJt:DownloadFailed,nG:{error(){}},Tg:{},RDn:async()=>{},
  t:{Ra:Error,Ii:assert,La:()=>''},V:{get:k=>disk.get(k),put:(k,v)=>disk.set(k,v),remove:k=>disk.delete(k)},
  h:{stat:async()=>({size:bytes}),unlink:async()=>{}},f:{createWriteStream:(_,opts)=>opts},
  _:{pipeline:async(_,opts)=>{assert.equal(opts.start,bytes);assert.equal(opts.flags,'a');
    if(!bytes){bytes=100;throw Object.assign(Error(),{code:'ERR_STREAM_PREMATURE_CLOSE'})}
    bytes+=25}},
  setTimeout:cb=>setTimeout(()=>{if(interrupt)client.stop();cb()},0),clearTimeout};
 const Client=vm.runInNewContext('(class {#r;run(){return this.#d({downloadPath:"test",ephemeralBackupKey:{}})}stop(){this.#r.abort()}'+code.slice(begin,end)+'})',fixture);
 const client=new Client();
 client.importFromDisk=async()=>{imports++};
 client.api={getTransferArchive:async()=>archive,downloadEphemeral:async opts=>{
   attempts.push(opts.downloadOffset);assert.equal(opts.archive.key,archive.key);
   if(failure)throw Object.assign(Error(),{code:failure});
 }};
 assert.equal(await client.run(),true);assert.deepEqual(attempts,[0,100]);assert.equal(imports,1);
 failure=403;attempts=[];await assert.rejects(client.run(),DownloadFailed);assert.equal(attempts.length,1);
 failure=503;attempts=[];await assert.rejects(client.run(),DownloadFailed);assert.equal(attempts.length,4);
 interrupt=true;attempts=[];await assert.rejects(client.run(),PL);assert.equal(attempts.length,1);assert.equal(imports,1);

 steps=[null,null,archive];assert.equal(await run({}),archive);assert.equal(now,2000);
 calls=0;await assert.rejects(run({timeout:2500}),/timed out/);assert.equal(calls,3);
 steps=[Object.assign(Error('offline'),{code:503}),archive];assert.equal(await run({}),archive);
 steps=[Object.assign(Error('denied'),{code:403})];await assert.rejects(run({}),/denied/);
 for(const error of ['CONTINUE_WITHOUT_UPLOAD','RELINK_REQUESTED']){
  steps=[{error}];assert.equal((await run({})).error,error);
 }
 const controller=new AbortController();const pending=run({abortSignal:controller.signal});controller.abort();
 await assert.rejects(pending,{name:'AbortError'});
 const transport=env.jG;
 env.jG=()=>new Promise(()=>{});
 const keepAlive=setTimeout(()=>{throw Error('history poll stalled')},2000);
 try{await assert.rejects(run({timeout:35}),/timed out/)}finally{clearTimeout(keepAlive);env.jG=transport}
 steps=[archive];assert.equal(await run({}),archive);
 assert.ok(code.includes('new sJt')&&code.includes('iG.retryBackupImport()'));
 console.log('Signal history polling: ready, delay, deadline, retry, refusal, primary decisions, abort passed');
})().catch(err=>{console.error(err);process.exitCode=1});
