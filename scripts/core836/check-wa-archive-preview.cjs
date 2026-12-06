'use strict';
// Actual Chromium pointer input against the conversation list 1.6.9 reads.
// This page has no linked account: count clicks / focus / navigation and preserve the unread badge.
module.exports=async function archivePreview(E,installSource){
 const assert=require('node:assert/strict');
 const w=new E.BrowserWindow({show:true,width:800,height:600,webPreferences:{sandbox:true,contextIsolation:true}});
 const wc=w.webContents, ev=s=>wc.executeJavaScript(s).catch(e=>{throw Error('page script failed: '+s.replace(/\s+/g,' ').slice(0,110)+' — '+e.message)});
 try{
  await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<style>body{margin:0}#pane-side{width:380px}[role=row]{width:360px}</style><div id="pane-side"><div role="row"><div><span data-testid="cell-frame-title">Inbox</span></div><div data-testid="cell-frame-secondary"><span dir="auto">Other chat</span></div></div><div role="row" tabindex="0" data-chat-id="archive-fixture"><div><span data-testid="cell-frame-title">Archived chat</span></div><div data-testid="cell-frame-secondary"><span dir="auto"></span></div><span data-testid="icon-unread-count">0</span></div></div><section data-testid="drawer-left"><h2>已归档</h2></section>'));
  await ev(`window.isTelegram=()=>false;window.counts={click:0,focusin:0,pointerdown:0};for(const k of Object.keys(counts))document.addEventListener(k,()=>counts[k]++,true);
   window.cfg={document,window,delayMs:10,translate:async s=>'译：'+s};
   ${installSource}
   haituoInstallChatHoverPreview(cfg);void 0`);
  // 1.6.9 records each snippet as the list mutates, but its scan is debounced, so the pauses have
  // to outlast that debounce or the accumulator only ever sees the newest line.
  const step=(text,count)=>ev(`(async()=>{const row=document.querySelector('[data-chat-id=archive-fixture]');
   row.querySelector('[data-testid=cell-frame-secondary] span').textContent=${JSON.stringify(text)};
   row.querySelector('[data-testid=icon-unread-count]').textContent=${JSON.stringify(String(count))};
   await new Promise(r=>setTimeout(r,260));return true})()`);
  await step('first message',1);await step('second message',2);
  await step('third message',3);
  await ev(`(()=>{const row=document.querySelector('[data-chat-id=archive-fixture]');const kids=[...row.children].map(node=>node.cloneNode(true));row.replaceChildren(...kids);return true})()`);
  await ev('new Promise(r=>setTimeout(r,260))');
  w.focus();wc.focus();const originalURL=wc.getURL();
  const xy=await ev(`(()=>{const r=document.querySelector('[data-chat-id=archive-fixture] [data-testid=cell-frame-secondary]');const b=r.getBoundingClientRect();return {x:Math.round(b.x+2),y:Math.round(b.y+b.height/2)}})()`);
  const probe='(()=>{const all=s=>Array.from(document.querySelectorAll(s),n=>n.textContent);return {src:all(".haituo-chat-preview-source"),translations:all(".haituo-chat-preview-translation"),counts,unread:document.querySelector("[data-testid=icon-unread-count]").textContent,body:document.activeElement===document.body,url:location.href}})()';
  let result=null;
  for(let attempt=0;attempt<6&&!result;attempt++){
   wc.sendInputEvent({type:'mouseMove',x:4,y:420});await new Promise(r=>setTimeout(r,60));
   wc.sendInputEvent({type:'mouseMove',...xy});
   for(let i=0;i<80&&!result;i++){await new Promise(r=>setTimeout(r,30));const hit=await ev(probe);if(hit.translations.includes('译：third message'))result=hit}
  }
  result=result??await ev(probe);
  const expected=['first message','second message','third message'];
  assert.deepEqual(result.src,expected);assert.deepEqual(result.translations,expected.map(v=>'译：'+v));assert.deepEqual(result.counts,{click:0,focusin:0,pointerdown:0});assert.equal(result.unread,'3');assert.equal(result.body,true);assert.equal(result.url,originalURL);assert.ok(result.url.startsWith('data:'));
  console.log('WA_ARCHIVE_HOVER_OK: 3 messages in order in the same left list after row remount; unread=3, zero clicks or focus. No linked account.');
 }finally{w.destroy()}
};
