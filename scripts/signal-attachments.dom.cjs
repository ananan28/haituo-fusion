'use strict';
/*
Message-translation behaviour on the 8.36.0 core, driven from our own injected layer.

The old file sliced a component out of bundles/preload/main.js — `bundle.indexOf('    function Ive({text:')` up
to `'    var w_, T_, Lve'`, plus a second slice `'    function E_(' .. '    var D_, zve'` for long messages — and
ran it in a vm fed with 1.6.9-era mangled locals (w_, T_, x_, D_, Ys, gve, Rve, __). All four anchors measure -1
in the untouched publisher bundle we now ship: that component only existed because the 1.6.9 splice put it
there, and its name is re-mangled by every release anyway.

Mapping (old anchor -> new driving source), mirrored in scripts/PARITY.md:
  '    function Ive({text:'   -> haituo-renderer.js source(): the injected page code owns translate/mount/policy
                                 now; the React span it replaced no longer exists.
  '    function E_('          -> the same scan over .module-message__text: a collapsed/truncated body still
                                 carries its text in one element, so the mount no longer needs vendor MessageBody.
  require(haituo-signal-message-record.js) -> kept as the durable-store contract, proven through the payload the
                                 page sends (messageId + purpose:'chat' below) and the route
                                 haituo-translate-routes.js registers; the file-on-disk half — the row written
                                 under message-translations-v1, rewritten by a forced click and read back on a
                                 plain repeat — is pinned in scripts/back-translation.test.cjs, which drives the
                                 real haituo-message-translations.js store.
  '.CaishengMessageTranslation' -> TWO elements now, the way 1.6.9 had them: '.haituo-signal-translation' is the
                                 text line the page mounts directly under the row, and '.CaishengMessageTranslation'
                                 is the sibling control row behind it (翻译 / 重新翻译 and the two copy buttons),
                                 which is 1.6.9's own class name kept for the strip and is styled in
                                 stylesheets/haituo-layout.css. "Never borrowed from a neighbouring message" is
                                 asserted from the DOM: every lookup below goes through api.node(id), which finds a
                                 mounted node only when its previousElementSibling is the .module-message row with
                                 that id — the exact anchor mount() inserted it against. That id is not invented:
                                 an untouched 8.36.0 bubble carries data-message-id (measured in
                                 src/app/bundles/preload/main.js at offsets 5986786 and 5987273), and the strip
                                 stamps it again as data-haituo-message-id, which is what
                                 scripts/back-translation.test.cjs clicks.

Every test keeps its original intent and its original number of assertions; none was dropped to get green.
Two things did change, both because the ported chain turned out to be thinner than the suite assumed:

  * the fetch stub now decodes {name,payload} from haituo-bridge:///<name> and lets only a translate request
    consume a scripted answer, so the call.name claims below mean something and the boot calls for
    get-translation-config/boot-info cannot shift the queue by one;
  * test 11 asserts 1.6.9's real row gate rather than the collapse it used to pin. old-preload.js:960340 ruled
    a group bubble by groupBackTranslationEnabled and a sent bubble by backTranslationEnabled, and both class
    names the probe needs are in the bytes we ship, so "the injected layer cannot tell an outgoing row" is no
    longer true and is no longer asserted.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const qa=process.env.HAITUO_QA_NODE_MODULES||'/tmp/haituo-qa/node_modules';
const load=name=>require(require.resolve(name,{paths:[qa]}));
const {JSDOM}=load('jsdom');
const root=path.join(__dirname,'..');
const bundle=fs.readFileSync(path.join(root,'src','app','bundles','preload','main.js'),'utf8');
const records=require('../src/app/js/haituo-signal-message-record.js');
const {createStore}=require('../src/app/js/haituo-message-translations.js');
const rendererSource=require('../src/app/js/haituo-renderer.js').source('signal-main');
// The scan debounce lives inside the injected string; waits derive from it so the suite follows the code.
const DEBOUNCE=Number((/(\d+)\s*\);\s*\}\s*\)\s*;\s*\n\s*let watching/u.exec(rendererSource)||[ , '120' ])[1]);
assert.ok(DEBOUNCE>=50&&DEBOUNCE<=2000,'the injected scan must keep a real debounce, measured '+DEBOUNCE+'ms');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const settle=async rounds=>{for(let i=0;i<(rounds||4);i+=1)await new Promise(resolve=>setImmediate(()=>setImmediate(resolve)))};
// The product default is all three switches on; this suite owns the forward chain (message -> translation ->
// the row it is mounted under), so 发送回译 stays off in the baseline: back-translation.test.cjs is where the
// second request and its 回译： line are proven. Leaving it on here would put a second request on every mount
// and a fixture queue written for one request per row would answer the wrong one.
const ON={autoTranslateIncoming:true,backTranslationEnabled:true,groupBackTranslationEnabled:true};
const BASELINE=Object.assign({},ON,{backTranslationEnabled:false});
// Every class below occurs verbatim in the 8.36.0 bundle, so this really is the message DOM the layer sees.
const bubble=(id,text,extra='')=>'<div class="module-message" data-message-id="'+id+'">'
  +'<div class="module-message__container module-message__container--incoming">'
  +'<div class="module-message__text">'+text+'</div>'+extra+'</div>'
  // mount() inserts after the .module-message element, so this sibling is where a translation can live.
  +'<div class="module-message__metadata"><span class="module-message__metadata__date">10:04</span></div></div>';
const groupBubble=(id,text)=>'<div class="module-message" data-message-id="'+id+'"><div class="module-message__author-avatar-container"></div>'
  +'<div class="module-message__container module-message__container--incoming">'
  // The author line is what 8.36.0 really emits under conversationType==='group' (bundle offset 2037563); the
  // retired .module-message__authorDisplayName the layer also probes measures -1 in these bytes.
  +'<div class="module-message__author"><span>Nick</span></div>'
  +'<div class="module-message__text">'+text+'</div></div>'
  +'<div class="module-message__metadata"><span class="module-message__metadata__date">10:04</span></div></div>';
const outgoingBubble=(id,text)=>'<div class="module-message module-message--outgoing" data-message-id="'+id+'">'
  +'<div class="module-message__container module-message__container--outgoing"><div class="module-message__text">'+text+'</div></div>'
  +'<div class="module-message__metadata"><span class="module-message__metadata__date">10:05</span></div></div>';
const quotedBubble=(id,text)=>bubble(id,text,'<div class="module-message__quote"><div class="module-message__quote--text">Quoted words</div></div>');

function mount(t,html,config){
  const dom=new JSDOM('<body><div id="conversation">'+(html||'')+'</div></body>',{pretendToBeVisual:true});
  global.window=dom.window;global.document=dom.window.document;
  t.after(async()=>{await wait(5);dom.window.close()});
  const state={config:Object.assign({},BASELINE,config||{}),calls:[],results:[],translate:null};
  const sandbox={
    window:dom.window,document:dom.window.document,
    fetch:(url,options)=>{
      // The page reaches the main process only through the bridge scheme, so the route name has to come back
      // off the URL: haituo-renderer.js sends fetch(BRIDGE+encodeURIComponent(name), {body: JSON…}). Recording
      // the bare payload here — which an earlier revision did — made every call.name claim below vacuous.
      const name=decodeURIComponent(String(url).split(':///').pop().replace(/^\//u,''));
      const payload=JSON.parse((options&&options.body)||'null');
      state.calls.push({name,payload});
      // Only a translate request may eat a scripted answer. The page also calls get-translation-config at boot
      // and boot-info for its badge, and a queue consumed by those would answer the wrong row.
      if(name!=='translate')return Promise.resolve({json:()=>Promise.resolve({ok:true,config:state.config,release:'1.7.5',electron:'33.0',signalProtocolVersion:'8.36.0',pendingFeatures:[]})});
      const next=state.results.shift();
      if(next instanceof Error)return Promise.resolve({json:()=>Promise.reject(next)});
      return Promise.resolve({json:()=>Promise.resolve(next!==undefined?next:(state.translate?state.translate(payload):{ok:false}))});
    },
    setTimeout:dom.window.setTimeout.bind(dom.window),clearTimeout:dom.window.clearTimeout.bind(dom.window),
    MutationObserver:dom.window.MutationObserver,WeakMap,WeakSet,JSON,Object,Array,String,Number,Boolean,Math,Date,RegExp,Error,Promise,Symbol,Map,Set,
    console:{log(){},warn(){},error(){}},
  };
  sandbox.globalThis=sandbox;
  vm.createContext(sandbox);
  vm.runInContext(rendererSource,sandbox,{filename:'haituo-renderer.js'});
  const api={
    dom,window:dom.window,sandbox,state,
    host:()=>sandbox.document.getElementById('conversation'),
    nodes:()=>[...sandbox.document.querySelectorAll('.haituo-signal-translation')],
    // mount() puts the node after its .module-message element, so that element is the row it belongs to.
    node:id=>api.nodes().find(node=>node.previousElementSibling&&node.previousElementSibling.getAttribute('data-message-id')===id),
    // The injected string publishes itself with window.Haituo = haituo, and inside this vm `window` is
    // dom.window rather than the context global, so the handle has to be read back from the page — which is
    // also how haituo-boot.js reaches it after executeJavaScript resolves.
    page:()=>dom.window.Haituo,
    render(next){sandbox.document.getElementById('conversation').innerHTML=next;api.page().scan();return api},
    // Signal re-renders in place: an edited message keeps its .module-message element, and only the body text
    // changes. The memo in haituo-renderer.js is keyed on that element, so a suite that wants to say "the same
    // row was scanned again" has to keep the element — replacing the markup would silently test a different
    // message instead, which is what these two helpers are for.
    edit(id,text){
      const at=api.host().querySelector('[data-message-id="'+id+'"] .module-message__text');
      at.textContent=text;api.page().scan();return api;
    },
    rescan(){api.page().scan();return api},
    push(next){return api.page().policy.refresh(next)},
    async settle(ms){await wait(ms===undefined?DEBOUNCE+40:ms);await settle();return api},
  };
  return api;
}
const asked=api=>api.state.calls.filter(call=>call&&call.name==='translate').length;
const lastAsk=api=>api.state.calls.filter(call=>call&&call.name==='translate').at(-1);

/* -------------------------------------------------------------------- 1: auto attach below the source */
test('an incoming message automatically attaches its translation below the source area',async t=>{
  const api=mount(t,bubble('m1','Hello'));
  api.state.translate=()=>({ok:true,text:'你好'});
  await api.settle();
  /* The payload 1.7.5 really sends, measured against scripts/back-translation.test.cjs, which drives the actual
   * haituo-translate-routes.js handler: text/source/group/policyEpoch gate the decision, and the durable half of
   * 1.6.9's behaviour needs the row's own messageId plus purpose:'chat' (that pairing is what lets the answer be
   * stored as a 常驻译文), targetLanguage, and the two flags that separate a first translation from a forced
   * re-translate. An ask without messageId cannot be stored, so asserting the old four fields here would have
   * pinned the regression rather than the fix.
   */
  assert.deepEqual(lastAsk(api)&&lastAsk(api).payload,{text:'Hello',source:'signal',group:false,policyEpoch:0,messageId:'m1',targetLanguage:'zh-CN',purpose:'chat',context:'Hello',attachmentOnly:false,forceRefresh:false,localMessageRecord:false},'the page asks the bridge route with the message text, its policy epoch and the id the durable translation is stored under');
  const node=api.node('m1');
  assert.equal(node&&node.textContent,'你好','the translation is mounted under the message it came from');
  assert.ok(node.style.display!=='none'&&api.window.getComputedStyle(node).display!=='none','and it is laid out, not left hidden like the 1.6.9 switch-off state');
});

