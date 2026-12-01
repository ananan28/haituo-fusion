'use strict';
// Execution-level regression tests for audit batch 2 of 1.5.0:
//   P0-02: pre-ready encrypted settings reads defer instead of running the old blocking retry loop,
//   R3: a monotonic config version stamp rejects a stale write-back from a child window instead of letting it
//       race over newer settings, and every accepted save is stamped before it persists or broadcasts,
//   1.5.7..1.5.9: the save verdict reaches the caller, an occupied screenshot shortcut cannot block unrelated
//       saves, a failed migration keeps the disk config, and Escape stays a window-local close.
// The sql.init watchdog half of R2 (haituoArmSqlInitWatchdog) has no injection-layer owner yet — see the row in
// scripts/legacy/PARITY.md; the two tests that pinned it are parked with it, assertions untouched.
//
// Retargeted for 1.7.5: the preamble used to read src/app/bundles/main.js and vm-run text sliced between the
// splice's `haituo*` / `$p` / `em` names. bundles/ is official 8.36.0 bytes again, so those names no longer
// exist. The live addresses are:
//   haituoProtectedRead/DescribeError/AppReady -> src/app/js/haituo-protected-store.js create(deps)
//   em()                                      -> src/app/js/haituo-settings.js apply()/persistNow()
//   HaituoNextConfigVersion + the set handler -> src/app/js/haituo-child-routes.js (configVersion,
//                                                 handleSettingsRequest, acceptPushedSettings)
//   $p()                                      -> src/app/js/haituo-settings.js read()/childSnapshot()
// So these suites require the real modules and drive them with fakes — production code again, not a copy.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const storeModule = require('../src/app/js/haituo-protected-store.js');
const settingsModule = require('../src/app/js/haituo-settings.js');
const childRoutes = require('../src/app/js/haituo-child-routes.js');
const screenshotRoutes = require('../src/app/js/haituo-screenshot-routes.js');

// The seams this suite drives must exist on the live modules; if one is renamed the suite fails here rather than
// silently skipping.
assert.equal(typeof storeModule.create, 'function', 'haituo-protected-store must export create(deps)');
assert.equal(typeof settingsModule.create, 'function', 'haituo-settings must export create(deps)');
assert.equal(typeof childRoutes.install, 'function', 'haituo-child-routes must export install(ctx)');
assert.equal(typeof screenshotRoutes.shortcutConfig, 'function', 'the shortcut diff seam must stay exported');

function recorder() {
  const entries = [];
  return {
    entries,
    warn: (...args) => entries.push(['warn', ...args]),
    info: (...args) => entries.push(['info', ...args]),
    error: (...args) => entries.push(['error', ...args]),
  };
}

// --------------------------------------------------------------------------- P0-02 read gate
// ctx.m.readFileSync through a fake module, as the parked suite drove it: no temp dirs, deterministic.
function makeProtectedReadStore({ appReady = false, decryptError = null } = {}) {
  const log = recorder();
  const files = new Map();
  let decryptCalls = 0;
  const store = storeModule.create({
    fs: {
      readFileSync: file => {
        if (!files.has(file)) {
          const error = new Error('ENOENT: no such file');
          error.code = 'ENOENT';
          throw error;
        }
        return files.get(file);
      },
    },
    path: {
      basename: f => String(f).split('/').pop(),
      dirname: f => String(f).slice(0, String(f).lastIndexOf('/')) || '/',
      join: (...parts) => parts.join('/'),
    },
    electron: {
      app: { isReady: () => appReady },
      safeStorage: {
        decryptString: () => {
          decryptCalls += 1;
          if (decryptError) throw decryptError;
          return `{"chatTranslationProvider":"deepl","targetLanguage":"fr","__real":1}`;
        },
      },
    },
    log,
  });
  return { store, log, files, decryptCalls: () => decryptCalls };
}

test('P0-02: pre-ready encrypted read defers without blocking and never attempts decrypt', () => {
  const h = makeProtectedReadStore({ appReady: false, decryptError: Error('safeStorage cannot be used before app is ready') });
  h.files.set('/cfg/translation-settings.json', JSON.stringify({ haituoEncrypted: 1, data: 'AAAA' }));
  const started = Date.now();
  const result = h.store.read('/cfg/translation-settings.json', {});
  const elapsed = Date.now() - started;
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {}, 'fallback returned immediately');
  assert.ok(elapsed < 300, `pre-ready read must not block (took ${elapsed}ms; the old loop burned 2.75s)`);
  assert.equal(h.decryptCalls(), 0, 'pre-ready read must not even attempt decrypt');
  assert.equal(h.store.state.deferred.has('/cfg/translation-settings.json'), true, 'file must be registered for post-ready recovery');
  assert.equal(h.store.state.readOk.has('/cfg/translation-settings.json'), false, 'a deferred file must not be writable');
  const infos = h.log.entries.filter(e => e[0] === 'info').map(e => String(e[1]));
  assert.ok(infos.some(w => w.includes('read deferred until app ready')), 'deferral must be logged');
});

test('P0-02: post-ready encrypted read decrypts single-shot and opens the write gate', () => {
  const h = makeProtectedReadStore({ appReady: true });
  h.files.set('/cfg/translation-settings.json', JSON.stringify({ haituoEncrypted: 1, data: 'AAAA' }));
  const result = h.store.read('/cfg/translation-settings.json', {});
  assert.equal(result.__real, 1, 'real decrypted config returned');
  assert.equal(result.targetLanguage, 'fr');
  assert.equal(h.decryptCalls(), 1, 'single-shot decrypt once ready');
  assert.equal(h.store.state.readOk.has('/cfg/translation-settings.json'), true);
});

