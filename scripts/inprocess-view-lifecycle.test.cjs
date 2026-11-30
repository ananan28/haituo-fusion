'use strict';
/*
Retargeted from scripts/legacy/inprocess-view-lifecycle.test.cjs. The preamble sliced the splice's
`register(workspaceId, view) { const contentsId=` .. `\n        dispose(` region out of bundles/main.js and
vm-executed it over a bare `{views,sender,configs,syncData}` context. That registry is now
src/app/js/haituo-child-routes.js → installMain(ctx).state.bridge, so the REAL ported code executes; only the
preamble changed. The assertions and failure messages are untouched.

Re-expressed through the new API (no splice-only text): the old slice closed over the splice's module scope;
installMain closes over the same five maps plus a logger, so setup() builds a ctx whose settings/electron stubs
are inert for this region — register()/dispose() never read config or spawn anything. dispose() additionally
detaches from the main window and rejects in-flight invokes, which the parked suite never exercised because its
slice stopped before that body; both paths are guarded (mainWindow() returns null, pending map is empty).

The sender map is not part of installMain's returned state (`state` carries children/views/readyAccounts/
captchaPending/configs/syncData/bridge/waBootstrap/attachHandler/settingsForwarding), but the ported registerView
deletes from it on destroy (haituo-child-routes.js:617) — so the test recovers the same live Map object through
the bridge accessor that reads it, `configFor(event) -> configs.get(sender.get(event.sender.id))`
(haituo-child-routes.js:559): a registration leaves the id mapped to the workspace name, an eviction answers
undefined. That is the only observable the splice gave for that map, so nothing here invents one.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {install,warnOnEmptyView}=require('../src/app/js/haituo-child-routes.js');
function setup(){
  const routes=[];
  const lines=[];
  const result=install({
    profile:'signal-main',
    electron:{app:new EventEmitter(),ipcMain:{handle(){},on(){},removeHandler(){}},session:{fromPartition:()=>({})},webContents:{getAllWebContents:()=>[]},shell:{openExternal:async()=>{}}},
    settings:{read:()=>({}),snapshot:()=>({}),apply:()=>({ok:true}),redact:value=>value,hooks:{}},
    mainWindow:()=>null,
    windows:[],
    log:{info:m=>lines.push(['info',String(m)]),warn:m=>lines.push(['warn',String(m)]),error:m=>lines.push(['error',String(m)])},
    bridge:{addRoute:(name,fn)=>{routes.push(name);return true}},
  });
  const {bridge}=result.state;
  // senderIdMapped(id) is true while the sender map still routes that webContents id to a workspace.
  const senderIdMapped=id=>bridge.configFor({sender:{id}})!==undefined;
  return{...result.state,routes,senderIdMapped,lines};
}
test('actual view registration can clean up after Electron destroys the webContents getter',()=>{const x=setup(),contents=new EventEmitter;contents.id=42;const view={webContents:contents};x.bridge.register('profile',view);x.configs.set('profile',{});view.webContents=undefined;assert.doesNotThrow(()=>contents.emit('destroyed'));assert.equal(x.views.size,0);assert.equal(x.senderIdMapped(42),false,'the destroyed contents id must no longer route to a workspace');assert.equal(x.configs.size,0)});
test('old view destruction does not delete a replacement profile view or its config',()=>{const x=setup(),old=new EventEmitter,newer=new EventEmitter;old.id=1;newer.id=2;const first={webContents:old},second={webContents:newer};x.bridge.register('profile',first);x.bridge.register('profile',second);const config={profile:'new'};x.configs.set('profile',config);first.webContents=undefined;old.emit('destroyed');assert.equal(x.views.get('profile'),second);assert.equal(x.configs.get('profile'),config);assert.equal(x.senderIdMapped(2),true,'the replacement view keeps its sender route');assert.equal(x.senderIdMapped(1),false,'the destroyed view loses its sender route')});

/* Two regions the splice-era suite never reached, both measured in run 46488161005 (Windows) instead of guessed:
 *   1. stopEmbeddedProfile's grace period. The child answers haituo-bridge-stop with its own app.quit(), and the
 *      core then waits out maybeRequestCloseConfirmation before the window closes: 18:53:11 stop request, 18:53:10.7
 *      `Updating BrowserWindow config` … `quit event` 18:53:19.977 in that process' main.log — about nine seconds.
 *      The parent's 6s window expired first, taskkill'd a backend that was inside
 *      `[background] shutdown: closing the database`, and answered `false` for a stop that had succeeded.
 *   2. warnOnEmptyView, the 25s "this pane never booted" watchdog, which threw
 *      `TypeError: Cannot read properties of undefined (reading 'isDestroyed')` because it chained the method and
 *      not the receiver, and put a level-50 Unhandled Error in the middle of the CHILD-PROFILE-STOP window.
 * The clock is held rather than slept on: the whole question is how long the parent is willing to wait, so the
 * suite schedules the fallback itself and asserts the window the product actually asked for.
 */
