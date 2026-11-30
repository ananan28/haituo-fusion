'use strict';
/*
回译 (back-translation) on the 8.36.0 injection layer — plain node:test, no jsdom.

1.6.9 shipped two different things under this name and only one of them is a message feature:

  * old-preload.js:9341494 and :7326170 — after a translation was produced, a SECOND request went out with
    targetLanguage `zh-CN` over that translated text, purpose `chat`, and its answer was written back through
    window.__haituoShowSignalTranslation?.(`回译：${back}`); a rejected request wrote `回译暂时不可用` instead of going
    quiet. Both branches re-checked x_().backTranslationEnabled and window.__haituoBackPolicyEpoch first, and the
    group rule came from groupBackTranslationEnabled. That is what this file restores in haituo-renderer.js.
  * the composer preview node (#haituo-signal-backtranslation-preview, old-preload.js:944332) and the settings
    drawer titled 输入框与回译 (old-preload.js:911324) — a floating fixed-position card anchored to the input box,
    which the panel-owned DOM does not have yet; scripts/PARITY.md carries it as its own work item.

The row gate below is the one from the message component itself, measured in these bytes at old-preload.js:960340:

    const group=conversation?.get('type')==='group'||!!host?.querySelector('.module-message__author');
    const outgoing=model?.get('type')==='outgoing'||!!host?.matches('.module-message--outgoing')
      ||!!host?.querySelector('.module-message__container--outgoing');
    return outgoing ? config.backTranslationEnabled!==false&&(!group||config.groupBackTranslationEnabled!==false)
      : group ? config.groupBackTranslationEnabled!==false : config.autoTranslateIncoming!==false;

and the three switch names are the ones 1.6.9 printed next to its own checkboxes (old-main.js:1095805):
autoTranslateIncoming = 接收回译, backTranslationEnabled = 发送回译, groupBackTranslationEnabled = 群组回译. So
群组回译 hid the whole line under a group bubble rather than only its second request, and 发送回译 ruled the
bubbles the user had sent himself — which is what tests 4, 7, 11 and 12 pin.

Harness style follows scripts/injection-layer.test.cjs: boot/renderer are loaded with Module._load stubbed and
electron/contents replaced by Proxies. The page string then runs in a vm against a hand-written fake DOM, so the
assertions below drive the generated renderer source itself, exactly as executeJavaScript will run it.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),Module=require('node:module');
const root=path.join(__dirname,'..');
const js=name=>path.join(root,'src','app','js',name);
const bridge=require('../src/app/js/haituo-bridge.js');
const engine=require('../src/app/js/haituo-translate-engine.js');
const rendererSource=require(js('haituo-renderer.js')).source('signal-main');
const bundlePath=path.join(root,'src','app','bundles','preload','main.js');
const DEBOUNCE=Number((/(\d+)\s*\);\s*\}\s*\)\s*;\s*\n\s*let watching/u.exec(rendererSource)||[ , '120' ])[1]);
assert.ok(DEBOUNCE>=50&&DEBOUNCE<=2000,'the injected scan must keep a real debounce, measured '+DEBOUNCE+'ms');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const settle=async rounds=>{for(let i=0;i<(rounds||6);i+=1)await new Promise(resolve=>setImmediate(()=>setImmediate(resolve)))};
const ON={autoTranslateIncoming:true,backTranslationEnabled:true,groupBackTranslationEnabled:true};

// ------------------------------------------------------------- the 8.36.0 message DOM, byte-measured
// Every class below occurs verbatim in the bundle we ship, and every offset is asserted in the preflight test at
// the bottom of this file, because the whole point of the fix is that these are the markers Signal really emits.
const bubble=(id,text,extra='')=>'<div class="module-message" data-message-id="'+id+'">'
  +'<div class="module-message__container module-message__container--incoming">'
  +'<div class="module-message__text">'+text+'</div>'+extra+'</div>'
  +'<div class="module-message__metadata"><span class="module-message__metadata__date">10:04</span></div></div>';
// The author avatar container and the author line are the two nodes 8.36.0 renders only for an incoming message
// in a group conversation, so they are what a group really looks like on this core.
const groupBubble=(id,text)=>'<div class="module-message" data-message-id="'+id+'">'
  +'<div class="module-message__author-avatar-container"></div>'
  +'<div class="module-message__container module-message__container--incoming">'
  +'<div class="module-message__author"><span>Nick</span></div>'
  +'<div class="module-message__text">'+text+'</div></div>'
  +'<div class="module-message__metadata"><span class="module-message__metadata__date">10:04</span></div></div>';
// A direct message carries neither marker; .module-message__container--targeted is a mention, not a group.
const targetedBubble=(id,text)=>'<div class="module-message" data-message-id="'+id+'">'
  +'<div class="module-message__container module-message__container--incoming module-message__container--targeted">'
  +'<div class="module-message__text">'+text+'</div></div></div>';
// 1.6.9 marked a sent bubble two ways and both are literals of the bytes we ship: the modifier class on the
// .module-message element (bundle offset 2071109) and the outgoing container inside it (2068104). The layer
// reads both, so either shape is enough — and the first fixture below proves the element-level one is.
const outgoingBubble=(id,text)=>'<div class="module-message module-message--outgoing" data-message-id="'+id+'">'
  +'<div class="module-message__container module-message__container--outgoing">'
  +'<div class="module-message__text">'+text+'</div></div></div>';
// The second shape, for a core that puts the modifier only on the container.
const outgoingContainerBubble=(id,text)=>'<div class="module-message" data-message-id="'+id+'">'
  +'<div class="module-message__container module-message__container--outgoing">'
  +'<div class="module-message__text">'+text+'</div></div></div>';
// The quote block is the trap the old TEXT_SELECTOR walked into: .module-message-body__text is not emitted by
// this core at all, so a body-only selector list cannot mistake a quote for the message.
const quotedBubble=id=>'<div class="module-message" data-message-id="'+id+'">'
  +'<div class="module-message__container module-message__container--incoming">'
  +'<div class="module-message__quote"><div class="module-message-body__text">Quoted words</div></div>'
  +'<div class="module-message__text">Hello</div></div></div>';

// --------------------------------------------------------------------------- the tiny DOM the layer needs
function makeDom(html){
  const store=[];
  let seq=0;
  // document is declared before the closures below reference it, so a node built during parse already resolves it.
  const document=nodeFor('html');
  function parse(src){
    const stack=[{children:[],_pending:false}];
    const tokens=src.split(/(<[^>]*>)/u).filter(Boolean);
    for(const token of tokens){
      if(token.startsWith('</')){stack.pop();continue}
      if(!/^<\w+/u.test(token)){
        // plain text between tags: it belongs to whatever element is open
        const top=stack[stack.length-1];
        if(top&&top._pending)top._ownText+=token;
        continue;
      }
      const name=/^<(\w+)/u.exec(token)[1];
      const node=nodeFor(name);
      const classMatch=/class="([^"]*)"/u.exec(token);
      if(classMatch)node._classes=new Set(classMatch[1].split(/\s+/u).filter(Boolean));
      const idMatch=/data-message-id="([^"]*)"/u.exec(token);
      if(idMatch)node._attrs.set('data-message-id',idMatch[1]);
      const testId=/data-testid="([^"]*)"/u.exec(token);
      if(testId)node._attrs.set('data-testid',testId[1]);
      stack[stack.length-1].children.push(node);
      if(/\/>$/u.test(token))continue;
      stack.push(node);
      // Anything up to the next tag is this element's own text, which is how a body reaches .module-message__text.
      node._pending=true;
    }
    return stack[0].children;
  }
  function nodeFor(name){
    const classes=new Set();
    const node={
      tagName:String(name||'div').toUpperCase(),children:[],_parent:null,_classes:classes,_attrs:new Map(),_ownText:'',_listeners:{},
      get classList(){return {contains:c=>this._classes.has(c),add:c=>this._classes.add(c),remove:c=>this._classes.delete(c)}},
      get className(){return [...this._classes].join(' ')},
      set className(value){this._classes=new Set(String(value).split(/\s+/u).filter(Boolean))},
      // A real element holds its own text plus its children's; a mounted node only ever has _ownText.
      get textContent(){return this._ownText+this.children.map(child=>child.textContent).join('')},
      set textContent(value){this.children.length=0;this._ownText=String(value)},
      setAttribute(key,value){this._attrs.set(key,String(value))},
      getAttribute(key){return this._attrs.has(key)?this._attrs.get(key):null},
      closest(selector){let at=this;while(at){if(matchesSimple(at,selector))return at;at=at._parent}return null},
      querySelector(selector){const found=queryAll(this,selector);return found.length?found[0]:null},
      querySelectorAll(selector){return queryAll(document,selector)},
      insertAdjacentElement(position,node){
        const parent=this._parent;
        if(!parent)return void store.push(['insert-orphans',position]);
        const index=parent.children.indexOf(this);
        if(position==='afterend')parent.children.splice(index+1,0,node);
        else parent.children.push(node);
        node._parent=parent;
        document._index();
        store.push(['insert',position,node]);
        return node;
      },
      appendChild(node){node._parent=this;this.children.push(node);document._index();return node},
      remove(){const parent=this._parent;if(!parent)return;const i=parent.children.indexOf(this);if(i>=0)parent.children.splice(i,1);this._parent=null;document._index()},
      contains(node){let at=node;while(at){if(at===this)return true;at=at._parent}return false},
      addEventListener(type,fn){(this._listeners[type]||(this._listeners[type]=[])).push(fn)},removeEventListener(type,fn){const list=this._listeners[type]||[];const at=list.indexOf(fn);if(at>=0)list.splice(at,1)},
      // The per-message controls are a click surface, so the fake DOM has to be able to be clicked. Without
      // this the buttons would exist in the string and never be exercised, which is exactly the hole the audit
      // row for 逐条消息 is about.
      click(){for(const fn of (this._listeners.click||[]).slice())fn({type:'click',target:this})},
      style:{},dataset:{},
      get nextElementSibling(){const parent=this._parent;if(!parent)return null;const i=parent.children.indexOf(this);return parent.children[i+1]||null},
      // The mounted line is found from the message row it was inserted after, so the fake needs both directions.
      get previousElementSibling(){const parent=this._parent;if(!parent)return null;const i=parent.children.indexOf(this);return parent.children[i-1]||null},
      get innerText(){return this.textContent},
    };
    return node;
  }
  function parseSelector(selector){
    return {simple:String(selector).split(',').map(part=>part.trim()).filter(Boolean)};
  }
  // A selector is matched piece by piece: '.a.b' needs both classes, 'div.x' the tag too, '[data-x="y"]' an attr.
  function matchesSimple(node,token){
    for(const piece of pieces(token)){
      if(piece.startsWith('.')){if(!node._classes.has(piece.slice(1)))return false}
      else if(piece.startsWith('[')){
        const kv=/\[([^=\]]+)="?([^"\]]*)"?\]/u.exec(piece);
        if(kv&&node.getAttribute(kv[1])!==kv[2])return false;
        if(!kv&&!node.getAttribute(piece.slice(1,-1)))return false;
      }
      else if(node.tagName!==piece.toUpperCase())return false;
    }
    return true;
  }
  function pieces(token){
    const out=[];
    const re=/^[a-zA-Z][\w-]*|[.#][\w-]+|\[[^\]]+\]/gu;
    let at=0,m;
    while((m=re.exec(token))){
      if(m.index!==at)throw Error('the fake DOM cannot parse the selector piece '+JSON.stringify(token.slice(at,m.index))+' of '+token);
      out.push(m[0]);
      at=re.lastIndex;
    }
    if(at!==token.length)throw Error('the fake DOM cannot parse the selector '+JSON.stringify(token));
    return out;
  }
  function queryAll(from,selector){
    const tokens=parseSelector(selector).simple;
    const out=[];
    (function walk(node){
      for(const child of node.children){
        if(tokens.some(token=>matchesSimple(child,token)))out.push(child);
        walk(child);
      }
    })(from);
    return out;
  }
  document.body=nodeFor('body');
  document.body._parent=document;
  document.children.push(document.body);
  document.documentElement=document;
  document.addEventListener=()=>{};
  document.readyState='complete';
  document.getElementById=id=>queryAll(document,'[id]').find(node=>node.getAttribute('id')===id)||null;
  for(const top of parse(html)){top._parent=document.body;document.body.children.push(top)}
  document._index=()=>{seq+=1;return seq};
  document.querySelectorAll=selector=>queryAll(document,selector);
  // mount() builds its own node, and the boot badge builds a button; without createElement the injected page
  // throws inside its .then, the .catch(() => {}) swallows it, and a suite failure reads as "no back request".
  document.createElement=name=>nodeFor(name);
  document.contains=node=>{let at=node;while(at){if(at===document)return true;at=at._parent}return false};
  return {document,store};
}

// ---------------------------------------------------------------------- the page, driven from the real string
function mountPage(t,html,options){
  const opts=options||{};
  const dom=makeDom(html);
  const state={config:Object.assign({},ON,opts.config||{}),calls:[],results:[],translate:null};
  let fetchIndex=0;
  const stub={
    document:dom.document,
    WeakMap,WeakSet,JSON,Object,Array,String,Number,Boolean,Math,Date,RegExp,Error,Promise,Symbol,Map,Set,
    setTimeout:(fn,ms)=>setTimeout(fn,opts.fast===false?ms:0),clearTimeout:id=>clearTimeout(id),
    MutationObserver:function Observer(callback){this.observe=function(){};this.disconnect=function(){};stub.__observer=callback},
    console:{log(){},warn(){},error(){}},
    fetch(url,init){
      const name=decodeURIComponent(String(url).split(':///').pop().replace(/^\//u,''));
      const payload=JSON.parse((init&&init.body)||'null');
      const slot=fetchIndex++;
      state.calls.push({name,payload,slot});
      // The two bootstrap calls the page makes for itself must not eat a scripted translation answer.
      if(name!=='translate')return Promise.resolve({json:()=>Promise.resolve({ok:true,config:state.config,release:'1.7.5',electron:'33.0',pendingFeatures:[]})});
      const next=state.results.shift();
      if(next instanceof Error)return Promise.resolve({json:()=>Promise.reject(next)});
      if(next&&typeof next.then==='function')return next.then(value=>({json:()=>Promise.resolve(value)}));
      const answered=next!==undefined?next:(state.translate?state.translate(payload):{ok:false});
      return Promise.resolve({json:()=>Promise.resolve(answered)});
    },
  };
  stub.window={addEventListener(){},removeEventListener(){},dispatchEvent(){return true},document:dom.document};
  // The page code does window.Haituo = haituo, so the handle has to come back off the sandbox's own global.
  const sandbox=vm.createContext(stub);
  vm.runInContext(rendererSource,sandbox,{filename:'haituo-renderer.js'});
  // start() only runs from the first policy.refresh, which is exactly what the boot push does in the app.
  sandbox.window.Haituo.policy.refresh(state.config);
  const api={
    sandbox,window:sandbox.window,document:dom.document,state,dom,
    asks:name=>state.calls.filter(call=>call.name===name),
    forwards:()=>state.calls.filter(call=>call.name==='translate'&&call.payload&&!call.payload.backTranslation),
    backs:()=>state.calls.filter(call=>call.name==='translate'&&call.payload&&call.payload.backTranslation),
    nodes:()=>[...dom.document.querySelectorAll('.haituo-signal-translation')],
    node:id=>api.nodes().find(node=>node.previousElementSibling&&node.previousElementSibling.getAttribute('data-message-id')===id),
    /* The 逐条消息 controls, read the way he reads them: which row has a control strip, what its button says,
     * what the button claims to do, and what status line the row is showing. The fake DOM's querySelectorAll is
     * document-wide — that is what the scan needs — so a strip's own buttons are collected by walking it.
     */
    strips:()=>[...dom.document.querySelectorAll('.CaishengMessageTranslation')],
    strip:id=>api.strips().find(node=>node.getAttribute('data-haituo-message-id')===id)||null,
    pick(id,predicate){const strip=api.strip(id);let found=null;
      (function walk(node){for(const child of (node&&node.children)||[]){if(!found&&child.tagName==='BUTTON'&&predicate(child))found=child;walk(child)}})(strip);return found},
    action:id=>api.pick(id,node=>node._classes.has('CaishengMessageTranslation__action')),
    copySource:id=>api.pick(id,node=>node.getAttribute('aria-label')==='复制原文'),
    copyResult:id=>api.pick(id,node=>node.getAttribute('aria-label')==='复制译文'),
    label:id=>{const button=api.action(id);return button?button.textContent:null},
    title:id=>{const button=api.action(id);return button?button.getAttribute('title'):null},
    statusText(id){const strip=api.strip(id);let text=null;
      (function walk(node){for(const child of (node&&node.children)||[]){if(child._classes.has('CaishengMessageTranslation__error'))text=child.textContent;walk(child)}})(strip);return text},
    click(id,which){const button=which==='source'?api.copySource(id):which==='result'?api.copyResult(id):api.action(id);
      if(!button)throw Error('row '+id+' has no '+(which||'action')+' button');button.click();return api},
    render(next){dom.document.body.children.length=0;for(const child of makeDom(next).document.body.children){child._parent=dom.document.body;dom.document.body.children.push(child)}dom.document._index();stub.__observer&&stub.__observer([]);return api},
    host:()=>[...dom.document.body.children].map(node=>node.textContent).join('\n'),
    push(next){sandbox.window.Haituo.policy.refresh(next)},
    epoch:()=>sandbox.window.Haituo.policy.epoch,
    async settle(ms){await wait(ms===undefined?DEBOUNCE+40:ms);await settle();return api},
  };
  t.after(async()=>{await wait(1)});
  return api;
}

