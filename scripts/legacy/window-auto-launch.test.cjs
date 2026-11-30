'use strict';
// PARKED (1.7.5 retargeting): haituoDisableLegacyAutoLaunch was spliced into bundles/main.js — on first run it
// removed every legacy Windows login-item variant (bare, --start-in-tray, --use-tray-icon), wrote a marker so a
// later user opt-in is respected, and refused to write the marker when the entry could not actually be removed.
// That bundle is publisher 8.36.0 bytes again (`grep -c haituo src/app/bundles/main.js` is 0), and no injection-
// layer module owns auto-launch cleanup: `grep -rn "setLoginItemSettings" src/app/js/` finds nothing, and neither
// haituo-boot.js nor haituo-window-guards.js carries the marker file logic. The port must land in
// src/app/js/haituo-window-guards.js (it already holds the tray-flag predicates this cleanup pairs with) wired
// from haituo-boot.js; when it does, move this file back to scripts/ and swap only the preamble — call the
// exported function with a fake app/fs — keeping every assertion word for word. See the PARITY.md row
// window-auto-launch.
//
// Original header kept verbatim: window-surfacing regression — a hidden or minimized shell, a refresh/sync and
// the Windows login item must never bring the main window back on screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const bundle = fs.readFileSync(path.join(root, 'src', 'app', 'bundles', 'main.js'), 'utf8');

function slice(startMarker, endMarker) {
  const start = bundle.indexOf(startMarker);
  assert.notEqual(start, -1, `missing ${startMarker}`);
  const end = bundle.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing ${endMarker}`);
  return bundle.slice(start, end);
}

test('sliced auto-start cleanup removes the legacy Run entry exactly once', () => {
  const code = slice('function haituoDisableLegacyAutoLaunch()', '\nconst Gv');
  const makeContext = ({ markerExists = false, stillEnabled = false } = {}) => {
    const disableCalls = [], settings = { openAtLogin: true }, logs = [];
    let written = null;
    const ctx = {
      $u: 'signal-main',
      n: { Lt: { isWindows: () => true } },
      s: { join: path.join },
      z: { default: { existsSync: () => markerExists, writeFileSync: (_file, value) => { written = value; } } },
      p: { app: {
        getPath: () => '/userData',
        getVersion: () => '1.5.4',
        getLoginItemSettings: () => ({ openAtLogin: settings.openAtLogin }),
        setLoginItemSettings: options => {
          disableCalls.push(options);
          if (options.openAtLogin === false && !stillEnabled) settings.openAtLogin = false;
        },
      } },
      X: { info: message => logs.push(message), warn: message => logs.push(message) },
      Date,
    };
    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    return { ctx, disableCalls, logs, written: () => written };
  };

  const first = makeContext();
  first.ctx.haituoDisableLegacyAutoLaunch();
  assert.equal(JSON.stringify(first.disableCalls.map(call => call.args)), JSON.stringify([ [], [ '--start-in-tray' ], [ '--use-tray-icon' ] ]), 'every legacy login-item variant is removed');
  assert.ok(first.disableCalls.every(call => call.openAtLogin === false));
  assert.match(String(first.written()), /disabledAt/, 'cleanup is recorded so a later user opt-in is respected');
  assert.ok(first.logs.some(message => /disabled auto-start/.test(message)));

  const second = makeContext({ markerExists: true });
  second.ctx.haituoDisableLegacyAutoLaunch();
  assert.deepEqual(second.disableCalls, [], 'a completed cleanup never runs again');

  const blocked = makeContext({ stillEnabled: true });
  blocked.ctx.haituoDisableLegacyAutoLaunch();
  assert.equal(blocked.written(), null, 'no marker when the entry could not be removed');
  assert.ok(blocked.logs.some(message => /still enabled/.test(message)));
});