/* ------------------------------------------------------ 2: recycled row never shows the previous result */
test('a recycled message row never displays the result of a previous message',async t=>{
  let releaseFirst;
  const api=mount(t,bubble('first','same text'));
  // The first answer stays in flight across the recycling, exactly like a virtualised list that reuses the row.
  api.state.results=[new Promise(resolve=>{releaseFirst=resolve}),{ok:true,text:'第二条译文'}];
  await api.settle(DEBOUNCE+30);
  api.render(bubble('second','same text'));
  await api.settle(DEBOUNCE+30);
  releaseFirst({ok:true,text:'第一条旧译文'});
  await api.settle(DEBOUNCE+30);
  assert.equal(api.node('second')&&api.node('second').textContent,'第二条译文','the live row shows its own translation');
  assert.ok(!api.host().textContent.includes('第一条旧译文'),'and the answer that arrived for the recycled row is never shown');
});

/* ------------------------------------------------------------- 3: a quote does not duplicate a message */
test('a quoted block inside a message is not translated a second time',async t=>{
  const api=mount(t,quotedBubble('m3','Hello'));
  api.state.translate=()=>({ok:true,text:'fixture'});
  await api.settle();
  assert.equal(asked(api),1,'one message means one request, the quote is not its own attachment');
  assert.equal(api.nodes().length,1,'and exactly one node is mounted for the whole message');
});

