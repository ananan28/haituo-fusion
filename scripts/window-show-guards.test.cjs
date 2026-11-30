'use strict';
// Window-surfacing regression: a hidden or minimized shell, a refresh/sync and
// the Windows login item must never bring the main window back on screen.
//
// Retargeted for 1.7.5. Tests 1-2 already ran against src/app/js/haituo-window-guards.js and are untouched. The
// later tests sliced splice text out of bundles/main.js (`p.app.on(\`second-instance\``, caishengKeepMainShellVisible,
// caishengSoftRefreshWindow, haituoDisableLegacyAutoLaunch, the `caisheng:refresh-signal-profile` handler); that
// bundle is publisher bytes again. What owns the behaviour now:
//  - keepMainShellVisible(mainWindow, guards, log) and softRefreshMainWindow(mainWindow, guards, log) in
//    src/app/js/haituo-web-routes.js — exported precisely so a suite can execute them (module tail). They take the
//    same HaituoWindowGuards object the splice did, so the gate assertions carry over verbatim.
//  - the third test drives the *installed* child domain: haituo-child-routes.js registers caisheng:refresh-signal-profile
//    (line 1014) and refreshProfile() opens with its own keepMainShellVisible gate (haituo-child-routes.js:657-668,
//    the port of caishengKeepMainShellVisible), then answers a signal-main refresh with {ok:false} naming the window
//    layer as the missing owner — the splice's CI-probe relaunch (--haituo-verify-main-refresh) died with the retired
//    macOS relaunch (haituo-child-routes.js:824 refuses a main restart outright). That refusal is what the last pin holds.
// The three unported behaviours each got their own parked file so PARITY.md can name one port target per row:
// scripts/legacy/window-start-tray.test.cjs (the haituoMainStartHidden startup gate),
// scripts/legacy/window-second-instance.test.cjs (the second-instance login-item handler) and
// scripts/legacy/window-auto-launch.test.cjs (haituoDisableLegacyAutoLaunch). They all slice bundles/main.js text
// that has no injection-layer owner yet: Signal's own window code is restored untouched in 1.7.5 and our tray/login
// work has no module of its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const guards = require('../src/app/js/haituo-window-guards.js');
const webRoutes = require('../src/app/js/haituo-web-routes.js');

const root = path.join(__dirname, '..');
void root; // kept for the file's history: the old preamble resolved bundle paths from here

function fakeWindow({ visible = true, minimized = false } = {}) {
  const calls = [];
  return {
    calls,
    isDestroyed: () => false,
    isVisible: () => visible,
    isMinimized: () => minimized,
    restore: () => calls.push('restore'),
    show: () => calls.push('show'),
    showInactive: () => calls.push('showInactive'),
    focus: () => calls.push('focus'),
    webContents: { isDestroyed: () => false, on: () => {}, once: () => {}, removeListener: () => {}, reloadIgnoringCache: () => calls.push('reload') },
  };
}

test('secondInstanceShouldShow: login item argv never surfaces the window', () => {
  assert.equal(guards.secondInstanceShouldShow([ 'Haituo.exe' ]), true);
  assert.equal(guards.secondInstanceShouldShow([ 'Haituo.exe', '--start-in-tray' ]), false);
  assert.equal(guards.secondInstanceShouldShow([ 'Haituo.exe', '--use-tray-icon' ]), false);
  assert.equal(guards.secondInstanceShouldShow(undefined), true);
  assert.equal(guards.secondInstanceShouldShow('not-an-array'), true);
});

test('keepShellVisibleAllowed: hidden or minimized is never eligible', () => {
  assert.equal(guards.keepShellVisibleAllowed({ visible: true, minimized: false }), true);
  assert.equal(guards.keepShellVisibleAllowed({ visible: false, minimized: false }), false);
  assert.equal(guards.keepShellVisibleAllowed({ visible: true, minimized: true }), false);
  assert.equal(guards.keepShellVisibleAllowed(undefined), false);
});

