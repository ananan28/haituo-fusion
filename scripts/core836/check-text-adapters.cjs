'use strict';
// Run real provider adapters against deterministic offline HTTP response shapes. No paid service.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),{createRequire}=require('node:module');
(async()=>{const [file,dir]=process.argv.slice(2);
 const s=fs.readFileSync(file,'utf8');function slice(a,b){const x=s.indexOf(a),y=s.indexOf(b,x);assert(x>=0&&y>x);return s.slice(x,y)}
 const requireFrom=createRequire(path.resolve(dir+'/bundles/main.js'));let prov,expect,source,calls,mode;
 const json=async(u,o={})=>{calls++;const url=new URL(u);let q,t;const b=o.body?JSON.parse(o.body):null;
 if(prov==='google-free'){q=url.searchParams.get('q');t=url.searchParams.get('tl');assert.equal(t,expect);assert.equal(q,source);return [[[ans()]]]}
 if(prov==='google-cloud'){assert.equal(o.headers['X-Goog-Api-Key'],'offline');assert.equal(b.target,expect);assert.equal(b.q,source);return {data:{translations:[{translatedText:ans()}]}}}
 if(prov==='deepl'){assert.equal(o.headers.Authorization,'DeepL-Auth-Key offline');assert.equal(b.target_lang,expect==='en'?'EN-US':'ZH-HANS');assert.equal(b.text[0],source);return {translations:[{text:ans()}]}}
 if(prov==='mymemory'){assert.equal(url.searchParams.get('langpair'),expect==='en'?'zh-CN|en':'en|zh-CN');assert.equal(url.searchParams.get('q'),source);return {responseStatus:200,responseData:{translatedText:ans()}}}
 if(prov==='libre'){assert.equal(b.target,expect);assert.equal(b.q,source);return {translatedText:ans()}}
 if(prov==='microsoft'){assert.equal(url.searchParams.get('to'),expect);assert.equal(b[0].Text,source);return [{translations:[{text:ans()}]}]}
 assert.equal(o.headers.Authorization,'Bearer offline');assert(b.messages[0].content.includes('faithfully into '+expect));assert(b.messages[0].content.includes('Keep the scope of negation'));assert.equal(b.messages.length,2);assert.equal(b.messages[1].content,source);assert(!JSON.stringify(b.messages).includes('UNRELATED_HISTORY'));return {choices:[{finish_reason:mode==='truncate'?'length':'stop',message:{content:ans()}}]};
 };
 function ans(){if(mode==='day')return '你今天怎么样？';if(mode==='full')return "I’ll arrive at 5. I don't drive.";if(mode==='amount')return '退还125美元，而非125美元。';if(mode==='wrong-purpose')return '押金是你的房子，不是我们的。';if(mode==='invented')return '师父的意思我明白但是……';if(mode==='extra')return '我五点到。 I hope this helps.';return expect==='en'?'I will arrive at 5.':'我五点到。'}
 const local=vm.runInNewContext(slice('function htLiteralPolicy','const qp =')+slice('function haituoProviderEndpointValue','async function haituoTranslationFetch')+slice('function haituoSplitTranslationText','let Zp =')+';Xp',{URL,require:requireFrom,HaituoNetwork:requireFrom('../js/haituo-network.js'),Yp:json});
 for(prov of ['google-free','google-cloud','deepl','mymemory','libre','microsoft','openai','deepseek','groq','qwen','glm']){
 for(const purpose of ['input','chat']){expect=purpose==='input'?'en':'zh-CN';source=expect==='en'?'我五点到。':'I will arrive at 5.'; calls=0;mode='normal';const req={text:source,context:'UNRELATED_HISTORY',purpose,provider:prov,apiKey:'offline',googleCloudApiKey:'offline',endpoint:prov==='libre'?'https://fixture.invalid':undefined,targetLanguage:expect};
 const result=await local(req);assert.equal(result.text,ans());assert.equal(result.provider,prov);assert.equal(calls,1);
 const original=source;
 if(expect==='zh-CN'){mode='day';source='How was your day today?';assert.equal((await local({...req,text:source})).text,'你今天过得怎么样？')}
 else{mode='full';source='我五点到。我不开车。';assert.equal((await local({...req,text:source})).text,'I will arrive at 5. I do not drive.')}
 source=original;
 if(expect==='zh-CN'){mode='extra';await assert.rejects(local(req),/译文含无关内容/)}
 if(['openai','deepseek','groq','qwen','glm'].includes(prov)){mode='truncate';await assert.rejects(local(req),/截断/)}}
 expect='zh-CN';source='I understand what you’re saying.';mode='invented';
 const ack=await local({text:source,purpose:'chat',targetLanguage:expect,provider:prov,apiKey:'offline',googleCloudApiKey:'offline',endpoint:prov==='libre'?'https://fixture.invalid':undefined});
 assert.equal(ack.text,'我明白你的意思。');
 for(const [raw,bad] of [['The deposit was for your house, not ours.','wrong-purpose'],['Refund 12.50 USD, not 125 USD.','amount']]){
  source=raw;mode=bad;const req={text:raw,purpose:'chat',targetLanguage:'zh-CN',provider:prov,apiKey:'offline',googleCloudApiKey:'offline',endpoint:prov==='libre'?'https://fixture.invalid':undefined};
  if(mode==='amount')await assert.rejects(local(req),/数值不符/);else assert.match((await local(req)).text,/用于你的房子.*用于我们的房子/);
 }
 console.log(prov,'input zh->en + chat en->zh: OK (stubbed service)');}
})().catch(e=>{console.error(e);process.exitCode=1});
