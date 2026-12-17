'use strict';
// Run against the actual factory bytes generated into 8.36, including the original 1.6.9 menu template.
const assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),vm=require('node:vm');
let raw=process.argv[2];if(!raw)throw Error('expected linked factory module');const make=require(require('path').resolve(raw));
(async()=>{
 const main=new EventEmitter();const handlers=new Map();main.handle=(key,cb)=>handlers.set(key,cb);
 const url='file:///app/background.html',frame={url};const root={isDestroyed:()=>false,webContents:{isDestroyed:()=>false,mainFrame:frame,send(...args){sent.push(args)},async executeJavaScript(){return 'test note'}}},owner={sender:root.webContents,senderFrame:frame};
 const sent=[],ops=[],ws=new Map(),notifications=[];let currentMenu,scope;root.isFocused=()=>true;
 const E={ipcMain:main,Notification:class extends EventEmitter{constructor(d){super();this.d=d}static isSupported(){return true}show(){notifications.push(this)}},Menu:{buildFromTemplate(list){currentMenu=list;return {popup(o){scope=o}}}},session:{fromPartition:k=>s(k)}};
 const sessions=new Map();
 function s(k){if(!sessions.has(k))sessions.set(k,{clearStorageData:async()=>ops.push(['storage',k]),clearCache:async()=>ops.push(['cache',k]),closeAllConnections:async()=>ops.push(['connections',k])});return sessions.get(k)}
 let childMessage;const accounts={backend:false,onChildMessage(fn){childMessage=fn},order(e){assert.equal(e,owner);ops.push(['order'])},refresh(e,id){assert.equal(e,owner);return {profile:id}},forEachView(){}};
 const api=make({electron:E,accounts,getRoot:()=>root,entry:()=>url,workspaceForSession:ss=>ws.get(ss)});
 const call=(name,ev,...a)=>handlers.get('caisheng:'+name)(ev,...a);
 function guest(id,seq,domain){const p='persist:caisheng-'+id;const session=s(p);ws.set(session,id);const g=new EventEmitter();Object.assign(g,{id:seq,session,getOSProcessId:()=>100+seq,close:()=>g.emit('destroyed'),getType:()=>'webview',mainFrame:{url:'https://'+domain},getURL:()=>'https://'+domain,isDestroyed:()=>false,stop(){ops.push(['stop',seq])},reload(){ops.push(['reload',seq])},executeJavaScript:async js=>vm.runInNewContext(js,{document:{querySelectorAll:()=>[{innerText:'Unread 17',children:[1],getAttribute:()=>''}]}})});return g}
 const a=guest('whatsapp-aaa',11,'web.whatsapp.com'),b=guest('telegram-bbb',12,'web.telegram.org'),other=guest('whatsapp-ccc',13,'web.whatsapp.com');
 assert.equal(api.track(root.webContents,a),true);assert.equal(api.track(root.webContents,b),true);assert.equal(api.track({},other),false);
 assert.equal(api.track(root.webContents,a),true);assert.equal(a.listenerCount('context-menu'),1);
 const clash=guest('whatsapp-dup',14,'web.whatsapp.com');
 clash.getOSProcessId=a.getOSProcessId;
 assert.equal(api.track(root.webContents,clash),false);
 const tgClash=guest('telegram-dup',15,'web.telegram.org');
 tgClash.getOSProcessId=b.getOSProcessId;
 assert.equal(api.track(root.webContents,tgClash),false);
 assert.equal(api.track(root.webContents,other),true);
 assert.notEqual(other.session,a.session);
 assert.notEqual(other.getOSProcessId(),a.getOSProcessId());
 other.getOSProcessId=a.getOSProcessId;
 other.emit('dom-ready');
 assert.equal(await call('get-web-unread-count',owner,13),0);
 const actions=[];a.copyImageAt=(x,y)=>actions.push([a.id,x,y]);a.paste=()=>actions.push(['paste',a.id]);
 const context={preventDefault(){this.prevented=true}};
 a.emit('context-menu',context,{mediaType:'image',hasImageContents:true,x:9,y:7});assert(context.prevented);assert.equal(scope.window,root);currentMenu[0].click();
 a.emit('context-menu',context,{isEditable:true,editFlags:{canPaste:true}});currentMenu[0].click();assert.deepEqual(actions,[[11,9,7],['paste',11]]);
 assert.equal(b.listenerCount('context-menu'),0);

 for(const [menu,values] of [['show-add-menu',['signal','whatsapp','telegram']],['show-account-menu',['edit','refresh','upload','open','delete']]]){
  for(let i=0;i<values.length;i++){const promised=call(menu,owner);assert.equal(scope.window,root);currentMenu[2+i].click();scope.callback();assert.equal(await promised,values[i])}
  const dismissed=call(menu,owner);scope.callback();assert.equal(await dismissed,null);
 }
 assert.deepEqual(await call('refresh-signal-profile',owner,'signal-test'),{profile:'signal-test'});
 assert.equal(await call('get-web-unread-count',owner,11),17);assert.equal(await call('get-web-unread-count',owner,13),0);
 assert.deepEqual(await call('reload-web-workspace',owner,'whatsapp-aaa'),{ok:true});
 assert.deepEqual(await call('reload-web-contents',owner,12),{ok:true});
 assert.throws(()=>call('reload-web-contents',owner,13));assert.deepEqual(ops,[['stop',11],['reload',11],['reload',12]]);
 assert.equal(await call('edit-account-label',owner,{id:'whatsapp-aaa',platformId:'whatsapp',label:'test note'}),'test note');
 assert.equal(await call('show-web-notification',owner,{title:'fixture',body:'demo',workspaceId:'whatsapp-aaa',contentsId:11,route:'route-a'}),true);
 assert.equal(notifications.length,1);
 assert.throws(()=>call('show-web-notification',{sender:a,senderFrame:a.mainFrame},{title:'fixture',body:'demo'}));
 const partition='persist:caisheng-telegram-bbb';
 for(const e of [{sender:a,senderFrame:a.mainFrame},{sender:root.webContents,senderFrame:{url}}])assert.throws(()=>call('clear-workspace-data',e,partition),/Untrusted/);
 await assert.rejects(call('clear-workspace-data',owner,'persist:haituo-signal-main'));await assert.rejects(call('clear-workspace-data',owner,'persist:caisheng-telegram-../'));
 assert.deepEqual(ops,[['stop',11],['reload',11],['reload',12]]);
 await call('clear-workspace-data',owner,partition);assert.deepEqual(ops.slice(-3),[['storage',partition],['cache',partition],['connections',partition]]);
 main.emit('caisheng:web-unread-direct',{sender:a,senderFrame:a.mainFrame},{id:'telegram-bbb',count:8});
 main.emit('caisheng:web-unread-direct',{sender:a,senderFrame:{url:a.getURL()}},{id:'whatsapp-aaa',count:8});
 assert.equal(sent.length,0);
 main.emit('caisheng:web-unread-direct',{sender:a,senderFrame:a.mainFrame},{id:'whatsapp-aaa',count:9,stableZero:false,rogueProp:true});assert.deepEqual(sent,[['caisheng:unread-count',{id:'whatsapp-aaa',count:9,stableZero:false}]]);
 main.emit('set-badge-count',owner,2);childMessage('signal-fixture-child',{}, {type:'ht169:badge',count:3,id:'wrong'});
 assert.deepEqual(sent.slice(-2),[['caisheng:unread-count',{id:'signal-main',count:2}],['caisheng:unread-count',{id:'signal-fixture-child',count:3}]]);
 assert.equal((await call('login',owner,{})).code,'NOT_ENABLED');
 const shown=[];Object.assign(root,{isMinimized:()=>true,restore:()=>shown.push('restore'),show:()=>shown.push('show'),focus:()=>shown.push('focus'),flashFrame:v=>shown.push(v)});
 accounts.workspaceFor=ev=>ev.sender===b?'signal-fixture-child':null;
 main.emit('haituo:signal-notification-click',owner);
 main.emit('haituo:signal-notification-click',{sender:b});
 assert.deepEqual(sent.slice(-2).map(x=>x[1]),['signal-main','signal-fixture-child']);
 shown.length=0;
 notifications[0].emit('click');
 assert.deepEqual(shown,['restore','show','focus',false]);
 assert.deepEqual(sent.at(-1),['haituo:notification-selected','whatsapp-aaa',{key:'route-a',contentsId:11}]);
 assert.equal(await call('show-web-notification',owner,{workspaceId:'telegram-bbb',contentsId:11}),false);
 assert.equal(await call('show-web-notification',owner,{workspaceId:'whatsapp-aaa',contentsId:11}),true);
 a.emit('destroyed');notifications[1].emit('click');assert.equal(shown.length,4);assert.equal(await call('get-web-unread-count',owner,11),0);
 console.log('WORKSPACE_169_PASS: original menu values/dismissal, three platforms, independent refresh, guarded notifications/unread/reload, profile-scoped explicit clear only, inactive login.');
})().catch(e=>{console.error(e);process.exitCode=1});
