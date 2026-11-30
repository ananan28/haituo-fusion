'use strict';
/*
The single-writer rule for translation-settings.json, and the reason it exists: on Windows safeStorage derives
its key from the per-userData Local State file, so a write from a child profile re-encrypts the shared settings
with a key the main process can never read. Every later save is then refused by the read-back gate — 16k+
refused writes and pool saves that silently reset to 2 primary / 1 backup entries. So exactly one process may
read or write that file, and children run on the unredacted snapshot main pushes to them.

Retargeted for 1.7.5. This suite used to slice `$p`, `em`, `haituoPublishGlobalSettings` and
`haituoCheckedConfigSet` out of src/app/bundles/main.js and run them in a vm, because on 1.6.x the splice owned
those functions. bundles/ is official Signal 8.36.0 bytes again, so none of those names exist there any more.
The live addresses are:
  $p()                            -> haituo-settings.js read()/childSnapshot(), profile-guarded at line 220
  em()                            -> haituo-settings.js apply()/persistNow(), guarded at line 262
  haituoPublishGlobalSettings     -> apply() -> hooks.publishGlobal -> haituo-child-routes publishGlobalSettings
  the renderer's redacted copy    -> haituo-settings.js broadcast()
  the child ack / stale-frame rule-> haituo-child-routes handleSettingsRequest (driven in startup-settings-sync)
So this file requires the real modules and drives them with fakes: production code again, not a re-implementation
of it. The two gates that had no injection-layer owner (the in-process bridge-ready ordering, and the preload's
haituoCheckedConfigSet) are covered where that code actually lives now — scripts/inprocess-view-lifecycle.test.cjs
and the panel's own save path in scripts/settings-panel.test.cjs — not re-typed here against names that are gone.
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const settingsModule = require('../src/app/js/haituo-settings.js');
const pools = require('../src/app/js/haituo-translation-pools.js');

assert.equal(typeof settingsModule.create, 'function', 'haituo-settings must export create(deps)');

const REAL = {
    provider: 'deepseek',
    targetLanguage: 'fr',
    apiKey: 'sk-main-secret',
    chatTranslationProvider: 'openai',
    translationPools: {
        primary: [{ provider: 'openai', apiKey: 'sk-real-primary', endpoint: 'https://api.example.test/v1', model: 'm1' }],
        backup: [{ provider: 'groq', apiKey: 'gsk-real-backup' }],
    },
};

// One settings instance over a throwaway appData, with the protected store replaced by a counter. The counters
// are the whole point: a child must leave them at zero.
function makeInstance({ profile = 'signal-main', appReady = true, writable = true, connected = false } = {}) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'haituo-writer-'));
    const calls = { reads: 0, writes: 0 };
    const writes = [];
    const sent = [];
    const app = { getPath: () => tmp, isReady: () => app.ready, on() {}, getVersion: () => '8.36.0' };
    app.ready = appReady;
    const broadcastTargets = [{ isDestroyed: () => false, send: (channel, payload) => sent.push({ channel, payload }) }];
    const electron = { app, webContents: { getAllWebContents: () => broadcastTargets }, nativeTheme: null };
    const log = { info() {}, warn() {}, error() {} };
    const forwarded = [];
    const hooks = { requestGlobalSettings: patch => { forwarded.push(patch); return { ok: true, snapshot: patch }; } };
    const previousConnected = process.connected;
    Object.defineProperty(process, 'connected', { value: connected, configurable: true, writable: true });
    // Behave like a file, not like a stub that forgets: read() answers with the last write, so read()'s own
    // migrations (each of which persists once) run for this instance exactly once instead of on every read.
    let stored = null;
    const store = {
        read: (file, fallback) => {
            calls.reads += 1;
            if (profile !== 'signal-main') throw Error('a child profile must never open the shared settings file');
            return stored ? { ...stored } : { ...fallback };
        },
        write: (file, value) => {
            calls.writes += 1;
            writes.push({ file, value });
            if (writable) stored = JSON.parse(JSON.stringify(value));
            return writable;
        },
        describeError: error => String((error && error.message) || error),
    };
    const settings = settingsModule.create({ app, electron, profile, store, log, hooks });
    return {
        settings, calls, writes, sent, forwarded, app, tmp, log,
        // read() runs its own migrations, and each migration that fires persists. Counting every write would
        // measure those instead of the save, so the gates below count writes that carry the field being saved.
        saved: provider => writes.filter(entry => entry.value && entry.value.provider === provider).length,
        restore: () => {
            Object.defineProperty(process, 'connected', { value: previousConnected, configurable: true, writable: true });
            fs.rmSync(tmp, { recursive: true, force: true });
        },
    };
}

/* ========================================================= a child reads only what main pushed */
test('a child profile answers from the main-pushed snapshot and never opens the shared file', () => {
    const h = makeInstance({ profile: 'signal-child', connected: true });
    try {
        // Premise, self-proved: this instance would throw the moment anything reached for store.read().
        const pushed = { ...REAL, __v: 4 };
        h.settings.receivePushed(pushed);
        const cfg = h.settings.read();
        assert.equal(h.calls.reads, 0, 'a child read of translation-settings.json is what poisons the file');
        assert.equal(cfg.provider, 'deepseek', 'ordinary settings pass through');
        assert.equal(cfg.targetLanguage, 'fr');
        assert.equal(cfg.translationPools.primary[0].apiKey, 'sk-real-primary', 'real keys arrive over the push, not the file');
        assert.equal(cfg.translationPools.backup[0].apiKey, 'gsk-real-backup');
        assert.equal(cfg.voiceTranscriptionProvider, 'groq', 'unset defaults still apply under the pushed keys');
        assert.equal(h.settings.version(), 4, 'the pushed stamp becomes the child\'s stamp, so its next frame is not stale');
    } finally { h.restore(); }
});