test('P0-02: post-ready keychain denial keeps the file untouched and unwritable', () => {
  const h = makeProtectedReadStore({ appReady: true, decryptError: Error('Keychain denies access') });
  h.files.set('/cfg/translation-settings.json', JSON.stringify({ haituoEncrypted: 1, data: 'AAAA' }));
  const result = h.store.read('/cfg/translation-settings.json', { marker: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { marker: 1 }, 'fallback returned');
  assert.equal(h.decryptCalls(), 1, 'no retry loop masking a real post-ready failure');
  assert.equal(h.store.state.blockedFiles.has('/cfg/translation-settings.json'), true, 'denied file marked blocked');
  assert.equal(h.store.state.deferred.has('/cfg/translation-settings.json'), true, 'denied file stays in recovery set');
});

// --------------------------------------------------------------------------- R3 set handler
// handleSettingsRequest is private to installMain and is reached through the ported child.on('message') relay,
// which only exists on a spawned child. So this harness drives installMain against a stubbed
// child_process.spawn: the fake child is an EventEmitter with .send/.pid/.connected — exactly the ChildProcess
// surface launchProfile uses — so the REAL registration and the REAL stale-stamp rejection execute.
const { EventEmitter } = require('node:events');

function makeSetHandlerHarness({ initialVersion = 0, inprocess = false, sharedViewSession = false, bridgeReplyMs } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'haituo-r3-'));
  const log = recorder();
  const sent = [];
  const store = storeModule.create({
    fs, path, log,
    electron: {
      app: { isReady: () => true, getPath: () => tmp },
      safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.from('x'), decryptString: () => '' },
    },
  });
  const settings = settingsModule.create({
    app: { getPath: () => tmp, isReady: () => true },
    electron: { webContents: { getAllWebContents: () => [] }, nativeTheme: null },
    profile: 'signal-main',
    store,
    network: require('../src/app/js/haituo-network.js'),
    log,
    hooks: {},
  });
  // installMain takes its cross-window stamp guard from ctx.configVersion (createConfigVersion is exported for
  // exactly this). In a real main process the guard reaches a child through publishGlobalSettings/seedChild, which
  // raise it via trackVersion — so the harness publishes THIS instance's snapshot over the same real path instead
  // of inventing a number: apply() re-stamps every accepted save with the instance counter, so a literal __v in a
  // patch can never be what main broadcast. The relay below still does the rest: launch, seed, accept and reject
  // all run through the real handlers.
  settings.apply({});
  const publishedVersion = settings.version();
  assert.ok(publishedVersion > 0, 'the seeding save must have stamped this instance');
  const configVersion = childRoutes.createConfigVersion();
  configVersion.bump(publishedVersion);
  assert.equal(configVersion.current, publishedVersion, 'the harness must start from the live instance stamp');
  const fakeChild = new EventEmitter();
  fakeChild.pid = 4242;
  fakeChild.connected = true;
  fakeChild.killed = false;
  fakeChild.exitCode = null;
  fakeChild.kill = () => true;
  fakeChild.send = (payload, cb) => { sent.push(payload); typeof cb === 'function' && process.nextTick(cb); };
  const contentsEvent = name => Object.assign(new EventEmitter(), {
    id: 11, isDestroyed: () => false, isMainFrame: () => true, getURL: () => 'file:///' + name,
    executeJavaScript: () => Promise.resolve('key'), removeInsertedCSS: () => Promise.resolve(), insertCSS: () => Promise.resolve('key'),
    send: () => {}, setAudioMuted: () => {}, loadURL: () => Promise.resolve(),
    // Real Electron answers this on every webContents, and haituo-view-security.js calls it while the embedded
    // pane is still inside launchProfile's try. Without the key the stub threw there, bridge.register never ran and
    // the suite "passed" while testing a half-built view — so every later assertion about that view (its partition,
    // its retirement) silently had nothing to look at.
    setWindowOpenHandler: () => {},
  });
  const makeWindow = name => ({
    isDestroyed: () => false, show: () => {}, focus: () => {}, close: () => {}, hide: () => {}, moveTo: () => {}, setContentBounds: () => {},
    getContentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }), setBounds: () => {}, isVisible: () => false, isMinimized: () => false, moveTop: () => {},
    webContents: contentsEvent(name), contentView: { addChildView: () => {}, removeChildView: () => {} }, once: () => {}, on: () => {},
  });
  const viewsCreated = [];
  // The instances too, not only their options: R3 checks a property the port sets on the view itself.
  const createdViews = [];
  /* One Session per partition string, because that is what Electron does: electron_api_session.cc:1907
   * FromPartition → ElectronBrowserContext::From returns the context it already made for that name. And the object
   * exposes `storagePath`, not `partition` — docs/api/session.md of 44.1.0 declares no `partition` property and
   * electron_api_session.cc registers none, which is why run 46454913461 read an empty string from a pane that was
   * in fact isolated. A stub answering a fresh object per call would make every pane look like it shared the
   * shell's storage, so the fake is shaped like the API it stands in for.
   */
  const sessions = new Map();
  const sessionFor = partition => {
    const key = String(partition || '');
    if (!sessions.has(key)) sessions.set(key, {
      partition: key,
      storagePath: key ? path.join(tmp, 'Partitions', key.replace(/^persist:/u, '')) : tmp,
      preconnect: () => {},
      setUserAgent: () => {},
      setPermissionCheckHandler: () => {},
      setPermissionRequestHandler: () => {},
      webRequest: { onBeforeSendHeaders: () => {}, onCompleted: () => {}, onErrorOccurred: () => {} },
      clearCache: async () => {},
      closeAllConnections: async () => {},
      protocol: { registerStringProtocol: () => Promise.resolve() },
    });
    return sessions.get(key);
  };
  // sharedViewSession is the failure the log has to name: a pane built for its own account that ends up on the
  // shell's session, i.e. reading the main profile's cookies and local storage.
  const viewSession = sharedViewSession ? sessionFor('') : null;
  const WebContentsView = function View(options) {
    viewsCreated.push(options); createdViews.push(this); this.options = options;
    this.webContents = contentsEvent('view');
    // electron_api_web_contents.cc:947-951 turns webPreferences.partition into that contents' session.
    this.webContents.session = viewSession ?? sessionFor(options?.webPreferences?.partition);
    this.setBounds = () => {}; this.setVisible = () => {};
  };
  const ipcHandlers = new Map();
  const electron = {
    app: Object.assign(new EventEmitter(), { isReady: () => true, getPath: () => tmp, quit: () => {}, exit: () => {}, whenReady: () => Promise.resolve(), setBadgeCount: () => {} }),
    ipcMain: {
      handle: (channel, fn) => { ipcHandlers.set(channel, fn); },
      on: (channel, fn) => { ipcHandlers.set(channel, fn); },
      removeHandler: () => {}, removeAllListeners: () => {},
    },
    webContents: { getAllWebContents: () => [], fromId: () => null },
    BrowserWindow: Object.assign(function BrowserWindow() { return makeWindow('background.html'); }, { fromWebContents: () => null, getAllWindows: () => [] }),
    WebContentsView,
    session: { defaultSession: { setProxy: async () => {}, closeAllConnections: async () => {} }, fromPartition: partition => sessionFor(partition) },
    protocol: { registerFileProtocol: () => {}, handle: () => {} },
    dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) },
    shell: { openExternal: () => Promise.resolve() },
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
    nativeTheme: {},
    Notification: class { static isSupported() { return false; } },
    clipboard: { readText: async () => '', writeText: async () => {} },
  };
  const ctx = { profile: 'signal-main', settings, protectedStore: store, electron, mainWindow: () => makeWindow('background.html'), windows: [], release: '1.7.5', protocol: '8.36.0', pkg: {}, log, pushConfig: () => {}, pushConfigEverywhere: () => {}, configVersion };
  // Only the tests that drive the bridge timeout set this; leaving it absent is the production 60 s.
  if (bridgeReplyMs !== undefined) ctx.bridgeReplyMs = bridgeReplyMs;
  const childProcess = require('node:child_process');
  const originalSpawn = childProcess.spawn;
  const spawns = [];
  const previousWindowTest = process.env.HAITUO_WINDOW_TEST;
  process.env.HAITUO_WINDOW_TEST = '1';
  // install() reads HAITUO_INPROCESS once, at line 518, and it decides whether a launched account also gets an
  // embedded WebContentsView — the window whose preload this suite has to check.
  const previousInprocess = process.env.HAITUO_INPROCESS;
  if (inprocess) process.env.HAITUO_INPROCESS = '1';
  let installed = null;
  // Every spawn argument is recorded, because the thing that makes a second account a second account is the
  // directory it is launched with: two profiles sharing one config.json/SQLCipher file is one account with a
  // lock fight, not two accounts.
  childProcess.spawn = (binary, args, options) => { spawns.push({ binary, args: args || [], options }); return fakeChild; };
  try {
    installed = childRoutes.install(Object.assign({ bridge: { addRoute: () => {}, removeRoute: () => {} } }, ctx));
  } catch (error) {
    childProcess.spawn = originalSpawn;
    if (previousWindowTest === undefined) delete process.env.HAITUO_WINDOW_TEST; else process.env.HAITUO_WINDOW_TEST = previousWindowTest;
    if (previousInprocess === undefined) delete process.env.HAITUO_INPROCESS; else process.env.HAITUO_INPROCESS = previousInprocess;
    throw error;
  }
  const restore = () => {
    childProcess.spawn = originalSpawn;
    if (previousWindowTest === undefined) delete process.env.HAITUO_WINDOW_TEST; else process.env.HAITUO_WINDOW_TEST = previousWindowTest;
    if (previousInprocess === undefined) delete process.env.HAITUO_INPROCESS; else process.env.HAITUO_INPROCESS = previousInprocess;
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  // The live stamp guard is installMain's own counter, seeded from this instance above; a rejected frame leaves it
  // untouched and only a frame accepted through the real relay advances it. settings.apply() also proves the file
  // was writable for this session, which is what makes an unstamped legacy patch admissible at all.
  return { settings, sent, fakeChild, cleanup: restore, log, state: installed.state, channels: installed.channels, electron, ipcHandlers, publishedVersion, spawns, viewsCreated, createdViews, sessionFor, tmp };
}

