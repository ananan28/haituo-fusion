'use strict';
/*
Gate for the re-assert in src/app/js/haituo-child-routes.js → installMain(ctx).bridge.syncVisibility.

Why the code exists (measured, not guessed): run 46477572027, Windows, step 12. The second account's pane reported
  declared:true (this process asked for it visible), widget:"shown" (Electron's own getVisible() agreed),
  bounds {0,126,784,419} (the rail's rectangle, not a stray full-window box), focusFlag:"true", focusActive:true,
  door:"function" (the injected layer was live) — and document.visibilityState stayed "hidden" for the whole 6 s the
  harness waited. macOS passes the same tab-away-and-back step, so the product's logic was right and the notification
  never ran: views::View::SetVisible returns early when the flag already says visible. The only repair from the
  embedding side is to drop the flag and set it again, which is what these tests pin — including the two ways that
  fix could have been worse than the bug (toggling every frame, and stealing the caret out of the account rail).

Run 46502219856 then measured that the toggle alone is not enough on Windows: every background pane was parked off the
  visible slot (overlap 0 everywhere), the toggle ran its three times, and the page still answered "hidden" while the
  screenshot the harness captured on failure showed the account fully painted. So the repair is now a ladder — flag
  toggle, then a 1px resize taken while hidden, then removeChildView/addChildView — and each rung writes its own name
  into the log and onto view.__haituoRepairTrail. That makes the next run an experiment with a readout instead of a
  retry loop: the sentence says which action the pane last needed, or that none of the three was enough.

Run 46529710946 said the ladder was not the answer either. Panes two to five were created hidden, and each one that
the rail later selected came back `widget:"shown"` on the right rectangle with `{"painted":0,"stopped":true,
"visibility":"hidden"}` — not one requestAnimationFrame callback in six seconds. A child window born invisible never
gets a surface, so no flag toggle, no resize and no re-attach can produce the notification they are all waiting for.
The first fix was to park a background pane off screen and leave it shown.

Run 46547422907 measured that the parking was the second half of the bug. The probe added to answer exactly this
question answered `{"painted":0,"stopped":true,"visibility":"hidden"}` for every one of the four never-shown panes
(`parked visible off screen says of itself`), and the pane the rail picked then stayed `page=background` through
`repair=flag > resize > re-attach(done)` with `widget=shown` on the rail rectangle: a child window drawn outside the
content box is not composited either, so the geometry move took away the surface it had been bought to protect. What
the code does now is the other lever Electron gives: the parked pane keeps the rail rectangle and goes to the bottom
of the child stack with its flag up, and the pane the rail picks is raised to the top of that stack before its flag
goes up. That also answers run 46494328177 honestly — the pane covering the reader was the one attached last — and
off-screen parking survives only as the fallback for a build with no content view to reorder.

Run 46552205155 says the stack was right and my own gate broke it. Every pane came back `born:"behind"` on the rail
rectangle, and `signal-ci-multi-1` — parked behind, hidden at its checkpoint, then raised by the rail — answered
`visibility:"visible"` with a 72,013-byte screenshot, which retires the born-hidden fear that the gate was built on.
The step still failed on `visibility`, and the witness says exactly why: parked panes three, four and five were
`declared:false widget:"shown"` on the rail rectangle with `overlap=3` over the picked pane, because their frame
reads came back `"unreadable"` and then `{"painted":0,…}` and an earlier revision of parkWarmPane took that as
proof that hiding was unsafe. A pane parked *under* the account on screen is meant to report zero frames — being
covered is the whole point — so the read is a log line now and never a condition on the hide, and the invariant the
gate violated is pinned directly: after any switch exactly one pane holds the rail rectangle visibly.

Everything here drives the real install(): no re-implementation of syncVisibility, no slicing its body out. The
views and the window are stubs because Electron's WebContentsView cannot exist outside Electron, and each stub only
answers what the module actually asks (setVisible/setBounds/getBounds and isDestroyed/send/getURL/focus/isFocused).
The content view keeps a real ordered child list, because the child stack is now the lever under test: a fake that
ignored the order could not fail these tests for the wrong answer.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),fs=require('node:fs'),path=require('node:path');
const {install,parkHiddenPane,parkWarmPane,stepAsidePane,stackPane,PANE_WARM_MS,repairPaneVisibility,applyPaneRepair,readPageVisibility,readPageFrameTruth,PANE_REPAIR_DELAYS,PANE_REPAIR_RUNGS}=require('../src/app/js/haituo-child-routes.js');
const IMMEDIATE=()=>new Promise(resolve=>setImmediate(resolve));

function fakeView(id){
  const contents={id,send(){},on(){},once(){},removeListener(){},focus(){contents.focusCalls+=1;contents.focused=true},isFocused:()=>contents.focused,isDestroyed:()=>contents.destroyed,
    // syncVisibility asks the url before it will touch the appearance helper; "" is "not loaded yet", which is the
    // honest state for a pane whose page is not part of this test, and it keeps applyNativeAppearance out of the way.
    getURL(){if(contents.destroyed)throw Error('Object has been destroyed');return ''},
    // What the repair loop reads. `visibility` is the page's own answer, and the call count is how often the main
    // process asked — a repair that never stops asking is the flicker this suite has to forbid.
    visibility:'visible',readCalls:0,frameCalls:0,painted:3,journal:[],
    executeJavaScript(script){contents.readCalls+=1;contents.lastScript=String(script);
      /* Two questions get asked of a pane, and the fake answers both honestly or the ladder's frame readout is a
       * fiction in here and a surprise in CI. The frame question is the one carrying requestAnimationFrame; a page
       * that is painted gives a count, and `visibility` is what the same page calls itself in the same breath. */
      if(String(script).includes('requestAnimationFrame')){contents.frameCalls+=1;
        if(contents.noFrames)contents.painted=0;
        return Promise.resolve({painted:contents.painted,visibility:contents.visibility,focus:contents.focused,journal:contents.journal.slice(-8)})}
      if(!String(script).includes('document.visibilityState'))throw Error('unexpected script');return contents.destroyed?Promise.reject(Error('gone')):Promise.resolve(contents.visibility)}};
  contents.focusCalls=0;contents.focused=false;contents.destroyed=false;
  const view={__haituoVisible:false,setVisibleCalls:[],setBoundsCalls:[],destroyedOnHide:false,visible:false,rect:{x:0,y:0,width:100,height:100},
    getBounds:()=>{if(view.contentGone)throw Error('no bounds');return view.rect},
    setBounds(bounds){view.setBoundsCalls.push(bounds);view.rect={...bounds}},
    setVisible(value){view.setVisibleCalls.push(value);if(value||!view.ignoreHide)view.visible=value;if(!value&&view.destroyedOnHide)contents.destroyed=true},
    getVisible:()=>!!view.visible,webContents:contents};
  return view;
}

function harness({focused=true,rootVisible=true,minimized=false,stackable=true}={}){
  const root=new EventEmitter();
  root.isVisible=()=>rootVisible;root.isMinimized=()=>minimized;root.isDestroyed=()=>false;root.isFocused=()=>focused;
  root.getContentBounds=()=>({x:0,y:0,width:900,height:600});
  /* The child stack, kept in the order Views keeps it: addChildView appends (which is topmost), an index inserts at
   * that position, and adding a view that is already contained moves it instead of copying it — the contract
   * docs/api/view.md gives for Electron 44.1.0, and the only lever this product has over who covers whom. The test
   * below named 'the fake stack really moves a pane…' proves this stub does that, because an order-blind fake would
   * let every stack assertion pass on nothing. `stackable:false` builds the other world — no content view to reorder,
   * which is what the off-screen fallback is for.
   */
  const children=[];const stackCalls=[];
  root.contentView=stackable?{children,stackCalls,
    addChildView(view,index){stackCalls.push({view,index});const at=children.indexOf(view);at>=0&&children.splice(at,1);
      index===undefined?children.push(view):children.splice(Math.max(0,Math.min(index,children.length)),0,view);return view},
    removeChildView(view){const at=children.indexOf(view);at>=0&&children.splice(at,1);return view}}:{};
  // install() wires the webview listeners straight onto the main window's contents (haituo-child-routes.js:1655),
  // so the stub has to answer that call or the harness dies before the code under test runs.
  root.webContents={on(){},once(){},send(){},isDestroyed:()=>false};
  const routes=new Map();
  const lines=[];
  const installed=install({
    profile:'signal-main',
    electron:{app:new EventEmitter(),ipcMain:{handle(){},on(){},removeHandler(){}},session:{fromPartition:()=>({})},webContents:{getAllWebContents:()=>[]},shell:{openExternal:async()=>{}}},
    settings:{read:()=>({}),snapshot:()=>({}),apply:()=>({ok:true}),redact:value=>value,hooks:{}},
    mainWindow:()=>root,
    windows:[],
    log:{info:m=>lines.push(['info',String(m)]),warn:m=>lines.push(['warn',String(m)]),error:m=>lines.push(['error',String(m)])},
    bridge:{addRoute:(name,fn)=>{routes.set(name,fn);return true}},
  });
  const{bridge}=installed.state;
  // Register through the module's own seam (bridge.register === registerView), so a pane the registry never saw
  // cannot be used to make a visibility assertion pass.
  const add=(id,opts)=>{const view=fakeView(id);Object.assign(view,opts);bridge.register(id,view);return view};
  // The rail's own seam: sync-signal-profile is what makes an account the selected one in the shipping app, so the
  // tests reach selectedAccount through it instead of assigning a private variable.
  const select=id=>routes.get('sync-signal-profile')({id,x:0,y:126,width:784,height:419});
  return{root,routes,bridge,add,select,lines,children,stackCalls};
}

