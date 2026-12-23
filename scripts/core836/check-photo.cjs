'use strict';
const {app,BrowserWindow,nativeImage}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const media=require('../../src/app/js/haituo-signal-media.js');
require('electron').protocol.registerSchemesAsPrivileged([{scheme:'attachment',privileges:{standard:true,supportFetchAPI:true,corsEnabled:true,stream:true}}]);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ht-photo-'));
app.setPath('userData',dir);
app.whenReady().then(async()=>{
 const guest=fs.readFileSync('src/app/js/caisheng-webview-preload.js','utf8');
 const signal=fs.readFileSync('.build/core-port/candidate/bundles/preload/main.js','utf8');
 const helpers=guest.slice(guest.indexOf('function haituoTransferFiles('),guest.indexOf('function haituoInstallPhotoTransfer('));
 assert(helpers.length>300&&signal.includes(helpers));
 assert(signal.includes('n=n.map(haituoPhotoFile);'));
 const start=signal.indexOf('t.stopPropagation();t.preventDefault();let n=haituoTransferFiles(t.dataTransfer);');
 assert(start>0);
 const body=signal.slice(start,signal.indexOf('},[e,o])',start));
 assert(body.length<220);
 const preload=path.join(dir,'preload.cjs');
 fs.writeFileSync(preload,guest.slice(guest.indexOf('function haituoTransferFiles('),guest.indexOf("if (location.hostname === 'web.whatsapp.com')"))+'haituoInstallPhotoTransfer(window);');
 const jpg=path.join(dir,'相册 1.jpg'),png=path.join(dir,'图 #2.png');
 const img=nativeImage.createFromBuffer(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
 assert(!img.isEmpty());
 fs.writeFileSync(jpg,img.toJPEG(85));fs.writeFileSync(png,img.toPNG());
 const win=new BrowserWindow({show:false,width:550,height:400,webPreferences:{preload,contextIsolation:true,sandbox:true}});
 const w=win.webContents;
 const child=require('node:child_process').spawn(process.execPath,['-e',`
  const media=require('./src/app/js/haituo-signal-media.js');
  media.serve(process,new Map([['attachment',async req=>{
   if(req.method==='DELETE'&&new URL(req.url).searchParams.get('disposition')==='download')
    return new Response(null,{status:204,headers:{'access-control-allow-origin':'*'}});
   if(req.method==='GET'&&new URL(req.url).pathname==='/test'){
    const data=Buffer.alloc(476*1024);
    require('node:fs').readFileSync(process.env.TEST_PNG).copy(data);
    return new Response(data,{headers:{'content-type':'image/png','content-length':String(data.length),'access-control-allow-origin':'*'}});
   }
   if(req.method!=='PUT'||new URL(req.url).searchParams.get('disposition')!=='draft')return new Response(null,{status:400});
   const bytes=await req.arrayBuffer();
   return new Response(bytes,{headers:{'access-control-allow-origin':'*'}});
  }]]));
 `],{serialization:'advanced',stdio:['ignore','inherit','inherit','ipc'],env:{...process.env,ELECTRON_RUN_AS_NODE:'1',TEST_PNG:png}});
 const bridge=media.install(w.session,child);
 const page=path.join(dir,'test.html');fs.writeFileSync(page,'<body style="margin:0"><div id="main" style="height:250px"></div><input type=file multiple></body>');await win.loadFile(page);
 await w.executeJavaScript(`
 window.results=[];window.dropTypes=[];window.trustedDrops=[];
 const read=async f=>{const bitmap=await createImageBitmap(f);bitmap.close();return [f.name,f.type,f.size]};
 const capture=e=>{e.preventDefault();if(e.type==='drop'){dropTypes.push([...e.dataTransfer.types]);trustedDrops.push(e.isTrusted)}results.push(Promise.all(Array.from((e.dataTransfer||e.target).files,read)))};
 document.addEventListener("drop",capture);document.addEventListener("change",capture);
 document.addEventListener("dragover",e=>e.preventDefault());
 `);
 const dev=w.debugger;dev.attach();
 const cmd=(name,options)=>dev.sendCommand(name,options);
 const files=[jpg,png];
 const {root}=await cmd('DOM.getDocument');
 const {nodeId}=await cmd('DOM.querySelector',{nodeId:root.nodeId,selector:'input'});
 await cmd('DOM.setFileInputFiles',{nodeId,files});
 for(const type of ['dragEnter','dragOver','drop'])await cmd('Input.dispatchDragEvent',{type,x:64,y:95,data:{items:[{mimeType:'text/plain',data:'fixture'}],files,dragOperationsMask:1}});
 await new Promise(resolve=>setTimeout(resolve,350));
 for(const type of ['dragEnter','dragOver','drop'])await cmd('Input.dispatchDragEvent',{type,x:64,y:95,data:{items:[],files,dragOperationsMask:1}});
 const expected=files.map((file,i)=>[path.basename(file),i?'image/png':'image/jpeg',fs.statSync(file).size]);
 assert.deepEqual(await w.executeJavaScript('Promise.all(results)'),[expected,expected,expected]);
 assert.deepEqual(await w.executeJavaScript('dropTypes'),[['Files'],['Files']]);
 assert.equal(await w.executeJavaScript('trustedDrops.at(-1)'),true);
 const other=await w.executeJavaScript(`(async()=>{
 ${helpers}
 const e='fixture',out=[],o=x=>out.push(x),run=t=>{${body}};
 const file=new File([await document.querySelector('input').files[1].arrayBuffer()],'照片.png',{type:'application/octet-stream'});
 const doc=new File(['test'],'a.pdf',{type:'application/pdf'});
 const fire=dataTransfer=>run({dataTransfer,preventDefault(){},stopPropagation(){}});
 fire({types:['text/plain','Files'],files:[file,doc]});
 fire({files:[],items:[{kind:'file',getAsFile:()=>file}]});
 fire({types:['text/uri-list'],files:[]});
 const photo=haituoPhotoFile(out[0].files[0]);
 await createImageBitmap(photo);
 return [out.length,out[0].conversationId,photo.type,photo.name,haituoPhotoFile(doc)===doc,out[1].files.length];
 })()`);
 assert.deepEqual(other,[2,'fixture','image/png','照片.png',true,1]);
 dev.detach();
 try{
  const received=await w.executeJavaScript(`(async()=>{
   const url='attachment://v2/test?disposition=attachment&size=487424';
   const cleanup=await fetch('attachment://v2/'+'a'.repeat(64)+'?disposition=download',{method:'DELETE'});
   if(cleanup.status!==204)throw Error('cleanup failed');
   const img=new Image();img.src=url;await img.decode();
   const response=await fetch(url);
   return [img.naturalWidth,img.naturalHeight,(await response.arrayBuffer()).byteLength];
  })()`);
  assert.deepEqual(received,[1,1,476*1024]);
  console.log('Incoming 476 KiB image: full body and preview passed');
  const size=await w.executeJavaScript(`(async()=>{
   const f=document.querySelector('input').files[1],pic=new Uint8Array(await f.arrayBuffer());
   const body=new ReadableStream({start(controller){controller.enqueue(pic);controller.close()}});
   const r=await fetch('attachment://v2/?disposition=draft',{method:'PUT',duplex:'half',body});
   if(!r.ok)throw Error('draft '+r.status);
   const b=new Uint8Array(await r.arrayBuffer());
   if(!b.every((x,i)=>x===pic[i]))throw Error('draft bytes');
   return b.length;
  })()`);
  assert.equal(size,fs.statSync(png).size);
 }finally{bridge.dispose();child.kill()}
console.log('Photo picker, drag, decode, native draft PUT through IPC, mixed types, item fallback and document checks passed',process.versions.electron);app.exit(0);
}).catch(err=>{console.error(err);app.exit(1)});
