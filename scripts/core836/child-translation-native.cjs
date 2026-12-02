'use strict';
// Launch via boot-smoke only. No account, real provider or persistent user data.
const assert=require('node:assert/strict'),http=require('node:http');
if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted')throw Error('Disposable runner required');
const {listing,connect,until,close}=require('./signals-native.cjs');
const phrases=new Map([['Beautiful',['zh-CN','很美']],['Do you like growing plants?',['zh-CN','你喜欢种植物吗？']],['你好',['en','Hello']]]);
let calls=[];
const server=http.createServer(async(req,res)=>{try{
 if(req.url!=='/translate'||req.method!=='POST')throw Error();
 let b='';for await(const chunk of req){b+=chunk;if(b.length>8192)throw Error()}
 const {q,target}=JSON.parse(b),item=phrases.get(q);assert(item&&item[0]===target);
 calls.push(q);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({translatedText:item[1]}));
 }catch{res.writeHead(400);res.end()}});
async function evaluate(page,contextId,expression,stage){const r=await page.rpc('Runtime.evaluate',{contextId,expression,awaitPromise:true,returnByValue:true},45000);if(r.exceptionDetails)throw Error('Failed at '+stage);return r.result?.value}
(async()=>{
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
 const url='http://127.0.0.1:'+server.address().port;
 const [initial]=await listing(),main=await connect(initial),ctx=await until(()=>main.ownContext(),15000,'Main renderer context missing');
 const config={chatFontSize:6,translationPools:{primary:[{provider:'libre',endpoint:url,enabled:true}],backup:[]},chatTranslationProvider:'libre',inputTranslationProvider:'libre',autoTranslateIncoming:true,backTranslationEnabled:true,targetLanguage:'en'};
 const cfg=await evaluate(main,ctx,'window.SignalContext.caishengSetTranslationConfig('+JSON.stringify(config)+')','saving test-only provider');assert.equal(cfg?.ok,true);
 const id='signal-translation-fixture';assert.equal(await main.selectChild(id),true);const pages=new Map();
 const [child,childCtx]=await until(async()=>{for(const row of await listing()){if(row.id===initial.id)continue;let p=pages.get(row.id);if(!p){p=await connect(row);pages.set(row.id,p)}const c=await p.childContext(id);if(c)return [p,c]}},75000,'Child context missing');
 const seeded=await evaluate(child,childCtx,'window.SignalContext.caishengGetTranslationConfig()','reading child settings');assert.equal(seeded.translationPools.primary[0].endpoint,url);assert.equal(seeded.chatFontSize,6);
 for(const [i,[source,[target,expected]]] of [...phrases].entries()){
  const payload={text:source,targetLanguage:target,purpose:i===2?'input':'chat',localMessageRecord:true,messageId:'fixture-'+i,provider:'libre'};
  const got=await evaluate(child,childCtx,'window.SignalContext.caishengTranslate('+JSON.stringify(payload)+')','translation '+i);assert.equal(got?.text,expected);
 }
 assert.deepEqual(calls,[...phrases.keys()]);console.log('PASS packaged Electron: selected embedded Signal child, settings, 2 English -> Chinese messages and Chinese -> English input, three loopback provider calls. Real accounts untested.');
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>{close();server.closeAllConnections();server.close()});
