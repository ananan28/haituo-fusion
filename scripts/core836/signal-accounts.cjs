'use strict';
module.exports=function accounts(E,dependencies,makePanes){
 const {getRoot,getEntry,getPath,media,mediaFiles,secureView,menu,dispatch,readyConfig,closeDB}=dependencies;
 const backend=process.argv.some(v=>v.startsWith('--caisheng-profile=')&&v!=='--caisheng-profile=signal-main');
 if(backend&&typeof process.send!=='function')throw Error('Embedded Signal backend must have a parent');
 if(backend&&process.platform==='darwin'){
  const accessory=()=>E.app.setActivationPolicy('accessory');
  if(E.app.isReady())accessory();else E.app.once('ready',accessory);
 }
 const CORE_RESTART=75, restartBudget=new Map();let wantsCoreRestart=false;
 const syncChannels=new Set(['get-config','get-user-data-path','locale-data','country-display-names','OS.getClassName','native-theme:init']);
 const send=(p,m)=>new Promise((resolve,reject)=>{if(!p.connected)return reject(Error('Signal backend disconnected'));p.send(m,e=>e?reject(e):resolve())});
 // Only locally verified account frames may delegate these original application routes.
 const translated=new Set(['caisheng:get-translation-config','caisheng:set-translation-config','caisheng:translate','caisheng:webview-translate','caisheng:get-translation-shortcut']);
 const messages={BALANCE:'余额不足',QUOTA:'额度已用完',LANGUAGE:'源语言和目标语言相同',NOKEY:'未配置 API Key',SYNC:'子账号翻译配置未同步，请切回此账号后重试',AUTH401:'翻译服务未接受认证（401），请检查该服务的密钥与 API 地址是否匹配',AUTH403:'翻译服务拒绝访问（403），请检查该项目和所选模型的访问权限',AUTH:'翻译服务拒绝认证，请检查当前服务的密钥或项目权限',RATE:'翻译服务限流，请稍后重试',CONFIG:'翻译服务配置不完整，请检查所选服务',NETWORK:'翻译服务连接失败或超时，请重试',SOURCE:'翻译请求来源未通过校验，请重开该账号标签',STORE:'未能读取或写入本机译文记录',ROUTE:'当前账号的翻译接口没有就绪',PROVIDER:'翻译服务未返回可用译文',STOP:'Signal 子账号连接已断开，请重新打开标签'};
 function reason(e){const m=String(e?.message||''),n=Number(e?.status);if(m==='子账号翻译配置未同步')return 'SYNC';if(n===401||n===403)return 'AUTH'+n;
 const codes=new Set([...m.matchAll(/\bHTTP\s+(401|403)\b/gi)].map(v=>v[1]));
 if(codes.size===1)return 'AUTH'+[...codes][0];
 if(codes.size>1||/\b(?:Unauthorized|Forbidden)\b/i.test(m))return 'AUTH';
 if(n===402||/HTTP 402|insufficient_balance|余额不足/i.test(m))return 'BALANCE';
 if(/额度已用完|insufficient_quota/i.test(m))return 'QUOTA';
 if(/源语言和目标语言相同/.test(m))return 'LANGUAGE';
 if(/需要 API Key|未填写 API 密钥/.test(m))return 'NOKEY';
 if(n===429||/HTTP 429|限流/i.test(m))return 'RATE';if(/Invalid translation sender|不允许的翻译请求来源|Unregistered translation guest/.test(m))return 'SOURCE';
 if(/Unknown inprocess IPC channel/.test(m))return 'ROUTE';if(/密钥|未配置|未填写/.test(m))return 'CONFIG';if(/timed out|timeout|超时|网络|fetch failed|ERR_(CONNECTION|INTERNET|NETWORK)/i.test(m))return 'NETWORK';if(/database|sqlite|decrypt|加密|解密/i.test(m))return 'STORE';return 'PROVIDER'}
 const delegatedTranslation=new WeakSet();let translationSync;
 const sessions=new Map(), byContents=new WeakMap(), childReady=new Set(), childMessage=new Set(),voiceSurface=new Map(),refreshing=new Map();
 const panes=makePanes(getRoot,(view,active)=>secureView.publishFocus(view.webContents,active),(view,visible)=>secureView.publishVisibility(view.webContents,visible));
 // The shipped file is embedded one directory above js/, the same module is read from src/app/js by
 // the offline harnesses, so resolve whichever location actually holds it.
 const captcha=require(['../js','../../src/app/js'].map(dir=>require('node:path').join(__dirname,dir,'haituo-captcha-relay.js')).find(require('node:fs').existsSync)).createCaptchaRelay({backend,
  isAlive:id=>sessions.get(id)?.child?.connected===true,
  sendToChild:(id,token)=>sessions.get(id)?.child?.send({type:'haituo-captcha-response',token}),
  announce:m=>{try{process.send?.(m)}catch{}},
  showAmbiguity:()=>{if(backend)return;const root=getRoot(),options={type:'warning',message:'验证结果未能匹配到唯一账号',detail:'请在需要验证的 Signal 账号重新点击 Continue，并完成验证后点击网页上的“打开 Signal”。如同时有多个账号要求验证，请逐个完成。'};
   try{root&&!root.isDestroyed()?E.dialog.showMessageBox(root,options):E.dialog.showMessageBox(options)}catch{}}});
 const entry=()=>getEntry();let count=0,boundRoot,stopping=false;
 function verified(event){return !!event?.senderFrame&&event.senderFrame===event.sender?.mainFrame&&event.senderFrame.url===entry()}
 function host(event){if(backend||event.sender!==getRoot()?.webContents||!verified(event))throw Error('Untrusted Signal account control')}
 function validated(id){if(typeof id!=='string'||!/^signal-[A-Za-z0-9_-]{1,64}$/.test(id)||id.toLowerCase()==='signal-main')throw Error('Invalid Signal child');return id}
 function route(event){const rec=byContents.get(event.sender);if(!rec||!verified(event)||!rec.ready)throw Error('Untrusted Signal renderer');return rec}
 function relayed(event,data,request){
  const rec=route(event);if(!data||typeof data.channel!=='string'||!data.channel||!Array.isArray(data.args)||data.channel.startsWith('haituo-child-')||['caisheng:launch-signal-profile','caisheng:sync-signal-profile','caisheng:stop-signal-profile'].includes(data.channel))throw Error('Invalid Signal account route');
  if(data.channel==='restart'){
   if(request||data.args.length)throw Error('Invalid Signal restart');
   return restartOwned(rec.id);
  }
  if(request&&voiceSurface.has(data.channel))return voiceSurface.get(data.channel)(event,...data.args);
  const id=++count;const packet={type:'ht836:invoke',id,channel:data.channel,args:data.args,request};
  if(request&&translated.has(data.channel)&&translationSync){
   const cfg=translationSync.current();
   if(!cfg||!Number.isSafeInteger(cfg.__v))throw Error('子账号翻译配置尚未同步，请重试');
   packet.configVersion=cfg.__v;
   if(rec.confirmedConfig!==cfg.__v)packet.configSnapshot=cfg;
  }
  if(!request)return send(rec.child,packet);
  return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{rec.wait.delete(id);reject(Error(translated.has(data.channel)?messages.NETWORK:'Signal backend request timed out'))},60000);
   const finish=(ok,value,code='STOP')=>{clearTimeout(timeout);rec.wait.delete(id);ok?resolve(value):reject(Error(translated.has(data.channel)?messages[Object.hasOwn(messages,code)?code:'PROVIDER']:'Signal account request failed'))};
   rec.wait.set(id,finish);send(rec.child,packet).catch(()=>finish(false))});
 }
 const guardedSync=(event,channel,otherwise)=>{if(!byContents.has(event.sender))return otherwise();const rec=route(event);
  if(!syncChannels.has(channel)||!Object.hasOwn(rec.sync,channel))throw Error('Missing Signal account context');return rec.sync[channel]};
 function drop(rec){if(sessions.get(rec.id)!==rec)return;sessions.delete(rec.id);for(const cb of rec.wait.values())cb(false);rec.media?.dispose();panes.drop(rec.id)}
 function bind(){const root=getRoot();if(root===boundRoot)return;boundRoot=root;for(const event of ['resize','maximize','unmaximize','focus','blur','hide','show','minimize','restore'])root.on(event,panes.sync)}
 function launch(event,id){
  host(event);return launchOwned(id)}
 function launchOwned(id){validated(id);bind();
  if(sessions.has(id))return {ok:true};
  if([...sessions.keys()].some(x=>x.toLowerCase()===id.toLowerCase()))throw Error('Account identifier already in use');
  const root=getRoot(),src=entry(),path=require('node:path'),partition='persist:haituo-signal-'+id;
  const v=new E.WebContentsView({webPreferences:{nodeIntegration:false,nodeIntegrationInWorker:false,contextIsolation:true,sandbox:false,backgroundThrottling:false,webviewTag:false,preload:path.join(getPath(),'bundles','preload','wrapper.js'),partition,spellcheck:false,additionalArguments:['--caisheng-inprocess','--caisheng-renderer-profile='+id]}});
  const argv=process.defaultApp?[E.app.getAppPath()]:[];
  let child;try{secureView.install(v.webContents,src,u=>E.shell.openExternal(u));menu.install({electron:E,contents:v.webContents,getWindow:getRoot,log:()=>{}});
   child=require('node:child_process').spawn(process.execPath,[...argv,'--caisheng-profile='+id],{windowsHide:true,serialization:'advanced',stdio:['ignore','ignore','ignore','ipc']});
  }catch(e){v.webContents.close();throw e}
  const rec={id,child,v,wait:new Map(),ready:false};sessions.set(id,rec);byContents.set(v.webContents,rec);
  const fail=()=>{rec.ready=false;captcha.released(id);drop(rec);if(child.connected)child.disconnect()};
  child.once('error',fail);
  child.once('disconnect',()=>{rec.ready=false;for(const cb of rec.wait.values())cb(false)});
  child.once('exit',code=>{
   if(sessions.get(id)!==rec)return;
   const recover=code===CORE_RESTART&&!rec.stopped&&!stopping&&!getRoot()?.isDestroyed();
   fail();
   if(recover&&getRoot()){const now=Date.now(),recent=(restartBudget.get(id)||[]).filter(t=>now-t<60000);
    if(recent.length<2){restartBudget.set(id,[...recent,now]);try{launchOwned(id)}catch{console.warn('Signal profile recovery could not start')}}}
  });
  try{panes.add(id,v)}catch(e){fail();throw e}
  child.on('message',async m=>{if(sessions.get(id)!==rec)return;
   if(m?.type==='ht836:ready'){if(rec.ready)return;try{
    const expected=path.join(E.app.getPath('appData'),'Haituo','SignalProfiles',id);
    if(m.sync?.['get-config']?.userDataPath!==expected||m.sync['get-user-data-path']!==expected||![...syncChannels].every(k=>Object.hasOwn(m.sync,k)))throw Error('Account profile mismatch');
    rec.sync=m.sync;rec.ready=true;rec.media=media.install(v.webContents.session,child);await mediaFiles(v.webContents.session,expected);
    if(sessions.get(id)!==rec||rec.stopped||v.webContents.isDestroyed())return;
    for(const fn of childReady)fn(id,child);await v.webContents.loadURL(src);panes.sync();
   }catch{fail()}return}
   if(m?.type==='ht836:config-applied'){if(Number.isSafeInteger(m.version)&&m.version>=0)rec.confirmedConfig=Math.max(rec.confirmedConfig??-1,m.version);return}
   if(m?.type==='haituo-captcha-pending'){captcha.claimed(id,m.seq);return}
   if(m?.type==='haituo-captcha-resolved'){captcha.released(id);return}
   if(m?.type==='ht836:result'){rec.wait.get(m.id)?.(m.ok===true,m.value,m.reason);return}
   if(typeof m?.type==='string'&&!m.type.startsWith('ht836:')){for(const fn of childMessage)fn(id,child,m);return}
   if(m?.type==='ht836:push'&&typeof m.channel==='string'&&Array.isArray(m.args)&&rec.ready&&!v.webContents.isDestroyed())v.webContents.send('haituo-child-push:'+m.channel,{args:m.args});
  });return {ok:true};
 }
 function stop(rec){if(rec.stopped)return rec.stopped;rec.stopped=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Signal database shutdown timed out')),135000);
  rec.child.once('exit',(code)=>{clearTimeout(timer);code===0?resolve(true):reject(Error('Signal account shutdown failed'))});
  send(rec.child,{type:'ht836:stop'}).catch(e=>{clearTimeout(timer);reject(e)})});return rec.stopped}
 async function restartOwned(id){
  if(refreshing.has(id))return refreshing.get(id);const rec=sessions.get(id);if(!rec||stopping)return {ok:false};
  const op=(async()=>{await stop(rec);if(stopping||rec.closed||!getRoot()||getRoot().isDestroyed())return {ok:false};return launchOwned(id)})();
  refreshing.set(id,op);try{return await op}finally{refreshing.delete(id)}
 }
 if(!backend){
  E.ipcMain.handle('caisheng:launch-signal-profile',launch);
  E.ipcMain.handle('caisheng:sync-signal-profile',(e,d)=>{host(e);if(d?.id!=null&&d.id!=='signal-main')validated(d.id);bind();panes.select(d);return true});
  E.ipcMain.handle('caisheng:stop-signal-profile',(e,id)=>{host(e);const r=sessions.get(validated(id));if(r)r.closed=true;return r?stop(r):true});
  E.ipcMain.handle('haituo-child-invoke',(e,d)=>relayed(e,d,true));E.ipcMain.on('haituo-child-send',(e,d)=>{try{relayed(e,d,false).catch(()=>{})}catch{}});
  E.app.on('before-quit',e=>{if(!sessions.size||stopping)return;e.preventDefault();stopping=true;Promise.allSettled([...sessions.values()].map(stop)).then(()=>E.app.quit())});
 }else{
  E.app.on('before-quit',e=>{if(wantsCoreRestart&&!stopping){e.preventDefault();void close()}});
  let attached=false;const close=async()=>{if(stopping)return;stopping=true;try{await closeDB(attached&&process.connected);E.app.exit(wantsCoreRestart?CORE_RESTART:0)}catch{E.app.exit(1)}};
  process.once('disconnect',close);
  process.on('message',async m=>{if(captcha.receive(m))return;if(m?.type==='ht836:stop'){await close();return}if(m?.type!=='ht836:invoke'||typeof m.channel!=='string'||!Array.isArray(m.args))return;
   const wc=getRoot()?.webContents;if(!wc||wc.isDestroyed())return;
   const ev={sender:wc,senderFrame:wc.mainFrame,reply:(c,...args)=>wc.send(c,...args)};
   if(translated.has(m.channel))delegatedTranslation.add(ev);
   try{if(translated.has(m.channel)&&translationSync){
     if(m.configSnapshot)translationSync.apply(m.configSnapshot);
     if(!Number.isSafeInteger(m.configVersion)||translationSync.version()!==m.configVersion)throw Error('子账号翻译配置未同步');
    }
    if(m.channel==='signal-app-loaded')attached=true;const value=await dispatch(m.channel,m.args,ev);if(m.request)await send(process,{type:'ht836:result',id:m.id,ok:true,value})}
   catch(e){if(m.request)await send(process,{type:'ht836:result',id:m.id,ok:false,reason:translated.has(m.channel)?reason(e):undefined}).catch(()=>{})}
  });
 }
 return {backend,captcha,noteCoreRestart(){if(backend)wantsCoreRestart=true},coreExitCode:fallback=>backend&&wantsCoreRestart?CORE_RESTART:fallback,windowOptions:g=>backend?{...g,show:false,skipTaskbar:true,focusable:false,hiddenInMissionControl:true}:g,guardedSync,translationOrigin:ev=>backend&&delegatedTranslation.has(ev)?entry():null,
  setTranslationSync(sync){translationSync=sync},
  onVoiceSurface(channel,handler){if(!['caisheng:activate-voice-control','caisheng:capture-voice-media','caisheng:transcribe-audio'].includes(channel)||typeof handler!=='function'||voiceSurface.has(channel))throw Error('Invalid local media control');voiceSurface.set(channel,handler)},
  order(event){host(event);panes.sync()},
  async refresh(event,id){host(event);if(id==='signal-main'){getRoot().webContents.reload();return {ok:true}}validated(id);
   return restartOwned(id)},

  workspaceFor:event=>{const rec=event?.sender&&byContents.get(event.sender);return rec&&verified(event)?rec.id:null},
  forEachChild:fn=>{for(const rec of sessions.values())fn(rec.id,rec.child)},
  forEachView:fn=>{for(const rec of sessions.values())fn(rec.id,rec.v)},
  onChildReady(fn){childReady.add(fn)},onChildMessage(fn){childMessage.add(fn)},async ready(){await send(process,{type:'ht836:ready',sync:await readyConfig()})},
  hide(w){w.show=()=>{};w.showInactive=()=>{};w.webContents.send=(channel,...args)=>{if(channel!=='set-window-focus')send(process,{type:'ht836:push',channel,args}).catch(()=>{})}}};
}
