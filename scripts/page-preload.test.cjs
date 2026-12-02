'use strict';
/*
Proof for src/app/js/haituo-page-preload.js — the door the injected page uses to reach the main process.

Why this file is the fix and not the protocol route: run 46394220306 measured, in the packaged app,

  pageErrorSummary  6× "Connecting to 'haituo-bridge://sync-signal-profile/' violates the following Content
                    Security Policy directive: \"connect-src 'self' https: wss: attachment: bundles: blob:\"."
                    plus the same refusal for boot-info, launch/refresh/stop-signal-profile
  badge             "海拓注入层未连上主程序：Failed to fetch"
  childDatabases    exists:false (launch-signal-profile was one of the refused calls, so no account ever started)

The policy lives in src/app/background.html:19, a file scripts/check-signal-frozen.py hashes byte-for-byte and
scans for Haituo markers, so it cannot be widened from here. IPC is not governed by CSP, which is how 1.6.9 worked.

Everything below loads the real file, not a copy of its text: require('electron') is intercepted, the publisher's
preload is replaced by a stand-in that does what a preload does — bind ipcRenderer methods at load time — and the
page gets a `window`. That makes each assertion a behaviour rather than a grep:
  * the door lands on the channel js/haituo-bridge.js:120 registers;
  * an in-process account relays Signal's own ipc calls while its bridge door stays direct;
  * a missing publisher preload is reported and does not take the door down;
  * without contextBridge the same object is still reachable from the page.
*/
const test = require('node:test').test;
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const Module = require('node:module');

const root = path.resolve(__dirname, '..');
const js = name => path.join(root, 'src', 'app', 'js', name);
const PRELOAD = js('haituo-page-preload.js');

function loadPreload({inprocess = false, profile = 'signal-1', bridge = 'available', publisherThrows = false, document: pageDocument = undefined} = {}) {
  const calls = [];
  const ipcRenderer = {
    invoke: (channel, ...args) => {
      calls.push({kind: 'invoke', channel, args});
      return Promise.resolve({ok: true, channel, seq: calls.length});
    },
    send: (channel, ...args) => {
      calls.push({kind: 'send', channel, args});
    },
    on: (channel, fn) => {
      calls.push({kind: 'on', channel, fn});
      return ipcRenderer;
    },
    once: (channel, fn) => {
      calls.push({kind: 'once', channel, fn});
      return ipcRenderer;
    },
    removeListener: (channel, fn) => {
      calls.push({kind: 'removeListener', channel, fn});
      return ipcRenderer;
    },
    removeAllListeners: channel => {
      calls.push({kind: 'removeAllListeners', channel});
      return ipcRenderer;
    },
  };
  const exposed = {};
  const contextBridge =
    bridge === 'available'
      ? {
          exposeInMainWorld: (name, value) => {
            if (typeof name !== 'string') throw TypeError('name must be a string');
            exposed[name] = value;
          },
        }
      : bridge === 'throws'
        ? {
            exposeInMainWorld: () => {
              throw Error('exposeInMainWorld is not available in this world');
            },
          }
        : undefined;
  // What a real publisher preload does at load: it keeps bound references to the ipcRenderer it was handed. The
  // relay only reaches Signal's own calls if wrapRenderer ran first, so this is the order probe.
  const signalPreload = {};
  const real = Module._load;
  const argv = process.argv.slice();
  process.argv = [
    argv[0],
    PRELOAD,
    ...(inprocess ? ['--caisheng-inprocess', `--caisheng-renderer-profile=${profile}`] : []),
  ];
  const hadWindow = 'window' in globalThis;
  const previousWindow = globalThis.window;
  const pageWindow = {};
  globalThis.window = pageWindow;
  // Step 2b writes the focus verdict onto <html data-haituo-focus>, so the fake has to be a document the real
  // file can actually write to. A missing document is a case of its own: the listener must survive it.
  const hadDocument = 'document' in globalThis;
  const previousDocument = globalThis.document;
  if (pageDocument !== undefined) globalThis.document = pageDocument;
  let exported;
  let thrown;
  try {
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return {ipcRenderer, contextBridge};
      if (request.endsWith(path.join('bundles', 'preload', 'wrapper.js'))) {
        if (publisherThrows) throw Error('Cannot find module bundles/preload/wrapper.js');
        signalPreload.invoke = ipcRenderer.invoke.bind(ipcRenderer);
        signalPreload.send = ipcRenderer.send.bind(ipcRenderer);
        return {};
      }
      return real.apply(this, arguments);
    };
    delete require.cache[PRELOAD];
    exported = require(PRELOAD);
  } catch (error) {
    thrown = error;
  } finally {
    Module._load = real;
    process.argv = argv;
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
    if (hadDocument) globalThis.document = previousDocument;
    else delete globalThis.document;
  }
  return {calls, exposed, signalPreload, state: exported && exported.state, thrown, page: pageWindow};
}

