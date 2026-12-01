'use strict';
/*
Step 13 of .github/workflows/resident165.yml, tested without Electron.

scripts/wa-guest-native-check.cjs launches the packaged app with HAITUO_WA_GUEST_TEST=1 and
HAITUO_WA_GUEST_REPORT=<path>, then fails unless that JSON says ok. On 1.6.9 the answer was spliced into the
bundle (old-main.js code unit 1283194) and reached three bundle locals: `HaituoWABootstrap`, the
`haituoAttachWebviewHandler` listener read back off the app window, and `E_.close()` — the core's Database
(code unit 1051473, awaited in the app's own quit path at code unit 1072517). None of those are reachable on the
byte-frozen 8.36.0 core, so 1.7.5 wires the same three through js/haituo-boot.js + ctx.webviewAttach.

This suite drives the real boot script and the real feature installs and replaces only the fixture, so what is
pinned is the seam: the objects boot hands over must be the live production ones. The handler is then called for
real and the guest webPreferences it produces are checked, so a stand-in door cannot pass — and the negative
cases prove the fixture waits or reports rather than guessing.
*/
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),Module=require('node:module');
const root=path.join(__dirname,'..');
const js=name=>path.join(root,'src','app','js',name);
const PRELOAD=js('caisheng-webview-preload.js');

function listenerBag(){
  const listeners=new Map();
  const bag={
    on(name,fn){(listeners.get(name)||listeners.set(name,[]).get(name)).push(fn);return bag},
    once(name,fn){return bag.on(name,fn)},
    off(name,fn){const list=listeners.get(name)||[];const at=list.indexOf(fn);if(at>=0)list.splice(at,1);return bag},
    removeListener(name,fn){return bag.off(name,fn)},
    removeAllListeners(name){if(name)listeners.delete(name);else listeners.clear();return bag},
    listeners:name=>listeners.get(name)||[],
    listenerCount:name=>(listeners.get(name)||[]).length,
    emit(name,...args){for(const fn of [...(listeners.get(name)||[])])fn(...args);return true},
  };
  return bag;
}

function makeElectron(userDataDir){
  const noop=()=>{};
  const app=Object.assign(listenerBag(),{
    name:'海拓',isPackaged:false,getVersion:()=>'8.36.0',getPath:key=>userDataDir,setPath:noop,
    setAppUserModelId:noop,hide:noop,show:noop,relaunch:noop,restart:noop,disableHardwareAcceleration:noop,setLoginItemSettings:noop,
    quit:()=>{app.quits++},exit:code=>{app.exits.push(code)},
    whenReady:()=>Promise.resolve(),isReady:()=>true,isDone:()=>true,quits:0,exits:[],
  });
  const ipcMain=Object.assign(listenerBag(),{handle:noop,removeHandler:noop,removeAllHandlers:noop});
  /* One Session per partition string, because that is what Electron 44.1.0 does (electron_api_session.cc:1907 →
   * ElectronBrowserContext::From) and the fixture's six guest partitions are only meaningfully separate against a
   * cache. Each session answers storagePath — the property that exists on this runtime; there is no
   * session.partition, which is what packaged run 46454913461 measured and js/haituo-boot.js proves around.
   */
  const sessions=new Map();
  const sessionFor=partition=>{
    const key=String(partition||'');
    if(!sessions.has(key))sessions.set(key,Object.assign(listenerBag(),{
      partition:key,
      storagePath:key?path.join(userDataDir,'Partitions',key.replace(/^persist:/u,'')):userDataDir,
      setPermissionRequestHandler:noop,setPermissionCheckHandler:noop,preconnect:noop,setUserAgent:noop,
      clearCache:()=>Promise.resolve(),closeAllConnections:noop,cookies:{get:()=>Promise.resolve([])},
      protocol:{handle:noop,registerStringProtocol:()=>Promise.resolve()},
      webRequest:{onBeforeSendHeaders:noop,onBeforeRequest:noop,onHeadersReceived:noop},
    }));
    return sessions.get(key);
  };
  const contentsList=[];
  const makeContents=id=>{
    const contents=Object.assign(listenerBag(),{
      id,type:'window',_destroyed:false,_url:'',
      isDestroyed:()=>contents._destroyed,isMainFrame:()=>true,getType:()=>'window',getURL:()=>contents._url,
      loadURL:url=>{contents._url=url;return Promise.resolve()},
      executeJavaScript:()=>Promise.resolve(undefined),insertCSS:()=>Promise.resolve(''),
      send:noop,setWindowOpenHandler:noop,getBackgroundThrottling:()=>false,setBackgroundThrottling:noop,
      setUserAgent:noop,session:sessionFor(''),
    });
    contentsList.push(contents);
    return contents;
  };
  class NativeWindow{
    constructor(options){
      this.id=NativeWindow.next++;this.options=options;
      this.webContents=makeContents(this.id);
      this.webContents.session=sessionFor(options?.webPreferences?.partition||'');
      NativeWindow.all.push(this);
      this.isDestroyed=()=>false;this.isVisible=()=>true;this.show=noop;this.focus=noop;this.close=noop;
      this.setBounds=noop;this.setSize=noop;this.setMenu=noop;this.destroy=noop;
      /* Real Electron fires this for every window it makes, with the contents already live (electron's
       * browser_window.cc calls it at the end of the constructor). Boot's own hook counts on it, and so does the
       * injection layer's rule that any window — not only the one that existed when it installed — carries the
       * will-attach-webview door. Leaving it out of the fixture is what let a packaged build pass here with the
       * door attached to nothing.
       */
      app.emit('browser-window-created',{},this);
    }
    static getAllWindows(){return NativeWindow.all}
    static fromWebContents(contents){return NativeWindow.all.find(w=>w.webContents===contents)||null}
  }
  NativeWindow.all=[];NativeWindow.next=1;
  const electron={
    app,ipcMain,
    protocol:Object.assign(listenerBag(),{registerSchemesAsPrivileged:()=>true,handle:noop,registerStringProtocol:()=>Promise.resolve()}),
    webContents:Object.assign(listenerBag(),{getAllWebContents:()=>contentsList,fromId:id=>contentsList.find(c=>c.id===id)||null}),
    net:Object.assign(listenerBag(),{Response:function Response(body,init){this.body=body;this.init=init},request:()=>Object.assign(listenerBag(),{end:noop,write:noop})}),
    session:Object.assign(listenerBag(),{fromPartition:sessionFor,defaultSession:sessionFor('')}),
    screen:{getAllDisplays:()=>[{id:1,bounds:{x:0,y:0,width:1920,height:1080}}],getPrimaryDisplay:()=>({id:1,bounds:{x:0,y:0,width:1920,height:1080},workAreaSize:{width:1920,height:1080},scaleFactor:1}),getCursorScreenPoint:()=>({x:10,y:10})},
    Menu:Object.assign(listenerBag(),{buildFromTemplate:()=>({popup:noop,close:noop,setContextMenuItems:noop}),setApplicationMenu:noop}),
    MenuItem:function MenuItem(options){Object.assign(this,options||{})},
    Tray:function Tray(){Object.assign(this,listenerBag());this.setToolTip=noop;this.destroy=noop},
    globalShortcut:Object.assign(listenerBag(),{register:()=>true,unregister:noop,unregisterAll:noop,isRegistered:()=>false}),
    shell:{openExternal:()=>Promise.resolve(),writeText:noop,readText:()=>''},
    dialog:{showOpenDialog:()=>Promise.resolve({canceled:true,filePath:''}),showMessageBox:()=>Promise.resolve({response:0}),showErrorBox:noop},
    clipboard:{readImage:()=>null,writeImage:noop,readText:()=>''},
    nativeImage:{createEmpty:()=>({toPNG:()=>Buffer.alloc(0),isEmpty:()=>true,size:{width:0,height:0}}),createFromDataURL:()=>({toPNG:()=>Buffer.alloc(0),isEmpty:()=>false,size:{width:1,height:1}})},
    safeStorage:{isEncryptionAvailable:()=>true,encryptString:()=>Buffer.from('e'),decryptString:()=>'{}'},
    BrowserView:class FakeView{},
  };
  // The real descriptor, measured on 44.1.0: get-only and non-configurable. A data property here is what let a
  // boot that passed locally kill the packaged app in run 46371314173.
  Object.defineProperty(electron,'BrowserWindow',{enumerable:true,configurable:false,get:()=>NativeWindow});
  return {electron,app,ipcMain,sessionFor,makeContents,NativeWindow};
}

