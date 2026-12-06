'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {listing,connect,until,close}=require('./signals-native.cjs');
(async()=>{
 const [row]=await listing(),host=await connect(row),ctx=await until(()=>host.ownContext(),20000,'Host IPC unavailable');
 const config={voiceTranscriptionProvider:'openai',openaiVoiceApiKey:process.env.TEST_PROXY_TOKEN,openaiVoiceEndpoint:process.env.TEST_PROXY_ENDPOINT,openaiVoiceModel:'whisper-1'};
 async function call(page,contextId,method,args){const r=await page.rpc('Runtime.evaluate',{contextId,expression:'window.SignalContext.'+method+'('+JSON.stringify(args)+')',awaitPromise:true,returnByValue:true},80000);if(r.exceptionDetails)throw Error(method+' failed; see sanitized transport status');return r.result?.value}
 assert.equal((await call(host,ctx,'caishengSetTranslationConfig',config)).ok,true);
 const id='signal-paid-synthetic';assert(await host.selectChild(id));const opened=new Map();
 const [child,c]=await until(async()=>{for(const pg of await listing()){if(pg.id===row.id)continue;let v=opened.get(pg.id);if(!v){v=await connect(pg);opened.set(pg.id,v)}const cx=await v.childContext(id);if(cx)return [v,cx]}},80000,'Child not ready');
 const audio={bytes:[...fs.readFileSync(path.join(__dirname,'voice-fixture.wav'))],mimeType:'audio/wav',fileName:'test.wav'};
 const result=await call(child,c,'caishengTranscribeAudio',audio);assert.equal(result.cached,false);
 const norm=s=>s.toLowerCase().replace(/[.,!?]/g,'').replace(/\b7\b/g,'seven').replace(/\s+/g,' ').trim();
 const expected='The blue train arrives on Monday. I did not cancel the meeting. Please bring seven green apples.';
 assert.equal(norm(result.text),norm(expected));console.log('VERIFIED_OPENAI_TRANSCRIPT',JSON.stringify(result.text));
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(close);