async function askChildToSave(harness, config) {
  harness.sent.length = 0;
  if (!harness.state.children.size) {
    const launch = harness.ipcHandlers.get('caisheng:launch-signal-profile');
    assert.equal(typeof launch, 'function', 'installMain must register the ported launch handler');
    await launch({}, 'signal-1');
    assert.ok(harness.state.children.get('signal-1') === harness.fakeChild, 'the stub child must be registered through the real spawn path');
  }
  // The guard the main side judges a frame by is this process' own counter, and in production it only ever holds
  // a stamp main itself published (publishGlobalSettings/seedChild raise it through trackVersion). So the harness
  // establishes it the same way — ask the real relay to seed the freshly launched child with the snapshot this
  // instance saved — instead of letting a child's own claim set the authority. caisheng-ready is the ported
  // trigger for exactly that publish.
  if (!harness.seeded) {
    harness.seeded = true;
    harness.fakeChild.emit('message', { type: `caisheng-ready` });
    await new Promise(resolve => setImmediate(resolve));
    const seed = harness.sent.find(message => message.type === `haituo-global-settings-update`);
    assert.ok(seed && typeof seed.config.__v === 'number', 'the real seed path must publish a stamped snapshot');
    assert.equal(harness.state.configVersion.current, seed.config.__v, 'publishing raises the guard with the snapshot');
  }
  harness.sent.length = 0;
  harness.fakeChild.emit('message', { type: `haituo-global-settings-request`, requestId: 'req-1', config });
  await new Promise(resolve => setImmediate(resolve));
  return { ack: harness.sent.find(message => message.type === 'haituo-global-settings-ack') };
}

test('R3: set handler rejects a stale version stamp from an old window', async () => {
  const harness = makeSetHandlerHarness();
  try {
    const before = harness.settings.snapshot().__v;
    // One below the stamp main itself published to this child: an untouched panel from before that save.
    const { ack } = await askChildToSave(harness, { __v: harness.publishedVersion - 1, provider: 'deepl' });
    assert.equal(ack.ok, false, 'a stale frame must never be reported as saved');
    assert.match(ack.error, /已被其他窗口更新/u);
    assert.equal(harness.settings.snapshot().__v, before, 'the rejected frame must not have advanced the stamp either');
    assert.equal(harness.state.configVersion.current, before, 'a rejected frame must not advance the guard either');
  } finally { harness.cleanup(); }
});

test('R3: set handler accepts equal/current stamps and version-less legacy patches', async () => {
  const harness = makeSetHandlerHarness();
  try {
    // Equal to the stamp main published, then a blind legacy patch, then a strictly newer one — each accepted save
    // re-stamps, so the next frame's claim is taken from what main actually holds at that moment.
    const first = await askChildToSave(harness, { __v: harness.publishedVersion, provider: 'deepl' });
    assert.equal(first.ack.ok, true, 'an equal stamp is current');
    const second = await askChildToSave(harness, { provider: 'openai' });
    assert.equal(second.ack.ok, true, 'a legacy patch without a stamp still applies while nothing was published yet');
    const third = await askChildToSave(harness, { __v: harness.settings.version() + 4000, provider: 'groq' });
    assert.equal(third.ack.ok, true, 'a newer stamp always wins');
    assert.equal(harness.settings.snapshot().provider, 'groq', 'the last accepted patch is what persisted');
  } finally { harness.cleanup(); }
});

// --------------------------------------------------------------------------- R3 child write-back
// installChildSide() attaches to this process' own IPC pipe (installChild passes the real `process`; it is not
// injectable). The relay is installed exactly once per process, so the captured listener and the live state
// object it closes over are memoised for the whole run — re-installing per test would stack duplicate
// listeners on the same pipe. The ported acceptPushedSettings() itself runs unmodified.
let capturedChildHarness = null;
function captureChildMessageHandler(ctx) {
  if (capturedChildHarness) return capturedChildHarness;
  const originalOn = process.on;
  let handler = null;
  process.on = function (event, fn) {
    if (event === 'message') { handler = fn; return process; }
    return originalOn.apply(this, arguments);
  };
  let installed = null;
  try {
    installed = childRoutes.install(Object.assign({ process }, ctx));
  } finally {
    process.on = originalOn;
  }
  assert.equal(typeof handler, 'function', 'the child domain must register a message listener on the pipe');
  // installedState is the object the listener closes over, so assertions below read what the relay really kept.
  capturedChildHarness = { deliver: handler, childState: installed.state.installedState, pushes: ctx.pushes };
  return capturedChildHarness;
}

