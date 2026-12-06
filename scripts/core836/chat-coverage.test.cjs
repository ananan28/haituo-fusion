const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const check=vm.runInNewContext(fs.readFileSync(require.resolve('./chat-coverage.cjs'),'utf8')+';htCopiedSentence');
const q='How are your legs feeling today?',s=q+" They aren't as painful as they were yesterday, are they?";
for(const [label,source,lang,result,expected] of [
 ['first sentence',s,'zh-CN',q+'不像昨天那么痛苦了，是吗？',true],
 ['last sentence',s,'zh','你今天感觉怎么样？They aren’t as painful as they were yesterday, are they?',true],
 ['copied unquoted imperative clause','Bring the blue folder tomorrow. I will call later.','zh','Bring the blue folder tomorrow. 我稍后打电话。',true],
 ['quoted imperative retained','Read “Bring the blue folder tomorrow”.','zh','请阅读“Bring the blue folder tomorrow”。',false],
 ['faithful complete',s,'zh','你的腿今天感觉怎么样？没有昨天那么疼了，对吗？',false],
 ['names','Is Microsoft Teams available today?','zh','Microsoft Teams 今天可以用吗？',false],
 ['quoted title','Please read “How I Met Your Mother”.','zh','请阅读“How I Met Your Mother”。',false],
 ['code and urls','Open https://example.com/help and run `how are you today`.','zh','打开 https://example.com/help，然后运行 `how are you today`。',false],
 ['send in English',s,'en',q+' See you.',false],
 ])test(label,()=>assert.equal(check(source,lang,result),expected));