test('before anything is pushed a child still answers with defaults instead of touching the file', () => {
    const h = makeInstance({ profile: 'signal-child', connected: true });
    try {
        const cfg = h.settings.read();
        assert.equal(h.calls.reads, 0);
        assert.equal(cfg.chatTranslationProvider, 'google-free');
        assert.equal(cfg.autoTranslateIncoming, true, 'the 1.6.9 switches default to on, in every process');
    } finally { h.restore(); }
});

/* ============================================================ a child save forwards and never writes */
test('a child save forwards the patch to main and writes nothing itself', () => {
    const h = makeInstance({ profile: 'signal-child', connected: true });
    try {
        h.settings.receivePushed({ ...REAL, __v: 4 });
        const result = h.settings.apply({ provider: 'deepl', __v: 4 });
        assert.equal(h.calls.writes, 0, 'a child write re-encrypts the shared file under its own safeStorage key');
        assert.equal(h.forwarded.length, 1, 'the save is handed to the single writer instead');
        assert.equal(h.forwarded[0].provider, 'deepl');
        assert.equal(h.forwarded[0].translationPools.primary[0].apiKey, 'sk-real-primary', 'the forwarded patch keeps the real keys it was pushed');
        assert.ok(result && typeof result === 'object', 'apply() never answers undefined, so a refused write stays distinguishable');
    } finally { h.restore(); }
});

test('twenty child saves still accumulate no writes and no pending file operations', () => {
    const h = makeInstance({ profile: 'signal-child', connected: true });
    try {
        for (let i = 0; i < 20; i += 1) h.settings.apply({ poolIndex: i });
        assert.equal(h.calls.writes, 0);
        assert.equal(h.forwarded.length, 20, 'every save reached main, none was queued locally');
    } finally { h.restore(); }
});

/* =============================================================== main is the writer, and only after ready */
test('main defers a pre-ready write and persists once the app is ready', () => {
    const h = makeInstance({ profile: 'signal-main', appReady: false });
    try {
        h.settings.apply({ provider: 'deepl' });
        assert.equal(h.saved('deepl'), 0, 'safeStorage is unusable before app ready, so nothing may be written yet');
        h.app.ready = true;
        const result = h.settings.apply({ provider: 'deepl' });
        assert.equal(h.saved('deepl'), 1, 'main persists once it can, exactly once for one save');
        assert.equal(path.basename(h.writes.find(entry => entry.value.provider === 'deepl').file), 'translation-settings.json');
        assert.equal(result.ok, true, 'the caller is told the truth about the write it asked for');
    } finally { h.restore(); }
});

test('a refused main write is reported as a failure instead of a silent success', () => {
    const h = makeInstance({ profile: 'signal-main', writable: false });
    try {
        const result = h.settings.apply({ provider: 'deepl' });
        assert.equal(h.saved('deepl'), 1, 'the write was attempted');
        assert.equal(result.ok, false, 'a locked or undecryptable file must never look saved');
        assert.match(result.error, /无法写入/u);
    } finally { h.restore(); }
});