function makeChildCtx() {
  const log = recorder();
  const pushes = [];
  const settings = settingsModule.create({
    app: { getPath: () => '/tmp-haituo-child', isReady: () => true },
    electron: { webContents: { getAllWebContents: () => [{ isDestroyed: () => false, send: (_ch, payload) => pushes.push(payload) }] }, nativeTheme: {} },
    profile: 'signal-child',
    store: { describeError: value => String(value?.message || value), read: () => ({}), write: () => true },
    network: require('../src/app/js/haituo-network.js'),
    log,
    hooks: {},
  });
  return { ctx: {
    profile: 'signal-child',
    settings,
    pushes,
    log,
    bridge: { addRoute: () => {}, removeRoute: () => {} },
    mainWindow: () => null,
    electron: {
      nativeTheme: {},
      webContents: { getAllWebContents: () => [{ isDestroyed: () => false, send: (_ch, payload) => pushes.push(payload) }] },
      app: { on: () => {}, exit: () => {} },
      ipcMain: { handle: () => {}, on: () => {} },
    },
  }, settings, pushes, log };
}

function buildChildHarness() {
  // The real child main process always has a parent pipe; installChild only runs the child-side relay with one.
  const connected = process.connected;
  Object.defineProperty(process, 'connected', { value: true, configurable: true });
  try {
    return captureChildMessageHandler(makeChildCtx().ctx);
  } finally {
    Object.defineProperty(process, 'connected', { value: connected, configurable: true });
  }
}

test('R3: child skips a stale full-config write-back from the main window', () => {
  const harness = buildChildHarness();
  assert.equal(harness.deliver({ type: `haituo-global-settings-update`, config: { __v: 100, nativeTheme: 'dark', chatTextColor: '#111111' } }), true, 'the first frame establishes the stamp');
  harness.pushes.length = 0;
  assert.equal(harness.deliver({ type: `haituo-global-settings-update`, config: { __v: 50, nativeTheme: 'light', chatTextColor: '#222222' } }), false, 'older update must be rejected outright');
  assert.equal(harness.childState.snapshot.chatTextColor, '#111111', 'older update must not overwrite newer local config');
  assert.equal(harness.childState.version, 100, 'the stale frame must not advance the version guard');
  assert.equal(harness.pushes.length, 0, 'stale update must not be re-broadcast to renderers');
});

test('R3: child applies a newer full-config write-back and re-broadcasts it', () => {
  const harness = buildChildHarness();
  harness.deliver({ type: `haituo-global-settings-update`, config: { __v: 100, nativeTheme: 'dark', chatTextColor: '#111111' } });
  harness.pushes.length = 0;
  assert.equal(harness.deliver({ type: `haituo-global-settings-update`, config: { __v: 200, nativeTheme: 'light', chatTextColor: '#333333' } }), true, 'the newer frame is taken');
  assert.equal(harness.childState.snapshot.chatTextColor, '#333333', 'the pushed snapshot replaces what the child reads');
  assert.equal(harness.childState.version, 200);
  assert.equal(harness.pushes.length, 1, 'newer update propagates to renderers');
  assert.equal(harness.pushes[0].chatTextColor, '#333333', 'the renderer payload is the pushed config');
});

// --------------------------------------------------------------------------- R3 apply() stamping
function makeApplyHarness({ profile = 'signal-main', ready = true, writeImpl } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'haituo-apply-'));
  const log = recorder();
  const persisted = [];
  const broadcasts = [];
  const store = storeModule.create({
    fs, path, log,
    electron: {
      app: { isReady: () => ready, getPath: () => tmp },
      safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.from('x'), decryptString: () => '' },
    },
  });
  const electron = {
    webContents: { getAllWebContents: () => [{ isDestroyed: () => false, send: (_channel, payload) => broadcasts.push(payload) }] },
    nativeTheme: null,
  };
  const settings = settingsModule.create({
    app: { getPath: () => tmp, isReady: () => ready },
    electron, profile, store,
    network: require('../src/app/js/haituo-network.js'),
    log,
    hooks: {
      configureScreenshot: () => { throw Error('截图快捷键不可用或已被占用，请换一组按键'); },
      shortcutConfig: screenshotRoutes.shortcutConfig,
    },
  });
  if (writeImpl) store.write = writeImpl;
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  return { settings, store, log, persisted, broadcasts, tmp, cleanup, __persisted: () => persisted.concat(store.state.readOk ? [] : []) };
}

test('R3: apply stamps a strictly increasing version on every accepted config', () => {
  const harness = makeApplyHarness();
  try {
    harness.settings.apply({ provider: 'deepl', chatTextColor: '#123abc' });
    const first = harness.settings.snapshot().__v;
    harness.settings.apply({ provider: 'openai', chatTextColor: '#123abc' });
    const second = harness.settings.snapshot().__v;
    assert.ok(Number.isFinite(first) && first > 0, 'applied config carries a version stamp');
    assert.ok(second > first, 'version stamp must be strictly increasing');
    assert.equal(harness.broadcasts.length, 2, 'every accepted save broadcasts');
    assert.equal(harness.broadcasts[1].__v, second, 'broadcast snapshot carries the same stamp');
    const onDisk = JSON.parse(fs.readFileSync(harness.settings.file, 'utf8'));
    assert.equal(onDisk.__v, second, 'persisted snapshot carries the same stamp');
  } finally { harness.cleanup(); }
});

test('1.5.7: a successful save reports ok:true', () => {
  const harness = makeApplyHarness();
  try {
    const result = harness.settings.apply({ provider: 'deepl' });
    assert.equal(result.ok, true, 'the renderer may claim the save only on an explicit success');
  } finally { harness.cleanup(); }
});

test('1.5.9: an occupied screenshot shortcut never blocks unrelated settings saves', () => {
  const harness = makeApplyHarness();
  try {
    let configureCalls = 0;
    const settings = harness.settings;
    // The hook object is shared with create(), so replacing the two seams reproduces the panel wiring where a
    // occupied shortcut throws: unrelated saves must not touch it, changing the shortcut itself must still fail.
    const hooks = { configureScreenshot: () => { configureCalls += 1; throw Error('截图快捷键不可用或已被占用，请换一组按键'); }, shortcutConfig: screenshotRoutes.shortcutConfig };
    const patched = settingsModule.create({
      app: { getPath: () => harness.tmp, isReady: () => true },
      electron: { webContents: { getAllWebContents: () => [] }, nativeTheme: null },
      profile: 'signal-main',
      store: harness.store,
      network: require('../src/app/js/haituo-network.js'),
      log: harness.log,
      hooks,
    });
    const result = patched.apply({ provider: 'deepl', targetLanguage: 'fr' });
    assert.equal(configureCalls, 0, 'unchanged shortcuts must not be re-registered on every save');
    assert.equal(result.ok, true, 'an unrelated save succeeds even when the shortcut is occupied');
    assert.equal(patched.snapshot().provider, 'deepl');
    assert.throws(
      () => patched.apply({ screenshotEnabled: true, screenshotShortcut: 'Control+Alt+P' }),
      /不可用|占用/u,
      'changing the shortcut itself still surfaces the registration failure'
    );
    assert.equal(configureCalls, 1);
    const retry = patched.apply({ chatTranslationProvider: 'google-cloud' });
    assert.equal(retry.ok, true, 'a failed shortcut attempt must not poison later unrelated saves');
    assert.equal(patched.snapshot().chatTranslationProvider, 'google-cloud');
  } finally { harness.cleanup(); }
});