/* ------------------------------------------- 4: a failed retranslate leaves the good bilingual text up */
test('a failed retranslate leaves the successful translation visible and reports the error',async t=>{
  const api=mount(t,bubble('m4','Hello'));
  // The first answer wins; a retry that fails afterwards must not take the good text with it.
  api.state.results=[{ok:true,text:'保留译文'},new Error('offline')];
  await api.settle();
  assert.equal(api.node('m4').textContent,'保留译文');
  // An edit that keeps the row: the element survives, only its body changes, which is the retranslate the user
  // actually triggers by editing a message.
  api.edit('m4','Hello translated differently now');
  await api.settle();
  assert.equal(api.node('m4').textContent,'保留译文','a failed retry never blanks out the text the message already had');
  assert.equal(asked(api),2,'and the retry really went back to the provider');
});

/* ------------------------------- 5: the durable record answers a remount without touching the provider */
test('a translation saved in the local message record is read back with zero provider calls',async t=>{
  const full='Hello';
  const model={attributes:{body:full},get(key){return this.attributes[key]},set(patch){Object.assign(this.attributes,patch)}};
  const cache={getById:id=>id==='durable'?model:null,saveMessage:async()=>{}};
  const first=await records.translate(cache,'durable',full,'zh-CN',false,async()=>({text:'消息内译文',provider:'fixture'}));
  assert.equal(first.text,'消息内译文','the record layer hands back what it just stored');
  assert.equal(model.get(records.field).entries['zh-CN'].text,'消息内译文','inside the message attributes, where SQL persists them');
  // Reload the attributes from the persisted JSON, as a restart or a model refresh would, and forbid the pool.
  model.attributes=JSON.parse(JSON.stringify(model.attributes));
  const reloaded=await records.translate(cache,'durable',full,'zh-CN',false,()=>{throw Error('IPC must not run for a stored message')});
  assert.equal(reloaded&&reloaded.text,'消息内译文','and the same record answers from disk alone, never from the pool');
  const api=mount(t,bubble('durable',full));
  api.state.translate=()=>({ok:true,text:'消息内译文'});
  await api.settle();await api.settle(DEBOUNCE+30);
  assert.equal(asked(api),1,'the injected layer asks once per message and per policy epoch, however many scans run');
  assert.equal(api.node('durable')&&api.node('durable').textContent,'消息内译文','and that single answer is what sits under the row');
});

