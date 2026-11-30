'use strict';
/*
语音转文字并翻译 + 划词复制 on the 8.36.0 injection layer — plain node:test, no jsdom.

Both features were preload-splice code in 1.6.9:
  * old-preload.js:21922-22017 `HaituoInstallSignalVoiceTranscription`, whose three failure sentences are the
    literals at :21937, :21952 and :21992, and whose success card is `.haituo-signal-voice-result` carrying
    原文：/译文： plus the 📄/🌐 copy buttons built at :21985-21990.
  * old-preload.js:231071-231085, the `window.__haituoSelectionCopyInstalled` keydown capture.
scripts/PARITY.md recorded both as missing from 1.7.5 (rows 语音失败提示 and 划词复制). These tests are what turns
that from "the file exists" into "the string a page runs really mounts the button, really says the three
sentences, and really writes the clipboard".

Harness style follows scripts/back-translation.test.cjs: the generated page source runs in a vm against a
hand-written fake DOM, so an assertion here fails for the same reason executeJavaScript would.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..');
const voice=require('../src/app/js/haituo-signal-voice.js');
const clipboardModule=require('../src/app/js/haituo-clipboard.js');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const settle=async rounds=>{for(let i=0;i<(rounds||60);i+=1)await wait(2)};
// A failure arm runs 1.6.9's real 60×150 ms media loop, so a fixed sleep has to be long enough for the slowest arm
// and still says nothing when the loop stops early. Waiting for the sentence is both faster and a stronger claim:
// the button really arrived at 失败，点击重试.
const failed=async(button,limit=3000)=>{for(let i=0;i<limit;i+=1){if(button.textContent==='失败，点击重试')return true;await wait(1)}return false};

// ------------------------------------------------------------- a DOM small enough to hold one voice note
const ATTRIBUTE=/\[([\w-]+)(?:([*^$|~]?)=)?"([^"]*)"(?:\s+i)?\]/gu;
const PRESENT=/\[([\w-]+)(?!\s*[*^$|~]?=)/gu;
function matchesPart(node,raw){
 const part=String(raw||'').trim();
 if(!part)return false;
 const tag=/^[a-zA-Z][\w-]*/u.exec(part);
 let rest=part;
 if(tag){if(node.tagName!==tag[0].toUpperCase())return false;rest=part.slice(tag[0].length)}
 for(const cls of rest.matchAll(/\.([\w-]+)/gu))if(!node._classes.has(cls[1]))return false;
 for(const [,key,op,value] of rest.matchAll(ATTRIBUTE)){
  const have=node.getAttribute(key);
  if(have===null)return false;
  if(op==='*='){if(!String(have).toLowerCase().includes(String(value).toLowerCase()))return false}
  else if(op==='^='){if(!String(have).startsWith(String(value)))return false}
  else if(String(have)!==String(value))return false;
 }
 for(const [,key] of rest.matchAll(PRESENT))if(node.getAttribute(key)===null)return false;
 return true;
}
function matches(node,selector){return String(selector).split(',').some(part=>matchesPart(node,part))}
function element(tag,owner){
 const node={
  tagName:String(tag||'div').toUpperCase(),_ownText:'',children:[],_parent:null,_attrs:new Map(),_classes:new Set(),
  style:{},dataset:{},_listeners:{},
  get classList(){return{contains:c=>this._classes.has(c),add:c=>this._classes.add(c),remove:c=>this._classes.delete(c)}},
  get className(){return[...this._classes].join(' ')},
  set className(value){this._classes=new Set(String(value||'').split(/\s+/u).filter(Boolean))},
  get textContent(){return this._ownText+this.children.map(child=>child.textContent).join('')},
  set textContent(value){for(const child of this.children)child._parent=null;this.children.length=0;this._ownText=String(value)},
  setAttribute(key,value){this._attrs.set(key,String(value))},
  getAttribute(key){return this._attrs.has(key)?this._attrs.get(key):null},
  // HTMLMediaElement.src is a reflected property, and the layer reads the property (`audio.currentSrc || audio.src`)
  // the way 1.6.9 did, so a fixture that only stores the attribute would time out on a note that is really there.
  // currentSrc stays unset on purpose: the browser fills it only after it has selected a resource.
  get src(){return this._attrs.has('src')?this._attrs.get('src'):''},
  set src(value){this.setAttribute('src',value)},
  appendChild(child){if(child._parent&&child._parent!==this)child.remove();child._parent=this;this.children.push(child);return child},
  append(...kids){for(const kid of kids)this.appendChild(kid)},
  remove(){const at=this._parent;if(!at)return;const i=at.children.indexOf(this);if(i>=0)at.children.splice(i,1);this._parent=null},
  replaceWith(next){const at=this._parent;if(!at)return;const i=at.children.indexOf(this);at.children[i]=next;next._parent=at;this._parent=null},
  closest(selector){let at=this;while(at){if(matches(at,selector))return at;at=at._parent}return null},
  querySelector(selector){return this.querySelectorAll(selector)[0]||null},
  querySelectorAll(selector){const found=[];const walk=at=>{for(const child of at.children){if(matches(child,selector))found.push(child);walk(child)}};walk(this===owner?owner.documentElement:this);return found},
  addEventListener(type,handler){(this._listeners[type]=this._listeners[type]||[]).push(handler)},
  removeEventListener(){},
  dispatch(type,event={}){const carry={preventDefault(){event._defaultPrevented=true},stopPropagation(){},stopImmediatePropagation(){},target:this,...event};for(const handler of this._listeners[type]||[])handler(carry);return event},
  getBoundingClientRect(){return{left:120,top:300,width:44,height:44,right:164,bottom:344}},
  click(){this.dispatch('click')},
  select(){owner._selected=this},
 };
 return node;
}
function makeDocument(){
 const doc={_listeners:{}};
 doc.documentElement=element('html',doc);
 doc.body=element('body',doc);
 doc.documentElement.appendChild(doc.body);
 doc.createElement=tag=>element(tag,doc);
 doc.querySelectorAll=selector=>{const found=[];const walk=at=>{for(const child of at.children){if(matches(child,selector))found.push(child);walk(child)}};walk(doc.documentElement);return found};
 doc.querySelector=selector=>doc.querySelectorAll(selector)[0]||null;
 doc.execCommand=command=>{doc._commands=(doc._commands||[]).concat(command)};
 doc.addEventListener=(type,handler)=>{(doc._listeners[type]=doc._listeners[type]||[]).push(handler)};
 doc.dispatch=(type,event={})=>{const carry={preventDefault(){event._defaultPrevented=true},stopPropagation(){},stopImmediatePropagation(){},...event};for(const handler of doc._listeners[type]||[])handler(carry);return event};
 // A voice note is a `.module-message` whose attachment holds the play control, in the shape the frozen
 // bundle renders (module-message__audio-attachment and its __controls row).
 doc.audioBubble=(extra=[])=>{
  const mount=element('div',doc);
  mount.className='module-message__audio-attachment';
  const trigger=element('button',doc);
  trigger.setAttribute('aria-label','Play audio');
  mount.appendChild(trigger);
  for(const child of extra)mount.appendChild(child);
  const message=element('div',doc);
  message.className='module-message';
  message.appendChild(mount);
  doc.body.appendChild(message);
  return {mount,trigger};
 };
 return doc;
}
function page(options={}){
 const document=makeDocument();
 const calls=[];
 const fakeFileReader=function FileReader(){
  this.readAsDataURL=blob=>{
   const self=this;
   setTimeout(()=>{
    self.result='data:'+(blob&&blob.type?blob.type:'audio/ogg')+';base64,'+Buffer.from('voice-bytes').toString('base64');
    if(self.onload)self.onload();
   },0);
  };
 };
 const window={
  document,
  // noDoor models the real 1.7.5 failure this layer can hit and 1.6.9 could not: the page loaded, the injected
  // world exists, but haituo-boot never got its bridge, so window.Haituo has no call().
  Haituo:options.noDoor?{}:{
   call:(name,payload)=>{calls.push({name,payload});return options.call(name,payload)},
   incomingTarget:options.incomingTarget===undefined?(text=>/[㐀-鿿]/u.test(String(text))?'en':'zh-CN'):options.incomingTarget,
  },
  navigator:options.navigator||{},
  setTimeout:(fn,ms)=>setTimeout(fn,Math.min(ms||0,1)),
  clearTimeout:(id)=>clearTimeout(id),
  console,
  btoa:text=>Buffer.from(text,'binary').toString('base64'),
  getSelection:options.getSelection,
  MediaRecorder:options.MediaRecorder,
  MutationObserver:options.noObserver?undefined:function Observer(){this.observe=()=>{}},
  fetch:options.fetch,
 };
 const context=vm.createContext({
  window,document,setTimeout:window.setTimeout,clearTimeout:window.clearTimeout,console,navigator:window.navigator,
  Blob:options.Blob||function Blob(parts){this.size=1024;this.type='audio/webm'},
  FileReader:options.FileReader||fakeFileReader,
  MediaRecorder:window.MediaRecorder,fetch:window.fetch,btoa:window.btoa,
 });
 context.globalThis=window;
 Object.defineProperty(context,'window',{get:()=>window,configurable:true});
 Object.defineProperty(context,'document',{get:()=>document,configurable:true});
 return {document,window,calls,context,run:source=>vm.runInContext(source,context)};
}