/* =========================================================== 1: the second request exists and says 回译： */
test('an incoming translation is followed by a back-translation request rendered as 回译：',async t=>{
  const api=mountPage(t,bubble('m1','Hello'));
  api.state.results=[{ok:true,text:'你好'},{ok:true,text:'Hello again'}];
  await api.settle();
  assert.equal(api.forwards().length,1,'exactly one forward request per message');
  // The 1.6.9 Ive request, not the earlier port's shorthand: messageId + purpose "chat" are what route the job
  // through haituoTranslateAttached (engine:608) into the protected message store, which is the only way a
  // 常驻译文 outlives the paint. targetLanguage comes from 1.6.9's own script probe, and the answer is
  // formatted back into paragraphs. Pinned field by field because a missing one silently stops the persistence.
  assert.deepEqual(api.forwards()[0].payload,{text:'Hello',source:'signal',group:false,policyEpoch:0,
    messageId:'m1',targetLanguage:'zh-CN',purpose:'chat',context:'Hello',
    forceRefresh:false,attachmentOnly:false,localMessageRecord:false},'the incoming request carries 1.6.9 per-message fields');
  assert.equal(api.backs().length,1,'and a successful mount is followed by the second request 1.6.9 made');
  assert.equal(api.node('m1').textContent,'回译：Hello again','the 回译 line replaces the translation line in the same mounted node');
  assert.equal(api.nodes().length,1,'one node per message: the pair never stacks up as the scanner repeats');
});

