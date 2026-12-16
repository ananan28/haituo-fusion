'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../src/app/js/haituo-translation-pools.js');
const deepseek=i=>({provider:'deepseek',apiKey:'fixture-'+i,model:'deepseek-chat'});
const open={provider:'openai',model:'gpt-test',apiKey:'open-fixture'};
const free={provider:'google-free'};
const cloud={provider:'google-cloud',apiKey:'cloud-fixture'};
const request=i=>({purpose:'chat',messageId:'m'+i,text:'Text '+i,targetLanguage:i%2?'en':'zh-CN',messageScope:'workspace-'+(i%5)});
test('3000 out-of-order history replies stay paired while every enabled model works',async()=>{
 const primary=[1,2,3,4].map(deepseek);
 const pools={primary:[...primary,open,free,deepseek(1),{...deepseek(9),enabled:false}],backup:[cloud]};
 const busy=new Map(),count=new Map(),finished=[],first=[];
 let active=0,peak=0,next=0;
 const translate=async req=>{
  const id=req.apiKey||req.provider;
  if(first.length<11)first.push(id);
  busy.set(id,(busy.get(id)||0)+1);
  assert(busy.get(id)<=(id.startsWith('fixture-')?2:1));
  count.set(id,1+(count.get(id)||0));peak=Math.max(peak,++active);
  const n=Number(req.messageId.slice(1));
  for(let i=0;i<1+(n%3);i++)await new Promise(r=>setImmediate(r));
  active--;busy.set(id,busy.get(id)-1);finished.push(n);
  return {text:[req.messageScope,req.messageId,req.targetLanguage,req.text].join('/')};
 };
 const worker=async()=>{while(next<3000){
  const r=request(next++);const result=await run(pools,r,translate);
  assert.equal(result.text,[r.messageScope,r.messageId,r.targetLanguage,r.text].join('/'));
 }};
 await Promise.all(Array.from({length:12},worker));
 assert.equal(peak,11);assert.equal(count.size,7);assert.equal(finished.length,3000);
 assert.deepEqual(first.slice(0,4),primary.map(x=>x.apiKey));
 assert.equal(new Set(first).size,7);
 assert(finished.some((v,i)=>v!==i));
 for(const entry of primary)assert(count.get(entry.apiKey)>count.get('open-fixture'));
 console.log('Mock distribution',Object.fromEntries(count));
});
test('single preferred entry shares with alternatives; normal input remains on the original route',async()=>{
 const pools={primary:[deepseek(1),open,free,cloud]};
 const send=async req=>{await new Promise(r=>setImmediate(r));return {text:req.apiKey||req.provider}};
 const jobs=[0,1,2,3].map(i=>run(pools,request(i),send));
 assert.equal((await run(pools,{...request(6),purpose:'input'},send)).text,'fixture-1');
 const ids=(await Promise.all(jobs)).map(r=>r.text);
 assert.equal(ids[0],'fixture-1');
 assert.deepEqual(ids.sort(),['fixture-1','open-fixture','google-free','cloud-fixture'].sort());
});
test('failed entry releases capacity and reroutes only its own message',async()=>{
 const seen=[];
 const result=await run({primary:[deepseek(42),open]},request(123),async req=>{
  seen.push(req.messageId);if(req.apiKey==='fixture-42')throw Object.assign(Error('limit'),{status:429});
  return {text:req.text};
 });
 assert.deepEqual(seen,['m123','m123']);assert.equal(result.text,'Text 123');
});

test('moving OpenAI to the first enabled primary switches the weight by model, not brand',async()=>{
 const second={...open,apiKey:'open-b'},other={...open,apiKey:'open-different',model:'different'};
 const pools={primary:[{...deepseek(3),enabled:false},open,deepseek(1),other,second]};
 const send=async req=>{await new Promise(r=>setImmediate(r));return {text:req.apiKey}};
 const results=await Promise.all(Array.from({length:6},(_,i)=>run(pools,request(i),send)));
 const ids=results.map(r=>r.text);
 assert.deepEqual(ids.slice(0,2).sort(),['open-b','open-fixture']);
 assert.deepEqual(ids.sort(),['open-b','open-b','open-fixture','open-fixture','fixture-1','open-different'].sort());
 pools.primary=[deepseek(1),open,other,second];
 assert.equal((await run(pools,request(33),send)).text,'fixture-1');
});
