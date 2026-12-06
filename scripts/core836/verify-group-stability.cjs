'use strict';
const fs=require('node:fs'),path=require('node:path');
function fixture(raw){
 const part=(a,b)=>{const i=raw.indexOf(a),j=raw.indexOf(b,i+1);if(i<0||j<=i)throw Error('Scanner source missing: '+a);return raw.slice(i,j)};
 return `(async()=>{
 document.body.innerHTML='<style>#main{margin-top:100px}header span{display:block}</style><div id="main"><header><span>Fixture group</span><span id="activity">Members</span></header><div class="message-in" data-id="BF123456"><div data-pre-plain-text="fixture"><span dir="auto" id="author">Member A</span><div class="selectable-text">Group message</div></div></div></div>';
 const settings={autoTranslateIncoming:false,backTranslationEnabled:false,groupBackTranslationEnabled:true},isTelegram=()=>false,isWhatsApp=()=>true,webTranslationActive=()=>true;
 const noop=()=>{},installWhatsAppNotificationBridge=noop,installWhatsAppUnreadObserver=noop,refreshSettings=async()=>{},findComposer=()=>null,applyWhatsAppMessageAppearance=noop,hidePanels=noop,hideBackTranslation=noop;
 const backTranslationComposer=null,haituoLocalBilingualView=null,translationAction=()=>document.createElement('button'),formatMessageParagraphs=(s,t)=>t;
 const texts=[],translateMessage=async s=>{texts.push(s);return '测试译文'},haituoKeepTranslationPosition=(_,fn)=>fn();
 `+part('function isWhatsAppGroupConversation','function recentMessageNodes')+part('function haituoWhatsAppTranslationMount','// 1.6.4 observer reattach mode')+part('function haituoMessageTarget(text, node)',"if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', haituoInstallMessageScanner")+`
 const delay=ms=>new Promise(r=>setTimeout(r,ms)),row=document.querySelector('.message-in'),sel='.haituo-wa-message-translation';
 haituoInstallMessageScanner();for(let i=0;i<40&&!row.querySelector(sel);i++)await delay(10);
 const original=row.querySelector(sel);if(!original)throw Error('initial translation missing');
 let removals=0,emptyFrames=0,frames=0,active=true;
 const obs=new MutationObserver(edits=>{for(const e of edits)for(const node of e.removedNodes)if(node===original||node.contains?.(original))removals++});obs.observe(row,{subtree:true,childList:true});
 const sample=()=>{if(active){frames++;if(!row.querySelector(sel))emptyFrames++;requestAnimationFrame(sample)}};sample();
 for(let k=0;k<4;k++){const author=document.querySelector('#author'),parent=author.parentElement;author.remove();document.querySelector('#activity').textContent='typing '+k;
 document.dispatchEvent(new Event('scrollend'));await delay(160);parent.prepend(author);await delay(30)}
 active=false;obs.disconnect();
 if(removals||emptyFrames||frames<3||texts.length!==1||texts[0]!=='Group message'||row.querySelector(sel)!==original)throw Error('Group translation flicker: '+JSON.stringify({removals,emptyFrames,frames,requests:texts.length}));
 settings.groupBackTranslationEnabled=false;haituoSyncTranslationPolicy();await delay(30);if(row.querySelector(sel))throw Error('Group switch off still shows translation');
 settings.groupBackTranslationEnabled=true;haituoSyncTranslationPolicy();await delay(40);if(!row.querySelector(sel)||texts.length!==1)throw Error('Group switch on failed');
 row.querySelector('#author').remove();document.querySelector('header').innerHTML='<span>Direct fixture</span>';row.dataset.id='false_fixture@c.us_message';document.dispatchEvent(new Event('scrollend'));await delay(180);
 if(row.querySelector(sel)||texts.length!==1)throw Error('Group setting leaked into direct chat');
 return {frames,emptyFrames,removals,requests:texts.length};
 })()`;
}
module.exports=fixture;
if(process.versions.electron){const e=require('electron');let phase='startup';
 console.log('GROUP_GATE',phase);const timer=setTimeout(()=>{console.error('Group gate timed out:',phase);e.app.exit(1)},30000);timer.unref();
 e.app.on('window-all-closed',()=>{});e.app.whenReady().then(async()=>{const w=new e.BrowserWindow({show:true,width:900,height:700,webPreferences:{sandbox:true}});try{
 phase='previous preload';console.log('GROUP_GATE',phase);const old=require('node:child_process').execFileSync('git',['show','02942c4202d3f6573872fc7a38bc1d4e0a4b9562:src/app/js/caisheng-webview-preload.js'],{encoding:'utf8'});
 await w.loadURL('data:text/html,<meta charset=utf-8>');try{await w.webContents.executeJavaScript(fixture(old));throw Error('Previous build did not reproduce')}
 catch(e){if(!String(e.message).includes('Group translation flicker:'))throw e;console.log('PREVIOUS_GROUP_REGRESSION',e.message)}
 phase='shipped preload';console.log('GROUP_GATE',phase);await w.loadURL('data:text/html,<meta charset=utf-8>');const r=await w.webContents.executeJavaScript(fixture(fs.readFileSync(path.join(process.argv[2],'js/caisheng-webview-preload.js'),'utf8')));
 fs.writeFileSync(path.join(process.argv[3],'group-stability.json'),JSON.stringify(r));}finally{w.destroy()}
 }).then(()=>e.app.exit(0),err=>{console.error(err);e.app.exit(1)})}