/* Step 2c gives the page two ipc requests of its own — the direct subscribe and the one pull of the saved
 * appearance — so every "the door made exactly this call" assertion below has to name which channel it means
 * instead of counting everything the fake recorded. */
const APPEARANCE_PULL = 'caisheng:get-translation-config';
const APPEARANCE_PUSH = 'caisheng:translation-config-changed';
const bridgeCalls = calls => calls.filter(call => call.channel === 'caisheng:bridge');
const appearanceCalls = calls => calls.filter(call => call.channel === APPEARANCE_PULL || call.channel === APPEARANCE_PUSH);

test('the preload exists and is the file the boot layer and the embedded view point at', () => {
  assert.ok(fs.existsSync(PRELOAD), 'src/app/js/haituo-page-preload.js must ship, or every window keeps a CSP-blocked bridge');
  const source = fs.readFileSync(PRELOAD, 'utf8');
  assert.match(source, /require\(path\.join\(__dirname, PUBLISHER_PRELOAD\)\)/u, 'Signal must stay the first thing this file loads, after the relay is installed');
  assert.match(source, /"caisheng:bridge"/u, 'and it must land on the channel js/haituo-bridge.js registers');
  assert.ok(
    source.indexOf('wrapRenderer(ipcRenderer)') < source.indexOf('require(path.join(__dirname, PUBLISHER_PRELOAD))'),
    'wrapRenderer has to run before the publisher preload binds ipcRenderer methods, or Signal keeps the unrelayed bindings',
  );
});

test('the page door calls the caisheng:bridge channel the main process already answers', async () => {
  const loaded = loadPreload();
  assert.equal(loaded.thrown, undefined, 'a preload that throws leaves the page with no door at all');
  assert.equal(loaded.state.signalPreload, 'loaded', "Signal's own preload must be chained");
  assert.equal(loaded.state.relay, 'not-requested', 'the shell window is not an in-process account, so nothing is relayed');
  assert.equal(loaded.state.door, 'contextBridge', 'the door is published into the page world');
  assert.equal(loaded.state.channel, 'caisheng:bridge');
  const door = loaded.exposed.haituoPageBridge;
  assert.equal(typeof door.call, 'function', 'window.haituoPageBridge.call is the only entry point the page needs');
  const answer = await door.call('boot-info', {probe: 1});
  assert.deepEqual(bridgeCalls(loaded.calls), [
    {kind: 'invoke', channel: 'caisheng:bridge', args: [{name: 'boot-info', payload: {probe: 1}}]},
  ], 'one invoke, the bridge channel, the {name,payload} envelope haituo-bridge.js unpacks');
  assert.equal(answer.ok, true, 'whatever the route returns reaches the page untouched');
  assert.equal(answer.channel, 'caisheng:bridge');
  assert.equal(loaded.state.profile, '', 'a shell window was not given an account id');
});

test('an in-process account relays Signal ipc calls but keeps its bridge door direct', async () => {
  const loaded = loadPreload({inprocess: true, profile: 'signal-ci-inprocess'});
  assert.equal(loaded.state.inprocess, true);
  assert.equal(loaded.state.profile, 'signal-ci-inprocess', 'the view says which account it belongs to');
  assert.equal(loaded.state.relay, 'wrapped', 'wrapRenderer must be applied to this page world');
  assert.equal(loaded.state.signalPreload, 'loaded', 'and Signal still gets its own preload afterwards');
  const door = loaded.exposed.haituoPageBridge;

  // Step 2b is the one subscription this preload makes for itself, and the relay is what turns its channel name
  // into the one the shell writes. Counted separately below because it is ours, not Signal's, and it must not be
  // mistaken for a relayed call.
  const subscriptions = loaded.calls.filter(call => call.kind === 'on');
  assert.deepEqual(
    subscriptions.map(call => call.channel),
    ['haituo-child-push:set-window-focus', APPEARANCE_PUSH],
    'the focus witness subscribes through the relay, so it hears haituo-inprocess-view-security.js instead of a channel nothing writes, while the appearance listener stays on the direct name main actually broadcasts',
  );
  const rest = () => loaded.calls
    .filter(call => call.kind !== 'on' && call.channel !== APPEARANCE_PULL)
    .map(call => [call.kind, call.channel, call.args]);

  assert.deepEqual(
    loaded.calls.filter(call => call.channel === APPEARANCE_PULL).map(call => call.kind),
    ['invoke'],
    'step 2c pulls the saved appearance with the raw invoke, so it reaches main rather than looping through the account relay',
  );

  // Signal's preload captured ipcRenderer.invoke before the wrap — that capture is what must be relayed.
  await loaded.signalPreload.invoke('caisheng:get-translation-config', 5);
  assert.deepEqual(
    rest(),
    [['invoke', 'haituo-child-invoke', [{channel: 'caisheng:get-translation-config', args: [5]}]]],
    'a Signal ipc call is relayed to the account backend instead of the shell',
  );

  await door.call('launch-signal-profile', {id: 'signal-ci-inprocess'});
  assert.deepEqual(rest()[1], ['invoke', 'caisheng:bridge', [{name: 'launch-signal-profile', payload: {id: 'signal-ci-inprocess'}}]], 'the bridge door was bound before the relay, so it reaches the parent route table rather than looping through the account');
});

