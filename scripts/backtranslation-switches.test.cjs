'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('src/app/js/caisheng-webview-preload.js','utf8');
function policy(config,group,outgoing){const a=source.indexOf('function haituoMessageTranslationOn('),b=source.indexOf('let haituoTranslationPolicyEpoch',a),c=source.indexOf('function incomingTranslationOn(row)'),d=source.indexOf('\nfunction recentMessageNodes',c);const ctx={settings:config,webTranslationActive:()=>true,isGroupConversation:()=>group};vm.createContext(ctx);vm.runInContext(source.slice(a,b)+source.slice(c,d),ctx);return ctx.haituoMessageTranslationOn({closest:()=>outgoing?{}:null})}
test('actual WhatsApp message policy independently gates direct receive, sent and group messages',()=>{for(const receive of [true,false])for(const sent of [true,false])for(const groupEnabled of [true,false]){const cfg={autoTranslateIncoming:receive,backTranslationEnabled:sent,groupBackTranslationEnabled:groupEnabled};assert.equal(policy(cfg,false,false),receive);assert.equal(policy(cfg,false,true),sent);assert.equal(policy(cfg,true,false),groupEnabled);assert.equal(policy(cfg,true,true),groupEnabled&&sent)}});
function preview(){const a=source.indexOf('async function updateBackTranslation('),b=source.indexOf('\nfunction mediaSendButton',a);const requests=[],shown=[];const composer={isConnected:true};const ctx={settings:{backTranslationEnabled:true},backTranslationGeneration:0,backTranslationComposer:null,backTranslationExpectedText:'',backTranslationOutgoingMatches:0,activeComposer:composer,normalized:s=>s.trim(),read:()=> 'English',findComposer:()=>composer,countMatchingOutgoingMessages:()=>0,showBackTranslationText:s=>shown.push(s),watchBackTranslationComposer:()=>{},setTimeout:()=>0,ipcRenderer:{invoke:()=>new Promise((resolve,reject)=>requests.push({resolve,reject}))},Promise,Error};ctx.hideBackTranslation=()=>{ctx.backTranslationGeneration++;shown.push('HIDDEN')};vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('function haituoModelError('),source.indexOf('async function translate(e)'))+source.slice(a,b),ctx);return{ctx,requests,shown,composer}}
test('composer backtranslation off starts no provider or fallback request',async()=>{const x=preview();x.ctx.settings.backTranslationEnabled=false;await x.ctx.updateBackTranslation('English');assert.equal(x.requests.length,0)});
test('switching off a pending composer request prevents fallback and result display',async()=>{const x=preview();const task=x.ctx.updateBackTranslation('English');x.ctx.settings.backTranslationEnabled=false;x.requests[0].reject(Error('network'));await task;assert.equal(x.requests.length,1);assert.ok(!x.shown.some(s=>s.startsWith('回译：')))});
test('stale preview completion cannot hide the newer preview after off/on',async()=>{const x=preview();const first=x.ctx.updateBackTranslation('English');x.ctx.backTranslationGeneration++;const second=x.ctx.updateBackTranslation('English');x.requests[1].resolve({text:'new'});await second;x.requests[0].resolve({text:'old'});await first;assert.equal(x.shown.at(-1),'回译：new');assert.ok(!x.shown.includes('HIDDEN'))});