/* ================================================ 2: the back request carries zh-CN over the translation */
test('the back request carries targetLanguage zh-CN over the translated text, not the original',async t=>{
  const api=mountPage(t,bubble('m2','Please review the draft before Friday'));
  api.state.results=[{ok:true,text:'请在周五之前审阅草稿'},{ok:true,text:'Please review the draft before Friday'}];
  await api.settle();
  const back=api.backs()[0].payload;
  assert.equal(back.text,'请在周五之前审阅草稿','its input is the translation that just landed on screen');
  assert.notEqual(back.text,'Please review the draft before Friday','never the original body a second time');
  assert.equal(back.targetLanguage,'zh-CN','and it overrides the configured send-target language');
  assert.equal(back.purpose,'chat','purpose chat selects stored.chatTranslationProvider at the route, like 1.6.9');
  assert.equal(back.group,false,'the group flag travels with it so the route can apply the same rule');
  assert.equal(back.policyEpoch,0,'it carries the epoch it was decided under');
});

/* ============================================== 3: 发送回译 off ⇒ the second request is never issued */
test('backTranslationEnabled false issues no second request and leaves the translation alone',async t=>{
  const api=mountPage(t,bubble('m3','Hello'),{config:{backTranslationEnabled:false}});
  api.state.results=[{ok:true,text:'你好'}];
  await api.settle();
  assert.equal(api.forwards().length,1,'receiving still translates on its own switch');
  assert.equal(api.backs().length,0,'with 发送回译 off the layer must not reach the provider a second time');
  assert.equal(api.node('m3').textContent,'你好','and the translation stays visible, un-prefixed');
});

