'use strict';
/*
Right-click → menu → action → menu gone, proven against the code we actually ship on 8.36.0.

This suite used to slice Signal's legacy context-menu component out of bundles/preload/main.js — literally
`source.indexOf('function EL({ariaLabel:')` up to `source.indexOf('    var DL, XBt,')` — and run that slice in a
vm fed with eleven hand-built mangled dependencies (AL, DL, kL, XBt, OL, ZBt, YBt, $Bt, zD, eVt, e_, n). Two
things were wrong with it: every one of those identifiers is re-mangled by the publisher, so none of them exist
in the 8.36.0 bundle any more (both anchors measure -1), and the component was never ours, so a green run proved
Signal's own code rather than anything Haituo ships.

On the injection layer the same user-visible behaviour has a different, stable route. The single page-level
contextmenu listener in the 8.36.0 bundle (byte 6812977, inside the SignalCI block) reads
`!editable && !selection && !link && !lightboxImage && e.preventDefault()`: Signal keeps the menu for itself only
when there is nothing to copy, so a right click that does have a live selection reaches webContents as
'context-menu', and js/haituo-context-menu.js — installed by haituo-boot.js for the main window and by
haituo-child-routes.js for embedded views — builds the native menu whose actions run against that exact view.
So the click is now dispatched inside a document that mimics the 8.36.0 message DOM (module-message__text /
__container--incoming / __author-avatar-container / module-message__action all occur verbatim in the new
bundle) and drives our injected string from haituo-renderer.js plus haituo-context-menu.js. Nothing depends on
a vendor local again, which is what makes this survive the next upgrade.

One claim needed correcting rather than dropping: that listener is React code inside a bundle jsdom never
boots, so an early revision of this file asserted event.defaultPrevented on the dispatched click and failed on
every test. The half this suite can and must prove is the one we shipped — js/haituo-context-menu.js cancels the
default menu exactly when it pops its own, and leaves the page alone when it has nothing to add — asserted
through the params the harness hands the handler, while the existence of Signal's gating listener is pinned in
the bytes by the preflight below.

Assertion count before: 4 (popup window, action label rendered, action ran once, menu removed). After: 4 for the
same meanings, plus the copy-image gating, the no-menu case and the static preflight at the bottom that proves
the anchors themselves.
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
  // emit() counts the cancels instead of leaving the property unset, so the suite can assert "never called"
  // and "called exactly once" against the same number rather than reading undefined for the case that did
  // nothing at all. Without this the empty-surface test passes for the wrong reason.
  return{contents,owner,opened,listenerCount:()=>listeners.length,destroy:()=>{destroyed=true},emit(params){params.preventDefaults=0;for(const listener of listeners.slice())listener({preventDefault(){params.preventDefaults+=1}},params)}};
}
// One right click, both halves of the ported chain. First the page half: the click is dispatched against the
// real message DOM and must come back uncanceled, because a contextmenu listener of our own would suppress
// Electron's 'context-menu' event and take the whole menu down with it. Then the view half: webContents hands
// the params to js/haituo-context-menu.js, which may cancel the default menu only when it is showing its own.
function rightClick(state,ui,target,params){
  const event=new state.win.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:params.x,clientY:params.y});
  target.dispatchEvent(event);
  assert.equal(event.defaultPrevented,false,'our injected layer must add no page-level contextmenu handler: cancelling the click there is how Electron stops seeing it');
  ui.emit(params);
  assert.equal(ui.opened.length,1,'the right click must open exactly one menu');
  assert.equal(params.preventDefaults,1,'and popping a menu is what earns the preventDefault, never twice for one click');
  return ui.opened[0];
}
const labels=menu=>menu.items.map(item=>item.label);
const pick=(menu,label)=>{const item=menu.items.find(entry=>entry.label===label);assert.ok(item,'the menu must offer '+label+', it offered: '+labels(menu).join(', '));return item};

test('right-clicking an attachment inside the actual message DOM opens the copy-image menu on the owning window',async()=>{
  const state=page(),ui=menus();
  // canCopyImage() in js/haituo-context-menu.js only offers 复制图片 when nothing is selected: the selection is
  // what Signal's own listener needed to let the click reach webContents, and a live selection means the user
  // wants those words, not the picture.
  const menu=rightClick(state,ui,state.block.querySelector('.module-message__simple-attachment'),{mediaType:'image',hasImageContents:true,selectionText:'',srcURL:'attachment://v2/photo?key=private&disposition=attachment',x:17,y:29,editFlags:{canCopy:true}});
  assert.equal(menu.popupWith.window,ui.owner,'the menu belongs to the window that owns the view, not to whatever is focused');
  assert.ok(labels(menu).includes('复制图片'),'the image action must be offered, saw: '+labels(menu).join(', '));
  await pick(menu,'复制图片').click();
  assert.deepEqual(menu.calls,[['copyImageAt',17,29]],'the action runs against the clicked view at the clicked point');
  menu.close();
  assert.equal(menu.closed,true,'opening the menu for a message always leaves a way to dismiss it');
  // Same attachment, words selected: 复制 wins and the image action steps aside, so one click can never copy
  // something other than what the user highlighted.
  const selected=menus();
  const other=rightClick(state,selected,state.block.querySelector('.module-message__simple-attachment'),{mediaType:'image',hasImageContents:true,selectionText:SELECTION,srcURL:'attachment://v2/photo?key=private&disposition=attachment',x:17,y:29,editFlags:{canCopy:true}});
  assert.ok(!labels(other).includes('复制图片'),'a live selection keeps the copy target, saw: '+labels(other).join(', '));
  assert.ok(labels(other).includes('复制'),'and the plain copy action is what is offered instead');
});

test('a plain-text message keeps copy and refuses anything that would edit the transcript',async()=>{
  const state=page(),ui=menus();
  // A selection inside a bubble is not an input: Electron hands canPaste/canSelectAll anyway, and the handler
  // gates both on isEditable, so the menu a user gets over a message is copy and nothing else.
  const menu=rightClick(state,ui,state.block.querySelector('.module-message__text'),{isEditable:false,selectionText:SELECTION,editFlags:{canCopy:true,canSelectAll:true,canPaste:true}});
  assert.deepEqual(labels(menu),['复制'],'a selection outside an input offers copy only, saw: '+labels(menu).join(', '));
  await pick(menu,'复制').click();
  assert.deepEqual(menu.calls,[['copy']]);
  menu.close();assert.equal(menu.closed,true);
  // The same handler over a real composer keeps the whole edit set, which is what makes the line above a gate
  // rather than a missing feature.
  const edit=menus();
  const composer=rightClick(state,edit,state.block.querySelector('.module-message__text'),{isEditable:true,selectionText:SELECTION,editFlags:{canCopy:true,canSelectAll:true,canPaste:true,canEditRichly:true}});
  assert.deepEqual(labels(composer),['复制','粘贴','粘贴为纯文本','全选'],'an editable surface keeps paste, paste-as-plain and select-all, saw: '+labels(composer).join(', '));
});

test('an empty surface is left to the renderer message menu instead of popping over the bubble',async()=>{
  const state=page(),ui=menus();
  const event=new state.win.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:5,clientY:5});
  state.block.querySelector('.module-message__action').dispatchEvent(event);
  assert.equal(event.defaultPrevented,false,'nothing of ours touches the click before webContents decides');
  const params={editFlags:{},selectionText:'',mediaType:'none'};
  ui.emit(params);
  assert.equal(ui.opened.length,0,'no items means no menu: the page keeps its own message menu');
  assert.equal(params.preventDefaults,0,'…and that requires leaving the default untouched, or Signal would show two menus');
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

/* ============================================================================ the inline settings panel
 * Why the panel's real-DOM proof sits in this file: the settings panel is injected page code, so the only honest
 * place to mount it is a realm that hands back real DOM objects. Run 46537550736 is what forced this. CI's
 * macOS product check opened the panel on a built app and reported two failures — COLOR-INPUTS-VALID saw no
 * colour input at all, DRAWERS-EXPAND-COLLAPSE found one drawer instead of the whole stack — and the page's own
 * log named the cause: `TypeError: select.children.forEach is not a function`, thrown out of setSelected while
 * renderBody() was still building the 其他快捷键 drawer. Everything below that row was never created, and the
 * user saw a half panel with nothing on screen to say why.
 *
 * The logic suite (scripts/settings-panel.test.cjs) had run this same code for weeks and stayed green, because
 * its fixture gives every element `this.children = []` — a plain array, which does have forEach. That is a
 * fixture answering on the DOM's behalf: a <select>'s children is an HTMLCollection, and an HTMLCollection has
 * no forEach in jsdom, in Chrome, or in Electron. The first two assertions below pin that fact about the realm
 * itself, so the suite cannot silently return to trusting an array-shaped stand-in.
 *
 * The third proof is the one the same run exposed from the other side. haituo-renderer.js's door turns a
 * main-process refusal into a *resolved* {ok:false,error} (every other caller in the injected world reads that
 * shape), so a save refused by haituo-settings.js's stale-key guard arrives as a value, not an exception. The
 * panel's call() is what converts it back into a thrown error; asserting it in a real realm — where the checkbox
 * really fires change and the footer button really runs saveAll — is what proves 保存设置 cannot read as saved
 * while the file kept the old key.
 */
