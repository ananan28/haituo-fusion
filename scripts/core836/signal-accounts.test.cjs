'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const makePanes=require('./signal-panes.cjs'),makeAccounts=require('./signal-accounts.cjs');
test('five native-view fixtures: layout and z-order through in-window switching, drag and resize',()=>{
 const kids=[];const rect={x:80,y:90,width:800,height:600};let active=true;
 const root={contentView:{get children(){return [...kids]},addChildView(v){const i=kids.indexOf(v);if(i>=0)kids.splice(i,1);kids.push(v)},removeChildView(v){kids.splice(kids.indexOf(v),1)}},getContentBounds:()=>rect,isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false,isFocused:()=>active};
 const p=makePanes(()=>root,(v,a)=>v.focusState=a);
 const panes=Array.from({length:5},()=>({v:true,setBounds(b){this.bounds=b},webContents:{focus(){},isDestroyed:()=>false,close(){}},getVisible(){return this.v},setVisible(v){this.v=v}}));
 panes.forEach((v,i)=>p.add('signal-'+i,v));
 function select(i){p.select({id:'signal-'+i,x:0,y:120,width:rect.width,height:rect.height-120});assert.equal(kids.at(-1),panes[i]);assert.deepEqual(panes.filter(v=>v.v),[panes[i]]);assert.equal(panes[i].focusState,active)}
 [0,1,2,3,4,3,2,1,0,2,4].forEach(select);
 Object.assign(rect,{x:320,y:199,width:850,height:650});p.sync();assert.deepEqual(panes[4].bounds,{x:0,y:120,width:850,height:530});
 active=false;p.sync();assert.equal(panes[4].focusState,false);p.select({id:null,x:0,y:0,width:0,height:0});assert.equal(panes.filter(v=>v.v).length,0);
});
test('IPC rejects non-host launch, iframe launch, unavailable route, and invalid IDs without touching DB',()=>{
 const E={ipcMain:new EventEmitter(),app:new EventEmitter()},invokes=new Map();E.ipcMain.handle=(k,v)=>invokes.set(k,v);
 const src='file:///fixture/background.html',mf={url:src},root={webContents:{mainFrame:mf}};
 const accounts=makeAccounts(E,{getRoot:()=>root,getEntry:()=>src,secureView:{}},makePanes);
 const own={sender:root.webContents,senderFrame:mf};
 for(const ev of [{sender:{},senderFrame:mf},{...own,senderFrame:{url:src}}])assert.throws(()=>invokes.get('caisheng:launch-signal-profile')(ev,'signal-x'),/Untrusted/);
 for(const id of ['signal-main','signal-MAIN','../x','signal-x/../y'])assert.throws(()=>invokes.get('caisheng:launch-signal-profile')(own,id),/Invalid/);
 assert.throws(()=>invokes.get('haituo-child-invoke')(own,{channel:'database-ready',args:[]}),/Untrusted/);
 assert.equal(accounts.workspaceFor(own),null);
});