/* ====================================== 4: 群组回译 off hides the group bubble's whole line */
test('groupBackTranslationEnabled false takes the group line down instead of only the second request',async t=>{
  const api=mountPage(t,groupBubble('g1','Hello group')+bubble('p1','Hello private'),{config:{groupBackTranslationEnabled:false}});
  // Two answers for the two requests the private bubble really makes; the group one must not need a third,
  // because 1.6.9 asked nothing at all for it (allowed() returned false, so run() was never reached).
  api.state.results=[{ok:true,text:'私聊译文'},{ok:true,text:'私聊回译'}];
  await api.settle();
  assert.deepEqual(api.forwards().map(call=>call.payload.text),['Hello private'],'群组回译 is the whole gate for a group bubble: no request leaves the page');
  assert.equal(api.node('g1'),undefined,'so the group bubble shows no line at all');
  assert.ok(!api.host().includes('群聊译文'),'and nothing scripted for it can be on screen');
  assert.equal(api.backs().length,1,'the private message still gets its 回译 pass');
  assert.equal(api.backs()[0].payload.group,false,'and it is the non-group one');
  assert.equal(api.node('p1').textContent,'回译：私聊回译','while the private one shows its 回译 in the same node the translation used');
  // The other arm of the same switch, so the assertion above cannot be satisfied by a probe that simply
  // never reports a group message: with 群组回译 on the very same fixture asks once, flagged as a group.
  const on=mountPage(t,groupBubble('g0','Hello group'));
  on.state.results=[{ok:true,text:'群聊译文'},{ok:true,text:'群聊回译'}];
  await on.settle();
  assert.equal(on.forwards().length,1,'with the switch on the group bubble is asked once');
  assert.equal(on.forwards()[0].payload.group,true,'and the restored probe tells the route it is a group message');
  assert.equal(on.node('g0').textContent,'回译：群聊回译','with both switches open a group row keeps its 回译 line');
});

/* ================================================== 5: a failed back request says 回译暂时不可用 */
test('a failed back request shows 回译暂时不可用 instead of dropping silently',async t=>{
  const api=mountPage(t,bubble('m5','Hello'));
  api.state.results=[{ok:true,text:'你好'},new Error('offline')];
  await api.settle();
  assert.equal(api.backs().length,1,'the request really went out');
  assert.equal(api.node('m5').textContent,'回译暂时不可用','and its failure is what the user reads');
  assert.ok(!api.host().includes('你好'),'the dead 回译 line replaces the translation rather than appending to it');
});

/* =============================== 6: an answer that arrives after the epoch moved is never rendered */
test('a back-translation that arrives after the switches moved is not rendered',async t=>{
  const api=mountPage(t,bubble('m6','Hello'));
  let release;
  api.state.results=[{ok:true,text:'你好'},new Promise(resolve=>{release=resolve})];
  await api.settle();
  assert.equal(api.backs().length,1,'the back request was in flight when the switch moved');
  assert.equal(api.node('m6').textContent,'你好','and the translation is on screen under the old epoch');
  api.push(Object.assign({},api.state.config,{backTranslationEnabled:false}));
  assert.equal(api.epoch(),1,'the policy epoch did move');
  assert.equal(api.nodes().length,0,'forget() took the mounted node down with it…');
  release({ok:true,text:'晚到的回译'});
  await api.settle();
  assert.equal(api.nodes().length,0,'…so the answer that lands afterwards renders nothing at all');
  api.state.config=Object.assign({},api.state.config,{backTranslationEnabled:true});
  api.push(api.state.config);
  api.state.results=[{ok:true,text:'你好'},{ok:true,text:'正常回译'}];
  await api.settle();
  assert.equal(api.node('m6').textContent,'回译：正常回译','and only a fresh pass under the new epoch produces the 回译 line');
  assert.ok(!api.host().includes('晚到的回译'),'the late result is dropped, not parked somewhere plausible');
});

/* ======================= 7: a row that gains its author line re-decides and loses the line it had */
test('a bubble that only now renders its author line is re-read as a group message and goes quiet',async t=>{
  const api=mountPage(t,targetedBubble('late','Hello'),{config:{groupBackTranslationEnabled:false}});
  api.state.results=[{ok:true,text:'译文'},{ok:true,text:'回译内容'}];
  await api.settle();
  assert.equal(api.forwards().length,1,'as a private bubble it was asked once');
  assert.equal(api.backs().length,1,'and as a private bubble the back pass was allowed');
  assert.equal(api.node('late').textContent,'回译：回译内容','with its line on screen');
  // Now the same element grows the marker 8.36.0 renders once the author resolves. The switches did not move,
  // so no policy epoch fired: only a row that re-runs the probes can notice, which is what remembered.isGroup
  // is for. 1.6.9 recomputed allowed() every render and set style.display from it, so the line went away.
  const block=api.document.querySelector('.module-message');
  const avatar=api.document.createElement('div');
  avatar.className='module-message__author-avatar-container';
  block.appendChild(avatar);
  api.sandbox.window.Haituo.scan();
  await api.settle();
  assert.equal(api.forwards().length,1,'the re-decision asks nothing: 群组回译 off gates a group row before the provider');
  assert.equal(api.backs().length,1,'and no second request is issued for it either');
  assert.equal(api.node('late'),undefined,'the line the private verdict mounted is taken back down');
  assert.ok(!api.host().includes('回译内容'),'nothing of the old verdict stays on screen');
});