test('the layer carries 1.6.9’s own sentences and the class 8.36.0 really renders',()=>{
 const bundle=fs.readFileSync(path.join(root,'src','app','bundles','preload','main.js'),'utf8');
 assert.ok(bundle.includes('module-message__audio-attachment'),'the frozen bundle must still emit the class this scans for');
 assert.ok(bundle.includes('module-message__audio-attachment__controls'),'and the control row the play button lives in');
 const source=voice.source();
 for(const literal of [voice.NO_MEDIA,voice.READ_FAILED,voice.ANY_FAILED,voice.NO_DOOR,'语音转文字并翻译','原文：','译文：','复制语音转写原文','复制语音译文','失败，点击重试','识别中…','翻译中…']){
  assert.ok(source.includes(literal),'the page string must carry '+literal+' verbatim, because that is the sentence a report quotes back');
 }
 assert.equal(source.includes('window.SignalContext'),false,'the injected world has no SignalContext; the door is window.Haituo.call');
 assert.match(source,/haituo.call/u);
 // A payload assembled as "("+fn+");" parses happily and runs nothing at all, so both strings are checked for the
 // call itself rather than trusted to have one. This caught a real defect in selectionCopySource().
 assert.match(source,/\)\(\{[\s\S]*"noMedia"[\s\S]*\}\);$/u,'the voice string must invoke itself with its config');
});