/* The fixture is required from inside app.whenReady(), i.e. after boot's module scope has finished, so the hook
 * has to outlive the load. loadBootWith restores whatever Module._load it was handed, which keeps this one in the
 * chain and means the object below is the one boot actually reaches for.
 */
function installFixtureFake(){
  const real=Module._load;
  const calls=[];
  const fake={run:async args=>{calls.push(args);return args}};
  Module._load=function(request,parent,isMain){
    if(typeof request==='string'&&request.endsWith('haituo-wa-guest-fixture.js'))return fake;
    return real.apply(this,arguments);
  };
  return {calls,restore(){Module._load=real}};
}

/* Load the real boot script with electron, the publisher bundle and the fixture intercepted. `captured` records
 * what boot handed to the fixture; every other module — the feature installs, ctx.webviewAttach, the readiness
 * probe — is the shipped code running. `intercept` lets one test remove a domain to prove the honest failure.
 */
function loadBootWith(electron,intercept={}){
  const seam=installFixtureFake();
  const real=Module._load;
  Module._load=function(request,parent,isMain){
    if(request==='electron')return electron;
    if(request==='../bundles/main.js'||request.endsWith(path.join('bundles','main.js')))return {};
    for(const [needle,replacement] of Object.entries(intercept))if(request.endsWith(needle))return replacement;
    return real.apply(this,arguments);
  };
  const argv=process.argv.slice();
  process.argv=[argv[0],js('haituo-boot.js')];
  let view=null;
  try{
    delete require.cache[js('haituo-boot.js')];
    require(js('haituo-boot.js'));
    view=Module._load.call(Module,'electron',null,false);
  }finally{Module._load=real;process.argv=argv}
  return {view,captured:seam.calls,restore:seam.restore};
}

// The child-profile boot, which must not run the shell's fixture at all.
function loadChildBoot(electron,profileId){
  const seam=installFixtureFake();
  const real=Module._load;
  Module._load=function(request,parent,isMain){
    if(request==='electron')return electron;
    if(request==='../bundles/main.js'||request.endsWith(path.join('bundles','main.js')))return {};
    return real.apply(this,arguments);
  };
  const argv=process.argv.slice();
  process.argv=[argv[0],js('haituo-boot.js'),'--caisheng-profile='+profileId];
  try{
    delete require.cache[js('haituo-boot.js')];
    require(js('haituo-boot.js'));
  }finally{Module._load=real;process.argv=argv}
  return {calls:seam.calls,restore:seam.restore};
}

function quiet(){
  const saved={log:console.log,error:console.error};
  const lines=[];
  console.log=message=>lines.push(String(message));
  console.error=message=>lines.push(String(message));
  return {lines,restore(){console.log=saved.log;console.error=saved.error;return lines}};
}

function makeUserData(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'haituo-wa-boot-'));
  fs.mkdirSync(path.join(dir,'sql'),{recursive:true});
  return dir;
}
function settle(){return new Promise(resolve=>setImmediate(resolve))}
async function raceWith(promise,ms,label){
  let timer;
  const outcome=await Promise.race([
    promise.then(value=>({state:'settled',value}),error=>({state:'rejected',error})),
    new Promise(resolve=>{timer=setTimeout(()=>resolve({state:label}),ms)}),
  ]);
  clearTimeout(timer);
  return outcome;
}
function enableFixture(dir){
  process.env.HAITUO_WA_GUEST_TEST='1';
  process.env.HAITUO_WA_GUEST_REPORT=path.join(dir,'wa-guest-startup.json');
}
function disableFixture(){delete process.env.HAITUO_WA_GUEST_TEST;delete process.env.HAITUO_WA_GUEST_REPORT}
// The two facts the shipped probe reads for "the core is running", produced the way the publisher produces them.
function startTheCore(dir,ipcMain){
  fs.writeFileSync(path.join(dir,'sql','db.sqlite'),'fixture');
  ipcMain.on('get-config',()=>{});
}

test('the fixture module is real and its preload is a shipped file',()=>{
  const fixture=require(js('haituo-wa-guest-fixture.js'));
  assert.equal(typeof fixture.run,'function','js/haituo-wa-guest-fixture.js must still export run()');
  assert.ok(fs.existsSync(PRELOAD),'the preload the fixture hardens guests with has to be a file this package ships');
});

