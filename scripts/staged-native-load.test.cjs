'use strict';
/*
The staging gate that would have caught the Windows crash, proved from both sides.

`scripts/staged-native-load.cjs` loads every addon-backed module the publisher's bundles require at startup.
Run 46383524639 died exactly there: `@signalapp/windows-ucv` called `bindings('windows-ucv')` while loading, its
compiled addon was never staged, and because `bundles/main.js` requires the package in its top-level module list
the whole main process threw before a window existed (exit 1, one window titled "Error").

A gate nobody can fail is worthless, so the first two tests build a throwaway staged app whose module loads the
same way and check the gate says so — then that it stays quiet when the load is guarded, which is the shape
`@signalapp/clonefile`, `@signalapp/mute-state-change` and the patched `@signalapp/windows-ucv` now all have.

The third test drives the real tree in this repository, because that is where the fix lives: `windows-ucv` must
require cleanly here. Other packages may legitimately be reported (the repository copy has no fetched
prebuilds; prepare() adds them before build.py runs this gate), so only that module's verdict is pinned.
*/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const GATE = path.join(__dirname, 'staged-native-load.cjs');
const APP = path.join(__dirname, '..', 'src', 'app');

function runGate(at) {
    const child = spawnSync(process.execPath, [ GATE, at ], { encoding: 'utf8', timeout: 180000 });
    return { code: child.status, out: String(child.stdout || '') + String(child.stderr || '') };
}

function fakeStagedApp(t, body) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haituo-staged-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, 'bundles'), { recursive: true });
    fs.writeFileSync(path.join(root, 'bundles', 'main.js'), 'const m = require(`@fake/addon`);\nexport default m;\n');
    const mod = path.join(root, 'node_modules', '@fake', 'addon');
    fs.mkdirSync(mod, { recursive: true });
    fs.writeFileSync(path.join(mod, 'package.json'), JSON.stringify({ name: '@fake/addon', version: '1.0.0', main: 'index.js' }, null, 2));
    fs.writeFileSync(path.join(mod, 'index.js'), body);
    return root;
}

const UNGUARDED = `
const load = () => { throw new Error('Could not locate the bindings file. Tried:\\n -> /nope/addon.node'); };
const addon = load();
module.exports = { checkAvailability: async () => addon.check() };
`;

const GUARDED = `
let addon;
try {
    addon = (() => { throw new Error('Could not locate the bindings file. Tried:\\n -> /nope/addon.node'); })();
} catch {
    addon = undefined;
}
module.exports = { checkAvailability: async () => (addon ? addon.check() : 'notConfiguredForUser') };
`;

test('a required module that cannot find its binary fails the staging gate by name', t => {
    const root = fakeStagedApp(t, UNGUARDED);
    const run = runGate(root);
    assert.equal(run.code, 1, 'the packaged app could not have started, so staging must stop:\n' + run.out);
    assert.match(run.out, /cannot start/i, 'and it says so in plain words');
    assert.match(run.out, /@fake\/addon/, 'naming the module that threw');
    assert.match(run.out, /Could not locate the bindings file/, 'quoting the real reason, not a generic failure');
});

test('the same module is accepted when its load is guarded and reports unavailability', t => {
    const root = fakeStagedApp(t, GUARDED);
    const run = runGate(root);
    assert.equal(run.code, 0, 'a tolerant loader must not be punished:\n' + run.out);
    assert.match(run.out, /staged addon load: ok/);
});

test('windows-ucv loads from the repository copy instead of killing the main process', () => {
    const ucv = path.join(APP, 'node_modules', '@signalapp', 'windows-ucv');
    const loaded = spawnSync(process.execPath, [ '-e', [
        'try { require(process.env.W); console.log("LOADED"); }',
        'catch (error) { console.log("THREW:" + String(error.message).split("\\n")[0]); process.exitCode = 3; }',
    ].join('\n') ], { encoding: 'utf8', env: Object.assign({}, process.env, { W: ucv }) });
    assert.equal(String(loaded.stdout || '').trim(), 'LOADED',
        'require("@signalapp/windows-ucv") must succeed on every platform: bundles/main.js requires it in its top-level module list, so a throw there is the app never starting');

    const answers = spawnSync(process.execPath, [ '-e', [
        'const m = require(process.env.W);',
        'Promise.all([',
        '  m.checkAvailability().then(v => "availability=" + v, e => "availability-threw: " + e.message),',
        '  m.requestVerification("确认身份").then(v => "verification=" + v, e => "verification-threw: " + e.message),',
        ']).then(parts => console.log(parts.join(" ")));',
    ].join('\n') ], { encoding: 'utf8', env: Object.assign({}, process.env, { W: ucv }) });
    const out = String(answers.stdout || '').trim();
    if (process.platform === 'win32') {
        assert.match(out, /availability=\w+/, 'both functions answer instead of throwing: ' + out);
        assert.ok(!/availability=available/.test(out), 'with no addon packaged it must not claim Windows Hello is available: ' + out);
        assert.ok(/verification=\w+/.test(out), 'and requestVerification answers a status, which promptOSAuthMain maps to unauthorized: ' + out);
    } else {
        // Off Windows the package keeps its documented contract: these are never called, and they say why.
        assert.match(out, /availability-threw: This library works only on Windows/, out);
        assert.match(out, /verification-threw: This library works only on Windows/, out);
    }
});