test('the fake stack really moves a pane instead of copying it, so the order assertions mean something',()=>{
  const x=harness();const a=x.add('signal-a');const b=x.add('signal-b');
  x.root.contentView.addChildView(a);x.root.contentView.addChildView(b);
  assert.deepEqual(x.children,[a,b],'a plain add puts the pane on top of the stack: '+x.children.length);
  assert.equal(x.children.length,2,'and a second pane does not replace the first');
  x.root.contentView.addChildView(a);
  assert.deepEqual(x.children,[b,a],'adding a contained pane again moves it, exactly as Views does: '+x.children.map(v=>'?').join());
  x.root.contentView.addChildView(a,0);
  assert.deepEqual(x.children,[a,b],'and an index puts it there, which is the only way a background pane goes underneath');
  assert.deepEqual(x.stackCalls.map(call=>call.index),[undefined,undefined,undefined,0],'every move is counted, so a per-frame reorder cannot hide: '+JSON.stringify(x.stackCalls.map(c=>c.index)));
  assert.equal(parkHiddenPane(b,'signal-b',{warn(){}} ),true,'the off-screen lever moves a pane out of the content box…');
  assert.ok(b.rect.x<0&&b.rect.width===100,'…with its size intact, which is what makes it the last resort and not the plan: '+JSON.stringify(b.rect));
});

test('a pane Electron already believes is visible is toggled off-and-on, not told "stay visible" again',async()=>{
  const x=harness();const a=x.add('signal-a');
  x.select('signal-a');
  assert.deepEqual(a.setVisibleCalls,[true],'the first show must be a single show, not a toggle');
  x.bridge.syncVisibility('signal-a','create');
  assert.deepEqual(a.setVisibleCalls,[true,false],'the re-assert must drop the flag before setting it');
  await IMMEDIATE();
  assert.deepEqual(a.setVisibleCalls,[true,false,true],'and must raise it again on the next tick');
  assert.equal(a.__haituoVisible,true,'the pane must end up declared visible');
  assert.equal(a.getVisible(),true,'and the widget must end up shown');
});

test('resize, maximize and drag repaint without toggling a pane that is already painted',()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');a.setVisibleCalls.length=0;
  for(const reason of ['resize','maximize','unmaximize','blur','enter-full-screen','leave-full-screen',undefined])x.bridge.syncVisibility('signal-a',reason);
  assert.deepEqual(a.setVisibleCalls,new Array(7).fill(true),'a per-frame event must never hide the account on screen: '+JSON.stringify(a.setVisibleCalls));
});

test('coming back to the window re-asserts, because that is when the lost notification shows up',async()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');
  for(const reason of ['focus','show','restore','unminimize']){a.setVisibleCalls.length=0;x.bridge.syncVisibility('signal-a',reason);await IMMEDIATE();
    assert.deepEqual(a.setVisibleCalls,[false,true],`${reason} must re-assert the shown pane`)}
});

test('attaching another account re-asserts the shown pane and parks the new one behind it',async()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');
  // This is the sequence run 46477572027 died on: b is created and attached to the same content view while a is on
  // screen, then the post-attach re-sync runs so a's page notification re-runs.
  const b=x.add('signal-b');a.setVisibleCalls.length=0;b.setVisibleCalls.length=0;
  x.bridge.syncVisibility('signal-a','create');
  await IMMEDIATE();
  assert.deepEqual(a.setVisibleCalls,[false,true],'the reading account must survive the new attach');
  assert.deepEqual(b.setVisibleCalls,[true],'a pane that has never been shown is parked shown, not hidden at birth: '+JSON.stringify(b.setVisibleCalls));
  assert.deepEqual([b.rect.x,b.rect.width],[0,100],'parking no longer moves the rectangle: run 46547422907 measured an off-screen child window as uncomposited, which is the trap this replaced: '+JSON.stringify(b.rect));
  assert.deepEqual(x.children,[b,a],'what parks it is the child stack — under the account he is reading, so it cannot cover him: '+x.children.map(view=>view===a?'a':view===b?'b':'?').join(','));
  assert.equal(b.__haituoAside,'stack','and the pane records which lever moved it aside, because the two levers have different consequences: '+b.__haituoAside);
  assert.equal(b.__haituoParkCount||0,0,'no off-screen park happened, so the boot log cannot claim one: '+b.__haituoParkCount);
  assert.equal(b.__haituoVisible,false,'and this process still calls it hidden, so nothing focuses, activates or repairs it');
  assert.equal(b.__haituoBornVisible,true,'the shipped line says which panes took the warm path');
  b.__haituoWarmTruth={painted:3,visibility:'hidden'};   // the probe's own answer, recorded while it waits
  b.__haituoWarmHide();
  assert.deepEqual(b.setVisibleCalls,[true,false],'the checkpoint hide lands: '+JSON.stringify(b.setVisibleCalls));
  assert.ok(Number.isFinite(b.__haituoHiddenAt),'and the pane records that it reached the steady state');
  assert.deepEqual([b.rect.x,b.rect.width],[0,100],'and it keeps the rectangle when it goes, so returning is not a reflow: '+JSON.stringify(b.rect));
});

/* The half run 46537550736 lost. Panes were parked warm — every witness row in that run reads born:"warm" — and
 * the selected pane still answered painted:0 / visibilityState:"hidden". The reason is in Electron's own contract:
 * WebContentsView::SetVisible returns early when the flag already matches, so a show that is not a state change is
 * not a visibility notification, and the parked pane's flag had been up since birth. The rail asks for the pane
 * with bridge.syncVisibility(next.id) and no reason at all, so neither the create/focus/show/restore re-assert nor
 * any repair rung ever ran. What it needs is a real transition. */
test('the rail picking a parked-warm pane runs a real hide/raise instead of a flag that already matched',async()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');
  const b=x.add('signal-b');
  x.bridge.syncVisibility('signal-a','create');
  await IMMEDIATE();
  assert.deepEqual(b.setVisibleCalls,[true],'the new pane is born parked with its flag up: '+JSON.stringify(b.setVisibleCalls));
  assert.equal(b.getVisible(),true,'so Electron believes it is shown');
  assert.equal(b.__haituoVisible,false,'while this process still calls it hidden');
  a.setVisibleCalls.length=0;b.setVisibleCalls.length=0;x.lines.length=0;
  x.select('signal-b');                                     // the rail, with no reason argument, exactly as shipped
  assert.deepEqual(b.setVisibleCalls,[false],'choosing a pane whose flag is already up must start by dropping it: '+JSON.stringify(b.setVisibleCalls));
  await IMMEDIATE();
  assert.deepEqual(b.setVisibleCalls,[false,true],'…and raise it on the next tick, which is what makes it a state change');
  assert.deepEqual(x.children,[a,b],'…and it is raised above the pane it was parked under while it is down: '+x.children.map(view=>view===a?'a':view===b?'b':'?').join(','));
  assert.equal(b.__haituoVisible,true,'the chosen pane ends declared visible');
  assert.equal(b.__haituoForcedShow,true,'and is written down as a forced transition, so a later run can tell it from a plain show');
  const said=x.lines.map(line=>line[1]).join(' | ');
  assert.ok(said.includes('was already held visible'),'the info line must say why a toggle was needed: '+said);
  assert.ok(said.includes('visibility transition forced by the rail switch'),'and the warn line must say the toggle ran: '+said);
  assert.deepEqual(a.setVisibleCalls,[false],'the pane that lost the selection still only hides: '+JSON.stringify(a.setVisibleCalls));
  /* The stamp describes the last time this pane was asked onto screen, not the current instant: giving up the slot
   * hides it without a show, so forced:1 still honestly answers "how did this pane last get onto the rail". */
  x.select('signal-a');
  assert.equal(b.__haituoForcedShow,true,'hiding a pane does not rewrite how it was last shown: '+b.__haituoForcedShow);
  x.bridge.syncVisibility('signal-b','focus');              // declared already, so this is the re-assert path
  await IMMEDIATE();
  assert.equal(b.__haituoForcedShow,false,'and the next show — a re-assert, not a forced pick — clears it: '+b.__haituoForcedShow);
});

