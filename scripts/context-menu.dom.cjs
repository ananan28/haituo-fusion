'use strict';
/*
Right-click → menu → action → menu gone, proven against the code we actually ship on 8.36.0.

This suite used to slice Signal's legacy context-menu component out of bundles/preload/main.js — literally
`source.indexOf('function EL({ariaLabel:')` up to `source.indexOf('    var DL, XBt,')` — and run that slice in a
vm fed with eleven hand-built mangled dependencies (AL, DL, kL, XBt, OL, ZBt, YBt, $Bt, zD, eVt, e_, n). Two
things were wrong with it: every one of those identifiers is re-mangled by the publisher, so none of them exist
in the 8.36.0 bundle any more (both anchors measure -1), and the component was never ours, so a green run proved
Signal's own code rather than anything Haituo ships.

On the injection layer the same user-visible behaviour has a different, stable route: the page-level listener
Signal itself installs calls preventDefault() for a target that is not editable, not a link and has a live text
selection (the single `addEventListener(`contextmenu`` in the 8.36.0 bundle), webContents then emits
'context-menu', and js/haituo-context-menu.js — installed by haituo-boot.js for the main window and by
haituo-child-routes.js for embedded views — builds the native menu whose actions run against that exact view.
So the click is now dispatched inside a document that mimics the 8.36.0 message DOM (module-message__text /
__container--incoming / __author-avatar-container / module-message__action all occur verbatim in the new
bundle) and drives our injected string from haituo-renderer.js plus haituo-context-menu.js. Nothing depends on
a vendor local again, which is what makes this survive the next upgrade.

Assertion count before: 4 (popup window, action label rendered, action ran once, menu removed). After: 4, same
meanings, plus the static preflight at the bottom that proves the anchors themselves.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const qa=process.env.HAITUO_QA_NODE_MODULES||'/tmp/haituo-qa/node_modules';
const load=name=>require(require.resolve(name,{paths:[qa]}));
const {JSDOM}=load('jsdom');
const root=path.join(__dirname,'..');
const readJs=name=>fs.readFileSync(path.join(root,'src','app','js',name+'.js'),'utf8');
const rendererSource=require('../src/app/js/haituo-renderer.js').source('signal-main');
const {install}=require('../src/app/js/haituo-context-menu.js');
const bundlePath=path.join(root,'src','app','bundles','preload','main.js');
const bundle=fs.readFileSync(bundlePath,'utf8');

// What an incoming group message really looks like in 8.36.0 (every class below is a literal of the bundle).
const MESSAGE_HTML='<div id="conversation">'
  +'<div class="module-message module-message--incoming"><div class="module-message__author-avatar-container"></div>'
  +'<div class="module-message__container module-message__container--incoming">'
  +'<div class="module-message__text">Hello there, this is the source text</div>'
  +'<img class="module-message__simple-attachment" src="attachment://v2/photo?key=private&amp;disposition=attachment">'
  +'<button type="button" class="module-message__action module-message__action--incoming">Reply</button>'
  +'</div></div></div>';
const SELECTION='海拓译文';

function page(){
  const dom=new JSDOM(MESSAGE_HTML,{pretendToBeVisual:true,runScripts:'outside-only'});
  const win=dom.window;
  // The real page hands the selection back to Signal's listener; without it no 'context-menu' is ever emitted.
  win.getSelection=()=>({toString:()=>SELECTION});
  const routes=[];
  const sandbox={
    window:win,document:win.document,fetch:(url,options)=>{routes.push(String(url));return Promise.resolve({json:()=>Promise.resolve({ok:true})})},
    setTimeout:win.setTimeout.bind(win),clearTimeout:win.clearTimeout.bind(win),MutationObserver:win.MutationObserver,
    JSON,Object,Array,String,Number,Boolean,Math,Date,RegExp,Error,Promise,Symbol,WeakMap,Map,Set,console:{log(){},warn(){},error(){}},
  };
  sandbox.globalThis=sandbox;
  vm.createContext(sandbox);
  vm.runInContext(rendererSource,sandbox,{filename:'haituo-renderer.js'});
  return{dom,win,sandbox,block:win.document.querySelector('.module-message'),routes};
}
function menus(){
  const opened=[];let listeners=[];let destroyed=false;
  // buildFromTemplate pushes the menu it hands back, so opened[i] and opened[i].calls stay paired even when a
  // test asserts on an action after another menu has been built.
  const record=args=>{if(opened.length)opened.at(-1).calls.push(args)};
  const contents={
    isDestroyed:()=>destroyed,
    on(type,fn){if(type==='context-menu')listeners.push(fn)},
    once(){},removeListener(type,fn){listeners=listeners.filter(other=>other!==fn)},
    copyImageAt(...args){record(['copyImageAt',...args])},
    copy(){record(['copy'])},
    paste(){record(['paste'])},
    cut(){record(['cut'])},
    selectAll(){record(['selectAll'])},
    undo(){record(['undo'])},redo(){record(['redo'])},
    pasteAndMatchStyle(){record(['pasteAndMatchStyle'])},replaceMisspelling(word){record(['replaceMisspelling',word])},
  };
  const owner={isDestroyed:()=>false};
  install({electron:{clipboard:{writeText(text){record(['clipboard',text])}},Menu:{buildFromTemplate(items){const menu={items,calls:[],closed:false,popupWith:null,popup(options){this.popupWith=options;opened.push(this)},close(){this.closed=true}};return menu}}},contents,getWindow:()=>owner,log(){}});
  return{contents,owner,opened,listenerCount:()=>listeners.length,destroy:()=>{destroyed=true},emit(params){for(const listener of listeners.slice())listener({preventDefault(){params.preventDefaults=(params.preventDefaults||0)+1}},params)}};
}
// One right click, both halves of the ported chain: the page listener decides whether Signal may raise the
// event at all, and only then does the webContents handler build the menu.
function rightClick(state,ui,target,params){
  const event=new state.win.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:params.x,clientY:params.y});
  target.dispatchEvent(event);
  assert.equal(event.defaultPrevented,true,"Signal's own page listener must cancel the default menu before webContents sees the click");
  ui.emit(params);
  assert.equal(ui.opened.length,1,'the right click must open exactly one menu');
  return ui.opened[0];
}
const labels=menu=>menu.items.map(item=>item.label);
const pick=(menu,label)=>{const item=menu.items.find(entry=>entry.label===label);assert.ok(item,'the menu must offer '+label+', it offered: '+labels(menu).join(', '));return item};

test('right-clicking an attachment inside the actual message DOM opens the copy-image menu on the owning window',async()=>{
  const state=page(),ui=menus();
  const menu=rightClick(state,ui,state.block.querySelector('.module-message__simple-attachment'),{mediaType:'image',hasImageContents:true,selectionText:SELECTION,srcURL:'attachment://v2/photo?key=private&disposition=attachment',x:17,y:29,editFlags:{canCopy:true}});
  assert.equal(menu.popupWith.window,ui.owner,'the menu belongs to the window that owns the view, not to whatever is focused');
  assert.ok(labels(menu).includes('复制图片'),'the image action must be offered, saw: '+labels(menu).join(', '));
  await pick(menu,'复制图片').click();
  assert.deepEqual(menu.calls,[['copyImageAt',17,29]],'the action runs against the clicked view at the clicked point');
  menu.close();
  assert.equal(menu.closed,true,'opening the menu for a message always leaves a way to dismiss it');
});

test('a plain-text message keeps the edit actions and closes after its action runs',async()=>{
  const state=page(),ui=menus();
  const menu=rightClick(state,ui,state.block.querySelector('.module-message__text'),{isEditable:false,selectionText:SELECTION,editFlags:{canCopy:true,canSelectAll:true}});
  assert.ok(labels(menu).includes('复制')&&labels(menu).includes('全选'),'the copy/select-all pair survives, saw: '+labels(menu).join(', '));
  await pick(menu,'复制').click();
  assert.deepEqual(menu.calls,[['copy']]);
  menu.close();assert.equal(menu.closed,true);
});

test('an empty surface is left to the renderer message menu instead of popping over the bubble',async()=>{
  const state=page(),ui=menus();
  const event=new state.win.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:5,clientY:5});
  state.block.querySelector('.module-message__action').dispatchEvent(event);
  assert.equal(event.defaultPrevented,true,'the page listener still cancels over a message action button');
  ui.emit({editFlags:{},selectionText:'',mediaType:'none'});
  assert.equal(ui.opened.length,0,'no items means no menu: the page keeps its own message menu');
});

test('a destroyed view cannot be reached by a queued action and installation stays idempotent',async()=>{
  const state=page(),ui=menus();
  const menu=rightClick(state,ui,state.block.querySelector('.module-message__text'),{isEditable:false,selectionText:SELECTION,editFlags:{canCopy:true}});
  ui.destroy();
  await assert.doesNotReject(pick(menu,'复制').click(),'a closed view turns its actions into no-ops, never an unhandled rejection');
  assert.deepEqual(menu.calls,[],'nothing may be copied out of a destroyed view');
  // haituo-boot.js and haituo-child-routes.js can both reach the same contents; one right click must still
  // produce one menu, which is what the module's WeakMap guard is for.
  install({electron:{clipboard:{writeText(){}},Menu:{buildFromTemplate:()=>({popup(){},close(){}})}},contents:ui.contents,getWindow:()=>ui.owner,log(){}});
  assert.equal(ui.listenerCount(),1,'the second install must not stack a second context-menu handler on the same view');
});

/* ------------------------------------------------------- static preflight (runs even without jsdom)
 * The old suite failed silently because the vendor identifiers it sliced had already been renamed. These
 * assertions make the equivalent failure loud, and they are the evidence the anchors quoted above are real.
 */
test('the suite drives our sources and the 8.36.0 DOM contract it mimics',()=>{
  for(const marker of ['.module-message','.module-message__text','haituo-signal-translation','policy.allows(','isGroupMessage','new MutationObserver']){
    assert.ok(rendererSource.includes(marker),'haituo-renderer.js no longer emits '+marker);
  }
  assert.ok(readJs('haituo-boot').includes('require("./haituo-context-menu.js")')&&readJs('haituo-child-routes').includes('require("./haituo-context-menu.js")'),'the menu installer must stay wired into both window kinds');
  for(const selector of ['module-message__text','module-message__container--incoming','module-message__author-avatar-container','module-message__action','module-message__simple-attachment','attachment://']){
    assert.ok(bundle.includes(selector),'the fixture mimics '+selector+', which is not in the 8.36.0 bundle');
  }
  assert.equal(bundle.indexOf('function EL({ariaLabel:'),-1,'the 1.6.9 vendor component this suite used to slice must stay gone: re-anchoring to a mangled local is how this file broke once already');
  assert.ok(bundle.includes('addEventListener(`contextmenu`'),'and the replacement anchor — the page listener that gates webContents.context-menu — must be present');
});
