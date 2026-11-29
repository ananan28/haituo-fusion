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