test('a pane already on screen is never toggled just because its flag matched',async()=>{
  /* The other side of the same rule, and the one that would cost the user a flicker: forced is about a pane this
   * process calls hidden whose Electron flag is up. The account being read has both, so asking again has to stay a
   * no-op write. Without this gate the fix above would become a toggle loop over whatever is on screen. */
  const x=harness();const a=x.add('signal-a');x.select('signal-a');
  a.setVisibleCalls.length=0;x.lines.length=0;
  x.select('signal-a');
  assert.deepEqual(a.setVisibleCalls,[true],'re-selecting the reading account must not hide it: '+JSON.stringify(a.setVisibleCalls));
  assert.equal(a.__haituoForcedShow,false,'and its last show is written down as not forced: '+a.__haituoForcedShow);
  assert.equal(x.lines.filter(line=>String(line[1]).includes('forced by the rail switch')).length,0,'no log line about forcing a pane that was never parked: '+x.lines.map(l=>l[1]).join(' | '));
});

test('the caret returns only to the pane that already had it',async()=>{
  const x=harness();const a=x.add('signal-a');
  x.select('signal-a');                                   // hidden -> visible: one show, and the activate branch focuses
  const shell=x.add('signal-b');
  a.webContents.focused=true;a.setVisibleCalls.length=0;a.webContents.focusCalls=0;shell.setVisibleCalls.length=0;shell.webContents.focusCalls=0;
  // One sync, both panes in the registry: a is the shown one that had the caret, b is hidden and never had it.
  x.bridge.syncVisibility('signal-a','create');
  await IMMEDIATE();
  assert.deepEqual(a.setVisibleCalls,[false,true]);
  assert.equal(a.webContents.focusCalls,1,'hiding a focused view can drop the text cursor, so the re-assert must take it back');
  assert.deepEqual(shell.setVisibleCalls,[true],'a second pane is parked visible, and being parked is not being toggled');
  assert.deepEqual([shell.rect.x,shell.rect.width],[0,100],'parked inside the content box, where a child window can be composited: '+JSON.stringify(shell.rect));
  assert.deepEqual(x.children,[shell,a],'and behind the account on screen, which is what keeps it from covering the reader: '+x.children.map(view=>view===a?'a':view===shell?'b':'?').join(','));
  assert.equal(shell.webContents.focusCalls,0,'re-asserting must not steal focus into a pane that never had it');
});

test('a pane that has already been on screen gives up the slot at once',()=>{
  /* Warming is for the birth, not for every switch: an account that has painted is a pane whose visibility state
   * really does change when it is hidden, so the notification runs and the hide must stay immediate and cheap. */
  const x=harness();const a=x.add('signal-a');x.select('signal-a');
  assert.equal(a.__haituoShownOnce,true,'being selected once is the whole condition');
  assert.equal(a.__haituoWarmTimer,undefined,'a pane that came up on screen is never queued for a deferred hide');
  const b=x.add('signal-b');a.setVisibleCalls.length=0;x.stackCalls.length=0;
  x.select('signal-b');
  assert.deepEqual(a.setVisibleCalls,[false],'the pane that lost the selection is hidden in this sync: '+JSON.stringify(a.setVisibleCalls));
  assert.deepEqual(a.rect,{x:0,y:126,width:784,height:419},'and it keeps the rail rectangle, so coming back is not a reflow: '+JSON.stringify(a.rect));
  assert.deepEqual(x.children,[a,b],'it goes under the account the rail picked instead: '+x.children.map(view=>view===a?'a':view===b?'b':'?').join(','));
  assert.deepEqual(b.setVisibleCalls,[true],'while the new selection shows normally');
  assert.equal(b.__haituoShownOnce,true);
  /* A hidden pane is not reordered on every frame either: syncVisibility runs on each resize tick, and asking the
   * content view to move a child window that is already at the bottom is a per-frame rebuild of the widget. */
  x.stackCalls.length=0;
  for(const reason of ['resize','maximize','drag'])x.bridge.syncVisibility('signal-b',reason);
  assert.deepEqual(x.stackCalls,[],'neither the pane on screen nor the one already underneath is reordered on a resize frame: '+JSON.stringify(x.stackCalls.map(call=>[call.view===a?'a':'b',call.index])));
  assert.deepEqual(x.children,[a,b],'the background pane stays where it was put: '+x.children.map(view=>view===a?'a':view===b?'b':'?').join(','));
});

test('parkWarmPane parks behind the shown pane, asks it once, and hides it whatever it answered',async()=>{
  const view=fakeView('signal-w');const warnings=[];const infos=[];const queued=[];
  const timers={setTimeout:(fn,ms)=>{queued.push({fn,ms});return {unref(){}}}};
  const log={warn:m=>warnings.push(String(m)),info:m=>infos.push(String(m))};
  /* The stack this park gets is a real ordered list of two views, so "underneath" is a measured position in here and
   * not a claim about an argument nobody checks. */
  const shown=fakeView('signal-shown');const stackChildren=[shown];const moves=[];
  const stack=index=>{moves.push(index);const at=stackChildren.indexOf(view);at>=0&&stackChildren.splice(at,1);
    index===undefined?stackChildren.push(view):stackChildren.splice(Math.max(0,Math.min(index,stackChildren.length)),0,view);return true};
  assert.equal(parkWarmPane(view,'signal-w',log,{timers,stack}),true);
  assert.deepEqual(view.setVisibleCalls,[true],'parked shown, not hidden');
  assert.deepEqual(view.rect,{x:0,y:0,width:100,height:100},'and inside the content box, which is where a child window can be composited at all: '+JSON.stringify(view.rect));
  assert.equal(view.__haituoParkCount||0,0,'no off-screen park: '+view.__haituoParkCount);
  assert.deepEqual(stackChildren,[view,shown],'under the account on screen: '+stackChildren.map(v=>v===view?'parked':'shown').join(','));
  assert.deepEqual(moves,[0],'the park asked for exactly one stack move, to the bottom: '+JSON.stringify(moves));
  assert.equal(view.__haituoBornVisible,true,'the shipped line still says which panes were left shown at birth');
  assert.equal(view.__haituoParkedBehind,true,'and the new line says it was parked behind, not off the window');
  assert.equal(view.__haituoAside,'stack','with the lever it used named, because the two levers cost different things');
  /* Whether the park bought a surface is a fact only the pane's own page can give, so the park schedules two things:
   * the deferred hide, and exactly one bounded read of the frame truth. Both are pinned here by their delay, because
   * a probe that fires after the hide would be reading a hidden pane and would answer 'hidden' for the wrong reason. */
  const hide=queued.filter(entry=>entry.fn===view.__haituoWarmHide);
  const probe=queued.filter(entry=>entry.fn!==view.__haituoWarmHide);
  assert.equal(hide.length,1,'exactly one deferred hide: '+queued.length);
  assert.equal(probe.length,1,'and exactly one pre-checkpoint frame read: '+queued.length);
  assert.equal(hide[0].ms,PANE_WARM_MS);
  assert.ok(probe[0].ms>0&&probe[0].ms<PANE_WARM_MS,'the frame read happens while the pane is still parked, saw '+probe[0].ms);
  assert.ok(PANE_WARM_MS>0&&PANE_WARM_MS<15000,'and the wait is bounded, not forever: '+PANE_WARM_MS);
  assert.equal(parkWarmPane(view,'signal-w',log,{timers,stack}),true);
  assert.deepEqual(view.setVisibleCalls,[true,true],'a repeat park asks for the same state and nothing else');
  assert.deepEqual(moves,[0],'a repeat park does not reorder the child stack again: '+JSON.stringify(moves));
  assert.equal(queued.filter(entry=>entry.fn===view.__haituoWarmHide).length,1,'a second sync must not queue a second hide: '+queued.length);
  assert.equal(queued.filter(entry=>entry.fn!==view.__haituoWarmHide).length,1,'nor a second frame read: '+queued.length);
  assert.equal(warnings.length,0,'parking a healthy pane says nothing: '+warnings.join(' | '));
  /* The read itself, taken while the pane is still parked behind the account on screen. It records what the covered
   * page sees; run 46552205155 is the proof that its answer must not decide whether the hide lands. */
  probe[0].fn();
  await IMMEDIATE();await IMMEDIATE();
  assert.ok(view.__haituoWarmTruth&&typeof view.__haituoWarmTruth==='object','the parked pane is asked and the answer is written down: '+JSON.stringify(view.__haituoWarmTruth));
  assert.equal(infos.length,1,'one parked-pane answer, once: '+infos.join(' | '));
  assert.ok(infos[0].includes('parked behind the shown pane says of itself'),'and it says where the pane was parked, in plain words: '+infos.join(' | '));
  assert.equal(view.__haituoWarmProbe,undefined,'a fired probe leaves nothing queued behind it');
  infos.length=0;view.__haituoVisible=true;queued.filter(entry=>entry.fn!==view.__haituoWarmHide)[0].fn();
  await IMMEDIATE();
  assert.equal(infos.length,0,'a pane the rail already picked is not asked again: '+infos.join(' | '));
  view.__haituoVisible=false;view.__haituoWarmTruth={painted:4,visibility:'hidden'};hide[0].fn();
  assert.deepEqual(view.setVisibleCalls,[true,true,false],'a pane that was drawn hides: '+JSON.stringify(view.setVisibleCalls));
  assert.ok(Number.isFinite(view.__haituoHiddenAt),'and the pane records that it reached the steady state');
  assert.deepEqual([view.rect.x,view.rect.width],[0,100],'hiding keeps the rectangle, because the stack is what moved it aside: '+JSON.stringify(view.rect));
  /* Run 46552205155, and this is the whole lesson of it: `painted:0` is what a pane parked *under* the account on
   * screen has to report, because being covered is the point of parking. An earlier revision read that number as
   * proof that hiding was unsafe and left the flag up — three parked panes stayed `widget:"shown"` on the rail
   * rectangle and the account the user switched to was buried under its own neighbours, failing on `visibility`.
   * So the read is a sentence in the log now, never a condition on the hide. */
  infos.length=0;view.setVisibleCalls.length=0;view.__haituoVisible=false;view.__haituoWarmTruth={painted:0,stopped:true,visibility:'hidden'};hide[0].fn();
  assert.deepEqual(view.setVisibleCalls,[false],'a pane that never painted while covered is hidden anyway: '+JSON.stringify(view.setVisibleCalls));
  assert.equal(view.__haituoKeptWarm,undefined,'nothing is allowed to keep a parked pane visible: '+view.__haituoKeptWarm);
  assert.equal(infos.length,1,'one line, in plain words, naming what the page said: '+infos.join(' | '));
  assert.ok(infos[0].includes('parked behind the shown pane hid at its checkpoint'),'saying where and when: '+infos.join(' | '));
  assert.ok(infos[0].includes('painted=0'),'and quoting the number, so a later switch can still be explained: '+infos.join(' | '));
  assert.deepEqual(moves,[0,0,0],'every hide re-asserts that the pane sits at the bottom: '+JSON.stringify(moves));
  /* A read that never arrived is the same story: 'unreadable' was the answer for every parked pane in run
   * 46552205155 (the document did not exist yet), and it must not be read as a pane that needs protecting either. */
  infos.length=0;view.setVisibleCalls.length=0;view.__haituoVisible=false;view.__haituoWarmTruth='unreadable';hide[0].fn();
  assert.deepEqual(view.setVisibleCalls,[false],'a missing read is not a reason to stay visible: '+JSON.stringify(view.setVisibleCalls));
  assert.ok(infos[0].includes('painted=unreadable'),'the line names the missing read instead of inventing a number: '+infos.join(' | '));
  assert.ok(infos[0].includes('visibility=?'),'and says the page never answered rather than quoting a state: '+infos.join(' | '));
});

