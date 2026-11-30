'use strict';
// PARKED (1.7.5 retargeting): the second-instance handler was spliced into bundles/main.js as
// `p.app.on(\`second-instance\`, …)` — a login-item launch (--start-in-tray / --use-tray-icon) had to stay in the
// tray while a real user launch still surfaced the window, sent the dummy keystroke and synced children. That
// bundle is publisher 8.36.0 bytes again (`grep -c haituo src/app/bundles/main.js` is 0), and nothing in the
// injection layer registers a second-instance listener: `grep -rn "second-instance" src/app/js/` finds only
// haituo-window-guards.js's pure predicate comment. The predicate half (secondInstanceShouldShow) is ported and
// pinned by scripts/window-show-guards.test.cjs; the wiring half has no home yet. The port must land in
// src/app/js/haituo-boot.js (it owns app lifecycle and the BrowserWindow subclass); when it does, move this file
// back to scripts/ and swap only the preamble — install the boot layer with a fake app and drive the registered
// handler — keeping every assertion word for word. See the PARITY.md row window-second-instance.
//
// Original header kept verbatim: window-surfacing regression — a hidden or minimized shell, a refresh/sync and
// the Windows login item must never bring the main window back on screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const guards = require('../../src/app/js/haituo-window-guards.js');

const root = path.join(__dirname, '..', '..');
const bundle = fs.readFileSync(path.join(root, 'src', 'app', 'bundles', 'main.js'), 'utf8');

function slice(startMarker, endMarker) {
  const start = bundle.indexOf(startMarker);
  assert.notEqual(start, -1, `missing ${startMarker}`);
  const end = bundle.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing ${endMarker}`);
  return bundle.slice(start, end);
}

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
    webContents: { isDestroyed: () => false, once: () => {}, removeListener: () => {}, reloadIgnoringCache: () => calls.push('reload') },
  };
}

test('sliced second-instance handler does not restore/show for the login item', () => {
  const code = slice('p.app.on(`second-instance`', ', p.app.on(`open-url`').replace(/,\s*$/, ';');
  const handlers = {};
  const shown = [];
  const window = fakeWindow({ visible: false, minimized: true });
  const ctx = {
    console,
    HaituoWindowGuards: guards,
    X: { info: () => {} },
    p: { app: { on: (event, handler) => { handlers[event] = handler; } } },
    n: { Lt: { isWindows: () => true } },
    I: { sendDummyKeystroke: () => shown.push('keystroke') },
    Z: window,
    C_: () => shown.push('showWindow'),
    t_: () => shown.push('syncChildren'),
    ty: () => null,
    ny: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  assert.ok(handlers['second-instance'], 'handler registered');

  assert.equal(handlers['second-instance']({}, [ 'Haituo.exe', '--start-in-tray' ]), true);
  assert.deepEqual(shown, [], 'login-item second instance must stay in the tray');

  assert.equal(handlers['second-instance']({}, [ 'Haituo.exe', '--use-tray-icon' ]), true);
  assert.deepEqual(shown, [], 'the older tray-icon login item also stays in the tray');

  assert.equal(handlers['second-instance']({}, [ 'Haituo.exe' ]), true);
  assert.deepEqual(shown, [ 'keystroke', 'showWindow', 'syncChildren' ], 'a real user launch still surfaces the window');
});
