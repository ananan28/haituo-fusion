'use strict';
/*
Why this suite exists — measured, not theorised.

Run 46397524964 (packaged Windows, scripts/inprocess-native-check.cjs, step 10) got the bridge door working:
transport=ipc, door=contextBridge, Signal's own preload loaded, badge "海拓 1.7.5 · Signal 8.36.0 · Electron
44.1.0", and five checks that had been red for the whole port turned green. Two stayed red, both for one cause:

  CHILD-VIEW-BOOTSTRAP-AND-SQL  "Child profile never reached an initialized renderer. Embedded pages seen: []"
  CHILD-PROFILE-REFRESH         "Refreshed embedded renderer did not initialize"

`view.webContents.loadURL()` has exactly one caller in the port — bridge.ready() — and that runs only when the
child process sends `{type:'haituo-bridge-ready'}` over its pipe. Nothing in 1.7.5 ever sent that frame: 1.6.9
spliced it into Signal's own `ready` handler immediately after `await Vv` (sql.initialize), using bundle-internal
`haituoBuildRendererConfig()` and `Q().messages`. `bundles/**` is byte-frozen now, so installChildSide() rebuilds
the frame by reading the publisher's own public channels (get-config, locale-data, …) when that same core tells
the main process it loaded. The same splice also retargeted the core's `ipcRenderer.sendSync('get-config'|…)`,
which is how an embedded page learns its own account's config and translations; installMain() rebuilds that by
registering our listener immediately after each of the publisher's, since Electron runs listeners in registration
order and the last `event.returnValue` write is the one sendSync returns.

So the two halves below are the whole handshake, and this file is the only place it is asserted. The fake
ipcMain is a real EventEmitter with Electron's sendSync semantics, and the first test proves that shape before
anything relies on it — a harness that does not demonstrate its own assumptions would let a wrong ordering
"pass" forever.
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const childRoutes = require('../src/app/js/haituo-child-routes.js');

const CHANNELS = ['get-config', 'locale-data', 'locale-display-names', 'country-display-names', 'OS.getClassName', 'get-user-data-path'];

function makeIpcMain() {
  const ipcMain = new EventEmitter();
  ipcMain.setMaxListeners(0);
  const handles = new Map();
  ipcMain.handle = (channel, fn) => { handles.set(channel, fn); };
  ipcMain.removeHandler = channel => { handles.delete(channel); };
  ipcMain.__handles = handles;
  return ipcMain;
}

// Electron's sendSync: emit runs every listener synchronously, then the return value is read. A handler that
// awaits first writes too late and is ignored.
function sendSync(ipcMain, channel, sender) {
  const event = { sender, senderFrame: { url: 'file:///background.html' }, returnValue: undefined, reply() {} };
  ipcMain.emit(channel, event);
  return event.returnValue;
}

async function until(predicate, ms = 1500) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return predicate();
}

function makeLog() {
  const lines = [];
  return {
    lines,
    info: message => lines.push({ level: 'info', message: String(message) }),
    warn: message => lines.push({ level: 'warn', message: String(message) }),
    error: message => lines.push({ level: 'error', message: String(message) }),
    text: () => lines.map(line => line.message).join('\n'),
  };
}

/* ---------------------------------------------------------------------------- the harness proves itself */
test('the fake ipcMain has the ordering semantics the port now depends on', () => {
  const ipcMain = makeIpcMain();
  ipcMain.on('get-config', event => { event.returnValue = 'first'; });
  ipcMain.on('get-config', event => { event.returnValue = 'second'; });
  assert.equal(sendSync(ipcMain, 'get-config', { id: 1 }), 'second', 'a listener registered later must win the synchronous answer');
  const slow = makeIpcMain();
  slow.on('get-config', async event => { await Promise.resolve(); event.returnValue = 'too-late'; });
  assert.equal(sendSync(slow, 'get-config', { id: 1 }), undefined, 'a handler that awaits cannot answer sendSync, which is why the announce has to wait for it');
  const nobody = makeIpcMain();
  assert.equal(nobody.listenerCount('locale-data'), 0, 'a channel nobody registers is observable as such, so it can be skipped instead of waited out');
});