test('one button per voice note, and never a second one on the same bubble',()=>{
 const x=page({call:()=>({ok:false})});
 x.document.audioBubble();
 x.document.audioBubble();
 x.run(voice.source());
 assert.equal(x.document.querySelectorAll('.haituo-signal-voice-transcribe').length,2);
 const first=x.document.querySelectorAll('.haituo-signal-voice-transcribe')[0];
 assert.equal(first._parent._classes.has('module-message__audio-attachment'),true,'mounted inside the audio attachment, as 1.6.9 mounted it');
 assert.equal(first.textContent,'语音转文字并翻译');
 assert.equal(x.window.Haituo.voice.installed,true,'and the layer announces itself, so a blank pane is diagnosable');
 x.window.Haituo.voice.scan();
 x.window.Haituo.voice.scan();
 assert.equal(x.document.querySelectorAll('.haituo-signal-voice-transcribe').length,2,'a rescan must not stack a second button on one note');
});

test('the network capture path transcribes, translates, and puts both lines on screen',async()=>{
 const bytes=new Uint8Array(Array.from({length:1200},(_,i)=>i%251));
 const seen=[];
 const copies=[];
 const x=page({navigator:{clipboard:{writeText:text=>{copies.push(text);return Promise.resolve()}}},call:async(name,payload)=>{
  seen.push(name);
  if(name==='capture-voice-media')return payload&&payload.muteOnly!==undefined?{ok:true}:{ok:true,bytes,mimeType:'audio/ogg'};
  if(name==='transcribe-audio')return {text:'hello there'};
  if(name==='translate')return {text:'你好'};
  return {ok:false,error:'unexpected '+name};
 }});
 x.document.audioBubble();
 x.run(voice.source());
 const button=x.document.querySelectorAll('.haituo-signal-voice-transcribe')[0];
 assert.ok(button,'the button has to exist before a click can prove anything');
 button.dispatch('click');
 await settle();
 const result=x.document.querySelectorAll('.haituo-signal-voice-result')[0];
 assert.ok(result,'the button must be replaced by the result card');
 assert.match(result.textContent,/原文：hello there/u);
 assert.match(result.textContent,/译文：你好/u);
 assert.deepEqual(result.querySelectorAll('button').map(child=>child.textContent),['📄','🌐'],'the two copy buttons 1.6.9 shipped');
 assert.equal(button._parent,null,'and the button itself is off the tree');
 assert.equal(seen.filter(name=>name==='capture-voice-media').length,3,'mute, capture, unmute — exactly three, in that order');
 assert.deepEqual(seen.slice(0,1),['capture-voice-media'],'the page is muted before anything plays');
 assert.equal(seen[seen.length-1],'capture-voice-media','and unmuted whatever happened');
 const transcribe=x.calls.filter(call=>call.name==='transcribe-audio')[0];
 assert.equal(transcribe.payload.base64,Buffer.from(bytes).toString('base64'),'bytes cross the bridge as base64, which both doors can carry');
 assert.equal(transcribe.payload.fileName,'voice.ogg');
 assert.equal(x.calls.filter(call=>call.name==='translate')[0].payload.targetLanguage,'zh-CN','a voice note uses the same language rule as a bubble');
 result.querySelectorAll('button')[0].dispatch('click');
 await settle(6);
 assert.deepEqual(copies,['hello there'],'the 📄 button copies the transcript, the 🌐 button the translation');
 result.querySelectorAll('button')[1].dispatch('click');
 await settle(6);
 assert.deepEqual(copies,['hello there','你好']);
});

