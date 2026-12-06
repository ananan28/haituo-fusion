'use strict';
// Discardable native window: the only substitutes are the offline guest origin and choosing a menu item.
module.exports=async function verify(E,guest){
 const {BrowserWindow,ipcMain,clipboard,nativeImage}=E,assert=require('node:assert/strict'),os=require('node:os'),path=require('node:path'),fs=require('node:fs'),{EventEmitter}=require('node:events');
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'ht-wa-copy-')),f=path.join(d,'preload.cjs'),start=guest.indexOf('function haituoMessageContext(event)'),end=guest.indexOf('function haituoChatPreviewWanted()',start);assert(start>0&&end>start);
 fs.writeFileSync(f,"const {ipcRenderer}=require('electron');const isWhatsApp=()=>true;"+guest.slice(start,end));
 const w=new BrowserWindow({show:true,width:620,height:540,webPreferences:{sandbox:true,contextIsolation:true,preload:f}});const wc=w.webContents;
 const pixel=Buffer.alloc(64*64*4);for(let i=0;i<pixel.length;i+=4){pixel[i]=(i/4)%64;pixel[i+1]=Math.floor(i/256);pixel[i+2]=176;pixel[i+3]=255}const png=nativeImage.createFromBitmap(pixel,{width:64,height:64}).toDataURL();
 let stage='setup';const ej=t=>wc.executeJavaScript(t).catch(e=>{throw Error('wa-copy page script failed at '+stage+': '+t.replace(/\s+/g,' ').slice(0,90)+' — '+e.message)});const evidence=[],labels=[],handlers=new Map(),events=new EventEmitter(),port=new EventEmitter(),ss={},frame={url:'https://web.whatsapp.com/'};
 const g=Object.assign(port,{id:wc.id,session:ss,mainFrame:frame,getURL:()=>frame.url,isDestroyed:()=>wc.isDestroyed(),getType:()=>'webview',copyImageAt:(x,y)=>wc.copyImageAt(x,y)});
 const api=require('./workspace-ops.cjs')({electron:{ipcMain:Object.assign(events,{handle:(k,cb)=>handlers.set(k,cb)}),clipboard,Menu:{buildFromTemplate(items){return {popup({callback}){labels.push(items[0].label);items[0].click();callback()}}}}},accounts:{onChildMessage(){}},getRoot:()=>w,entry:()=>'',workspaceForSession:s=>s===ss?'whatsapp-fixture':null},{});
 api.track(wc,g);const context={sender:g,senderFrame:frame};
 ipcMain.handle('haituo:wa-copy-menu',(e,p)=>{assert.equal(e.sender,wc);evidence.push({kind:p.kind,length:p.text.length});return handlers.get('haituo:wa-copy-menu')(context,p)});
 const image=(e,p)=>{assert.equal(e.sender,wc);events.emit('haituo:wa-copy-image',context,p)};ipcMain.on('haituo:wa-copy-image',image);
 const wait=ms=>new Promise(r=>setTimeout(r,ms));async function until(fn){for(let i=0;i<100;i++){if(await fn())return;await wait(25)}throw Error('OS clipboard verification failed: '+JSON.stringify({stage,labels,evidence,formats:(await clipboard.read()).flatMap(item=>item.types),textLength:(await clipboard.readText()).length,events:await ej('window.copyEvents')}))}
 try{
 const html='<meta charset="utf-8"><div id="main"><div data-id="test"><span class="selectable-text" id="s">Original message</span><small> 12:00</small><div>译文</div><img id="photo" src="'+png+'"></div></div>';
 await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));w.focus();wc.focus();
 await ej(`window.copyEvents=[];for(const t of ['pointerdown','contextmenu','pointerup'])window.addEventListener(t,e=>copyEvents.push([t,e.button,e.target.id,getSelection().toString().length]),true);new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))`);
 async function click(selector){const p=await ej('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:Math.round(r.left+2),y:Math.round(r.top+r.height/2)}})()');wc.sendInputEvent({type:'mouseMove',...p});await wait(30);wc.sendInputEvent({type:'mouseDown',...p,button:'right',clickCount:1});await wait(40);wc.sendInputEvent({type:'mouseUp',...p,button:'right',clickCount:1})}
 stage='whole';await clipboard.clear();await click('#s');await until(async()=>(await clipboard.readText())==='Original message');assert.equal(labels.at(-1),'复制消息原文');
 stage='selection';await wait(550);await ej('(()=>{const n=document.querySelector("#s").firstChild,r=document.createRange();r.setStart(n,0);r.setEnd(n,8);const s=getSelection();s.removeAllRanges();s.addRange(r)})()');assert.equal(await ej('getSelection().toString()'),'Original');await click('#s');await until(async()=>(await clipboard.readText())==='Original');assert.equal(labels.at(-1),'复制选中文字');
 stage='photo';await ej('getSelection().removeAllRanges();document.querySelector("#photo").decode()');await clipboard.clear();await click('#photo');await until(async()=>{const item=(await clipboard.read()).find(i=>i.types.includes('image/png'));if(!item)return false;const blob=await item.getType('image/png');const out=nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));const size=out.getSize();return !out.isEmpty()&&size.width===64&&size.height===64&&out.toBitmap({scaleFactor:1}).equals(pixel)});assert.equal(labels.at(-1),'复制图片');
 console.log('WA_COPY_OK: original bubble, partial selection and photo pixels read back from OS clipboard. Offline page; menu choice simulated.');
 }finally{ipcMain.removeHandler('haituo:wa-copy-menu');ipcMain.removeListener('haituo:wa-copy-image',image);w.destroy();fs.rmSync(d,{recursive:true,force:true})}
};