test('parkWarmPane says no to a pane that cannot be shown, instead of throwing on a dead view',()=>{
  const dead=fakeView('signal-d');dead.webContents.destroyed=true;
  assert.equal(parkWarmPane(dead,'signal-d',{warn(){}},{}),false,'a torn-down webContents is not parked');
  const refusing=fakeView('signal-r');refusing.setVisible=()=>{throw Error('SetVisible failed')};const warnings=[];
  assert.equal(parkWarmPane(refusing,'signal-r',{warn:m=>warnings.push(String(m))},{timers:{setTimeout:()=>({unref(){}})}}),false);
  assert.equal(warnings.length,1,'and the refusal is written down, not swallowed: '+warnings.join(' | '));
  assert.equal(refusing.__haituoBornVisible,undefined,'a pane that was never shown must not be reported as born visible');
});

test('a pane that is shown but does not hold the caret is re-asserted without taking the caret',async()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');
  // The rail, the settings drawer and Signal's own dialogs live in the shell's contents, so a visible pane very
  // often has no focus. Re-asserting it must not drag the caret out from under them.
  a.webContents.focused=false;a.webContents.focusCalls=0;a.setVisibleCalls.length=0;
  x.bridge.syncVisibility('signal-a','create');
  await IMMEDIATE();
  assert.deepEqual(a.setVisibleCalls,[false,true],'the visibility toggle itself must still happen');
  assert.equal(a.webContents.focusCalls,0,'only a pane that already had focus may get it back');
});

test('a pane torn down between the two ticks cannot throw out of the main process',async()=>{
  const uncaught=[];const onerror=error=>uncaught.push(error);process.on('uncaughtException',onerror);
  try{
    const x=harness();const a=x.add('signal-a',{destroyedOnHide:true});x.select('signal-a');a.setVisibleCalls.length=0;
    x.bridge.syncVisibility('signal-a','create');
    assert.deepEqual(a.setVisibleCalls,[false],'the hide is allowed to happen; what must not happen is the raise afterwards');
    await IMMEDIATE();await IMMEDIATE();
    assert.equal(a.webContents.destroyed,true,'the fixture must really have destroyed the contents');
    assert.deepEqual(a.setVisibleCalls,[false],'a dead webContents must not be shown again');
    assert.deepEqual(uncaught,[],'an exception on the immediate queue is a main-process crash: '+String(uncaught[0]&&uncaught[0].message));
  }finally{process.removeListener('uncaughtException',onerror)}
});

test('the selected account keeps the rail rectangle through a re-assert, so nothing is drawn full-window',async()=>{
  const x=harness();const a=x.add('signal-a');x.select('signal-a');a.setBoundsCalls.length=0;
  x.bridge.syncVisibility('signal-a','create');
  await IMMEDIATE();
  assert.deepEqual(a.setBoundsCalls,[{x:0,y:126,width:784,height:419}],'the visible pane keeps the geometry the rail published: '+JSON.stringify(a.setBoundsCalls));
});

/* -------------------------------------------------------------------------------- the rectangle an account is not using
 * Run 46494328177, Windows, step 12: `signal-ci-multi-2` was declared visible, Electron's getVisible() agreed, its
 * rectangle was the rail's, the page had painted — and document.visibilityState stayed "hidden" for the whole 6s,
 * while `signal-ci-multi-1` was still recorded at the identical {0,126,784,419}. On Windows a WebContentsView is a
 * child window, and a child window that covers another is what makes Chromium call the covered page hidden (the
 * same mechanism the Electron docs describe for an overlay: "the visibility state will remain visible even if the
 * window is hidden, occluded, or minimized" is the only reason occlusion matters at all). 1.6.9 hid the flag and
 * left the rectangle behind; the answer this module reached first was geometry — move the hidden pane out of the
 * content box — and run 46547422907 measured that as fatal, because an off-screen child window is not composited at
 * all and a pane that never painted could never be shown into (`painted:0` for every one of the four parked panes).
 * So the slot is given up with the child stack instead: a background account keeps its size and its rectangle and
 * goes underneath, and the account the rail picks is raised above it. These tests pin both levers, including the
 * world where the stack is unavailable and the geometry move is all that is left.
 */
test('the account being hidden keeps its rectangle and goes under the account on screen',()=>{
  const x=harness();const a=x.add('signal-a');const b=x.add('signal-b');
  x.select('signal-a');
  a.setBoundsCalls.length=0;a.setVisibleCalls.length=0;x.stackCalls.length=0;
  x.select('signal-b');
  assert.deepEqual(a.setVisibleCalls,[false],'the account left behind is hidden');
  assert.deepEqual(a.setBoundsCalls,[],'and nothing moves its rectangle any more: an off-screen child window is never composited, which is the trap run 46547422907 fell into: '+JSON.stringify(a.setBoundsCalls));
  assert.deepEqual(a.rect,{x:0,y:126,width:784,height:419},'so it keeps the rail rectangle it was read with, and returning is not a reflow: '+JSON.stringify(a.rect));
  assert.deepEqual(x.children,[a,b],'what changed is the order — the account now on screen sits above it: '+x.children.map(view=>view===a?'a':view===b?'b':'?').join(','));
  assert.equal(a.__haituoAside,'stack','and the pane records the lever it used: '+a.__haituoAside);
});