/* ============================================ 8: a quote body is never mistaken for the message body */
test('a quoted block whose markup uses the retired class is not translated as the message',async t=>{
  const api=mountPage(t,quotedBubble('q8'));
  api.state.results=[{ok:true,text:'你好'},{ok:true,text:'回译内容'}];
  await api.settle();
  assert.equal(api.forwards().length,1,'one message means one request, the quote is not its own attachment');
  assert.equal(api.forwards()[0].payload.text,'Hello','the body Signal actually emits travelled, not "Quoted words"');
  assert.equal(api.nodes().length,1,'and exactly one node is mounted for the whole message');
});

/* ============================ 9: the route layer keys its cache by targetLanguage, so no cache collision */
test('the receiving side keys the translation cache by targetLanguage, so a back request cannot reuse the forward entry',async ()=>{
  const forward={text:'Hello world',targetLanguage:'en',provider:'google-free',purpose:'input'};
  const back={text:'你好世界',targetLanguage:'zh-CN',provider:'google-free',purpose:'chat'};
  assert.notEqual(engine.haituoTranslationCacheKey(forward),engine.haituoTranslationCacheKey(back),'the per-request cache key carries targetLanguage (engine:118)');
  assert.notEqual(engine.haituoSharedChatCacheKey({...forward,messageScope:'chat-1'}),engine.haituoSharedChatCacheKey({...back,messageScope:'chat-1'}),'and so does the shared chat key (engine:123)');
  const sameAsBack={text:'你好世界',targetLanguage:'zh-CN',provider:'deepl',purpose:'chat'};
  assert.equal(engine.haituoSharedChatCacheKey(back),engine.haituoSharedChatCacheKey(sameAsBack),'the shared key is provider-blind, which is why the target has to be in it');
  const dir={text:'Hello world',targetLanguage:'en',provider:'google-free',purpose:'input'};
  assert.notEqual(engine.haituoSharedChatCacheKey(dir),engine.haituoSharedChatCacheKey(back),'a forward answer cached for this text is a different address from the back request over it');
});

/* ================== the real route, over a real settings record and a real protected store in a temp directory
 * Two tests drive this. 「the click updated the 常驻译文」 is a claim about what the message store ends up
 * holding, and a stub chosen by the code under test cannot answer that — so the store is the production module
 * (haituo-message-translations.js) and only the network provider is replaced, at the seam the engine documents.
 */
function realRoute(t){
  const noop=()=>{};
  const stub=target=>new Proxy(Object.assign({
    on:noop,once:noop,off:noop,removeListener:noop,emit:noop,send:noop,set:noop,get:()=>undefined,
    getPath:()=>directory,isReady:()=>true,isDone:()=>true,isDestroyed:()=>false,isMainFrame:()=>true,
    getURL:()=>'file:///index.html',insertCSS:noop,executeJavaScript:()=>Promise.resolve(),
    getAllWebContents:()=>[],getAllWindows:()=>[],setWindowOpenHandler:noop,
  },target||{}),{get:(obj,key)=>key in obj?obj[key]:(key==='then'?undefined:noop),set:(obj,key,value)=>{obj[key]=value;return true}});
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'haituo-backtranslate-'));
  const cacheFile=path.join(directory,'cache.json');
  const stored={
    autoTranslateIncoming:true,backTranslationEnabled:true,groupBackTranslationEnabled:true,
    targetLanguage:'en',myLanguage:'zh',chatTranslationProvider:'libre',inputTranslationProvider:'libre',
    endpoint:'http://127.0.0.1:9/libre',apiKey:'',timeoutMs:1000,translationPools:null,__v:1,
  };
  const settings={read:()=>stored,snapshot:()=>stored,redact:c=>c,unredact:c=>c,apply:()=>({ok:true}),
    broadcast:noop,onChange:noop,path:directory,cacheFile};
  const requests=[];
  // The provider seam: haituo-translate-engine.js:188 hands every service call to requestJSON, so replacing the
  // engine's own documented seam (moduleExports.Xp — see the comment above install(), 'a regression suite can
  // replace engine.Xp … and the production paths pick it up') proves what translateBody really sends, including
  // the target language, without a network or a retry budget.
  const realXp=engine.Xp;
  // `tag` is how the durable test makes the second provider answer differ from the first: 「重新翻译 updated
  // the 常驻译文」 is only provable if the two answers are distinguishable on disk.
  const state={tag:'译文'};
  engine.Xp=async e=>{
    requests.push({text:e.text,targetLanguage:e.targetLanguage,provider:e.provider,purpose:e.purpose});
    return {text:state.tag+'['+e.targetLanguage+']:'+String(e.text).slice(0,4),provider:e.provider};
  };
  const electron={app:stub({name:'海拓',getVersion:()=>'8.36.0',isPackaged:false}),ipcMain:stub({handle:()=>true,on:()=>true}),
    protocol:stub({registerSchemesAsPrivileged:()=>true,handle:()=>true}),
    webContents:stub({fromId:()=>stub({__haituoInjected:true,getURL:()=>'file:///index.html',isDestroyed:()=>false}),getAllWebContents:()=>[]}),
    net:stub({Response:function Response(body,init){this.body=body;this.init=init}}),
    session:stub({fromPartition:()=>stub({}),defaultSession:stub({})}),screen:stub({}),Menu:stub({}),shell:stub({}),
    dialog:stub({}),globalShortcut:stub({}),clipboard:stub({}),nativeImage:stub({}),safeStorage:stub({isEncryptionAvailable:()=>true})};
  // The real protected store, not a two-line stand-in: 「the 常驻译文 landed on disk」 is a claim about the writer
  // that owns the profile directory, and only the production module knows the write gate, the mkdir, the temp
  // file and the encrypted-then-plaintext fallback that haituo-protected-store.js:147 implements. safeStorage is
  // a stub here, so the round-trip check refuses to trust an encrypted payload and the file lands as plaintext
  // — the same path a machine with a broken keychain takes.
  const protectedStore=require('../src/app/js/haituo-protected-store.js').create({
    fs,path,electron,log:{info:noop,warn:noop,error:noop},
  });
  const ctx={profile:'signal-main',settings,protectedStore,electron,mainWindow:()=>null,windows:[],inject:()=>{},attach:noop,
    release:'1.7.5',protocol:'8.36.0',pkg:{version:'8.36.0',haituoVersion:'1.7.5'},
    log:{info:noop,warn:noop,error:message=>{throw Error('install logged '+message)}},bridge,errors:[]};
  const realLoad=Module._load;
  Module._load=function(request,parent,isMain){
    if(request==='electron')return electron;
    return realLoad.apply(this,arguments);
  };
  require(js('haituo-translate-routes.js')).install(ctx);
  const route=bridge.resolve('translate');
  assert.ok(route,'the page calls "translate" and the bridge resolves that spelling');
  t.after(()=>{engine.Xp=realXp;Module._load=realLoad;fs.rmSync(directory,{recursive:true,force:true})});
  return {route,state,directory,requests,stored,ctx,event:{contentsId:7,url:'file:///index.html'}};
}

