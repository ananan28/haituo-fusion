'use strict';
// Execution-level regression tests for audit batch 2, retargeted for the 1.7.5 injection layer:
//   TEXT-01 surrogate-safe chunking, TEXT-02 finish_reason=length,
//   TEXT-03 paragraph-preserving join, ROUTE-02 groq routing isolation,
//   ROUTE-03 profile dedup keeps models, CACHE-01 context/model-aware key.
// The preamble used to read src/app/bundles/main.js and slice the spliced Haituo region out of it by marker
// text. That bundle is publisher bytes again, so the same functions now come from the real ported module
// (src/app/js/haituo-translate-engine.js) and every assertion below runs against production code directly —
// no vm, no re-implementation. Assertions are unchanged except where noted at each one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const engine = require('../src/app/js/haituo-translate-engine.js');

// The splice reached the network through the bundle-local `Yp`; the ported module keeps it as a mutable seam on
// its own exports (internal call sites read them off that object), which is exactly what ctx.__setYp did.
const setYp = fn => { engine.Yp = fn; };
const withNetworkStub = () => {
  const original = engine.Yp;
  engine.Yp = async () => ({ choices: [{ finish_reason: 'stop', message: { content: 'net' } }] });
  return () => { engine.Yp = original; };
};

// POOL-04..07 and ROUTE-01 drove a fake translation-pools / cachedHaituoTranslate inside the vm sandbox. The
// engine reads both off its own exports, so those are the seams now; each helper returns a restore().
const stubPools = run => {
  let calls = 0;
  const original = engine.poolsModule;
  engine.poolsModule = () => ({ run: async (...args) => { calls += 1; return run(...args); } });
  return { get calls() { return calls; }, restore() { engine.poolsModule = original; } };
};
const stubCached = fn => {
  const original = engine.cachedHaituoTranslate;
  engine.cachedHaituoTranslate = fn;
  return () => { engine.cachedHaituoTranslate = original; };
};

test('ROUTE-01: explicit provider choice bypasses translation pools (strictProvider)', async () => {
  const pools = stubPools(async () => ({ text: `pools-result`, provider: `pool` }));
  const restoreCached = stubCached(async e => ({ text: `local:` + e.provider, provider: e.provider }));
  try {
    const result = await engine.haituoTranslateWithMode({ translationPools: [{ provider: 'openai' }], deepLApiKey: 'd-key' },
      { provider: 'deepl', strictProvider: true, purpose: 'input', text: 'hi' });
    assert.equal(pools.calls, 0, 'pools must not run when the request names a provider');
    assert.equal(JSON.parse(JSON.stringify(result)).text, 'local:deepl');
  } finally { restoreCached(); pools.restore(); }
});

test('ROUTE-01: requests without an explicit provider still use pools', async () => {
  const pools = stubPools(async () => ({ text: `pools-result`, provider: `pool` }));
  try {
    const result = await engine.haituoTranslateWithMode({ translationPools: [{ provider: 'openai' }], deepLApiKey: 'd-key' },
      { provider: 'auto', purpose: 'input', text: 'hi' });
    assert.equal(pools.calls, 1);
    assert.equal(JSON.parse(JSON.stringify(result)).text, 'pools-result');
  } finally { pools.restore(); }
});

test('TEXT-01: chunk boundaries never split an emoji surrogate pair', () => {
  const text = 'a'.repeat(9) + '\u{1F600}' + 'b'.repeat(9) + '\n\n' + 'c'.repeat(30);
  for (const size of [8, 9, 10, 11, 12, 15]) {
    const chunks = engine.haituoSplitTranslationText(text, size);
    assert.ok(chunks.length >= 2, `size ${size} should chunk`);
    for (const chunk of chunks) {
      assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(chunk.text),
        `lone surrogate in chunk at size ${size}: ${JSON.stringify(chunk.text)}`);
    }
    // gaps + texts reconstruct the source exactly
    const out = chunks.map((c, i) => c.text + (i < chunks.length - 1 ? c.gap : '')).join('');
    assert.equal(out, text.trim(), `reconstruction at size ${size}`);
  }
});

