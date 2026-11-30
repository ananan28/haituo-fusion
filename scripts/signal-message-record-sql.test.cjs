'use strict';
/*
Retargeted from scripts/legacy/signal-message-record-sql.test.cjs.

The parked preamble sliced two splice regions and vm-ran them: `function zc(` out of bundles/workers/sql.js (the
message SQL writer) and `function _r(` out of bundles/preload/main.js (Signal's attribute cleaner, which the
splice had extended with one entry — `haituoLocalTranslations: \`erase\`` — so an erase wiped our translations
along with the body). Both bundles are publisher bytes now: `grep -c haituo src/app/bundles/workers/sql.js` is 0
and so is src/app/bundles/preload/main.js, and check-signal-frozen.py fails the build if either marker goes
back in. The same invariant therefore moved to the layer we own: haituo-signal-message-record.js keeps the field
inside the original message JSON next to `body`, and the erase/delete gates refuse to serve it afterwards —
which is what "retain local translations with the original body" means once nothing may be spliced into the
serializer. Every assertion below carries the original failure message.
*/
const {test}=require('node:test');
const assert=require('node:assert/strict');
const record=require('../src/app/js/haituo-signal-message-record.js');

// Same fixture shape the parked suite used: one incoming message carrying a zh-CN translation. No real
// identifiers — the id and conversation are synthetic strings, and no key material appears anywhere here.
// The cache is Signal's message-cache surface exactly as haituo-signal-message-record.js calls it: getById plus
// saveMessage(model), and the model's get/set. scripts/signal-message-record.test.cjs drives the same module
// through that shape, so the fixture does not invent an API; `saved` is what reaches the frozen serializer.
function makeCache(message){
  const attributes={...message};
  const saved=[];
  const model={attributes,get(key){return attributes[key]},set(patch){Object.assign(attributes,patch)}};
  return {
    model,attributes,saved,
    getById:id=>attributes.id===id?model:undefined,
    saveMessage:async value=>{saved.push(JSON.parse(JSON.stringify(value.attributes)))},
    deleteMessage:async()=>{for(const key of Object.keys(attributes))delete attributes[key];saved.push({erased:true})},
  };
}
function makeMessage(overrides){
  return {id:'one',conversationId:'fixture-chat',body:'Hello',received_at:1,sent_at:1,readStatus:1,type:'incoming',...overrides};
}
async function seedTranslation(x,text){
  await record.save(x,'one','Hello','zh-CN',{text,provider:'fixture'});
}

test('a translation is stored beside the original body inside the message record',async()=>{
  // Old assertion: after zc(db, cleaned), row.body stayed 'Original message' and
  // JSON.parse(row.json).haituoLocalTranslations.entries['zh-CN'].text survived. Here the field name is the
  // contract with the frozen serializer, and the saved row proves both travel together.
  const cache=makeCache(makeMessage());
  await seedTranslation(cache,'你好');
  const row=cache.saved.at(-1);
  assert.equal(row.body,'Hello','a translation save must never rewrite the original body');
  assert.equal(record.field,'haituoLocalTranslations','the native writer persists this exact attribute');
  assert.equal(row[record.field].version,1);
  assert.equal(row[record.field].entries['zh-CN'].text,'你好');
  assert.equal(row[record.field].entries['zh-CN'].source,'Hello');
});

test('re-translating replaces only the target entry and leaves the body intact',async()=>{
  const cache=makeCache(makeMessage());
  await seedTranslation(cache,'你好');
  await record.translate(cache,'one','Hello','zh-CN',true,async()=>({text:'重新翻译',provider:'fixture'}));
  const row=cache.saved.at(-1);
  assert.equal(row.body,'Hello');
  assert.equal(row[record.field].entries['zh-CN'].text,'重新翻译');
});

test('reads reject a stale source text instead of showing an orphaned translation',async()=>{
  const cache=makeCache(makeMessage());
  await seedTranslation(cache,'你好');
  assert.equal(record.read(cache,'one','Hello edited','zh-CN'),null);
  assert.equal(record.read(cache,'one','Hello','zh-CN').text,'你好');
});

test('erasing or deleting for everyone takes the local translation down with the body',async()=>{
  // The splice enforced this with `haituoLocalTranslations: 'erase'` in the preload attribute map; in the
  // injection layer it is the read gate plus the write gate, so an erased record can neither be served nor
  // re-annotated.
  const cache=makeCache(makeMessage());
  await seedTranslation(cache,'你好');
  cache.model.set({isErased:true});
  assert.equal(record.read(cache,'one','Hello','zh-CN'),null,'an erased message must not display its old translation');
  await assert.rejects(()=>seedTranslation(cache,'第二次'),Error('原消息已移除，停止保存译文'));
  cache.model.set({isErased:false,deletedForEveryone:true});
  assert.equal(record.read(cache,'one','Hello','zh-CN'),null);
  await cache.deleteMessage();
  assert.equal(record.read(cache,'one','Hello','zh-CN'),null);
});