test('boot hands the fixture the production attach handler, the live bootstrap and a measured gate',async()=>{
  const dir=makeUserData();
  const {electron,app,ipcMain,sessionFor,NativeWindow}=makeElectron(dir);
  const quietBoot=quiet();
  let args=null,unfake=null;
  try{
    enableFixture(dir);
    process.env.HAITUO_BOOT_LOG='1';
    const booted=loadBootWith(electron);
    unfake=booted.restore;
    const {view,captured}=booted;
    await settle();
    assert.equal(captured.length,1,'boot must drive the fixture exactly once for the main profile');
    args=captured[0];
    assert.equal(args.electron,view,'the fixture runs on the same electron view Signal\'s bundle is handed, so a '
      + 'window it makes is a real app window and its listeners are the ones this suite reads back');
    assert.equal(args.electron.app,app,'and the view still answers with this process\' app object');
    assert.equal(args.reportPath,process.env.HAITUO_WA_GUEST_REPORT,'and writes where the harness told it to');
    assert.equal(args.preloadPath,PRELOAD,'the guest preload is the app\'s own absolute path');
    for(const method of ['prepare','installSession','attach']){
      assert.equal(typeof args.bootstrap?.[method],'function','the fixture needs the real bootstrap.'+method);
    }
    assert.equal(typeof args.waitForAppReady,'function','plus the readiness gate boot publishes');
    assert.equal(typeof args.shutdown,'function','plus the database close it asks for');

    // Signal's own window appears, then the core registers get-config and creates its SQLCipher file.
    const win=new view.BrowserWindow({width:1200,height:800,webPreferences:{preload:'x'}});
    app.emit('ready');
    startTheCore(dir,ipcMain);
    const handler=await args.waitForAppReady();
    assert.equal(typeof handler,'function','waitForAppReady must resolve to a callable handler');
    const registered=win.webContents.listeners('will-attach-webview').map(fn=>fn.name);
    assert.ok(win.webContents.listeners('will-attach-webview').includes(handler),
      'the handler must be the listener the app window really carries, not a copy: '+registered.join(','));

    // Call it exactly as Electron does, for one of the fixture's six offline guests.
    const partition='persist:caisheng-whatsapp-startup-fixture-boot-0';
    const event={sender:win.webContents,prevented:false,preventDefault(){event.prevented=true}};
    const prefs={nodeIntegration:true,contextIsolation:false,sandbox:false};
    await handler(event,prefs,{src:'https://web.whatsapp.com/haituo-startup-fixture?slot=0',partition});
    assert.equal(event.prevented,false,'the production handler accepts a WhatsApp guest on a whatsapp partition');
    assert.equal(prefs.sandbox,true,'and hardens it: sandbox');
    assert.equal(prefs.contextIsolation,true,'context isolation');
    assert.equal(prefs.nodeIntegration,false,'no node integration');
    assert.match(String(prefs.preload),/caisheng-webview-preload\.js$/u,'with the shipped preload');
    assert.ok(String(prefs.additionalArguments||[]).includes('--caisheng-web-workspace=startup-fixture-boot-0'),
      'the guest keeps its workspace identity: '+JSON.stringify(prefs.additionalArguments));

    // The bootstrap handed to the fixture is the one that handler configured, so the fixture's own recovery
    // ladder recognises the session the guest really runs on.
    const guest=Object.assign(listenerBag(),{
      id:77,isDestroyed:()=>false,getURL:()=>'https://web.whatsapp.com/haituo-startup-fixture?slot=0',
      session:sessionFor(partition),send:()=>{},getLastWebPreferences:()=>prefs,executeJavaScript:()=>Promise.resolve(undefined),
    });
    assert.equal(args.bootstrap.attach(guest,win.webContents),true,
      'bootstrap.attach must recognise the session the production handler installed');
    guest.emit('destroyed');
    assert.ok(NativeWindow.all.includes(win),'and the window came from the wrapped class');
  }finally{
    unfake&&unfake();
    const logs=quietBoot.restore();
    delete process.env.HAITUO_BOOT_LOG;disableFixture();
    fs.rmSync(dir,{recursive:true,force:true});
    assert.ok(Array.isArray(logs),'boot output is captured, not printed: '+logs.length);
  }
});

/* Run 46473021331/46494328177 step 13, macOS: the fixture waited 45 s for a listener that was never there. The
 * injection layer attached will-attach-webview once, against whatever mainWindow() returned at install time, and on
 * an injected build the publisher owns window creation — so the app window that carries the guests can arrive after
 * that moment and be a plain, unhardened host. These two facts are what the layer now guarantees: a hook for every
 * window, and an idempotent one, because a door attached twice would call preventDefault twice on every guest.
 */