test('a missing publisher preload is reported and does not take the door with it', async () => {
  const loaded = loadPreload({publisherThrows: true});
  assert.equal(loaded.thrown, undefined, 'a broken Signal preload must not throw out of the preload, which the page sees as a blank window');
  assert.equal(loaded.state.signalPreload, 'missing');
  assert.match(loaded.state.signalPreloadError, /Cannot find module bundles\/preload\/wrapper\.js/u, 'the reason is the sentence the packaged regression prints');
  assert.equal(loaded.state.door, 'contextBridge', 'the door is published regardless');
  await loaded.exposed.haituoPageBridge.call('boot-info');
  assert.deepEqual(bridgeCalls(loaded.calls), [{kind: 'invoke', channel: 'caisheng:bridge', args: [{name: 'boot-info', payload: null}]}]);
});

test('without a working contextBridge the same door is reachable on window', async () => {
  const loaded = loadPreload({bridge: 'throws'});
  assert.equal(loaded.state.door, 'window', 'the fallback keeps the transport alive when exposure is refused');
  const door = loaded.page.haituoPageBridge;
  assert.equal(typeof door.call, 'function', 'the page still has one function to call');
  await door.call('caisheng.get-translation-config');
  assert.deepEqual(bridgeCalls(loaded.calls), [
    {kind: 'invoke', channel: 'caisheng:bridge', args: [{name: 'caisheng.get-translation-config', payload: null}]},
  ]);
  assert.equal(loaded.page.haituoPagePreload.signalPreload, 'loaded', 'the status object travels with the door');
});