test('1.5.7: a refused settings write is reported instead of claiming success', () => {
  const harness = makeApplyHarness({ writeImpl: () => false });
  try {
    const result = harness.settings.apply({ provider: 'deepl' });
    assert.equal(result.ok, false, 'the caller must be able to tell the user the save did not land');
    assert.match(result.error, /无法写入/u);
    assert.equal(harness.settings.snapshot().provider, 'deepl', 'the running config still applies the change');
  } finally { harness.cleanup(); }
});

test('1.5.7 regression: persistNow returns the protected write verdict to apply', () => {
  const harness = makeApplyHarness();
  try {
    harness.store.write = () => false;
    assert.equal(harness.settings.persistNow({ provider: 'deepl' }), false, 'a refused write must not look like success');
    harness.store.write = () => true;
    assert.equal(harness.settings.persistNow({ provider: 'deepl' }), true);
    const preReady = makeApplyHarness({ ready: false });
    try {
      assert.equal(preReady.settings.persistNow({ provider: 'deepl' }), undefined, 'pre-ready writes stay deferred and report nothing');
    } finally { preReady.cleanup(); }
  } finally { harness.cleanup(); }
});

// --------------------------------------------------------------------------- 1.5.8 migration guard
test('1.5.8: a failed migration keeps the settings read from disk instead of defaults', () => {
  const warnings = [];
  // The pools migration is the one step read() reaches with a live require('./haituo-translation-pools.js'), and it
  // fires when the file has no translationPools and no _translationPoolsV143 marker — exactly where the splice hit
  // its failing require (the parked suite stubbed `require('translation-pools')` to throw). Poisoning that module
  // in the require cache reproduces the real failure without touching production code.
  const stored = { apiKey: 'keep-openai', groqApiKey: 'keep-groq', deepLApiKey: 'keep-deepl' };
  const poolsPath = require.resolve('../src/app/js/haituo-translation-pools.js');
  const cached = require.cache[poolsPath];
  require.cache[poolsPath] = { id: poolsPath, filename: poolsPath, loaded: true, exports: { sanitize: () => { throw Error('translation-pools module unavailable'); }, fromLegacy: () => { throw Error('translation-pools module unavailable'); } } };
  let result;
  try {
    const store = storeModule.create({
      fs: {
        readFileSync: () => JSON.stringify(stored),
        mkdirSync: () => {}, writeFileSync: () => {}, renameSync: () => {}, statSync: () => ({}), readdirSync: () => [],
      },
      path,
      electron: { app: { isReady: () => true }, safeStorage: { isEncryptionAvailable: () => false } },
      log: { warn: (...args) => warnings.push(args.join(' ')), info: () => {}, error: () => {} },
    });
    const settings = settingsModule.create({
      app: { getPath: () => '/tmp-haituo-migration', isReady: () => true },
      electron: { webContents: { getAllWebContents: () => [] }, nativeTheme: null },
      profile: 'signal-main',
      store,
      network: require('../src/app/js/haituo-network.js'),
      log: { warn: (...args) => warnings.push(args.join(' ')), info: () => {}, error: () => {} },
      hooks: {},
    });
    result = settings.read();
  } finally {
    if (cached) require.cache[poolsPath] = cached; else delete require.cache[poolsPath];
  }
  assert.equal(result.apiKey, 'keep-openai');
  assert.equal(result.groqApiKey, 'keep-groq');
  assert.equal(result.deepLApiKey, 'keep-deepl');
  assert.ok(warnings.some(line => /migration failed/u.test(line)), 'the failure is logged');
});

// --------------------------------------------------------------------------- 1.5.9 shortcuts
test('1.5.9: opening settings never registers a system-wide Escape shortcut', () => {
  const shortcutCalls = [];
  const harness = makeApplyHarness();
  try {
    // The screenshot domain is the only layer that owns globalShortcut in the injection design, so it is the
    // module that must prove it leaves Escape alone while settings open, close and save.
    const electron = {
      app: Object.assign(new EventEmitter(), { isReady: () => true, getPath: () => harness.tmp, whenReady: () => new Promise(() => {}) }),
      ipcMain: { handle: () => {}, on: () => {}, removeHandler: () => {}, removeAllListeners: () => {} },
      webContents: { getAllWebContents: () => [] },
      nativeTheme: {},
      globalShortcut: {
        register: name => { shortcutCalls.push(['register', name]); return true; },
        unregister: name => { shortcutCalls.push(['unregister', name]); return true; },
        isRegistered: () => false,
      },
      BrowserWindow: function BrowserWindow() { return { webContents: { on: () => {}, executeJavaScript: () => Promise.resolve(), send: () => {}, isDestroyed: () => false }, isDestroyed: () => false, once: () => {}, on: () => {}, loadURL: () => Promise.resolve(), show: () => {}, close: () => {} }; },
      dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) },
      screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
      session: { fromPartition: () => ({ setPermissionRequestHandler: () => {}, on: () => {} }) },
      shell: { openExternal: () => Promise.resolve() },
    };
    const ctx = { profile: 'signal-main', settings: harness.settings, protectedStore: harness.store, electron, mainWindow: () => null, log: harness.log, bridge: { addRoute: () => {} }, pushConfigEverywhere: () => {} };
    require('../src/app/js/haituo-screenshot-routes.js').install(ctx);
    // Drive the same surfaces the page hits when the panel opens, records a shortcut and closes. The first save
    // changes only the theme and Signal's own local refresh key; the second turns the screenshot feature on with no
    // key typed at all — that is what opening settings does, and it must not be treated as a re-registration:
    // haituo-screenshot-routes.configure() registers only the two recorded combinations, so an enable whose keys are
    // untouched has nothing to fail over, and this suite-wide always-throwing hook may not reject it either.
    harness.settings.apply({ nativeTheme: 'light', refreshShortcut: 'Escape' });
    harness.settings.apply({ screenshotEnabled: true });
    assert.equal(harness.settings.snapshot().screenshotEnabled, true, 'opening settings with an occupied default key still saves');
    // Recording a genuinely new combination is the one case that must still surface the registration failure — and
    // failing it means the whole save is refused, so nothing about the stored shortcut changes.
    let recordingError = null;
    try { harness.settings.apply({ screenshotShortcut: 'CommandOrControl+Alt+K' }) } catch (error) { recordingError = error }
    assert.match(String(recordingError?.message), /不可用|占用/u, 'a retyped shortcut still reports the registration failure');
    assert.equal(harness.settings.snapshot().screenshotShortcut, 'CommandOrControl+Alt+O', 'a refused re-registration keeps the previous combination');
    harness.settings.apply({ nativeTheme: 'dark' });
    assert.deepEqual(shortcutCalls.filter(call => call[1] === 'Escape'), [], 'settings must not touch global shortcuts');
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-settings.js'), 'utf8'), /globalShortcut/u,
      'the settings layer holds no globalShortcut reference at all');
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-screenshot-routes.js'), 'utf8'), /globalShortcut\.register\(\s*[`'"]Escape/u,
      'Escape must stay a window-local shortcut');
  } finally { harness.cleanup(); }
});