test('a window created before or after the layer installed carries the production door exactly once',async()=>{
  const dir=makeUserData();
  const {electron,app,ipcMain,NativeWindow}=makeElectron(dir);
  const quietBoot=quiet();
  let booted=null;
  try{
    enableFixture(dir);
    booted=loadBootWith(electron);
    const {view,captured}=booted;
    await settle();
    const args=captured[0];
    const early=new view.BrowserWindow({width:1200,height:800,webPreferences:{preload:'x'}});
    startTheCore(dir,ipcMain);
    app.emit('ready');                       // the layer's ready sweep now meets a window the hook already served
    const handler=await args.waitForAppReady();
    const count=win=>win.webContents.listeners('will-attach-webview').filter(fn=>fn===handler).length;
    assert.equal(count(early),1,'the window on screen when the app became ready keeps one door, not two: '+count(early));
    const late=new view.BrowserWindow({width:1200,height:800,webPreferences:{preload:'x'}});
    await settle();
    assert.equal(count(late),1,'a window Signal makes afterwards is a door too, and the fixture must not have to guess which one a guest lands on');
    assert.equal(NativeWindow.all.length,2);
    // The door is the production one, so a late window hardens guests exactly like the first.
    const event={sender:late.webContents,prevented:false,preventDefault(){event.prevented=true}};
    const prefs={nodeIntegration:true,contextIsolation:false,sandbox:false};
    await handler(event,prefs,{src:'https://web.whatsapp.com/haituo-startup-fixture?slot=1',partition:'persist:caisheng-whatsapp-startup-fixture-boot-1'});
    assert.equal(event.prevented,false,'the late window accepts a guest');
    assert.equal(prefs.sandbox,true,'and hardens it the same way');
  }finally{
    booted&&booted.restore();quietBoot.restore();disableFixture();fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('with no live listener on any window the fixture waits instead of accepting a stand-in',async()=>{
  const dir=makeUserData();
  const {electron,ipcMain}=makeElectron(dir);
  const quietBoot=quiet();
  let booted=null;
  try{
    enableFixture(dir);
    booted=loadBootWith(electron);
    await settle();
    assert.equal(booted.captured.length,1,'the main profile must run the fixture');
    // The core is up, but the app never made a window, so no window carries the production listener.
    startTheCore(dir,ipcMain);
    const outcome=await raceWith(booted.captured[0].waitForAppReady(),1500,'waiting');
    assert.equal(outcome.state,'waiting','unable to find the real listener must mean waiting, not a fallback: '+JSON.stringify(outcome).slice(0,200));
  }finally{
    booted&&booted.restore();quietBoot.restore();disableFixture();fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('a window that carries some other listener is named in the failure, not smoothed over',async()=>{
  const dir=makeUserData();
  const {electron,ipcMain}=makeElectron(dir);
  const quietBoot=quiet();
  let booted=null;
  const realNow=Date.now;
  try{
    enableFixture(dir);
    /* Two live windows whose only will-attach-webview listeners are the wrong ones: one named function this release
     * does not register and one anonymous arrow. They are marked as already carrying the door, which is exactly the
     * state run 46502219856 could not distinguish — a window the layer believes it hardened, holding something else.
     * They are made before boot loads so the layer's own window hook never sees them.
     */
    const first=new electron.BrowserWindow({webPreferences:{}});
    const second=new electron.BrowserWindow({webPreferences:{}});
    first.webContents._url='file:///Users/runner/app.asar/background.html';   // short enough to survive the witness's own slice
    first.__haituoAttachWebview=true;
    second.__haituoAttachWebview=true;
    first.webContents.on('will-attach-webview',function someOtherDoor(){});
    first.webContents.on('will-attach-webview',()=>'anonymous arrow');
    booted=loadBootWith(electron);
    await settle();
    startTheCore(dir,ipcMain);
    // The gate waits 45 s before it is allowed to give up, so the clock is stepped rather than the wait being cut
    // short in the product: the sentence must be produced by the real loop reaching its own end.
    let step=0;
    Date.now=()=>realNow.call(Date)+((step+=5000));
    let failure=null;
    try{ await booted.captured[0].waitForAppReady() }catch(error){ failure=error }finally{ Date.now=realNow }
    const message=String(failure&&failure.message||failure);
    assert.match(message,/Production webview attach handler unavailable/u,'the old verdict must still be said: '+message.slice(0,160));
    assert.match(message,/will-attach-webview/u,'and it must be told which door is missing: '+message.slice(0,200));
    assert.match(message,/count":2/u,'it must say how many windows it actually scanned: '+message.slice(0,400));
    assert.match(message,/someOtherDoor/u,'and name the listener it found instead of the production one: '+message.slice(0,400));
    assert.match(message,/anonymous/u,'an arrow is reported as such, not as a blank: '+message.slice(0,400));
    assert.match(message,/"marked":true/u,'and a window the layer believes it hardened says so: '+message.slice(0,400));
    assert.match(message,/background\.html/u,'with the page that was on it, so the pane can be identified: '+message.slice(0,400));
  }finally{
    Date.now=realNow;
    booted&&booted.restore();quietBoot.restore();disableFixture();fs.rmSync(dir,{recursive:true,force:true});
  }
});

/* Run 46508587299, macOS step 13: the layer's own log armed a window (`will-attach-webview handler attached to
 * window 1:(no url yet)`) and the gate still reported `{"count":0,"rows":[]}` for 45 s — the shell was gone from
 * getAllWindows() by the time the fixture asked. Two things came out of that. The gate now says which window it read
 * the door off, and it accepts the fixture's own host as the fallback, because js/haituo-child-routes.js attaches
 * the door to every window Electron creates: a fixture host carries the same production listener, so reading it
 * still proves the hardening is live without turning step 13 into a window-survival test.
 */
test('a fixture host is accepted as the door’s home when no app window survives, and says so',async()=>{
  const dir=makeUserData();
  const {electron,ipcMain}=makeElectron(dir);
  const quietBoot=quiet();
  let booted=null;
  try{
    enableFixture(dir);
    process.env.HAITUO_BOOT_LOG='1';
    booted=loadBootWith(electron);
    await settle();
    startTheCore(dir,ipcMain);
    // The only window on screen is the fixture's disposable host. It is made after the layer installed, so the
    // production hook itself put a door on it — which is the whole argument for accepting the fallback.
    const host=new electron.BrowserWindow({webPreferences:{}});
    host.__haituoFixtureHost=true;
    const found=await booted.captured[0].waitForAppReady();
    assert.ok(host.webContents.listeners('will-attach-webview').includes(found),
      'the fallback must be a listener this window actually holds: '+JSON.stringify(host.webContents.listeners('will-attach-webview').map(fn=>fn.name)));
    const said=quietBoot.lines.map(String).filter(line=>/will-attach-webview door from/u.test(line));
    assert.equal(said.length,1,'the boot log says once where the door came from: '+JSON.stringify(said));
    assert.match(said[0],/from the fixture host window/u,'and it names the fallback instead of implying the shell: '+said[0]);
    // A door read off the fallback still hardens a guest exactly like the app's own window does.
    const event={sender:host.webContents,prevented:false,preventDefault(){event.prevented=true}};
    const prefs={nodeIntegration:true,contextIsolation:false,sandbox:false};
    await found(event,prefs,{src:'https://web.whatsapp.com/haituo-startup-fixture?slot=1',partition:'persist:caisheng-whatsapp-startup-fixture-boot-1'});
    assert.equal(event.prevented,false,'the fallback door accepts the fixture guest');
    assert.equal(prefs.sandbox,true,'and sandboxed it, so the fallback proves the product guarantee and not just a window lifetime');
  }finally{
    booted&&booted.restore();quietBoot.restore();disableFixture();delete process.env.HAITUO_BOOT_LOG;fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('the app’s own window is read before the fixture host even when the host is on screen first',async()=>{
  const dir=makeUserData();
  const {electron,ipcMain}=makeElectron(dir);
  const quietBoot=quiet();
  let booted=null;
  try{
    enableFixture(dir);
    process.env.HAITUO_BOOT_LOG='1';
    /* Both windows are made before boot loads, so the layer's window hook never sees them and each door below is
     * the only one its window holds. The fixture host is listed first: if the scan answered by array order it would
     * hand back the host's listener, and the claim that the app's own window is the stronger witness would be a
     * comment rather than a behaviour.
     */
    const host=new electron.BrowserWindow({webPreferences:{}});
    host.__haituoFixtureHost=true;
    host.__haituoAttachWebview=true;
    host.webContents.on('will-attach-webview',function attachWebview(){return 'the fixture host door'});
    const shell=new electron.BrowserWindow({webPreferences:{}});
    shell.__haituoAttachWebview=true;
    const production=function attachWebview(){return 'the app window door'};
    shell.webContents.on('will-attach-webview',production);
    booted=loadBootWith(electron);
    await settle();
    startTheCore(dir,ipcMain);
    const found=await booted.captured[0].waitForAppReady();
    assert.equal(found,production,'the app window is the stronger witness and must be the one used');
    const said=quietBoot.lines.map(String).filter(line=>/will-attach-webview door from/u.test(line));
    assert.match(said[0]||'',/from the app's own window/u,'and the log says which window it read: '+JSON.stringify(said));
  }finally{
    booted&&booted.restore();quietBoot.restore();disableFixture();delete process.env.HAITUO_BOOT_LOG;fs.rmSync(dir,{recursive:true,force:true});
  }
});

/* Run 46512013351, macOS step 13: `{"count":0,"rows":[],"contents":{"window":2},"ready":true,
 * "tracked":{"windows":4,"mainWindow":"held"}}`. Two webContents were alive, this file itself was holding four
 * windows and the main window, and the scan still reported zero — so the shell had not died, Electron's
 * BrowserWindow.getAllWindows() on the byte-frozen 8.36.0 core simply does not list windows the injection layer
 * handed over. The b263f4b fallback could not have fired either: the fixture host is made through the same wrapper
 * and is equally invisible. Every window this process knows about is therefore scanned, and the witness prints
 * Electron's number next to ours so the next run cannot read a blind accessor as a dead window.
 */
test('a window Electron will not list is still read, because this boot holds it',async()=>{
  const dir=makeUserData();
  const {electron,app,ipcMain,NativeWindow}=makeElectron(dir);
  const quietBoot=quiet();
  let booted=null;
  try{
    enableFixture(dir);
    process.env.HAITUO_BOOT_LOG='1';
    booted=loadBootWith(electron);
    const {view,captured}=booted;
    await settle();
    startTheCore(dir,ipcMain);
    app.emit('ready');
    const shell=new view.BrowserWindow({webPreferences:{}});   // the layer's own hook puts a door on it
    await settle();
    NativeWindow.getAllWindows=()=>[];                          // the 8.36.0 core's answer, measured
    assert.deepEqual(electron.BrowserWindow.getAllWindows(),[],'the fake must really lie before the gate is asked to see through it');
    const found=await captured[0].waitForAppReady();
    assert.ok(shell.webContents.listeners('will-attach-webview').includes(found),
      'a tracked window still carries the production door even when Electron hides it: '+JSON.stringify(shell.webContents.listeners('will-attach-webview').map(fn=>fn.name)));
    const said=quietBoot.lines.map(String).filter(line=>/will-attach-webview door from/u.test(line));
    assert.match(said[0]||'',/from the app's own window/u,'and it is named as the app window, not the fallback: '+JSON.stringify(said));
  }finally{
    booted&&booted.restore();quietBoot.restore();disableFixture();delete process.env.HAITUO_BOOT_LOG;fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('when the door is still missing the witness says Electron listed nothing it holds',async()=>{
  const dir=makeUserData();
  const {electron,app,ipcMain,NativeWindow}=makeElectron(dir);
  const quietBoot=quiet();
  let booted=null;
  const realNow=Date.now;
  try{
    enableFixture(dir);
    booted=loadBootWith(electron);
    const {view,captured}=booted;
    await settle();
    startTheCore(dir,ipcMain);
    app.emit('ready');
    const shell=new view.BrowserWindow({webPreferences:{}});
    await settle();
    // The layer's door is replaced by one this release never registered, which is the state run 46502219856 could
    // not tell apart from a vanished window.
    shell.webContents.removeAllListeners('will-attach-webview');
    shell.__haituoAttachWebview=true;
    shell.webContents.on('will-attach-webview',function someOtherDoor(){});
    NativeWindow.getAllWindows=()=>[];
    let step=0;
    Date.now=()=>realNow.call(Date)+((step+=5000));
    let failure=null;
    try{ await captured[0].waitForAppReady() }catch(error){ failure=error }finally{ Date.now=realNow }
    const message=String(failure&&failure.message||failure);
    assert.match(message,/Production webview attach handler unavailable/u,'the old verdict must still be said: '+message.slice(0,160));
    assert.match(message,/"count":1/u,'it must report the window this boot holds: '+message.slice(0,500));
    assert.match(message,/"listed":0/u,'and Electron\'s empty answer next to it, which is the finding: '+message.slice(0,500));
    assert.match(message,/"trackedOnly":true/u,'and mark the row as reachable only through this file: '+message.slice(0,500));
    assert.match(message,/someOtherDoor/u,'while still naming the listener that was on it: '+message.slice(0,500));
  }finally{
    Date.now=realNow;
    booted&&booted.restore();quietBoot.restore();disableFixture();fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('the fixture builds its host window before it asks for the door, and marks it as its own',()=>{
  // js/haituo-boot.js can only fall back to the fixture host if the host exists when the gate scans, so the order
  // inside the shipped fixture is a product fact, not a detail. This reads the bytes that are packaged.
  const fixture=fs.readFileSync(js('haituo-wa-guest-fixture.js'),'utf8');
  const made=fixture.indexOf('host=new BrowserWindow(');
  const marked=fixture.indexOf('host.__haituoFixtureHost=true;');
  const asked=fixture.indexOf('await waitForAppReady()');
  assert.ok(made>0&&marked>0&&asked>0,`the fixture must still build a host (${made}), mark it (${marked}) and gate on the door (${asked})`);
  assert.ok(marked<asked,'the host has to be marked before the gate scans, or the fallback can never be recognised');
  assert.ok(made<asked,'and made before it, or there is no window to read the production door off when the shell is gone');
});

test('a build with no WhatsApp domain reports the missing door and exits non-zero instead of passing',async()=>{
  const dir=makeUserData();
  const report=path.join(dir,'wa-guest-startup.json');
  const {electron,app}=makeElectron(dir);
  const quietBoot=quiet();
  let booted=null;
  try{
    enableFixture(dir);
    booted=loadBootWith(electron,{'haituo-child-routes.js':{install(){throw Error('fixture: haituo-child-routes is not installed')}}});
    await settle();
    const written=JSON.parse(fs.readFileSync(report,'utf8'));
    assert.equal(written.ok,false,'the harness must never read a pass: '+JSON.stringify(written).slice(0,300));
    assert.match(String(written.fatal),/will-attach-webview/u,'and it must be told which door is missing: '+written.fatal);
    assert.deepEqual(app.exits,[1],'the fixture leaves a non-zero exit code: '+JSON.stringify(app.exits));
  }finally{
    booted&&booted.restore();quietBoot.restore();disableFixture();fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('shutdown asks the app to close its database and will not claim a clean close',async()=>{
  const dir=makeUserData();
  const {electron,app,ipcMain}=makeElectron(dir);
  const quietBoot=quiet();
  let booted=null;
  try{
    enableFixture(dir);
    booted=loadBootWith(electron);
    const {view,captured}=booted;
    await settle();
    const args=captured[0];
    new view.BrowserWindow({webPreferences:{}});
    app.emit('ready');
    startTheCore(dir,ipcMain);
    fs.writeFileSync(path.join(dir,'sql','db.sqlite-wal'),'open');
    const watching=await raceWith(args.shutdown(),1500,'waiting');
    assert.equal(watching.state,'waiting','a WAL the core still holds must not be reported as closed');
    assert.ok(app.quits>=1,'the close is asked for through the app\'s own shutdown path');
    fs.rmSync(path.join(dir,'sql','db.sqlite-wal'),{force:true});
    fs.rmSync(path.join(dir,'sql','db.sqlite-shm'),{force:true});
    await args.shutdown();
  }finally{
    booted&&booted.restore();quietBoot.restore();disableFixture();fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('an account window does not run the shell fixture',async()=>{
  const dir=makeUserData();
  const {electron}=makeElectron(dir);
  const quietBoot=quiet();
  let child=null;
  try{
    enableFixture(dir);
    child=loadChildBoot(electron,'signal-child-one');
    const calls=child.calls;
    await settle();
    assert.equal(calls.length,0,'an embedded account must not run the shell\'s six-guest fixture');
    assert.equal(fs.existsSync(path.join(dir,'wa-guest-startup.json')),false,'and must not write the shell\'s report');
  }finally{
    child&&child.restore();quietBoot.restore();disableFixture();fs.rmSync(dir,{recursive:true,force:true});
  }
});

/* Run 46516052978 then run 46520964203, macOS step 13, twice the same silence: the gate answered, six guests were
 * created, a guest renderer died with `killed, exit code 2`, and the artifact had `wa-guest-startup.log` but no
 * `wa-guest-startup.json` at all. Bounding the awaits was necessary and not sufficient — the report lives in the
 * `finally`, and the step can also end by scripts/wa-guest-native-check.cjs sending SIGTERM at its 90 s ceiling, or
 * by Electron taking the process down with the renderer. So the verdict is now written as it is learned. The
 * fixture's own prelude is sliced out of the shipped file and driven here: a persistence rule that only exists in a
 * comment is exactly how this step stayed blind for three runs.
 */
test('the fixture writes its verdict as it learns it, and keeps inside the launcher ceiling that killed it',async()=>{
  const fixture=fs.readFileSync(js('haituo-wa-guest-fixture.js'),'utf8');
  const from=fixture.indexOf('const report={scope:');
  const to=fixture.indexOf('\n',fixture.indexOf('const bounded=',from));
  assert.ok(from>0&&to>from,'the prelude has to stay sliceable: '+{from,to});
  const prelude=fixture.slice(from,to);
  const writes=[];
  const fakeFs={mkdirSync(){},writeFileSync:(file,data)=>writes.push({file,data})};
  const api=new Function('fs','path','reportPath','process','wait',prelude+';return {report,check,stage,persist,bounded,requireBudget,left,DEADLINE_MS,until}')(
    fakeFs,require('node:path'),'C:\\out\\wa-guest-startup.json',{versions:{node:'x'}},ms=>new Promise(r=>setTimeout(r,ms)));
  assert.deepEqual(writes,[],'nothing is written before anything is known');
  api.check('GUEST-0-SANDBOX-PRELOAD',true,{page:{url:'u'}});
  assert.equal(writes.length,1,'a check lands on disk immediately, not at the end of the step: '+writes.length);
  assert.match(writes[0].data,/"id": "GUEST-0-SANDBOX-PRELOAD"/u,'the written bytes are the verdict itself: '+writes[0].data.slice(0,120));
  assert.throws(()=>api.check('SLOW-RESOURCE-NO-STARTUP-OVERLAY',false,{loads:1}),/failed: \{"loads":1\}/u);
  assert.equal(writes.length,2,'and a failing check is written before its throw unwinds, because the throw may be the last thing this process does: '+writes.length);
  api.stage('six-initialized');
  assert.equal(writes.length,3,'phase markers persist too');
  /* The written bytes are pretty-printed JSON, so the shape is read back rather than matched at an offset: an earlier
   * draft of this assertion keyed on `"stages": [ {"label"` and passed nothing but its own whitespace. What has to be
   * true is that a killed step still leaves a readable answer — the checks learned so far and the phase it reached.
   */
  const onDisk=JSON.parse(writes[2].data);
  assert.deepEqual(onDisk.stages.map(x=>x.label),['six-initialized'],'the report says how far the run got: '+JSON.stringify(onDisk.stages));
  assert.deepEqual(onDisk.checks.map(x=>[x.id,x.ok]),[['GUEST-0-SANDBOX-PRELOAD',true],['SLOW-RESOURCE-NO-STARTUP-OVERLAY',false]],
    'both verdicts, including the one whose throw unwound the step: '+JSON.stringify(onDisk.checks.map(x=>[x.id,x.ok])));
  assert.equal(typeof onDisk.elapsedMs,'number','and the write is stamped, so a later run can tell a stale tail from a fresh one');
  const began=Date.now();
  let sentence='';
  await api.bounded(new Promise(()=>{}),'guest 5 page read',20).then(
    ()=>assert.fail('a renderer that never answers must not park the step'),
    error=>{
      sentence=String(error.message);
      assert.match(sentence,/^guest 5 page read did not answer in \d+ms$/u,'the sentence names the read and the budget it used: '+error.message);
      assert.ok(Date.now()-began<4000,'the race really fires, on a floor long enough for a healthy read: '+String(Date.now()-began)+'ms');
    });
  const waited=Date.now()-began;
  /* The clamp is the fact under test, and the shipped code writes the number it used into its own sentence, so the
   * assertion reads that number. Measuring it on the wall clock instead is what turned integrate red on run
   * 46555156798 at `999ms`: setTimeout may hand control back a millisecond before Date.now() crosses the boundary,
   * which is jitter in whatever runner is scheduling the job, not a shorter budget in the fixture. The elapsed time
   * is still bounded — a clamp that stopped waiting at all is the failure this test exists for. */
  const budget=Number(sentence.match(/did not answer in (\d+)ms$/u)[1]);
  assert.equal(budget,1000,'a 20ms ask must become the floor, in the sentence the product itself writes: '+sentence);
  assert.ok(waited>=900,'and the wait really happened, within a timer’s drift of that floor: '+waited+'ms');
  assert.throws(()=>api.requireBudget(99999,'the crash-recovery round'),/fixture budget exhausted before the crash-recovery round/u);
  assert.match(api.report.scope,/SIX_WEBVIEWS/u,'the slice is the real fixture prelude, not a stub');
  // The numbers have to agree across the two files, because the launcher's kill is what has been eating the report.
  const launcher=fs.readFileSync(path.join(root,'scripts','wa-guest-native-check.cjs'),'utf8');
  const kill=Number(launcher.match(/child\.kill\(\);[^\n]*?,(\d{4,7})\)/u)[1]);
  assert.ok(api.DEADLINE_MS+25000<=kill,'fixture budget '+api.DEADLINE_MS+'ms plus launch and teardown has to fit under the '+kill+'ms kill: '+{deadline:api.DEADLINE_MS,kill});
  /* An unwrapped renderer await is the same bug in a new place, so the whole file is scanned, not just this prelude. */
  const renderer=/\bawait\b[^\n]*(executeJavaScript\(|\.loadURL\()/gu;
  const unwrapped=[];
  for(const [index,text] of fixture.split('\n').entries()){
    if(renderer.test(text)&&!text.includes('bounded('))unwrapped.push(`${index+1}: ${text.trim().slice(0,80)}`);
    renderer.lastIndex=0;
  }
  assert.deepEqual(unwrapped,[],'every renderer await in the fixture is a bounded one: '+unwrapped.join(' | '));
  assert.match(fixture,/guest\.on\('render-process-gone',[^\n]*reason[^\n]*exitCode[^\n]*persist\(\)/u,'a killed renderer says why it died and writes it down at once');
  assert.match(fixture,/const heartbeat=setInterval\(persist,2000\)/u,'a SIGTERM between two checks still leaves a report');
  assert.match(fixture,/if\(heartbeat\.unref\)heartbeat\.unref\(\)/u,'and the heartbeat cannot keep a finished process alive');
  assert.match(fixture,/clearInterval\(heartbeat\)/u,'the finally stops it before writing the authoritative verdict');
  assert.match(fixture,/await until\(\(\)=>guests\.size===6[^\n]*slotState/u,'a wait that times out names the slots it was still waiting for');
});

/* Run 46524251997, macOS step 13: the launcher's own log ends with the layer's crash-isolation warning
 * (`[haituo-boot] layer: WhatsApp guest renderer exited; isolated recovery`) followed by the frozen core's
 * `Render process is gone: Error: Reason: killed, Exit Code: 2`, yet the report the fixture had been rewriting every
 * 2 s had twelve dom-ready rounds and no `render-process-gone` at all, and its elapsedMs stopped at 14,956 while the
 * launcher killed at 90,000. So the step is now instrumented for the two questions the log cannot answer: which
 * renderer died, and whether the main process was blocked or merely waiting. All three tests below execute the
 * shipped bytes of js/haituo-wa-guest-fixture.js, sliced out of the file, so a comment cannot pass them.
 */
test('the guest is watched before the layer is handed it, so a death inside attach is still recorded',()=>{
  /* The file ships CRLF after a Windows checkout, so only the line breaks are normalised: what gets sliced and
   * executed below is the shipped code itself. */
  const fixture=fs.readFileSync(js('haituo-wa-guest-fixture.js'),'utf8').replace(/\r\n/gu,'\n');
  const head="host.webContents.on('did-attach-webview',(_event,guest)=>{\n";
  const at=fixture.indexOf(head);
  assert.ok(at>0,'the fixture must still attach its guest in this one hook');
  const bodyStart=at+head.length;
  const bodyEnd=fixture.indexOf('\n  });',bodyStart);
  assert.ok(bodyEnd>bodyStart,'and the hook body has to stay sliceable: '+JSON.stringify({bodyStart,bodyEnd}));
  const body=fixture.slice(bodyStart,bodyEnd);
  const partition='persist:caisheng-whatsapp-startup-fixture-sliced-5';
  const guestSession={};
  const guests=new Map();
  const fixtures=new Map([[partition,{slot:5,url:'https://web.whatsapp.com/haituo-startup-fixture?slot=5'}]]);
  const report={errors:[],events:[]};
  const writes=[];
  const persist=()=>writes.push(JSON.parse(JSON.stringify(report)));
  const guest=Object.assign(listenerBag(),{session:guestSession,setBackgroundThrottling(){this.throttled=false}});
  const seen=[];
  const bootstrap={installSession(){},attach(){seen.push({
      gone:guest.listenerCount('render-process-gone'),dom:guest.listenerCount('dom-ready'),
      loads:guest.listenerCount('did-finish-load'),ipc:guest.listenerCount('ipc-message'),
      preload:guest.listenerCount('preload-error')});return true}};
  new Function('fixtures','session','guests','report','persist','bootstrap','host','guest',body)(
    fixtures,{fromPartition:key=>key===partition?guestSession:{}},guests,report,persist,bootstrap,{webContents:{}},guest);
  assert.equal(seen.length,1,'the hook ran the shipped bytes, not a copy of them');
  assert.deepEqual(seen[0],{gone:1,dom:1,loads:1,ipc:1,preload:1},
    'all five watches are on the guest before bootstrap.attach takes it, which is what run 46524251997 could not prove: '+JSON.stringify(seen[0]));
  assert.equal(guests.get(5).slot,5,'and the slot is in the table before the attach, so a crash inside attach has somewhere to land');
  // The layer has the guest now. A death must still reach this fixture's own report.
  guest.emit('dom-ready');
  guest.emit('render-process-gone',null,{reason:'killed',exitCode:2});
  assert.equal(guests.get(5).dom,1,'a dom-ready after attach still counts');
  assert.equal(guests.get(5).crashes,1,'and so does the renderer dying');
  assert.deepEqual(report.events,[{type:'dom-ready',slot:5,count:1},{type:'render-process-gone',slot:5,reason:'killed',exitCode:2}],
    'both are in the report the launcher reads back: '+JSON.stringify(report.events));
  /* Only the crash and the preload error write on their own: dom-ready rides the 2 s heartbeat, because a page that
   * comes and goes must not turn the report into a log. What matters for the killed run is that the death reaches
   * disk the moment it happens.
   */
  assert.equal(writes.length,1,'the renderer death writes at once, and nothing before it did: '+writes.length);
  assert.deepEqual(writes[0].events[1],{type:'render-process-gone',slot:5,reason:'killed',exitCode:2},
    'the write carries the crash, with its reason and exit code: '+JSON.stringify(writes[0].events[1]));
});

test('the app-level witness names which slot died, which the step log cannot',()=>{
  /* The file ships CRLF after a Windows checkout, so only the line breaks are normalised: what gets sliced and
   * executed below is the shipped code itself. */
  const fixture=fs.readFileSync(js('haituo-wa-guest-fixture.js'),'utf8').replace(/\r\n/gu,'\n');
  const head='const deaths=[];\n';
  const at=fixture.indexOf(head);
  assert.ok(at>0,'the witness block has to stay in the shipped fixture');
  const close='\n });';
  const bodyEnd=fixture.indexOf(close,at);
  assert.ok(bodyEnd>at,'and stay sliceable: '+JSON.stringify({at,bodyEnd}));
  const body=fixture.slice(at,bodyEnd+close.length);
  const app=listenerBag();
  const guests=new Map();
  const held={id:99,getType:()=>'webview',getURL:()=>'https://web.whatsapp.com/haituo-startup-fixture?slot=5'};
  guests.set(5,{slot:5,guest:held});
  const report={events:[]};
  const writes=[];
  const began=Date.now()-5000;
  new Function('app','guests','began','persist','report',body)(
    app,guests,began,()=>writes.push(JSON.parse(JSON.stringify(report))),report);
  const stranger={id:12,getType:()=>'window',getURL(){throw Error('Object has been destroyed')}};
  app.emit('render-process-gone',null,held,{reason:'killed',exitCode:2});
  app.emit('render-process-gone',null,stranger,{reason:'crashed',exitCode:5});
  app.emit('render-process-gone',null,{id:13,getType:()=>'backgroundPage',getURL:()=>''},{});
  assert.ok(app.listenerCount('render-process-gone')>=1,'the witness rides the same event both shipped handlers use');
  assert.deepEqual(report.deaths.map(x=>[x.slot,x.contentsId,x.type,x.reason,x.exitCode]),
    [[5,99,'webview','killed',2],[null,12,'window','crashed',5],[null,13,'backgroundPage','unknown',null]],
    'each death says whether it was one of the six and what Electron called it: '+JSON.stringify(report.deaths.map(x=>[x.slot,x.contentsId,x.type,x.reason,x.exitCode])));
  /* The stranger's url throws and its type does not, which is the shape of a contents Electron has already torn
   * down. Reading them under one guard threw the type away with it, and a witness that answers "(unreadable)" for
   * both cannot tell a fixture guest from the shell.
   */
  assert.equal(report.deaths[1].url,'(unreadable)','the failed read is named as failed, not blank: '+JSON.stringify(report.deaths[1]));
  assert.notEqual(report.deaths[1].type,'(unreadable)','and the read that worked survives next to it: '+JSON.stringify(report.deaths[1]));
  assert.ok(report.deaths[0].ms>=5000,'and the stamp is against the run clock, not the wall clock: '+report.deaths[0].ms);
  assert.equal(writes.length,3,'every death is persisted as it happens: '+writes.length);
});

test('the slot snapshot is what makes the readiness multiplier readable',()=>{
  /* The shipped fixture counts handshakes on its own listener; the layer's log line is a different counter. Only
   * putting the fixture's numbers into the report can tell "the preload announced five times per document" from
   * "the layer listens to one guest five times", which is the difference between a page fact and a leak.
   */
  const fixture=fs.readFileSync(js('haituo-wa-guest-fixture.js'),'utf8').replace(/\r\n/gu,'\n');
  const head='const snapshot=';
  const at=fixture.indexOf(head);
  assert.ok(at>0,'the snapshot has to stay in the shipped fixture');
  const end=fixture.indexOf('\n',at);
  assert.ok(end>at,'and stay sliceable: '+JSON.stringify({at,end}));
  const guests=new Map([[1,{slot:1,dom:4,handshakes:1,loads:4,crashes:0}],[5,{slot:5,dom:2,handshakes:1,loads:2,crashes:1}]]);
  const report={events:[]};
  const writes=[];
  new Function('guests','report','persist',fixture.slice(at,end)+'\nsnapshot()')(guests,report,()=>writes.push(JSON.parse(JSON.stringify(report))));
  assert.deepEqual(report.slots,[{slot:1,dom:4,handshakes:1,loads:4,crashes:0},{slot:5,dom:2,handshakes:1,loads:2,crashes:1}],
    'every counter the fixture holds reaches the artifact: '+JSON.stringify(report.slots));
  assert.equal(writes.length,1,'and the snapshot is itself a write, so a run killed right after one still leaves it');
  assert.equal(fixture.split('snapshot();').length-1,3,'the snapshot is taken at the gate, before the crash round and before the verdict');
});

test('the crash round distinguishes a blocked main process from a silent await',async()=>{
  /* The file ships CRLF after a Windows checkout, so only the line breaks are normalised: what gets sliced and
   * executed below is the shipped code itself. */
  const fixture=fs.readFileSync(js('haituo-wa-guest-fixture.js'),'utf8').replace(/\r\n/gu,'\n');
  const startNeedle='report.crashRound={slot:5,';
  const endNeedle='crashProbe=null;persist();';
  const at=fixture.indexOf(startNeedle);
  const end=fixture.indexOf(endNeedle,at);
  assert.ok(at>0&&end>at,'the crash round has to stay sliceable: '+JSON.stringify({at,end}));
  const body=fixture.slice(at,end+endNeedle.length);
  const run=(over={})=>{
    const writes=[];
    const report={events:[]};
    const crashed={slot:5,dom:2,crashes:0,guest:{forcefullyCrashRenderer(){crashed.crashes=1;crashed.dom=3}}};
    if(over.crashCall)crashed.guest.forcefullyCrashRenderer=()=>{throw over.crashCall};
    const until=over.until===undefined?async()=>{await new Promise(resolve=>globalThis.setTimeout(resolve,600))}:over.until;
    const timers=[];
    const setInterval=((fn,ms)=>{const id=globalThis.setInterval(fn,ms);timers.push(id);return id});
    const state={writes,crashed,stop(){for(const id of timers)globalThis.clearInterval(id)}};
    state.finished=new Function('report','persist','began','crashed','until','crashProbe','before','setInterval','clearInterval',
      'return (async()=>{'+body+'})()')(report,()=>writes.push(JSON.parse(JSON.stringify(report))),Date.now()-9000,crashed,until,null,2,setInterval,globalThis.clearInterval);
    return state;
  };
  /* A renderer that is never reaped: the loop keeps turning, so the newest write carries a later loop tick than the
   * return stamp. That is the shape of an await that never settles, and it is what a hung-but-alive step looks like.
   */
  const held=run({until:()=>new Promise(()=>{})});
  try{
    await new Promise(resolve=>setTimeout(resolve,700));
    const last=held.writes[held.writes.length-1];
    assert.equal(last.crashRound.beforeDom,2,'the round records the page count the recovery has to beat: '+JSON.stringify(last.crashRound));
    assert.equal(typeof last.crashRound.armedMs,'number','the round is stamped before the crash is asked for: '+JSON.stringify(last.crashRound));
    assert.equal(typeof last.crashRound.callReturnedMs,'number','and the synchronous call coming back gets its own stamp');
    assert.equal(typeof last.crashRound.loopTickMs,'number','while the loop still turns the probe writes, which is what run 46524251997 could not do');
    assert.ok(last.crashRound.loopTickMs>=last.crashRound.callReturnedMs,'the loop outlived the call, so the silence is in what it waits for: '+JSON.stringify(last.crashRound));
    const ticks=new Set(held.writes.map(w=>w.crashRound.loopTickMs).filter(Number.isFinite));
    assert.ok(ticks.size>=2,'the probe is a moving number, not one stamp: '+JSON.stringify([...ticks]));
    assert.equal('recoveredMs'in last.crashRound,false,'and nothing past the wait is claimed: '+JSON.stringify(last.crashRound));
  }finally{held.stop()}
  /* A crash call that never returns: the write must stop at armedMs, because a blocked main process cannot write
   * anything after it. Throwing is how that is simulated here without hanging the suite on a real deadlock.
   */
  const stuck=run({crashCall:Error('simulated: the crash call did not come back')});
  await stuck.finished.catch(()=>{});
  const tail=stuck.writes[stuck.writes.length-1];
  assert.equal(typeof tail.crashRound.armedMs,'number','the round is still announced before the call: '+JSON.stringify(tail.crashRound));
  assert.equal('callReturnedMs'in tail.crashRound,false,'and a call that does not return leaves no return stamp, which is the half of a frozen report to look for');
  assert.equal('recoveredMs'in tail.crashRound,false,'no recovery either');
  stuck.stop();
  /* The happy path leaves the whole ladder behind, so a recovered crash reads as a recovery instead of as silence. */
  const ok=run();
  await ok.finished;
  const done=ok.writes[ok.writes.length-1];
  assert.deepEqual(['armedMs','callReturnedMs','recoveredMs'].filter(key=>!Number.isFinite(done.crashRound[key])),[],
    'a recovered crash leaves all three stamps behind: '+JSON.stringify(done.crashRound));
  assert.ok(done.crashRound.recoveredMs>=done.crashRound.callReturnedMs,'and in order: '+JSON.stringify(done.crashRound));
  assert.deepEqual(done.crashRound.loopTickMs===undefined?['missing']:[],[],'the probe stamped the round while it ran: '+JSON.stringify(done.crashRound));
  ok.stop();
});