/* --------------------------------------------------------------------- child side: the announce frame */
function makeChildHarness({ config, configDelay = false, handlers = {} } = {}) {
  const log = makeLog();
  const ipcMain = makeIpcMain();
  const sent = [];
  const emits = {};
  const proc = new EventEmitter();
  proc.connected = true;
  proc.killed = false;
  proc.exitCode = null;
  proc.pid = 4242;
  proc.send = (payload, callback) => { sent.push(payload); callback && callback(null); };
  // Publishers registered by Signal's own bundle, in the shape 8.36.0 has them. Replacing the listener rather
  // than stacking a second one: the core registers each of these channels exactly once, and askSync() settles on
  // the first write, so a second listener here would test the harness instead of the port.
  const publishers = new Map();
  const register = (channel, value) => {
    const previous = publishers.get(channel);
    previous && ipcMain.removeListener(channel, previous);
    emits[channel] = 0;
    const listener = event => {
      emits[channel] += 1;
      if (configDelay) { Promise.resolve().then(() => { event.returnValue = value }); return }
      event.returnValue = value;
    };
    publishers.set(channel, listener);
    ipcMain.on(channel, listener);
  };
  register('get-config', config === undefined ? { userDataPath: '/userdata/signal-child', developer: { caishengEnabled: true } } : config);
  register('locale-data', { messages: { hello: '你好' }, locale: 'zh-CN' });
  register('country-display-names', { US: '美国' });
  register('OS.getClassName', 'Haituo');
  register('get-user-data-path', '/userdata/signal-child');
  for (const [channel, value] of Object.entries(handlers)) register(channel, value);
  const ctx = {
    profile: 'signal-child',
    electron: { ipcMain, app: { exit() {}, quit() {} } },
    mainWindow: () => ({ webContents: { id: 9, getURL: () => 'file:///background.html', send() {} } }),
    settings: { read: () => ({}), childSnapshot: () => ({}) },
    log,
  };
  const timers = { setTimeout: () => ({ unref() {} }), clearTimeout() {} };
  const relay = childRoutes.installChildSide({ process: proc, ctx, backend: null, log, timers });
  return { ipcMain, proc, sent, emits, log, ctx, relay, register };
}

test('the child announces its own backend when Signal reports the app loaded', async () => {
  const harness = makeChildHarness();
  assert.equal(harness.sent.length, 0, 'nothing is announced before the core says it is up');
  harness.ipcMain.emit('signal-app-loaded', { sender: harness.ctx.mainWindow().webContents, reply() {} });
  assert.equal(await until(() => harness.sent.length === 1), true, `the announce frame must reach the pipe:\n${harness.log.text()}`);
  const frame = harness.sent[0];
  assert.equal(frame.type, 'haituo-bridge-ready', 'the parent only loads an embedded view on this exact frame type');
  assert.equal(frame.config.userDataPath, '/userdata/signal-child', 'the frame carries this account’s own userDataPath');
  assert.deepEqual(Object.keys(frame.sync).sort(), ['OS.getClassName', 'country-display-names', 'get-user-data-path', 'locale-data'].sort(), 'every sync channel this build answers travels with the frame');
  assert.equal(frame.sync['locale-data'].messages.hello, '你好', 'the embedded page gets this account’s translations, not the shell’s');
  assert.match(harness.log.text(), /SQL ready/, 'the log says in words that the backend is up, because that sentence is the proof in a CI artifact');
});

test('the announce happens once and reads each publisher channel exactly once', async () => {
  const harness = makeChildHarness();
  const event = { sender: harness.ctx.mainWindow().webContents, reply() {} };
  harness.ipcMain.emit('signal-app-loaded', event);
  assert.equal(await until(() => harness.sent.length === 1), true, 'first frame arrives');
  harness.ipcMain.emit('signal-app-loaded', event);
  harness.ipcMain.emit('signal-app-loaded', event);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(harness.sent.length, 1, 'a second loadURL for the same view would wipe the account that just opened, so the frame must not repeat');
  assert.equal(harness.emits['get-config'], 1, 'the config channel is read once — these handlers have side effects, emitting twice is not a probe');
  assert.equal(harness.emits['locale-data'], 1, 'locale-data is read once for the same reason');
});

