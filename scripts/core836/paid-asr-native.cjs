'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {listing,connect,until,close}=require('./signals-native.cjs');
(async()=>{
 const [row]=await listing(),host=await connect(row),ctx=await until(()=>host.ownContext(),20000,'Host IPC unavailable');
 const config={};
 async function call(page,contextId,method,args){const r=await page.rpc('Runtime.evaluate',{contextId,expression:'(async()=>{try{return await window.SignalContext.'+method+'('+JSON.stringify(args)+')}catch(e){const m=String(e?.message||e);return {diagnostics:[...m.matchAll(/(?:HTTP[ :]*[1-5]\\d\\d|429|403|503|timeout|timed out|ENOTFOUND|ECONNRESET|ERR_[A-Z_]+|fetch failed|请求超时|请求失败|认证|速率|额度|整句未翻译|无关内容|近似匹配|未返回译文|未配置|服务拒绝|切换翻译服务|No handler registered|Signal account request failed|Invalid translation sender)/gi)].map(x=>x[0]).slice(0,12)}}})()',awaitPromise:true,returnByValue:true},80000);if(r.exceptionDetails)throw Error(method+' failed; see sanitized transport status');return r.result?.value}
 let failures=0;
 const phrases=require('./live-phrases.json');for(const provider of ['google-free']){
 const entry={enabled:true,provider,...(provider==='openai'?{endpoint:process.env.TEST_PROXY_ENDPOINT,model:'gpt-4.1-mini',apiKey:process.env.TEST_PROXY_TOKEN}:{})};
 const cfg={...config,inputTranslationProvider:provider,chatTranslationProvider:provider,translationPools:{primary:[entry],backup:[]}};
 assert.equal((await call(host,ctx,'caishengSetTranslationConfig',cfg)).ok,true);
 const ident='signal-paid-translation-'+(provider==='openai'?'ai':'free');assert(await host.selectChild(ident));const pages=new Map();
 const [pane,cx]=await until(async()=>{for(const row of await listing()){let v=pages.get(row.id);if(!v){v=await connect(row);pages.set(row.id,v)}const z=await v.childContext(ident);if(z)return [v,z]}},75000,'Missing target pane');
 for(const [i,[target,text]] of phrases.entries()){
  try{const got=await call(pane,cx,'caishengTranslate',{text,targetLanguage:target,purpose:target==='en'?'input':'chat',provider,localMessageRecord:true,messageId:'live-'+provider+'-'+i});
   console.log('LIVE_TEXT',JSON.stringify([provider,i,got.provider,got.text?.slice(0,480),got.diagnostics]));if(got.provider!==provider||!got.text)failures++
  }catch{console.log('LIVE_TEXT_ERROR',provider,i);failures++}
 }}
 assert.equal(failures,0,'Some requested real-service probes failed');
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(close);
