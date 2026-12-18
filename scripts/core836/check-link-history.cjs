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
 steps=[null,null,archive];assert.equal(await run({}),archive);assert.equal(now,2000);
 calls=0;await assert.rejects(run({timeout:2500}),/timed out/);assert.equal(calls,3);
 steps=[Object.assign(Error('offline'),{code:503}),archive];assert.equal(await run({}),archive);
 steps=[Object.assign(Error('denied'),{code:403})];await assert.rejects(run({}),/denied/);
 for(const error of ['CONTINUE_WITHOUT_UPLOAD','RELINK_REQUESTED']){
  steps=[{error}];assert.equal((await run({})).error,error);
 }
 const controller=new AbortController();const pending=run({abortSignal:controller.signal});controller.abort();
 await assert.rejects(pending,{name:'AbortError'});
 const transport=env.bq;
 env.bq=()=>new Promise(()=>{});
 const keepAlive=setTimeout(()=>{throw Error('history poll stalled')},2000);
 try{await assert.rejects(run({timeout:35}),/timed out/)}finally{clearTimeout(keepAlive);env.bq=transport}
 steps=[archive];assert.equal(await run({}),archive);
 assert.ok(code.includes('new sJt')&&code.includes('iG.retryBackupImport()'));
 console.log('Signal history polling: ready, delay, deadline, retry, refusal, primary decisions, abort passed');
})().catch(err=>{console.error(err);process.exitCode=1});
