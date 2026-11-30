'use strict';
/*
Injection-layer wiring, tested without Electron.

The point of this layer is that nothing depends on Signal's minified locals any more, so the things worth
pinning are the seams between our own files: the names the injected page calls, the routes the feature modules
register, the scheme Signal's own bundle must not be able to drop, and the identity the badge shows. Those seams
are where a port breaks silently — a route registered as "caisheng.translate" and called as "translate" leaves
the UI looking dead rather than wrong.
*/
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),Module=require('node:module');
const root=path.join(__dirname,'..');
const js=name=>path.join(root,'src','app','js',name);
const bridge=require('../src/app/js/haituo-bridge.js');
const FEATURES=['haituo-translate-routes','haituo-voice-routes','haituo-screenshot-routes','haituo-web-routes','haituo-child-routes','haituo-settings-panel','haituo-workbench'];

test('a route is reachable from the page short form, the 1.6.9 channel and the dotted form',()=>{
  const hit=()=>({ok:true});
  for(const [registered,call] of [['caisheng.translate','translate'],['caisheng:ping','ping'],['caisheng:pong','caisheng:pong'],['bare-only','bare-only']]){
    bridge.addRoute(registered,hit);
    assert.equal(bridge.resolve(call),hit,registered+' must answer '+call);
    assert.equal(bridge.resolve('caisheng:'+call),hit,'the channel spelling must also answer');
    assert.equal(bridge.resolve('caisheng.'+call),hit,'and so must the dotted spelling');
  }
  assert.equal(bridge.resolve('no-such-route'),null,'an unknown name must not resolve to something');
});

// Boot's own list: if a required feature module is missing, the release is not "1.6.9 with the protocol
// upgraded" — the badge must say so, and this assertion says so first.
test('every feature boot demands exists as a file',()=>{
  const source=fs.readFileSync(js('haituo-boot.js'),'utf8');
  const start=source.indexOf('const REQUIRED_FEATURES = ['),end=source.indexOf('];',start);
  assert.ok(start>=0&&end>start,'boot must declare the features a release is allowed to be judged by');
  const names=[...source.slice(start,end).matchAll(/"([^"]+)"/gu)].map(m=>m[1]);
  assert.deepEqual(names,FEATURES,'the required feature list and the suite agree on one set');
  for(const name of names)assert.ok(fs.existsSync(js(name+'.js')),name+'.js is missing');
});

