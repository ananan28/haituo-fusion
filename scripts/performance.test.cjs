'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const src=fs.readFileSync('src/app/js/caisheng-webview-preload.js','utf8');
function section(a,b){
 const i=src.indexOf(a),j=src.indexOf(b,i);
 assert(i>=0&&j>i);return src.slice(i,j);
}
function guest(id){
 let now=90000,count=5,key='first',reads=0,checks=0;
 const host=[],direct=[],events={},timers={},pending=[];
 const ctx={Date:{now:()=>now},document:{hidden:true,querySelector:()=>true},
  process:{argv:['--caisheng-web-workspace='+id]},
  ipcRenderer:{sendToHost:(_,p)=>host.push(p),send:(_,p)=>direct.push(p)},
  isTelegram:()=>false,isWhatsApp:()=>true,getWhatsAppUnreadCount:()=>{checks++;return count},
  getWhatsAppIncomingKey:()=>key,getWhatsAppUnreadKey:()=>key,webPlatformLabel:()=>'WhatsApp',
  isWhatsAppArchivedSurface:()=>false,haituoNoticeRoute:()=>id,haituoPendingSettings:new Set(),
  window:{addEventListener:(k,f)=>events[k]=f},refreshSettings:()=>reads++,
  setInterval:(f,k)=>timers[k]=f,setTimeout:f=>pending.push(f)};
 vm.runInNewContext(section('let spaces = 0',';')+';const haituoNotices=new Map();'+
  section('let haituoLastUnreadReport','function installWhatsAppUnreadObserver')+
  section('let haituoRefreshInFlight','// Own only the message text subtree'),ctx);
 ctx.haituoCheckUnread();
 return {host,direct,events,pending,change:(k,n)=>{key=k;count=n;ctx.reportWhatsAppUnreadRealtime()},
  minute:async()=>{for(let i=1;i<=40;i++){now+=1500;timers[1500]();if(i%20===0)await timers[30000]()}
   return [checks-1,host.length-1,reads]}};
}
test('ten idle background accounts limit IPC and preserve same-count notifications and read resets',async()=>{
 const guests=Array.from({length:10},(_,i)=>guest('account'+i));
 for(const [i,g] of guests.entries()){
  assert.deepEqual(await g.minute(),[10,2,2]);
  for(let n=0;n<100;n++)g.change('next',5);
  assert.equal(g.pending.length,1);g.pending.shift()();
  assert.equal(g.host.at(-1).incomingChanged,true);
  assert.equal(g.direct.at(-1).id,'account'+i);
  g.change('next',0);g.pending.shift()();g.pending.shift()();
  assert.equal(g.host.at(-1).stableZero,true);
  g.events.online();assert.equal(g.pending.length,1);
 }
});
test('manual attachment hints exclude canceled paths, other conversations and raw errors',()=>{
 const source=fs.readFileSync('scripts/core836/port-renderer.py','utf8');
 const nodes=[];
 const ctx={document:{createElement:()=>({style:{},setAttribute(){}}),getElementById:()=>null,body:{appendChild:n=>nodes.push(n)}},
  jb:()=>1,window:{reduxStore:{getState(){}}},jA:class{},navigator:{onLine:true},setTimeout(){}};
 vm.runInNewContext(source.slice(source.indexOf('function htDownloadHint('),source.indexOf("'''.encode()+hook)",source.indexOf('function htDownloadHint('))),ctx);
 const run=(isManualDownload,conversationId)=>ctx.htDownloadHint({isManualDownload},{attributes:{conversationId}},{status:429,message:'private'},true);
 run(false,1);run(true,2);assert.equal(nodes.length,0);
 run(true,1);assert.equal(nodes[0].textContent,'附件下载限流，请稍后点击下载箭头重试');
 assert.match(source,/if\(!r.abortSignal.aborted\)htDownloadHint/);
});
test('history skips an unavailable endpoint while a healthy one continues',async()=>{
 const {run}=require('../src/app/js/haituo-translation-pools.js');
 const pools={primary:['down','healthy'].map(apiKey=>({provider:'openai',apiKey,model:'test'}))};
 let failed=0;
 for(let i=0;i<10;i++){
  const result=await run(pools,{purpose:'chat',messageId:'msg'+i,text:'hello'},async entry=>{
   if(entry.apiKey==='down'){failed++;throw Object.assign(Error('offline'),{status:503})}
   return {text:'ok'};
  });
  assert.equal(result.text,'ok');
 }
 assert.equal(failed,1);
});
test('HTTP date in a rate limit response is honored',async()=>{
 const {requestJSON}=require('../src/app/js/haituo-network.js');
 const until=new Date(Date.now()+40000).toUTCString();
 await assert.rejects(requestJSON(async()=>({ok:false,status:429,headers:{get:()=>until}}),
   'https://example.invalid',{},5000,async()=>{}),e=>e.status===429&&e.retryAfterMs>30000&&e.retryAfterMs<=40000);
});