test('with no capture and no playable audio the button says why, after the real retry loop',async()=>{
 let clicks=0;
 const x=page({call:async(name,payload)=>{
  if(payload&&payload.muteOnly!==undefined)return {ok:true};
  return {ok:false};
 }});
 const {trigger}=x.document.audioBubble();
 trigger.click=()=>{clicks+=1};
 x.run(voice.source());
 const button=x.document.querySelectorAll('.haituo-signal-voice-transcribe')[0];
 button.dispatch('click');
 assert.ok(await failed(button),'the retry loop has to end on the sentence, not run forever');
 assert.equal(button.textContent,'失败，点击重试','a failed note still offers the click again');
 assert.equal(button.title,voice.NO_MEDIA,'and names the reason 1.6.9 named: '+voice.NO_MEDIA);
 assert.ok(clicks>=2,'the 60×150 ms loop clicked to wake the media, measured '+clicks+' clicks');
 assert.equal(x.document.querySelectorAll('.haituo-signal-voice-result').length,0,'no card on a failure');
});

test('an audio element that is there gets read, and a route error keeps its own sentence',async()=>{
 const cases=[
  {transcribe:{ok:false,error:'请先填写Keppl、Groq或OpenAI语音识别 API Key'},expect:'请先填写Keppl、Groq或OpenAI语音识别 API Key'},
  {transcribe:{ok:false},expect:voice.ANY_FAILED},
 ];
 for(const testCase of cases){
  const x=page({call:async(name,payload)=>{
   if(payload&&payload.muteOnly!==undefined)return {ok:true};
   if(name==='transcribe-audio')return testCase.transcribe;
   return {ok:false};
  },fetch:async()=>({ok:true,blob:async()=>({size:900,type:'audio/ogg'})})});
  const audio=element('audio',x.document);
  audio.setAttribute('src','attachment://v1/voice.ogg');
  x.document.audioBubble([audio]);
  x.run(voice.source());
  const button=x.document.querySelectorAll('.haituo-signal-voice-transcribe')[0];
  button.dispatch('click');
  assert.ok(await failed(button),'the click has to end on the retry sentence');
  assert.equal(button.title,testCase.expect,'the route’s own message wins; the literal is only the fallback');
  assert.equal(button.textContent,'失败，点击重试');
 }
});