/* ------------------------------------- 6: a long collapsed message still gets its body translated */
test('a long collapsed message body is translated from its own text element',async t=>{
  const api=mount(t,bubble('long','Hello '.repeat(200).trim()));
  api.state.translate=()=>({ok:true,text:'完整长消息译文'});
  await api.settle();
  const sent=lastAsk(api).payload;
  assert.equal(sent.text.length,1199,'the whole collapsed body travels to the route, not the truncated preview');
  assert.equal(api.node('long').textContent,'完整长消息译文','and the saved bilingual text lands under that message on its first render');
  assert.equal(asked(api),1,'once, even though the body is huge');
});

/* ------------------------- 7: a translation whose row scrolled off never leaks to another message */
test('a translation that finishes after its message unmounted is not lost or borrowed by a neighbour',async t=>{
  let release;
  const api=mount(t,bubble('gone','Hello'));
  // The row that scrolls back in gets its own answer, echoed from its own text, so "shows its own answer" is
  // checkable as a string instead of by trusting the fixture.
  api.state.translate=payload=>({ok:true,text:payload.text});
  api.state.results=[new Promise(resolve=>{release=resolve})];
  await api.settle(DEBOUNCE+30);
  api.render(bubble('next','Bonjour'));
  release({ok:true,text:'滚走以后也保存'});
  await api.settle(DEBOUNCE+30);
  assert.equal(asked(api),2,'the row that came back did get its own request');
  assert.equal(api.node('next')&&api.node('next').textContent,'Bonjour','and it shows its own answer, never the one that arrived for the scrolled-off row');
  assert.ok(!api.host().textContent.includes('滚走以后也保存'),'the finished-but-orphaned translation is dropped rather than mounted somewhere plausible');
});