const {panelScript}=require('../src/app/js/haituo-settings-panel.js');
const REFUSAL='已保存的密钥占位信息已过期，本次设置未保存；请重新打开设置后再试，原配置已保留';
const BASE_CONFIG={myLanguage:'zh',targetLanguage:'en',blockChineseOutgoing:true,autoTranslateIncoming:true,backTranslationEnabled:true,groupBackTranslationEnabled:true,hideTranslationBox:false,screenshotEnabled:false,screenshotCopyEnabled:false,telegramTranslationEnabled:false,chatTranslationProvider:'google-free',inputTranslationProvider:'google-free',translateShortcut:'triple-space',refreshShortcut:'ctrl-r',outgoingBubbleColor:'#2c6bed',incomingBubbleColor:'#e6dfcf',chatTextColor:'#111827',incomingBubbleLinked:true,brandBadgeText:'SVIP',openaiApiProfiles:[],translationPools:{primary:[],backup:[]},screenshotApiPool:[],__v:7};
// A page realm, not a mimic: the panel string is evaluated inside jsdom's own window, so every node it builds
// and every collection it reads back are the real thing. The door is the only stand-in, and it answers with the
// shape haituo-renderer.js answers with — a resolved value, never a rejection.
function panelRealm(options={}){
  const dom=new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>',{pretendToBeVisual:true,runScripts:'outside-only'});
  const win=dom.window;
  const store=Object.assign({},options.config||BASE_CONFIG);
  const calls=[];
  win.Haituo={
    call(name,payload){
      calls.push({name,payload});
      if(name==='get-translation-config')return Promise.resolve(Object.assign({},store));
      if(name==='set-translation-config'){
        if(options.refuse)return Promise.resolve({ok:false,error:REFUSAL});
        const patch=Object.assign({},payload);delete patch.__v;Object.assign(store,patch);
        return Promise.resolve({ok:true,config:Object.assign({},store)});
      }
      return Promise.resolve({ok:true});
    }
  };
  win.eval(panelScript());
  const api=win.Haituo.settings;
  assert.ok(api,'the panel string must publish window.Haituo.settings in a plain page realm');
  return{win,api,store,calls,saved:()=>calls.filter(entry=>entry.name==='set-translation-config'),status:()=>win.document.querySelector('.psStatus')?.textContent||'',flush:()=>api.state.queue.catch(()=>{})};
}
// Document-order markers, chosen because each one sits behind a row that had to be built: if renderBody() is cut
// off anywhere above them, they are simply absent. A count would only say "fewer", and a count can be re-tuned
// to pass; an element that never got created cannot.
const MARKERS=['[data-haituo-settings-group="backtranslation"]','[data-haituo-settings-group="shortcuts"]','[data-haituo-profiles-drawer]','[data-haituo-shot-drawer]','[data-haituo-settings-group="voice"]','[data-haituo-uninstall]','[data-haituo-settings-group="appearance"]','[data-haituo-translation-status]'];

