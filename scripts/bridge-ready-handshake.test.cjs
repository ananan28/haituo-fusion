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
the frame by reading the publisher's own public channels (get-config, locale-data, …) at the same moment the splice
used — this process' own SQLCipher file existing. The same splice also retargeted the core's
`ipcRenderer.sendSync('get-config'|…)`, which is how an embedded page learns its own account's config and
translations; installMain() rebuilds that by registering our listener immediately after each of the publisher's,
since Electron runs listeners in registration order and the last `event.returnValue` write is the one sendSync
returns.

So the two halves below are the whole handshake, and this file is the only place it is asserted. The fake
ipcMain is a real EventEmitter with Electron's sendSync semantics, and the first test proves that shape before
anything relies on it — a harness that does not demonstrate its own assumptions would let a wrong ordering
"pass" forever.
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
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
function makeChildHarness({ config, configDelay = false, handlers = {}, registerConfig = true, userDataPath = '', existsSync = null, timers = null } = {}) {
  const log = makeLog();
  const ipcMain = makeIpcMain();
  const sent = [];
  const emits = {};
  const proc = new EventEmitter();
  // The exact shape a child profile's own `process` has, because installChildSide passes `process` — not a
  // ChildProcess — to sendToChild: `connected` once the launcher asked for an ipc fd, and `exitCode`/`killed`
  // left UNSET. Setting exitCode here (it used to be `null`, the ChildProcess value) is how fifteen local tests
  // passed while run 46406871433's packaged child could not send a single frame.
  proc.connected = true;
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
  const defaultConfig = config === undefined ? { userDataPath: '/userdata/signal-child', developer: { caishengEnabled: true } } : config;
  register('get-config', defaultConfig);
  if (!registerConfig) {
    // The state a real child is in for the first seconds of its life: the publisher has not reached the line that
    // registers its handlers yet, so an embedded page asking now would get the shell's answer.
    const listener = publishers.get('get-config');
    listener && ipcMain.removeListener('get-config', listener);
    publishers.delete('get-config');
  }
  register('locale-data', { messages: { hello: '你好' }, locale: 'zh-CN' });
  register('country-display-names', { US: '美国' });
  register('OS.getClassName', 'Haituo');
  register('get-user-data-path', '/userdata/signal-child');
  for (const [channel, value] of Object.entries(handlers)) register(channel, value);
  const ctx = {
    profile: 'signal-child',
    electron: { ipcMain, app: { exit() {}, quit() {}, getPath: key => key === 'userData' ? userDataPath : '' } },
    mainWindow: () => ({ webContents: { id: 9, getURL: () => 'file:///background.html', send() {} } }),
    settings: { read: () => ({}), childSnapshot: () => ({}) },
    log,
  };
  // Two clocks on purpose. The default one is inert: the announce tests below drive the channels directly, and a
  // live 250ms poll would let an unrelated frame arrive between assertions. A suite that wants the readiness watcher
  // passes makeTimerQueue() and ticks it, so the watcher is the thing under test rather than the machine's clock.
  const timerQueue = timers ?? { setTimeout: () => ({ unref() {} }), clearTimeout() {} };
  const fsStub = { existsSync: existsSync ?? (() => false) };
  const relay = childRoutes.installChildSide({ process: proc, ctx, backend: null, log, timers: timerQueue, fs: fsStub });
  return { ipcMain, proc, sent, emits, log, ctx, relay, register, defaultConfig, publishers };
}

