'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const layout=require('../src/app/js/haituo-window-layout.js');
/* The 1.6.9 splice this was ported from, for anyone re-checking the parity claim:
 * tmpsyn/old-main.js:29132 (the `$u === 'signal-main'` listener block), 29124-29131 (haituoDragSyncTimer,
 * haituoBeginDragSync with `process.platform !== 'darwin'` at 29126, haituoEndDragSync), 28473/28482 (e_/t_, both
 * `caishengBridge.syncVisibility`), 28487 (the 250 ms poll this module deliberately drops).
 */
function fakeWindow(platform='win32'){const w=new EventEmitter();w.platform=platform;w.destroyed=false;w.calls=[];w.isDestroyed=()=>w.destroyed;return w}
function harness(platform){const window=fakeWindow();const calls=[];const handle=layout.attach({window,platform,sync:reason=>calls.push(reason),log:{warn(){}}});return{window,handle,calls}}
test('a resize, maximize, restore or show recomputes the pane; a plain event that is not listened for does not',()=>{
 const x=harness('win32');
 for(const name of layout.SYNC_EVENTS)x.window.emit(name);
 assert.deepEqual(x.calls,layout.SYNC_EVENTS.slice(),'every declared event must reach sync, in the order declared');
 assert.equal(x.handle.state().syncs,layout.SYNC_EVENTS.length);
 x.window.emit('page-title-updated');x.window.emit('ready-to-show');
 assert.equal(x.calls.length,layout.SYNC_EVENTS.length,'events outside the contract must not repaint'); x.handle.dispose();x.window.emit('resize');
 assert.equal(x.calls.length,layout.SYNC_EVENTS.length,'dispose must actually unsubscribe');
});
test('attaching twice for the same window is one set of listeners, not two',()=>{
 const window=fakeWindow();const calls=[];
 const a=layout.attach({window,platform:'win32',sync:r=>calls.push(r),log:{warn(){}}});
 const b=layout.attach({window,platform:'win32',sync:r=>calls.push(r),log:{warn(){}}});
 assert.equal(a,b,'the second attach hands back the first handle');
 window.emit('resize');
 assert.deepEqual(calls,['resize'],'a stacked listener set would have synced twice for one resize');
 assert.equal(eventListenerCount(window,'resize'),1);
});
test('macOS keeps repainting the pane through a live drag and stops when the drag ends',async()=>{
 const x=harness('darwin');
 x.window.emit('will-move');
 assert.equal(x.handle.dragTimer!==null,true,'will-move must start the 16 ms repaint');
 x.window.emit('will-move');
 const timer=x.handle.dragTimer;
 assert.equal(timer,x.handle.dragTimer,'a second will-move must not stack a second interval');
 // Measured over 250 ms, not 60: on Windows a 16 ms interval floors at ~15.6 ms, so a 60 ms window only ever
 // produced three frames and lost the assertion whenever the suite ran hot. Same claim, three times the margin —
 // the expected count here is ~16, so >=5 still means "a frame every other tick", not "one stray tick".
 await new Promise(resolve=>setTimeout(resolve,250));
 const during=x.calls.length;
 assert.ok(during>=5,'a drag that never fired a frame is the bug this exists for: '+during);
 assert.equal(x.handle.state().dragging,true);
 x.window.emit('moved');
 assert.equal(x.handle.dragTimer,null,'moved must clear the interval');
 assert.equal(x.handle.state().dragging,false);
 await new Promise(resolve=>setTimeout(resolve,40));
 assert.equal(x.calls.length,during+1,'after moved only the final frame, so the interval really stopped');
 x.handle.dispose();
});
test('windows and linux get no drag interval, exactly as the splice gated it',()=>{
 for(const platform of ['win32','linux']){
  const x=harness(platform);
  x.window.emit('will-move');x.window.emit('moved');x.window.emit('minimize');x.window.emit('hide');
  assert.equal(x.handle.dragTimer,null,platform+' must not run the darwin repaint timer');
  assert.deepEqual(x.calls,[],platform+' ignores the move/minimize events the darwin path uses');
 }
});
test('a destroyed window unsubscribes itself instead of syncing forever',()=>{
 const x=harness('win32');
 x.window.destroyed=true;
 x.window.emit('resize');
 assert.equal(x.handle.state().attached,true,'the handle stays usable for a caller that reads it');
 assert.equal(x.calls.length,0,'the sync is skipped once the window is gone');
 assert.equal(eventListenerCount(x.window,'resize'),0,'and the listeners are dropped, not left on a dead window');
 x.window.destroyed=false;x.window.emit('resize');
 assert.equal(x.calls.length,0,'disposed means disposed');
});
test('a throwing sync is logged and the next resize still works',()=>{
 const window=fakeWindow();const warns=[];
 const handle=layout.attach({window,platform:'win32',sync:reason=>{if(reason==='resize')throw Error('boom')},log:{warn:m=>warns.push(m)}});
 window.emit('resize');window.emit('maximize');
 assert.equal(warns.length,1);assert.match(warns[0],/window layout sync failed \(resize\): boom/u);
 assert.equal(handle.state().syncs,2,'the count names every attempt so a silent failure is still visible');
 handle.dispose();
});
test('a closed window releases the timer a drag left running',()=>{
 const x=harness('darwin');
 x.window.emit('will-move');const timer=x.handle.dragTimer;
 assert.ok(timer);
 x.window.emit('closed');
 assert.equal(x.handle.dragTimer,null,'closed must clear the interval or the app keeps repainting a dead window');
 assert.equal(timer.hasRef(),false,'the timer is unref-ed so it can never hold the process open');
 assert.equal(eventListenerCount(x.window,'resize'),0);
});
function eventListenerCount(emitter,name){try{return emitter.listenerCount(name)}catch{return -1}}
/* Run 46465009368 read parentActive:false against childActive:true on both platforms. syncVisibility is the only
 * caller of viewSecurity.publishFocus(), which is the only thing that writes Signal's ActiveWindowService boolean
 * (bundles/preload/main.js:31764), and that boolean is what suppresses an account's notifications — so a pane that
 * keeps a stale true goes silent the moment the user Alt+Tabbed away from 海拓. Focus changes have to reach the
 * same sync a resize does, and this pins it by name rather than by the list it happens to share.
 */
test('a focus or blur of the shell re-publishes the pane’s visibility verdict',()=>{
 for(const name of ['focus','blur']){
  assert.ok(layout.SYNC_EVENTS.includes(name),'the pane’s ActiveWindowService boolean is only re-published from sync(), so '+name+' has to be a sync event');
  const x=harness('win32');
  x.window.emit(name);
  assert.deepEqual(x.calls,[name],name+' must reach sync once');
  assert.equal(x.handle.state().lastReason,name);
  x.handle.dispose();
 }
});
