'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
/* scripts/windows-multi-signal-check.cjs reads the page (document.visibilityState) and that is all it could say:
 * run 46473021331 reported pane signal-ci-multi-2 as hidden with every other field fine. Three different things
 * decide that sentence — bridge.syncVisibility's flag in the main process, Electron's own widget state, and the
 * shell window's ability to paint — so js/haituo-child-routes.js ships a read-only route that answers all three.
 * This suite drives those exact bytes: the function is sliced out of the shipped file, so a witness that stops
 * reporting one of the three causes goes red here rather than in a 20-minute CI run.
 */
const source=fs.readFileSync(path.join(__dirname,'..','src','app','js','haituo-child-routes.js'),'utf8');
function slice(name){
 const at=source.indexOf(`function ${name}() {`);
 assert.notEqual(at,-1,`${name} must stay a zero-argument function in js/haituo-child-routes.js`);
 /* Plain brace count: the witness body holds no braces inside a string, and test 7 below is what keeps that true,
  * because an unbalanced slice would make every other assertion read the wrong bytes. */
 let depth=0,end=-1;
 for(let i=source.indexOf('{',at);i<source.length;i++){
  if(source[i]==='{')depth+=1;
  else if(source[i]==='}'){depth-=1;if(!depth){end=i+1;break}}
 }
 assert.notEqual(end,-1,`${name} has to close`);
 /* The bound catches a runaway brace count (a string with an unmatched brace would swallow the rest of the file),
  * not a particular function length: the witness grew past 3000 bytes when run 46552205155 added `visiblePanes`, so
  * the number is headroom over the real size rather than a claim about how short a witness may be. */
 assert.ok(end-at<3100,'a slice of '+String(end-at)+' bytes is not this function any more');
 return source.slice(at,end);
}
const body=slice('paneWitness');
function run({views,selectedAccount,root}){
 return new Function('views','selectedAccount','mainWindow',`${body};return paneWitness();`)(views,selectedAccount,()=>root);
}
function view(id,{declared=false,bounds,visible,throws=false,url='file:///app/background.html'}={}){
 const object={__haituoVisible:declared,webContents:{getURL(){if(throws)throw Error('detached');return url}}};
 if(visible!==undefined)object.getVisible=()=>{if(throws)throw Error('widget gone');return visible};
 object.getBounds=()=>{if(throws)throw Error('no window');if(bounds===undefined)throw Error('no bounds');return bounds};
 return object;
}
const GEOMETRY={x:280,y:64,width:784,height:419,rightGap:200,bottomGap:317};
const ROOT={isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false,isFocused:()=>true,getContentBounds:()=>({width:1264,height:800})};