test('a channel this core does not register is skipped, not waited out', async () => {
  const harness = makeChildHarness();
  assert.equal(harness.ipcMain.listenerCount('locale-display-names'), 0, '8.36.0 measures as never asking for locale-display-names, so the child has no such handler');
  harness.ipcMain.emit('signal-app-loaded', { sender: harness.ctx.mainWindow().webContents, reply() {} });
  assert.equal(await until(() => harness.sent.length === 1), true, `an absent optional channel must not stall the frame:\n${harness.log.text()}`);
  assert.equal('locale-display-names' in harness.sent[0].sync, false, 'the skipped channel is simply not in the payload');
  assert.match(harness.log.text(), /locale-display-names/, 'the run says which channels this build has no handler for, instead of failing one silently');
});

test('an async get-config is awaited, which is the shape 8.36.0 actually registers', async () => {
  const harness = makeChildHarness({ configDelay: true });
  harness.ipcMain.emit('signal-app-loaded', { sender: harness.ctx.mainWindow().webContents, reply() {} });
  assert.equal(harness.sent.length, 0, 'the frame must not be sent on the synchronous pass alone');
  assert.equal(await until(() => harness.sent.length === 1), true, `askSync must resolve when the handler answers on a later microtask:\n${harness.log.text()}`);
  assert.equal(harness.sent[0].config.userDataPath, '/userdata/signal-child');
});

test('a backend that answers without a userDataPath announces nothing and says why, then retries', async () => {
  const harness = makeChildHarness({ config: { developer: {} } });
  harness.ipcMain.emit('signal-app-loaded', { sender: harness.ctx.mainWindow().webContents, reply() {} });
  assert.equal(await until(() => harness.log.lines.length > 0), true);
  assert.equal(harness.sent.length, 0, 'bridge.ready() rejects a config with no userDataPath, so sending it would be a lie');
  assert.match(harness.log.text(), /no userDataPath/, 'the child writes the reason in words rather than leaving a blank pane unexplained');
  // The same account, now with its database opened: the guard must still allow the frame, or the account never loads.
  harness.register('get-config', { userDataPath: '/userdata/signal-child' });
  harness.ipcMain.emit('signal-app-loaded', { sender: harness.ctx.mainWindow().webContents, reply() {} });
  assert.equal(await until(() => harness.sent.length === 1), true, 'a failed announce must not consume the one chance an embedded view has to load');
});

test('a child whose process has no ipcMain still watches its pipe and sends nothing', () => {
  const log = makeLog();
  const sent = [];
  const proc = new EventEmitter();
  proc.connected = true; proc.killed = false; proc.exitCode = null; proc.pid = 1;
  proc.send = payload => sent.push(payload);
  let exits = 0;
  const ctx = {
    profile: 'signal-child',
    electron: { app: { exit() { exits += 1 }, quit() {} } },
    mainWindow: () => null,
    settings: { read: () => ({}) },
    log,
  };
  assert.doesNotThrow(() => childRoutes.installChildSide({
    process: proc, ctx, backend: null, log,
    timers: { setTimeout: () => ({ unref() {} }), clearTimeout() {} },
  }), 'the announce watches signal-app-loaded on ipcMain; with no ipcMain it must be absent, not an exception at startup');
  assert.equal(sent.length, 0, 'nothing is announced that the parent cannot act on');
  proc.emit('disconnect');
  assert.equal(exits, 1, 'the orphan guard from the same region is untouched by the new handshake');
});