test('every failure leaves a sentence naming its own cause, and never a stuck button',async()=>{
 const arms=[
  // A note the page can see but not read: no fetch answer and no MediaRecorder, which is 1.6.9’s second literal.
  {name:'read',options:{call:async(name,payload)=>payload&&payload.muteOnly!==undefined?{ok:true}:{ok:false}},withAudio:true,expect:voice.READ_FAILED},
  // Nothing playable anywhere: the third sentence a report quotes, reached only after the real retry loop.
  {name:'media',options:{call:async(name,payload)=>payload&&payload.muteOnly!==undefined?{ok:true}:{ok:false}},withAudio:false,expect:voice.NO_MEDIA},
  // The bridge itself absent, so waiting for a download would be a lie. Not a 1.6.9 literal: its layer was the
  // preload and had no way to lack the channel.
  {name:'door',options:{noDoor:true},withAudio:false,expect:voice.NO_DOOR},
 ];
 for(const arm of arms){
  const x=page(arm.options);
  if(arm.withAudio){
   const audio=element('audio',x.document);
   audio.setAttribute('src','attachment://v1/voice.ogg');
   x.document.audioBubble([audio]);
  }else x.document.audioBubble();
  x.run(voice.source());
  const button=x.document.querySelectorAll('.haituo-signal-voice-transcribe')[0];
  button.dispatch('click');
  assert.ok(await failed(button),arm.name+' has to reach a sentence, not stay on 识别中…');
  assert.equal(button.title,arm.expect,arm.name+' says '+arm.expect);
  assert.equal(button.textContent,'失败，点击重试',arm.name+' offers the click again');
  assert.equal(button.disabled,false,arm.name+' does not leave the button disabled');
  assert.equal(x.document.querySelectorAll('.haituo-signal-voice-result').length,0,arm.name+' builds no card');
 }
 const noDoor=page({noDoor:true});
 noDoor.document.audioBubble();
 noDoor.run(voice.source());
 assert.equal(noDoor.window.Haituo.voice.installed,true,'the layer still announces itself with no door, so the badge can tell the two apart');
 const quiet=noDoor.document.querySelectorAll('.haituo-signal-voice-transcribe')[0];
 quiet.dispatch('click');
 assert.ok(await failed(quiet),'a page with no channel still ends on a sentence');
 assert.equal(noDoor.calls.length,0,'and a missing door is never asked for anything');
});

test('划词复制 writes the plain selection and leaves every other copy alone',async()=>{
 const source=clipboardModule.selectionCopySource();
 assert.match(source,/__haituoSelectionCopyInstalled/u,'the 1.6.9 marker name is kept so a parity grep still hits');
 assert.match(source,/\}\)\(\);$/u,'the copy string must invoke itself, not just declare a function');
 const written=[];
 const run=(selection,modifiers={},clipboard={writeText:text=>{written.push('api:'+text);return Promise.resolve()}})=>{
  const document=makeDocument();
  const box={value:'',style:{},select(){},remove(){}};
  document.createElement=tag=>tag==='textarea'?box:element(tag,document);
  document.execCommand=command=>{written.push('exec:'+command+':'+box.value)};
  const window={document,navigator:{clipboard},getSelection:()=>selection};
  const context=vm.createContext({window,document,console,Promise});
  vm.runInContext(source,context);
  const event={key:'c',ctrlKey:true,preventDefault(){event._defaultPrevented=true},stopPropagation(){},stopImmediatePropagation(){},...modifiers};
  document.dispatch('keydown',event);
  return {event,document};
 };
 const selected={isCollapsed:false,rangeCount:1,toString:()=>'选中的话'};
 const first=run(selected);
 assert.equal(written[0],'api:选中的话','the selected words, and none of the bubble chrome');
 assert.equal(first.event._defaultPrevented,true,'Signal’s own copy handler is cancelled, which is the point');
 const before=written.length;
 run({isCollapsed:true,rangeCount:0,toString:()=>'ignore me'});
 run({isCollapsed:false,rangeCount:1,toString:()=>'ignore me'},{altKey:true});
 run({isCollapsed:false,rangeCount:1,toString:()=>''});
 run({isCollapsed:false,rangeCount:1,toString:()=>'ignore me'},{ctrlKey:false});
 run({isCollapsed:false,rangeCount:1,toString:()=>'ignore me'},{key:'x'});
 assert.equal(written.length,before,'a collapsed range, an alt chord, empty text, no modifier or another key must fall through');
 // A clipboard that refuses, or is missing, may not mean nothing was copied.
 run(selected,{},null);
 const noApi={isCollapsed:false,rangeCount:1,toString:()=>'没有剪贴板接口'};
 const blocking=run(noApi,{},{});
 await wait(20);
 assert.ok(written.some(entry=>entry.startsWith('exec:copy:')),'the textarea fallback is what makes the copy real');
 void blocking;
});