test('TEXT-03: join preserves blank-line paragraphs and single spaces', () => {
  const joined = engine.haituoJoinTranslatedChunks([{text:'第一段',gap:' '},{text:'第二段',gap:'\n\n'},{text:'third',gap:''}]);
  assert.equal(joined, '第一段 第二段\n\nthird');
});

test('TEXT-02: finish_reason=length is rejected, stop is accepted', async () => {
  const restore = withNetworkStub();
  try {
    setYp(async () => ({ choices: [{ finish_reason: 'length', message: { content: '被截断的译文' } }] }));
    await assert.rejects(
      () => engine.Xp({ text: 'hello', provider: 'openai', apiKey: 'k' }),
      /finish_reason=length/u);

    setYp(async () => ({ choices: [{ finish_reason: 'stop', message: { content: '完整译文' } }] }));
    const ok = await engine.Xp({ text: 'hello', provider: 'openai', apiKey: 'k' });
    assert.equal(JSON.parse(JSON.stringify(ok)).text, '完整译文');
  } finally { restore(); }
});

test('POOL-04: a dead pool falls through to the selected provider', async () => {
  const pools = stubPools(async () => { throw new Error(`主翻译和备用翻译均未成功：HTTP 402`); });
  const restoreCached = stubCached(async e => ({ text: `local:` + e.provider, provider: e.provider }));
  try {
    const result = await engine.haituoTranslateWithMode({ translationPools: [{ provider: 'deepseek', apiKey: 'bad' }], provider: 'google-cloud', apiKey: 'k', googleCloudApiKey: 'g' },
      { provider: 'google-cloud', purpose: 'chat', text: 'hi', targetLanguage: 'en' });
    assert.equal(pools.calls, 1, 'the pool is attempted first');
    assert.equal(JSON.parse(JSON.stringify(result)).text, 'local:google-cloud', 'the selected provider still serves the request');
    assert.equal(JSON.parse(JSON.stringify(result)).provider, 'google-cloud');
  } finally { restoreCached(); pools.restore(); }
});

test('POOL-05: when the pool and every fallback fail, the pool reason is included', async () => {
  const pools = stubPools(async () => { throw new Error(`主翻译和备用翻译均未成功：HTTP 402`); });
  const restoreCached = stubCached(async () => { throw new Error(`selected provider failed`); });
  try {
    await assert.rejects(
      () => engine.haituoTranslateWithMode({ translationPools: [{ provider: 'deepseek', apiKey: 'bad' }], provider: 'google-cloud', googleCloudApiKey: 'g' },
        { provider: 'google-cloud', purpose: 'chat', text: 'hi', targetLanguage: 'en' }),
      error => /翻译池：主翻译和备用翻译均未成功：HTTP 402/u.test(error.message)
        && /selected provider failed/u.test(error.message));
  } finally { restoreCached(); pools.restore(); }
});

test('POOL-06: AI re-translate falls back to the selected provider after the pool dies', async () => {
  const pools = stubPools(async () => { throw new Error(`主翻译和备用翻译均未成功：HTTP 402`); });
  const restoreCached = stubCached(async e => ({ text: `local:` + e.provider, provider: e.provider }));
  try {
    const result = await engine.haituoTranslateWithMode({ translationPools: [{ provider: 'deepseek', apiKey: 'bad' }], chatTranslationProvider: 'google-cloud', inputTranslationProvider: 'google-cloud', googleCloudApiKey: 'g' },
      { provider: 'smart-retranslate', purpose: 'chat', text: 'hi', targetLanguage: 'en', forceRefresh: true });
    assert.equal(pools.calls, 1, 'the pool is attempted first');
    assert.equal(JSON.parse(JSON.stringify(result)).text, 'local:google-cloud', 'the selected service must still work after a dead pool');
    assert.equal(JSON.parse(JSON.stringify(result)).provider, 'google-cloud');
  } finally { restoreCached(); pools.restore(); }
});