test('the account on screen is raised above a pane whose hide never reached its window',async()=>{
  /* The actual shape of run 46494328177 in one test: a background pane whose setVisible(false) did not take, sitting
   * on the same rectangle as the account being read. Hiding is what should have moved it out of the way; when hiding
   * fails, only the stack can, and it can only if the shown pane is put on top. Without the raise in syncVisibility
   * this is the one row of the witness that reads overlap>0 for the account the user is looking at. */
  const x=harness();const a=x.add('signal-a',{ignoreHide:true});const b=x.add('signal-b');
  x.select('signal-a');
  x.select('signal-b');
  await IMMEDIATE();                                         // the raise rides the same tick as the re-assert
  assert.deepEqual(a.setVisibleCalls.at(-1),false,'this test asks for the hide, the way the rail does: '+JSON.stringify(a.setVisibleCalls));
  assert.equal(a.visible,true,'the fixture must really have ignored it, or the ordering claim below proves nothing');
  assert.deepEqual(x.children,[a,b],'so the reading account is above it rather than under it: '+x.children.map(view=>view===a?'a':view===b?'b':'?').join(','));
  assert.ok(x.stackCalls.some(call=>call.view===b&&call.index===undefined),'and it got there by being raised, not only by the other pane being pushed down: '+JSON.stringify(x.stackCalls.map(call=>[call.view===a?'a':call.view===b?'b':'?',call.index])));
  assert.equal(b.__haituoAside,undefined,'the pane on screen is never the one parked aside: '+b.__haituoAside);
});

test('the re-assert raises the account on screen above a pane that drifted on top of it',async()=>{
  /* The other moment the order can be wrong: a pane already declared shown, with something standing on it. Views
   * moves a child window to the top when it is added again, which is what the repair ladder's last rung does, so
   * the stack can drift even though nothing asked for it. Coming back to the window is the re-assert path, and the
   * raise belongs there for the same reason it belongs on a switch — otherwise the drop-and-raise re-asserts the
   * flag of a pane that is still covered, which is exactly what run 46494328177 read as "hidden". */
  const x=harness();
  const a=x.add('signal-a',{ignoreHide:true});const b=x.add('signal-b');
  x.select('signal-a');x.select('signal-b');
  x.root.contentView.addChildView(a);                          // the drift, from this process' point of view
  assert.deepEqual(x.children.map(view=>view===a?'a':view===b?'b':'?'),['b','a'],'the fixture really put the stubborn pane on top: '+JSON.stringify(x.children.map(view=>view===a?'a':view===b?'b':'?')));
  x.stackCalls.length=0;
  x.bridge.syncVisibility('signal-b','focus');
  await IMMEDIATE();
  assert.deepEqual(x.children.map(view=>view===a?'a':view===b?'b':'?'),['a','b'],'and the re-assert raised the reader\'s account back over it: '+JSON.stringify(x.children.map(view=>view===a?'a':view===b?'b':'?')));
  assert.ok(x.stackCalls.some(call=>call.view===b&&call.index===undefined),'naming the raise, not just the outcome: '+JSON.stringify(x.stackCalls.map(call=>[call.view===a?'a':call.view===b?'b':'?',call.index])));
});

test('a five-account switch leaves exactly one pane holding the rail rectangle',async()=>{
  /* The invariant run 46552205155 broke, and it broke with the child stack working perfectly: every pane came back
   * `born:"behind"` on the right rectangle, yet the witness read `declared:true widget:shown overlap:3` for the
   * account the rail had picked, because panes three, four and five were still `widget:"shown"` — parked behind,
   * reported `painted:0` or `"unreadable"`, and an earlier parkWarmPane took that as a reason not to hide them. A
   * covered pane is *supposed* to report zero frames, so the read no longer gates the hide, and this test pins what
   * the reader actually needs: after a switch there is one visible pane on the rail and it is the top of the stack.
   */
  const x=harness();
  const ids=['signal-a','signal-b','signal-c','signal-d','signal-e'];
  const views=ids.map(id=>x.add(id));
  const name=view=>ids[views.indexOf(view)]??'?';
  // Exactly what a parked pane's own page says in a real Windows run, taken from that run's log lines.
  views.forEach(view=>{view.webContents.noFrames=true;view.webContents.visibility='hidden'});
  x.select('signal-a');
  await IMMEDIATE();
  x.select('signal-c');
  await IMMEDIATE();
  const before=views.map(view=>({...view.rect}));
  views.forEach(view=>view.__haituoWarmHide&&view.__haituoWarmHide());   // every checkpoint fires, in whatever order
  const shown=views.filter(view=>view.getVisible());
  assert.equal(shown.length,1,'one pane visible on the rail, not '+shown.map(name).join(',')+' at once');
  assert.equal(shown[0],views[2],'and it is the account the user switched to');
  assert.equal(x.children.at(-1),views[2],'raised to the top of the child stack rather than merely flagged');
  assert.deepEqual(views.filter(view=>view!==views[2]).map(view=>view.__haituoAside),['stack','stack','stack','stack'],
    'the parked ones each went under it by the stack: '+views.map(view=>name(view)+'='+view.__haituoAside).join(','));
  assert.deepEqual(views.map(view=>view.rect),before,'parking moved nothing: the stack took the slot, not the rectangle: '+JSON.stringify(views.map(view=>view.rect)));
  assert.ok(views.every(view=>view.rect.x>=0&&view.rect.x+view.rect.width<=900),
    'and every pane stayed inside the content box, which is the lever run 46547422907 proved fatal to drop: '+JSON.stringify(views.map(view=>view.rect)));
});

test('a build with no child stack to reorder still gives up the slot by geometry',()=>{
  /* The other lever, kept on purpose: parkHiddenPane is what protects the reader when Electron gives this process no
   * content view to work with. Pinned here as the fallback and not the plan, because the same move is what cost
   * run 46547422907 its surfaces — a pane only goes off screen when there is nothing else to push it under. */
  const x=harness({stackable:false});const a=x.add('signal-a');const b=x.add('signal-b');
  x.select('signal-a');x.select('signal-b');
  assert.deepEqual(a.setVisibleCalls,[true,false],'the pane is shown, then hidden when the rail leaves it, exactly as the stack build does: '+JSON.stringify(a.setVisibleCalls));
  assert.deepEqual(a.rect,{x:-784,y:0,width:784,height:419},'with no addChildView the rectangle is the only lever left: '+JSON.stringify(a.rect));
  assert.equal(a.__haituoAside,'offscreen','and the witness says so instead of claiming a stack move: '+a.__haituoAside);
  assert.equal(a.__haituoParkCount,1,'the off-screen park is still counted, because it is still a thing that can go wrong: '+a.__haituoParkCount);
});

test('coming back to a parked account puts the rail rectangle back before showing it',()=>{
  const x=harness();const a=x.add('signal-a');const b=x.add('signal-b');
  x.select('signal-a');x.select('signal-b');
  b.setBoundsCalls.length=0;b.setVisibleCalls.length=0;
  a.setBoundsCalls.length=0;a.setVisibleCalls.length=0;   // the return trip is what this test reads, not the first show
  x.select('signal-a');
  assert.deepEqual(b.setVisibleCalls,[false],'the account left behind is hidden');
  assert.deepEqual(b.setBoundsCalls,[],'and stays at the rectangle it was hidden with: '+JSON.stringify(b.setBoundsCalls));
  assert.deepEqual(a.setBoundsCalls,[{x:0,y:126,width:784,height:419}],'the shown account gets the rail rectangle back, and nothing parks it off screen: '+JSON.stringify(a.setBoundsCalls));
  assert.deepEqual(a.setVisibleCalls,[true],'and it is shown, not toggled, because it was hidden');
  assert.deepEqual(x.children,[b,a],'and raised to the top of the stack while it was down: '+x.children.map(view=>view===a?'a':view===b?'b':'?').join(','));
});

test('a pane behind the one on screen is never asked whether it can see itself',async()=>{
  const x=harness();const a=x.add('signal-a');const b=x.add('signal-b');
  x.select('signal-a');
  const firstRepair=a.__haituoRepair;
  assert.ok(firstRepair,'the account on screen carries the repair loop');
  x.select('signal-b');
  assert.ok(b.__haituoRepair,'and the newly selected account gets its own');
  const result=await firstRepair;
  assert.deepEqual(result,{attempts:0,last:'unknown',outcome:'no-longer-selected',trail:[]},'the loop stops at its next tick without reading: '+JSON.stringify(result));
  assert.equal(a.webContents.readCalls,0,'the repair loop belongs to the account on screen, not to the five behind it: '+a.webContents.readCalls);
  assert.equal(a.__haituoRepair,undefined,'a finished loop releases the pane, so the next switch can start one');
  assert.deepEqual(await b.__haituoRepair,{attempts:1,last:'visible',outcome:'visible',trail:[]},'the shown account is asked exactly once');
  assert.equal(b.webContents.readCalls,1);
});