test('WhatsApp chat envelope wins over the previous header and nested direction is detected',()=>{
 const ctx={settings:{autoTranslateIncoming:true,backTranslationEnabled:false,groupBackTranslationEnabled:false},
  document:{querySelector:()=>null,querySelectorAll:()=>[]},isTelegram:()=>false,isWhatsApp:()=>true,webTranslationActive:()=>true};
 vm.runInNewContext(source.slice(source.indexOf('function isWhatsAppGroupConversation'),source.indexOf('let haituoTranslationPolicyEpoch'))+
  source.slice(source.indexOf('function incomingTranslationOn(row)'),source.indexOf('function recentMessageNodes')),ctx);
 const row=(id,out=false)=>({getAttribute:()=>id,closest:()=>null,querySelector:()=>out?{}:null});
 const allowed=ctx.haituoMessageTranslationOn;
 assert.equal(allowed(row('false_123@g.us_MSG_4@lid')),false);
 assert.equal(allowed(row('false_123@lid_MSG')),true);
 assert.equal(allowed(row('true_123@c.us_MSG')),false);
 assert.equal(allowed(row('opaque',true)),false);
 ctx.settings.autoTranslateIncoming=false;ctx.settings.groupBackTranslationEnabled=true;
 assert.equal(allowed(row('false_123@g.us_MSG_4@lid')),true);
 assert.equal(allowed(row('false_123@c.us_MSG')),false);
});
test('WhatsApp native and quick shortcuts honour disabled state without swallowing spaces or sending',()=>{
 let quickKey,nativeKey;
 const ctx={settings:{backTranslationEnabled:false},quick:{addEventListener:(_,fn)=>quickKey=fn},
 document:{addEventListener:(_,fn)=>nativeKey=fn},composerFrom:()=>({}),spaces:0,spaceAt:0,
 quickSpaceCount:0,quickSpaceAt:0,runQuick:record,run:record};
 const calls=[];function record(...args){calls.push(args)}
 const start=source.indexOf('quick.addEventListener("keydown"');
 const end=source.indexOf('}, !0), refreshSettings()');
 vm.runInNewContext(source.slice(start,source.indexOf('}, !0), quickTranslate.type',start)+6)+';\n'+
  source.slice(source.lastIndexOf('document.addEventListener("keydown"',end),end+6),ctx);
 for(const key of [quickKey,nativeKey]){
  let blocked=0;
  const space=()=>key({key:' ',preventDefault(){blocked++},stopImmediatePropagation(){},stopPropagation(){}});
  ctx.settings.spaceTranslationEnabled=false;ctx.settings.backTranslationEnabled=false;calls.length=0;
  space();space();space();if(key===quickKey)key({key:'Enter'});
  assert.equal(blocked,0);assert.equal(calls.length,0);
  ctx.settings.spaceTranslationEnabled=true;space();space();space();
  assert.equal(blocked,1);assert.equal(calls.length,1);assert.equal(calls[0][0],false);
  if(key===quickKey)assert.equal(calls[0][1],false);
 }
});
test('literal translations keep questions distinct and preserve protected English identifiers',()=>{
 const {repair}=require('../src/app/js/haituo-literal.js');
 assert.equal(repair('How are you today?','zh-CN','你今天怎么样？'),'你今天怎么样？');
 assert.equal(repair('How was your day today?','zh-CN','你今天怎么样？'),'你今天过得怎么样？');
 assert.equal(repair('','en',"I’m here. Can't you see? John's car. https://a.test/don't"),"I am here. Can you not see? John's car. https://a.test/don't");
});

test('Chinese send guard blocks repeated attempts and releases immediately when disabled',()=>{
 const settings={},ctx={settings,toast:()=>{}};
 vm.runInNewContext(source.slice(source.indexOf('function haituoBlockedChinese('),source.indexOf('async function sendOnce(')),ctx);
 let stops=0;const event={preventDefault(){stops++},stopImmediatePropagation(){}};
 for(let i=0;i<2;i++)assert.equal(ctx.haituoBlockedChinese('hello你好',event),true);
 assert.equal(ctx.haituoBlockedChinese('hello',event),false);
 settings.blockChineseOutgoing=false;
 assert.equal(ctx.haituoBlockedChinese('你好',event),false);
 assert.equal(stops,2);
});

for(const telegram of [false,true])test('notification retains original conversation across reorder '+(telegram?'TG':'WA'),()=>{
 const opened=[],rows=[];
 const make=(id,count)=>({count,closest:()=>({getAttribute:()=>id}),querySelector(sel){
   if(sel.includes('cell-frame-container')||sel.includes('title'))return null;
   return this.count?{textContent:String(this.count)}:null;
 },scrollIntoView(){},dispatchEvent(){},click(){opened.push(id)}});
 const ctx={isTelegram:()=>telegram,crypto:require('node:crypto'),document:{querySelectorAll:()=>rows},MouseEvent:class{}};
 vm.runInNewContext(source.slice(source.indexOf('const haituoNotices='),source.indexOf('ipcRenderer.on("haituo:open-notified-chat"')),ctx);
 const a=make('first',0),b=make('second',0);rows.push(a,b);ctx.haituoNoticeRoute(false);
 a.count++;const first=ctx.haituoNoticeRoute(true);
 b.count++;const second=ctx.haituoNoticeRoute(true);
 rows.reverse();ctx.haituoOpenNotice(first);ctx.haituoOpenNotice(second);ctx.haituoOpenNotice(first);
 assert.deepEqual(opened,['first','second']);
 b.count++;const ambiguous=ctx.haituoNoticeRoute(true);rows.push(make('second',3));
 ctx.haituoOpenNotice(ambiguous);assert.equal(opened.length,2);
});