const repair=vm.runInNewContext(fs.readFileSync(require.resolve('./chat-coverage.cjs'),'utf8')+';htRepairCopied');
test('repair only the short middle sentence and preserve translated context and named entities',async()=>{
 const req={text:'I spoke to Mark. Are you OK? Please reply when you can.',purpose:'chat',targetLanguage:'zh-CN'};
 const calls=[];assert.equal(await repair(req,'我和 Mark 说过了。Are you OK?有空请回复。',async v=>{calls.push(v.text);return {text:'你还好吗？'}}),'我和 Mark 说过了。你还好吗？有空请回复。');
 assert.deepEqual(calls,['Are you OK?']);
});
test('an echoed repair must fail, not overwrite the message with partial text',async()=>{
 await assert.rejects(repair({text:s,purpose:'chat',targetLanguage:'zh'},q+'不像昨天那么痛了。',async()=>({text:q})),/未翻译/);
});
test('a translated result makes no further provider call',async()=>{
 const v='今天你的腿感觉如何？没有昨天那么疼了，是吗？';assert.equal(await repair({text:s,purpose:'chat',targetLanguage:'zh'},v,()=>assert.fail()),v);
});
const invalid=vm.runInNewContext(fs.readFileSync(require.resolve('./chat-coverage.cjs'),'utf8')+';htInvalidLiteral',{htPolicy:require('../../src/app/js/haituo-literal.js')});
for(const [name,source,lang,out,want] of [
 ['do not translate a full echo twice','I will check tomorrow.','zh','I will check tomorrow.\n我明天查。',true],
 ['unrelated English not present in the source','Not today.','zh','今天不行。I hope this helps.',true],
 ['preserve quoted song title','Play "Here I Am".','zh','播放“Here I Am”。',false],
 ['preserve technical identifiers','Send A/B-42 to New York via FedEx.','zh','用 FedEx 把 A/B-42 寄到 New York。',false],
 ['unchanged percentage','不超过 0.5%','en','No more than 0.5%.',false],
 ['incorrect percentage','不超过 0.5%','en','No more than 5%.',true],
 ['no English ban on sending','明天能来吗？','en','Can you come tomorrow?',false]
])test(name,()=>assert.equal(invalid(source,lang,out),want));
test('WhatsApp bubble requests translate this message with bounded visible context and auto direction',async()=>{
 const src=fs.readFileSync('src/app/js/caisheng-webview-preload.js','utf8');
 const a=src.indexOf('async function translateMessage('),b=src.indexOf('function formatMessageParagraphs(',a);
 const nodes=[...Array(14)].map((_,i)=>({innerText:'  history '+i+'  '})).concat([{innerText:'   '},{innerText:''}]);
 const visible=nodes.slice(-10).map(n=>String(n.innerText).trim()).filter(Boolean);
 const sandbox=o=>vm.runInNewContext(src.slice(a,b)+';translateMessage',{settings:{chatTranslationProvider:'google-free',targetLanguage:'en-US'},recentMessageNodes:()=>o,ipcRenderer:{invoke:async(_,req)=>{requests.push(req);return {text:'我不一定会去。'}}}});
 const requests=[],run=sandbox(nodes);
 const cases=[[false,'google-free'],[true,'smart-retranslate']];
 for(const [force,provider] of cases)assert.equal(await run('I might not go.',force,'abc',false),'我不一定会去。');
 assert.equal(requests.length,2);
 for(const [i,[force,provider]] of cases.entries()){
  const r=requests[i];
  assert.equal(r.text,'I might not go.');assert.equal(r.targetLanguage,'zh-CN');assert.equal(r.provider,provider);
  assert.equal(r.forceRefresh,!!force);assert.equal(r.messageId,'abc');assert.equal(r.purpose,'chat');assert.equal(r.attachmentOnly,false);
  assert.deepEqual(r.context.split('\n'),visible,'the ten newest visible bubbles, blanks dropped');
 }
 await run('你好，今天怎么样？',false,'m2');
 assert.equal(requests.at(-1).targetLanguage,'en-US','a Chinese message is answered in the operator language');
 assert.equal(requests.at(-1).messageId,'m2');
 const huge=[{innerText:'x'.repeat(4000)},{innerText:'y'.repeat(4000)},{innerText:'你好'}];
 await sandbox(huge)('你好',false,'m3');
 assert.equal(requests.at(-1).context.length,6000);assert(requests.at(-1).context.endsWith('你好'));
});
test('Google long messages do not split a word or fuse the two translated sentences',async()=>{
 const {translateGoogle}=require('../../src/app/js/haituo-google.js');const input='x'.repeat(988)+'. '+ 'Percentages stay unchanged.',parts=[];
 const value=await translateGoogle(async u=>{parts.push(new URL(u).searchParams.get('q'));return [[[parts.length===1?'First.':'Second.']]]},{text:input,target:'en'});
 assert.equal(parts.join(''),input);assert.equal(parts[1].trim(),'Percentages stay unchanged.');assert.equal(value.trim().replace(/\s+/g,' '),'First. Second.');
});
test('Google free and Cloud keep purpose distinct from ownership; quoted or conditional clauses are not rewritten',async()=>{
 const p=require('../../src/app/js/haituo-literal.js'),{translateGoogle,translateGoogleBlocks}=require('../../src/app/js/haituo-google.js');
 const s='The deposit was for your house, not ours.',bad='押金是你的房子，不是我们的。',good=p.repair(s,'zh-CN',bad);
 assert.match(good,/用于你的房子/);assert.match(good,/用于我们的房子/);assert(!good.includes('买'));
 assert.equal(p.repair('If '+s,'zh-CN',bad),bad);
 assert.equal(await translateGoogle(async()=>[[[bad,s]]],{text:s}),good);
 assert.equal((await translateGoogleBlocks(async()=>({data:{translations:[{translatedText:bad}]}}),[{original:s}],{provider:'google-cloud',apiKey:'offline'}))[0].translation,good);
 await assert.rejects(translateGoogle(async()=>[[['今天','Today.']]],{text:'Today. Not tomorrow.'}),/不完整/);
 assert.equal(p.wrongAmount('Refund 12.50 USD, not 125 USD.','退还125美元，而非125美元。'),true);
 assert.equal(p.wrongAmount('Refund 12.50 USD.','退还12.5美元。'),false);
});
test('free Google 429 stops repeated requests during Retry-After',async()=>{
 const {translateGoogle}=require('../../src/app/js/haituo-google.js');let calls=0;
 const send=async()=>{calls++;const e=Error('limited');e.status=429;e.retryAfterMs=10000;throw e};
 for(const text of ['Hello','Another message'])await assert.rejects(translateGoogle(send,{text}),e=>e.status===429&&e.retryAfterMs>0);
 assert.equal(calls,1);
});
