'use strict';
// Launch via boot-smoke only. No account, real provider or persistent user data.
const assert=require('node:assert/strict'),http=require('node:http');
if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted')throw Error('Disposable runner required');
const {listing,connect,until,close}=require('./signals-native.cjs');
const phrases=new Map([['Beautiful',['zh-CN','很美']],['Do you like growing plants?',['zh-CN','你喜欢种植物吗？']],['你好',['en','Hello']]]);
let asrCalls=0,calls=[],expectedCredential='fixture-initial';
const server=http.createServer(async(req,res)=>{try{
 if(req.url==='/audio/transcriptions'&&req.method==='POST'){
  assert.equal(req.headers.authorization,'Bearer local-voice-fixture');
  const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>65536)throw Error();chunks.push(c)}
  const body=Buffer.concat(chunks);assert(body.includes(Buffer.from('VOICE-BYTE-FIXTURE')));assert(body.includes(Buffer.from('name="model"')));
  asrCalls++;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({text:'local voice transcript'}));return
 }
 if(req.url!=='/translate'||req.method!=='POST')throw Error();
 let b='';for await(const chunk of req){b+=chunk;if(b.length>8192)throw Error()}
 const {q,target,api_key}=JSON.parse(b);if(api_key!==expectedCredential){res.writeHead(401);res.end();return}const item=phrases.get(q);assert(item&&item[0]===target);
 calls.push(q);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({translatedText:item[1]}));
 }catch{res.writeHead(400);res.end()}});
async function evaluate(page,contextId,expression,stage){const r=await page.rpc('Runtime.evaluate',{contextId,expression,awaitPromise:true,returnByValue:true},45000);if(r.exceptionDetails)throw Error('Failed at '+stage);return r.result?.value}
(async()=>{
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
 const url='http://127.0.0.1:'+server.address().port;
 const [initial]=await listing(),main=await connect(initial),ctx=await until(()=>main.ownContext(),15000,'Main renderer context missing');
 const config={voiceTranscriptionProvider:'openai',openaiVoiceApiKey:'local-voice-fixture',openaiVoiceEndpoint:url,openaiVoiceModel:'voice-fixture',chatFontSize:6,translationPools:{primary:[{provider:'libre',endpoint:url,apiKey:expectedCredential,enabled:true}],backup:[]},chatTranslationProvider:'libre',inputTranslationProvider:'libre',autoTranslateIncoming:true,backTranslationEnabled:true,targetLanguage:'en'};
 const cfg=await evaluate(main,ctx,'window.SignalContext.caishengSetTranslationConfig('+JSON.stringify(config)+')','saving test-only provider');assert.equal(cfg?.ok,true);
 const id='signal-translation-fixture';assert.equal(await main.selectChild(id),true);const pages=new Map();
 const [child,childCtx]=await until(async()=>{for(const row of await listing()){if(row.id===initial.id)continue;let p=pages.get(row.id);if(!p){p=await connect(row);pages.set(row.id,p)}const c=await p.childContext(id);if(c)return [p,c]}},75000,'Child context missing');
 const seeded=await evaluate(child,childCtx,'window.SignalContext.caishengGetTranslationConfig()','reading child settings');assert.equal(seeded.translationPools.primary[0].endpoint,url);assert.equal(seeded.chatFontSize,6);
 for(const [i,[source,[target,expected]]] of [...phrases].entries()){
  const payload={text:source,targetLanguage:target,purpose:i===2?'input':'chat',localMessageRecord:true,messageId:'fixture-'+i,provider:'libre'};
  const got=await evaluate(child,childCtx,'window.SignalContext.caishengTranslate('+JSON.stringify(payload)+')','translation '+i);assert.equal(got?.text,expected);
 }
 assert.deepEqual(calls,[...phrases.keys()]);const secondId='signal-translation-fixture-two';
 assert.equal(await main.selectChild(secondId),true);
 const [second,ctx2]=await until(async()=>{for(const row of await listing()){if(row.id===initial.id)continue;let p=pages.get(row.id);if(!p){p=await connect(row);pages.set(row.id,p)}const c=await p.childContext(secondId);if(c)return [p,c]}},75000,'Second child context missing');
 expectedCredential='fixture-rotated';config.translationPools.primary[0].apiKey=expectedCredential;
 assert.equal((await evaluate(main,ctx,'window.SignalContext.caishengSetTranslationConfig('+JSON.stringify(config)+')','rotating fixture credential')).ok,true);
 for(const [i,[p,c]] of [[child,childCtx],[second,ctx2]].entries()){
  const source='Fresh text in account '+i;phrases.set(source,['zh-CN','测试成功']);
  const payload={text:source,messageId:'after-rotation-'+i,purpose:'chat',localMessageRecord:true,targetLanguage:'zh-CN',provider:'obsolete-provider'};
  const result=await evaluate(p,c,'window.SignalContext.caishengTranslate('+JSON.stringify(payload)+')','fresh translation after rotation');
  assert.equal(result.text,'测试成功');assert.equal(result.provider,'libre');
 }
 const audio={bytes:[...Buffer.from('VOICE-BYTE-FIXTURE')],mimeType:'audio/ogg',fileName:'sample.ogg'};
 for(const [p,c,expected] of [[child,childCtx,false],[child,childCtx,true],[second,ctx2,false]]){
  const v=await evaluate(p,c,'window.SignalContext.caishengTranscribeAudio('+JSON.stringify(audio)+')','authenticated pane transcription');
  assert.equal(v.text,'local voice transcript');assert.equal(v.cached,expected)
 }
 assert.equal(asrCalls,2);console.log('Installed application: 2 child panes -> loopback transcription, independent cache; paid service NOT exercised');
 assert.deepEqual(calls,[...phrases.keys()]);console.log('PASS: both embedded accounts used the rotated credential on uncached text.');
 console.log('PASS packaged Electron: selected embedded Signal child, settings, 2 English -> Chinese messages and Chinese -> English input, three loopback provider calls. Real accounts untested.');
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>{close();server.closeAllConnections();server.close()});
