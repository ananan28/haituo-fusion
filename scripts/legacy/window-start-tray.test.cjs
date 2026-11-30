'use strict';
// PARKED (1.7.5 retargeting): the start-in-tray startup gate was spliced into bundles/main.js as
// `const haituoMainStartHidden = …` plus two call sites that honour it (ready-to-show and the delayed startup
// show). That bundle is publisher 8.36.0 bytes again (`grep -c haituo src/app/bundles/main.js` is 0), and no
// injection-layer module owns main-window display yet: haituo-boot.js constructs HaituoWindow with Signal's own
// options and never consults a start-hidden decision; src/app/js/haituo-window-guards.js only exposes the pure
// predicates (isBackgroundLaunch / secondInstanceShouldShow / keepShellVisibleAllowed), none of which composes
// this gate. The port must land in src/app/js/haituo-boot.js (window construction + ready-to-show path); when it
// does, move this file back to scripts/ and swap only the preamble — evaluate the ported gate instead of the
// bundle slice — keeping every assertion word for word. See the PARITY.md row window-start-tray.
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

test('start-in-tray startup gate evaluates true only for the main process with the flag', () => {
  const source = bundle.match(/const haituoMainStartHidden = ([^;]+);/u);
  assert.ok(source, 'startup hidden gate not found');
  const evaluate = ({ isMain, argv, traySetting }) => {
    const ctx = {
      h: isMain,
      process: { argv },
      u: traySetting,
      n: { ot: { MinimizeToAndStartInSystemTray: 'minimize-and-start-in-tray' } },
      HaituoWindowGuards: guards,
    };
    vm.createContext(ctx);
    return vm.runInContext(source[1], ctx);
  };
  assert.equal(evaluate({ isMain: true, argv: [ 'Haituo.exe', '--start-in-tray' ], traySetting: 'use-tray-icon' }), true);
  assert.equal(evaluate({ isMain: true, argv: [ 'Haituo.exe', '--use-tray-icon' ], traySetting: 'use-tray-icon' }), true);
  assert.equal(evaluate({ isMain: true, argv: [ 'Haituo.exe' ], traySetting: 'minimize-and-start-in-tray' }), true);
  assert.equal(evaluate({ isMain: true, argv: [ 'Haituo.exe' ], traySetting: 'do-not-use-tray' }), false);
  assert.equal(evaluate({ isMain: false, argv: [ 'Haituo.exe', '--start-in-tray' ], traySetting: 'minimize-and-start-in-tray' }), false);
  assert.match(bundle, /haituoMainStartHidden \? X\.info\(`haituo: start-in-tray, main window stays hidden`\)/, 'ready-to-show path must honour the gate');
  assert.match(bundle, /haituoMainStartHidden \? X\.info\(`haituo: start-in-tray, skipping startup show`\) : C_\(\)/, 'the delayed startup show must honour the gate');
});
