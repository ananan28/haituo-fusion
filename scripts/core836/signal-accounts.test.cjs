'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const makePanes=require('./signal-panes.cjs'),makeAccounts=require('./signal-accounts.cjs');
test('five native-view fixtures: layout and z-order through in-window switching, drag and resize',()=>{
 const kids=[];const rect={x:80,y:90,width:800,height:600};let active=true;
 const root={contentView:{get children(){return [...kids]},addChildView(v){const i=kids.indexOf(v);if(i>=0)kids.splice(i,1);kids.push(v)},removeChildView(v){kids.splice(kids.indexOf(v),1)}},getContentBounds:()=>rect,isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false,isFocused:()=>active};
 const p=makePanes(()=>root,(v,a)=>v.focusState=a,(v,x)=>v.mirrored=x);
 const panes=Array.from({length:5},()=>({v:true,setBounds(b){this.bounds=b},webContents:Object.assign(new EventEmitter(),{focus(){},isDestroyed:()=>false,close(){}}),getVisible(){return this.v},setVisible(v){this.v=v}}));
 panes.forEach((v,i)=>p.add('signal-'+i,v));
 function select(i){p.select({id:'signal-'+i,x:0,y:120,width:rect.width,height:rect.height-120});assert.equal(kids.at(-1),panes[i]);assert.deepEqual(panes.filter(v=>v.v),[panes[i]]);assert.equal(panes[i].focusState,active);
  assert.deepEqual(panes.filter(v=>v.mirrored===true),[panes[i]],'exactly the selected pane is reported visible to its renderer');
  assert.deepEqual(panes.filter(v=>v.mirrored!==true),panes.filter((_,j)=>j!==i),'every other pane is reported hidden');}
 [0,1,2,3,4,3,2,1,0,2,4].forEach(select);
 Object.assign(rect,{x:320,y:199,width:850,height:650});p.sync();assert.deepEqual(panes[4].bounds,{x:0,y:120,width:850,height:530});
 active=false;p.sync();assert.equal(panes[4].focusState,false);p.select({id:null,x:0,y:0,width:0,height:0});assert.equal(panes.filter(v=>v.v).length,0);
 assert.deepEqual(panes.filter(v=>v.mirrored===true),[],'hiding the shell must not leave a pane announced as visible');
});
test('IPC rejects non-host launch, iframe launch, unavailable route, and invalid IDs without touching DB',()=>{
 const E={ipcMain:new EventEmitter(),app:new EventEmitter()},invokes=new Map();E.ipcMain.handle=(k,v)=>invokes.set(k,v);
 const src='file:///fixture/background.html',mf={url:src},root={webContents:{mainFrame:mf}};
 const accounts=makeAccounts(E,{getRoot:()=>root,getEntry:()=>src,secureView:{publishFocus(){},publishVisibility(){}}},makePanes);
 const own={sender:root.webContents,senderFrame:mf};
 for(const ev of [{sender:{},senderFrame:mf},{...own,senderFrame:{url:src}}])assert.throws(()=>invokes.get('caisheng:launch-signal-profile')(ev,'signal-x'),/Untrusted/);
 for(const id of ['signal-main','signal-MAIN','../x','signal-x/../y'])assert.throws(()=>invokes.get('caisheng:launch-signal-profile')(own,id),/Invalid/);
 assert.throws(()=>invokes.get('haituo-child-invoke')(own,{channel:'database-ready',args:[]}),/Untrusted/);
 assert.equal(accounts.workspaceFor(own),null);
});
test('two account backends: partition, config, media and request/reply stay with authenticated sender',async t=>{
 const cp=require('node:child_process'),path=require('node:path'),children=[],views=[],media=[],mirrored=[];
 const spawn=t.mock.method(cp,'spawn',()=>{const p=new EventEmitter();p.connected=true;p.send=(packet,cb)=>{p.last=packet;cb?.()};p.disconnect=()=>{p.connected=false;p.emit('disconnect')};children.push(p);return p});
 const E={ipcMain:new EventEmitter(),app:new EventEmitter(),WebContentsView:class{
  constructor(options){this.opts=options;this.webContents=Object.assign(new EventEmitter(),{session:{},mainFrame:{url:''},isDestroyed:()=>false,loadURL:async u=>{this.webContents.mainFrame.url=u},close(){},send(){},focus(){}});views.push(this)}getVisible(){return this.visible}setVisible(v){this.visible=v}setBounds(b){this.bounds=b}
 }};
 E.app.getPath=()=>'/fixture';const invokes=new Map();E.ipcMain.handle=(c,fn)=>invokes.set(c,fn);
 const url='file:///fixture/background.html',root=Object.assign(new EventEmitter(),{webContents:{mainFrame:{url}},contentView:{children:[],addChildView(){},removeChildView(){}},isVisible:()=>true,isFocused:()=>false,isMinimized:()=>false,isDestroyed:()=>false,getContentBounds:()=>({width:900,height:650})});
 const sim=makeAccounts(E,{getRoot:()=>root,getEntry:()=>url,getPath:()=>'/fixture',media:{install:(s,c)=>{media.push([s,c]);return {dispose(){}}}},mediaFiles(){},secureView:{install(){},publishFocus(){},publishVisibility:(wc,visible)=>mirrored.push([wc,visible])},menu:{install(){}}},makePanes);
 const host={sender:root.webContents,senderFrame:root.webContents.mainFrame},ev=i=>({sender:views[i].webContents,senderFrame:views[i].webContents.mainFrame});
 const ids=['signal-fixture-a','signal-fixture-b'];
 function sync(id){const pathFor=path.join('/fixture','Haituo','SignalProfiles',id);return {'get-config':{userDataPath:pathFor},'get-user-data-path':pathFor,'locale-data':{},'country-display-names':{},'OS.getClassName':'test','native-theme:init':{}}}
 for(const [i,id] of ids.entries()){
  invokes.get('caisheng:launch-signal-profile')(host,id);const own=sync(id);
  children[i].emit('message',{type:'ht836:ready',sync:own});await new Promise(setImmediate);
  assert.equal(sim.guardedSync(ev(i),'get-user-data-path',()=>{throw Error('fell through to main account')}),own['get-user-data-path']);
  assert.equal(sim.workspaceFor(ev(i)),id);assert.equal(views[i].opts.webPreferences.partition,'persist:haituo-signal-'+id);
  assert.deepEqual(media[i],[views[i].webContents.session,children[i]]);
 }
 assert.notEqual(views[0].webContents.session,views[1].webContents.session);
 const shown=()=>{const last=new Map();for(const [wc,visible] of mirrored)last.set(wc,visible);return [...last.entries()]};
 assert.deepEqual(shown(),[[views[0].webContents,false],[views[1].webContents,false]],'a launched account stays hidden until the shell selects it');
 invokes.get('caisheng:sync-signal-profile')(host,{id:ids[1],x:0,y:80,width:900,height:570});
 assert.deepEqual(shown(),[[views[0].webContents,false],[views[1].webContents,true]],'only the selected account tells its renderer it is on screen');
 assert.throws(()=>sim.onVoiceSurface('database-ready',()=>{}),/Invalid/);
 let voiceEvent;sim.onVoiceSurface('caisheng:activate-voice-control',e=>{voiceEvent=e;return 'activated'});
 assert.equal(invokes.get('haituo-child-invoke')(ev(1),{channel:'caisheng:activate-voice-control',args:[]}), 'activated');assert.strictEqual(voiceEvent.sender,views[1].webContents);
 const p=invokes.get('haituo-child-invoke')(ev(0),{channel:'database-ready',args:[]});const req=children[0].last.id;
 children[1].emit('message',{type:'ht836:result',id:req,ok:true,value:'wrong account'});
 children[0].emit('message',{type:'ht836:result',id:req,ok:true,value:42});assert.equal(await p,42);
 let snapshot={__v:10,apiKey:'fixture-only'};sim.setTranslationSync({current:()=>snapshot});
 const paid=async(i,expectSnapshot)=>{const pending=invokes.get('haituo-child-invoke')(ev(i),{channel:'caisheng:translate',args:[{purpose:'chat'}],configVersion:77,configSnapshot:{__v:77}});
  const pkt=children[i].last;assert.equal(pkt.configVersion,snapshot.__v);assert.deepEqual(pkt.configSnapshot,expectSnapshot?snapshot:undefined);
  children[i].emit('message',{type:'ht836:result',id:pkt.id,ok:true,value:'result'});assert.equal(await pending,'result')};
 await paid(0,true);children[0].emit('message',{type:'ht836:config-applied',version:10});
 await paid(0,false);await paid(1,true);
 snapshot={__v:11,apiKey:'changed-fixture'};children[0].emit('message',{type:'ht836:config-applied',version:11});
 await paid(0,false);await paid(1,true);
 const id='signal-fixture-c';invokes.get('caisheng:launch-signal-profile')(host,id);children[2].emit('message',{type:'ht836:ready',sync:sync(ids[0])});await new Promise(setImmediate);
 assert.equal(children[2].connected,false);assert.equal(spawn.mock.callCount(),3);
 // A renderer restart must pass through the owner; no new DB opener until
 // the original worker confirms a clean exit. The second account stays live.
 E.ipcMain.emit('haituo-child-send',ev(0),{channel:'restart',args:[]});
 assert.equal(children[0].last.type,'ht836:stop');assert.equal(children.length,3);
 children[0].emit('exit',0);await new Promise(setImmediate);assert.equal(children.length,4);
 assert.equal(views[3].opts.webPreferences.partition,views[0].opts.webPreferences.partition);
 assert.equal(spawn.mock.calls[3].arguments[2].stdio.at(-1),'ipc');await paid(1,true);
 children[3].emit('disconnect');children[3].emit('exit',75);
 assert.equal(children.length,5);assert.equal(views[4].opts.webPreferences.partition,views[0].opts.webPreferences.partition);
 const closing=invokes.get('caisheng:stop-signal-profile')(host,ids[0]);children[4].emit('exit',0);await closing;assert.equal(children.length,5);
 children[1].emit('exit',1);assert.equal(children.length,5,'ordinary crashes must not restart in a loop');

});
test('capture gate differentiates a blank mask from a patterned native image using actual pixel values',()=>{
 const pixels=require('./signal-frame.cjs'),zlib=require('node:zlib');
 const chunk=(name,d)=>{const x=Buffer.alloc(d.length+12);x.writeUInt32BE(d.length);x.write(name,4);d.copy(x,8);return x};
 function image(pattern){const width=64,height=40,header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  const raw=Buffer.alloc((width*3+1)*height);for(let y=0;y<height;y++)for(let x=0;x<width;x++)for(let c=0;c<3;c++)raw[y*(width*3+1)+x*3+1+c]=pattern&&(x>>>3)%2===0?220:12;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]).toString('base64')}
 assert.equal(pixels(image(false)).variance,0);assert.ok(pixels(image(true)).variance>100);
});

