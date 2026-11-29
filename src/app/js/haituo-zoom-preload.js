'use strict';
// Pure DOM adapter: deliberately no Electron/Node API or credentials on window.
//
// fix189 page identity, fix193 host gate. Zoom's web client gates on the page-visible browser, and
// Google grades the browser it is sent over the wire. Measured on this machine, in one click each:
//   2026-11-26 01:05:15  a per-URL wire claim: Zoom's return leg left with the kernel string 357ms
//                        after the pane was pinned back to Chrome and answered 400 - a redirect chain
//                        carries the one wire user agent it started with.
//   2026-11-26 01:14:44  one constant Chrome claim: Google served verdict=login-form on
//                        /v3/signin/identifier, then 2s later verdict=blocked on
//                        /v3/signin/rejected with markers=2.
// So no wire claim can be given to both sides of the hand-off, and the product on this machine whose
// Zoom login through Google works is measured giving none: zero wire user agent writers in its whole
// shipped archive, a full Chrome identity in the PAGE world of its pane preload, and an explicit
// no-spoof gate for accounts.google.com. This file does the same thing: a Zoom frame is shown Chrome,
// every other document - Google included - is left exactly as the kernel wrote it.
function haituoChromeIdentity(){
 try{
  const win=self,nav=win.navigator,ua=String(nav.userAgent||'');
  const m=/Chrome\/(\d+\.\d+\.\d+\.\d+)/.exec(ua);
  if(!m)return false;
  if(!haituoIsZoomFrame())return false;
  // The string a released Chrome of this kernel would send, and everything a page can read that
  // identifies the runtime around it. Measured against Chrome 158 on the wire (fix195): a released
  // Chrome freezes the fourth part of the version in the string and carries the real number only in
  // the hint set, and its brand list is ordered Chromium, greasel, Google Chrome with the greasel
  // spelled "Not.A/Brand". Anything else - a full version in the UA, the old "Not?A_Brand" - is a
  // shape no Chrome produces, which is what the header layer now sends too.
  const major=m[1].split('.')[0];
  const chromeUA=ua.replace(/ Electron\/[\d.]+/,'').replace('Chrome/'+m[1],'Chrome/'+major+'.0.0.0');
  const platform=/Windows/.test(ua)?'Win32':/Macintosh|Mac OS X/.test(ua)?'MacIntel':'Linux x86_64';
  const platformName=/Windows/.test(ua)?'Windows':/Macintosh|Mac OS X/.test(ua)?'macOS':'Linux';
  const brands=[{brand:'Chromium',version:major},{brand:'Not.A/Brand',version:'24'},{brand:'Google Chrome',version:major}];
  const full=[{brand:'Chromium',version:m[1]},{brand:'Not.A/Brand',version:'24.0.0.0'},{brand:'Google Chrome',version:m[1]}];
  // Windows is the arm measured on this machine; macOS keeps the same shape and is unmeasured here.
  const high={architecture:/Linux/.test(ua)?'x86':'x86',bitness:'64',brands,model:'',mobile:false,platform:platformName,
   platformVersion:'15.0.0',uaFullVersion:m[1],wow64:false,fullVersionList:full,formFactors:['Desktop']};
  const data={brands,mobile:high.mobile,platform:high.platform,
   getHighEntropyValues(qualities){const want=Array.isArray(qualities)?qualities:[];const out={brands:high.brands,mobile:high.mobile,platform:high.platform};for(const q of want)if(q in high)out[q]=high[q];return Promise.resolve(out)},
   toJSON(){return{brands:high.brands,mobile:high.mobile,platform:high.platform}}};
  const proto=win.Navigator&&win.Navigator.prototype;
  if(!proto)return false;
  Object.defineProperty(proto,'userAgent',{configurable:true,get(){return chromeUA}});
  Object.defineProperty(proto,'appVersion',{configurable:true,get(){return chromeUA.replace(/^Mozilla\/5\.0 /,'')}});
  Object.defineProperty(proto,'platform',{configurable:true,get(){return platform}});
  Object.defineProperty(proto,'vendor',{configurable:true,get(){return 'Google Inc.'}});
  Object.defineProperty(proto,'userAgentData',{configurable:true,get(){return data}});
  // Chromium reports deviceMemory up to 8; this kernel answers whatever the machine has (32 measured
  // here), which is a value no released Chrome can produce.
  if(Number(nav.deviceMemory)>8)Object.defineProperty(proto,'deviceMemory',{configurable:true,get(){return 8}});
  return true;
 }catch(error){return false}
}
function installZoom(document,bridge){
 const win=document.defaultView,owned='[data-haituo-zoom-owned]',jobs=new Map(),memo=new Map(),statesInitial=new WeakMap();
 let config=null,receivedConfig=null,localCaption=true,captionFailure=null,epoch=0,disposed=false,running=0,scheduled,captionTimer,queue=[],states=statesInitial;
 const messageSelector='[data-message-id],[data-testid="message-item"],.chat-message__container';
 const listSelector='[role="log"],[data-testid="message-list"],.chat-message-list';
 const bodySelector='[data-testid="message-body"],.chat-message__text,.message-text';
 const captionSelector='[data-testid="closed-caption-text"],.closed-caption--text,.caption-window__content';
 const panel=document.createElement('section');panel.dataset.haituoZoomOwned='panel';
 const panelHeader=document.createElement('div');panelHeader.dataset.haituoZoomOwned='panel-header';
 const panelBody=document.createElement('div');panelBody.dataset.haituoZoomOwned='panel-body';
 const panelCaret=document.createElement('span');panelCaret.dataset.haituoZoomOwned='panel-toggle';
 const panelTab=document.createElement('div');panelTab.dataset.haituoZoomOwned='panel-tab';
 Object.assign(panel.style,{position:'fixed',left:'14px',bottom:'78px',top:'auto',zIndex:'2147483000',maxWidth:'420px',padding:'0',borderRadius:'10px',background:'#172332',color:'#fff',font:'13px system-ui',boxShadow:'0 3px 15px #0005'});
 /* fix202: this used to be a full card sitting over the page, which is exactly what he reported. It is
    one short bar now: title, status and the Chrome-login button stay visible, the caption toggle,
    translate-selection, retry and the translation output live behind one click and are display:none,
    so collapsed it takes no height. The bar drags, remembers where it is and whether it was open, and
    fades to 0.34 after six idle seconds. Nothing is pinned to the right edge of this window. */
 Object.assign(panelHeader.style,{display:'flex',alignItems:'center',gap:'8px',padding:'6px 8px',cursor:'grab',userSelect:'none',touchAction:'none'});
 Object.assign(panelBody.style,{padding:'0 10px 10px',display:'none'});
 const PANEL_RECT_KEY='haituo.zoom.panel.rect',PANEL_OPEN_KEY='haituo.zoom.panel.open',PANEL_STOW_KEY='haituo.zoom.panel.stowed';
 /* fix203: he said it plainly - after a successful login this bar is useless. It now folds into one
    small tab by itself: four seconds after the session lands, or immediately on install if the page
    does not look like a login page. Logging back out un-folds it. The tab is the same one click from
    the Chrome-login button, so no entry point is ever lost. */
 function panelLoginPage(){try{const here=win.location&&win.location.href?String(win.location.href):'';
  if(/\/(signin|login|sso)(\/|$|\?|#)/i.test(here))return true;
  return !!document.querySelector('input[type="email"],input[name="username"]')}catch(error){return false}}
 let panelStowed=false;
 try{const raw=win.localStorage.getItem(PANEL_STOW_KEY);panelStowed=raw==='true'||(raw===null&&!panelLoginPage())}catch(error){panelStowed=false}
 function panelStow(){panelStowed=true;try{win.localStorage.setItem(PANEL_STOW_KEY,'true')}catch(error){};panelShow();panelRecede()}
 function panelUnstow(){panelStowed=false;try{win.localStorage.setItem(PANEL_STOW_KEY,'false')}catch(error){}panelShow();panelAttention()}
 function panelAutoFlow(){if(panelStowed&&panelLoginPage())panelUnstow()}
 let panelOpen=false,panelDragged=false,panelIdle=null;
 try{panelOpen=win.localStorage.getItem(PANEL_OPEN_KEY)==='true'}catch(error){}
 function panelRecede(){panel.style.opacity='0.34'}
 function panelAttention(){panel.style.opacity='1';if(panelIdle)clearTimeout(panelIdle);panelIdle=setTimeout(panelRecede,6000)}
 function panelClamp(left,bottom){const w=Number(win.innerWidth)||1280,h=Number(win.innerHeight)||800;return [Math.min(Math.max(0,left),Math.max(0,w-64)),Math.min(Math.max(0,bottom),Math.max(0,h-36))]}
 function panelPlace(){try{const raw=win.localStorage.getItem(PANEL_RECT_KEY);if(!raw)return;const saved=JSON.parse(raw);const placed=panelClamp(Number(saved.left),Number(saved.bottom));panel.style.left=placed[0]+'px';panel.style.bottom=placed[1]+'px';panel.style.top='auto'}catch(error){}}
 function panelShow(){panelHeader.style.display=panelStowed?'none':'flex';panelTab.style.display=panelStowed?'block':'none';panelBody.style.display=(!panelStowed&&panelOpen)?'block':'none';panelCaret.textContent=panelOpen?'收起':(panelStowed?'收纳':'展开');panelCaret.dataset.haituoPanelOpen=String(panelOpen);panelFit()}
  /* fix204: the bar hangs off the bottom edge, so opening it pushes the header up. On a short pane
    that is exactly how a fold control disappears. The panel and its body are capped to the viewport
    on every state change and on resize; the body scrolls instead of growing past the screen. */
 function panelFit(){const h=Number(win.innerHeight)||800;
  panel.style.maxHeight=Math.max(132,h-96)+'px';
  panelBody.style.maxHeight=Math.max(64,h-176)+'px';panelBody.style.overflowY='auto'}
 try{win.addEventListener('resize',panelFit)}catch(error){}
function panelToggle(){panelOpen=!panelOpen;try{win.localStorage.setItem(PANEL_OPEN_KEY,String(panelOpen))}catch(error){}panelShow();panelAttention()}
 panel.onmouseenter=panelAttention;panel.onmouseleave=panelRecede;panel.onpointerdown=panelAttention;
 Object.assign(panelTab.style,{display:'none',padding:'4px 9px',borderRadius:'9px',background:'#172332',color:'#9fc3ff',font:'12px system-ui',cursor:'pointer',boxShadow:'0 2px 10px #0006',userSelect:'none'});
 panelTab.textContent='海拓';
 panelTab.onclick=panelUnstow;
 /* the caret is the fold control: open -> bar -> tab. Two clicks from anything to nothing. */
 panelCaret.onclick=ev=>{
  if(ev&&typeof ev.stopPropagation==='function')ev.stopPropagation();
  if(panelStowed){panelUnstow();return}
  if(panelOpen){panelOpen=false;try{win.localStorage.setItem(PANEL_OPEN_KEY,'false')}catch(error){};panelShow();panelAttention();return}
  panelStow();
 };
 panelPlace();panelShow();if(!panelOpen||panelStowed)panelRecede();
 try{win.setInterval(panelAutoFlow,5000)}catch(error){}
 panelHeader.onclick=ev=>{
  if(panelDragged){panelDragged=false;return}
  /* a click on the Chrome-login button bubbles here too; the button owns that one, the bar owns the
     empty space and the caret. */
  const hit=ev&&ev.target&&ev.target.closest?ev.target.closest('button,input,label'):null;
  if(hit)return;
  panelToggle();
 };
 panelHeader.addEventListener('pointerdown',ev=>{
  const hit=ev&&ev.target&&ev.target.closest?ev.target.closest('button,input,label,span'):null;
  if(hit)return;
  const startX=Number(ev.clientX)||0,startY=Number(ev.clientY)||0;
  const baseLeft=Number(panel.offsetLeft)||0,baseBottom=Math.max(0,(Number(win.innerHeight)||0)-(Number(panel.offsetTop)||0)-(Number(panel.offsetHeight)||0));
  panelDragged=false;
  try{panelHeader.setPointerCapture(ev.pointerId)}catch(error){}
  const move=m=>{
   const dx=(Number(m.clientX)||0)-startX,dy=(Number(m.clientY)||0)-startY;
   if(Math.abs(dx)+Math.abs(dy)<4)return;
   panelDragged=true;
   const placed=panelClamp(baseLeft+dx,baseBottom-dy);
   panel.style.left=placed[0]+'px';panel.style.bottom=placed[1]+'px';panel.style.top='auto';
   try{win.localStorage.setItem(PANEL_RECT_KEY,JSON.stringify({left:placed[0],bottom:placed[1]}))}catch(error){}
  };
  const up=()=>{try{panelHeader.releasePointerCapture(ev.pointerId)}catch(error){};panelHeader.removeEventListener('pointermove',move);panelHeader.removeEventListener('pointerup',up);setTimeout(()=>{panelDragged=false},0)};
  panelHeader.addEventListener('pointermove',move);panelHeader.addEventListener('pointerup',up);
 });
 try{localCaption=win.localStorage.getItem('haituo.zoom.caption-translation')!=='false'}catch{}
 const title=document.createElement('strong'),status=document.createElement('div'),output=document.createElement('div'),manual=document.createElement('button');
 Object.assign(title.style,{fontWeight:'700',whiteSpace:'nowrap',flex:'0 0 auto'});
 Object.assign(status.style,{flex:'1 1 auto',minWidth:'0',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',color:'#cfe0ea'});
 Object.assign(panelCaret.style,{flex:'0 0 auto',cursor:'pointer',color:'#9fc3ff',whiteSpace:'nowrap',padding:'3px 10px',minWidth:'44px',textAlign:'center',borderRadius:'7px',background:'#22364d',userSelect:'none'});
 panelCaret.title='点一下展开，再点一下把整条收成小标签';
 title.textContent='海拓 · Zoom 自动翻译';status.textContent='正在读取翻译设置…';manual.textContent='翻译选中文字';
 const captionLabel=document.createElement('label'),captionToggle=document.createElement('input');captionToggle.type='checkbox';captionToggle.checked=localCaption;captionLabel.append(captionToggle,document.createTextNode('会议字幕翻译'));captionToggle.onchange=()=>{localCaption=captionToggle.checked;try{win.localStorage.setItem('haituo.zoom.caption-translation',String(localCaption))}catch{}if(receivedConfig)setConfig(receivedConfig)};
 const retry=document.createElement('button');retry.textContent='重试失败';retry.dataset.haituoZoomRetry='true';retry.onclick=()=>{captionFailure=null;for(const node of document.querySelectorAll(messageSelector))if(states.get(node)?.failed)states.delete(node);scan()};
 const chromeLogin=document.createElement('button');chromeLogin.textContent='用Chrome登录';chromeLogin.dataset.haituoZoomChrome='true';chromeLogin.title='打开一个真正的 Chrome 窗口登录 Zoom，登录完成后会话自动搬回这个面板';chromeLogin.onclick=async()=>{
  // fix198: one click, one real Chrome, session merged back. Status text is deliberately on screen: he runs
  // hundreds of accounts, so "it silently did nothing" is the failure mode that costs him the most time.
  const call=bridge&&bridge.chromeLogin;
  if(typeof call!=='function'){status.textContent='桥接缺失：无法启动 Chrome';return}
  chromeLogin.disabled=true;chromeLogin.textContent='正在打开 Chrome…';
  let note='';
 let stowSoon=false; /* fix203b: the verdict has to outlive the try block that reads it */
  try{
   const r=await call();
   if(r&&r.verdict==='pane-signed-in'){note='已登录，Zoom 会话已搬回面板';stowSoon=true}
   else if(r&&r.ok)note='Chrome 已打开：请在那个窗口登录，完成后会自动回到这里';
   else if(r&&r.reason==='already-running')note='Chrome 正在登录中，请去那个窗口完成';
   else note='没能打开 Chrome：'+String((r&&(r.reason||r.error))||'未知');
  }catch(error){note='Chrome 登录失败：'+String(error&&error.message||error).slice(0,80)}
  status.textContent=note;
 panelAttention();
 if(stowSoon)setTimeout(panelStow,4000);
  chromeLogin.disabled=false;chromeLogin.textContent='用Chrome登录';
 };
 output.style.whiteSpace='pre-wrap';
 Object.assign(chromeLogin.style,{flex:'0 0 auto',padding:'5px 10px',borderRadius:'7px',border:'0',background:'#0b5cff',color:'#fff',cursor:'pointer',fontSize:'13px',whiteSpace:'nowrap'});
 panelHeader.append(title,status,chromeLogin,panelCaret);
 panelBody.append(captionLabel,manual,retry,output);
 const panelFoldRow=document.createElement('div');panelFoldRow.dataset.haituoZoomOwned='panel-fold';
 const panelFoldClose=document.createElement('button');panelFoldClose.dataset.haituoZoomOwned='panel-fold-close';
 panelFoldClose.textContent='收起';
 const panelFoldTab=document.createElement('button');panelFoldTab.dataset.haituoZoomOwned='panel-fold-tab';
 panelFoldTab.textContent='收成小标签';
 Object.assign(panelFoldRow.style,{display:'flex',gap:'8px',marginTop:'8px'});
 Object.assign(panelFoldClose.style,{flex:'1 1 auto',padding:'6px 10px',borderRadius:'7px',border:'1px solid #3d5570',background:'#22364d',color:'#cfe0ea',cursor:'pointer',fontSize:'13px'});
 Object.assign(panelFoldTab.style,{flex:'1 1 auto',padding:'6px 10px',borderRadius:'7px',border:'1px solid #3d5570',background:'#22364d',color:'#cfe0ea',cursor:'pointer',fontSize:'13px'});
 /* the two buttons live in the body, so whatever he just opened, the way back is inside it. */
 panelFoldClose.onclick=ev=>{if(ev&&typeof ev.stopPropagation==='function')ev.stopPropagation();if(panelOpen){panelOpen=false;try{win.localStorage.setItem(PANEL_OPEN_KEY,'false')}catch(error){};panelShow();panelAttention()}else{panelAttention()}};
 panelFoldTab.onclick=ev=>{if(ev&&typeof ev.stopPropagation==='function')ev.stopPropagation();panelStow()};
 panelFoldRow.append(panelFoldClose,panelFoldTab);panelBody.append(panelFoldRow);
 /* the translator clones a message and strips [data-haituo-zoom-owned]; header, body and caret all
    carry that marker, so the bar can never be read as page content. */
 panel.append(panelHeader,panelBody,panelTab);
 (document.body||document.documentElement).append(panel);
 panelPlace();panelShow();
 const text=node=>{const copy=node.cloneNode(true);copy.querySelectorAll(owned).forEach(n=>n.remove());return String(copy.innerText||copy.textContent||'').trim()};
 const chinese=value=>/\p{Script=Han}/u.test(value),target=value=>chinese(value)?config?.targetLanguage||'en':'zh-CN';
 const direction=node=>!!node.closest('[data-direction="outgoing"],.message-out,.chat-message--outgoing,[data-is-self="true"]');
 const group=node=>!!node.closest('[data-chat-type="group"],.group-chat');
 const enabled=node=>!!config&&(!group(node)||config.groupBackTranslationEnabled!==false)&&(direction(node)?config.backTranslationEnabled!==false:group(node)?config.groupBackTranslationEnabled!==false:config.autoTranslateIncoming!==false);
 const key=(source,lang,purpose='chat')=>JSON.stringify([source,lang,purpose,purpose==='input'?config?.inputTranslationProvider||config?.provider:config?.chatTranslationProvider||config?.provider||'google-free']);
 function remember(id,value){memo.delete(id);memo.set(id,value);while(memo.size>500)memo.delete(memo.keys().next().value)}
 function translate(source,lang,purpose='chat'){
  const id=key(source,lang,purpose);if(memo.has(id))return Promise.resolve(memo.get(id));if(jobs.has(id))return jobs.get(id);
  const task=new Promise((resolve,reject)=>{queue.push({source,lang,purpose,id,resolve,reject,epoch});pump()});jobs.set(id,task);task.finally(()=>{if(jobs.get(id)===task)jobs.delete(id);schedule()}).catch(()=>{});return task;
 }
 function pump(){
  while(!disposed&&running<2&&queue.length){
   const item=queue.shift();if(item.epoch!==epoch){item.resolve(null);continue}running++;
   Promise.resolve().then(()=>item.epoch!==epoch?null:bridge.translate({text:item.source,targetLanguage:item.lang,purpose:item.purpose,provider:item.purpose==='input'?config.inputTranslationProvider||config.provider:config.chatTranslationProvider||config.provider,localMessageRecord:false})).then(result=>{
    if(!result&&item.epoch!==epoch){item.resolve(null);return}if(!result?.text?.trim())throw Error('未返回有效译文');remember(item.id,result.text.trim());item.resolve(result.text.trim());
   }).catch(item.reject).finally(()=>{running--;pump();schedule()});
  }
 }
 function append(node,source,result,version){
  if(disposed||version!==epoch||!enabled(node)||!node.isConnected||!result)return;
  const body=node.querySelector(bodySelector);if(!body||text(body)!==source)return;
  let state=states.get(node);if(state?.source===source&&state.result===result&&state.slot?.isConnected)return;
  node.querySelectorAll('[data-haituo-zoom-owned="translation"]').forEach(n=>n.remove());
  const slot=document.createElement('div');slot.dataset.haituoZoomOwned='translation';slot.textContent=result;Object.assign(slot.style,{borderTop:'1px solid #8885',paddingTop:'5px',marginTop:'5px',whiteSpace:'pre-wrap',fontSize:'13px'});
  body.after(slot);states.set(node,{source,result,slot});
 }
 function scan(){
  if(disposed||!config||document.hidden)return;
  let count=0,disabledCount=0,failedCount=0;
  for(const node of document.querySelectorAll(messageSelector)){
   if(!node.closest(listSelector)||node.closest(owned)||node.closest('form'))continue;
   const rect=node.getBoundingClientRect();if(rect.width<=0||rect.height<=0||rect.bottom<0||rect.top>win.innerHeight)continue;
   if(!enabled(node)){disabledCount++;node.querySelectorAll('[data-haituo-zoom-owned="translation"]').forEach(n=>n.remove());continue}
   const body=node.querySelector(bodySelector);if(!body)continue;const source=text(body);if(!source||source.length>30000)continue;count++;
   const lang=target(source),id=key(source,lang),state=states.get(node);
   if(state?.source===source&&state.failed===id){failedCount++;continue}
   if(state?.source===source&&state.lang===lang&&state.slot?.isConnected)continue;
   if(memo.has(id)){append(node,source,memo.get(id),epoch);const s=states.get(node);if(s)s.lang=lang;continue}
   if(state?.source===source&&state.pending===id&&jobs.has(id))continue;
   if(jobs.size>=200)break;
   const version=epoch;states.set(node,{source,pending:id});
   translate(source,lang).then(result=>{append(node,source,result,version);const s=states.get(node);if(s)s.lang=lang}).catch(error=>{if(version===epoch){if(states.get(node)?.source===source)states.set(node,{source,failed:id,error:String(error.message).slice(0,110)});status.textContent='翻译失败：'+String(error.message).slice(0,110)}});
  }
  status.textContent=failedCount?'有 '+failedCount+' 条翻译失败，请检查 API 或点重试':count?'自动翻译已启用 · 已识别 '+count+' 条消息':disabledCount?'当前消息回译已关闭':'等待可识别的聊天消息';
  clearTimeout(captionTimer);captionTimer=win.setTimeout(scanCaptions,700);
 }
 async function scanCaptions(){
  if(!config||config.zoomCaptionTranslationEnabled===false)return;
  const caption=document.querySelector(captionSelector);if(!caption){document.querySelectorAll('[data-haituo-zoom-owned="caption"]').forEach(n=>n.remove());return}if(caption.closest(owned))return;
  const source=text(caption);if(!source||source.length>2000)return;const captionKey=key(source,target(source));if(captionFailure===captionKey)return;const version=epoch;
  try{const translated=await translate(source,target(source));if(disposed||version!==epoch||config.zoomCaptionTranslationEnabled===false||!caption.isConnected||text(caption)!==source)return;
   let slot=caption.nextElementSibling;if(slot?.dataset.haituoZoomOwned!=='caption'){slot=document.createElement('div');slot.dataset.haituoZoomOwned='caption';caption.after(slot)}if(slot.textContent!==translated)slot.textContent=translated||'';
  }catch(error){if(version===epoch){captionFailure=captionKey;status.textContent='字幕翻译失败：'+error.message}}
 }
 const schedule=()=>{clearTimeout(scheduled);scheduled=win.setTimeout(scan,80)};
 const observer=new win.MutationObserver(records=>{
  const relevant=records.some(r=>{const target=r.target.nodeType===1?r.target:r.target.parentElement;if(target?.closest(owned))return false;
   return target?.closest(listSelector)||target?.closest(captionSelector)||[...r.addedNodes].some(node=>node.nodeType===1&&(node.matches(listSelector+','+captionSelector)||node.querySelector(listSelector+','+captionSelector)));
  });if(relevant)schedule();
 });
 observer.observe(document.documentElement,{childList:true,subtree:true,characterData:true});
 async function setConfig(value){
  if(!value||typeof value!=='object')return;
  receivedConfig={...receivedConfig,...value};value={...receivedConfig,zoomCaptionTranslationEnabled:localCaption&&receivedConfig.zoomCaptionTranslationEnabled!==false};captionToggle.checked=value.zoomCaptionTranslationEnabled;
  const signature=v=>JSON.stringify([v.autoTranslateIncoming!==false,v.backTranslationEnabled!==false,v.groupBackTranslationEnabled!==false,v.zoomCaptionTranslationEnabled!==false,v.blockChineseOutgoing!==false,v.targetLanguage||'en',v.chatTranslationProvider||v.provider||'google-free',v.inputTranslationProvider||v.provider||'google-free']);
  if(config&&signature(config)===signature(value)){config={...value};return}config={...value};epoch++;states=new WeakMap();captionFailure=null;
  for(const item of queue)item.resolve(null);queue=[];
  output.textContent='';document.querySelectorAll('[data-haituo-zoom-owned="translation"],[data-haituo-zoom-owned="caption"]').forEach(n=>n.remove());
  scan();
 }
 manual.onclick=async()=>{const source=String(win.getSelection()?.toString()||'').trim();if(!source){status.textContent='先选中要翻译的文字';return}if(!config)return;const version=epoch;try{const result=await translate(source,target(source));if(version===epoch)output.textContent=source+'\n'+result}catch(error){status.textContent=error.message}};
 const composerSelector='[contenteditable="true"][role="textbox"],[contenteditable="true"].tiptap,textarea[data-testid="chat-input"],textarea[placeholder*="message" i]';
 let composingInput=false;
 const outgoing=async event=>{
  const input=event.target.closest?.(composerSelector);
  if(!input||!config||event.key!=='Enter'||event.shiftKey||event.isComposing||config.blockChineseOutgoing===false)return;
  const source=String(input.value??input.innerText??input.textContent??'').trim();if(!chinese(source))return;
  event.preventDefault();event.stopImmediatePropagation();if(composingInput)return;composingInput=true;const version=epoch;status.textContent='正在翻译输入，完成后再按回车发送…';
  try{
   const result=await translate(source,config.targetLanguage||'en','input');
   if(disposed||version!==epoch||!input.isConnected||String(input.value??input.innerText??input.textContent??'').trim()!==source)return;
   if(input.tagName==='TEXTAREA'){const setter=Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype,'value').set;setter.call(input,result)}
   else{input.focus();const range=document.createRange();range.selectNodeContents(input);const selection=win.getSelection();selection.removeAllRanges();selection.addRange(range);if(!document.execCommand?.('insertText',false,result))throw Error('Zoom 输入框未接受填入；为避免误发送，已停止')}
   input.dispatchEvent(new win.Event('input',{bubbles:true}));if(String(input.value??input.innerText??input.textContent??'').trim()!==result.trim())throw Error('Zoom 未保留填入译文，请在输入框中重试');status.textContent='已填入译文，请确认后再发送';
   if(config.backTranslationEnabled!==false){const back=await translate(result,'zh-CN','chat');if(version===epoch&&config.backTranslationEnabled!==false)output.textContent='发送译文：'+result+'\n回译：'+back}
  }catch(error){if(version===epoch)status.textContent='发送翻译失败：'+error.message}
  finally{composingInput=false}
 };
 document.addEventListener('keydown',outgoing,true);
 const clickSend=event=>{
  const button=event.target.closest?.('[data-testid="chat-send"],[data-testid="send-button"],button[aria-label="Send"],button[aria-label="发送"]');
  if(!button)return;const pane=button.closest('[data-testid="chat-compose"],.chat-input-container,.chat-compose');
  const input=pane?.querySelector(composerSelector);if(!input)return;
  outgoing({target:input,key:'Enter',preventDefault:()=>event.preventDefault(),stopImmediatePropagation:()=>event.stopImmediatePropagation()});
 };
 document.addEventListener('click',clickSend,true);

 const gesture=event=>{if(event.isTrusted)bridge.gesture?.()};
 document.addEventListener('pointerdown',gesture,true);document.addEventListener('keydown',gesture,true);
 document.addEventListener('scrollend',schedule,true);document.addEventListener('visibilitychange',schedule);
 const unsubscribe=bridge.onConfig?.(setConfig);
 bridge.getConfig().then(setConfig).catch(error=>{status.textContent='翻译设置读取失败：'+error.message});
 return{scan,setConfig,status,dispose(){disposed=true;epoch++;observer.disconnect();clearTimeout(scheduled);clearTimeout(captionTimer);unsubscribe?.();document.removeEventListener('pointerdown',gesture,true);document.removeEventListener('keydown',gesture,true);document.removeEventListener('keydown',outgoing,true);document.removeEventListener('click',clickSend,true);document.removeEventListener('scrollend',schedule,true);document.removeEventListener('visibilitychange',schedule);queue.forEach(item=>item.resolve(null));queue=[];panel.remove()},selectors:{messageSelector,listSelector,bodySelector,captionSelector}};
}
if(typeof module!=='undefined')module.exports={installZoom,haituoChromeIdentity};
// Document start, before any Zoom script runs: the identity layer has to be in place by the time the
// app reads navigator.userAgentData. No-op unless this frame already carries a Chrome claim.
haituoChromeIdentity();

const {ipcRenderer}=require('electron');
function haituoZoomBridge(){return{
 getConfig:()=>ipcRenderer.invoke('caisheng:get-translation-config'),
 translate:value=>ipcRenderer.invoke('caisheng:translate',value),
 gesture:()=>ipcRenderer.send('haituo-user-gesture'),
 chromeLogin:()=>ipcRenderer.invoke('haituo:zoom-chrome-login'),
 onConfig:handler=>{const listener=(_event,value)=>handler(value);ipcRenderer.on('caisheng:translation-config-changed',listener);return()=>ipcRenderer.removeListener('caisheng:translation-config-changed',listener)}
}}

function startHaituoZoom(){installZoom(document,haituoZoomBridge());}
// The pane keeps this preload after it leaves zoom.us for the identity pages, and
// installZoom asks main for the translation config on every frame. main rejects a
// non-Zoom sender on purpose (the config can carry provider keys), so the Google
// sign-in page used to raise a visible error toast. Only install on Zoom hosts.
function haituoIsZoomFrame(){try{const host=String(location.hostname||'').toLowerCase();return host==='zoom.us'||host.endsWith('.zoom.us')}catch(error){return false}}
/* fix200: he sits on the identity page for the whole login, and the panel above is deliberately not
   installed there. So that page had no entry point at all. The pill below touches one channel and
   nothing else - no translation config, no gesture, no page identity - and it is placed top-left,
   because the right edge of this window is off his screen. */
function haituoIsPaneSurface(){try{const host=String(location.hostname||'').toLowerCase();return host==='accounts.google.com'||host==='accounts.youtube.com'||host.endsWith('.google.com')||host.endsWith('.youtube.com')}catch(error){return false}}
function startHaituoChromePill(){
 if(haituoIsZoomFrame()||!haituoIsPaneSurface())return;
 const root=document.body||document.documentElement;
 if(!root||document.querySelector('[data-haituo-zoom-owned="chrome-pill"]'))return;
 const pill=document.createElement('section');pill.dataset.haituoZoomOwned='chrome-pill';
 Object.assign(pill.style,{position:'fixed',left:'14px',top:'14px',zIndex:'2147483646',maxWidth:'320px',padding:'10px',borderRadius:'10px',background:'rgba(23,35,39,0.94)',color:'#e8f0f2',fontFamily:'system-ui',fontSize:'13px',boxShadow:'0 8px 24px rgba(0,0,0,0.45)'});
 const tip=document.createElement('div');tip.textContent='海拓 · Zoom 谷歌登录';
 const button=document.createElement('button');button.dataset.haituoZoomOwned='chrome-login';button.textContent='用Chrome登录';
 Object.assign(button.style,{marginTop:'6px',padding:'7px 12px',borderRadius:'8px',border:'0',background:'#0b5cff',color:'#fff',cursor:'pointer',fontSize:'13px'});
 const note=document.createElement('div');note.style.cssText='margin-top:6px;white-space:pre-wrap';note.textContent='点这里开 Chrome 登录，登完自动回到海拓';
 button.onclick=async()=>{
  const call=haituoZoomBridge().chromeLogin;
  if(typeof call!=='function'){note.textContent='桥接缺失：无法启动 Chrome';return}
  button.disabled=true;button.textContent='正在打开 Chrome…';
  let text='';
  try{
   const r=await call();
   if(r&&r.verdict==='pane-signed-in')text='已登录，Zoom 会话已搬回面板';
   else if(r&&r.ok)text='Chrome 已打开：请在那个窗口登录，完成后会自动回到这里';
   else if(r&&r.reason==='already-running')text='Chrome 正在登录中，请去那个窗口完成';
   else text='没能打开 Chrome：'+String((r&&(r.reason||r.error))||'未知');
  }catch(error){text='Chrome 登录失败：'+String(error&&error.message||error).slice(0,80)}
  note.textContent=text;
  button.disabled=false;button.textContent='用Chrome登录';
 };
 pill.append(tip,button,note);root.append(pill);
}
const haituoPaneBoot=()=>{if(haituoIsZoomFrame())startHaituoZoom();else startHaituoChromePill();};
if(haituoIsPaneSurface()||haituoIsZoomFrame()){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',haituoPaneBoot,{once:true});else haituoPaneBoot();}
