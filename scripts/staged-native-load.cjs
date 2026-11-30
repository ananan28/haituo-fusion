'use strict';
/*
Fail at staging when a module the publisher's own bundles require at startup needs a binary we did not ship.

Why this file exists: `bundles/main.js` opens with a flat list of `require(...)` calls — the publisher's module
registry — and two of them name packages that only work with a compiled addon. On 2026-11-30 run 46383524639 the
Windows job got:

    at bindings (…\win-unpacked\resources\app.asar\node_modules\bindings\bindings.js:121:9)

after searching seven paths under `@signalapp\windows-ucv`, exited with code 1 and left a window titled "Error".
Nothing about that is visible in a build log: the package staged fine, it simply had no `windows-ucv.node` for
Electron 44.1.0's ABI, and a top-level `bindings('windows-ucv')` in its own index threw before the app could
open a window. The installer was built, uploaded, and only died on the customer's machine — which is exactly what
scripts/build.py's `check_staged_modules` was written to prevent, one step short of requiring the module.

So this asks the real question: load every addon-backed module the bundles require, in a child process, and read
what it says.

  * a `bindings`/prebuild "cannot find the binary" failure is fatal — the packaged app cannot start;
  * any other throw is reported as a warning, because a module may legitimately need the Electron runtime,
    which only scripts/inprocess-native-check.cjs has at the end of the pipeline.

Usage: node scripts/staged-native-load.cjs <stagedAppDir>
*/
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const app = process.argv[2];
if (!app || !fs.existsSync(app)) {
    console.error('usage: node scripts/staged-native-load.cjs <stagedAppDir>');
    process.exit(2);
}
const root = path.resolve(app);
const bundles = [ 'bundles/main.js', 'bundles/preload/main.js' ].filter(name => fs.existsSync(path.join(root, name)));
if (!bundles.length) {
    console.error('no publisher bundles under ' + root + ' — refusing to report a clean load');
    process.exit(2);
}

// Every bare `require(`name`)` in the publisher bytes, minus node builtins. The bundles are minified with
// template literals, so both quote styles are collected.
const BUILTIN = new Set(require('node:module').builtinModules);
const required = new Set();
for (const name of bundles) {
    const bytes = fs.readFileSync(path.join(root, name), 'utf8');
    for (const match of bytes.matchAll(/\brequire\(\s*(?:`|'|")([^`'"]+)(?:`|'|")\s*\)/gu)) {
        const request = match[1];
        if (request.startsWith('node:') || request.startsWith('.') || BUILTIN.has(request)) continue;
        required.add(request);
    }
}

const mods = path.join(root, 'node_modules');
const hasBinary = dir => {
    let found = false;
    (function walk(at, depth) {
        if (found || depth > 6) return;
        let entries;
        try {
            entries = fs.readdirSync(at, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name === 'node_modules') continue;
            const full = path.join(at, entry.name);
            if (entry.isDirectory()) walk(full, depth + 1);
            else if (entry.name.endsWith('.node')) found = true;
        }
    })(dir, 0);
    return found;
};

const failures = [];
const warnings = [];
const checked = [];
for (const name of [ ...required ].sort()) {
    const dir = path.join(mods, name);
    if (!fs.existsSync(path.join(dir, 'package.json'))) continue; // not staged here: check_staged_modules owns that
    const binary = hasBinary(dir);
    // Only an addon-backed module can fail the way this one did. With no binary on disk there is nothing left to
    // prove: if the module reaches for `bindings()` at all, its require() throws on every runtime.
    if (!binary) {
        let main = 'index.js';
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
            main = pkg.main || (pkg.exports && typeof pkg.exports === 'string' ? pkg.exports : 'index.js');
        } catch {}
        const entry = path.join(dir, main);
        if (!fs.existsSync(entry)) continue;
        if (!/['"`]bindings['"`]|node-gyp-build|\.node\b/u.test(fs.readFileSync(entry, 'utf8'))) continue;
    }
    checked.push(name + (binary ? '' : ' (no binary)'));
    const probe = [
        // Pass the folder through the environment: with `node -e` the first user argument lands in argv[1], not
        // argv[2], and a silent undefined there made every probe "fail" with a TypeError instead of loading.
        'const dir = process.env.HAITUO_PROBE_MODULE;',
        'if (!dir) { console.log("THREW:no module to probe"); process.exitCode = 4; } else try { require(dir); console.log("LOADED"); } catch (error) {',
        '  console.log("THREW:" + String(error && error.message || error).split("\\n")[0]);',
        '  process.exitCode = 3;',
        '}',
    ].join('\n');
    const child = spawnSync(process.execPath, [ '-e', probe ], {
        encoding: 'utf8',
        timeout: 60000,
        env: Object.assign({}, process.env, { HAITUO_PROBE_MODULE: dir }),
    });
    const out = String(child.stdout || '').trim();
    const first = out.startsWith('THREW:') ? out.slice(6) : '';
    if (out === 'LOADED') continue;
    if (!binary && /could not locate the bindings file|no native build was found|no prebuild/iu.test(first)) {
        failures.push({ name, message: first.slice(0, 300) });
    } else {
        // A module that shipped its binary is asking for the Electron ABI, and only the runtime gate has it.
        warnings.push({ name, message: (first || String(child.stderr || '').split('\n')[0] || ('exit ' + child.status)).slice(0, 200) });
    }
}

console.log('staged addon load: probed ' + checked.length + ' addon-backed module(s) required by ' + bundles.join(', '));
for (const warning of warnings) console.log('  note ' + warning.name + ': ' + warning.message);
if (failures.length) {
    console.error('The packaged app cannot start: ' + failures.length + ' module(s) the bundles require at startup are missing their native binary.');
    for (const failure of failures) console.error('  ' + failure.name + ' -> ' + failure.message);
    console.error('Either stage the binary (project.json native list / a compiled addon) or make the module load lazily and report the feature unavailable, the way @signalapp/clonefile and @signalapp/mute-state-change already do.');
    process.exit(1);
}
console.log('staged addon load: ok');