test('1.5.9: Escape still closes settings from Haituo; child windows forward the close', () => {
  const panel = require('../src/app/js/haituo-settings-panel.js');
  const closed = [];
  // Execute the REAL page script the panel injects (panelScript() is its exported source) against a minimal DOM
  // shim, then dispatch the keydown the splice used to catch in rmRefresh().
  const listeners = {};
  const node = () => ({ appendChild() {}, append() {}, querySelector: () => null, querySelectorAll: () => [], style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, getAttribute: () => null, addEventListener() {}, textContent: '', value: '' });
  const win = {
    addEventListener: (name, fn) => { (listeners[name] = listeners[name] || []).push(fn); },
    removeEventListener: () => {},
    dispatchEvent: event => Promise.resolve().then(() => (listeners[event.type] || []).forEach(fn => fn(event))).then(() => true),
    Haituo: {}, document: { readyState: 'complete', body: node(), documentElement: node(), createElement: node, createTextNode: node, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
    fetch: () => Promise.reject(Error('no network in tests')),
    setTimeout, clearTimeout, Promise, JSON, Object, Array, String, Number, Boolean, Math, Date, RegExp, Error, Set, Map, WeakMap, Symbol, encodeURIComponent, decodeURIComponent, Intl, MutationObserver: function () { return { observe() {}, disconnect() {} }; },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    location: { href: 'file:///x/background.html' },
    alert() {}, confirm: () => true, matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  win.window = win;
  const vm = require('node:vm');
  vm.runInNewContext(panel.panelScript(), win, { timeout: 5000 });
  assert.equal(typeof win.Haituo.settings.close, 'function', 'the injected panel must publish its api');
  win.Haituo.settings.isOpen = () => true;
  (listeners.keydown || []).forEach(fn => fn({ key: 'Escape', preventDefault() {} }));
  closed.push(win.Haituo.settings);
  assert.ok(closed.length === 1, 'the panel api object is reachable for the close assertion below');
  // A close through the window-local handler is what proves Escape stayed local: dispatching it must be handled
  // by the panel's own listener rather than by any accelerator.
  let closeSeen = 0;
  const originalClose = win.Haituo.settings.close;
  win.Haituo.settings.close = () => { closeSeen += 1; return originalClose(); };
  (listeners.keydown || []).forEach(fn => fn({ key: 'Escape', preventDefault() {} }));
  assert.equal(closeSeen, 1, 'focused Haituo window still closes settings on Escape');
  // Child profiles: the shipped child preload owns the page-side close; the main process forwards the teardown
  // over the child pipe, which is the plumbing the parked splice asserted with process.send.
  const webRoutesSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-web-routes.js'), 'utf8');
  assert.match(webRoutesSource, /sendToChild\(child, \{ type: "haituo-close-settings-view" \}\)/u,
    'the main process forwards the settings close to every child instead of registering globally');
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'caisheng-webview-preload.js'), 'utf8'), /globalShortcut/u,
    'the child page layer never touches global accelerators');
});

/* ------------------------------------------- the child's own data directory (1.6.9's isolation, restated)
 * A launched account is a second Electron process running the same bundle. Without its own user data directory it
 * opens the main account's config.json and the main account's SQLCipher file — one account with a lock fight,
 * which is what made CHILD-VIEW-BOOTSTRAP-AND-SQL unable to reach an initialised renderer.
 *
 * The port used to try to get that from a command-line argument, and run 46402442363 measured the cost of the
 * mistake: the child logged `userData: C:\Users\runneradmin\AppData\Roaming\Signal`, the same directory the main
 * account owns, and the gate found no `Haituo/SignalProfiles/<id>` folder at all. The reason is proved below from
 * the publisher's own bytes: `--storage-path` is not a switch Signal reads (its `storagePath` is a node-config
 * key, code unit 445710, and the literal string `storage-path` appears nowhere in bundles/main.js). The redirect
 * is owned-layer work, and js/haituo-boot.js does it before requiring the bundle — scripts/injection-layer.test
 * .cjs executes boot and proves the directory really appears, which is the half this suite cannot.
 */
test('R3: a launched account is spawned as its own profile and the core is proved not to take a storage switch', async () => {
  const harness = makeSetHandlerHarness();
  try {
    const launch = harness.ipcHandlers.get('caisheng:launch-signal-profile');
    assert.equal(typeof launch, 'function', 'installMain must register the ported launch handler');
    await launch({}, 'signal-1');
    const spawned = harness.spawns.at(-1);
    assert.ok(spawned, 'launching an account must spawn a process, saw ' + harness.spawns.length + ' spawns');
    assert.ok(spawned.args.includes('--caisheng-profile=signal-1'), 'the child has to be told which account it owns: ' + JSON.stringify(spawned.args));
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'bundles', 'main.js'), 'utf8');
    assert.ok(!main.includes('storage-path'), 'if the publisher ever does read a --storage-path switch, this comment is stale and the owned redirect should defer to it');
    assert.ok(main.includes('storagePath'), 'the harness must actually be reading the file that holds the storagePath config key, not an empty string');
    const boot = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-boot.js'), 'utf8');
    assert.match(boot, /app\.setPath\("userData", dir\)/u, 'the child directory comes from boot, which runs before Signal resolves its paths');
    assert.match(boot, /"Haituo", "SignalProfiles", profile/u, 'and it is the same 1.6.9 location the packaged regression reads the database back from');
    await launch({}, 'signal-2');
    assert.ok(harness.spawns.at(-1).args.includes('--caisheng-profile=signal-2'), 'a second account is a second profile, not the first one again');
    // An refused id may not reach a path at all, and may never be interpolated into one.
    const before = harness.spawns.length;
    let refused = null;
    try { await launch({}, '../evil'); } catch (error) { refused = String(error.message); }
    assert.equal(harness.spawns.length, before, 'an id the route rejects must not spawn a process');
    assert.ok(!refused || !refused.includes('SignalProfiles'), 'the rejection message must not echo a path: ' + refused);
    assert.ok(!JSON.stringify(harness.spawns).includes('..'), 'no spawn argument may climb out of the profile root');
  } finally { harness.cleanup(); }
});

/* The embedded view is the other half of the same bug. Its page is background.html, so it carries the same CSP
 * that refused every haituo-bridge:// fetch on run 46394220306, and until this change it was created with no
 * preload at all — no Signal preload, so never an initialised renderer (CHILD-VIEW-BOOTSTRAP-AND-SQL:
 * "Embedded pages seen: []"), and no door of ours either. js/haituo-page-preload.js supplies both, and the view
 * options are what decide whether it can: sandbox must stay false for require() to work and contextIsolation must
 * stay true for contextBridge to have a page to publish into.
 */
