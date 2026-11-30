'use strict';
/*
Gate for the re-assert in src/app/js/haituo-child-routes.js → installMain(ctx).bridge.syncVisibility.

Why the code exists (measured, not guessed): run 46477572027, Windows, step 12. The second account's pane reported
  declared:true (this process asked for it visible), widget:"shown" (Electron's own getVisible() agreed),
  bounds {0,126,784,419} (the rail's rectangle, not a stray full-window box), focusFlag:"true", focusActive:true,
  door:"function" (the injected layer was live) — and document.visibilityState stayed "hidden" for the whole 6 s the
  harness waited. macOS passes the same tab-away-and-back step, so the product's logic was right and the notification
  never ran: views::View::SetVisible returns early when the flag already says visible. The only repair from the
  embedding side is to drop the flag and set it again, which is what these tests pin — including the two ways that
  fix could have been worse than the bug (toggling every frame, and stealing the caret out of the account rail).

Everything here drives the real install(): no re-implementation of syncVisibility, no slicing its body out. The
views and the window are stubs because Electron's WebContentsView cannot exist outside Electron, and each stub only
answers what the module actually asks (setVisible/setBounds/getBounds and isDestroyed/send/getURL/focus/isFocused).
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {install}=require('../src/app/js/haituo-child-routes.js');
const IMMEDIATE=()=>new Promise(resolve=>setImmediate(resolve));

function fakeView(id){
  const contents={id,send(){},on(){},once(){},removeListener(){},focus(){contents.focusCalls+=1;contents.focused=true},isFocused:()=>contents.focused,isDestroyed:()=>contents.destroyed,
    // syncVisibility asks the url before it will touch the appearance helper; "" is "not loaded yet", which is the
    // honest state for a pane whose page is not part of this test, and it keeps applyNativeAppearance out of the way.
    getURL(){if(contents.destroyed)throw Error('Object has been destroyed');return ''}};
  contents.focusCalls=0;contents.focused=false;contents.destroyed=false;
  const view={__haituoVisible:false,setVisibleCalls:[],setBoundsCalls:[],destroyedOnHide:false,
    getBounds:()=>({x:0,y:0,width:100,height:100}),
    setBounds(bounds){view.setBoundsCalls.push(bounds)},
    setVisible(value){view.setVisibleCalls.push(value);view.visible=value;if(!value&&view.destroyedOnHide)contents.destroyed=true},
    getVisible:()=>!!view.visible,webContents:contents};
  return view;
}

function harness({focused=true,rootVisible=true,minimized=false}={}){
  const root=new EventEmitter();
  root.isVisible=()=>rootVisible;root.isMinimized=()=>minimized;root.isDestroyed=()=>false;root.isFocused=()=>focused;
  root.getContentBounds=()=>({x:0,y:0,width:900,height:600});
  root.contentView={addChildView(){},removeChildView(){}};
  // install() wires the webview listeners straight onto the main window's contents (haituo-child-routes.js:1655),
  // so the stub has to answer that call or the harness dies before the code under test runs.
  root.webContents={on(){},once(){},send(){},isDestroyed:()=>false};
  const routes=new Map();
  const installed=install({
    profile:'signal-main',
    electron:{app:new EventEmitter(),ipcMain:{handle(){},on(){},removeHandler(){}},session:{fromPartition:()=>({})},webContents:{getAllWebContents:()=>[]},shell:{openExternal:async()=>{}}},
    settings:{read:()=>({}),snapshot:()=>({}),apply:()=>({ok:true}),redact:value=>value,hooks:{}},
    mainWindow:()=>root,
    windows:[],
    log:{info(){},warn(){},error(){}},
    bridge:{addRoute:(name,fn)=>{routes.set(name,fn);return true}},
  });
  const{bridge}=installed.state;
  // Register through the module's own seam (bridge.register === registerView), so a pane the registry never saw
  // cannot be used to make a visibility assertion pass.
  const add=(id,opts)=>{const view=fakeView(id);Object.assign(view,opts);bridge.register(id,view);return view};
  // The rail's own seam: sync-signal-profile is what makes an account the selected one in the shipping app, so the
  // tests reach selectedAccount through it instead of assigning a private variable.
  const select=id=>routes.get('sync-signal-profile')({id,x:0,y:126,width:784,height:419});
  return{root,routes,bridge,add,select};
}

test('a pane Electron already believes is visible is toggled off-and-on, not told "stay visible" again',async()=>{
  const x=harness();const a=x.add('signal-a');
  x.select('signal-a');
  assert.deepEqual(a.setVisibleCalls,[true],'the first show must be a single show, not a toggle');
  x.bridge.syncVisibility('signal-a','create');
  assert.deepEqual(a.setVisibleCalls,[true,false],'the re-assert must drop the flag before setting it');
  await IMMEDIATE();
  assert.deepEqual(a.setVisibleCalls,[true,false,true],'and must raise it again on the next tick');
  assert.equal(a.__haituoVisible,true,'the pane must end up declared visible');
  assert.equal(a.getVisible(),true,'and the widget must end up shown');
});

test('resize, maximize and drag repaint without toggling a pane that is already painted',()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');a.setVisibleCalls.length=0;
  for(const reason of ['resize','maximize','unmaximize','blur','enter-full-screen','leave-full-screen',undefined])x.bridge.syncVisibility('signal-a',reason);
  assert.deepEqual(a.setVisibleCalls,new Array(7).fill(true),'a per-frame event must never hide the account on screen: '+JSON.stringify(a.setVisibleCalls));
});

test('coming back to the window re-asserts, because that is when the lost notification shows up',async()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');
  for(const reason of ['focus','show','restore','unminimize']){a.setVisibleCalls.length=0;x.bridge.syncVisibility('signal-a',reason);await IMMEDIATE();
    assert.deepEqual(a.setVisibleCalls,[false,true],`${reason} must re-assert the shown pane`)}
});

test('attaching another account re-asserts the shown pane and leaves the new one hidden',async()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');
  // This is the sequence run 46477572027 died on: b is created and attached to the same content view while a is on
  // screen, then the post-attach re-sync (haituo-child-routes.js:1337) runs so a's page notification re-runs.
  const b=x.add('signal-b');a.setVisibleCalls.length=0;b.setVisibleCalls.length=0;
  x.bridge.syncVisibility('signal-a','create');
  await IMMEDIATE();
  assert.deepEqual(a.setVisibleCalls,[false,true],'the reading account must survive the new attach');
  assert.deepEqual(b.setVisibleCalls,[false],'a pane that is not selected must be hidden, not toggled');
  assert.equal(b.__haituoVisible,false);
});

test('the caret returns only to the pane that already had it',async()=>{
  const x=harness();const a=x.add('signal-a');
  x.select('signal-a');                                   // hidden -> visible: one show, and the activate branch focuses
  const shell=x.add('signal-b');
  a.webContents.focused=true;a.setVisibleCalls.length=0;a.webContents.focusCalls=0;shell.setVisibleCalls.length=0;shell.webContents.focusCalls=0;
  // One sync, both panes in the registry: a is the shown one that had the caret, b is hidden and never had it.
  x.bridge.syncVisibility('signal-a','create');
  await IMMEDIATE();
  assert.deepEqual(a.setVisibleCalls,[false,true]);
  assert.equal(a.webContents.focusCalls,1,'hiding a focused view can drop the text cursor, so the re-assert must take it back');
  assert.deepEqual(shell.setVisibleCalls,[false]);
  assert.equal(shell.webContents.focusCalls,0,'re-asserting must not steal focus into a pane that never had it');
});

test('a pane that is shown but does not hold the caret is re-asserted without taking the caret',async()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');
  // The rail, the settings drawer and Signal's own dialogs live in the shell's contents, so a visible pane very
  // often has no focus. Re-asserting it must not drag the caret out from under them.
  a.webContents.focused=false;a.webContents.focusCalls=0;a.setVisibleCalls.length=0;
  x.bridge.syncVisibility('signal-a','create');
  await IMMEDIATE();
  assert.deepEqual(a.setVisibleCalls,[false,true],'the visibility toggle itself must still happen');
  assert.equal(a.webContents.focusCalls,0,'only a pane that already had focus may get it back');
});

test('a pane torn down between the two ticks cannot throw out of the main process',async()=>{
  const uncaught=[];const onerror=error=>uncaught.push(error);process.on('uncaughtException',onerror);
  try{
    const x=harness();const a=x.add('signal-a',{destroyedOnHide:true});x.select('signal-a');a.setVisibleCalls.length=0;
    x.bridge.syncVisibility('signal-a','create');
    assert.deepEqual(a.setVisibleCalls,[false],'the hide is allowed to happen; what must not happen is the raise afterwards');
    await IMMEDIATE();await IMMEDIATE();
    assert.equal(a.webContents.destroyed,true,'the fixture must really have destroyed the contents');
    assert.deepEqual(a.setVisibleCalls,[false],'a dead webContents must not be shown again');
    assert.deepEqual(uncaught,[],'an exception on the immediate queue is a main-process crash: '+String(uncaught[0]&&uncaught[0].message));
  }finally{process.removeListener('uncaughtException',onerror)}
});

test('the selected account keeps the rail rectangle through a re-assert, so nothing is drawn full-window',async()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');a.setBoundsCalls.length=0;
  x.bridge.syncVisibility('signal-a','create');
  await IMMEDIATE();
  assert.deepEqual(a.setBoundsCalls,[{x:0,y:126,width:784,height:419}],'the visible pane keeps the geometry the rail published: '+JSON.stringify(a.setBoundsCalls));
});