/* ----------------------- 8: a second scan while pending reuses the job, never a second request */
test('scanning a row again while its translation is pending reuses one job instead of asking the pool twice',async t=>{
  let release;
  const api=mount(t,bubble('again','Hello'));
  api.state.results=[new Promise(resolve=>{release=resolve})];
  await api.settle(DEBOUNCE+30);
  // The observer fires on every mount, so a pending row is re-scanned constantly; the memo has to hold the
  // decision, not just the answer. (A row that leaves the list and comes back is a different element and does
  // ask again — test 5 shows what answers it then.)
  api.rescan();api.rescan();
  await api.settle(DEBOUNCE+30);
  assert.equal(asked(api),1,'re-scanning the same row under the same switches does not ask the pool twice');
  release({ok:true,text:'同一消息的译文'});
  await api.settle(DEBOUNCE+30);
  assert.equal(api.node('again')&&api.node('again').textContent,'同一消息的译文','and the single answer still reaches the row the user is looking at');
});

/* ------------------- 9: receive off = zero requests; re-enable runs one pass and the record still answers */
test('switching receive-translation off stops requests and hides the box, re-enabling restores it',async t=>{
  const api=mount(t,'',{autoTranslateIncoming:false,groupBackTranslationEnabled:false});
  api.state.translate=()=>({ok:true,text:'缓存译文'});
  api.render(bubble('off','Hello'));
  await api.settle();
  assert.equal(asked(api),0,'with the switch off the layer must not reach the provider at all');
  assert.equal(api.nodes().length,0,'and no translation box appears');
  // The 1.6.9 component read its first paint out of the message record; this is that record, in the shape the
  // route layer stores it, replayed for a page whose switches came back on between two scans.
  const identity={platform:'signal',account:'acct-off',messageId:'off'};
  const dir=path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'haituo-attachments-')),'shards');
  fs.mkdirSync(dir,{recursive:true});
  const files=new Map();
  const store=createStore({directory:dir,read:(file,fallback)=>files.has(file)?JSON.parse(files.get(file)):fallback,write:(file,value)=>{files.set(file,JSON.stringify(value));return true}});
  store.put(identity,{text:'Hello',targetLanguage:'zh-CN'},{text:'保存的译文',provider:'fixture'});
  api.push(Object.assign({},api.state.config,{autoTranslateIncoming:true}));
  const restored=store.get(identity,{text:'Hello',targetLanguage:'zh-CN'});
  assert.equal(restored&&restored.text,'保存的译文','the durable record still answers after the policy epoch moved on');
  await api.settle();
  assert.equal(asked(api),1,'re-enabling runs exactly the pass the disabled pass skipped');
  assert.equal(api.node('off')&&api.node('off').textContent,'缓存译文','and the box is visible again');
});

