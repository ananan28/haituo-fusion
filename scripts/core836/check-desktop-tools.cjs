'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events'),Module=require('node:module'),{pathToFileURL}=require('node:url');
const base=path.resolve(__dirname,'../../src/app'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ht-desktop-')), ipc=new EventEmitter(),routes=new Map(),keys=new Set(),sent=[],windows=[],enroll=[];
const filename=path.join(base,'bundles/__desktop.cjs'),mod=new Module(filename,module);mod.filename=filename;mod.paths=Module._nodeModulePaths(path.dirname(filename));mod._compile(fs.readFileSync(process.argv[2],'utf8'),filename);
ipc.handle=(ch,fn)=>{assert(!routes.has(ch));routes.set(ch,fn)};const native=new EventEmitter();Object.assign(native,{getPath:()=>tmp,getAppPath:()=>base,isReady:()=>true,whenReady:async()=>{}});
class Window extends EventEmitter{constructor(opts){super();this.opts=opts;this.webContents=new EventEmitter();Object.assign(this.webContents,{send:(...v)=>sent.push(v),executeJavaScript:async()=>true,setWindowOpenHandler:()=>{},mainFrame:{url:pathToFileURL(path.join(base,'background.html')).href}});windows.push(this)}
async loadURL(url){this.page=url}getBounds(){return {x:0,y:1,width:840,height:760}}setBounds(){}isDestroyed(){return false}close(){this.emit('closed')}show(){}focus(){}setAlwaysOnTop(){}}
const root=new Window(), ev={sender:root.webContents,senderFrame:root.webContents.mainFrame};
const E={screen:{getCursorScreenPoint(){throw Object.assign(Error('No display in synthetic test'),{code:'SYNTHETIC_NO_DISPLAY'})}},app:native,BrowserWindow:Window,ipcMain:ipc,safeStorage:{isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v),decryptString:b=>b.toString()},webContents:{getAllWebContents:()=>[]},nativeTheme:{},globalShortcut:{register:k=>{if(keys.has(k))return false;keys.add(k);return true},unregister:k=>keys.delete(k)},dialog:{showMessageBox:async()=>({response:0})}};
const invoke=(name,event,...args)=>routes.get(name)(event,...args);
(async()=>{
 mod.exports({electron:E,profile:'signal-main',accounts:{onVoiceSurface(){},onChildReady(){},onChildMessage:fn=>enroll.push(fn),forEachChild(){},workspaceFor:()=>null},getRoot:()=>root,workspaceForSession:()=>undefined,setTheme(){},log:console});
 await new Promise(r=>setImmediate(r));for(const name of ['haituo:start-screenshot','haituo:screenshot-select','haituo:shortcut-recording','haituo:uninstall','caisheng:show-settings-window'])assert(routes.has(name),name);
 assert.equal(keys.size,0);const key='synthetic-secret-no-user';
 const save=await invoke('caisheng:set-translation-config',ev,{screenshotCopyEnabled:true,screenshotCopyShortcut:'Control+Alt+S',groqApiKey:key});assert(save.ok);assert(keys.has('Control+Alt+S'));
 await invoke('haituo:shortcut-recording',ev,true);assert(!keys.has('Control+Alt+S'));await invoke('haituo:shortcut-recording',ev,false);assert(keys.has('Control+Alt+S'));
 const attack={sender:{mainFrame:{url:ev.senderFrame.url}},senderFrame:ev.senderFrame};await assert.rejects(async()=>invoke('haituo:start-screenshot',attack,'capture'));await assert.rejects(async()=>invoke('haituo:uninstall',attack));assert((await invoke('haituo:uninstall',ev)).cancelled);
 assert.equal((await invoke('caisheng:get-translation-config',ev)).screenshotCopyEnabled,true,'saved capture preference must survive read/migration');
 assert((await invoke('caisheng:show-settings-window',ev)).ok);if(process.platform!=='darwin'){const w=windows.at(-1);assert(w!==root);assert(w.page.startsWith('data:text/html'));const text=decodeURIComponent(w.page);assert(text.includes('haituo-native-settings'));assert(!text.includes(key));
 const before=await invoke('caisheng:get-translation-config',ev);
 w.webContents.emit('will-navigate',{preventDefault(){}},'haituo-settings://preview?value='+encodeURIComponent(JSON.stringify({chatFontSize:18,chatTextColor:'#123456',groqApiKey:'',targetLanguage:'nonexistent',screenshotCopyEnabled:false})));
 const after=await invoke('caisheng:get-translation-config',ev);
 assert.equal(after.chatFontSize,18);assert.equal(after.chatTextColor,'#123456');assert.equal(after.groqApiKey,before.groqApiKey);
 const switches=['autoTranslateIncoming','backTranslationEnabled','groupBackTranslationEnabled','blockChineseOutgoing','spaceTranslationEnabled'];
 const start=text.indexOf('for(const k of ["autoTranslateIncoming"'),end=text.indexOf('function collect(){',start);
 assert(start>0 && end>start);
 const form={elements:Object.fromEntries(switches.map(k=>[k,{checked:true}]))},location={set href(url){w.webContents.emit('will-navigate',{preventDefault(){}},url)}};
 require('node:vm').runInNewContext(text.slice(start,end),{form,location});
 for(const k of switches){form.elements[k].checked=false;form.elements[k].onchange()}
 const off=await invoke('caisheng:get-translation-config',ev);
 for(const k of switches)assert.equal(off[k],false,k);
 assert.equal(off.groqApiKey,before.groqApiKey);assert(!w.isDestroyed());assert.equal(after.targetLanguage,before.targetLanguage);assert.equal(after.screenshotCopyEnabled,true);}
 const res=await invoke('haituo:start-screenshot',ev,'translate');assert.equal(res.ok,false);assert.equal(res.code,'SYNTHETIC_NO_DISPLAY');assert(sent.some(([k])=>k==='haituo:close-settings'));
 console.log('1.6.9 desktop settings, disabled default, custom shortcut save/record/restore, screen-unavailable error propagation, trusted frame guards and cancelled uninstall pass. Native capture/OCR NOT tested.');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(tmp,{force:true,recursive:true}));
