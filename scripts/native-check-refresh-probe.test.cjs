'use strict';
/*
The CHILD-PROFILE-REFRESH probe, driven from the packaged harness's own bytes.

This is the check that decides whether a refreshed embedded pane came back on its own isolated partition, and until
run 46465009368 it had never completed on macOS: it died with a bare `Error: CDP timeout Runtime.enable` while
another page in the same target list was perfectly readable. attach() gives every CDP call 7000ms, and a page that
is mid-reload answers nothing for a while, so one silent target aborted a loop that was supposed to have 30 seconds.

The repair must not become "ignore the timeout". So this suite drives the real block with a fake CDP and pins all
three outcomes: a silent target is skipped when another page answers; when nothing answers, the failure still
happens and says which pages stayed silent and whether they were still listed at the deadline; and a page that
answers with the wrong partition is still refused.

The block is sliced out of scripts/inprocess-native-check.cjs rather than copied, so the harness cannot change its
probe without this file going red.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const harness=path.join(__dirname,'..','scripts','inprocess-native-check.cjs');
const source=fs.readFileSync(harness,'utf8');

const marker="await check('CHILD-PROFILE-REFRESH',";
const at=source.indexOf(marker);
assert.ok(at>=0,'scripts/inprocess-native-check.cjs no longer runs CHILD-PROFILE-REFRESH — retarget this suite, do not delete it');
const arrowAt=source.indexOf('async()=>{',at);
let depth=0,opened=false,body=-1;
for(let i=source.indexOf('{',arrowAt);i<source.length;i+=1){
 const ch=source[i];
 if(ch==='{'){depth+=1;opened=true}
 else if(ch==='}'){depth-=1;if(opened&&depth===0){body=i+1;break}}
}
assert.ok(body>arrowAt,'the CHILD-PROFILE-REFRESH block is unbalanced');
const block=source.slice(arrowAt,body);

const OLD='ws://127.0.0.1:19342/devtools/page/OLD';
function page(id,url='app://app/background.html'){return {type:'page',url,webSocketDebuggerUrl:`ws://127.0.0.1:19342/devtools/page/${id}`}}

function run({targets,behaviours,vanish,expectRefresh=true,refreshError=false}){
 const state={list:[page('OLD')],clock:0,calls:[],closes:[]};
 // One fake tick per pause(250): the loop's own deadline arithmetic is what is under test, and 30 real seconds per
 // case would make this suite slower than the CI step it guards.
 const next=()=>{state.clock+=250;if(vanish&&state.clock>=vanish.at)state.list=state.list.filter(entry=>!entry.webSocketDebuggerUrl.endsWith('/'+vanish.id));return Promise.resolve()};
 const fetchStub=()=>Promise.resolve({json:async()=>state.list.slice()});
 const bridgeCall=(name,payload)=>{state.calls.push([name,payload]);if(expectRefresh)state.list=targets.slice();return Promise.resolve(refreshError?{ok:false,error:'no such profile'}:{ok:true})};
 const attach=async target=>{
  const behaviour=behaviours[String(target.webSocketDebuggerUrl).split('/').pop()];
  if(!behaviour)throw Error('no fixture behaviour for target '+String(target).slice(-8));
  let closed=false;
  return {ws:{close(){closed=true;state.closes.push(String(target.webSocketDebuggerUrl).split('/').pop())}},contexts:new Set([1]),
   async call(method){
    if(closed)throw Error('websocket closed');
    if(method==='Runtime.enable'){
     if(behaviour.silent)throw Error('CDP timeout '+method);
     return {};
    }
    if(method==='Runtime.evaluate')return {result:{value:behaviour.identity}};
    throw Error('unexpected CDP method '+method);
   }};
 };
 const DateStub={now:()=>state.clock};
 const build=new Function('fetch','bridgeCall','attach','pause','Date',`return (${block})()`);
 return {promise:build(fetchStub,bridgeCall,attach,next,DateStub),state};
}

const GOOD={child:true,loading:false,proof:'session-identity',partition:'persist:haituo-signal-ci-inprocess',storage:'/x/signal-ci-inprocess',askedFor:'persist:haituo-signal-ci-inprocess',hasToken:true,haituo:'object'};

test('a page that is mid-reload is skipped, and the refreshed pane that answers ends the check',async()=>{
 const {promise,state}=run({targets:[page('OLD'),page('SILENT'),page('GOOD')],behaviours:{SILENT:{silent:true},GOOD:{identity:GOOD}}});
 const result=await promise;
 assert.equal(result.restarted,true);
 assert.ok(result.partition.includes('signal-ci-inprocess'),'the answer must carry the isolated partition, which is what the check exists to prove');
 assert.deepEqual(state.calls.map(call=>call[0]),['refresh-signal-profile'],'the probe asks the product to refresh, it does not reload a page itself');
 assert.deepEqual([...new Set(state.closes)].sort(),['GOOD','SILENT'],'every attached websocket is closed, including the one that timed out — a leaked socket is how the next check finds no target');
 assert.equal(state.list.length,3,'the stale pre-refresh page is left alone');
});

test('a new page that reports it is not this account does not satisfy the check',async()=>{
 // behaviours has no entry for OLD on purpose: if the block probed it, attach() would throw and the check would
 // fail instead of returning, which is the assertion.
 const {promise}=run({targets:[page('OLD'),page('GOOD')],behaviours:{GOOD:{identity:{...GOOD,child:false}}}});
 const error=await promise.then(()=>null,e=>e);
 assert.match(String(error.message),/New pages seen/u,'a page that reports it is not this account must not count as the refreshed pane');
 assert.match(String(error.message),/child":false/u);
});

test('when nothing answers the check still fails, and names the silent pages and whether they survived',async()=>{
 const {promise,state}=run({targets:[page('OLD'),page('SILENT')],behaviours:{SILENT:{silent:true}}});
 const error=await promise.then(()=>null,e=>e);
 assert.ok(error,'a refresh that produced no readable pane is a product failure, not a timeout to tolerate');
 const message=String(error.message);
 assert.match(message,/Refreshed embedded renderer did not initialize/u);
 assert.match(message,/pages that never answered CDP/u,'the sentence has to say the pages stayed silent, so it is not read as "no new page"');
 assert.match(message,/stillListed":true/u,'and that the silent page was still in the target list at the deadline — a renderer that boots but never answers CDP is exactly what a mac build must surface');
 assert.match(message,/hits":\d{2,}/u,'the retry count is printed, so one 7s timeout is distinguishable from 30s of silence');
 assert.ok(state.clock>=30_000&&state.clock<=31_000,'the loop keeps polling to its deadline instead of giving up on the first timeout (measured in fake 250ms ticks): '+state.clock);
 assert.deepEqual([...new Set(state.closes)],['SILENT']);
});

test('a silent target that the refresh retired is reported as retired, not as a live frozen pane',async()=>{
 const {promise}=run({targets:[page('OLD'),page('GONE')],behaviours:{GONE:{silent:true}},vanish:{id:'GONE',at:5000}});
 const error=await promise.then(()=>null,e=>e);
 assert.match(String(error.message),/stillListed":false/u,'the final /json/list pass has to re-read the list, so a target that vanished is not blamed as a frozen renderer');
});

test('a pane that answers on the wrong partition is still refused',async()=>{
 const {promise}=run({targets:[page('OLD'),page('WRONG')],behaviours:{WRONG:{identity:{...GOOD,partition:'persist:haituo-signal-other'}}}});
 const error=await promise.then(()=>null,e=>e);
 assert.ok(error,'a shared partition is the bug this whole chain exists to catch');
 assert.match(String(error.message),/New pages seen/u,'and the message quotes what the pane reported');
 assert.match(String(error.message),/persist:haituo-signal-other/u);
});

test('a pane still showing the loading screen is not counted as initialized',async()=>{
 const {promise}=run({targets:[page('OLD'),page('LOADING')],behaviours:{LOADING:{identity:{...GOOD,loading:true}}}});
 const error=await promise.then(()=>null,e=>e);
 assert.ok(error,'document.querySelector(".app-loading-screen") is the difference between a reloaded pane and a blank one');
 assert.match(String(error.message),/loading":true/u);
});

test('the refresh call itself failing never reaches the probe loop',async()=>{
 const {promise,state}=run({targets:[page('OLD'),page('GOOD')],behaviours:{GOOD:{identity:GOOD}},refreshError:true,expectRefresh:false});
 const error=await promise.then(()=>null,e=>e);
 assert.match(String(error.message),/Embedded profile refresh failed/u);
 assert.equal(state.list.length,1,'no new page was created, so the loop must not have run at all');
 assert.deepEqual(state.closes,[],'and nothing was attached to');
});