// A clock the test winds by hand: every armed callback in order, which is exactly what the real timer does.
function makeTimerQueue() {
  const armed = [];
  return {
    armed,
    setTimeout(fn) {
      const item = { fn, cancelled: false };
      armed.push(item);
      return { unref() { return this }, cancel() { item.cancelled = true } };
    },
    clearTimeout(handle) { handle && (handle.cancelled = true) },
    tick(times = 1) {
      let ran = 0;
      for (let index = 0; index < times; index += 1) {
        const item = armed.shift();
        if (!item) return ran;
        if (!item.cancelled) item.fn();
        ran += 1;
      }
      return ran;
    },
  };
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
  proc.connected = true; proc.pid = 1;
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

/* ------------------------------------------- the readiness authority: this account's own database file
 * Run 46402442363 is why these tests exist. The port waited for the renderer's `signal-app-loaded`, and in 8.36.0
 * that frame is sent from inside onEmpty (bundles/preload/main.js code unit 6767004) after
 * waitForEmptyEventQueue() — an authenticated socket and a drained message queue. A child profile that was just
 * created has neither, so nothing ever arrived:
 *   [haituo-boot] layer: haituo: signal-ci-inprocess never reported signal-app-loaded in 20s
 *   [haituo-boot] layer: inprocess view (signal-ci-inprocess) is still empty after 25s
 * 1.6.9's splice, by contrast, sat directly after `await Vv` (sql.initialize) and its error check, so its moment
 * was "the database opened". The file that await produces is what the port now watches for, and the tests below
 * are that condition: it fires without any renderer frame, it waits for the publisher's own handler, a database
 * that never appears says so, a cold answer is retried, two triggers still send one frame, and the frame leaves
 * through the object a child actually has.
 */
test('the child announces when its own SQLCipher file appears, with no renderer frame at all', async () => {
  const dir = '/userdata/signal-child';
  const timers = makeTimerQueue();
  const harness = makeChildHarness({
    userDataPath: dir,
    existsSync: target => target === path.join(dir, 'sql', 'db.sqlite'),
    timers,
  });
  assert.equal(harness.sent.length, 0, 'installing the relay alone announces nothing');
  assert.equal(timers.armed.length, 1, 'the watcher arms one poll, not a listener per channel');
  timers.tick(1);
  assert.equal(await until(() => harness.sent.length === 1), true, `the database file alone must be enough to announce:\n${harness.log.text()}`);
  const frame = harness.sent[0];
  assert.equal(frame.type, 'haituo-bridge-ready', 'and the frame the parent acts on is the same one as always');
  assert.equal(frame.config.userDataPath, '/userdata/signal-child', 'the config comes from this process, so it carries this account’s directory');
  assert.match(harness.log.text(), /inprocess backend SQL ready; renderer config prepared for signal-child \(sql[/\\]db\.sqlite\)/u,
    'the log names the file that proved readiness, so a future release that changes the moment says which one it used');
});

test('the database file alone is not enough: the publisher must have registered get-config', async () => {
  const dir = '/userdata/signal-child';
  const timers = makeTimerQueue();
  const harness = makeChildHarness({ userDataPath: dir, existsSync: () => true, registerConfig: false, timers });
  assert.equal(harness.ipcMain.listenerCount('get-config'), 0, 'the harness really removed the handler this state is missing');
  timers.tick(3);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(harness.sent.length, 0, 'a frame with no config would be refused by bridge.ready(), so announcing now wastes the account’s only load');
  assert.equal(harness.relay.ready.sent, false, 'and the readiness report says it has not sent');
  harness.register('get-config', harness.defaultConfig);
  timers.tick(1);
  assert.equal(await until(() => harness.sent.length === 1), true, `once the handler exists the next poll must announce:\n${harness.log.text()}`);
});

test('a child whose database never opens says which file it waited for', () => {
  const timers = makeTimerQueue();
  const harness = makeChildHarness({ userDataPath: '/userdata/signal-child', existsSync: () => false, timers });
  // 120s at 250ms per poll: wind past the limit rather than waiting on it.
  const ran = timers.tick(600);
  assert.ok(ran >= 480, 'the watcher must keep polling to its stated limit, ticked ' + ran);
  assert.equal(harness.sent.length, 0, 'no frame may be built on a database that does not exist');
  assert.match(harness.log.text(), /never opened sql[/\\]db\.sqlite/u, 'the child says in words what it was waiting for, which is the sentence run 46402442363 did not have');
  assert.match(harness.relay.ready.error, /no sql[/\\]db\.sqlite within 120s/u, 'the diagnostics report carries the same reason for the packaged gate to print');
});

test('both triggers together still send exactly one frame', async () => {
  const dir = '/userdata/signal-child';
  const timers = makeTimerQueue();
  const harness = makeChildHarness({ userDataPath: dir, existsSync: () => true, timers });
  timers.tick(1);
  assert.equal(await until(() => harness.sent.length === 1), true, `the file trigger announces:\n${harness.log.text()}`);
  harness.ipcMain.emit('signal-app-loaded', { sender: harness.ctx.mainWindow().webContents, reply() {} });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(harness.sent.length, 1, 'a busy account reaches both moments; the pane still loads exactly once');
  assert.equal(harness.emits['get-config'], 1, 'the second trigger must not read the publisher’s channels again');
});

test('a cold first answer is retried, and the account opens as soon as the backend catches up', async () => {
  const dir = '/userdata/signal-child';
  const timers = makeTimerQueue();
  // A backend that has created its database but not finished warming: the shape 8.36.0's own `get-config`
  // handler can answer with while Av()/prepareRendererConfig is still settling.
  const harness = makeChildHarness({ config: { developer: { caishengEnabled: true } }, userDataPath: dir, existsSync: () => true, timers });
  timers.tick(1);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(harness.sent.length, 0, 'a config with no userDataPath is not something the parent can load a view from');
  assert.equal(harness.relay.ready.attempts, 1, 'the attempt is counted, so a packaged run can say how often it tried');
  assert.match(harness.relay.ready.error, /get-config gave no userDataPath/u, 'and it says what came back');
  timers.tick(4);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(harness.relay.ready.attempts, 1, 'retries are spaced by SQL_RETRY_AFTER, not fired on every 250ms poll');
  harness.register('get-config', { userDataPath: dir, developer: {} });
  timers.tick(8);
  assert.equal(await until(() => harness.sent.length === 1), true, `the retry is what opens the account:\n${harness.log.text()}`);
  assert.equal(harness.relay.ready.attempts, 2, 'the second attempt is the one that sent');
  assert.equal((harness.log.text().match(/gave no userDataPath/gu) || []).length, 1, 'the same failure is said once, however many attempts make it');
});

/* ------------------------------------------- the object holding the pipe is a process, not a ChildProcess
 * installChildSide() gives sendToChild() the child's own `process`. Node leaves `exitCode` and `killed` unset
 * there, while the main process's ChildProcess carries exitCode === null until the child exits. The port used one
 * guard for both and compared strictly, so every child-side frame was rejected as coming from an exited process:
 * run 46406871433's child found its database, read get-config, and then logged "inprocess backend ready for
 * signal-ci-inprocess but the frame did not reach the main process" while the parent waited out 25s on an empty
 * pane. These two tests carry the real shape, and the second one is what makes the same failure reportable.
 */
test('a child announces through its own process object, whose exitCode is unset rather than null', async () => {
  const dir = '/userdata/signal-child';
  const timers = makeTimerQueue();
  const harness = makeChildHarness({ userDataPath: dir, existsSync: () => true, timers });
  assert.equal(harness.proc.exitCode, undefined, 'the fixture must look like a live process, which is the whole bug');
  assert.equal(harness.proc.killed, undefined, '…and not like the ChildProcess the main side holds');
  timers.tick(1);
  assert.equal(await until(() => harness.sent.length === 1), true, `the frame has to survive the child's own shape:\n${harness.log.text()}`);
  assert.equal(harness.relay.ready.sent, true, 'and the readiness report says it went out');
  assert.equal(harness.relay.ready.trigger, path.join('sql', 'db.sqlite'), 'naming the trigger that produced it');
});

test('a child with no pipe says it has no pipe', async () => {
  const dir = '/userdata/signal-child';
  const timers = makeTimerQueue();
  const harness = makeChildHarness({ userDataPath: dir, existsSync: () => true, timers });
  const send = harness.proc.send;
  delete harness.proc.send;
  harness.proc.connected = false;
  timers.tick(1);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(harness.sent.length, 0, 'nothing may be claimed as sent when it could not be');
  assert.match(harness.relay.ready.error, /cannot reach the main process: this process was launched without an IPC channel/u,
    'a launcher that forgot stdio "ipc" has to be readable in the log, not an empty pane');
  harness.proc.send = send;
  harness.proc.connected = true;
  timers.tick(9);
  assert.equal(await until(() => harness.sent.length === 1), true, `and once a pipe exists the same watch recovers:\n${harness.log.text()}`);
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