/* ============================= 10: the real route honours the request target over the configured one */
test('translateBody lets the request targetLanguage override the configured one and routes chat by purpose',async t=>{
  const {route,requests,event,ctx}=realRoute(t);
    const forward=await route({text:'Hello world',source:'signal',group:false,policyEpoch:0,targetLanguage:'en',purpose:'input'},event,ctx);
    assert.equal(forward.text,'译文[en]:Hell','the configured send target reaches the provider');
    const back=await route({text:forward.text,source:'signal',group:false,policyEpoch:0,targetLanguage:'zh-CN',purpose:'chat',backTranslation:true},event,ctx);
    assert.equal(back.text,'译文[zh-CN]:译文[e','the request target beat stored.targetLanguage "en" (routes:245 spreads the request last)');
    assert.deepEqual(requests.map(request=>request.targetLanguage),['en','zh-CN'],'two distinct provider calls, in order');
    assert.deepEqual(requests.map(request=>request.provider),['libre','libre'],'and the chat provider the user configured is the one asked');
    assert.equal(requests[1].text,'译文[en]:Hell','the second call is fed the first answer, exactly like S_(translated, …) at old-preload.js:9341494');
    const again=await route({text:forward.text,source:'signal',group:false,policyEpoch:1,targetLanguage:'zh-CN',purpose:'chat',backTranslation:true},event,ctx);
    assert.equal(again.cached,true,'the repeat hit the cache the first back call wrote');
    assert.equal(requests.length,2,'no third provider call: the back entry lives beside the forward one, not on top of it');
});

/* ============== 14: 逐条消息 — the row itself carries the control, and a hidden row is still clickable
 * PARITY.md gap (audit row 逐条消息「翻译本条消息 / 重试翻译 / 更新常驻译文」) said the new renderer had only the
 * whole-screen schedule() pass and no per-row entry point. 1.6.9's message component (scripts/
 * signal-message-component-161.txt, `Ive`) rendered a button per message whose label, title and click argument
 * are all reproduced below — including the part his standing rule is about: the button exists even when a
 * switch has hidden the line, and every outcome prints a sentence on the row.
 */
test('a row the switches hide still carries its own 翻译 button, and the click translates it',async t=>{
  const api=mountPage(t,bubble('p1','Hello there'),{config:{autoTranslateIncoming:false}});
  await api.settle();
  assert.equal(api.forwards().length,0,'接收回译 off means the automatic pass never asks');
  assert.equal(api.nodes().length,0,'and no translation line is mounted');
  const strip=api.strip('p1');
  assert.ok(strip,'the row still has its .CaishengMessageTranslation control, 1.6.9 class name and all');
  assert.equal(strip.getAttribute('data-haituo-message-id'),'p1','and it names the message it belongs to');
  assert.equal(api.label('p1'),'翻译','the label ladder starts at 翻译 for a row with no line');
  assert.equal(api.title('p1'),'翻译本条消息','and the title says what the click will do');
  assert.equal(api.copySource('p1'),null,'the copy buttons come only with a translation, as Ive rendered them');
  assert.equal(api.action('p1').disabled,false,'an idle button is clickable');
  api.state.results=[{text:'你好',provider:'libre',attached:true}];
  api.click('p1');
  await api.settle();
  const [ask]=api.forwards();
  assert.ok(ask,'the click reached the route');
  assert.equal(ask.payload.messageId,'p1','it names the message, which is what makes the answer a 常驻译文 (engine:609)');
  assert.equal(ask.payload.purpose,'chat','as a chat translation, not an input translation');
  assert.equal(ask.payload.targetLanguage,'zh-CN','an English row asks for Chinese (HaituoIncomingTarget)');
  assert.equal(ask.payload.forceRefresh,false,'the first click is run(!!visible.translation) = run(false)');
  assert.equal(ask.payload.attachmentOnly,false,'a click is never a cache-only read');
  assert.equal(api.node('p1').textContent,'你好','the answer mounted into the reading line under the row');
  assert.equal(api.label('p1'),'重新翻译','and the button now describes what a second click does');
  assert.equal(api.title('p1'),'重新翻译并更新本条常驻译文');
});

/* ======================================= 15: the envelope the bridge actually answers with
 * haituo-bridge.js:150 resolves the route's own value, so a successful translation is {text,provider,cached,
 * attached} and never carries ok:true — only a thrown route answers {ok:false,error} with HTTP 500. The earlier
 * fixtures all handed the page {ok:true,…}, which is a shape the product cannot produce; mounting on result.ok
 * therefore looked perfect in this file and untranslated on his screen.
 */
test('a real bridge answer has no ok field, and the row still mounts from it',async t=>{
  const api=mountPage(t,bubble('g1','Hello there'));
  api.state.results=[{text:'你好',provider:'libre',cached:true,attached:true}];
  await api.settle();
  assert.equal(api.node('g1').textContent,'你好','no ok:true anywhere and the line still appeared');
  assert.equal(api.label('g1'),'重新翻译');
  assert.equal(api.copyResult('g1').textContent,'🌐','the copy row came up with the translation');
  assert.equal(api.statusText('g1'),'','and nothing is claiming a failure');
  // A forced click is the other half of the same claim: forceRefresh plus the smart retranslate service.
  api.state.results=[{text:'你好啊',provider:'google-free',attached:true}];
  api.click('g1');
  await api.settle();
  const forced=api.forwards()[1];
  assert.equal(forced.payload.forceRefresh,true,'the second click forces store:54 past the resident record');
  assert.equal(forced.payload.provider,'smart-retranslate','and names 1.6.9 provider literal for a retranslate');
  assert.equal(api.node('g1').textContent,'你好啊','the new answer replaced the line in place');
});

