'use strict';
/*
Retargeted from scripts/legacy/wa-attach-handler.test.cjs. The preamble sliced `function haituoAttachWebviewHandler(`
.. `    Z.webContents.on(\`will-attach-webview\`` out of bundles/main.js and vm-executed it against the splice's
borrowed locals. The region now lives in src/app/js/haituo-child-routes.js → createAttachHandler(), so these
assertions run the ported handler.

Re-expressed through the new API (behaviour identical, only addresses changed):
  context.n.W(partition)        -> deps.workspaceFor(partition). The old call resolved a partition through
                                   Signal's frozen workspace registry; the stub returns the same shape
                                   ({platformId, workspaceId}) the handler consumes, which is what the
                                   "partition belongs to this platform" denial pins.
  context.HaituoWABootstrap     -> deps.bootstrap (same prepare/installSession contract, still throws on a
                                   missing preload).
  context.p.session.fromPartition-> context.p.session.fromPartition (unchanged stub, passed via deps.electron).
  context.X.error               -> deps.log.error.
  context.$ / context.s         -> appDir / node:path inside the module; the assertion that prefs.preload ends
                                   with caisheng-webview-preload.js is kept verbatim.
  context.haituoMediaPermission*-> created inside the module (old 29001/29043), still installed per session.
  the outer try/catch that turned a bootstrap throw into event.preventDefault() lived at the splice's attach
                                   site (old 29080); it is reproduced here as the caller wrapper below.
Everything after this block keeps the parked suite's assertions word for word.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {createAttachHandler}=require('../src/app/js/haituo-child-routes.js');
function setup(platform='whatsapp',invalid=false){
 const calls=[],errors=[],prefs={},event={blocked:false,preventDefault(){this.blocked=true}},params={src:'https://web.'+(platform==='whatsapp'?'whatsapp.com':'telegram.org')+'/?haituoWorkspace='+platform+'-qa',partition:'persist:caisheng-'+platform+'-qa'};
 const session={preconnect(value){calls.push(['preconnect',value])},setUserAgent(value){calls.push(['userAgent',value])},setPermissionCheckHandler(){},setPermissionRequestHandler(){},webRequest:{onBeforeSendHeaders(fn){calls.push(['headers',fn])}}};
 const p={session:{fromPartition:()=>session}};
 const handler=createAttachHandler({electron:p,appDir:path.resolve(__dirname,'../src/app'),log:{error:message=>errors.push(message)},workspaceBySession:new WeakMap(),workspaceFor:value=>({platformId:platform,workspaceId:platform+'-qa'}),bootstrap:{prepare(value,r){if(invalid)throw Error('fixture preload missing');assert.equal(value,prefs);assert.equal(r,params);calls.push(['prepare',value])},installSession(value,url){assert.equal(value,session);calls.push(['installSession',url])}}});
 // The splice attached the handler behind a guard that turns a validation throw into an outer-event block.
 const run=(...args)=>{try{return handler(...args)}catch(error){errors.push('WhatsApp preload validation failed: '+error.message);event.preventDefault()}};
 return{calls,errors,prefs,event,params,session,run:()=>run(event,prefs,params)};
}
test('production WhatsApp attach handler validates outer webPreferences before configuring its session',()=>{const x=setup();x.run();assert.equal(x.event.blocked,false,x.errors.join('\n'));assert.equal(x.errors.length,0);assert.deepEqual(x.calls.slice(0,3).map(x=>x[0]),['prepare','installSession','preconnect']);assert.equal(x.calls.filter(x=>x[0]==='prepare').length,1);assert.equal(x.prefs.sandbox,true);assert.equal(x.prefs.contextIsolation,true);assert.equal(x.prefs.nodeIntegration,false);assert(x.prefs.preload.endsWith('caisheng-webview-preload.js'));assert(x.calls.some(x=>x[0]==='userAgent'&&x[1].includes('Chrome/140')))});
test('production Telegram attach path stays separate from WhatsApp bootstrap',()=>{const x=setup('telegram');x.run();assert.equal(x.event.blocked,false);assert.equal(x.calls.length,0);assert.equal(x.prefs.sandbox,true)});

test('preload validation failure uses the outer event without a second TDZ',()=>{const x=setup('whatsapp',true);assert.doesNotThrow(()=>x.run());assert.equal(x.event.blocked,true);assert.equal(x.errors.length,1);assert(x.errors[0].includes('fixture preload missing'));assert.equal(x.calls.length,0)});
