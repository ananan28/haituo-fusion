'use strict';
// Adapts the original editor shortcuts to 8.36's Quill instance and current
// React draft. Neither translated nor untranslated input may cross a chat switch.
module.exports=function bindTranslationInput({element,active,settings,read,replace,translate,preview,hide}){
 let running=false,generation=0,spaces=0,lastSpace=0,disposed=false;
 const valid=(token,text)=>!disposed&&generation===token&&active()&&read().trim()===text;
 const keydown=async event=>{
  if(!active()||event.isComposing||event.key==='Process')return;
  const config=settings(),key=String(event.key||'').toLowerCase(),shortcut=config.translateShortcut||'triple-space';
  const space=shortcut==='triple-space'&&[' ','spacebar'].includes(key);
  if((space?config.spaceTranslationEnabled:config.backTranslationEnabled)===false||event.keyCode===229){spaces=0;return}
  let match=!event.metaKey&&key==='t'&&((shortcut==='alt-t'&&event.altKey&&!event.ctrlKey&&!event.shiftKey)||(shortcut==='ctrl-shift-t'&&event.ctrlKey&&event.shiftKey&&!event.altKey)||(shortcut==='ctrl-alt-t'&&event.ctrlKey&&event.altKey&&!event.shiftKey));
  if(shortcut==='triple-space'&&[' ','spacebar'].includes(key)&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&!event.shiftKey){
   const now=Date.now();spaces=now-lastSpace<1200?spaces+1:1;lastSpace=now;
   match=/(?: |\u00a0){2}$/u.test(read())||spaces>=3;
  }else spaces=0;
  if(!match||!read().trim())return;
  event.preventDefault();event.stopImmediatePropagation();spaces=0;
  if(running)return;
  const source=read().trim(),token=++generation,epoch=window.__haituoBackPolicyEpoch||0;
  running=true;
  try{
   preview('正在翻译…');
   const result=await translate(source,{...config,targetLanguage:/[\u3400-\u9fff]/u.test(source)?'en':'zh-CN'},'input');
   if(!valid(token,source)||(space?settings().spaceTranslationEnabled:settings().backTranslationEnabled)===false||epoch!==(window.__haituoBackPolicyEpoch||0))return;
   replace(result);
   if(settings().backTranslationEnabled===false){hide();return}

   const back=await translate(result,{...settings(),targetLanguage:'zh-CN'},'chat');
   if(valid(token,result.trim())&&settings().backTranslationEnabled!==false&&(window.__haituoBackPolicyEpoch||0)===epoch)preview('回译：'+back);
  }catch(error){if(!disposed&&active())preview(error?.message||'翻译失败',true)}
  finally{running=false;}
 };
 const focus=()=>{if(active())window.__haituoSignalComposerElement=element;};
 focus();element.addEventListener('focusin',focus,true);element.addEventListener('keydown',keydown,true);
 return ()=>{disposed=true;generation++;element.removeEventListener('focusin',focus,true);element.removeEventListener('keydown',keydown,true);if(window.__haituoSignalComposerElement===element){delete window.__haituoSignalComposerElement;hide();}};
};
