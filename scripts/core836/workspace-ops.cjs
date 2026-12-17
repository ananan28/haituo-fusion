'use strict';
// Wired by the pinned 1.6.9 extraction in workspace_port.py. Empty until a root actually attaches a guest.
module.exports=function workspace({electron:E,accounts,getRoot,entry,workspaceForSession},{addMenu,accountMenu,readUnread,promptLabel}){
 const byID=new Map(),byContents=new Map(),guestID=/^(whatsapp|telegram)-[a-z0-9][a-z0-9_-]{0,47}$/;
 function live(root){return root&&!root.isDestroyed()}
 function host(event){
  const root=getRoot();
  if(!live(root)||accounts.backend||event?.sender!==root.webContents||!event.senderFrame||event.senderFrame!==event.sender.mainFrame||event.senderFrame.url!==entry())throw Error('Untrusted workspace request');
  return root;
 }
 function track(owner,g){
  const root=getRoot();if(!live(root)||root.webContents!==owner||!g||g.isDestroyed()||g.getType()!=='webview')return false;
  const id=workspaceForSession(g.session);if(typeof id!=='string'||!guestID.test(id))return false;
  if(byID.get(id)===g&&byContents.get(g.id)===g)return true;
  {
   // Keep the existing partition so upgrades preserve the local profile.
   // Check again when Chromium replaces the renderer during navigation.
   const isolated=()=>{
    if(g.isDestroyed()||workspaceForSession(g.session)!==id||
       E.session.fromPartition('persist:caisheng-'+id)!==g.session)return false;
    const pid=g.getOSProcessId();
    for(const [other,view] of byID){
     if(other===id||view.isDestroyed())continue;
     if(view.session===g.session||(pid>0&&pid===view.getOSProcessId()))return false;
    }
    return true;
   };
   const enforce=()=>{
    if(isolated())return true;
    if(!g.isDestroyed())g.close();
    return false;
   };
   if(!enforce())return false;
   g.on('dom-ready',enforce);
   g.on('did-navigate',enforce);
  }
  if(id.startsWith('whatsapp-'))g.on('context-menu',(event,params)=>{
   if(!validGuest(g)||event.defaultPrevented)return;
   const valid=()=>live(root)&&validGuest(g),items=[],flags=params.editFlags||{};
   const add=(label,fn)=>items.push({label,click:()=>{if(valid())fn()}});
   if(params.selectionText?.trim()||flags.canCopy)add('复制文字',()=>g.copy());
   if(params.mediaType==='image'&&params.hasImageContents)add('复制图片',()=>g.copyImageAt(params.x,params.y));
   if(params.isEditable){if(flags.canCut)add('剪切',()=>g.cut());if(flags.canPaste)add('粘贴',()=>g.paste());if(flags.canSelectAll)add('全选',()=>g.selectAll())}
   if(!items.length)return;
   event.preventDefault();E.Menu.buildFromTemplate(items).popup({window:root});
  });
  const old=byID.get(id),wcID=g.id;if(old&&old!==g)byContents.delete(old.id);byContents.set(wcID,g);byID.set(id,g);
  g.once('destroyed',()=>{if(byID.get(id)===g)byID.delete(id);if(byContents.get(wcID)===g)byContents.delete(wcID)});return true;
 }
 function validGuest(g){
  if(!g||g.isDestroyed()||byContents.get(g.id)!==g||byID.get(workspaceForSession(g.session))!==g)return false;
  try{const u=new URL(g.getURL()),site=workspaceForSession(g.session).split('-')[0]==='whatsapp'?'web.whatsapp.com':'web.telegram.org';
   return u.protocol==='https:'&&u.host===site&&!u.username&&!u.password}catch{return false}
 }
 function reveal(id,route){
  const r=getRoot();if(!live(r)||r.webContents.isDestroyed()||r.webContents.mainFrame.url!==entry())return;
  if(r.isMinimized())r.restore();
  r.show();r.focus();r.flashFrame(false);
  r.webContents.send('haituo:notification-selected',id,route);
 }
 const handle=(name,fn)=>E.ipcMain.handle('caisheng:'+name,(event,...args)=>fn(host(event),event,...args));
 function menu(root,title,items){return new Promise(resolve=>{
  let finished=false;const done=v=>{if(!finished){finished=true;resolve(v)}};
  E.Menu.buildFromTemplate([{label:title,enabled:false},{type:'separator'},...items.map(item=>({label:item.label,type:'normal',click:()=>done(item.value)}))])
   .popup({window:root,callback:()=>done(null)});
 })}
 const saneCount=v=>Number.isSafeInteger(v)&&v>=0;
 // Native Signal publishes its badge on the account backend. Route it to the
 // originating tab as well as retaining upstream's desktop app badge.
 if(accounts.backend){
  E.ipcMain.on('set-badge-count',(ev,v)=>{if(ev.sender===getRoot()?.webContents&&saneCount(v)&&process.connected)process.send({type:'ht169:badge',count:v},()=>{})});
 }else{
  const publish=(id,count)=>{const r=getRoot();if(live(r)&&saneCount(count))r.webContents.send('caisheng:unread-count',{id,count})};
  accounts.onChildMessage((id,_c,m)=>{if(m?.type==='ht169:badge')publish(id,m.count)});
  E.ipcMain.on('set-badge-count',(ev,v)=>{try{host(ev);publish('signal-main',v)}catch{}});
  handle('show-add-menu',(r)=>menu(r,'新增账号',addMenu));handle('show-account-menu',(r)=>menu(r,'账号管理',accountMenu));
  handle('edit-account-label',async(r,e,data)=>{
   if(!data||typeof data.id!=='string'||typeof data.label!=='string')return null;const label=data.label.slice(0,40);
   if(data.platformId==='signal'&&data.id!=='signal-main'){let selected=null;accounts.forEachView((id,v)=>{if(id===data.id)selected=v.webContents});return selected&&!selected.isDestroyed()?promptLabel({webContents:selected,isDestroyed:()=>selected.isDestroyed()},label):null}
   if(data.id!=='signal-main'&&(!guestID.test(data.id)||data.id.split('-')[0]!==data.platformId))return null;
   // The label may identify a customer. Keep it in a trusted local renderer, even for a web account.
   return promptLabel(r,label);
  });
  handle('clear-workspace-data',async(_r,_e,partition)=>{
   if(typeof partition!=='string'||!partition.startsWith('persist:caisheng-'))throw Error('Invalid desktop partition');
   const id=partition.slice('persist:caisheng-'.length);if(!guestID.test(id))throw Error('Invalid web account');
   const session=E.session.fromPartition(partition),bound=workspaceForSession(session);if(bound!=null&&bound!==id)throw Error('Workspace mismatch');
   await session.clearStorageData();await session.clearCache();await session.closeAllConnections();return true;
  });
  handle('reload-web-workspace',(_r,_e,id)=>{const g=byID.get(id);if(!g||g.isDestroyed())throw Error('网页账号不存在或尚未加载');g.stop();g.reload();return {ok:true}});
  handle('reload-web-contents',(_r,_e,id)=>{const g=byContents.get(id);if(!g||g.isDestroyed())throw Error('网页账号不存在或尚未加载');g.reload();return {ok:true}});
  handle('get-web-unread-count',async(_r,_e,id)=>{const g=byContents.get(id);if(!validGuest(g))return 0;return readUnread(g)});
  handle('refresh-signal-profile',(_r,e,id)=>accounts.refresh(e,id));
  E.ipcMain.on('haituo:signal-notification-click',event=>{
   const id=accounts.workspaceFor(event);
   if(id)return reveal(id);
   try{host(event);reveal('signal-main')}catch{}
  });
  E.ipcMain.on('haituo:web-notification-click',event=>{
   const g=event.sender;
   if(validGuest(g)&&event.senderFrame===g.mainFrame)reveal(workspaceForSession(g.session));
  });
  handle('show-web-notification',(r,_e,d)=>{
   const id=d?.workspaceId,g=byID.get(id);
   if(!validGuest(g)||g.id!==d.contentsId)return false;
   const route=typeof d.route==='string'&&/^[a-z0-9-]{1,64}$/.test(d.route)?d.route:null;
   if(E.Notification.isSupported()){
    const notification=new E.Notification({title:String(d.title||'WhatsApp').slice(0,80),body:String(d.body||'收到新消息').slice(0,200),silent:false});
    notification.once('click',()=>{
     if(getRoot()===r&&validGuest(g)&&byID.get(id)===g)reveal(id,route?{key:route,contentsId:g.id}:null);
    });
    notification.show();
   }
   if(!r.isFocused())r.flashFrame(true);return true});
  // No new server or credential path: the 1.6.9 shell never calls its legacy login wrapper.
  handle('login',()=>({ok:false,code:'NOT_ENABLED',error:'此版本未启用账号密码登录'}));
  E.ipcMain.on('haituo:order-selected-account',event=>{try{host(event);accounts.order(event)}catch{}});
  E.ipcMain.on('caisheng:web-unread-direct',(event,d)=>{
   const g=event.sender,r=getRoot();if(!live(r)||!validGuest(g)||event.senderFrame!==g.mainFrame||!d||workspaceForSession(g.session)!==d.id||!Number.isFinite(d.count))return;
   const row={id:d.id,count:Math.min(Number.MAX_SAFE_INTEGER,Math.max(0,Math.floor(d.count)))};
   for(const key of ['increased','incomingChanged','authoritative','stableZero','archivedExcluded'])if(typeof d[key]==='boolean')row[key]=d[key];
   r.webContents.send('caisheng:unread-count',row);
  });
 }
 return {track};
};
