'use strict';
const focus=new WeakMap(),visibility=new WeakMap();
function install(contents,entryURL,openExternal){
 const canonical=value=>{try{const url=new URL(value);url.hash='';return url.href}catch{return null}};
 const allowed=canonical(entryURL);
 function external(value){try{const url=new URL(value);if(['https:','http:','mailto:','tel:'].includes(url.protocol))Promise.resolve(openExternal(value)).catch(()=>{});}catch{}}
 function navigate(event,value){const url=typeof value==='string'?value:event.url;if(!allowed||canonical(url)!==allowed){event.preventDefault();external(url)}}
 contents.on('will-navigate',navigate);contents.on('will-redirect',navigate);
 contents.on('will-attach-webview',event=>event.preventDefault());
 contents.setWindowOpenHandler(({url})=>{external(url);return{action:'deny'}});
}
function publishFocus(contents,active){if(!contents||contents.isDestroyed())return;active=!!active;if(focus.get(contents)===active)return;focus.set(contents,active);contents.send('haituo-child-push:set-window-focus',{args:[active]});}
// Electron 45 keeps an embedded pane's document visible while its native view is hidden, and a
// removed view reports the same. The 1.6.9 shell hid a whole window, so Signal's renderer only
// ever saw a real hidden state. Mirror the pane the user actually looks at into the page.
function publishVisibility(contents,visible){
 if(!contents||contents.isDestroyed()||typeof contents.executeJavaScript!=='function')return;
 visible=!!visible;if(visibility.get(contents)===visible)return;
 if(!/background\.html/.test(contents.getURL()||''))return;
 visibility.set(contents,visible);
 const value=visible?'visible':'hidden';
 contents.executeJavaScript(`(()=>{if(document.haituoPaneVisible===${visible})return 'same';document.haituoPaneVisible=${visible};`+
  `Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>${JSON.stringify(value)}});`+
  `Object.defineProperty(document,'hidden',{configurable:true,get:()=>${!visible}});`+
  `document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('visibilitychange'));return ${JSON.stringify(value)}})()`).catch(()=>{visibility.delete(contents)});
}
function resetFocus(contents){focus.delete(contents);visibility.delete(contents)}
module.exports={install,publishFocus,publishVisibility,resetFocus};