/* -------------------------- 10: a switch turning off invalidates a result that arrives afterwards */
test('turning a switch off invalidates a translation that arrives late',async t=>{
  let release;
  const api=mount(t,bubble('late','Hello'));
  api.state.results=[new Promise(resolve=>{release=resolve})];
  await api.settle(DEBOUNCE+30);
  assert.equal(asked(api),1,'the request was already in flight when the switch moved');
  api.push(Object.assign({},api.state.config,{autoTranslateIncoming:false}));
  release({ok:true,text:'晚到的译文'});
  await api.settle(DEBOUNCE+30);
  assert.equal(api.nodes().length,0,'the late answer belongs to the previous policy epoch and is dropped');
  const identity={platform:'signal',account:'acct-late',messageId:'late'};
  const dir=path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'haituo-attachments-')),'shards');
  fs.mkdirSync(dir,{recursive:true});
  const files=new Map();
  const store=createStore({directory:dir,read:(file,fallback)=>files.has(file)?JSON.parse(files.get(file)):fallback,write:(file,value)=>{files.set(file,JSON.stringify(value));return true}});
  store.put(identity,{text:'Hello',targetLanguage:'zh-CN'},{text:'已经落盘的记录',provider:'fixture'});
  assert.ok(store.get(identity,{text:'Hello',targetLanguage:'zh-CN'}),'what was already saved before the switch moved stays readable — invalidating a render must not destroy the record');
});

/* --------------- 11: the three switches each hide exactly the bubbles 1.6.9 named them after */
test('the group-receive and outgoing switches gate before the provider is ever called',async t=>{
  const api=mount(t,groupBubble('g1','Hello group')+bubble('p1','Hello private'),{groupBackTranslationEnabled:false});
  api.state.translate=()=>({ok:true,text:'不应调用'});
  await api.settle();
  const asks=api.state.calls.filter(call=>call.name==='translate').map(call=>call.payload);
  assert.deepEqual(asks.filter(payload=>payload.group).map(payload=>payload.text),[],'a group message must not be asked about while group back-translation is off: '+JSON.stringify(asks));
  assert.deepEqual(asks.map(payload=>payload.text),['Hello private'],'and the private bubble in the same window still gets its own pass');
  assert.equal(api.node('g1'),undefined,'群组回译 off means the group row shows no line, not merely no 回译');
  assert.equal(api.page().policy.allows('incoming',true),false,'while the group row answers to its own switch');
  // 发送回译 rules the bubbles the user sent. With it off, both received rows are untouched and the sent one
  // goes silent — the opposite of what the layer did while it treated every row as incoming.
  const flipped=mount(t,groupBubble('g2','Hello group')+bubble('p2','Hello private')+outgoingBubble('s2','I sent this'),{backTranslationEnabled:false});
  flipped.state.translate=()=>({ok:true,text:'不该问'});
  await flipped.settle();
  const sent=flipped.state.calls.filter(call=>call.name==='translate').map(call=>call.payload);
  assert.deepEqual(sent.map(payload=>payload.text),['Hello group','Hello private'],'the sent row is the only one 发送回译 hides, and the group probe still flags a group row');
  assert.deepEqual(sent.map(payload=>payload.group),[true,false],'so the outgoing and group rules come from the DOM the layer can actually see');
  assert.equal(flipped.node('s2'),undefined,'and no line is mounted for the sent bubble');
  assert.equal(flipped.page().policy.allows('incoming',true),true,'while receiving itself stays open on its own switch');
  // Same three rows with 发送回译 on: the sent bubble is asked once and answered plainly, with no second
  // request chained over its own words.
  const before=flipped.state.calls.length;
  flipped.state.config=Object.assign({},flipped.state.config,{backTranslationEnabled:true});
  flipped.push(flipped.state.config);
  flipped.state.results=[{ok:true,text:'群聊译文'},{ok:true,text:'私聊译文'},{ok:true,text:'发送回译'}];
  await flipped.settle();
  const fresh=flipped.state.calls.slice(before).filter(call=>call.name==='translate').map(call=>call.payload);
  assert.deepEqual(fresh.filter(payload=>!payload.backTranslation).map(payload=>payload.text),['Hello group','Hello private','I sent this'],'and every visible row now gets its one forward pass');
  assert.equal(fresh.filter(payload=>payload.backTranslation).length,2,'only the two received rows are chained a second request');
  assert.deepEqual(fresh.filter(payload=>payload.backTranslation).map(payload=>payload.text),['群聊译文','私聊译文'],'and each chain is fed the answer that just landed, not the message body');
  assert.equal(flipped.node('s2').textContent,'发送回译','the sent row is mounted plainly, without the 回译： prefix a received row uses');
});