test('POOL-07: AI re-translate uses a configured DeepSeek key even when it is not the selected service', async () => {
  const pools = stubPools(async () => { throw new Error(`主翻译和备用翻译均未成功：HTTP 402`); });
  const restoreCached = stubCached(async e => {
    if ([`google-free`, `mymemory`].includes(e.provider)) throw new Error(`free blocked`);
    return { text: `local:` + e.provider, provider: e.provider };
  });
  try {
    const result = await engine.haituoTranslateWithMode({ translationPools: [{ provider: 'deepseek', apiKey: 'bad' }], chatTranslationProvider: 'google-free', deepseekApiKey: 'd-key' },
      { provider: 'smart-retranslate', purpose: 'chat', text: 'hi', targetLanguage: 'en', forceRefresh: true });
    assert.equal(JSON.parse(JSON.stringify(result)).text, 'local:deepseek', 'configured paid services join the fallback list');
  } finally { restoreCached(); pools.restore(); }
});

test('ROUTE-02: groq ignores generic endpoint/model and uses groq defaults', async () => {
  const restore = withNetworkStub();
  try {
    let seen = null;
    setYp(async (url, init) => { seen = { url, body: JSON.parse(init.body) }; return { choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }; });
    await engine.Xp({ text: 'hello', provider: 'groq', apiKey: 'g-key', endpoint: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' });
    assert.equal(seen.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(seen.body.model, 'openai/gpt-oss-120b');
  } finally { restore(); }
});

test('ROUTE-02: groq honors dedicated groqEndpoint/groqModel overrides', async () => {
  const restore = withNetworkStub();
  try {
    let seen = null;
    setYp(async (url, init) => { seen = { url, body: JSON.parse(init.body) }; return { choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }; });
    await engine.Xp({ text: 'hello', provider: 'groq', apiKey: 'g-key', groqEndpoint: 'https://grok.example.com/v1', groqModel: 'llama-x' });
    assert.equal(seen.url, 'https://grok.example.com/v1/chat/completions');
    assert.equal(seen.body.model, 'llama-x');
  } finally { restore(); }
});

test('ROUTE-03: profiles with same endpoint+key but different model are both kept', () => {
  const profiles = engine.haituoOpenAIProfiles({ openaiApiProfiles: [
    { apiKey: 'k', endpoint: 'https://api.example.com/v1', model: 'm1' },
    { apiKey: 'k', endpoint: 'https://api.example.com/v1', model: 'm2' }
  ] });
  assert.equal(JSON.parse(JSON.stringify(profiles)).length, 2);
});

test('CACHE-01: cache key changes with model and with context', () => {
  const keyOf = engine.haituoTranslationCacheKey;
  const base = { provider: 'openai', targetLanguage: 'zh-CN', text: '同样的一段话' };
  assert.notEqual(keyOf(base), keyOf({ ...base, model: 'gpt-4.1-mini' }), 'model must be in key');
  assert.notEqual(keyOf(base), keyOf({ ...base, context: ' Earlier chat context ' }), 'context must be in key');
  assert.equal(keyOf(base), keyOf({ ...base }), 'same inputs → same key');
});

test('customer chat and forced retranslation share the direct-translation policy on every AI route',async()=>{
 const restore=withNetworkStub(),sent=[];
 try{
 setYp(async(_url,init)=>{sent.push(JSON.parse(init.body));return{choices:[{finish_reason:'stop',message:{content:'忠实译文'}}]}});
 for(const provider of ['openai','deepseek','groq','qwen','glm'])for(const purpose of ['chat','input','backtranslation','voice','screenshot',undefined])for(const forceRefresh of [false,true]){
  const result=await engine.Xp({text:'ATM I am NOT sure rn 😂',purpose,targetLanguage:'zh-CN',provider,apiKey:'fixture',forceRefresh});assert.equal(result.text,'忠实译文');
 }
 assert.equal(sent.length,60);for(const body of sent){const prompt=body.messages[0].content;assert.match(prompt,/directly and faithfully/);assert.match(prompt,/otherwise retain the original abbreviation without guessing/);assert.match(prompt,/Do not embellish/);assert.doesNotMatch(prompt,/write natural conversational American English/);assert.equal(body.temperature,.1);assert.ok(body.messages[1].content.endsWith('ATM I am NOT sure rn 😂'));}
 }finally{restore()}
});
test('free customer-chat results are never changed by contractions or greeting rewrites',()=>{
 for(const purpose of ['chat','input','backtranslation','voice','screenshot',undefined])for(const lang of ['en','zh-CN','fr'])for(const text of ['I am not sure.','How are you doing today?','It is another day.','ATM rn','you are happy','  Keep these spaces.  '])assert.equal(engine.haituoNaturalizeFreeTranslation('今天过得怎么样',lang,text,purpose),text);
});
test('new translation requests cannot reuse the old colloquial API/shared-chat cache namespace',()=>{
 const key=engine.haituoTranslationCacheKey({text:'hello',purpose:'chat'});assert.ok(key.includes('literal-chat-v1'));assert.ok(!key.includes('free-ai-chat-v6'));
 // Was asserted against the bundle text; the shared-chat namespace lives in the ported key builder now.
 assert.match(engine.haituoSharedChatCacheKey({text:'hello',targetLanguage:'zh-CN'}),/literal-chat-message-v1/);
});

test('WhatsApp and Signal outgoing output helpers preserve provider text exactly',()=>{
 for(const [file,name,next] of [['src/app/js/caisheng-webview-preload.js','polishOutgoingEnglish','async function translateMessage(']]){
  const source=fs.readFileSync(path.join(__dirname,'..',file),'utf8'),start=source.indexOf('function '+name+'('),end=source.indexOf(next,start),ctx={};vm.createContext(ctx);vm.runInContext(source.slice(start,end),ctx);
  for(const original of ['又是美好的一天','今天怎么样'])for(const value of ['It is another day.','I am not sure. I will not go.','How are you doing today?','  Keep spaces  '])assert.equal(ctx[name](original,value),value);
 }
 // Re-expressed: the second entry sliced HaituoPolishOutgoingEnglish out of the retired renderer splice
 // (bundles/preload/main.js), which is publisher bytes again and holds no Haituo code. The same guarantee on
 // the injection layer is that nothing in src/app/js rewrites an outgoing translation into "natural" wording —
 // the only such helper that survives returns its input untouched, and no injected file carries a rewrite hook.
 const jsDir=path.join(__dirname,'..','src','app','js');
 assert.equal(engine.haituoNaturalizeFreeTranslation('原文','en','It is another day.','chat'),'It is another day.');
 for(const file of fs.readdirSync(jsDir)){
  if(!/\.(js|html)$/.test(file)||file==='caisheng-webview-preload.js')continue;
  const source=fs.readFileSync(path.join(jsDir,file),'utf8');
  // The identity naturalizer is the surviving form of the retired helper: it must stay a pass-through.
  if(/function\s+haituoNaturalizeFreeTranslation\s*\(/u.test(source)){
   assert.match(source,/function\s+haituoNaturalizeFreeTranslation\(source, targetLanguage, translated, purpose\)\s*\{\s*return translated;\s*\}/u,`${file} must keep the outgoing-text naturalizer an identity function`);
   continue;
  }
  assert.doesNotMatch(source,/function\s+\w*(?:Polish|Naturaliz)\w*\s*\(/u,`${file} must not reintroduce an outgoing-text rewriter`);
 }
});
test('all translation UI prompts and screenshot AI policy use faithful output',()=>{
 for(const file of ['src/app/js/caisheng-webview-preload.js','src/app/js/haituo-renderer.js'])assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),/自然口语|口语化|生成自然|AI 润色/);
 const source=fs.readFileSync(path.join(__dirname,'..','src','app','js','haituo-screenshot.js'),'utf8');assert.match(source,/translate directly and faithfully/);
});
