'use strict';
// Actual Chromium pointer input against two simultaneously mounted list surfaces.
// This page has no linked account: count clicks / focus / navigation and preserve the unread badge.
module.exports=async function archivePreview(E,installSource){
 const assert=require('node:assert/strict');
 const w=new E.BrowserWindow({show:true,width:800,height:600,webPreferences:{sandbox:true,contextIsolation:true}});
 const wc=w.webContents, ev=s=>wc.executeJavaScript(s);
 try{
  await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<div id="pane-side"><div role="row"><span data-testid="cell-frame-title">Inbox</span><span dir="auto">Other chat</span></div></div><section data-testid="drawer-left"><h2>已归档</h2><div role="grid" aria-label="已归档的聊天"></div></section>'));
  await ev(`window.isTelegram=()=>false;window.counts={click:0,focusin:0,pointerdown:0};for(const k of Object.keys(counts))document.addEventListener(k,()=>counts[k]++,true);
   window.cfg={document,window,delayMs:10,translate:async s=>'译：'+s};
   ${installSource}
   haituoInstallChatHoverPreview(cfg);void 0`);
  await ev(`(async()=>{
   const list=document.querySelector('[role=grid]');list.innerHTML='<div role="row" tabindex="0" data-chat-id="archive-fixture"><div data-testid="cell-frame-container"><span data-testid="cell-frame-title">Archived chat</span><span data-testid="cell-frame-secondary">first message</span></div><span data-testid="unread-badge">1</span></div>';
   const pause=()=>new Promise(r=>setTimeout(r,15));await pause();
   const msg=list.querySelector('[data-testid=cell-frame-secondary]'),b=list.querySelector('[data-testid=unread-badge]');
   msg.firstChild.data='second message';b.textContent='2';await pause();
   msg.textContent='third message';b.textContent='3';await pause();
   list.replaceChildren(list.firstElementChild.cloneNode(true));await pause();
  })()`);
  w.focus();wc.focus();const originalURL=wc.getURL();
  const xy=await ev(`(()=>{const r=document.querySelector('[data-testid=cell-frame-secondary]');const b=r.getBoundingClientRect();return {x:Math.round(b.x+2),y:Math.round(b.y+b.height/2)}})()`);
  wc.sendInputEvent({type:'mouseMove',x:4,y:420});wc.sendInputEvent({type:'mouseMove',...xy});
  const result=await ev(`(async()=>{const all=s=>Array.from(document.querySelectorAll(s),n=>n.textContent);for(let i=0;i<80;i++){if(all('.haituo-chat-preview-translation').includes('译：third message'))break;await new Promise(r=>setTimeout(r,30))}return {src:all('.haituo-chat-preview-source'),translations:all('.haituo-chat-preview-translation'),counts,unread:document.querySelector('[data-testid=unread-badge]').textContent,body:document.activeElement===document.body,url:location.href}})()`);
  const expected=['first message','second message','third message'];
  assert.deepEqual(result.src,expected);assert.deepEqual(result.translations,expected.map(v=>'译：'+v));assert.deepEqual(result.counts,{click:0,focusin:0,pointerdown:0});assert.equal(result.unread,'3');assert.equal(result.body,true);assert.equal(result.url,originalURL);assert.ok(result.url.startsWith('data:'));
  console.log('WA_ARCHIVE_HOVER_OK: 3 messages in order in a separate archive drawer after row remount; unread=3, zero clicks or focus. No linked account.');
 }finally{w.destroy()}
};
