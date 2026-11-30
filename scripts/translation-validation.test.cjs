'use strict';
// Retargeted for the 1.7.5 injection layer: the preamble used to slice haituoLongMessageComplete /
// haituoTranslateLongMessage / haituoRememberChatTranslation out of src/app/bundles/main.js and run the text in
// a vm. Those functions now live in src/app/js/haituo-translate-engine.js, so the real module is required and
// the assertions below are unchanged (see the note on the last one).
const {test}=require('node:test'),assert=require('node:assert/strict');
const engine=require('../src/app/js/haituo-translate-engine.js');

// harness(provider) used to hand the vm a fake haituoTranslateWithMode; the ported module reads its own
// binding, so the seam is the export itself and it is restored after each test.
function harness(provider){
  const original=engine.haituoTranslateWithMode;
  engine.haituoTranslateWithMode=provider||original;
  current={restore(){engine.haituoTranslateWithMode=original}};
  return engine;
}
let current=null;
const finish=()=>{if(current)current.restore(),current=null};

test('original sample without digits allows merged lines',()=>{const ctx=harness();try{assert.equal(ctx.haituoLongMessageComplete('not trying\nTo get into a choose them or me.\nI am on your team','我不想让你做选择，我站在你这边。'),true);}finally{finish()}});
test('number spelling and fullwidth digits do not reject valid text',()=>{const ctx=harness();try{assert.equal(ctx.haituoLongMessageComplete('wait 10 minutes','等十分钟'),true);assert.equal(ctx.haituoTranslationNumberWarning('amount １２３','金额123'),false);}finally{finish()}});
test('8 wrapped lines use one request when response merges lines',async()=>{let calls=0;const ctx=harness(async()=>{calls++;return{text:'完整译文，允许自然合并换行。'}});try{const out=await ctx.haituoTranslateLongMessage({}, {text:Array(8).fill('a wrapped sentence').join('\n')});assert.equal(calls,1);assert.equal(out.text,'完整译文，允许自然合并换行。');}finally{finish()}});
test('numeric mismatch preserves text but skips shared cache',async()=>{const ctx=harness(async()=>({text:'等十分钟'}));try{const out=await ctx.haituoTranslateLongMessage({}, {text:'wait 10 minutes'});assert.equal(out.text,'等十分钟');assert.equal(out.warning,'number-format-review');assert.equal(out.skipSharedCache,true);}finally{finish()}});
test('empty response retries and reports empty result accurately',async()=>{let calls=0;const ctx=harness(async()=>{calls++;return{text:'  '}});try{await assert.rejects(ctx.haituoTranslateLongMessage({}, {text:'hello'}),/空白译文/);assert.equal(calls,2);}finally{finish()}});
test('provider errors propagate without false number error',async()=>{const ctx=harness(async()=>{throw Error('HTTP 401')});try{await assert.rejects(ctx.haituoTranslateLongMessage({}, {text:'hello'}),/HTTP 401/);}finally{finish()}});
test('standalone numeric and blank lines survive',async()=>{const ctx=harness(async()=>({text:'你好'}));try{const out=await ctx.haituoTranslateLongMessage({}, {text:'123\n\nhello'});assert.equal(out.text,'123\n\n你好');}finally{finish()}});
// The splice version swapped loadHaituoTranslationCache inside a vm sandbox. On the ported module the same
// seam is the export, and the cache accessors go through install(), so the stub is installed the same way —
// a flagged translation must never touch the disk cache at all.
test('flagged translation is not written to shared cache',()=>{
  const originalLoad=engine.loadHaituoTranslationCache,originalSave=engine.saveHaituoTranslationCache;
  let loaded=false;
  engine.loadHaituoTranslationCache=()=>{loaded=true;throw Error('must not load cache')};
  engine.saveHaituoTranslationCache=()=>{loaded=true;throw Error('must not save cache')};
  try{engine.haituoRememberChatTranslation({purpose:'chat'},{text:'译文',skipSharedCache:true});assert.equal(loaded,false);}
  finally{engine.loadHaituoTranslationCache=originalLoad;engine.saveHaituoTranslationCache=originalSave}
});