test('the panel string meets a real DOM: an HTMLCollection has no forEach, which is what broke the product check',()=>{
  const realm=panelRealm();
  const select=realm.win.document.createElement('select');
  select.appendChild(realm.win.document.createElement('option'));
  assert.equal(select.children.forEach,undefined,'the realm must be the one that broke the shipped code: if children grows a forEach here, this suite stops proving anything');
  assert.ok(select.children instanceof realm.win.HTMLCollection,'a <select>\'s children is an HTMLCollection in a real DOM');
});

test('opening the panel in a real DOM renders the whole 1.6.9 section stack, not the rows above the crash',async()=>{
  const realm=panelRealm();
  assert.doesNotThrow(()=>realm.win.eval('window.Haituo.settings.open()'),'mount() must survive a real <select>: on 46537550736 it threw out of setSelected and left the panel truncated');
  await new Promise(done=>realm.win.setTimeout(done,0));
  const panel=realm.win.document.getElementById('haituo-settings-panel');
  assert.ok(panel,'the panel must be in the document');
  assert.equal(realm.status(),'','a clean open has nothing to report — this line is where a swallowed render failure would surface: '+realm.status());
  for(const marker of MARKERS)assert.ok(panel.querySelector(marker),'the section stack must reach '+marker+', so nothing above it may throw');
  // The two product gates that went red on the built app, asserted here so they fail in a commit instead.
  const colors=[...panel.querySelectorAll('input[type=color]')];
  assert.ok(colors.length>=3,'the appearance drawer must offer its colour inputs, saw '+colors.length);
  for(const input of colors){
    assert.match(input.value,/^#[0-9a-f]{6}$/iu,'a real DOM rewrites an invalid colour to #000000, so the shipped value must be a bare hex: '+input.dataset.haituoSetting);
    assert.match(input.getAttribute('value')||'',/^#[0-9a-f]{6}$/iu,'and the attribute the check reads must carry the same hex');
  }
  // setSelected had to have actually walked the options: the stored language is what the select answers with.
  const target=panel.querySelector('select[data-haituo-setting="targetLanguage"]');
  assert.ok(target,'发送目标语言 must be a real select');
  assert.equal(target.value,'en','and it must show the configured language, which only happens if the options were iterated');
  assert.equal([...target.querySelectorAll('option')].filter(node=>node.hasAttribute('selected')).length,1,'exactly one option may carry the selected attribute');
  // Every drawer starts collapsed (fix204) and opens from its summary, which is what DRAWERS-EXPAND-COLLAPSE drives.
  const drawers=[...panel.querySelectorAll('details')];
  assert.ok(drawers.length>=MARKERS.length-1,'the collapsed drawer stack must be the shipped stack, saw '+drawers.length);
  for(const drawer of drawers){
    assert.equal(drawer.open,false,'a drawer may not arrive open on screen');
    drawer.open=true;assert.equal(drawer.open,true,'and must expand from its summary: '+drawer.querySelector('summary')?.textContent);
    drawer.open=false;assert.equal(drawer.open,false,'and collapse again');
  }
});

test('a refused save reads as a refusal in a real DOM, never as 设置已保存',()=>{
  const realm=panelRealm({refuse:true});
  realm.win.eval('window.Haituo.settings.open()');
  const panel=realm.win.document.getElementById('haituo-settings-panel');
  // The row path: one click on a switch, and the panel's own status line must carry the main process's reason.
  const box=panel.querySelector('input[type=checkbox][data-haituo-setting="telegramTranslationEnabled"]');
  assert.ok(box,'the Telegram switch must be on screen');
  box.click();
  return realm.flush().then(()=>{
    assert.ok(realm.saved().length,'the click must have asked the main process to write');
    assert.match(realm.status(),/本次设置未保存/u,'the status line must say the write was refused, it said: '+realm.status());
    assert.equal(realm.store.telegramTranslationEnabled,false,'and the refused value must not have landed in the config the door holds');
    // The footer path: 保存设置 is the button the user reads as final, and the door hands its refusal back as a
    // resolved {ok:false} — the exact shape that used to fall through to 设置已保存.
    const save=[...panel.querySelectorAll('.psFooter button')].find(node=>node.textContent==='保存设置');
    assert.ok(save,'the footer must keep its 保存设置 button');
    // Run 46545362437: this line was red because the button's write never reached state.queue, so the wait below
    // resolved while the Save was still in flight and the status read 正在保存…. Naming the queue here means a
    // future red says the shipped ordering broke, not that the harness waited for the wrong thing.
    const queued=realm.api.state.queue;
    save.click();
    assert.notEqual(realm.api.state.queue,queued,'pressing 保存设置 must chain onto the panel queue, the way a row switch does');
    return realm.flush().then(()=>{
      assert.match(realm.status(),/^设置保存失败/u,'pressing 保存设置 against a refusing main process must not report success, it reported: '+realm.status());
      assert.ok(realm.status().includes(REFUSAL),'and it must give the user the reason the main process answered with');
      assert.ok(realm.saved().length>=2,'the button must really have reached the door');
    });
  });
});

/* Run 46542309508, integrate step 7: the same real-DOM fact bit this file a second time in the commit that added
 * it, and this hit sat on the 保存设置 button itself — poolButtons ran scope.querySelectorAll(...).filter(...) and a
 * NodeList has no filter, so collectVisible() threw before it collected a single field. That is not a harness
 * detail: it means the built app's Save button has never once worked on this line, and the logic suite could not
 * see it because its fixture hands back plain arrays. Everything below is the cheapest proof that would have said
 * so — a drawer built from a real config, a pause flag that exists only on a real <button>, and collect()
 * answering instead of throwing.
 */
test('a pool row collected from a real DOM keeps the pause flag its button shows',async()=>{
  const config=Object.assign({},BASE_CONFIG,{translationPools:{primary:[{provider:'openai',apiKey:'fixture-key',endpoint:'https://fixture.invalid/v1',model:'fixture-model',enabled:false}],backup:[]}});
  const realm=panelRealm({config});
  realm.win.eval('window.Haituo.settings.open()');
  await new Promise(done=>realm.win.setTimeout(done,0));
  const drawer=realm.win.document.getElementById('haituo-settings-panel').querySelector('[data-haituo-pool="primary"]');
  assert.ok(drawer,'the primary drawer must exist, or the pool path below is never walked');
  const toggle=drawer.querySelector('button[data-haituo-pool-toggle]');
  assert.ok(toggle,'a pool row must carry its pause button: '+drawer.querySelector('legend')?.textContent);
  assert.equal(toggle.getAttribute('data-haituo-pool-toggle'),'resume','and a disabled entry has to read as resumable on screen');
  // Set the panel's own config snapshot back to live without re-rendering: that is the stale-store case 1.6.9's
  // Save answered by trusting the form, and it is what makes the button load-bearing here — with the flag coming
  // from cfg() this assertion would pass even if pauseFlags read nothing at all.
  realm.api.state.cfg.translationPools.primary[0].enabled=true;
  let patch=null;
  assert.doesNotThrow(()=>{patch=realm.api.collect()},'collectVisible() must survive a real NodeList in poolButtons/pauseFlags');
  assert.equal(patch.translationPools.primary.length,1,'the row must be collected, not dropped: '+JSON.stringify(patch.translationPools));
  assert.equal(patch.translationPools.primary[0].enabled,false,'the on-screen pause wins over a stale stored flag: '+JSON.stringify(patch.translationPools.primary[0]));
  assert.equal(patch.translationPools.primary[0].apiKey,'fixture-key','and the row keeps the fields its inputs really hold');
});

/* ------------------------------------------------------- static preflight (needs no page, only the load above)
 * The old suite failed silently because the vendor identifiers it sliced had already been renamed. These
 * assertions make the equivalent failure loud, and they are the evidence the anchors quoted above are real.
 * Wording matters: this file requires jsdom at the top, so "no page" is not "no dependency" — the byte gate that
 * runs on a machine without jsdom lives in scripts/settings-panel.test.cjs ('no page module iterates a DOM
 * collection as if it were an array'), and everything below is the CI-side double-check.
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
  assert.ok(bundle.includes('addEventListener(`contextmenu`'),'and the replacement anchor — the page listener that gates the native menu — must be present');
  // The other direction of the same fact: if our page string ever learns to cancel contextmenu itself, every
  // test above still passes while the shipped product loses its menu, because Electron stops emitting the
  // event. Nothing in the injected world may own that click.
  assert.ok(!rendererSource.includes('contextmenu'),'haituo-renderer.js must not touch the contextmenu event');
  assert.ok(!readJs('haituo-child-routes').includes("addEventListener('contextmenu'"),'nor may the child-route injector');
  // The panel's real-DOM proofs above need jsdom; this one only needs bytes, so a runner without the QA
  // dependency still cannot ship the shape that truncated the panel on 46537550736.
  const panel=readJs('haituo-settings-panel');
  assert.ok(/function setSelected\(select, value\)/u.test(panel),'the panel module must keep its own selection writer');
  assert.equal(panel.indexOf('.children.forEach('),-1,'no DOM collection this panel walks may be iterated as an array');
  assert.ok(/Array\.prototype\.forEach\.call\(/u.test(panel),'collections go through Array.prototype, which is what makes a real HTMLCollection work');
  // A malformed marker does not fail quietly: querySelector throws, and on run 46542309508 one stray quote in
  // '[data-haituo-uninstall"]' took the mount test down for a reason that had nothing to do with the panel. Each
  // marker is a bare attribute selector, so its grammar is cheap to pin here — a typo then names itself instead of
  // surfacing as a parse error from inside jsdom, and a renamed attribute fails as "the panel no longer emits X".
  for(const marker of MARKERS){
    assert.match(marker,/^\[[a-z][a-z0-9-]*(="[a-z0-9-]+")?\]$/u,'MARKERS must stay single balanced attribute selectors, saw '+marker);
    const attribute=/^\[([a-z][a-z0-9-]*)/u.exec(marker)[1];
    assert.ok(panel.includes(attribute),'the panel must still emit '+attribute+', which '+marker+' is looking for');
  }
});