// The injected page code is a generated string, so the markers below are the contract between it and the main
// process: the gate names, the anchors a translation is paired to, and the call names resolve() must answer.
test('the injected renderer layer keeps the 1.6.9 translation switches enforceable',()=>{
  const source=require(js('haituo-renderer.js')).source('signal-main');
  for(const marker of ['autoTranslateIncoming','backTranslationEnabled','groupBackTranslationEnabled']){
    assert.ok(source.includes(marker),'the '+marker+' switch is no longer enforced in the page layer');
  }
  assert.match(source,/policy\.refresh/u,'a config push from the main process needs this entry point');
  assert.match(source,/policy\.epoch/u,'a switch change must invalidate results that are already in flight');
  assert.match(source,/policy\.allows\(/u,'translation must be gated per message, not run unconditionally');
  assert.match(source,/\.module-message/u,'each node must stay anchored to the message it translated');
  assert.match(source,/haituo-signal-translation/u,'and must never be paired by guessed line counts');
  assert.match(source,/document\.getElementById\("haituo-boot-badge"\)/u,'the badge is the visible proof the layer is alive');
});

// Own keys win, anything else is a no-op: a feature module that reaches for an Electron API this stub never
// imagined still installs, so the assertions below are about our wiring, not about the completeness of a fake.
function stub(overrides){
  const noop=()=>{};
  return new Proxy(Object.assign({
    on:noop,once:noop,off:noop,removeListener:noop,removeHandler:noop,emit:noop,send:noop,set:noop,get:()=>undefined,
    getPath:()=>os.tmpdir(),whenReady:()=>Promise.resolve(),isReady:()=>true,isDone:()=>true,
    isDestroyed:()=>false,isMainFrame:()=>true,getURL:()=>'',insertCSS:noop,executeJavaScript:()=>Promise.resolve(),
    getAllWebContents:()=>[],getAllWindows:()=>[],setWindowOpenHandler:noop,getBackgroundThrottling:()=>false,
  },overrides),{get:(target,key)=>key in target?target[key]:(key==='then'?undefined:noop),set:(target,key,value)=>{target[key]=value;return true;}});
}

function makeElectron(){
  const noop=()=>{};
  const registered=[];
  const channels=new Set();
  const contents=stub({id:1});
  /* Electron keeps one Session per partition string (electron_api_session.cc:1907 FromPartition goes through
   * ElectronBrowserContext::From, which returns the context it already made), and on 44.1.0 that object answers
   * `storagePath` — there is no `session.partition` property in docs/api/session.md and none registered in the C++
   * (which is why packaged run 46454913461 read an empty string from a pane that was isolated). js/haituo-boot.js
   * proves a pane's storage against that cache, so the fake has to be a cache too, or every embedded page would
   * look like it shares the shell.
   */
  const sessions=new Map();
  const sessionFor=partition=>{
    const key=String(partition||'');
    if(!sessions.has(key))sessions.set(key,stub({
      partition:key,
      storagePath:key?path.join(os.tmpdir(),'haituo-boot-fake','Partitions',key.replace(/^persist:/u,'')):path.join(os.tmpdir(),'haituo-boot-fake'),
      setPermissionRequestHandler:noop,setPermissionCheckHandler:noop,clearCache:()=>Promise.resolve(),
      cookies:stub({get:()=>Promise.resolve([])})
    }));
    return sessions.get(key);
  };
  class NativeWindow{
    constructor(options){this.options=options;this.id=1;this.webContents=contents;this.isDestroyed=()=>false;this.isVisible=()=>true;}
    static getAllWindows(){return[];}
    static fromWebContents(){return null;}
  }
  const electron={
    app:stub({name:'海拓',getVersion:()=>'8.36.0',setAppUserModelId:noop,isPackaged:false,hide:noop,show:noop,quit:noop,relaunch:noop,restart:noop}),
    protocol:stub({registerSchemesAsPrivileged:list=>{registered.push((Array.isArray(list)?list:[]).map(s=>s&&s.scheme).join(','));return true;},handle:noop}),
    ipcMain:stub({handle:channel=>{channels.add(channel);return true;},on:channel=>{channels.add(channel);return true;}}),
    webContents:stub({getAllWebContents:()=>[contents],fromId:()=>contents}),
    net:stub({Response:function Response(body,init){this.body=body;this.init=init;}}),
    session:stub({fromPartition:sessionFor,defaultSession:sessionFor('')}),
    screen:stub({getAllDisplays:()=>[{id:1,bounds:{x:0,y:0,width:1920,height:1080}}],getPrimaryDisplay:()=>({id:1,bounds:{x:0,y:0,width:1920,height:1080},workAreaSize:{width:1920,height:1080},scaleFactor:1}),getCursorScreenPoint:()=>({x:10,y:10})}),
    Menu:stub({buildFromTemplate:()=>({popup:noop,close:noop}),setApplicationMenu:noop,popup:noop}),
    MenuItem:function MenuItem(options){Object.assign(this,options||{});},
    Tray:function Tray(){this.on=noop;this.setToolTip=noop;this.destroy=noop;},
    shell:stub({openExternal:()=>Promise.resolve(),writeText:noop,readText:()=>''}),
    dialog:stub({showOpenDialog:()=>Promise.resolve({canceled:true,filePath:''}),showMessageBox:()=>Promise.resolve({response:0}),showErrorBox:noop}),
    globalShortcut:stub({register:()=>true,unregister:noop,unregisterAll:noop,isRegistered:()=>false}),
    clipboard:stub({readImage:()=>null,writeImage:noop,readText:()=>''}),
    nativeImage:stub({createEmpty:()=>({toPNG:()=>Buffer.alloc(0),isEmpty:()=>true,size:{width:0,height:0}}),createFromDataURL:()=>({toPNG:()=>Buffer.alloc(0),isEmpty:()=>false,size:{width:1,height:1}})}),
    safeStorage:stub({isEncryptionAvailable:()=>true,encryptString:()=>Buffer.from('e'),decryptString:()=>'{}',availableSync:true}),
    BrowserView:class FakeView{},
    ipcRenderer:undefined,
  };
  // Measured, not approximated: this release packages Electron 44.1.0, and on that runtime
  // Object.getOwnPropertyDescriptor(require('electron'),'BrowserWindow') is
  // {get: function, set: undefined, configurable: false, enumerable: true}. A fake holding a plain data
  // property is why boot's redefinition passed here and killed the packaged app (run 46371314173), so the
  // descriptor has to be the one the real module has.
  Object.defineProperty(electron,'BrowserWindow',{enumerable:true,configurable:false,get:()=>NativeWindow});
  return {electron,channels,registered,contents,NativeWindow,sessionFor};
}

function makeCtx(electron,channels){
  const settings={read:()=>({translationPools:{primary:[],backup:[]}}),redact:c=>c,unredact:c=>c,apply:()=>({ok:true}),snapshot:()=>({}),broadcast:()=>({}),onChange:noop,path:'',cacheFile:''};
  const errors=[];
  return {
    profile:'signal-main',settings,protectedStore:stub({key:'k'}),electron,
    mainWindow:()=>null,windows:[],inject:()=>{},attach:noop,release:'1.7.5',protocol:'8.36.0',
    pkg:{version:'8.36.0',haituoVersion:'1.7.5'},log:{info:noop,warn:noop,error:message=>errors.push(String(message))},bridge,errors,channels,
  };
}
const noop=()=>{};

test('every ported feature registers the routes and channels the page and the 1.6.9 preload use',()=>{
  const rendererSource=require(js('haituo-renderer.js')).source('signal-main');
  const called=new Set([...rendererSource.matchAll(/haituo\.call\("([^"]+)"/gu)].map(m=>m[1]));
  assert.ok(called.size>=2,'expected the page to reach the main process, saw: '+[...called].join(','));
  const {electron,channels}=makeElectron();
  const ctx=makeCtx(electron,channels);
  // register() is what installs boot-info and the protocol handler; without it the page's first call fails.
  bridge.register(electron,ctx);
  for(const name of FEATURES){
    assert.doesNotThrow(()=>require(js(name+'.js')).install(Object.assign({bridge},ctx)),name+'.js must install on a bare Electron surface');
  }
  assert.deepEqual(ctx.errors,[],'a ported module must not log an install error');
  for(const name of called)assert.ok(bridge.resolve(name),'the page calls "'+name+'" but no ported module registers it');
  // The channels 1.6.9 exposed to its own preload must still exist, so an untouched Signal page and our panel
  // keep working through ipc as well as through the bridge.
  for(const channel of ['caisheng:get-translation-config','caisheng:set-translation-config','caisheng:translate','caisheng:transcribe-audio','caisheng:capture-voice-media']){
    assert.ok(channels.has(channel),'ipc channel '+channel+' is not wired, '+channels.size+' channels registered');
  }
});

// Boot is a script, not a module, so it is loaded with electron and the publisher bundle intercepted.
// extraArgs is what the process was launched with after the script path: a child profile is a second
// Electron process carrying --caisheng-profile=, and which of the two we are is decided from argv at load time.
function loadBootWith(electron, extraArgs=[]){
  const real=Module._load;
  Module._load=function(request,parent,isMain){
    if(request==='electron')return electron;
    if(request==='../bundles/main.js'||request.endsWith(path.join('bundles','main.js')))return {};
    return real.apply(this,arguments);
  };
  const argv=process.argv.slice();
  process.argv=[argv[0],path.join(root,'src','app','js','haituo-boot.js'),...extraArgs];
  let seam=null;
  try{
    const file=js('haituo-boot.js');
    delete require.cache[file];
    require(file);
    // boot leaves its own electron seam installed, so Module._load at this moment is boot's wrapper over the hook
    // above: asking it for 'electron' returns the very module view Signal's bundle is going to receive.
    seam=Module._load;
  }finally{Module._load=real;process.argv=argv;}
  return seam?seam.call(Module,'electron',null,false):electron;
}

test('a page that appears after boot is injected with the settings panel in the same payload',()=>{
  const {electron,contents}=makeElectron();
  const injected=[];const handlers=[];
  contents.on=(event,fn)=>{handlers.push([event,fn]);return contents;};
  contents.once=(event,fn)=>{handlers.push([event,fn]);return contents;};
  contents.executeJavaScript=src=>{injected.push(String(src));return Promise.resolve();};
  // inject() only touches Signal's own page, which the guard reads off the webContents URL. Leaving the stub's
  // default '' here would prove nothing: the empty payload below would be "no injection because no page".
  contents.getURL=()=>'file:///resources/app/background.html';
  // A webContents this stub has never seen answers every unknown key with a function, and inject() gates on
  // contents.__haituoInjected — truthy by accident, so the page would look like it had already been injected.
  // A real fresh webContents reports undefined; say so explicitly instead of letting the stub invent it.
  contents.__haituoInjected=false;
  const view=loadBootWith(electron);
  // The panel's own install() sweeps pages that are already up, so the stub already got one payload. Prove that
  // happened, then start counting fresh: what this test is about is the page created after boot.
  assert.ok(injected.some(src=>/window\.Haituo\.settings\s*=\s*api/u.test(src)),'the install sweep did not reach a live page either');
  injected.length=0;
  const window=new view.BrowserWindow({webPreferences:{}});
  const fired=handlers.filter(([event])=>event==='did-finish-load');
  assert.ok(fired.length>=1,'boot never subscribed to did-finish-load, so no page could ever be injected');
  fired.forEach(([,fn])=>fn());
  assert.equal(contents.__haituoInjected,true,'inject() stopped before the payload: the URL gate rejected the page');
  assert.equal(injected.length,1,'one payload per page: __haituoInjected must keep a later event from re-injecting');
  const payload=injected[0];
  assert.match(payload,/window\.Haituo\s*=\s*haituo/u,'the translation layer is in the payload');
  assert.match(payload,/window\.Haituo\.settings\s*=\s*api/u,'and the settings panel travels with it, not as a second injection the page cannot make for itself');
  assert.ok(!payload.includes('require("./haituo-settings-panel') ,'the injected world has no require(): the panel must be resolved in the main process');
  // The account rail is the third part of the same payload. Its generator needs ctx too, so it is concatenated
  // here rather than from inside the renderer string — and it has to land last, because it reads the policy the
  // renderer installs and the settings seam the panel installs.
  assert.match(payload,/window\.Haituo\.workbench\s*=/u,'the 1.6.9 account workbench is missing from the payload');
  // CaishengPlatformShell is not a usable marker: the panel's own source names the class it hangs on, so an
  // indexOf there proves nothing about order.
  const panelAt=payload.search(/window\.Haituo\.settings\s*=\s*api/u),shellAt=payload.search(/window\.Haituo\.workbench\s*=/u);
  assert.ok(panelAt>=0&&shellAt>panelAt,'the rail is concatenated after the panel, so its gear button has a panel to open');
  assert.match(payload,/;\(function\(\)\{var h=window\.Haituo\|\|\(window\.Haituo=\{\}\);[\s\S]{0,80}h\.token=/u,'the page is never told which window it is, so every origin-guarded bridge route would refuse it');
  assert.ok(!payload.includes('require("./haituo-workbench'),'the rail must be resolved in the main process like the other two');
  /* The two Signal-chat page layers ride in this same payload: 语音转文字并翻译 and 划词复制. Their markers are the
   * install guards, not the button labels, because a label that moved would be a content change while a guard that
   * vanished means the layer never installed. The tail assertion is the one that caught a real defect: a string
   * assembled as "("+fn+");" parses happily, rides in the payload forever, and installs nothing.
   */
  const voiceAt=payload.search(/__haituoSignalVoiceInstalled/u),copyAt=payload.search(/__haituoSelectionCopyInstalled/u);
  assert.ok(voiceAt>=0,'the voice layer is missing from the payload, so a voice note has no button at all');
  assert.ok(copyAt>=0,'the 划词复制 layer is missing from the payload, so Ctrl+C keeps copying Signal’s chrome');
  const rendererAt=payload.search(/window\.Haituo\s*=\s*haituo/u);
  assert.ok(rendererAt>=0&&rendererAt<voiceAt&&voiceAt<copyAt,'the page layers come after the renderer, which is where haituo.call and haituo.incomingTarget appear');
  assert.match(payload,/\}\)\(\);\s*$/u,'the last string in the payload must call itself');
  assert.ok(window,'the wrapped BrowserWindow still constructs');
});

/* An embedded account is a page inside the shell window, not a window of its own profile, so it must not be
 * injected the way the shell is: its window.Haituo.profile has to name the account (1.6.9's child renderer knew
 * which account it was), it must not draw a second account rail inside the account it is supposed to switch, and
 * the shell's settings push must not paint the main account's 回译 switches over it — an embedded page resolves
 * its own config through sender.get(contentsId) in js/haituo-child-routes.js. registerView() writes the label, so
 * this test sets the same one and does not invent a second way to say it.
 */
test('a page labelled as an embedded account is injected as that account, not as the shell',async()=>{
  const {electron,contents}=makeElectron();
  const injected=[];const handlers=[];
  contents.on=(event,fn)=>{handlers.push([event,fn]);return contents;};
  contents.once=(event,fn)=>{handlers.push([event,fn]);return contents;};
  contents.executeJavaScript=src=>{injected.push(String(src));return Promise.resolve();};
  contents.getURL=()=>'file:///resources/app/background.html';
  contents.__haituoInjected=false;
  const view=loadBootWith(electron);
  const fire=(event,...args)=>handlers.filter(([name])=>name===event).forEach(([,fn])=>fn({},...args));
  new view.BrowserWindow({webPreferences:{}});
  // Control: an unlabelled page still gets the full shell payload, rail and settings push included. Without this
  // half the assertions below would also pass if inject() simply stopped injecting anything.
  fire('did-start-navigation','file:///resources/app/background.html',false,true);
  injected.length=0;
  // The push is a second executeJavaScript whose script starts at window.Haituo — the injected payload itself
  // defines policy.refresh, so searching for that name anywhere would report a push that never happened.
  const pushes=()=>injected.filter(src=>/^window\.Haituo\s*&&\s*window\.Haituo\.policy/u.test(src));
  fire('did-finish-load');
  assert.equal(injected.length>=1,true,'the shell page received no payload at all');
  assert.match(injected[0],/window\.Haituo\.workbench\s*=/u,'the shell keeps its account rail');
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(pushes().length,1,'the shell page is pushed the settings snapshot');
  // Now the same contents as an embedded account, exactly as launchProfile leaves it before bridge.ready loads it.
  contents.__haituoChildProfile='signal-7';
  fire('did-start-navigation','file:///resources/app/background.html',false,true);
  injected.length=0;
  fire('did-finish-load');
  assert.equal(injected.length,1,'an embedded page is mounted once, like any other: '+injected.length+' payloads');
  const payload=injected[0];
  assert.match(payload,/"signal-7"/u,'the injected world must be told which account it is, saw '+payload.slice(0,120));
  assert.ok(!/window\.Haituo\.workbench\s*=/u.test(payload),'no second account rail inside the account it is meant to switch');
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(pushes(),[],'the shell must not push its switches onto an embedded account');
  assert.ok(!payload.includes('require("./haituo-workbench'),'the rail is skipped in the main process, not by a page-side condition');
});

/* The identity block is the only thing that lets a page-side check tell the shell window from an embedded account,
 * and run 46408720227 showed what happens when it is silent: every page answered `partition:null`, and the failure
 * could not say whether the publish was lost or the pane really sat on the shell's session, because the old block
 * was `window.Haituo&&(window.Haituo.token=…)` — a no-op whenever window.Haituo was not the object yet, with the
 * partition stringified from a webContents whose session nobody measured. So the shipped block assigns
 * unconditionally, publishes the measured session next to the partition the pane was built for, mirrors both onto
 * <html> data attributes (readable from any world and in a DOM dump), and says so in the log when they disagree.
 */
test('an embedded page is told its own storage partition even when it has no Haituo object yet',()=>{
  const {electron,contents,sessionFor}=makeElectron();
  const injected=[];const handlers=[];const notes=[];
  contents.on=(event,fn)=>{handlers.push([event,fn]);return contents;};
  contents.once=(event,fn)=>{handlers.push([event,fn]);return contents;};
  contents.executeJavaScript=src=>{injected.push(String(src));return Promise.resolve();};
  contents.getURL=()=>'file:///resources/app/background.html';
  contents.__haituoInjected=false;
  // The session Electron really hands a pane built with webPreferences.partition: the one object cached under that
  // partition string, with the storage folder it owns. Not `{partition:'…'}` — that property does not exist on 44.
  contents.session=sessionFor('persist:haituo-signal-signal-7');
  contents.__haituoPartition='persist:haituo-signal-signal-7';
  const previousFlag=process.env.HAITUO_BOOT_LOG;
  process.env.HAITUO_BOOT_LOG='1';
  // note() writes to stdout, which is the only place the packaged run keeps it (scripts/inprocess-native-check.cjs
  // reads it back as bootNotes), so this test captures console.log for its whole life and switches the sink to
  // prove which case said what.
  const realLog=console.log;
  let sink=notes;
  console.log=message=>sink.push(String(message));
  let view;
  try{
    view=loadBootWith(electron);
    const fire=(event,...args)=>handlers.filter(([name])=>name===event).forEach(([,fn])=>fn({},...args));
    new view.BrowserWindow({webPreferences:{}});
    fire('did-start-navigation','file:///resources/app/background.html',false,true);
    injected.length=0;
    notes.length=0;
    fire('did-finish-load');
    const payload=injected[0]||'';
    const start=payload.indexOf(';(function(){var h=window.Haituo||(window.Haituo={});');
    assert.ok(start>=0,'the payload has no unconditional identity block: '+payload.slice(-200));
    const fragment=payload.slice(start,payload.indexOf('})();',start)+5);
    assert.match(fragment,/h\.partition="persist:haituo-signal-signal-7"/u,'the partition this page owns never reached it');
    assert.match(fragment,/h\.partitionProof="session-identity"/u,'and neither did the fact that proves it, which is the session object being the one this partition owns');
    assert.match(fragment,/h\.expectedPartition="persist:haituo-signal-signal-7"/u,'together with the partition the pane was built for');
    assert.match(fragment,/h\.storagePath="[^"]*Partitions/u,'and the storage folder it says it owns');
    // Run it the way the page does, against a window that has no Haituo object: the old `window.Haituo&&…` shape
    // silently did nothing in exactly this case, which is the bug, not a hypothetical.
    const win={};
    const doc={documentElement:{dataset:{}}};
    new Function('window','document',fragment)(win,doc);
    assert.equal(typeof win.Haituo,'object','a page without Haituo still gets its identity, so a broken layer cannot masquerade as a missing window');
    assert.equal(win.Haituo.partition,'persist:haituo-signal-signal-7');
    assert.equal(typeof win.Haituo.token,'string','the page must carry a per-window token for the origin-guarded routes');
    assert.equal(doc.documentElement.dataset.haituoSessionPartition,'persist:haituo-signal-signal-7','the same measured partition is readable as a DOM attribute');
    assert.equal(doc.documentElement.dataset.haituoPartitionProof,'session-identity','and so is how it was proven, for a plain DOM dump');
    assert.deepEqual(notes.filter(line=>/shares the shell's storage/u.test(line)),[],'a pane that really owns its partition must not warn about the shell one');
    // The other half, and it is a product bug rather than a test nuisance: a pane built for its own account that
    // ends up on the shell's session reads one cookie jar with every other account.
    sink=[];
    const quiet= sink;
    contents.session=sessionFor('');
    contents.__haituoInjected=false;
    fire('did-finish-load');
    const said=quiet.filter(line=>/shares the shell's storage/u.test(line));
    assert.equal(said.length,1,'a pane built for persist:haituo-signal-signal-7 that sits on the shell session must be named in the log, saw: '+JSON.stringify(quiet).slice(0,300));
    assert.match(said[0],/not on the partition it was built for \(persist:haituo-signal-signal-7\)/u,'and the line has to say which partition was asked for: '+said[0]);
    assert.match(said[0],/its session .*haituo-boot-fake.*so this embedded account/u,'plus the storage it found instead: '+said[0]);
    const withIdentity=injected.filter(src=>src.includes('var h=window.Haituo||(window.Haituo={});'));
    assert.equal(withIdentity.length,2,'one identity block per injection, saw '+injected.length+' payloads');
    assert.match(withIdentity[1],/h\.partition=""/u,'the page still publishes an empty measured partition rather than pretending it owns one');
    assert.match(withIdentity[1],/h\.partitionProof="none"/u,'and says the proof failed, so a reader cannot mistake the absence for a missing feature');
    assert.match(withIdentity[1],/h\.expectedPartition="persist:haituo-signal-signal-7"/u,'while still saying what it was built for, so the two facts are never confused');
  }finally{
    console.log=realLog;
    if(previousFlag===undefined)delete process.env.HAITUO_BOOT_LOG;else process.env.HAITUO_BOOT_LOG=previousFlag;
  }
});

test('a reload tears the page down and the layer comes back with the new one',()=>{
  const {electron,contents}=makeElectron();
  const injected=[];const handlers=[];
  contents.on=(event,fn)=>{handlers.push([event,fn]);return contents;};
  contents.once=(event,fn)=>{handlers.push([event,fn]);return contents;};
  contents.executeJavaScript=src=>{injected.push(String(src));return Promise.resolve();};
  contents.getURL=()=>'file:///resources/app/background.html';
  /* The flag is watched through an accessor rather than read off the object, so each write is dated. Counting
   * writes is the only way to tell "a new document was mounted" from "the same document was mounted again",
   * which is exactly the distinction the whole layer depends on and which a boolean cannot express: the
   * webContents object, and the property on it, survive the page.
   */
  const flagWrites=[];let mounted=false;
  Object.defineProperty(contents,'__haituoInjected',{configurable:true,get:()=>mounted,set:value=>{flagWrites.push(!!value);mounted=!!value;}});
  // The stub answers an unknown key with a function, and boot's once-per-contents guards compare against true, so
  // a fresh page has to say so the way a real webContents does or the listeners would never be registered here.
  contents.__haituoRearmed=false;
  contents.__haituoCleanup=false;
  const view=loadBootWith(electron);
  new view.BrowserWindow({webPreferences:{}});
  const fire=(event,...args)=>handlers.filter(([name])=>name===event).forEach(([,fn])=>fn({},...args));
  const mounts=()=>flagWrites.filter(Boolean).length;
  const mountedBefore=mounts();
  injected.length=0;
  fire('did-finish-load');
  assert.ok(mounted,'the first document must mount, saw '+JSON.stringify(flagWrites));
  assert.ok(mounts()>mountedBefore,'the page event mounted a document, writes: '+JSON.stringify(flagWrites));
  const mountedFirst=mounts();
  // Ctrl+R. The webContents object survives; the document under it does not.
  fire('did-start-navigation','file:///resources/app/background.html',false,true);
  assert.equal(mounted,false,'__haituoInjected lived on the webContents, so a reloaded page would never be injected again — this is the line that ended run 46386410508: MAIN passed, the harness reloaded, and every check after it saw no shell, no world and no route');
  injected.length=0;
  fire('dom-ready');
  assert.ok(injected.length>=1,'the reloaded page received no payload at all');
  assert.equal(mounts(),mountedFirst+1,'exactly one new document mounted, writes: '+JSON.stringify(flagWrites));
  assert.match(injected[0],/window\.Haituo\.workbench\s*=/u,'the reload re-mounts the rail, not only the translation layer');
  assert.match(injected[0],/var h=window\.Haituo\|\|\(window\.Haituo=\{\}\);[\s\S]{0,80}h\.token=/u,'and a fresh page gets a fresh identity, since the old token died with the old document');
  // Signal's own router moves with pushState on the same document: the guard must keep its authority there.
  injected.length=0;
  fire('did-start-navigation','file:///resources/app/background.html#/chat',true,true);
  assert.equal(mounted,true,'an in-place navigation keeps its document, so it must not re-inject');
  fire('did-finish-load');
  assert.equal(mounts(),mountedFirst+1,'a hash change must not mount a second shell into a live page, writes: '+JSON.stringify(flagWrites));
  // A subframe navigation is not the page going away either.
  fire('did-start-navigation','https://cdn.example.com/frame.html',false,false);
  assert.equal(mounted,true,'only a main-frame navigation tears the page down');
  // A crashed renderer rebuilds the document without ever navigating.
  fire('render-process-gone');
  assert.equal(mounted,false,'a gone renderer has to be injected when it comes back');
  injected.length=0;
  fire('did-finish-load');
  assert.equal(mounts(),mountedFirst+2,'the payload came back for the rebuilt renderer: '+JSON.stringify(flagWrites));
  const count=name=>handlers.filter(([event])=>event===name).length;
  const navFirst=count('did-start-navigation'),cleanupFirst=count('destroyed');
  // Three documents in one webContents, and boot's own bookkeeping must not have stacked a copy per injection.
  // The counts are compared against the first mount rather than to 1, because attach() and the feature modules
  // hang listeners on the same webContents and that is not this layer's business.
  assert.ok(navFirst>=1,'inject() subscribed to nothing that reports a page being torn down');
  assert.ok(cleanupFirst>=1,'no cleanup listener at all: a destroyed page would keep its bridge token');
  injected.length=0;
  fire('did-start-navigation','file:///resources/app/background.html',false,true);
  fire('dom-ready');
  fire('render-process-gone');
  fire('did-finish-load');
  assert.equal(count('did-start-navigation'),navFirst,'one navigation listener per webContents, saw '+navFirst+' then '+count('did-start-navigation'));
  assert.equal(count('destroyed'),cleanupFirst,'one cleanup listener per webContents, saw '+cleanupFirst+' then '+count('destroyed'));
});

test('a bridge installed after startup answers the page, and the page says which half is missing',async()=>{
  const rendererSource=require(js('haituo-renderer.js')).source('signal-main');
  /* The handler used to be attached only from inside app.once("ready"), which is a dead end for any path that
   * loads the bundle once the app is already up: the scheme stays privileged, every fetch fails, and the window
   * shows an app with no Haituo layer. This is the shape run 46386410508 reported as badge:false / bootInfo:null
   * with nothing to distinguish an unattached handler from a CORS rejection.
   */
  const late=makeElectron();const lateChannels=late.channels;
  let attached=null;
  late.electron.protocol.handle=(scheme,fn)=>{attached={scheme,fn};return true;};
  late.electron.app.isReady=()=>true;
  late.electron.app.once=()=>late.electron.app;
  bridge.register(late.electron,makeCtx(late.electron,lateChannels));
  assert.ok(attached,'protocol.handle was never called although the app was already ready — the page would have no handler to reach');
  assert.equal(attached.scheme,'haituo-bridge');
  const answered=await attached.fn({method:'POST',url:'haituo-bridge:///boot-info',text:()=>Promise.resolve('null')});
  const info=JSON.parse(answered.body);
  assert.equal(info.ok,true,'boot-info must answer its own envelope: '+answered.body);
  assert.equal(info.profile,'signal-main');
  assert.equal(info.release,'1.7.5','the badge has to read 海拓 1.7.5 · Signal 8.36.0 · Electron …, so release must come from the route');
  assert.equal(info.signalProtocolVersion,'8.36.0');
  // A request for a name nobody registered fails as a sentence, not as a hung or empty response.
  const missing=await attached.fn({method:'POST',url:'haituo-bridge:///no-such-route',text:()=>Promise.resolve('null')});
  assert.equal(missing.init.status,500);
  assert.match(JSON.parse(missing.body).error,/unknown bridge route/u,'a missing route must name itself');
  // The ordinary startup order still works: register first, attach when ready fires.
  const early=makeElectron();const earlyChannels=early.channels;
  let attachedEarly=null;const ready=[];
  early.electron.protocol.handle=(scheme,fn)=>{attachedEarly={scheme,fn};return true;};
  early.electron.app.isReady=()=>false;
  early.electron.app.once=(event,fn)=>{if(event==='ready')ready.push(fn);return early.electron.app;};
  bridge.register(early.electron,makeCtx(early.electron,earlyChannels));
  assert.equal(attachedEarly,null,'protocol.handle before app is ready throws in Electron, so nothing may attach yet');
  assert.equal(ready.length,1,'boot installed no ready handler for the bridge, so it would never attach');
  ready[0]();
  assert.ok(attachedEarly,'the bridge never attached once ready arrived');
  /* And the page cannot be left waiting on a handler that never answers: the injected string races its own call
   * against a timeout and records the attempt, so the three ways a bridge fails read differently on screen.
   */
  assert.match(rendererSource,/haituo\.bootState\s*=\s*"asking"/u,'the page must record that it asked, or a run cannot tell "never injected" from "no answer"');
  assert.match(rendererSource,/bootState\s*=\s*"ok"/u,'and it must record the answer');
  assert.match(rendererSource,/bootState\s*=\s*"failed"/u,'and the failure');
  assert.match(rendererSource,/8 秒内没有回应/u,'a bridge that never answers has to say so in words the user can read');
});

test('the renderer string no longer reaches for a module the page cannot load',()=>{
  const source=require(js('haituo-renderer.js')).source('signal-main');
  assert.ok(!/require\(/u.test(source),'the injected page code must not call require(): '+String(/require\([^)]*\)/u.exec(source)||'')[0]);
  assert.ok(!/contents\.executeJavaScript/u.test(source),'a page script cannot inject itself a second payload');
});

test('boot survives Signal\'s own scheme registration and wraps every window it hands over',()=>{
  const {electron,channels,registered,NativeWindow}=makeElectron();
  const view=loadBootWith(electron);
  assert.ok(registered.length>=1,'boot must declare the bridge scheme before anything else registers');
  // Exactly what the 8.36.0 bundle does, in the same order: it runs after boot and passes its own two schemes.
  electron.protocol.registerSchemesAsPrivileged([{scheme:'asset',privileges:{corsEnabled:true}},{scheme:'attachment',privileges:{standard:true,supportFetchAPI:true,corsEnabled:true,stream:true}}]);
  const last=registered[registered.length-1].split(',');
  assert.ok(last.includes('haituo-bridge'),'Signal\'s own registration dropped our scheme: '+registered[registered.length-1]);
  assert.ok(last.includes('asset')&&last.includes('attachment'),'the merge must not lose Signal\'s schemes either');
  assert.notEqual(view.BrowserWindow,NativeWindow,'BrowserWindow must be wrapped, not handed through');
  assert.ok(Object.prototype.isPrototypeOf.call(NativeWindow,view.BrowserWindow),'and the wrapper must still be a real BrowserWindow');
  const window=new view.BrowserWindow({width:1200,webPreferences:{nodeIntegration:false}});
  assert.equal(window.options.width,1200,'Signal\'s own window options must reach the native constructor untouched');
  assert.equal(window.options.webPreferences.nodeIntegration,false,'including the security ones it sets itself');
  assert.equal(window.options.webPreferences.webviewTag,true,
    'and the one thing boot adds is the tag haituo-workbench.js paints a guest with: without it every WhatsApp tab is an empty rectangle');
  assert.ok(channels.size>=20,'boot must wire the feature channels before the bundle runs: '+channels.size);
});

/* A bridge the page is not allowed to reach is not a bridge. src/app/background.html:19 declares
 * connect-src 'self' https: wss: attachment: bundles: blob:, and that file is byte-frozen by
 * scripts/check-signal-frozen.py (hashed in scripts/signal-upstream.json and scanned for Haituo markers), so the
 * policy cannot name haituo-bridge://. Run 46394220306 measured the consequence in the packaged app: 12 CSP
 * refusals, the badge reading 海拓注入层未连上主程序：Failed to fetch, and no child account because
 * launch-signal-profile was one of the refused calls. The transport therefore moves into the preload, which is what
 * 1.6.9 used (CSP governs requests, not ipc) — and a preload only runs if the window asks for it.
 */
test('boot gives every Signal window the owned preload instead of the publisher wrapper',()=>{
  const {electron}=makeElectron();
  const view=loadBootWith(electron);
  const publisher=path.join(root,'src','app','bundles','preload','wrapper.js');
  const owned=path.join(root,'src','app','js','haituo-page-preload.js');
  const logs=[];const log=console.log;const bootLog=process.env.HAITUO_BOOT_LOG;
  process.env.HAITUO_BOOT_LOG='1';console.log=message=>logs.push(String(message));
  try{
    const main=new view.BrowserWindow({width:1200,webPreferences:{preload:publisher,sandbox:false}});
    assert.equal(main.options.webPreferences.preload,owned,
      'the window must load the file that publishes haituoPageBridge.call; it chains wrapper.js itself');
    assert.ok(fs.existsSync(owned),'and that file has to be one this package ships');
    assert.equal(main.options.webPreferences.sandbox,false,'chaining a preload needs the unsandboxed world Signal asks for, and boot must not flip it');
    assert.equal(main.options.webPreferences.webviewTag,true,'the override does not cancel the guest tag');
    assert.equal(main.options.width,1200,'and touches nothing else in the options');
    assert.ok(logs.some(line=>/window preload -> haituo-page-preload\.js/u.test(line)),
      'the swap is printed, because a silent one cannot be read back from a packaged log: '+logs.join(' | '));
    // A Windows Store build asks for ts/windows/main/tsx.preload.js (measured in src/app/bundles/main.js). That
    // file is not the one haituo-page-preload.js chains, so displacing it would take Signal's window API away.
    const store=new view.BrowserWindow({webPreferences:{preload:path.join(root,'src','app','bundles','ts','windows','main','tsx.preload.js')}});
    assert.match(String(store.options.webPreferences.preload),/tsx\.preload\.js/u,'a preload we do not chain is left exactly as Signal asked');
    assert.ok(logs.some(line=>/preload kept as Signal asked/u.test(line)),'and the fact that this window has no door is said out loud');
  }finally{console.log=log;if(bootLog===undefined)delete process.env.HAITUO_BOOT_LOG;else process.env.HAITUO_BOOT_LOG=bootLog;}
});

// Why boot does not simply write electron.BrowserWindow = …: on the runtime this release ships the export is a
// getter with configurable:false — measured with a probe against the same Electron 44.1.0 the builder downloads
// (bootprobe/electron-read.json, kept in the evidence folder of the run that found the failure), where
// assignment reports "Cannot set property
// BrowserWindow of #<Object> which has only a getter" and defineProperty reports "Cannot redefine property:
// BrowserWindow", the second being exactly what killed the packaged app in run 46371314173. A boot that throws at
// module scope takes Signal's bundle down with it: no window, no page, no DevTools listener, empty log. The fake
// above now carries the real descriptor, so the seam is asserted from both sides — the write the bundle would
// attempt is refused, the write boot makes through its seam is honoured, and nothing boot did not touch moves.
// The probe bytes live outside the release tree, in the evidence folder named after the build that found this.
test('the electron seam is what makes the override possible, and it moves nothing else',()=>{
  const {electron,NativeWindow}=makeElectron();
  assert.throws(()=>{electron.BrowserWindow=class DirectExists{};},/only a getter/u,
    'a fake that allowed this write is the reason the packaged app died with green tests');
  assert.throws(()=>Object.defineProperty(electron,'BrowserWindow',{value:class Redefined{},configurable:true}),
    /Cannot redefine property: BrowserWindow/u);
  const view=loadBootWith(electron);
  assert.notEqual(view,electron,'boot hands the bundle a delegating view, not the module it was handed');
  assert.equal(view.BrowserWindow.name,'HaituoWindow','and the wrapper is what a require after boot destructures');
  assert.equal(Object.keys(view).length,Object.keys(electron).length,'no export disappears through the view');
  for(const key of Object.keys(electron)){
    if(key==='BrowserWindow')continue;
    assert.equal(view[key],electron[key],'the view must delegate, and it invented a different object for '+key);
  }
  assert.equal(electron.BrowserWindow,NativeWindow,'the real module keeps its own class, so anything that captured '
    +'electron before this file ran is untouched rather than half-patched');
});

/* =========================================================== the second account is a second process, not an exit
 * src/app/bundles/main.js, measured at code unit 621038 of the untouched 8.36.0 core:
 *   Z.info(`making app single instance`), f.app.requestSingleInstanceLock() ? (…) : (Z.info(
 *   `quitting; we are the second instance`), f.app.exit())
 * Signal ships one window per install, so a refused lock means quit. Haituo ships several: js/haituo-child-routes
 * .js starts an Electron process per account profile against the same install, and every one of those would hear
 * "no" and exit before drawing a window. 1.6.9 got this by rewriting the call inside the bundle
 * (`$u !== 'signal-main' || p.app.requestSingleInstanceLock()`); the port says the same thing by wrapping the API
 * before the bundle requires electron, because bundles/** is not ours to edit (non-negotiable 1).
 */
test('the main profile claims the single-instance lock and a child profile never asks',()=>{
  const {electron:mainElectron}=makeElectron();
  let claims=0;
  const mainLock=()=>{claims++;return true};
  mainElectron.app.requestSingleInstanceLock=mainLock;
  loadBootWith(mainElectron);
  assert.notEqual(mainElectron.app.requestSingleInstanceLock,mainLock,'boot must wrap the API it claims to wrap; a silently unwritable property would ship the exit path');
  assert.equal(mainElectron.app.requestSingleInstanceLock(),true,'what the untouched bundle asks, it still gets: the main profile claims the lock');
  assert.equal(claims,1,'the wrapper passes the call through, so a genuine second main launch is still told no and surfaces the running window');
  const {electron:childElectron}=makeElectron();
  let childClaims=0;
  childElectron.app.requestSingleInstanceLock=()=>{childClaims++;return false};
  // signal-3, not an invented name: js/haituo-child-routes.js only ever launches ids matching PROFILE_ID
  // (^signal-[a-zA-Z0-9_-]{1,64}$) and boot now applies the same shape, so the suite launches what the product does.
  loadBootWith(childElectron,['--caisheng-profile=signal-3']);
  assert.equal(childElectron.app.requestSingleInstanceLock(),true,'a child profile must never hear "no": official 8.36.0 answers "no" with app.exit() and the account window is gone before it draws');
  assert.equal(childClaims,0,'and it must reach that answer without asking, because asking is what would take the lock away from the main profile');

});

/*
 * A child profile is a second Electron process running the same install. If it keeps the default user data
 * directory it opens the main account's config.json and the main account's SQLCipher file, which is one account
 * with a lock fight rather than two accounts. 1.6.9 did the redirect inside its splice; run 46402442363 measured
 * the port without it — the child logged `userData: C:\Users\runneradmin\AppData\Roaming\Signal` and the packaged
 * gate found no `Haituo/SignalProfiles/<id>` folder at all, so no child had a database of its own.
 */
test('a child profile gets its own user data directory before Signal’s bundle is required',()=>{
  const appData=fs.mkdtempSync(path.join(os.tmpdir(),'haituo-userdata-'));
  const {electron}=makeElectron();
  const paths=[];
  let hardwareOff=0;
  electron.app.getPath=key=>key==='appData'?appData:os.tmpdir();
  electron.app.setPath=(key,value)=>{paths.push([key,value])};
  electron.app.disableHardwareAcceleration=()=>{hardwareOff++};
  loadBootWith(electron,['--caisheng-profile=signal-9']);
  const expected=path.join(appData,'Haituo','SignalProfiles','signal-9');
  assert.deepEqual(paths,[['userData',expected]],'the child must be told exactly one userData, its own profile directory');
  // Self-proving, not string-matching: the directory has to really exist, because app.setPath to a missing folder
  // is what makes Signal fail to create its database.
  assert.equal(fs.existsSync(expected),true,'boot must create the directory it redirects to');
  assert.equal(process.env.HAITUO_PROFILE,'signal-9','and the process must know which account it owns');
  assert.equal(hardwareOff,process.platform==='darwin'?0:1,'1.6.9 turned the GPU off for every non-mac child; a child sharing the shell’s GPU context is what made embedded accounts stutter');

  // An identifier that is not a profile is not a path: 1.6.9 fell back to the main profile rather than honouring
  // argv, and the fallback is what stops a stray --caisheng-profile= from minting data directories.
  const stray=fs.mkdtempSync(path.join(os.tmpdir(),'haituo-userdata-'));
  const {electron:strayElectron}=makeElectron();
  const strayPaths=[];
  strayElectron.app.getPath=key=>key==='appData'?stray:os.tmpdir();
  strayElectron.app.setPath=(key,value)=>{strayPaths.push([key,value])};
  loadBootWith(strayElectron,['--caisheng-profile=../../escape']);
  assert.deepEqual(strayPaths,[],'an unusable identifier must not redirect anything');
  assert.equal(fs.existsSync(path.join(stray,'Haituo')),false,'and it must not create a directory outside the profile set');
  assert.equal(process.env.HAITUO_PROFILE,'signal-main','an unusable identifier is the main profile, exactly as 1.6.9 treated it');
});

/* Run 46516052978, Windows step 12: the pane answered `widget:"shown"` with the right rectangle and its own page
 * still said document.visibilityState:"hidden". Whether the renderer ever received Chromium's push is a question
 * only the renderer can answer, so the injected payload keeps a journal of the states the document actually saw,
 * each stamped on the page's own clock. haituo-child-routes.js:readPageFrameTruth reads the tail of it back into
 * the CI evidence, and the repair ladder's `frame=` field is worthless if this block stops running — so it is
 * sliced out of the shipped boot file and executed here, exactly as the page executes it.
 */
test('the injected payload journals the visibility states the renderer really received',()=>{
  const boot=fs.readFileSync(js('haituo-boot.js'),'utf8');
  const began=boot.indexOf('source += ";(()=>{try{const w=window,j=w.__haituoVisibilityJournal');
  assert.ok(began>0,'the journal block has to stay in the payload that every page gets: '+began);
  const ended=boot.indexOf('}catch{}})();"',began);
  assert.ok(ended>began,'and it has to close: '+ended);
  const payload=new Function('let source="";'+boot.slice(began,ended+'}catch{}})();"'.length)+';return source;')();
  let clock=0;
  const page=()=>{const box={listeners:[],window:{},document:{visibilityState:'hidden',addEventListener(name,fn){box.listeners.push([name,fn])}}};box.run=()=>new Function('window','document','performance',payload)(box.window,box.document,{now:()=>clock});box.run();return box};
  const first=page();
  assert.deepEqual(first.window.__haituoVisibilityJournal,['hidden@0'],'the first entry is the state the document came up with: '+JSON.stringify(first.window.__haituoVisibilityJournal));
  clock=4031;first.document.visibilityState='visible';
  assert.deepEqual(first.listeners.map(([name])=>name),['visibilitychange'],'exactly one listener is installed: '+JSON.stringify(first.listeners));
  first.listeners[0][1]();
  assert.deepEqual(first.window.__haituoVisibilityJournal,['hidden@0','visible@4031'],'a real push is a real entry, stamped on the page clock: '+JSON.stringify(first.window.__haituoVisibilityJournal));
  // A reload re-runs the payload against a live window (haituo-boot.js keeps __haituoInjected off the document), and
  // the earlier "two listeners on one page" shape doubled every entry the harness read.
  clock=9000;first.run();first.run();
  assert.equal(first.listeners.length,1,'re-injection appends a reading, it does not stack listeners: '+first.listeners.length);
  assert.deepEqual(first.window.__haituoVisibilityJournal,['hidden@0','visible@4031','visible@9000','visible@9000']);
  for(let i=0;i<40;i+=1){clock+=1;first.listeners[0][1]()}
  assert.equal(first.window.__haituoVisibilityJournal.length,24,'a page open for a week still fits in one executeJavaScript read: '+first.window.__haituoVisibilityJournal.length);
  const hostile={window:{},document:{get visibilityState(){throw Error('detached')},addEventListener(){}}};
  assert.doesNotThrow(()=>new Function('window','document','performance',payload)(hostile.window,hostile.document,undefined),
    'a document that cannot answer must not take the rest of the injected layer down with it');
});
