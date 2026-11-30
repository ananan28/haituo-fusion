'use strict';
/*
scripts/cdp-read.cjs is the only place the packaged-app harnesses are allowed to reach Chromium's DevTools HTTP
endpoint, and this suite is the reason: run 46482457764's macOS job was killed by its own 220s budget inside
"Frozen Signal profile/startup regression" and printed nothing after INPROCESS_CHECK_START CHILD-PROFILE-REFRESH.
`fetch` has no default timeout, so a /json/list read against a busy main thread — the thread that serves it — never
returns, no deadline in the harness can interrupt it, and the run leaves no report, no audit file and no stack.

Two things are pinned here. The first is the helper's own contract: a read must carry a signal, and a read that does
not answer must come back as {ok:false} that the caller can count, never as an exception and never as a hang. The
second is a repository-wide scan, because the fix is worthless if the next harness writes `fetch('/json/list')`
again: an unbounded listing read anywhere in scripts/ is a step that can die silently.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {cdpList,pageTargets,waitForPageTarget}=require('../scripts/cdp-read.cjs');

function withFetch(stub,body){const real=globalThis.fetch;globalThis.fetch=stub;return Promise.resolve().then(body).finally(()=>{globalThis.fetch=real})}
const response=(rows)=>Promise.resolve({json:async()=>rows});
const page=(url='app://app/background.html')=>({type:'page',url,webSocketDebuggerUrl:'ws://127.0.0.1:19342/devtools/page/ONE'});

test('a listing read carries a timeout of its own, which is the whole point of the helper',async()=>{
 let seen=null;
 await withFetch((url,options)=>{seen={url,options};return response([page()])},async()=>{
  const read=await cdpList(19342,1234);
  assert.equal(read.ok,true,'a healthy endpoint is still {ok:true, rows}');
  assert.equal(read.rows.length,1);
  assert.equal(String(seen.url),'http://127.0.0.1:19342/json/list','the harness asks for a listing, not for a page');
  assert.ok(seen.options&&seen.options.signal,'an /json/list fetch without a signal can hang the step past its budget');
  assert.ok(seen.options.signal instanceof AbortSignal,'the deadline has to be an AbortSignal, which is the only thing fetch actually honours');
  assert.equal(seen.options.signal.aborted,false,'and it is armed at call time, not already spent');
 });
});

test('an endpoint that stops answering comes back as a counted silent read, not as a throw',async()=>{
 await withFetch(()=>Promise.reject(Object.assign(Error('This operation was aborted'),{name:'TimeoutError'})),async()=>{
  const read=await cdpList(19343,5);
  assert.equal(read.ok,false,'a hung read is a finding, so it has to be reportable');
  assert.deepEqual(read.rows,[],and_no_rows());
  assert.match(read.error,/TimeoutError/u,'the failure names the timeout so it is not confused with an empty target list');
  assert.ok(typeof read.ms==='number'&&read.ms>=0,'and says how long it waited, which is what a budget overrun is made of');
 });
 function and_no_rows(){return 'no rows may be invented for an endpoint that answered nothing'}
});

test('an endpoint that answers with something that is not a list is reported, not crashed on',async()=>{
 await withFetch(()=>response({error:'not found'}),async()=>{
  const read=await cdpList(19342,500);
  assert.equal(read.ok,true);
  assert.deepEqual(read.rows,[],'a non-array body must not become one bogus target');
 });
 assert.deepEqual(pageTargets([page(),{type:'other',url:'app://app/background.html'},page('app://app/other.html')]).length,1,
  'the product filter is page + background.html: the other rows are the shell\'s own devtools noise');
 assert.deepEqual(pageTargets(null),[],and_pageTargets_empty());
 function and_pageTargets_empty(){return 'a caller that never read anything still gets an array, not a TypeError'}
});

test('waitForPageTarget spends its own deadline and returns what it measured when nothing answers',async()=>{
 const began=Date.now();let calls=0;
 const result=await withFetch(()=>{calls+=1;return Promise.reject(Object.assign(Error('socket hang up'),{name:'FetchError'}))},
  ()=>waitForPageTarget({ms:600,port:19342,perRead:50}));
 assert.equal(result.target,undefined,'no target may be reported when the endpoint never answered');
 assert.ok(result.last instanceof Error,'the caller gets a sentence it can print: '+String(result.last));
 assert.match(String(result.last),/did not answer/u,'and that sentence says the endpoint was silent, not that the app has no pages');
 assert.ok(result.silent>=1,'silent reads are counted: '+result.silent);
 assert.ok(calls>=1&&Date.now()-began<5000,'the wait ends on its own deadline instead of hanging: '+calls+' reads, '+(Date.now()-began)+'ms');
});

test('waitForPageTarget returns the first product page when the endpoint is healthy',async()=>{
 let calls=0;
 const result=await withFetch(()=>{calls+=1;return response([{type:'other',url:'chrome://x'},page()])},()=>waitForPageTarget({ms:2000,port:19342,perRead:500}));
 assert.equal(result.target.url,'app://app/background.html');
 assert.equal(calls,1,'a healthy endpoint is not polled: '+calls+' reads');
});

test('no harness reads /json/list without a deadline',()=>{
 const offenders=[],pollers=[];
 for(const name of fs.readdirSync(__dirname)){
  if(!/-check\.cjs$/.test(name))continue;
  const text=fs.readFileSync(path.join(__dirname,name),'utf8');
  if(!text.includes('/json/list'))continue;
  pollers.push(name);
  text.split('\n').forEach((line,index)=>{
   if(!line.includes('/json/list')||!/fetch\s*\(/.test(line))return;
   if(!line.includes('AbortSignal.timeout'))offenders.push(name+':'+(index+1)+' '+line.trim().slice(0,120));
  });
 }
 assert.ok(pollers.length>=5,'this gate is only real if it still finds the harnesses that poll DevTools: '+pollers.join(', '));
 assert.deepEqual(offenders,[],'a listing read with no timeout turns a stalled main thread into a step killed at its budget with no evidence: '+offenders.join(' | '));
});

test('every harness that reads the endpoint says what a silent read cost',()=>{
 /* Counting is the fix. A bounded read that is swallowed like the old `catch{}` was would produce the same
  * unhelpful "no pages" report, just sooner — so each harness has to carry the count into a failure sentence.
  */
 const named=[];
 for(const name of fs.readdirSync(__dirname)){
  if(!/-check\.cjs$/.test(name))continue;
  const text=fs.readFileSync(path.join(__dirname,name),'utf8');
  if(!text.includes("require('./cdp-read.cjs')"))continue;
  named.push(name);
  assert.match(text,/silent|did not answer|gave up|readFailures|probeFailures/u,name+' reads the endpoint through cdp-read.cjs but never reports a read that stayed silent');
 }
 assert.deepEqual(named.sort(),['inprocess-native-check.cjs','local-chat-chromium-check.cjs','macos-multi-signal-check.cjs','native-attachments-check.cjs','windows-multi-signal-check.cjs'].sort(),
  'the harness list this gate covers changed — add the new file to it, do not delete the assertion');
});
