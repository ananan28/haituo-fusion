'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createRegistry,serve,install}=require('../src/app/js/haituo-signal-media.js');
function pair(){const parent=new EventEmitter,backend=new EventEmitter;parent.connected=backend.connected=true;parent.send=(message,done)=>{queueMicrotask(()=>{backend.emit('message',structuredClone(message));done?.()})};backend.send=(message,done)=>{queueMicrotask(()=>{parent.emit('message',structuredClone(message));done?.()})};return{parent,backend}}
function fixture(handlers){const {parent,backend}=pair(),registered=new Map,server=serve(backend,new Map(Object.entries(handlers))),bridge=install({protocol:{handle:(s,h)=>registered.set(s,h),unhandle:s=>registered.delete(s)}},parent);return{parent,backend,registered,close(){bridge.dispose();server.close()}}}
test('attachment response streams exact bytes, MIME, range and encrypted URL to its own backend',async()=>{let received;const bytes=Buffer.alloc(1024*1024+3,127),x=fixture({attachment:request=>{received=request;return new Response(bytes,{status:206,headers:{'content-type':'image/jpeg','content-range':'bytes 10-100/*'}})}});try{const response=await x.registered.get('attachment')(new Request('attachment://v2/picture?key=secret&disposition=draft&size=100',{headers:{Range:'bytes=10-'}}));assert.equal(response.status,206);assert.equal(response.headers.get('content-type'),'image/jpeg');assert.equal(received.headers.get('range'),'bytes=10-');assert.equal(new URL(received.url).searchParams.get('key'),'secret');assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes)}finally{x.close()}});
test('same resource URL in two account partitions cannot cross backend stores',async()=>{const a=fixture({attachment:()=>new Response('account-a')}),b=fixture({attachment:()=>new Response('account-b')});try{for(const [x,value] of [[a,'account-a'],[b,'account-b']])assert.equal(await(await x.registered.get('attachment')(new Request('attachment://v1/same'))).text(),value)}finally{a.close();b.close()}});
test('fonts and emoji use the registered account handlers, preserving failures',async()=>{const x=fixture({asset:()=>new Response('font'),emoji:()=>new Response('missing',{status:404})});try{assert.equal(await(await x.registered.get('asset')(new Request('asset:///font'))).text(),'font');const r=await x.registered.get('emoji')(new Request('emoji:///?emoji=smile'));assert.equal(r.status,404);assert.equal(await r.text(),'missing')}finally{x.close()}});
test('cancellation closes backend stream; disconnect rejects an active read',async()=>{let cancelled=false;const x=fixture({attachment:()=>new Response(new ReadableStream({pull(){},cancel(){cancelled=true}}))});try{const r=await x.registered.get('attachment')(new Request('attachment://v1/test'));await r.body.cancel();await new Promise(resolve=>setImmediate(resolve));assert.equal(cancelled,true);const r2=await x.registered.get('attachment')(new Request('attachment://v1/test'));const pending=r2.arrayBuffer();x.parent.emit('disconnect');await assert.rejects(pending,/unavailable/)}finally{x.close()}});
test('registry retains official handlers without replacing their file/decryption logic',()=>{const x=createRegistry(),calls=[],handler=()=>{};x.handle({handle:(...args)=>calls.push(args)},'attachment',handler);assert.equal(x.handlers.get('attachment'),handler);assert.deepEqual(calls,[['attachment',handler]]);assert.throws(()=>x.handle({},'https',handler),/Unsupported/)});

const draft='attachment://v2/?disposition=draft';
const put=(body,signal)=>new Request(draft,{method:'PUT',body,duplex:'half',signal});
test('simultaneous v2 drafts keep exact bytes within each partition and bound IPC frames',async()=>{
 const sizes=[1024*1024+91,100005];
 await Promise.all(sizes.map(async(size,i)=>{
  const bytes=Buffer.alloc(size,33+i);let frames=0;
  const x=fixture({attachment:async req=>{
   assert.equal(req.method,'PUT');assert.equal(req.url,draft);
   assert.deepEqual(Buffer.from(await req.arrayBuffer()),bytes);
   return Response.json({len:size});
  }});
  x.backend.on('message',m=>{if(m.op==='upload'){assert(m.data.length<=65536);frames++}});
  try{
   const res=await x.registered.get('attachment')(put(bytes));
   assert.equal((await res.json()).len,size);assert(frames>=Math.ceil(size/65536));
  }finally{x.close()}
 }));
});
test('abort stops both ends and non-attachment protocols cannot write',async()=>{
 let cancel=false,aborted=false;
 const x=fixture({attachment:async req=>{
  req.signal.addEventListener('abort',()=>{aborted=true});
  return new Response(await req.arrayBuffer());
 }});
 try{
  for(const url of ['emoji:///','asset:///','attachment://v1/','attachment://v2/existing']){
   await assert.rejects(x.registered.get(new URL(url).protocol.slice(0,-1))(new Request(url,{method:'PUT',body:'x'})));
  }
  const c=new AbortController();
  const task=x.registered.get('attachment')(put(new ReadableStream({cancel(){cancel=true}}),c.signal));
  await new Promise(r=>setImmediate(r));c.abort();await assert.rejects(task);
  await new Promise(r=>setImmediate(r));assert(cancel&&aborted);
 }finally{x.close()}
});
test('upload read failure propagates and another draft still works',async()=>{
 const x=fixture({attachment:async req=>new Response(await req.text())});
 try{
  const handler=x.registered.get('attachment');
  await assert.rejects(handler(put(new ReadableStream({pull(){throw Error('read failure')}}))));
  assert.equal(await (await handler(put('ok'))).text(),'ok');
 }finally{x.close()}
});

