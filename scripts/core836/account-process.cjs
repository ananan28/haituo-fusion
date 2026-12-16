'use strict';
// Shared by the desktop owner and the dedicated Electron instance. The child
// never receives a path, URL, translation key or executable from web content.
module.exports=function accountProcess(E){
 const path=require('node:path'),fs=require('node:fs');
 const valid=id=>typeof id==='string'&&/^(whatsapp|telegram)-[a-z0-9][a-z0-9_-]{0,47}$/.test(id);
 const origin=id=>id.startsWith('whatsapp-')?'https://web.whatsapp.com':'https://web.telegram.org';
 const channels=new Set(['get-translation-config','set-translation-config','translate','transcribe-audio','read-clipboard-image'].map(v=>'caisheng:'+v));
 const send=(peer,m)=>{if(!peer.connected)return false;try{peer.send(m,()=>{});return true}catch{return false}};
 function owner({root,entry,dispatch,bind,spawn=require('node:child_process').spawn}){
  const workers=new Map();
  let stopping=false;
  const broadcast=payload=>{for(const w of workers.values())send(w.child,{type:'config',payload})};
  function stop(id){
   const w=workers.get(id);if(!w)return Promise.resolve();
   if(!w.closing){w.closing=true;send(w.child,{type:'stop'});
    w.timer=setTimeout(()=>{if(workers.get(id)===w)w.child.kill()},8000);w.timer.unref()}
   return w.done;
  }
  function open(id,label){
   if(stopping||!valid(id))throw Error('无效的网页账号');
   const existing=workers.get(id);
   if(existing){
    if(existing.closing)return existing.done.then(()=>open(id,label));
    return existing.ready;
   }
   const args=process.defaultApp?[E.app.getAppPath()]:[];
   const child=spawn(process.execPath,[...args,'--haituo-web-account='+id],{
    windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],serialization:'advanced'
   });
   let resolve,reject,done;
   const w={child,ready:new Promise((a,b)=>{resolve=a;reject=b}),done:new Promise(r=>done=r)};
   workers.set(id,w);
   const session={};bind(session,id);
   const frame={url:origin(id)+'/'},event={sender:{session,mainFrame:frame},senderFrame:frame};
   const timeout=setTimeout(()=>{reject(Error('账号进程启动超时'));stop(id)},45000);
   const finish=()=>{
    const win=root();
    if(w.active&&!w.closing&&win&&!win.isDestroyed())win.webContents.send('haituo:account-paint',id,{type:'failed',revision:w.revision});
    clearTimeout(timeout);clearTimeout(w.timer);
    if(workers.get(id)===w)workers.delete(id);
    reject(Error('账号进程已退出'));done();
   };
   child.once('error',finish);child.once('exit',finish);
   child.on('message',async msg=>{
    if(workers.get(id)!==w||w.closing||!msg)return;
    if(msg.type==='ready'){clearTimeout(timeout);resolve({pid:child.pid});return}
    if(['frame','failed','cursor','context'].includes(msg.type)){
     const win=root();
     if(!w.active||!win||win.isDestroyed()||msg.type==='frame'&&msg.revision!==w.revision){
      if(msg.type==='frame')send(child,{type:'ack'});return
     }
     if(msg.type==='context'){
      const items=[];
      for(const [name,label] of [['cut','剪切'],['copy','复制'],['paste','粘贴'],['selectAll','全选']]){
       if(msg.flags?.['can'+name[0].toUpperCase()+name.slice(1)])items.push({label,click:()=>send(child,{type:'edit',name})});
      }
      if(msg.image)items.push({label:'复制图片',click:()=>send(child,{type:'copy-image',x:msg.x,y:msg.y})});
      if(items.length)E.Menu.buildFromTemplate(items).popup({window:win});return;
     }
     win.webContents.send('haituo:account-paint',id,{...msg,revision:w.revision});
     return;
    }
    if(msg.type==='unread'){
     const win=root();
     if(!win||win.isDestroyed()||!Number.isSafeInteger(msg.count)||msg.count<0)return;
     win.webContents.send('caisheng:unread-count',{id,count:msg.count,stableZero:msg.stableZero===true,increased:msg.increased===true,incomingChanged:msg.incomingChanged===true,authoritative:msg.authoritative===true,archivedExcluded:msg.archivedExcluded===true});
     return;
    }
    if(msg.type!=='call'||!channels.has(msg.channel)||!Number.isSafeInteger(msg.seq)||!Array.isArray(msg.args))return;
    try{
     const result=await dispatch(msg.channel,event,...msg.args);
     if(workers.get(id)===w&&!w.closing)send(child,{type:'reply',seq:msg.seq,result});
    }catch(e){send(child,{type:'reply',seq:msg.seq,error:String(e.message||'翻译请求失败').slice(0,500)})}
   });
   send(child,{type:'title',label:typeof label==='string'?label.slice(0,60):id});
   return w.ready;
  }
  const reload=id=>{const w=workers.get(id);return !!w&&!w.closing&&send(w.child,{type:'reload'})};
  function trusted(event){
   const win=root();return !!win&&!win.isDestroyed()&&event.sender===win.webContents&&event.senderFrame===event.sender.mainFrame&&event.senderFrame?.url===entry();
  }
  E.ipcMain.on('haituo:account-view',(event,id,m)=>{
   if(!trusted(event)||!valid(id)||!m)return;
   const w=workers.get(id);if(!w||w.closing)return;
   if(m.type==='viewport'){
    if(!Number.isSafeInteger(m.revision))return;
    w.active=m.active===true;w.revision=m.revision;
    const size=n=>Math.max(32,Math.min(4096,Math.round(Number(n)||32)));
    send(w.child,{type:'viewport',active:w.active,revision:w.revision,width:size(m.width),height:size(m.height)});return;
   }
   if(m.type==='ack'){send(w.child,{type:'ack'});return}
   if(!w.active||m.revision!==w.revision)return;
   if(m.type==='insert'&&typeof m.text==='string'&&m.text.length<=65536)send(w.child,{type:'insert',text:m.text});
   if(m.type==='edit'&&typeof m.name==='string')send(w.child,{type:'edit',name:m.name});
   if(m.type==='input'&&['mouseDown','mouseUp','mouseMove','mouseWheel','keyDown','keyUp'].includes(m.event?.type))send(w.child,{type:'input',event:m.event});
  });
  E.ipcMain.handle('haituo:account-process',(event,command,id,label)=>{
   const win=root();if(!win||win.isDestroyed()||win.webContents!==event.sender||event.senderFrame!==event.sender.mainFrame||event.senderFrame?.url!==entry()||!valid(id))throw Error('非法账号操作');
   if(command==='open')return open(id,label);
   if(command==='stop')return stop(id);
   if(command==='reload')return reload(id)||open(id,label);
   throw Error('未知账号操作');
  });
  const closeAll=()=>{stopping=true;return Promise.all([...workers.keys()].map(stop))};
  E.app.on('before-quit',()=>{void closeAll()});
  return {open,stop,broadcast,reload,closeAll};
 }
 async function child(id,hostFactory,localHandlers,fixture){
  if(!valid(id)||!process.connected||!process.send)throw Error('Invalid account launch');
  if(process.platform==='darwin')E.app.once('ready',()=>E.app.setActivationPolicy('accessory'));
  const base=path.join(E.app.getPath('appData'),'Haituo','WebAccounts',id);
  fs.mkdirSync(base,{recursive:true});
  E.app.setPath('userData',base);E.app.setPath('sessionData',base);
  if(!E.app.requestSingleInstanceLock()){E.app.exit(2);return}
  let win,guest,seq=0,title=id,closing=false;
  const pending=new Map();

  const flush=()=>{if(guest&&!guest.isDestroyed())guest.session.flushStorageData()};
  const stop=async()=>{
   if(closing)return;closing=true;
   try{flush();await guest?.session?.cookies.flushStore()}catch{}
   E.app.exit(0);
  };
  process.on('disconnect',stop);
  process.on('message',msg=>{
   if(!msg||closing)return;
   if(msg.type==='stop')return void stop();
   if(msg.type==='title'){title=msg.label;win?.setTitle(title)}

   if(msg.type==='reload'&&guest&&!guest.isDestroyed())guest.reload();
   if(msg.type==='config'&&guest&&!guest.isDestroyed())guest.send('caisheng:translation-config-changed',msg.payload);
   if(msg.type==='reply'){
    const item=pending.get(msg.seq);if(!item)return;
    clearTimeout(item.timer);pending.delete(msg.seq);
    if(msg.error)item.reject(Error(msg.error));else item.resolve(msg.result);
   }
  });
  await E.app.whenReady();
  const partition='persist:caisheng-'+id,site=origin(id);
  const src=site+(id.startsWith('whatsapp-')?'/?haituoWorkspace='+encodeURIComponent(id) :'/k/');
  const host=hostFactory(E,path,E.app.getAppPath(),console);
  const verified=ev=>{
   if(!guest||guest.isDestroyed()||ev.sender!==guest||ev.senderFrame!==guest.mainFrame||host.lookup(guest.session)!==id||new URL(ev.senderFrame.url).origin!==site)throw Error('Invalid account frame');
   return id;
  };
  for(const channel of channels)E.ipcMain.handle(channel,(ev,...args)=>{
   verified(ev);
   return new Promise((resolve,reject)=>{
    const key=++seq,timer=setTimeout(()=>{pending.delete(key);reject(Error('账号请求超时'))},210000);
    pending.set(key,{resolve,reject,timer});
    if(!send(process,{type:'call',channel,args,seq:key})){clearTimeout(timer);pending.delete(key);reject(Error('主窗口已退出'))}
   });
  });
  E.ipcMain.on('caisheng:web-unread-direct',(ev,d)=>{
   try{verified(ev);if(d?.id===id)send(process,{...d,type:'unread'})}catch{}
  });
  localHandlers(E,verified,()=>visible);
  if(fixture)await fixture.setup(E.session.fromPartition(partition),site);
  // The web account only paints offscreen. It cannot present another app
  // window or navigate the desktop shell.
  const prefs={partition,offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true,nodeIntegration:false};
  host.attach({preventDefault(){throw Error('Rejected account URL')}},prefs,{partition,src});
  prefs.additionalArguments=(prefs.additionalArguments||[]).filter(v=>!v.startsWith('--haituo-canvas-profile='));
  prefs.additionalArguments.push('--haituo-inline-account');
  win=new E.BrowserWindow({show:false,frame:false,skipTaskbar:true,width:900,height:630,webPreferences:prefs});
  guest=win.webContents;
  if(host.lookup(guest.session)!==id)throw Error('Unexpected account partition');
  host.track({sender:null},guest);
  guest.setWindowOpenHandler(()=>({action:'deny'}));
  guest.setFrameRate(20);
  let busy=false,dirty=false,visible=false,revision=0;
  guest.on('paint',(_,rect,image)=>{
   if(!visible||closing||image.isEmpty())return;
   if(busy){dirty=true;return}
   busy=true;
   send(process,{type:'frame',revision,png:image.toPNG()});
  });
  guest.on('cursor-changed',(_,cursor)=>send(process,{type:'cursor',cursor}));
  guest.on('render-process-gone',()=>{if(!closing)void stop()});
  guest.on('context-menu',(_,params)=>{
   send(process,{type:'context',flags:params.editFlags,image:params.mediaType==='image',x:params.x,y:params.y});
  });
  process.on('message',m=>{
   if(closing||!m||guest.isDestroyed())return;
   if(m.type==='ack'){busy=false;if(visible&&dirty){dirty=false;guest.invalidate()}return}
   if(m.type==='viewport'){
    visible=!!m.active;revision=m.revision;
    if(!visible){guest.stopPainting();flush();return}
    win.setContentSize(m.width,m.height);
    guest.startPainting();guest.invalidate();return;
   }
   if(!visible)return;
   if(m.type==='edit'&&['copy','cut','paste','selectAll','undo','redo'].includes(m.name))guest[m.name]();
   if(m.type==='copy-image')guest.copyImageAt(m.x,m.y);
   if(m.type==='insert')guest.insertText(m.text).catch(()=>{});
   if(m.type==='input')guest.sendInputEvent(m.event);
  });
  guest.once('dom-ready',()=>{if(!closing){send(process,{type:'ready'});fixture?.ready(guest,flush)}});
  guest.on('did-fail-load',(_,code,desc,url,main)=>{if(main&&code!==-3)send(process,{type:'failed'})});
  await guest.loadURL(src);
  setInterval(flush,10000).unref();
 }
 return {owner,child};
};