test('the witness names which pane the main process declared visible and the geometry it used',()=>{
 const views=new Map([
  ['signal-ci-multi-1',view('signal-ci-multi-1',{declared:false,bounds:{x:0,y:0,width:1264,height:800},visible:false})],
  ['signal-ci-multi-2',view('signal-ci-multi-2',{declared:true,bounds:{x:280,y:64,width:784,height:419},visible:true})],
 ]);
 const out=run({views,selectedAccount:{id:'signal-ci-multi-2',...GEOMETRY},root:ROOT});
 assert.equal(out.selected,'signal-ci-multi-2','the reader has to see who the main process believes is selected');
 assert.deepEqual(out.geometry,{x:280,y:64,width:784,height:419,rightGap:200,bottomGap:317});
 assert.deepEqual(out.panes.map(p=>[p.id,p.declared,p.widget]),[['signal-ci-multi-1',false,'hidden'],['signal-ci-multi-2',true,'shown']],
  'declared is what this process asked for and widget is what Electron holds: declared false with widget shown is a different bug than both false');
 assert.deepEqual(out.panes[1].bounds,{x:280,y:64,width:784,height:419},'the painted rectangle is the evidence the rail geometry arrived');
 assert.equal(out.paneCount,2);
 assert.deepEqual(out.panes.map(p=>p.overlap),[1,0],'the hidden full-window pane has the shown pane on its rectangle; the shown pane has nothing on its own');
 assert.equal(out.attachedViews,'unreadable','a window that cannot say how many views it holds is not reported as holding none');
});
test('a pane standing on another rectangle is named as the cover, and a parked one is not',()=>{
 // Run 46494328177, Windows: pane 2 was declared visible, Electron said shown, and its own page said hidden while
 // pane 1 still held the same {0,126,784,419}. `overlap` is that fact measured from the rectangles, not theorised.
 const views=new Map([
  ['signal-ci-multi-1',view('signal-ci-multi-1',{declared:false,bounds:{x:0,y:126,width:784,height:419},visible:true})],
  ['signal-ci-multi-2',view('signal-ci-multi-2',{declared:true,bounds:{x:0,y:126,width:784,height:419},visible:true})],
 ]);
 const out=run({views,selectedAccount:{id:'signal-ci-multi-2',...GEOMETRY},root:ROOT});
 assert.deepEqual(out.panes.map(p=>p.overlap),[1,1],'two panes Electron both calls shown on one rectangle: the witness says each is stood on');
 /* Run 46552205155 lost step 12 with three parked panes left `widget:"shown"` on the rail rectangle, which is the
  * one state in which the account the user switched to cannot paint. `visiblePanes` is that count in one field, so
  * the check script and the boot line both carry the invariant instead of leaving it to be read off five rows. */
 assert.equal(out.visiblePanes,2,'two visible panes on one rectangle is the failure, and the witness counts it');
 // The same pair after the hidden account keeps its size and gives up the visible slot — what syncVisibility now does.
 views.get('signal-ci-multi-1').getBounds=()=>({x:-784,y:0,width:784,height:419});
 views.get('signal-ci-multi-1').getVisible=()=>false;
 const parked=run({views,selectedAccount:{id:'signal-ci-multi-2',...GEOMETRY},root:ROOT});
 assert.deepEqual(parked.panes.map(p=>p.overlap),[0,0],'a hidden pane parked outside the content box stands on nothing, and says so');
 assert.equal(parked.visiblePanes,1,'and the steady state the rail must reach is exactly one visible pane on the rail');
 const root={...ROOT,contentView:{get children(){return [...views.values()]}}};
 const attached=run({views,selectedAccount:{id:'signal-ci-multi-2',...GEOMETRY},root}).attachedViews;
 assert.equal(attached.count,2);
 assert.deepEqual(attached.order.map(x=>[x.index,x.visible,x.isTarget]),[[0,false,false],[1,true,true]]);
 assert.deepEqual(attached.order[1].bounds,views.get('signal-ci-multi-2').getBounds());
});
test('a pane the main process never showed is separated from a window that cannot paint',()=>{
 const views=new Map([['signal-ci-multi-2',view('signal-ci-multi-2',{declared:false,visible:false})]]);
 const stuck=run({views,selectedAccount:{id:'signal-ci-multi-2',...GEOMETRY},root:ROOT});
 assert.deepEqual([stuck.panes[0].declared,stuck.panes[0].widget],[false,'hidden'],'nothing selected-but-hidden means syncVisibility never ran with this id');
 const shaded=run({views,selectedAccount:{id:'signal-ci-multi-2',...GEOMETRY},root:{...ROOT,isVisible:()=>false,isMinimized:()=>true}});
 assert.deepEqual([shaded.root.visible,shaded.root.minimized],[false,true],'a minimized window hides every pane no matter what the rail asked for');
 assert.equal(shaded.root.bounds.width,1264,'the content box is reported so a zero-geometry selection is visible as one');
});
test('nothing selected is said as nothing selected instead of an empty pane list',()=>{
 const views=new Map([['signal-ci-multi-1',view('signal-ci-multi-1',{declared:false,visible:false})]]);
 const out=run({views,selectedAccount:null,root:ROOT});
 assert.equal(out.selected,null);
 assert.equal(out.geometry,null,'without a selection there is no geometry, and the harness must not read a stale rectangle as a live one');
 assert.equal(out.root.focused,true);
});
test('a view that cannot answer is reported, never thrown',()=>{
 const views=new Map([
  ['gone',view('gone',{throws:true})],
  ['plain',view('plain',{bounds:{x:0,y:0,width:1,height:1},url:''})],
 ]);
 views.get('plain').getVisible=undefined;
 const out=run({views,selectedAccount:{id:'gone',...GEOMETRY},root:ROOT});
 assert.equal(out.panes[0].bounds,null,'a destroyed view has no rectangle; the witness says so instead of losing the other rows');
 assert.equal(out.panes[0].page,'(unreadable)');
 assert.equal(out.panes[1].widget,'unsupported','an Electron without getVisible() must not be reported as hidden');
 assert.equal(out.panes[1].page,'(none)','a view that has not loaded background.html is the other half of the blank-pane story');
});
test('a throwing getVisible is written down as unreadable',()=>{
 const views=new Map([['bad',view('bad',{declared:true,bounds:{x:0,y:0,width:9,height:9},visible:true})]]);
 views.get('bad').getVisible=()=>{throw Error('widget detached')};
 const out=run({views,selectedAccount:null,root:ROOT});
 assert.match(out.panes[0].widget,/^unreadable: widget detached/u);
});
test('no shell window at all is a witness row, not a crash',()=>{
 const views=new Map([['a',view('a',{declared:true,visible:true,bounds:{x:0,y:0,width:10,height:10}})]]);
 const out=run({views,selectedAccount:{id:'a',...GEOMETRY},root:null});
 assert.equal(out.root,null);
 assert.equal(out.panes[0].declared,true,'the declared flag is per view and stays readable with no window');
});
test('the witness only reads, is registered as a route, and carries no page content',()=>{
 assert.match(source,/registerRoute\(`child-panes`, paneWitness\)/u,'the harness reaches it through window.Haituo.call, so it has to be a route');
 for(const forbidden of [/setVisible\s*\(/u,/[. ]__haituoVisible\s*=(?!=)/u,/selectedAccount\s*=(?!=)/u,/\bthrow\b/u,/focus\s*\(\s*\)/u]){
  assert.equal(forbidden.test(body),false,`a witness that could ${forbidden} could also make a failing test pass`);
 }
 const views=new Map([['a',view('a',{declared:true,visible:true,bounds:{x:0,y:0,width:10,height:10},url:'file:///app/background.html?x=1'})]]);
 const out=run({views,selectedAccount:{id:'a',...GEOMETRY},root:ROOT});
 const keys=new Set();(function walk(value){if(value&&typeof value==='object'){for(const key of Object.keys(value)){keys.add(key);walk(value[key])}}})(out);
 for(const leak of ['innerText','text','html','token','password','key','message','cookie'])assert.equal(keys.has(leak),false,`the witness must not carry ${leak}: it is collected into CI evidence`);
 assert.deepEqual(Object.keys(out.panes[0]),['id','declared','widget','bounds','page','repair','born','forced','overlap'],'the row is a fixed shape so a harness can read it by index');
  /* `born` is the Windows question of run 46529710946: a pane hidden at birth cannot be shown into, so every row has
   * to say whether it was parked visible (warm) or hidden from the start. */
  assert.equal(out.panes[0].born,'hidden','a pane that parkWarmPane never touched is reported as born hidden');
 assert.equal(out.panes[0].repair,null,'a pane no repair loop has touched says so instead of inventing a history');
 assert.deepEqual(out.panes[0].page,'background','a pane on background.html is the product case; anything else is said in full');
});
/* Run 46537550736, Windows step 12: every pane read born:"warm" — parkWarmPane had done its job — and the selected
 * one still answered painted:0 / visibilityState:"hidden", because showing a pane whose Electron flag is already up
 * is not a state change and so is not a notification. syncVisibility now forces a real hide/raise in exactly that
 * case and stamps the view; the witness has to carry the stamp, or the next run still cannot tell a pane that was
 * toggled from one that was only asked politely. It is undefined for every other pane, which JSON.stringify drops,
 * so the five-account line this field rides on stays the length it was.
 */
test('a pane whose show had to be forced is named, and a healthy row carries no extra characters',()=>{
 const views=new Map([
  ['a',view('a',{declared:true,visible:true,bounds:{x:0,y:0,width:10,height:10}})],
  ['b',view('b',{declared:true,visible:true,bounds:{x:0,y:0,width:10,height:10}})],
 ]);
 const out=run({views,selectedAccount:{id:'a',...GEOMETRY},root:ROOT});
 assert.equal(out.panes[0].forced,undefined,'a pane shown the ordinary way is not reported as forced');
 assert.ok(!JSON.stringify(out.panes).includes('forced'),'and the log line a five-account step prints gains nothing: '+JSON.stringify(out.panes[0]));
 views.get('b').__haituoForcedShow=true;
 const forced=run({views,selectedAccount:{id:'b',...GEOMETRY},root:ROOT});
 assert.equal(forced.panes[1].forced,1,'the pane the rail had to toggle says so on its own row');
 assert.equal(forced.panes[0].forced,undefined,'and the stamp belongs to the pane that was toggled, not to its neighbour');
});

test('the witness repeats the repair ladder it ran, so a CI failure names the last action tried',()=>{
 // The whole point of the ladder in repairPaneVisibility is a readout: which action was applied last before the page
 // still answered hidden. It lives on the view, so the witness has to carry it out or the run is back to theorising.
 const views=new Map([
  ['a',view('a',{declared:true,visible:true,bounds:{x:0,y:0,width:10,height:10}})],
  ['b',view('b',{declared:true,visible:true,bounds:{x:0,y:0,width:10,height:10}})],
 ]);
 views.get('b').__haituoRepairTrail=['flag','resize','re-attach(done)'];
 const out=run({views,selectedAccount:{id:'b',...GEOMETRY},root:ROOT});
 assert.equal(out.panes[0].repair,null,'a pane that was never repaired is not given a history: '+out.panes[0].repair);
 assert.equal(out.panes[1].repair,'flag > resize > re-attach(done)','the trail is joined in order so one field tells the whole history: '+out.panes[1].repair);
});

/* Run 46516052978, Windows step 12: pane 2 had `widget:"shown"`, the right rectangle, the shell's focus, a painted
 * 62,694-byte screenshot and `repair:"flag > resize > re-attach(done)"` — and its own page still said
 * `document.visibilityState:"hidden"`. Nothing in that sentence says whether Chromium was drawing the pane at all,
 * which is the difference between a lost visibility push and a child window that is genuinely not composited. The
 * ladder now asks the pane that question (js/haituo-child-routes.js:readPageFrameTruth) and the witness carries the
 * answer for the selected pane only, because a frame reading for a parked account would be read as a product claim.
 */
test('the selected pane carries the frame truth the repair last read, and an untouched pane carries nothing',()=>{
 const views=new Map([
  ['a',view('a',{declared:true,visible:true,bounds:{x:0,y:0,width:10,height:10}})],
  ['b',view('b',{declared:true,visible:true,bounds:{x:0,y:0,width:10,height:10}})],
 ]);
 assert.equal(run({views,selectedAccount:{id:'a',...GEOMETRY},root:ROOT}).frame,null,
  'a pane no repair has questioned is reported as never questioned, not as painted or unpainted');
 views.get('b').__haituoFrameTruth={painted:3,visibility:'hidden',focus:true,journal:['visible@12','hidden@4031']};
 const out=run({views,selectedAccount:{id:'b',...GEOMETRY},root:ROOT});
 assert.deepEqual(out.frame,{painted:3,visibility:'hidden',focus:true,journal:['visible@12','hidden@4031']},
  'painted 3 with visibility hidden is the disagreement the next run has to be able to read: '+JSON.stringify(out.frame));
 views.get('a').__haituoFrameTruth={painted:0,visibility:'visible'};
 assert.deepEqual(run({views,selectedAccount:{id:'b',...GEOMETRY},root:ROOT}).frame.visibility,'hidden',
  'the reading is taken for the selected pane, not for whichever view happens to hold one');
 /* scripts/windows-multi-signal-check.cjs quotes this whole object inside a 2600-byte sentence, and the per-pane
  * rectangles are what push the tail off the end: run 46516052978 carried a witness and the artifact still lost the
  * frame reading. So the field has to sit ahead of the list, which is a fact about byte order, not style. */
 const order=Object.keys(run({views,selectedAccount:{id:'b',...GEOMETRY},root:ROOT}));
 assert.ok(order.indexOf('frame')<order.indexOf('panes'),'frame must survive a truncated quote: '+order.join(','));
});