test('the injected renderer asks the door first and says which one it used', () => {
  const source = require(js('haituo-renderer.js')).source('signal-main');
  const doorAt = source.indexOf('window.haituoPageBridge');
  const fetchAt = source.indexOf('fetch(bridge + encodeURIComponent(name)');
  assert.ok(doorAt >= 0, 'the page must reach for the preload door, which is the only transport CSP permits');
  assert.ok(fetchAt >= 0, 'and keep the protocol route as a fallback for a page with no preload');
  assert.ok(doorAt < fetchAt, 'the door is tried before the fetch, or a CSP-refused page still reports Failed to fetch');
  assert.match(source, /haituo\.transport = "ipc"/u, 'the ipc answer is recorded');
  assert.match(source, /haituo\.transport = "protocol"/u, 'and so is the fallback, so a badge can tell them apart');
  assert.match(source, /未连上主程序（通道：" \+ haituo\.transport/u, 'a failure on screen names the door that failed, not just "Failed to fetch"');
  assert.match(source, /8 秒内没有回应 boot-info（通道："/u, 'so does the timeout');
});

/* Run 46465009368 read parentActive:false against childActive:true on both platforms. The cause was not a page
 * inventing focus: js/haituo-inprocess-view-security.js publishes Signal's own `set-window-focus` channel from
 * syncVisibility only, and nothing re-ran it when the shell window itself was focused or blurred, so a pane kept
 * the verdict it was given at selection time. ActiveWindowService holds that boolean (bundles/preload/main.js:31764
 * `isActive(){return this.#t?Date.now()<this.#i+15e3:…}`) and Signal suppresses notifications while it is true, so
 * the account stayed silent in the background. The pane now witnesses what it was told, and these tests are the
 * witness: the packaged gate reads it, and a gate that cannot see the push cannot tell a missing channel from a
 * correct one.
 */
test('an in-process pane records the focus verdicts the shell publishes', () => {
  const dataset = {};
  const loaded = loadPreload({inprocess: true, profile: 'signal-ci-inprocess', document: {documentElement: {dataset}}});
  const door = loaded.exposed.haituoPageBridge;
  assert.equal(loaded.state.focusPushes, 0, 'nothing has been published yet');
  const subscriptions = loaded.calls.filter(entry => entry.kind === 'on');
  assert.deepEqual(
    subscriptions.map(entry => entry.channel),
    ['haituo-child-push:set-window-focus', APPEARANCE_PUSH],
    'the relayed focus witness is still the first subscription and the direct appearance listener the second',
  );
  const published = subscriptions[0].fn;
  published(null, {args: [true]});
  assert.equal(loaded.state.focusPushes, 1);
  assert.equal(loaded.state.focusActive, true, 'the last verdict is kept, not just counted');
  assert.equal(dataset.haituoFocus, 'true', 'and the page world can read it with no door of its own');
  published(null, {args: [false]});
  assert.equal(loaded.state.focusPushes, 2);
  assert.equal(loaded.state.focusActive, false, 'a blur has to land: a stale true is what swallows the account’s notifications');
  assert.equal(dataset.haituoFocus, 'false');
  assert.deepEqual(
    {pushes: door.state().focusPushes, active: door.state().focusActive},
    {pushes: 2, active: false},
    'state() answers live, because the object contextBridge published is a snapshot taken at load',
  );
});

test('a shell window takes no focus witness, and a page with no document still keeps the door', () => {
  const shell = loadPreload();
  assert.deepEqual(
    shell.calls.filter(entry => entry.kind === 'on').map(entry => entry.channel),
    [APPEARANCE_PUSH],
    'the relay only exists for an in-process account, so no focus witness here — but the shell renders Signal messages of its own, so the bubble layer subscribes in it too',
  );
  assert.equal(shell.state.appearance, 'installed', 'and it reports having installed, not silently skipped');
  assert.equal(shell.state.focusPushes, 0);
  const blind = loadPreload({inprocess: true, document: undefined});
  assert.equal(blind.thrown, undefined, 'no writable <html> may take the preload down');
  assert.equal(blind.state.door, 'contextBridge', 'the door still lands');
  const subscription = blind.calls.find(entry => entry.kind === 'on');
  assert.ok(subscription, 'and the listener is still installed');
  assert.doesNotThrow(() => subscription.fn(null, {args: [true]}), 'so a push without a document must not throw into the ipc emitter');
  assert.equal(blind.state.focusActive, true, 'the count and value survive even when the marker cannot be painted');
});

/* The wiring, not the layer: a push that arrives through the listener this preload installed has to reach a real
 * <style> in the real document. This is the assertion that would have caught the upgrade dropping 1.6.9's page-side
 * bubble function along with the spliced preload it lived in.
 */
test('a config push through the preload own listener paints the page it was installed in', () => {
  const dataset = {};
  const doc = {
    documentElement: {dataset, append: node => doc.styles.push(node)},
    styles: [],
    createElement: tag => ({tagName: tag, id: '', textContent: ''}),
    getElementById: id => doc.styles.find(style => style.id === id) || null,
    querySelectorAll: selector => (selector.includes('--incoming') ? [] : doc.bubbles),
    addEventListener: () => {},
    bubbles: [{props: {}, dataset: {}, style: {setProperty: (n, v, p) => (doc.bubbles[0].props[n] = {value: v, priority: p || ''}), removeProperty: n => delete doc.bubbles[0].props[n]}}],
  };
  const previousDocument = 'document' in globalThis ? {value: globalThis.document} : null;
  let loaded;
  globalThis.document = doc;
  try {
    loaded = loadPreload({document: doc});
  } finally {
    if (previousDocument) globalThis.document = previousDocument.value;
    else delete globalThis.document;
  }
  assert.equal(loaded.state.appearance, 'installed', 'step 2c ran, and its status is readable from the page');
  assert.equal(loaded.state.appearanceError, '');
  const listener = loaded.calls.find(call => call.kind === 'on' && call.channel === APPEARANCE_PUSH);
  assert.ok(listener, 'on the direct channel main broadcasts, not a relayed name');
  globalThis.document = doc;
  try {
    listener.fn(null, {incomingBubbleColor: '#ff00aa', outgoingBubbleColor: '#00cc88', chatFontSize: 17});
    assert.equal(doc.styles.length, 1, 'the push produced the style element');
    assert.equal(doc.styles[0].id, 'haituo-signal-incoming-appearance', 'under the name the splice used');
    assert.match(doc.styles[0].textContent, /html body \.module-message--outgoing \.module-message__container\{background:#00cc88!important/u);
    assert.deepEqual(doc.bubbles[0].props.background, {value: '#00cc88', priority: 'important'}, 'and the bubble itself was painted, which is the half the class rule cannot do');
    assert.deepEqual(loaded.exposed.haituoPageBridge.appearance(), {pushes: 1, pulls: 1, applied: 1, bubbles: 1}, 'the door reports what the layer did, so a packaged regression can tell a missed push from an empty conversation');
    globalThis.window?.__haituoIncomingColorTimer?.close?.();
  } finally {
    if (previousDocument) globalThis.document = previousDocument.value;
    else delete globalThis.document;
  }
});