const fs=require('node:fs'),vm=require('node:vm');
const renderer=require('node:path').join(__dirname,'../.build/core-port/candidate/bundles/preload/main.js');
test('Signal incoming download cleans the partial file before updating the bubble',{skip:!fs.existsSync(renderer)},async()=>{
 const source=fs.readFileSync(renderer,'utf8');
 const part=(left,right)=>{const i=source.indexOf(left),j=source.indexOf(right,i);assert(i>0&&j>i);return source.slice(i,j)};
 const removed=[],updates=[];
 const x=fixture({attachment:req=>{
  assert.equal(req.method,'DELETE');removed.push(req.url);return new Response(null,{status:204});
 }});
 try{
  const env={URL,fetch:(url,opts)=>x.registered.get('attachment')(new Request(url,opts)),
   VMt:()=>'',Gs:()=>false,a:{qn:()=>false,fr:()=>false},window:{reduxStore:{getState:()=>({lightbox:{}})}},
   RP:async(id,data)=>updates.push(data),JMt:fn=>fn,AA:{Default:1},$h:async()=>null,
   qMt:(o,keys)=>Object.fromEntries(Object.entries(o).filter(([k])=>!keys.includes(k))),
   JNt:()=>true};
  const remove=vm.runInNewContext('('+part('lg=e=>async t=>{let n=new URL(`attachment://v2/`)', ',Lme=lg(').slice(3)+')',env);
  const run=vm.runInNewContext('('+part('async function UMt(','async function WMt(')+')',env);
  const file='e'.repeat(64);
  const dependencies={downloadAttachment:async()=>({path:'image',pending:false}),processNewAttachment:async a=>a,deleteDownloadFile:remove('download')};
  await run({job:{messageId:'one',attachmentType:'attachment',attachment:{downloadPath:file,size:476*1024}},dependencies,abortSignal:new AbortController().signal});
  assert.deepEqual(removed,['attachment://v2/'+file+'?disposition=download']);
  await remove('draft')('ee'+String.fromCharCode(92)+file);
  assert.equal(removed[1],'attachment://v2/ee/'+file+'?disposition=draft');
  assert.equal(updates.length,2);assert.equal(updates[0].pending,true);
  assert.equal(updates[1].path,'image');assert.equal(updates[1].downloadPath,undefined);
 }finally{x.close()}
});
test('cleanup is scoped to the current backend and generated media names',async()=>{
 const removed=[];
 const one=fixture({attachment:r=>{removed.push(r.url);return new Response(null,{status:204})}});
 const two=fixture({attachment:()=>{throw Error('wrong account')}});
 try{
  const name='a'.repeat(64);
  const clean=path=>one.registered.get('attachment')(new Request('attachment://v2/'+path,{method:'DELETE'}));
  for(const path of ['?disposition=download','settings.json?disposition=download',name+'?disposition=avatarData',name+'?disposition=download&disposition=attachment','ab/'+name+'?disposition=attachment']){
   await assert.rejects(clean(path));
  }
  assert.equal((await clean('aa/'+name+'?disposition=attachment')).status,204);
  for(const kind of ['draft','temporary','avatarData','sticker']){
   assert.equal((await clean('aa/'+name+'?disposition='+kind)).status,204);
   await assert.rejects(clean('ff/'+name+'?disposition='+kind));
   await assert.rejects(clean('aa/'+name+'?disposition='+kind+'&extra=1'));
  }
  assert.equal(removed.length,5);
 }finally{one.close();two.close()}
});
