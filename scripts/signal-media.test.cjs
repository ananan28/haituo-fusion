'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createRegistry,capture,serve,install}=require('../src/app/js/haituo-signal-media.js');
function pair(){const parent=new EventEmitter,backend=new EventEmitter;parent.connected=backend.connected=true;parent.send=(message,done)=>{queueMicrotask(()=>{backend.emit('message',structuredClone(message));done?.()})};backend.send=(message,done)=>{queueMicrotask(()=>{parent.emit('message',structuredClone(message));done?.()})};return{parent,backend}}
function fixture(handlers){const {parent,backend}=pair(),registered=new Map,server=serve(backend,new Map(Object.entries(handlers))),bridge=install({protocol:{handle:(s,h)=>registered.set(s,h),unhandle:s=>registered.delete(s)}},parent);return{parent,backend,registered,close(){bridge.dispose();server.close()}}}
test('attachment response streams exact bytes, MIME, range and encrypted URL to its own backend',async()=>{let received;const bytes=Buffer.alloc(1024*1024+3,127),x=fixture({attachment:request=>{received=request;return new Response(bytes,{status:206,headers:{'content-type':'image/jpeg','content-range':'bytes 10-100/*'}})}});try{const response=await x.registered.get('attachment')(new Request('attachment://v2/picture?key=secret&disposition=draft&size=100',{headers:{Range:'bytes=10-'}}));assert.equal(response.status,206);assert.equal(response.headers.get('content-type'),'image/jpeg');assert.equal(received.headers.get('range'),'bytes=10-');assert.equal(new URL(received.url).searchParams.get('key'),'secret');assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes)}finally{x.close()}});
test('same resource URL in two account partitions cannot cross backend stores',async()=>{const a=fixture({attachment:()=>new Response('account-a')}),b=fixture({attachment:()=>new Response('account-b')});try{for(const [x,value] of [[a,'account-a'],[b,'account-b']])assert.equal(await(await x.registered.get('attachment')(new Request('attachment://v1/same'))).text(),value)}finally{a.close();b.close()}});
test('fonts and emoji use the registered account handlers, preserving failures',async()=>{const x=fixture({asset:()=>new Response('font'),emoji:()=>new Response('missing',{status:404})});try{assert.equal(await(await x.registered.get('asset')(new Request('asset:///font'))).text(),'font');const r=await x.registered.get('emoji')(new Request('emoji:///?emoji=smile'));assert.equal(r.status,404);assert.equal(await r.text(),'missing')}finally{x.close()}});
test('cancellation closes backend stream; disconnect rejects an active read',async()=>{let cancelled=false;const x=fixture({attachment:()=>new Response(new ReadableStream({pull(){},cancel(){cancelled=true}}))});try{const r=await x.registered.get('attachment')(new Request('attachment://v1/test'));await r.body.cancel();await new Promise(resolve=>setImmediate(resolve));assert.equal(cancelled,true);const r2=await x.registered.get('attachment')(new Request('attachment://v1/test'));const pending=r2.arrayBuffer();x.parent.emit('disconnect');await assert.rejects(pending,/unavailable/)}finally{x.close()}});
test('registry retains official handlers without replacing their file/decryption logic',()=>{const x=createRegistry(),calls=[],handler=()=>{};x.handle({handle:(...args)=>calls.push(args)},'attachment',handler);assert.equal(x.handlers.get('attachment'),handler);assert.deepEqual(calls,[['attachment',handler]]);assert.throws(()=>x.handle({},'https',handler),/Unsupported/)});

/* The seam run 46458737146 proved was missing. Electron scopes a protocol registration to one session
 * (docs/api/protocol.md: "your custom protocol will not work if you just use electron.protocol.XXX"), so the
 * publisher's own `f.protocol.handle('attachment'|'asset'|'emoji')` in bundles/main.js never reaches an embedded
 * pane on persist:haituo-signal-<id>; install() is the pane-side half and serve() the backend half, joined by the
 * handler map. installChild() used to pass createRegistry().handlers — an empty Map — so every request answered
 * op:'error' and the page saw a bare `NetworkError: A network error occurred.`. These two tests pin both the fix
 * and the shape of the bug, and they drive capture() with a protocol object whose handle() is the real registration
 * sink, so a wrap that stopped reaching Electron cannot pass.
 */
test('capture records the publisher handlers and a pane is served by them, end to end',async()=>{
 const registered=new Map(),seen=[];
 const protocol={handle:(scheme,handler)=>{registered.set(scheme,handler);return true},isProtocolHandled:scheme=>registered.has(scheme)};
 const cap=capture(protocol,scheme=>seen.push(scheme));
 assert.equal(cap.patched,true,'capture must wrap protocol.handle: '+cap.error);
 // Exactly what the frozen bundle does, in its own order: emoji, asset, then attachment.
 protocol.handle('emoji',()=>new Response('core-emoji'));
 protocol.handle('asset',()=>new Response('core-asset'));
 protocol.handle('attachment',request=>new Response('core-attachment:'+new URL(request.url).pathname));
 assert.deepEqual(seen,['emoji','asset','attachment'],'the core registered and this module was told, in order');
 assert.equal(registered.size,3,'the wrap must not swallow the registration Electron was asked to make');
 const {parent,backend}=pair();
 serve(backend,cap.handlers);
 const pane=new Map();
 const bridge=install({protocol:{handle:(s,h)=>pane.set(s,h),unhandle:s=>pane.delete(s)}},parent);
 try{
  for(const [scheme,url,want] of [
   ['asset','asset:///fonts/signal-symbols/SignalSymbolsVariable.woff2','core-asset'],
   ['attachment','attachment://v1/haituo-media-ci.png?disposition=draft','core-attachment:/haituo-media-ci.png'],
   ['emoji','emoji:///?emoji=smile','core-emoji'],
  ]){
   const response=await pane.get(scheme)(new Request(url));
   assert.equal(await response.text(),want,'the pane must be answered by the core handler for '+scheme);
  }
 }finally{bridge.dispose()}
});

test('a scheme registered before the wrap exists is reported, not guessed; an empty map still serves nothing',async()=>{
 const registered=new Map([['asset',()=>{}],['attachment',()=>{}],['emoji',()=>{}]]);
 const late=capture({handle:(s,h)=>registered.set(s,h),isProtocolHandled:scheme=>registered.has(scheme)});
 assert.deepEqual(late.already.slice().sort(),['asset','attachment','emoji'],'capture must name what it cannot reach');
 assert.equal(late.handlers.size,0,'a handler this module never saw is not something it may invent');
 const {parent,backend}=pair();
 serve(backend,new Map());
 const pane=new Map();
 const bridge=install({protocol:{handle:(s,h)=>pane.set(s,h),unhandle:s=>pane.delete(s)}},parent);
 try{
  await assert.rejects(()=>pane.get('attachment')(new Request('attachment://v1/x')).then(r=>r.text()),/unavailable/u,
   'the bug shape: no handler means a rejected request, which is what the page reported as NetworkError');
 }finally{bridge.dispose()}
});