/* ============================ 16: every failure says something, and the row offers the retry itself */
test('a failed row prints why, relabels 重试翻译, and its retry really asks the route again',async t=>{
  const api=mountPage(t,bubble('f1','Hello there'));
  api.state.results=[{ok:false,error:'翻译服务超时，请检查网络'}];
  await api.settle();
  assert.equal(api.statusText('f1'),'翻译服务超时，请检查网络','the route message is shown as written, not swallowed');
  assert.equal(api.label('f1'),'重试翻译','and the button becomes the retry entry point');
  assert.equal(api.nodes().length,0,'a failure mounts no line');
  api.state.results=[{}];
  api.click('f1');
  await api.settle();
  assert.equal(api.asks('translate').length,2,'the click made a second request, not a repaint');
  assert.equal(api.statusText('f1'),'翻译失败，点击重试','an answer with neither text nor message still says 1.6.9 default');
  api.state.results=[{text:'你好',provider:'libre'}];
  api.click('f1');
  await api.settle();
  assert.equal(api.node('f1').textContent,'你好','and the same button completes the translation when the service does');
  assert.equal(api.statusText('f1'),'','with the failure line cleared');
});

/* ================= 17: a settings flip forgets the row verdicts — it must not also kill its button */
test('a switch flip clears the row verdicts but leaves its button able to translate again',async t=>{
  const api=mountPage(t,bubble('k1','Hello there'));
  api.state.results=[{text:'你好',provider:'libre'}];
  await api.settle();
  assert.equal(api.node('k1').textContent,'你好','the row answered while 接收回译 was on');
  assert.equal(api.label('k1'),'重新翻译');
  api.push(Object.assign({},api.state.config,{autoTranslateIncoming:false}));
  await api.settle();
  assert.equal(api.nodes().length,0,'forget() took the hidden line back down (renderer:456 unmount)');
  assert.ok(api.strip('k1'),'the control stayed on the row');
  api.state.results=[{text:'你好',provider:'libre'}];
  const before=api.asks('translate').length;
  api.click('k1');
  await api.settle();
  assert.ok(api.asks('translate').length>before,'the click re-read the forgotten row and asked again instead of doing nothing');
  assert.equal(api.node('k1').textContent,'你好');
});

/* ============================== 18: 📄 复制原文 / 🌐 复制译文, with the outcome written on the row */
test('the two copy buttons appear with the translation and each says what happened',async t=>{
  const api=mountPage(t,bubble('c1','Hello there'));
  const copied=[];
  api.window.navigator={clipboard:{writeText:value=>{copied.push(value);return Promise.resolve(value)}}};
  api.state.results=[{text:'你好，朋友',provider:'libre'}];
  await api.settle();
  assert.equal(api.copySource('c1').textContent,'📄','1.6.9 put the copies next to the line once one existed');
  assert.equal(api.copySource('c1').getAttribute('aria-label'),'复制原文');
  assert.equal(api.copyResult('c1').getAttribute('aria-label'),'复制译文');
  api.click('c1','result');
  await api.settle();
  assert.deepEqual(copied.slice(-1),['你好，朋友'],'the copy took the line on screen, not the source words');
  assert.equal(api.statusText('c1'),'译文已复制','and the row said so');
  api.click('c1','source');
  await api.settle();
  assert.deepEqual(copied.slice(-1),['Hello there'],'the other button took the original');
  assert.equal(api.statusText('c1'),'原文已复制');
  delete api.window.navigator;
  api.click('c1','source');
  await api.settle();
  assert.equal(api.statusText('c1'),'原文复制失败：本机没有剪贴板接口','a world without the interface reports that instead of doing nothing');
});

/* ============ 19: 「更新本条常驻译文」 proved on the production store, on disk
 * The claim a button makes is about what the message store ends up holding, and a page-side stub cannot answer
 * that. So this drives the real route (realRoute) with the real haituo-message-translations.js store in a temp
 * directory, and replaces only the network provider seam the engine documents.
 */
test('the real route makes a chat answer a durable 常驻译文 a forced click rewrites and a plain repeat reads back',async t=>{
  const {route,state,directory,requests,event,ctx}=realRoute(t);
  const {address}=require('../src/app/js/haituo-message-translations.js');
  const messageId='m-durable';
  const identity={platform:'signal',account:'signal-main',messageId};
  const request={text:'Hello there',source:'signal',group:false,purpose:'chat',targetLanguage:'zh-CN',messageId};
  const where=path.join(directory,'Haituo','message-translations-v1');
  const a=address(identity,request);
  const file=path.join(where,a.account,a.bucket+'.json');
  const onDisk=()=>JSON.parse(fs.readFileSync(file,'utf8')).entries[a.key].text;
  // The row a switch hides asks for the stored line only — Ive sent attachmentOnly:!force&&!enabled.
  const cold=await route(Object.assign({},request,{attachmentOnly:true}),event,ctx);
  assert.equal(cold.notFound,true,'nothing is resident yet, so the cache-only read says so (store:53)');
  assert.equal(requests.length,0,'and a read-only probe never spends a provider call');
  const first=await route(request,event,ctx);
  assert.equal(first.text,'译文[zh-CN]:Hell','the fresh answer came from the configured chat service');
  assert.equal(first.attached,true,'and the route reports it committed as 常驻译文');
  assert.ok(fs.existsSync(file),'the record is a real file under the profile store, not only a memory map');
  assert.equal(onDisk(),'译文[zh-CN]:Hell');
  // The button that promises 重新翻译并更新本条常驻译文 has to keep that promise.
  state.tag='新译文';
  const forced=await route(Object.assign({},request,{forceRefresh:true,provider:'smart-retranslate'}),event,ctx);
  assert.equal(forced.text,'新译文[zh-CN]:Hell','a forced click goes past the stored record (store:54)');
  assert.equal(onDisk(),'新译文[zh-CN]:Hell','and the durable record now holds the new answer');
  assert.equal(requests.length,2,'two provider calls in all: the read-only probe was neither of them');
  const again=await route(request,event,ctx);
  assert.equal(again.cached,true,'a plain repeat after that is served from the 常驻 record');
  assert.equal(again.text,'新译文[zh-CN]:Hell');
  assert.equal(requests.length,2,'no third provider call, so a reopened conversation costs nothing');
  const warm=await route(Object.assign({},request,{attachmentOnly:true}),event,ctx);
  assert.equal(warm.text,'新译文[zh-CN]:Hell','and the hidden-row read path now finds the line it was waiting for');
});

