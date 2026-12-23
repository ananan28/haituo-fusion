'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),{test}=require('node:test');
const code=fs.readFileSync(require('node:path').join(__dirname,'../src/app/js/caisheng-webview-preload.js'),'utf8');
function part(a,b){const i=code.indexOf(a),j=code.indexOf(b,i);assert(i>=0&&j>i,a);return code.slice(i,j)}
function draft(){
 const composer={text:'old',isConnected:true},quick={value:'first',isConnected:true};
 let peer='one',active=composer,edit;
 const root={querySelector:()=>({getAttribute:()=> 'false_'+peer+'@lid_1'})};
 const ctx={document:{getElementById:()=>quick,querySelector:()=>root},location:{href:'test'},
  read:e=>e.text,findComposer:()=>active,normalized:x=>x,quickComposerSyncLock:0,
  setTimeout:fn=>{edit?.();fn()},quick,Event:class{},settings:{},haituoTranslationPolicyEpoch:0,
  busy:new Set(),quickActionPending:false,quickTranslate:{},quickRetranslate:{},a:{},s:{},toast(){},
  recentMessageNodes:()=>[],haituoBlockedChinese:()=>false,haituoWithoutQuickComposerSync:f=>f(),
  clearComposer:e=>e.text='',write:(e,v)=>e.text=v,haituoPairQuickComposer(){},hideBackTranslation(){}};
 vm.createContext(ctx);vm.runInContext(part('const haituoEditVersions','function haituoBlockedChinese')+
 part('const runQuick = async','\n    };')+'\n};this.run=runQuick;',ctx);
 return {ctx,composer,quick,settle:()=>ctx.settleComposer(composer,'old',true,ctx.haituoCaptureEdit(composer,quick)),
 change:fn=>edit=fn,peer:()=>peer='two',swap:x=>active=x};
}
test('switching chat or reusing a composer cancels stale writes',async()=>{
 for(const reuse of [true,false]){
  const d=draft(),next={isConnected:true,text:'second chat'};
  d.change(()=>reuse?d.peer():d.swap(next));await assert.rejects(d.settle());assert.equal(next.text,'second chat');
 }
});
test('typing while a translation is pending, including editing back to identical text, cancels the operation',async()=>{
 const d=draft();d.change(()=>d.ctx.haituoMarkEdit(d.composer));await assert.rejects(d.settle());
 const x=draft();x.ctx.translate=async()=>{x.quick.value='second';return 'translated'};
 await x.ctx.run(false,false);assert.equal(x.composer.text,'old');
});
test('send confirmation clears only the original draft, never the next message',async()=>{
 for(const edit of [true,false]){
  const d=draft();let sends=0;d.quick.dispatchEvent=()=>{};
  d.ctx.sendOnce=async()=>{sends++;if(edit)d.quick.value='second';d.composer.text='';return true};
  await d.ctx.run(false,true);assert.equal(sends,1);assert.equal(d.quick.value,edit?'second':'');
 }
});
test('notifications never guess a shared destination when two alerts arrive before unread counts',()=>{
 const rows=[],opened=[];
 const ctx={crypto:require('node:crypto'),isTelegram:()=>false,MouseEvent:class{},document:{querySelectorAll:()=>rows}};
 vm.runInNewContext(part('const haituoNotices=','ipcRenderer.on("haituo:open-notified-chat"'),ctx);
 const row=id=>({closest:()=>({getAttribute:()=>id}),querySelector:s=>s.includes('unread')?{textContent:'1'}:null,dispatchEvent(){},click:()=>opened.push(id),scrollIntoView(){}});
 const a=ctx.haituoNoticeRoute(true),b=ctx.haituoNoticeRoute(true);
 rows.push(row('A'));ctx.haituoNoticeRoute(false);rows.push(row('B'));ctx.haituoNoticeRoute(false);
 ctx.haituoOpenNotice(a);ctx.haituoOpenNotice(b);assert.deepEqual(opened,[]);
 const c=ctx.haituoNoticeRoute(true,'A'),d=ctx.haituoNoticeRoute(true,'B');
 rows.reverse();ctx.haituoOpenNotice(c);ctx.haituoOpenNotice(d);assert.deepEqual(opened,['A','B']);
});
test('history cache respects LRU and text budget, retries stop after three transient errors',()=>{
 const ctx={};vm.runInNewContext(part('function haituoBoundedMemo','function haituoInstallMessageScanner'),ctx);
 const store=new Map(),memo=ctx.haituoBoundedMemo(store,2,10);
 memo.set('x','abc');memo.set('y','nice');memo.get('x');memo.set('z','ok');assert.deepEqual([...store.keys()],['x','z']);
 memo.set('x','123456789');assert.deepEqual([...store.keys()],['x']);
 memo.set('z','1234567890');assert.equal(store.size,1);
 for(const err of ['未配置 API Key','余额不足','额度已用完','HTTP 403'])assert.equal(ctx.haituoRetryDelay(err,1),0);
 for(const err of ['限流','网络连接失败']){assert(ctx.haituoRetryDelay(err,1)>0);assert.equal(ctx.haituoRetryDelay(err,4),0)}
});
test('all 45 visible history rows run once with up to twelve workers',async()=>{
 const items=Array.from({length:45},(_,i)=>({n:String(i),t:{dataset:{}},conversation:'A',policyEpoch:1}));
 let active=0,max=0;const seen=new Set();
 const ctx={scrolling:false,haituoTranslationPolicyEpoch:1,haituoMessageTranslationOn:()=>true,conversationScope:()=>'A',haituoCurrentWebMessage:()=>true,
 isWhatsApp:()=>false,missing:items,applyTranslation(){},translateMessage:async n=>{active++;max=Math.max(active,max);seen.add(n);await Promise.resolve();active--;return n}};
 await vm.runInNewContext('(async()=>{'+part('const queue = missing;','\n        } finally {\n            regionScanBusy')+'})()',ctx);
 assert.equal(seen.size,45);assert.equal(max,12);assert(!code.includes('visibleMessages.splice('));
});