test('fresh embedded account unblocks the upstream activate waiter only for its ready selected document',()=>{
 const order=[],root={contentView:{children:order,addChildView(v){const i=order.indexOf(v);if(i>=0)order.splice(i,1);order.push(v)},removeChildView(v){order.splice(order.indexOf(v),1)}},getContentBounds:()=>({width:800,height:600}),isVisible:()=>true,isMinimized:()=>false,isDestroyed:()=>false,isFocused:()=>true};
 const panes=makePanes(()=>root,()=>{},(v,visible)=>v.mirrored=visible),pick=id=>panes.select({id,x:0,y:80,width:800,height:520});
 function view(){const wc=new EventEmitter();const events=[];Object.assign(wc,{focus(){},close(){},isDestroyed:()=>false,send(channel,payload){events.push([channel,payload]);wc.emit(channel,{},payload)}});
  return {events,webContents:wc,setBounds(){},setVisible(v){this.visible=v},getVisible(){return this.visible}}}
 const a=view(),b=view();panes.add('a',a);panes.add('b',b);pick('a');assert.deepEqual(a.events,[]);
 const expected=['haituo-child-push:activate',{args:[]}];
 a.webContents.emit('dom-ready');assert.deepEqual(a.events,[expected]);b.webContents.emit('dom-ready');assert.deepEqual(b.events,[]);
 pick('b');pick('b');panes.sync();assert.deepEqual(b.events,[expected]);assert.deepEqual([a.mirrored,b.mirrored],[false,true]);
 pick('a');assert.deepEqual([a.mirrored,b.mirrored],[true,false]);assert.deepEqual(a.events,[expected]);
 b.webContents.emit('dom-ready');pick('b');assert.deepEqual(b.events,[expected,expected]);
 panes.drop('b');b.webContents.emit('dom-ready');assert.equal(b.events.length,2);
});