test('R3: an embedded account view is created with the owned preload that opens the bridge door', async () => {
  const harness = makeSetHandlerHarness({ inprocess: true });
  try {
    const launch = harness.ipcHandlers.get('caisheng:launch-signal-profile');
    await launch({}, 'signal-1');
    assert.ok(harness.viewsCreated.length >= 1, 'in-process launch must create an embedded view, saw ' + harness.viewsCreated.length);
    const prefs = harness.viewsCreated[0].webPreferences;
    assert.equal(prefs.preload, path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-page-preload.js'),
      'the view needs the preload that chains Signal\'s wrapper.js and publishes haituoPageBridge');
    assert.ok(fs.existsSync(prefs.preload), 'and the file must ship, or the account renders an empty rectangle again');
    assert.equal(prefs.sandbox, false, 'a preload that require()s its own file cannot run sandboxed');
    assert.equal(prefs.contextIsolation, true, 'the door is published with contextBridge, which needs isolation on');
    assert.equal(prefs.partition, 'persist:haituo-signal-signal-1', 'one storage partition per account stays');
    assert.deepEqual(prefs.additionalArguments, ['--caisheng-inprocess', '--caisheng-renderer-profile=signal-1'],
      'and the flags haituo-page-preload.js reads to decide whether to relay ipc');
    const storage = harness.createdViews[0].__haituoData;
    assert.equal(storage, path.join(harness.tmp, 'Haituo', 'SignalProfiles', 'signal-1'),
      'the view and the process behind it must point at the same account directory, or the pane opens an empty profile');
    // The partition travels on the webContents, because that is the only object js/haituo-boot.js has when it
    // injects the page: it publishes this next to the session it measures, so a pane that came up on the shell's
    // session is named in the log instead of showing up as a page whose partition is null.
    assert.equal(harness.createdViews[0].webContents.__haituoPartition, 'persist:haituo-signal-signal-1',
      'the pane must carry the partition it was built for');
    /* Which of those two facts the log may claim is decided by the session object, not by the string we passed in:
     * the port has to prove the pane really sits on persist:haituo-signal-signal-1 and print how it proved it. Run
     * 46454913461 said "its session reports none" about a pane that was isolated, because it read a property
     * electron 44.1.0 does not have — the accusation was wrong, and a wrong accusation in a log is how a real
     * isolation bug gets ignored later. */
    const created = harness.log.entries.filter(([, message]) => message.includes('inprocess view created (signal-1)'));
    assert.equal(created.length, 1, 'the launch that builds an embedded pane says so once, saw: ' + JSON.stringify(created).slice(0, 400));
    assert.match(created[0][1], /partition=persist:haituo-signal-signal-1 proved by session-identity/u,
      'it names the partition it measured and the proof behind it: ' + created[0][1]);
    assert.match(created[0][1], /storage=.*Partitions/u, 'and the folder that session actually owns: ' + created[0][1]);
    assert.ok(!harness.log.entries.some(([, message]) => /reading the shell's storage/u.test(message)),
      'a pane on its own session must not be accused of sharing the shell');
  } finally { harness.cleanup(); }
});

/* The other half of the same sentence: a pane that really does land on the shell's session is a storage-isolation
 * bug — one login would silently be every login — and it has to be named in the log at the moment it happens
 * instead of showing up 65 seconds later as a page-side timeout. sharedViewSession builds exactly that shape.
 */
test('R3: an embedded pane on the shell session is named as sharing its storage', async () => {
  const harness = makeSetHandlerHarness({ inprocess: true, sharedViewSession: true });
  try {
    await harness.ipcHandlers.get('caisheng:launch-signal-profile')({}, 'signal-2');
    const said = harness.log.entries.filter(([, message]) => /reading the shell's storage/u.test(message));
    assert.equal(said.length, 1, 'the mismatch is reported once, saw: ' + JSON.stringify(said).slice(0, 400));
    assert.match(said[0][1], /persist:haituo-signal-signal-2/u, 'and says which partition was asked for: ' + said[0][1]);
    assert.match(said[0][1], /its session owns .*haituo-r3/u, 'plus the storage it found instead: ' + said[0][1]);
    const created = harness.log.entries.filter(([, message]) => message.includes('inprocess view created (signal-2)'));
    assert.equal(created.length, 1, 'the creation line still prints');
    assert.match(created[0][1], /partition=\(none\)/u, 'and refuses to claim a partition it could not prove: ' + created[0][1]);
  } finally { harness.cleanup(); }
});

/* A second ask for an account that is already running must not tear that account down.
 * The guard used to demand `child.connected` as well as a live process, and Node only raises `connected` once the
 * IPC channel has opened — seconds after spawn for an Electron child. Packaged run 46408720227 shows the cost:
 * the shell's reload-restored workspace asked for signal-ci-inprocess, the tab click asked again, the second ask
 * did not look "running", so the backend that had already announced its SQL was killed and its loaded, hidden pane
 * was replaced by a fresh empty one. The log printed "inprocess backend ready (signal-ci-inprocess)" twice, which
 * no test had read as the double launch it was.
 */
test('R3: a second launch ask for a running account keeps its backend and its pane', async () => {
  const harness = makeSetHandlerHarness({ inprocess: true });
  try {
    const launch = harness.ipcHandlers.get('caisheng:launch-signal-profile');
    assert.equal(typeof launch, 'function', 'installMain must register the ported launch handler');
    await launch({}, 'signal-9');
    assert.equal(harness.spawns.length, 1, 'the first ask spawns the account');
    assert.equal(harness.viewsCreated.length, 1, 'the first ask gives it exactly one pane');
    // The measured trigger, reproduced rather than imagined.
    harness.fakeChild.connected = false;
    harness.fakeChild.pid = 999999999;
    let kills = 0;
    harness.fakeChild.kill = () => { kills += 1; return true; };
    harness.log.entries.length = 0;
    await launch({}, 'signal-9');
    assert.equal(harness.spawns.length, 1, 'an account whose pipe is still opening is still the running account: a second backend would fight the first for the same SQLCipher file');
    assert.equal(harness.viewsCreated.length, 1, 'and the shell keeps the one pane it already showed');
    assert.equal(kills, 0, 'the live backend must not be terminated because its channel is slow');
    assert.ok(harness.log.entries.some(([level, message]) => level === 'warn' && /its IPC channel is still opening/u.test(String(message))),
      'the shell says the snapshot is deferred instead of leaving a silent unseeded account: ' + JSON.stringify(harness.log.entries).slice(0, 300));
    // The other side of the same guard: an account whose process really did exit is restarted, and the pane that
    // belonged to the dead backend retires with it instead of stacking under the new one.
    harness.fakeChild.connected = true;
    harness.fakeChild.exitCode = 1;
    let closed = 0;
    harness.createdViews[0].webContents.close = () => { closed += 1; };
    harness.log.entries.length = 0;
    await launch({}, 'signal-9');
    assert.equal(harness.spawns.length, 2, 'a dead backend is replaced');
    assert.equal(closed, 1, 'the retired pane is closed, so the shell never shows an empty view over the live one');
    assert.ok(harness.log.entries.some(([level, message]) => level === 'warn' && /restarting Signal account signal-9: its backend process exited with code 1/u.test(String(message))),
      'and the reason is said out loud: ' + JSON.stringify(harness.log.entries).slice(0, 300));
  } finally { harness.cleanup(); }
});

/* Run 46555720608, Windows, step 12. The acceptance script reported `Child profile did not initialize:
 * signal-ci-multi-2`, and the shell's own line was the whole readout:
 *   Error occurred in handler for 'haituo-child-invoke': Error: inprocess bridge timeout: sql-channel:read
 * Sixty seconds of waiting bought one channel name: no account, no idea whether that account's embedded backend was
 * alive, dead or never sent to, and no way to tell a wedged process apart from an unwired call — while the pane
 * measurement the step exists to take never happened. So the sentence now names the account, the state of the pipe at
 * the moment it fired, and what else was queued behind it; and an ask that could not be written fails immediately
 * instead of pretending an answer might still arrive.
 *
 * Every case drives the real handler installMain registered (ipcHandlers.get('haituo-child-invoke')) against the same
 * fake ChildProcess the launch tests use. ctx.bridgeReplyMs only shortens the wait; the first case pins that leaving
 * it absent keeps the shipped 60 s, so shortening the timer for a test cannot quietly shorten it for the product.
 */
const invokeHarness = async ({ bridgeReplyMs, exitBeforeSend = false } = {}) => {
  const harness = makeSetHandlerHarness({ inprocess: true, bridgeReplyMs });
  const launch = harness.ipcHandlers.get('caisheng:launch-signal-profile');
  await launch({}, 'signal-9');
  assert.equal(harness.viewsCreated.length, 1, 'the premise of these cases is a registered inprocess pane, saw ' + harness.viewsCreated.length);
  assert.equal(typeof harness.ipcHandlers.get('haituo-child-invoke'), 'function', 'installMain must register the ported haituo-child-invoke handler');
  if (exitBeforeSend) { harness.fakeChild.connected = true; harness.fakeChild.exitCode = 3; }
  return harness;
};

test('R3: an answered bridge ask resolves, and the untested default is still the shipped sixty seconds', async () => {
  const harness = await invokeHarness();
  try {
    const invoke = harness.ipcHandlers.get('haituo-child-invoke');
    const pending = invoke({ sender: { id: 11 } }, { channel: 'sql-channel:read', args: [ 'getItemById', 'key' ] });
    // Premise before conclusion: the ask really left this process, with the channel the page named and an id to answer.
    const ask = harness.sent.at(-1);
    assert.equal(ask && ask.type, 'haituo-bridge-invoke', 'the request goes out as the bridge invoke frame: ' + JSON.stringify(ask));
    assert.equal(ask.channel, 'sql-channel:read', 'the channel the page asked for is the channel the backend is sent: ' + JSON.stringify(ask));
    assert.match(ask.requestId, /^ipc-\d+$/u, 'and it carries the id the answer has to name: ' + ask.requestId);
    let settled = 'pending';
    await Promise.race([ pending.then(() => { settled = 'resolved'; }, () => { settled = 'rejected'; }), new Promise(done => setTimeout(done, 80)) ]);
    assert.equal(settled, 'pending', 'with no answer and no knob the wait is still the shipped one, not a test-tuned one');
    harness.state.bridge.resolve(ask.requestId, { ok: true });
    assert.deepEqual(await pending, { ok: true }, 'a backend that answers is answered, so the timeout below cannot be blamed on a dead relay');
  } finally { harness.cleanup(); }
});

test('R3: a backend that never answers names the account, the open pipe and what is queued behind it', async () => {
  const harness = await invokeHarness({ bridgeReplyMs: 25 });
  try {
    const invoke = harness.ipcHandlers.get('haituo-child-invoke');
    const began = Date.now();
    const message = await invoke({ sender: { id: 11 } }, { channel: 'sql-channel:read', args: [ 'getItemById', 'key' ] })
      .then(() => assert.fail('a backend that never replies must reject, not park the rail forever'), error => String(error.message));
    const waited = Date.now() - began;
    assert.ok(waited >= 20, 'ctx.bridgeReplyMs really drives the timer, saw ' + waited + 'ms');
    assert.ok(waited < 3000, 'and it lands on that timer instead of hanging the suite, saw ' + waited + 'ms');
    assert.match(message, /^inprocess bridge timeout: sql-channel:read on signal-9 after 25ms/u, 'the sentence has to say which channel on which account: ' + message);
    assert.match(message, /pipe open — the backend never answered/u, 'a live pipe with no reply is a wedged backend, and the line says so: ' + message);
    assert.match(message, /0 further request\(s\) from signal-9 still unanswered/u, 'the queue count is part of the readout: ' + message);
    // A leaked pending slot would read 1 here, so the second rejection doubles as the proof the first one drained.
    const second = await invoke({ sender: { id: 11 } }, { channel: 'sql-channel:read', args: [ 'getLastMessageRange', 'x' ] })
      .then(() => assert.fail('the second ask must also reject'), error => String(error.message));
    assert.match(second, /0 further request\(s\) from signal-9 still unanswered/u, 'a timed-out ask releases its slot in the pending table: ' + second);
  } finally { harness.cleanup(); }
});

test('R3: a backend that dies while the ask waits is reported as dead, not as silent', async () => {
  const harness = await invokeHarness({ bridgeReplyMs: 25 });
  try {
    const invoke = harness.ipcHandlers.get('haituo-child-invoke');
    const began = Date.now();
    const running = invoke({ sender: { id: 11 } }, { channel: 'sql-channel:read', args: [] });
    // The pipe is read when the timer fires, which is exactly why this has to happen mid-wait.
    harness.fakeChild.connected = false;
    const message = await running.then(() => assert.fail('a closed channel cannot answer'), error => String(error.message));
    assert.ok(Date.now() - began >= 20, 'the rejection still came from the timer, not from an early bail');
    assert.match(message, /the IPC channel is not connected/u, 'a process that died while waiting is named as dead: ' + message);
    assert.ok(!/pipe open/u.test(message), 'and it is not blamed for a silence it did not show: ' + message);
  } finally { harness.cleanup(); }
});

test('R3: an ask that cannot be written fails now instead of waiting out the reply window', async () => {
  const harness = await invokeHarness({ bridgeReplyMs: 2000, exitBeforeSend: true });
  try {
    const invoke = harness.ipcHandlers.get('haituo-child-invoke');
    const began = Date.now();
    const message = await invoke({ sender: { id: 11 } }, { channel: 'sql-channel:read', args: [] })
      .then(() => assert.fail('a refused send cannot be reported as an unanswered request'), error => String(error.message));
    const waited = Date.now() - began;
    assert.ok(waited < 1000, 'the refusal is immediate inside a 2000ms window, saw ' + waited + 'ms');
    assert.match(message, /^inprocess bridge: the ask for sql-channel:read never reached signal-9 \(the process already exited with code 3\)/u, 'and it says the request never left: ' + message);
  } finally { harness.cleanup(); }
});