/* =========================== 11: a sent bubble answers to 发送回译 and is asked exactly once */test('an outgoing bubble is gated by backTranslationEnabled, asked once and mounted plainly',async t=>{
  const off=mountPage(t,outgoingBubble('s1','我在会上'),{config:{backTranslationEnabled:false}});
  off.state.translate=()=>({ok:true,text:'不应调用'});
  await off.settle();
  assert.equal(off.asks('translate').length,0,'1.6.9 hid a sent bubble with 发送回译 off, so nothing reaches the route');
  assert.equal(off.nodes().length,0,'and no line is mounted for it');
  // Same row, switch back on. The flip bumps the policy epoch, which is the honest way to re-run the scan:
  // forget() clears the per-row verdicts, exactly as a 1.6.9 settings save fired
  // haituo-translation-policy-change and remounted Ive.
  off.state.config=Object.assign({},off.state.config,{backTranslationEnabled:true});
  off.push(off.state.config);
  off.state.results=[{ok:true,text:'I am in a meeting'}];
  await off.settle();
  assert.equal(off.forwards().length,1,'with 发送回译 on the sent bubble gets exactly one request');
  assert.equal(off.backs().length,0,'and never the chained second pass: Ive asked once (old-preload.js:962410)');
  assert.equal(off.node('s1').textContent,'I am in a meeting','mounted plainly, without the 回译： prefix a received row uses');
  assert.equal(off.epoch(),1,'the flip did move the epoch, so the verdict above was made under the new switches');
  // The other shape 1.6.9 probed — the modifier only on the container — has to behave identically.
  const both=mountPage(t,outgoingContainerBubble('s2','Hello there'),{config:{backTranslationEnabled:false}});
  both.state.translate=()=>({ok:true,text:'不应调用'});
  await both.settle();
  assert.equal(both.asks('translate').length,0,'the container class alone is enough to recognise a sent bubble');
});

/* ==================== 12: 接收回译 hides received bubbles only, never the sent one */
test('autoTranslateIncoming off leaves received bubbles silent and keeps the sent row on its own switch',async t=>{
  const api=mountPage(t,bubble('r3','Hello')+outgoingBubble('s3','我在会上'),{config:{autoTranslateIncoming:false}});
  api.state.results=[{ok:true,text:'会议中'}];
  await api.settle();
  assert.deepEqual(api.forwards().map(call=>call.payload.text),['我在会上'],'接收回译 names the received bubbles only; the sent row answers to 发送回译');
  assert.equal(api.node('r3'),undefined,'and a received bubble with its switch off shows nothing');
  assert.equal(api.node('s3').textContent,'会议中','while the sent bubble still shows its line');
  assert.equal(api.backs().length,0,'a sent bubble is never chained a second request, whatever the switches say');
});

/* ========================================= preflight: the offsets every selector claim above rests on */
test('preflight: the 8.36.0 bytes carry the new markers and none of the old ones',()=>{
  const files=[];
  (function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const full=path.join(dir,entry.name);if(entry.isDirectory())walk(full);else files.push(full)}})(path.join(root,'src','app','bundles'));
  assert.ok(files.length>=30,'the shipped bundles are all measured, saw '+files.length+' files');
  const offsets=needle=>files.map(file=>[path.relative(root,file),fs.readFileSync(file,'utf8').indexOf(needle)]).filter(pair=>pair[1]!==-1);
  // Dead on this core: 1.6.9's three group probes and the retired body class. -1 in every bundle file, listed here
  // so a future publisher rename fails this test instead of quietly making group detection wrong again.
  for(const dead of ['module-message__authorDisplayName','module-message__modules__author-name','module-message__container--group']){
    assert.deepEqual(offsets(dead),[],dead+' must stay absent from the shipped bytes; it is only a WhatsApp/child fallback');
  }
  assert.deepEqual(offsets('module-message-body__text'),[],('.module-message-body__text is emitted by nothing we ship, so it is only ever a separate last-resort lookup (TEXT_SELECTORS[1]), never in the primary list'));
  // Live: the markers the fixtures above are built from, with the offsets measured in preload/main.js.
  const live={'module-message__author':2037563,'module-message__author-avatar-container':2055364,'module-message__text':2049818,
    'module-message__container--incoming':2068166,'module-message__container--outgoing':2068104,'module-message__container--targeted':2067940,
    'module-message__metadata':1669631,'module-message--outgoing':2071109};
  const main=offsets('module-message__author');
  assert.equal(main.length,1,'the message DOM lives in preload/main.js only');
  assert.equal(main[0][0],path.join('src','app','bundles','preload','main.js'));
  const bundle=fs.readFileSync(bundlePath,'utf8');
  for(const [selector,offset] of Object.entries(live)){
    assert.equal(bundle.indexOf(selector),offset,'bundle offset moved for '+selector+': measured '+bundle.indexOf(selector)+', expected '+offset);
  }
  assert.equal(fs.statSync(bundlePath).size,6920533,'the frozen bundle gate still holds these bytes');
  // And the layer must actually probe what the bytes emit, while keeping the old names as harmless fallbacks.
  for(const marker of ['.module-message__author-avatar-container','.module-message__author','.module-message__authorDisplayName',
    '.module-message__modules__author-name','.module-message__container--group','policy.allows("back"','回译：','回译暂时不可用','targetLanguage: "zh-CN"',
    // The direction half of 1.6.9's allowed(): both shapes have to stay probed, and a refused row has to take
    // its own line down rather than wait for a switch to move.
    '.module-message--outgoing','.module-message__container--outgoing','isOutgoingMessage','unmount(block)','isOutgoing']){
    assert.ok(rendererSource.includes(marker),'haituo-renderer.js lost '+marker);
  }
  assert.ok(!rendererSource.includes('回译：${'),'the prefix is written once, never rebuilt per render');
  assert.equal(bundle.indexOf('回译'),-1,'回译 is ours: nothing of it may be spliced into the publisher bundle');
});
