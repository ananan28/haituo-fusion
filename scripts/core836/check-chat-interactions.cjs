'use strict';
// Run the actual linked preloads in Chromium with offline, non-account conversation rows.
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.join(__dirname,'../..');
const guest=fs.readFileSync(path.join(root,'src/app/js/caisheng-webview-preload.js'),'utf8'),renderer=fs.readFileSync(path.join(root,'.build/core-port/candidate/bundles/preload/main.js'),'utf8');
const part=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);assert(i>=0&&j>i,a);return s.slice(i,j)};
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{for(const platform of ['signal','whatsapp','telegram']){
 const w=new BrowserWindow({show:true,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});
 try{
 const rowClass='module-conversation-list__item--contact-or-conversation',text='A preview without opening the chat';
 const html=platform==='signal'?'<div class="'+rowClass+'"><span class="'+rowClass+'__content__header__name">Test</span><span class="'+rowClass+'__content__message__text">'+text+'</span></div>':platform==='whatsapp'?'<div id="pane-side"><div role="row"><span data-testid="cell-frame-title">Test</span><div><span dir="auto">'+text+'</span></div></div></div>':'<div id="LeftColumn"><div class="ListItem Chat"><span class="fullName">Test</span><div class="last-message">'+text+'</div></div></div>';
 const bubble='<div id="main"><div data-id="fixture"><span id="bodyText" class="selectable-text">body</span><button id="options"><span data-icon="down-context"></span></button></div></div>';
 await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html+bubble));const ev=code=>w.webContents.executeJavaScript(code);const setup=code=>ev(code+'\n;void 0');
 await setup('window.gestures=0;window.calls=0;document.addEventListener("click",()=>gestures++);window.SignalContext={caishengTranslate:()=>{calls++;return Promise.resolve({text:"预览译文"})}};');
 await setup('window.diag={events:[],errors:[]};for(const type of ["blur","focus","resize","scroll","visibilitychange","pointerover","pointerout"])window.addEventListener(type,()=>{if(diag.events.length<24)diag.events.push(type)},true);window.addEventListener("error",e=>diag.errors.push(e.message));');
 const selector=platform==='signal'?'.'+rowClass:platform==='whatsapp'?'[role=row]':'.Chat';
 if(platform==='signal'){await setup(renderer.slice(renderer.lastIndexOf('const haituoSignalChatPreviewInit =')));}
 else{await setup('var isTelegram=()=>'+(platform==='telegram')+',isWhatsApp=()=>!isTelegram(),settings={telegramTranslationEnabled:true,chatFontSize:6},forceWhatsAppDarkTheme=()=>{};'+part(guest,'function haituoInstallChatHoverPreview','// HAITUO_CHAT_PREVIEW_END')+';haituoInstallChatHoverPreview({document,window,delayMs:5,translate:SignalContext.caishengTranslate});');}
 await ev('(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));await new Promise(r=>setTimeout(r,250));return true})()');
 const xy=await ev('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:Math.floor(r.left+3),y:Math.floor(r.top+3)}})()');
 w.webContents.sendInputEvent({type:'mouseMove',x:4,y:200});w.webContents.sendInputEvent({type:'mouseMove',...xy});
 const state=await ev('(async()=>{for(let i=0;i<100;i++){const p=document.querySelector("[role=tooltip]");if(p?.textContent.includes("预览译文"))return [p.textContent,gestures,calls,document.activeElement===document.body];await new Promise(r=>setTimeout(r,30))}return null})()');
 if(!state||!state[0].includes(text)||state[1]!==0||state[2]!==1||!state[3]){
 const d=await ev('({diag,visibility:document.visibilityState,active:document.activeElement?.tagName,calls,gestures,tooltip:document.querySelector("[role=tooltip]")?.textContent??null,row:document.querySelector('+JSON.stringify(selector)+')?.textContent})');
 throw Error(platform+' hover failed '+JSON.stringify(d));
 }
 if(platform!=='signal'){
  await setup(part(guest,'function applyChatColor()','function applyTranslatorTheme()'));
  for(const px of [6,9,12,15,24])assert.equal(await ev('settings.chatFontSize='+px+';applyChatColor();getComputedStyle(document.querySelector("#bodyText")).fontSize'),px+'px');
 }
 }finally{w.destroy()}
}await require('./check-wa-archive-preview.cjs')(require('electron'),part(guest,'function haituoInstallChatHoverPreview','// HAITUO_CHAT_PREVIEW_END'));await require('./check-wa-clipboard.cjs')(require('electron'),guest);console.log('Three real DOM hover paths passed. Offline fixtures; no linked accounts.');app.quit()}).catch(e=>{console.error(e.message);app.exit(1)});