test('showing a pane arms exactly one repair loop, and a second sync joins it',async()=>{
  const x=harness();const a=x.add('signal-a');
  const first=x.select('signal-a');const repair=a.__haituoRepair;
  assert.ok(repair&&typeof repair.then==='function','the show must be confirmed by the page, not by this process');
  assert.deepEqual(a.setVisibleCalls,[true],'arming a repair must not hide the account first: it reads before it touches');
  assert.deepEqual(a.setBoundsCalls,[{x:0,y:126,width:784,height:419}],'and the shown pane keeps the rail rectangle');
  x.bridge.syncVisibility('signal-a','create');
  assert.equal(a.__haituoRepair,repair,'a re-assert while a repair is running does not start a second loop');
  const result=await repair;
  assert.deepEqual(result,{attempts:1,last:'visible',outcome:'visible',trail:[]},'the healthy path costs one read: '+JSON.stringify(result));
  assert.equal(a.__haituoRepair,undefined,'and the loop releases the pane when it is done, so the next switch can start one');
  assert.equal(a.webContents.readCalls,1);
  assert.deepEqual(a.setVisibleCalls.slice(1),[false,true],'the only toggle is the one the re-assert asked for: '+JSON.stringify(a.setVisibleCalls));
  assert.equal(first.ok,true);
});