function fakeChild(){
  const child=new EventEmitter;
  Object.assign(child,{pid:-1,connected:true,exitCode:null,killed:false,killCalls:0,sent:[],kill(){child.killed=true;child.killCalls+=1;return true},send(payload){child.sent.push(payload)}});
  return child;
}
// The grace period is the entire question, so the suite holds the clock instead of sleeping on it: every timer the
// product schedules while `run` executes is captured with its delay and its cleared flag, and the real globals are
// back in place before the next test starts.
async function withHeldClock(run){
  const held=[];
  const real={setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout};
  globalThis.setTimeout=(fn,ms)=>{const item={fn,ms,cancelled:false};held.push(item);return item};
  globalThis.clearTimeout=item=>{if(item)item.cancelled=true};
  try{await run(held)}finally{globalThis.setTimeout=real.setTimeout;globalThis.clearTimeout=real.clearTimeout}
}

test('a backend that takes the measured nine seconds to quit is still reported as a graceful stop',async()=>{
  const x=setup(),child=fakeChild();
  await withHeldClock(async held=>{
    const promise=x.stopEmbeddedProfile('signal-a',child);
    assert.deepEqual(child.sent.map(m=>m.type),['haituo-bridge-stop'],'the parent asks the backend to stop before it starts waiting');
    assert.equal(held.length,1,'exactly one fallback timer: the stop is bounded, it does not wait forever');
    assert.ok(held[0].ms>=9000,`the grace period has to outlast the shutdown the real app performs (8.9s from the stop request to the quit event). At ${held[0].ms}ms the parent kills a backend that is already closing its own database: the stop reads as broken and a half-written sqlcipher journal is left behind`);
    assert.equal(x.gracefulStopMs,held[0].ms,'the window this suite pins is the window the product schedules, not a copy of it');
    assert.equal(child.killed,false,'nothing is killed while the grace period is still open');
    child.emit('exit',0,null);
    assert.equal(await promise,true,'a backend that exits on its own must answer true');
    assert.equal(held[0].cancelled,true,'the fallback is cleared once the process is gone, so a late timer cannot kill a reused pid');
    assert.ok(x.lines.some(([level,line])=>level==='info'&&/exited \(signal-a\) \d+ms after its stop request/.test(line)),'how long the child took is written to the log, so a slower shutdown is visible instead of silently becoming a kill: '+JSON.stringify(x.lines));
  });
});

test('a backend that never exits is terminated, and the stop answers false instead of pretending',async()=>{
  const x=setup(),child=fakeChild();
  await withHeldClock(async held=>{
    const promise=x.stopEmbeddedProfile('signal-b',child);
    held[0].fn();
    assert.equal(await promise,false,'a hard-killed backend is not a graceful stop');
    assert.equal(child.killCalls,1,'the fallback terminates the child process');
    const warn=x.lines.find(([level])=>level==='warn');
    assert.ok(warn&&/graceful shutdown timed out \(signal-b\) after \d+ms/.test(warn[1]),'the log states how long the parent actually waited: '+JSON.stringify(x.lines));
  });
});

test('the same stop request joins the stop already in flight instead of arming a second kill',async()=>{
  const x=setup(),child=fakeChild();
  await withHeldClock(async held=>{
    const promise=x.stopEmbeddedProfile('signal-c',child);
    const again=x.stopEmbeddedProfile('signal-c',child);
    assert.equal(again,promise,'a second caller waits on the stop that is already running');
    assert.equal(held.length,1,'and does not arm a second fallback timer');
    assert.equal(child.sent.length,1,'the backend is asked to stop once');
    child.emit('exit',0,null);
    assert.equal(await again,true);
  });
});

test('the empty-pane watchdog survives a pane Electron has already released',()=>{
  const fired=[],lines=[];
  const handle=warnOnEmptyView({webContents:undefined},'signal-a',{warn:m=>lines.push(String(m))},{setTimeout:(fn,ms)=>{fired.push({fn,ms});return{}}});
  assert.equal(fired.length,1,'the watchdog is armed');
  assert.equal(fired[0].ms,25000,'extracting the watchdog did not move its 25s window');
  assert.doesNotThrow(()=>fired[0].fn(),"run 46488161005 threw here: TypeError: Cannot read properties of undefined (reading 'isDestroyed') — the method was optional-chained, the receiver was not");
  assert.deepEqual(lines,[],'a pane that no longer exists is not a pane that failed to boot');
  assert.equal(handle.unref,undefined,'and the timer object is used through ?. so a clock without unref cannot break it');
});

test('and still says so when a live pane never loads a page',()=>{
  const fired=[],lines=[];
  warnOnEmptyView({webContents:{isDestroyed:()=>false,getURL:()=>''}},'signal-b',{warn:m=>lines.push(String(m))},{setTimeout:fn=>{fired.push(fn);return{unref(){}}}});
  fired[0]();
  assert.equal(lines.length,1,'the watchdog keeps its warning for the case it exists for');
  assert.match(lines[0],/signal-b/u,'the account is named, not just the symptom');
  assert.match(lines[0],/never announced its own SQL/u);
});