/* ---------------------------------------------------------------------- parent side: sendSync answers */
function makeMainHarness({ registerPublishersBefore = true } = {}) {
  const log = makeLog();
  const ipcMain = makeIpcMain();
  const app = new EventEmitter();
  app.exit = () => {};
  app.quit = () => {};
  const publisher = (channel, value) => ipcMain.on(channel, event => { event.returnValue = value });
  const installs = () => {
    publisher('get-config', { userDataPath: '/userdata/signal-main' });
    publisher('locale-data', { messages: { hello: 'shell' } });
    publisher('get-user-data-path', '/userdata/signal-main');
    publisher('OS.getClassName', 'Haituo');
  };
  registerPublishersBefore && installs();
  const routes = [];
  const result = childRoutes.install({
    profile: 'signal-main',
    electron: { app, ipcMain, session: { fromPartition: () => ({ protocol: { registerStringProtocol() {}, registerBufferProtocol() {}, interceptStringProtocol() {} } }) }, webContents: { getAllWebContents: () => [] }, shell: { openExternal: async () => {} } },
    settings: { read: () => ({}), snapshot: () => ({}), apply: () => ({ ok: true }), redact: value => value, hooks: {} },
    mainWindow: () => null,
    windows: [],
    log,
    bridge: { addRoute: name => routes.push(name) },
  });
  !registerPublishersBefore && installs();
  const embed = id => {
    const contents = new EventEmitter();
    contents.id = id;
    contents.getURL = () => '';
    contents.isDestroyed = () => false;
    contents.loadURL = async () => {};
    contents.send = () => {};
    const view = { webContents: contents, setBounds() {}, setVisible() {}, __haituoMedia: { dispose() {} } };
    result.state.bridge.register(id, view);
    return view;
  };
  return { ipcMain, log, result, views: result.state.views, embed, publisher, bridge: result.state.bridge };
}

test('an embedded view is answered from its own account, and every other page from the core', () => {
  const harness = makeMainHarness({ registerPublishersBefore: false });
  const view = harness.embed('signal-1');
  harness.bridge.ready('signal-1', { userDataPath: '/userdata/signal-1', theme: 'dark' }, { 'locale-data': { messages: { hello: '账号一' } }, 'OS.getClassName': 'Haituo' });
  assert.equal(view.webContents.getURL(), '', 'this fake never records the loadURL, the point of the frame is checked in the packaged gate');
  assert.equal(sendSync(harness.ipcMain, 'get-config', view.webContents).userDataPath, '/userdata/signal-1', 'the embedded page must not be handed the shell config');
  assert.equal(sendSync(harness.ipcMain, 'get-user-data-path', view.webContents), '/userdata/signal-1');
  assert.deepEqual(sendSync(harness.ipcMain, 'locale-data', view.webContents).messages, { hello: '账号一' }, '1.6.9 retargeted locale-data too: an embedded account speaks its own language');
  assert.equal(sendSync(harness.ipcMain, 'get-config', { id: 777 }).userDataPath, '/userdata/signal-main', 'the shell window keeps Signal’s own answer untouched');
  assert.equal(sendSync(harness.ipcMain, 'locale-data', { id: 777 }).messages.hello, 'shell');
});

test('the retarget works whichever order the core registers its handlers in', () => {
  for (const registerPublishersBefore of [true, false]) {
    const harness = makeMainHarness({ registerPublishersBefore });
    const view = harness.embed(`signal-${registerPublishersBefore ? 'early' : 'late'}`);
    harness.bridge.ready(view.webContents.id, { userDataPath: '/userdata/owned' }, {});
    assert.equal(sendSync(harness.ipcMain, 'get-config', view.webContents).userDataPath, '/userdata/owned',
      `publishers registered ${registerPublishersBefore ? 'before' : 'after'} our layer must both end up answered by it`);
  }
});

test('an embedded view that asks before its backend answered keeps the core reply and says so', () => {
  const harness = makeMainHarness();
  const view = harness.embed('signal-2');
  assert.equal(sendSync(harness.ipcMain, 'get-config', view.webContents).userDataPath, '/userdata/signal-main',
    'the wrong account on screen is still better than a blank pane, which is what 1.6.9 did');
  assert.match(harness.log.text(), /signal-2 asked get-config before its backend answered/, 'but the invariant break is written down where a person can read it');
});

test('registering a view labels its page as the embedded account for the injector', () => {
  const harness = makeMainHarness();
  const view = harness.embed('signal-3');
  assert.equal(view.webContents.__haituoChildProfile, 'signal-3',
    'js/haituo-boot.js:inject reads this label; without it the child page got the shell’s rail and the shell’s switches');
});
