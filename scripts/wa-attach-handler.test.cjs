'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const code=fs.readFileSync(path.join(__dirname,'../src/app/bundles/main.js'),'utf8'),start=code.indexOf('function haituoAttachWebviewHandler('),end=code.indexOf('    Z.webContents.on(`will-attach-webview`',start);assert(start>=0&&end>start);
function setup(platform='whatsapp',invalid=false){
 const calls=[],errors=[],prefs={},event={blocked:false,preventDefault(){this.blocked=true}},params={src:(platform==='zoom'?'https://app.zoom.us/wc/home?haituoWorkspace=':'https://web.'+(platform==='whatsapp'?'whatsapp.com':'telegram.org')+'/?haituoWorkspace=')+platform+'-qa',partition:'persist:caisheng-'+platform+'-qa'};
 const session={preconnect(value){calls.push(['preconnect',value])},setUserAgent(value){calls.push(['userAgent',value])},setPermissionCheckHandler(){},setPermissionRequestHandler(){},webRequest:{onBeforeSendHeaders(fn){calls.push(['headers',fn])}}};
 const context={URL,require,HaituoZoomSecurity:{...require("../src/app/js/haituo-zoom-security.js"),browserUserAgent:()=>require("../src/app/js/haituo-zoom-security.js").browserUserAgent("152.0.7977.65",process.platform),install:()=>calls.push(["zoomPermissions"])},HaituoZoomSessions:new WeakSet,m:{statSync:'shadowed local variable'},n:{W:()=>({platformId:platform,workspaceId:platform+'-qa'})},p:{session:{fromPartition:()=>session}},HaituoWorkspaceBySession:new WeakMap,HaituoWABootstrap:{prepare(value,r){if(invalid)throw Error('fixture preload missing');assert.equal(value,prefs);assert.equal(r,params);calls.push(['prepare',value])},installSession(value,url){assert.equal(value,session);calls.push(['installSession',url])}},X:{error:message=>errors.push(message)},s:path,$:path.resolve(__dirname,'../src/app'),haituoMediaPermissionHandler(){},haituoMediaPermissionCheckHandler(){}};
 // Execute only this business handler against stubs. Never execute preload code.
 const handler=new vm.Script('('+code.slice(start,end).trim()+')').runInNewContext(context);return{calls,errors,prefs,event,params,session,run:()=>handler(event,prefs,params)};
}
test('production WhatsApp attach handler validates outer webPreferences before configuring its session',()=>{const x=setup();x.run();assert.equal(x.event.blocked,false,x.errors.join('\n'));assert.equal(x.errors.length,0);assert.deepEqual(x.calls.slice(0,3).map(x=>x[0]),['prepare','installSession','preconnect']);assert.equal(x.calls.filter(x=>x[0]==='prepare').length,1);assert.equal(x.prefs.sandbox,true);assert.equal(x.prefs.contextIsolation,true);assert.equal(x.prefs.nodeIntegration,false);assert(x.prefs.preload.endsWith('caisheng-webview-preload.js'));assert(x.calls.some(x=>x[0]==='userAgent'&&x[1].includes('Chrome/140')))});
test('production Telegram attach path stays separate from WhatsApp bootstrap',()=>{const x=setup('telegram');x.run();assert.equal(x.event.blocked,false);assert.equal(x.calls.length,0);assert.equal(x.prefs.sandbox,true);assert.equal(x.prefs.contextIsolation,true,'the Zoom guest is the only surface allowed to lose isolation')});

test('preload validation failure uses the outer event without a second TDZ',()=>{const x=setup('whatsapp',true);assert.doesNotThrow(()=>x.run());assert.equal(x.event.blocked,true);assert.equal(x.errors.length,1);assert(x.errors[0].includes('fixture preload missing'));assert.equal(x.calls.length,0)});

test('production Zoom attach uses its own absolute sandboxed preload and never WhatsApp UA/bootstrap',()=>{const x=setup('zoom');x.run();assert.equal(x.event.blocked,false);assert.equal(x.prefs.sandbox,true);assert.equal(x.prefs.contextIsolation,false,'fix190 measured that an isolated-world preload cannot patch what the page sees, and Zoom grades that answer');assert.equal(x.prefs.nodeIntegration,false);assert.equal(x.prefs.nodeIntegrationInWorker,false);assert.ok(x.prefs.preload.endsWith('haituo-zoom-preload.js'));assert.ok(x.params.preload.startsWith('file:///'));assert.deepEqual(x.calls.map(c=>c[0]),['userAgent','zoomPermissions'])});

/* Turning isolation off for one guest is only safe while everything around it stays on, so this is
   the gate that keeps fix190 from quietly becoming a Node shell: sandbox and no nodeIntegration on,
   exactly one guest allowed to lose isolation, the reason written next to the switch, and the
   page-visible half of the preload free of any require(). */
test('the one unisolated guest keeps its sandbox and never carries Node into the page',()=>{
 assert.equal(code.split('t.contextIsolation = !1').length-1,1,'exactly one webPreferences assignment may disable isolation');
 assert.ok(code.includes('an isolated-world preload cannot patch what the page sees'),'the switch has to travel with the measurement that justified it');
 const adapter=fs.readFileSync(path.join(__dirname,'../src/app/js/haituo-zoom-adapter.js'),'utf8');
 assert.equal(adapter.includes('require('),false,'the adapter runs with isolation off, so it must not reach for Node');
 const footer=fs.readFileSync(path.join(__dirname,'zoom-preload-footer.js'),'utf8');
 assert.ok(footer.includes("require('electron')"),'only the footer may bind ipcRenderer');
 const zoom=setup('zoom');zoom.run();assert.equal(zoom.prefs.sandbox,true);assert.equal(zoom.prefs.nodeIntegration,false);
 const wa=setup('whatsapp');wa.run();assert.equal(wa.prefs.contextIsolation,true);assert.equal(wa.prefs.sandbox,true);
});

test('Zoom native macOS add menu includes Zoom',()=>{const part=code.slice(code.indexOf('p.ipcMain.handle(`caisheng:show-add-menu`'),code.indexOf('p.ipcMain.handle(`caisheng:show-account-menu`'));assert.match(part,/value: `zoom`/)});