test('a page stuck hidden is escalated rung by rung and then written down',async()=>{
  const lines=[];const log={info:m=>lines.push(['info',String(m)]),warn:m=>lines.push(['warn',String(m)]),error:()=>{}};
  const view=fakeView('signal-a');view.__haituoVisible=true;view.webContents.visibility='hidden';
  const queue=[];const timers={setTimeout:(fn,ms)=>{queue.push({fn,ms});return{}},clearTimeout(){}};
  const described=[];
  /* A witness shaped exactly like paneWitness() produces, including the occluder count: the point of the giving-up
   * line is not that a pane is hidden, it is who was sitting on it. Anything less and the fixture proves the logger
   * can print rather than that the reader learns something.
   */
  const promise=repairPaneVisibility(view,'signal-a',log,{timers,read:()=>Promise.resolve('hidden'),delays:[10,20,30],describe:()=>{described.push(1);return{
    selected:'signal-a',paneCount:2,geometry:{x:0,y:0,width:100,height:100},root:{visible:true,minimized:false,focused:true,bounds:{x:0,y:0,width:100,height:100}},
    panes:[
      {id:'signal-a',declared:true,widget:'shown',born:'hidden',page:'background',bounds:{x:0,y:0,width:100,height:100},repair:'flag > resize > re-attach(no seam)',overlap:1},
      {id:'signal-b',declared:true,widget:'shown',born:'warm',page:'https://web.whatsapp.com/',bounds:{x:0,y:0,width:100,height:100},repair:null,overlap:0}]};}});
  assert.equal(promise,view.__haituoRepair,'the loop is reachable while it runs');
  for(let guard=0;queue.length&&guard<50;guard+=1){const timer=queue.shift();timer.fn();await IMMEDIATE()}
  const result=await promise;
  assert.deepEqual(result,{attempts:3,last:'hidden',outcome:'hidden',trail:['flag','resize','re-attach(no seam)']},'one read and one escalation per rung, then it stops: '+JSON.stringify(result));
  assert.deepEqual(view.setVisibleCalls,[false,true,false,true,false,true],'each failed read costs exactly one drop-and-raise: '+JSON.stringify(view.setVisibleCalls));
  /* The resize must be a round trip. A pane left one pixel short would be reported by the packaged harness as a
   * rectangle that does not match the rail, i.e. the repair would create the very failure it is trying to prove. */
  assert.deepEqual(view.setBoundsCalls,[{x:0,y:0,width:100,height:99},{x:0,y:0,width:100,height:100},{x:0,y:0,width:100,height:99},{x:0,y:0,width:100,height:100}],'the nudge is always undone before the flag goes back up: '+JSON.stringify(view.setBoundsCalls));
  assert.equal(queue.length,0,'and no timer is left to fire after the account has moved on');
  assert.equal(described.length,1,'the giving-up line carries the main process witness');
  const warns=lines.filter(([level])=>level==='warn').map(([,message])=>message);
  const verdict=warns.find(m=>/is declared visible but/u.test(m));
  assert.ok(verdict&&/signal-a/u.test(verdict)&&/document\.visibilityState="hidden"/u.test(verdict),'it names the pane and the fact: '+JSON.stringify(lines));
  assert.match(verdict,/\[flag > resize > re-attach\(no seam\)\]/u,'and it names which actions were really tried, in order: '+verdict);
  assert.match(verdict,/frame=\{"painted":/u,'and it carries the frame reading, which is the only field separating a pane Chromium never drew from a page that lied: '+verdict);
  /* The witness lands on its own lines. Run 46529710946 pasted it into the sentence above and the boot logger cut the
   * message at 912 characters, so a five-account step reported the first two panes and nothing else: the ladder said
   * "someone was on top" and withheld the name. Each state and each pane gets a line of its own, which is why the gate
   * below measures every line instead of trusting one long one.
   */
  const state=warns.find(m=>/ witness: /u.test(m));
  assert.ok(state&&/selected=signal-a/u.test(state)&&/count=2/u.test(state),'the state line names the selection and how many panes exist: '+JSON.stringify(warns));
  assert.match(state,/rootVisible=true, minimized=false, focused=true/u,'and the window conditions a reader would otherwise re-run for: '+state);
  const rows=warns.filter(m=>/ witness row: /u.test(m));
  assert.equal(rows.length,2,'one line per pane, so a truncation cannot hide the fifth account: '+JSON.stringify(rows));
  const stuck=rows.find(m=>m.includes('row: signal-a'));
  assert.match(stuck,/declared=true widget=shown born=hidden page=background rect=0,0,100,100 overlap=1 repair=flag > resize > re-attach\(no seam\)/u,'the stuck pane says what every flag claims and who it thinks is covering it: '+stuck);
  assert.match(rows.find(m=>m.includes('row: signal-b')),/born=warm.*overlap=0/u,'and the other pane is written down too, because an occluder is only identifiable from its row: '+rows.join(' | '));
  for(const [name,message] of warns.entries()){
    assert.ok(message.length<=700,`line ${name} has to survive the harness's own 700-byte cap, which is what makes the artifact readable without re-running it: ${message.length} ${message}`);
  }
  assert.equal(view.__haituoRepair,undefined,'a finished loop does not block the next switch');
});

test('the pane that gets seen again says which rung did it',async()=>{
  const lines=[];const log={info:m=>lines.push(['info',String(m)]),warn:m=>lines.push(['warn',String(m)]),error:()=>{}};
  const view=fakeView('signal-a');view.__haituoVisible=true;view.webContents.visibility='hidden';
  const queue=[];const timers={setTimeout:(fn,ms)=>{queue.push({fn,ms});return{}},clearTimeout(){}};
  const reattached=[];
  /* The page answers hidden twice, then agrees it is shown — which is what a successful escalation looks like. The
   * third read is the one that ends the loop, so exactly two rungs have run: the flag toggle and the resize. */
  let reads=0;
  const promise=repairPaneVisibility(view,'signal-a',log,{timers,read:()=>{reads+=1;return Promise.resolve(reads<3?'hidden':'visible')},delays:[10,20,30],reattach:()=>{reattached.push(view.getBounds());return true}});
  for(let guard=0;queue.length&&guard<50;guard+=1){const timer=queue.shift();timer.fn();await IMMEDIATE()}
  const result=await promise;
  assert.deepEqual(result.trail,['flag','resize'],'the ladder stops with the rung that worked: '+JSON.stringify(result));
  assert.deepEqual(reattached,[],'and a pane Chromium has admitted to is never torn down and rebuilt for nothing: '+JSON.stringify(reattached));
  assert.equal(result.outcome,'visible');
  const info=lines.find(([level,message])=>level==='info'&&/became visible after/u.test(message));
  assert.ok(info&&/2 visibility repair\(s\): flag > resize/u.test(info[1]),'the log says how many and which: '+JSON.stringify(lines));
  assert.deepEqual(view.__haituoRepairTrail,['flag','resize'],'and the pane carries its own trail for the witness to quote');
});

test('a re-attach only happens on the last rung, with the flag already down',async()=>{
  const log={info:()=>{},warn:()=>{},error:()=>{}};
  const view=fakeView('signal-a');view.__haituoVisible=true;
  const order=[];
  view.setVisible=value=>{view.setVisibleCalls.push(value);view.visible=value;order.push(`visible:${value}`)};
  const sleep=async()=>{order.push('tick')};
  const reattach=()=>{order.push('reattach');return true};
  const out=await applyPaneRepair(view,2,{sleep,reattach});
  assert.deepEqual(order,['visible:false','tick','tick','reattach','visible:true'],'the swap happens while nothing is painted, then the flag goes back up: '+JSON.stringify(order));
  assert.deepEqual(out,{bail:null,label:'re-attach(done)'},'and the log names the rung that ran: '+JSON.stringify(out));
  const missing=await applyPaneRepair(view,2,{sleep:async()=>{},reattach:null});
  assert.equal(missing.label,'re-attach(no seam)','a seam this build does not have is written down, not skipped in silence');
  const refusing=await applyPaneRepair(view,2,{sleep:async()=>{},reattach:()=>false});
  assert.equal(refusing.label,'re-attach(no content view)','and so is a window with no content view to detach from');
  const throwing=await applyPaneRepair(view,2,{sleep:async()=>{},reattach:()=>{throw Error('detached but never re-added')}});
  assert.equal(throwing.label,'re-attach(threw detached but never re-added)','and a throw is quoted, not swallowed: '+throwing.label);
  assert.deepEqual(throwing.bail,null,'the flag still goes back up even when the re-attach failed halfway');
});

test('an escalation that cannot read or move the rectangle says so instead of claiming it ran',async()=>{
  const sleep=async()=>{};
  const view=fakeView('signal-a');view.__haituoVisible=true;view.contentGone=true;   // getBounds throws, as on a torn-down pane
  const out=await applyPaneRepair(view,1,{sleep,reattach:null});
  assert.deepEqual(out,{bail:null,label:'resize(no rectangle)'},'the flag toggle still happened and the resize is admitted as missing: '+JSON.stringify(out));
  assert.deepEqual(view.setVisibleCalls,[false,true],'the pane is still raised again, or the account would be left hidden by a failed repair');
  const noGetter=fakeView('signal-b');noGetter.__haituoVisible=true;delete noGetter.getBounds;
  assert.equal((await applyPaneRepair(noGetter,1,{sleep,reattach:null})).label,'resize(no rectangle)','a view that never had the seam is the same honest sentence');
  const first=fakeView('signal-d');first.__haituoVisible=true;
  assert.equal((await applyPaneRepair(first,0,{sleep,reattach:null})).label,'flag','the first rung moves nothing at all: '+JSON.stringify(first.setBoundsCalls));
  assert.deepEqual(first.setBoundsCalls,[],'and a rung that has no business resizing never touches the rail rectangle');
  const moved=fakeView('signal-c');moved.__haituoVisible=true;moved.rect={x:0,y:126,width:784,height:419};
  await applyPaneRepair(moved,1,{sleep,reattach:null});
  assert.deepEqual(moved.setBoundsCalls,[{x:0,y:126,width:784,height:418},{x:0,y:126,width:784,height:419}],'and a pane that can be nudged ends exactly where the rail put it: '+JSON.stringify(moved.setBoundsCalls));
});

test('a pane that stops being selected mid-repair is left alone, not raised',async()=>{
  const lines=[];const log={info:()=>{},warn:m=>lines.push(String(m)),error:()=>{}};
  const view=fakeView('signal-a');view.__haituoVisible=true;view.webContents.visibility='hidden';
  const queue=[];
  const promise=repairPaneVisibility(view,'signal-a',log,{timers:{setTimeout:fn=>queue.push(fn)},read:()=>Promise.resolve('hidden'),delays:[10,20,30]});
  queue.shift()();await IMMEDIATE();                   // the first delay elapses: read says hidden, the flag is dropped
  assert.deepEqual(view.setVisibleCalls,[false]);
  view.__haituoVisible=false;                          // the rail picked another account
  const before=view.setVisibleCalls.length;
  while(queue.length){queue.shift()();await IMMEDIATE()}
  const result=await promise;
  assert.equal(result.outcome,'no-longer-selected','a repair must not fight the user switching away: '+JSON.stringify(result));
  assert.equal(result.attempts,1,'the read it had already done is counted honestly');
  assert.equal(view.setVisibleCalls.length,before,'and nothing is toggled after the selection changed');
  assert.deepEqual(view.setVisibleCalls,[false],'so the pane the user left stays hidden, not raised under him');
  assert.equal(view.__haituoRepair,undefined,'a loop that gave up also releases the pane');
  assert.deepEqual(lines,[],'switching away is normal, not a warning: '+JSON.stringify(lines));
});

test('a page that never answers is reported as unreadable instead of hanging the repair',async()=>{
  const view=fakeView('signal-a');view.__haituoVisible=true;
  view.webContents.executeJavaScript=()=>new Promise(()=>{});      // hangs forever, like a wedged renderer
  const value=await readPageVisibility(view,25);
  assert.equal(value,'unreadable','the read is bounded, so a hung pane cannot park the main process');
  const lines=[];
  const result=await repairPaneVisibility(view,'signal-a',{info:()=>{},warn:m=>lines.push(String(m)),error:()=>{}},{timers:{setTimeout:fn=>fn()},read:()=>Promise.resolve('unreadable'),delays:[1,1,1]});
  assert.deepEqual(result,{attempts:1,last:'unreadable',outcome:'unreadable',trail:[]},'one unanswered read ends the loop: '+JSON.stringify(result));
  assert.deepEqual(view.setVisibleCalls,[],'toggling a page that is not answering would only hide it again');
});

test('the repair window fits inside the settle window the packaged regression allows',()=>{
  const worst=PANE_REPAIR_DELAYS.reduce((sum,ms)=>sum+ms,0)+PANE_REPAIR_DELAYS.length*900;
  assert.ok(worst<6000,'scripts/windows-multi-signal-check.cjs waits 6000ms for a pane to settle; a repair that ends later than that is a test that fails for a reason the product already fixed: '+worst+'ms');
});


test('a new pane joins the stack under the account on screen, and nothing hides it at birth',()=>{
  /* The ladder was not the answer, and run 46512013351 said why: `repair:"flag > resize > re-attach(done)"` with
   * `widget:"shown"`, the right rectangle, a painted screenshot and `document.visibilityState` still "hidden". A
   * widget that is created while already invisible is never told it became visible, so what had to come back is the
   * create order from the bytes that passed this gate green — run 46312185731, step 12, five accounts, every pane
   * visible — which is add to the content view, set the rectangle, then let the sync decide. 1.6.9 had already
   * written this down: the parked legacy suite says 要先 addChildView 再 setVisible（隐藏时加 view 会保持 hidden） —
   * add the view first, because a view added while hidden stays hidden.
   *
   * One addition, and it is the half 1.6.9 did not have: the attach position. Appending is how a child window
   * reaches the top of the stack, which is how the hidden pane in run 46494328177 came to stand on the account being
   * read. A pane the rail is not showing joins at index 0. This reads the shipped file because the only thing that
   * can regress it is a later edit to the same nine lines.
   */
  const shipped=fs.readFileSync(path.join(__dirname,'..','src','app','js','haituo-child-routes.js'),'utf8');
  const began=shipped.indexOf('const view = new electron.WebContentsView(');
  const ended=shipped.indexOf('bridge.syncVisibility(selectedAccount?.id, "create")',began);   // this path's own sync, not an earlier one
  assert.ok(began>0&&ended>began,'the create path has to stay readable: '+{began,ended});
  const block=shipped.slice(began,ended);
  const attached=block.indexOf('Z.contentView.addChildView(view)');
  const stacked=block.indexOf('Z.contentView.addChildView(view, 0)');
  const placed=block.indexOf('view.setBounds(');
  assert.ok(attached>0&&stacked>0,'both attach positions must stay written out, because passing undefined as an index is not the same as omitting it: '+{attached,stacked});
  assert.ok(placed>attached&&placed>stacked,'attach first, then the rectangle — attaching while hidden is what left panes born invisible: '+{attached,placed,stacked});
  assert.ok(block.includes('id === selectedAccount.id'),'the position is decided by whether the rail is already on this account: '+block.slice(attached-120,attached).replace(/\s+/gu,' '));
  assert.ok(block.includes('Z?.contentView &&'),'and a build with no content view is skipped, not thrown through: '+block.slice(attached-140,attached).replace(/\s+/gu,' '));
  const writes=block.match(/view\.setVisible\((?:true|false)\)\s*;/gu)||[];
  assert.equal(writes.length,0,
    'the create path writes no visibility flag at all: the sync below owns it, and a hide here produced the pane nobody could show into: '+JSON.stringify(writes));
  assert.ok(shipped.includes('function parkWarmPane'),'the never-shown park stays a named function so its own tests can drive it');
});

/* Run 46516052978, Windows step 12, the sentence that ended the create-order theory: pane 2 was `widget:"shown"`,
 * held the rail rectangle, carried the shell's focus, produced a 62,694-byte painted screenshot and
 * `repair:"flag > resize > re-attach(done)"` — and its own document still said "hidden". Every flag in the product
 * can be right while Chromium draws nothing, and every flag can be wrong while Chromium draws the pane. The ladder
 * therefore asks the page the one question none of the flags answer: do requestAnimationFrame callbacks run. These
 * tests drive the real readPageFrameTruth and the real ladder around it.
 */
test('the frame question is bounded and says gone for a pane that has none',async()=>{
  const hung=fakeView('signal-a');hung.webContents.executeJavaScript=()=>new Promise(()=>{});
  assert.equal(await readPageFrameTruth(hung,25),'unreadable','a wedged renderer answers with a word, not with the main process waiting forever');
  const dead=fakeView('signal-b');dead.webContents.destroyed=true;
  assert.equal(await readPageFrameTruth(dead,25),'gone','a released view is not reported as an unpainted one');
  assert.equal(await readPageFrameTruth({webContents:{}},25),'gone','and a view that cannot run page script is the same honest sentence');
  const throwing=fakeView('signal-c');throwing.webContents.executeJavaScript=()=>{throw Error('Object has been destroyed')};
  assert.equal(await readPageFrameTruth(throwing,25),'unreadable','a synchronous throw is a reading, not an exception into the repair loop');
});

test('the frame question distinguishes a painted pane from one Chromium will not draw',async()=>{
  const drawn=fakeView('signal-a');drawn.webContents.visibility='hidden';drawn.webContents.painted=3;
  assert.deepEqual(await readPageFrameTruth(drawn,1400),{painted:3,visibility:'hidden',focus:false,journal:[]},
    'painted with visibility hidden is the disagreement run 46516052978 could only guess at');
  const parked=fakeView('signal-b');parked.webContents.visibility='hidden';parked.webContents.noFrames=true;parked.webContents.painted=0;
  const out=await readPageFrameTruth(parked,1400);
  assert.deepEqual([out.painted,out.visibility],[0,'hidden'],'a pane that is not composited says so with zero frames, whatever the widget flag claims');
  const asked=parked.webContents;
  assert.match(String(asked.lastScript||''),/requestAnimationFrame/u,'the read asks for frames, not for another copy of the visibility flag');
});

test('a repair writes the frame reading onto the pane and quotes it in the log',async()=>{
  const lines=[];const log={info:m=>lines.push(['info',String(m)]),warn:m=>lines.push(['warn',String(m)]),error:()=>{}};
  const view=fakeView('signal-a');view.__haituoVisible=true;view.webContents.visibility='hidden';view.webContents.painted=0;view.webContents.noFrames=true;
  view.webContents.journal=['visible@12','hidden@4031'];
  const queue=[];const timers={setTimeout:(fn,ms)=>{queue.push({fn,ms});return{}},clearTimeout(){}};
  const promise=repairPaneVisibility(view,'signal-a',log,{timers,read:()=>Promise.resolve('hidden'),delays:[10,20,30]});
  for(let guard=0;queue.length&&guard<50;guard+=1){const timer=queue.shift();timer.fn();await IMMEDIATE()}
  const result=await promise;
  assert.equal(result.outcome,'hidden');
  assert.deepEqual(view.__haituoFrameTruth,{painted:0,visibility:'hidden',focus:false,journal:['visible@12','hidden@4031']},
    'the reading lives on the view so the harness witness can carry it: '+JSON.stringify(view.__haituoFrameTruth));
  const warn=lines.find(([level])=>level==='warn');
  assert.match(warn[1],/frame=\{"painted":0,"visibility":"hidden"/u,'the giving-up line names the frame count, so the next run reads a mechanism instead of a mystery: '+warn[1]);
  assert.equal(view.webContents.frameCalls,1,'one frame read per repair, taken after the ladder is spent: '+view.webContents.frameCalls);
});

test('a repair that worked still says what the pane was doing while it was believed hidden',async()=>{
  const lines=[];const log={info:m=>lines.push(['info',String(m)]),warn:m=>lines.push(['warn',String(m)]),error:()=>{}};
  const view=fakeView('signal-a');view.__haituoVisible=true;view.webContents.visibility='hidden';view.webContents.painted=3;
  let reads=0;const queue=[];const timers={setTimeout:(fn,ms)=>{queue.push({fn,ms});return{}},clearTimeout(){}};
  const promise=repairPaneVisibility(view,'signal-a',log,{timers,read:()=>{reads+=1;if(reads>=2)view.webContents.visibility='visible';return Promise.resolve(reads<2?'hidden':'visible')},delays:[10,20,30]});
  for(let guard=0;queue.length&&guard<50;guard+=1){const timer=queue.shift();timer.fn();await IMMEDIATE()}
  await promise;
  const info=lines.find(([level,message])=>level==='info'&&/became visible after/u.test(message));
  assert.ok(info,'the success line exists at all: '+JSON.stringify(lines));
  assert.match(info[1],/frame=\{"painted":3,"visibility":"visible"/u,'the rung that worked is the control for the platform that did not: '+info[1]);
  const first=fakeView('signal-b');first.__haituoVisible=true;
  await repairPaneVisibility(first,'signal-b',{info:()=>{},warn:()=>{},error:()=>{}},{timers:{setTimeout:fn=>fn()},read:()=>Promise.resolve('visible'),delays:[10,20,30]});
  assert.equal(first.__haituoFrameTruth,undefined,'a pane that was never doubted is not billed for the read: '+first.webContents.frameCalls);
  assert.equal(first.webContents.frameCalls,0);
});

/* Run 46520964203, Windows step 12: the first frame reading of the shipped ladder came back `frame:"unreadable"`
 * while the very same pane had answered `document.visibilityState` three times. That is not a product fact, it is a
 * bug in the readout: the page-side deadline lived inside the requestAnimationFrame callback, so a pane that gets no
 * frames at all — which is precisely the case worth measuring — could never settle its own promise and collapsed
 * into the same word as "the renderer will not run script". These tests execute the shipped expression against
 * fake page environments, so all three answers are distinguished here rather than in a 20-minute CI run.
 */
test('the shipped frame expression separates "no frames" from "no script" from "frames but hidden"',async()=>{
  const shipped=fs.readFileSync(path.join(__dirname,'..','src','app','js','haituo-child-routes.js'),'utf8');
  const began=shipped.indexOf('const expression = "(async()=>{let painted=0,stopped=false;');
  assert.ok(began>0,'the expression must stay a single readable statement: '+began);
  const built=new Function(shipped.slice(began,shipped.indexOf('";',began)+2)+';return expression;')();
  assert.match(built,/setTimeout\(\(\)=>\{stopped=painted<3;done\(\)\},300\)/u,'the page-side budget must live outside the frame callback: '+built);
  const run=async({frames,frozen=false,visibility='hidden',journal=['hidden@12']})=>{
    const raf=fn=>{if(frames>0){frames-=1;setTimeout(fn,8)}};
    return new Function('requestAnimationFrame','setTimeout','performance','document','window',`return ${built}`)(
      raf,frozen?()=>{}:((fn,ms)=>setTimeout(fn,ms)),{now:()=>Date.now()%1000000},
      {visibilityState:visibility,hasFocus:()=>true},{__haituoVisibilityJournal:journal});
  };
  const composited=await run({frames:9,visibility:'visible'});
  assert.deepEqual([composited.painted,composited.stopped,composited.visibility],[3,false,'visible'],'a drawing pane says painted 3, stopped false: '+JSON.stringify(composited));
  assert.deepEqual(composited.journal,['hidden@12'],'and it carries the renderer\'s own visibility journal');
  assert.ok(composited.ms<300,'the frame count arrives inside the page budget, not after it: '+composited.ms);
  const hiddenButDrawing=await run({frames:9,visibility:'hidden'});
  assert.deepEqual([hiddenButDrawing.painted,hiddenButDrawing.stopped,hiddenButDrawing.visibility],[3,false,'hidden'],
    'painted while hidden is the disagreement this whole ladder exists to name: '+JSON.stringify(hiddenButDrawing));
  const starved=await run({frames:0});
  assert.deepEqual([starved.painted,starved.stopped],[0,true],'no frames at all is its own answer now, not "unreadable": '+JSON.stringify(starved));
  assert.ok(starved.ms>=280,'the starved reading waits for its budget, so the count is a real zero: '+starved.ms);
  const slow=await readPageFrameTruth({webContents:{isDestroyed:()=>false,executeJavaScript:()=>new Promise(()=>{})}},120);
  assert.equal(slow,'unreadable','a page that runs neither frames nor timers still costs one bounded word');
});