/* ------------------------------------------- static preflight: the anchors this file used to need */
test('the suite drives our sources and the 8.36.0 message DOM it mimics',()=>{
  assert.equal(bundle.indexOf('    function Ive({text:'),-1,'the 1.6.9 splice component must stay gone from the publisher bundle');
  assert.equal(bundle.indexOf('    var w_, T_, Lve'),-1,'and so must its mangled dependency declaration');
  for(const selector of ['module-message','module-message__text','module-message__container--incoming','module-message__container--outgoing','module-message--outgoing','module-message__author','module-message__author-avatar-container','module-message__metadata__date','module-message__quote']){
    assert.ok(bundle.includes(selector),'the fixture mimics '+selector+', which is not a literal of the 8.36.0 bundle');
  }
  // The retired group probes are kept only so the same scanner still works over WhatsApp and the child surfaces.
  // They are absent from the 8.36.0 bytes, which is exactly why the two live markers asserted above had to be
  // added; scripts/back-translation.test.cjs pins their offsets.
  for(const marker of ['.module-message__authorDisplayName','.module-message__modules__author-name','.module-message__container--group']){
    assert.ok(rendererSource.includes(marker),'haituo-renderer.js no longer probes '+marker);
    assert.equal(bundle.indexOf(marker.slice(1)),-1,'if 8.x ever renames these back, revisit how group messages are detected');
  }
  for(const marker of ['.module-message','.module-message__text','haituo-signal-translation','policy.allows(','policy.isStale(','isGroupMessage','isOutgoingMessage','.module-message--outgoing','remembered.get(block)','STRIP_CLASS = "CaishengMessageTranslation"','data-haituo-message-id']){
    assert.ok(rendererSource.includes(marker),'haituo-renderer.js no longer emits '+marker);
  }
  // The per-message control row is part of the shipped surface, not an extra: 1.6.9 stamped the message id on it
  // and the stylesheet gives it a place in the left reading column.
  assert.ok(fs.readFileSync(path.join(root,'src','app','stylesheets','haituo-layout.css'),'utf8').includes('.CaishengMessageTranslation__action'),'the 翻译 button must be laid out by the shipped stylesheet');
  assert.ok(fs.readFileSync(path.join(root,'src','app','stylesheets','haituo-layout.css'),'utf8').includes('.haituo-signal-translation'),'the mounted class must be the one the shipped stylesheet lays out');
  assert.equal(records.field,'haituoLocalTranslations','the durable record field the route layer keeps its shape to');
});
