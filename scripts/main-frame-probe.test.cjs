'use strict';
/*
Which pages the injection layer is allowed to mount on, and what happens when Electron stops answering.

This predicate is load-bearing in a way that is easy to miss: it is the only thing between "every account in the
shell has translations, a panel and a rail" and "nothing mounted". Two failures have already shipped from it.

  * CI run 46383524639: `contents.isMainFrame is not a function` on Electron 44.1.0. attach() threw it out of the
    window hook and inject() returned inside its own catch, so the packaged app came up with haituo:"undefined",
    bootMarker:null, shell:false — a green build of a product that did nothing.
  * The substitute, `getType() === 'window'`, is right about a window and wrong about an embedded account:
    haituo-child-routes.js:801 shows a child Signal profile as a WebContentsView, whose type is 'browserView'.
    Accepting only 'window' means a second account opens as bare Signal, which is the multi-account feature this
    release exists to keep.

So the rules asserted below are: window/browserView/offscreen are ours, a <webview> guest and a remote frame are
not, isMainFrame() may confirm but never veto a view, and when Electron offers no probe at all the answer is to
inject — a page mounted twice is visible and survivable, a page never mounted is a dead product.
*/
const {test}=require('node:test'),assert=require('node:assert/strict');
const {isMainFrameContents,describeContents}=require('../src/app/js/haituo-contents.js');

const contents=(type,extra={})=>Object.assign({getType:()=>type,getURL:()=>'file:///App/Signal/background.html'},extra);

test('an embedded account is a page of ours, a guest is not',()=>{
  for(const type of ['window','browserView','offscreen']){
    assert.equal(isMainFrameContents(contents(type)),true,type+' must be injected — a child Signal profile is a '+type);
  }
  assert.equal(isMainFrameContents(contents('webview')),false,'a <webview> guest belongs to haituo-wa-resident.js');
  assert.equal(isMainFrameContents(contents('remote')),false,'a devtools/remote frame is not our page');
});

test('isMainFrame() can confirm a page but never veto an embedded account',()=>{
  // The window contents Electron hands the browser-window-created hook measured missing the method entirely; a
  // later runtime may answer false for a view, which must not be the reason an account has no translation.
  assert.equal(isMainFrameContents(contents('browserView',{isMainFrame:()=>true})),true);
  assert.equal(isMainFrameContents(contents('browserView',{isMainFrame:()=>false})),true,'the type still says this is a page we own');
  assert.equal(isMainFrameContents(contents('webview',{isMainFrame:()=>true})),true,'a frame that says it is main is believed');
  assert.equal(isMainFrameContents(contents('webview',{isMainFrame:()=>false})),false);
});

test('a runtime with no probe at all is injected, not skipped',()=>{
  assert.equal(isMainFrameContents({getURL:()=>'file:///x'}),true,'no isMainFrame, no getType: mount');
  assert.equal(isMainFrameContents(contents(null)),true,'Electron returns null for a type on a frame going away');
  assert.equal(isMainFrameContents(null),false,'but there is no page to mount at all');
  assert.equal(isMainFrameContents({isDestroyed:()=>true,getType:()=>'window'}),true,'the predicate does not own the destroyed check');
});

test('a probe that throws is reported once and answers inject',()=>{
  const notes=[];
  const boom={get getType(){throw Error('getType is gone in this runtime')}};
  assert.equal(isMainFrameContents(boom,message=>notes.push(message)),true);
  assert.deepEqual(notes,['main-frame probe failed: getType is gone in this runtime'],'the reason reaches the boot log instead of vanishing');
});

test('describeContents says what the runtime offered, using only safe reads',()=>{
  const full=describeContents(contents('browserView',{executeJavaScript:()=>Promise.resolve()}));
  assert.match(full,/type=browserView/);
  assert.match(full,/api=getType,getURL,executeJavaScript/);
  assert.equal(describeContents(null),'no contents');
  assert.equal(describeContents({}),'type=? url=? api=none','a contents offering nothing is still describable');
  const dying={getType(){throw Error('destroyed')},getURL(){throw Error('destroyed')}};
  assert.equal(describeContents(dying),'type=? url=? api=getType,getURL','a frame that refuses to answer is listed as offering the API, with no values');
});
