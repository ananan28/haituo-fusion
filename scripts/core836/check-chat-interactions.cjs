'use strict';
// Run the actual linked preloads in Chromium with offline, non-account conversation rows.
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.join(__dirname,'../..');
const guest=fs.readFileSync(path.join(root,'src/app/js/caisheng-webview-preload.js'),'utf8'),renderer=fs.readFileSync(path.join(root,'.build/core-port/candidate/bundles/preload/main.js'),'utf8');
const part=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);assert(i>=0&&j>i,a);return s.slice(i,j)};
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{for(const platform of ['signal','whatsapp','telegram']){
 const w=new BrowserWindow({show:true,width:1200,height:800,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});
 try{
 const rowClass='module-conversation-list__item--contact-or-conversation',text='A preview without opening the chat';
 const style='<style>body{margin:0}.'+rowClass+'{width:340px}#pane-side{width:360px}.chatlist-chat{width:320px}</style>';
 const html=platform==='signal'?style+'<div class="'+rowClass+'"><span class="'+rowClass+'__content__header__name">Test</span><span class="'+rowClass+'__content__message__text">'+text+'</span></div>':platform==='whatsapp'?style+'<div id="pane-side"><div role="row"><div data-testid="cell-frame-container"><div><span data-testid="cell-frame-title">Test</span></div><div data-testid="cell-frame-secondary"><span dir="auto">'+text+'</span></div></div></div></div>':style+'<div class="chatlist-container"><div class="chatlist"><div class="ListItem chatlist-chat"><div class="peer"><span class="peer-title">Test</span></div><div class="second-line"><span class="subtitle">'+text+'</span></div></div></div></div>';
 const bubble='<div id="main"><div data-id="fixture"><span id="bodyText" class="selectable-text">body</span><button id="options"><span data-icon="down-context"></span></button></div></div>';
 await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html+bubble));const ev=code=>w.webContents.executeJavaScript(code).catch(e=>{throw Error(platform+' page script failed: '+code.replace(/\s+/g,' ').slice(0,110)+' — '+e.message)});const setup=code=>ev(code+'\n;void 0');
 await setup('window.gestures=0;window.clicks=[];window.calls=0;document.addEventListener("click",e=>{gestures++;if(clicks.length<4)clicks.push([e.target.tagName||e.target.id,e.target.className,e.detail,e.clientX,e.clientY,location.hash])},true);window.SignalContext={caishengTranslate:()=>{calls++;return Promise.resolve({text:"预览译文"})}};');
 await setup('window.diag={events:[],errors:[]};for(const type of ["blur","focus","resize","scroll","visibilitychange","pointerover","pointerout"])window.addEventListener(type,()=>{if(diag.events.length<24)diag.events.push(type)},true);window.addEventListener("error",e=>diag.errors.push(e.message));window.addEventListener("blur",e=>e.stopImmediatePropagation(),true);');
 const selector=platform==='signal'?'.'+rowClass:platform==='whatsapp'?'[role=row]':'.chatlist-chat';
 if(platform==='signal'){await setup(renderer.slice(renderer.lastIndexOf('const haituoSignalChatPreviewInit =')));}
 else{await setup('var isTelegram=()=>'+(platform==='telegram')+',isWhatsApp=()=>!isTelegram(),settings={telegramTranslationEnabled:true,chatFontSize:6},forceWhatsAppDarkTheme=()=>{};'+part(guest,'function haituoInstallChatHoverPreview','// HAITUO_CHAT_PREVIEW_END')+';haituoInstallChatHoverPreview({document,window,delayMs:5,translate:SignalContext.caishengTranslate});');}
 await ev('(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));await new Promise(r=>setTimeout(r,250));return true})()');
 const xy=await ev('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:Math.floor(r.left+3),y:Math.floor(r.top+3)}})()');
 // A real pointer enters the row and stays there; the preview must answer without a click.
 // Attempts only cover for the desktop deactivating mid-hover, which cancels the hover timer.
 const poll='(async()=>{const p=document.querySelector("[role=tooltip]");return p?.textContent.includes("预览译文")?[p.textContent,gestures,calls,document.activeElement===document.body]:null})()';
 let state=null;
 for(let attempt=0;attempt<6&&!state;attempt++){
  w.webContents.sendInputEvent({type:'mouseMove',x:4,y:200});await new Promise(r=>setTimeout(r,60));
  w.webContents.sendInputEvent({type:'mouseMove',...xy});
  for(let i=0;i<40&&!state;i++){await new Promise(r=>setTimeout(r,30));state=await ev(poll)}
 }
 if(!state||!state[0].includes(text)||state[1]!==0||state[2]!==1||!state[3]){
 const d=await ev('({diag,clicks,visibility:document.visibilityState,active:document.activeElement?.tagName,calls,gestures,tooltip:document.querySelector("[role=tooltip]")?.textContent??null,row:document.querySelector('+JSON.stringify(selector)+')?.textContent})');
 throw Error(platform+' hover failed '+JSON.stringify(d));
 }
 await setup('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));void 0');
 assert.equal(await ev('document.querySelector("[role=tooltip]")?1:0'),0,platform+' Escape closes the preview without touching the list');
 if(platform!=='signal'){
  await setup(part(guest,'function applyChatColor()','function applyTranslatorTheme()'));
  // 1.9.3 keeps the web-account bubble size inside 6–24px and falls back to 15 when unset.
  for(const [value,size] of [[3,6],[6,6],[9,9],[12,12],[15,15],[24,24],[28,24],[null,15]])assert.equal(
   await ev('settings.chatFontSize='+JSON.stringify(value)+';applyChatColor();getComputedStyle(document.querySelector("#bodyText")).fontSize'),size+'px',platform+' chat font '+value);
  // One setting drives every account: the shared style element must carry the chosen text colour
  // on the translated line and the two bubble colours on the WDS variables and legacy selectors.
  const css=await ev('settings.chatTextColor="#ff8800";settings.incomingBubbleColor="#001122";settings.outgoingBubbleColor="#334455";applyChatColor();document.getElementById("haituo-native-message-appearance").textContent');
  const color=await ev('getComputedStyle(document.querySelector("#bodyText")).color');
  assert.match(css,/--WDS-systems-bubble-surface-incoming:#001122/,'incoming bubble follows the shared setting: '+platform);
  assert.match(css,/--WDS-systems-bubble-surface-outgoing:#334455/,'outgoing bubble follows the shared setting: '+platform);
  assert.match(css,/#app \.message-in \[data-testid="msg-container"\],#app \.message-in \[data-testid="msg-container"\]>div\{background-color:#001122/,'legacy bubbles are repainted too: '+platform);
  assert.equal(color,'rgb(255, 136, 0)',platform+' message text takes the shared colour: '+color);
 }
 }finally{w.destroy()}
}console.log('hover+font+colour checked; next: archive drawer');await require('./check-wa-archive-preview.cjs')(require('electron'),part(guest,'function haituoInstallChatHoverPreview','// HAITUO_CHAT_PREVIEW_END'));console.log('Three real DOM hover paths passed. Offline fixtures; no linked accounts. The in-page copy menu was a 1.8-era guest feature; the shipped WhatsApp menu is the native context-menu path, covered by scripts/context-menu.test.cjs in the same step.');app.quit()}).catch(e=>{console.error((e.stack||String(e)).split('\n').slice(0,6).join('\n'));app.exit(1)});