/* ============================== the two copies of a save: unredacted to children, redacted to renderers */
test('apply hands the real keys to the child publisher and only the sentinel to the renderer broadcast', () => {
    const h = makeInstance({ profile: 'signal-main' });
    try {
        h.settings.apply({ ...REAL, __v: 9 });
        const pushed = h.sent.map(entry => entry.payload);
        assert.ok(pushed.length >= 1, 'the renderer broadcast ran');
        assert.ok(pushed.every(config => String(config.apiKey).startsWith('__HAITUO_REDACTED__')), 'a renderer never sees a key');
        assert.ok(pushed.every(config => String(config.translationPools.primary[0].apiKey).startsWith('__HAITUO_REDACTED__')), 'nor a pool key');
        assert.equal(h.settings.snapshot().apiKey, 'sk-main-secret', 'the main-side snapshot keeps what it wrote');
        assert.equal(h.settings.read().apiKey, 'sk-main-secret', 'and read() answers with it, not with the sentinel');
    } finally { h.restore(); }
});

test('receivePushed never persists and never re-broadcasts, so a child cannot echo a frame back to main', () => {
    const h = makeInstance({ profile: 'signal-child', connected: true });
    try {
        h.settings.receivePushed({ ...REAL, __v: 11 });
        assert.equal(h.calls.writes, 0);
        assert.equal(h.sent.length, 0, 'adopting a push must not produce an outbound broadcast');
        assert.equal(h.settings.snapshot().__v, 11);
    } finally { h.restore(); }
});

/* =============================================== nothing else in the layer may write that file */
test('haituo-settings.persistNow is the only writer of translation-settings.json in the whole layer', () => {
    const dir = path.join(__dirname, '..', 'src', 'app', 'js');
    const writers = [];
    for (const entry of fs.readdirSync(dir)) {
        if (!entry.endsWith('.js')) continue;
        const text = fs.readFileSync(path.join(dir, entry), 'utf8');
        // Every protected write in the layer, with the first argument it passes. The translation cache goes
        // through the same store and is a different file, so it is listed but never counted as a settings write.
        for (const match of text.matchAll(/(?:^|[^\w$.])(?:store|protectedStore)\.write\(\s*([^,)]+)/gu)) {
            const target = match[1].trim();
            if (target === 'file' || /\.settings\.file\b/u.test(target) || /settingsFile/u.test(target)) writers.push(entry + ' -> ' + target);
        }
    }
    assert.deepEqual(writers, ['haituo-settings.js -> file'], 'a second writer of the shared file is exactly the 1.5.3 bug: ' + writers.join(', '));
    const source = fs.readFileSync(path.join(dir, 'haituo-settings.js'), 'utf8');
    assert.match(source, /if \(profile !== `signal-main` \|\| !appReady\(\)\) return;/u, 'persistNow must keep its child and pre-ready guards');
    assert.match(source, /if \(profile !== ['`]signal-main['`] && process\.connected\)/u, 'apply() must keep forwarding child patches to the single writer');
    assert.match(source, /if \(profile !== `signal-main`\) return childSnapshot\(\);/u, 'read() must keep answering a child from the pushed snapshot');
});

/* ============================================== the pools shapes the rule was protecting still accumulate */
test('a save loop accumulates three primary and two backup entries with keys intact', () => {
    let stored = pools.fromLegacy({ chatTranslationProvider: 'google-free' });
    const add = (group, apiKey) => {
        stored = pools.sanitize({ ...stored, [group]: [...stored[group], { provider: 'openai', apiKey, endpoint: 'https://api.example.test/v1', model: 'm1' }] });
    };
    add('primary', 'sk-p2'); add('primary', 'sk-p3'); add('backup', 'sk-b1'); add('backup', 'sk-b2');
    assert.deepEqual(stored.primary.map(p => p.apiKey), ['', 'sk-p2', 'sk-p3'], 'third primary entry must stick');
    assert.deepEqual(stored.backup.map(p => p.apiKey), ['sk-b1', 'sk-b2'], 'second backup entry must stick');
    assert.equal(pools.sanitize(stored).primary.length, 3, 'a reload must not drop entries');
    assert.equal(pools.sanitize(stored).backup.length, 2, 'a reload must not drop backup entries');
});

test('a pushed snapshot survives the pools normalisation the save path runs', () => {
    const h = makeInstance({ profile: 'signal-child', connected: true });
    try {
        h.settings.receivePushed({ ...REAL, __v: 3 });
        const forwarded = h.settings.apply({ targetLanguage: 'de' });
        assert.equal(forwarded.ok, true);
        assert.equal(h.forwarded[0].translationPools.primary.length, 1, 'the forwarded patch carries the pool it was given');
        assert.equal(h.forwarded[0].targetLanguage, 'de');
    } finally { h.restore(); }
});