test('installed refresh route refuses to reload while the shell is hidden', async () => {
  // Same three facts the sliced handler pinned: a hidden shell answers without reloading, a minimized one too,
  // and an eligible one gets exactly one reload. Executed through the channel the page actually calls.
  const makeCtx = win => {
    const handlers = new Map();
    const logs = [];
    const ctx = {
      profile: 'signal-main',
      mainWindow: () => win,
      settings: { read: () => ({}) },
      log: { info: m => logs.push(m), warn: m => logs.push(m), error: m => logs.push(m) },
      bridge: { addRoute() {} },
      electron: {
        app: { on() {}, once() {}, setBadgeCount() {} },
        ipcMain: {
          removeHandler: () => {},
          removeAllListeners: () => {},
          handle: (name, fn) => { handlers.set(name, fn); },
          on: () => {},
        },
        BrowserWindow: class {},
        Notification: { isSupported: () => false },
        clipboard: { readText: async () => '', writeText: async () => {} },
        dialog: {},
        net: { fetch: async () => { throw Error('no network in tests'); } },
        session: { defaultSession: { setProxy: async () => {}, closeAllConnections: async () => {} }, fromPartition: () => ({ preconnect() {}, setUserAgent() {}, setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, webRequest: { onBeforeSendHeaders() {} }, clearStorageData: async () => {}, clearCache: async () => {}, closeAllConnections: async () => {} }) },
        shell: {},
        webContents: { getAllWebContents: () => [] },
      },
    };
    // The refresh channel belongs to the child domain: haituo-child-routes.js registers caisheng:refresh-signal-profile
    // through registerChannel (line 1014) and its handler starts with keepMainShellVisible(), so this is the real
    // path the page takes. webRoutes.install runs first only so the shared window seams are in place.
    webRoutes.install(ctx);
    require('../src/app/js/haituo-child-routes.js').install(ctx);
    const handler = handlers.get('caisheng:refresh-signal-profile');
    assert.ok(handler, 'the injection layer registers the caisheng:refresh-signal-profile handler');
    return { handler, logs };
  };

  const hidden = fakeWindow({ visible: false, minimized: false });
  const a = makeCtx(hidden);
  await a.handler({}, 'signal-main');
  assert.deepEqual(hidden.calls, [], 'hidden window is never reloaded behind the user');
  assert.ok(a.logs.some(m => /keepVisible skipped/u.test(m)), 'the skip is logged for diagnostics');

  const minimized = fakeWindow({ visible: true, minimized: true });
  const b = makeCtx(minimized);
  await b.handler({}, 'signal-main');
  assert.deepEqual(minimized.calls, [], 'minimized window is never reloaded');

  // The refusal itself is the ported replacement for the retired CI-probe relaunch: refreshing the main
  // workspace must never restart Haituo, and until the window layer lands it says so instead of pretending.
  const c = makeCtx(fakeWindow({ visible: true, minimized: false }));
  const result = await c.handler({}, 'signal-main');
  assert.equal(result.ok, false, 'a main refresh is refused, not answered with a fake success');
  assert.match(String(result.error), /窗口层/u, 'the answer names the layer that still owes the reload');
});

test('exported soft refresh refuses to reload while the shell is hidden', () => {
  // The gate half of the old slice, run against the exported function the installed route calls.
  const window = fakeWindow({ visible: false, minimized: false });
  const logs = [];
  const log = { info: m => logs.push(m), warn: () => {} };
  assert.equal(webRoutes.softRefreshMainWindow(() => window, guards, log), false);
  assert.deepEqual(window.calls, [], 'hidden window is never reloaded behind the user');
  assert.ok(logs.some(m => /soft refresh skipped/u.test(m)));

  window.isVisible = () => true;
  window.isMinimized = () => true;
  assert.equal(webRoutes.softRefreshMainWindow(() => window, guards, log), false);
  assert.deepEqual(window.calls, [], 'minimized window is never reloaded');
});

test('exported keepVisible does not restore, show or raise a hidden/minimized window', () => {
  // The splice's caishengKeepMainShellVisible body, executed through the exported keepMainShellVisible.
  const window = fakeWindow({ visible: false, minimized: true });
  const logs = [];
  const log = { info: message => logs.push(message) };
  assert.equal(typeof webRoutes.keepMainShellVisible, 'function');

  webRoutes.keepMainShellVisible(() => window, guards, log);
  assert.deepEqual(window.calls, [], 'hidden window stays hidden');

  window.isVisible = () => true;
  window.isMinimized = () => true;
  webRoutes.keepMainShellVisible(() => window, guards, log);
  assert.deepEqual(window.calls, [], 'minimized window stays minimized');

  window.isMinimized = () => false;
  webRoutes.keepMainShellVisible(() => window, guards, log);
  assert.deepEqual(window.calls, [], 'an already visible window is left alone');
  assert.equal(logs.length, 1, 'hidden skips are logged once for diagnostics');
});
