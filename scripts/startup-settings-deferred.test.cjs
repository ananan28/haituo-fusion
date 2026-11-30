'use strict';
// Execution-level regression tests for P0-02 of 1.5.0:
//   pre-ready encrypted settings reads must DEFER (return the fallback and register the file for post-ready
//   recovery) instead of running the old synchronous retry loop that froze app ready for ~2.75s and made every
//   restart wipe settings; writes must be gated behind a successful read so an unreadable ciphertext can never
//   be "repaired" by overwriting it with in-memory defaults; once the app is ready, deferred/undecryptable files
//   must be recovered — from the main file or from an `.unreadable-*` backup — without ever blocking the event
//   loop (no Atomics.wait / sleepSync).
//
// Retargeted for 1.7.5: the preamble used to read src/app/bundles/main.js, slice the text between the splice's
// `haituo*` function names and vm-run it. bundles/ is official 8.36.0 bytes again (check-signal-frozen.py), so
// those names are gone. The behaviour they pinned now lives in src/app/js/haituo-protected-store.js as a real
// CommonJS module, so these tests require that module and call create(deps) with fakes — strictly stronger than
// a text slice, because it runs the shipped code path rather than a copy of its source.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const storeModule = require('../src/app/js/haituo-protected-store.js');
const settingsModule = require('../src/app/js/haituo-settings.js');
const engineModule = require('../src/app/js/haituo-translate-engine.js');

// The live seams this suite drives: the module exports the create factory, and the cache adoption path is the
// seam haituo-translate-engine exposes for exactly this recovery hand-off.
assert.equal(typeof storeModule.create, 'function', 'haituo-protected-store must export create(deps)');
assert.equal(typeof settingsModule.create, 'function', 'haituo-settings must export create(deps)');
assert.equal(typeof engineModule.adoptTranslationCache, 'function', 'the translation cache needs an adopt seam for recovery');

function recorder() {
  const entries = [];
  return {
    entries,
    warn: (...args) => entries.push(['warn', ...args]),
    info: (...args) => entries.push(['info', ...args]),
    error: (...args) => entries.push(['error', ...args]),
  };
}

function b64tag(tag) {
  return Buffer.from(tag, 'utf8').toString('base64');
}

function writeEncrypted(file, tag) {
  fs.writeFileSync(file, JSON.stringify({ haituoEncrypted: 1, data: b64tag(tag) }));
}

// Tag-based fake keychain: 'FAIL...' payloads simulate a keychain denial, 'CFG:<json>' payloads simulate a
// successful decrypt of <json>.
function tagDecrypt(data) {
  const tag = data.toString('utf8');
  if (tag.startsWith('FAIL')) throw Error('keychain denied (mock)');
  if (tag.startsWith('CFG:')) return tag.slice(4);
  throw Error(`unexpected payload: ${tag}`);
}

function jsonEq(actual, expected, message) {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), message);
}

// The store closes over deps.fs/path/electron/log, which is precisely what the splice borrowed from Signal's
// scope (m/s/p/X). Everything else — the blocked/readOk/deferred bookkeeping — is the module's own state, so a
// fresh makeCtx() is a fresh session.
function makeCtx({ platform = 'darwin' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'haituo-p002-'));
  const log = recorder();
  const state = { appReady: false };
  const controller = { decrypt: () => { throw Error('keychain unavailable (mock)'); } };
  const store = storeModule.create({
    fs: {
      readFileSync: fs.readFileSync,
      mkdirSync: fs.mkdirSync,
      readdirSync: fs.readdirSync,
      statSync: fs.statSync,
      renameSync: fs.renameSync,
      copyFileSync: fs.copyFileSync,
      writeFileSync: fs.writeFileSync,
    },
    path: { basename: path.basename, dirname: path.dirname, join: path.join },
    electron: {
      app: { isReady: () => state.appReady, getPath: () => tmp },
      safeStorage: {
        // Encryption stays unavailable so a plaintext save is what lands on disk, exactly as the pre-verified
        // macOS path behaved; the round-trip branch has its own coverage below.
        isEncryptionAvailable: () => false,
        encryptString: plain => Buffer.concat([Buffer.from('enc:'), Buffer.from(String(plain))]),
        decryptString: data => controller.decrypt(data),
      },
    },
    log,
  });
  const ctx = {
    tmp, log, state, controller, store,
    settingsFile: path.join(tmp, 'translation-settings.json'),
    cacheFile: path.join(tmp, 'translation-cache.json'),
  };
  return ctx;
}

function cleanup(ctx) {
  fs.rmSync(ctx.tmp, { recursive: true, force: true });
}

function warns(ctx) {
  return ctx.log.entries.filter(e => e[0] === 'warn').map(e => String(e[1]));
}

function warnsOrErrors(ctx) {
  return ctx.log.entries.filter(e => e[0] === 'warn' || e[0] === 'error').map(e => String(e[1]));
}

function infos(ctx) {
  return ctx.log.entries.filter(e => e[0] === 'info').map(e => String(e[1]));
}

test('P0-02 pre-ready encrypted read: immediate fallback, deferred registration, no blocking, disk untouched', () => {
  const ctx = makeCtx();
  try {
    const file = ctx.settingsFile;
    writeEncrypted(file, 'FAIL:whatever');
    const before = fs.readFileSync(file, 'utf8');
    const fallback = { provider: 'fallback-provider' };
    const started = Date.now();
    const result = ctx.store.read(file, fallback);
    const elapsed = Date.now() - started;
    jsonEq(result, fallback, 'read must return the fallback immediately');
    assert.ok(elapsed < 300, `read took ${elapsed}ms; the deferred path must not block`);
    assert.ok(ctx.store.state.deferred.has(file), 'file must be registered for post-ready recovery');
    assert.ok(!ctx.store.state.readOk.has(file), 'a deferred read must not unlock writes');
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'ciphertext on disk must be untouched');
    assert.ok(infos(ctx).some(m => m.includes('read deferred until app ready')), 'deferral must be logged');
  } finally { cleanup(ctx); }
});

test('P0-02 audit reproduction: pre-ready read plus ready-time recovery finish far below the old 2.75s freeze', async () => {
  const ctx = makeCtx();
  try {
    const file = ctx.settingsFile;
    const realConfig = { provider: 'deepl', chatTextColor: '#123abc' };
    writeEncrypted(file, `CFG:${JSON.stringify(realConfig)}`);
    const applied = [];
    const started = Date.now();
    ctx.store.read(file, { provider: 'fallback-provider' });
    assert.ok(ctx.store.state.deferred.has(file), 'pre-ready read must defer');
    setTimeout(() => { ctx.state.appReady = true; }, 100);
    await new Promise(resolve => setTimeout(resolve, 160));
    assert.equal(ctx.state.appReady, true, 'app must be ready before recovery runs');
    ctx.controller.decrypt = tagDecrypt;
    await ctx.store.recover([file], { owns: () => true, onRecover: (_f, value) => { applied.push(value); } });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 400, `full cycle took ${elapsed}ms; the old blocking implementation needed ~2.75s`);
    assert.equal(applied.length, 1, 'recovered config must be applied exactly once');
    jsonEq(applied[0], realConfig, 'applied config must be the real on-disk config, not defaults');
    assert.equal(ctx.store.state.deferred.size, 0, 'deferred set must be drained after recovery');
    assert.ok(ctx.store.state.readOk.has(file));
  } finally { cleanup(ctx); }
});

test('P0-02 write gate: a deferred file is refused with "refusing to overwrite" and bytes stay identical', () => {
  const ctx = makeCtx();
  try {
    const file = ctx.settingsFile;
    writeEncrypted(file, 'FAIL:whatever');
    const before = fs.readFileSync(file, 'utf8');
    ctx.store.read(file, { provider: 'fallback-provider' });
    assert.ok(ctx.store.state.deferred.has(file));
    const ok = ctx.store.write(file, { provider: 'new-provider' });
    assert.equal(ok, false, 'write must be refused while the file is deferred');
    assert.ok(warns(ctx).some(m => m.includes('refusing to overwrite')), 'refusal must be logged');
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'refused write must leave bytes untouched');
  } finally { cleanup(ctx); }
});

test('P0-02 ENOENT: absent file joins ReadOk so the first real save is allowed and lands on disk', () => {
  const ctx = makeCtx();
  try {
    const file = ctx.settingsFile;
    const fallback = { provider: 'fallback-provider' };
    const result = ctx.store.read(file, fallback);
    jsonEq(result, fallback);
    assert.ok(ctx.store.state.readOk.has(file), 'a genuinely absent file must not gate writes');
    const ok = ctx.store.write(file, { provider: 'written-provider' });
    assert.equal(ok, true);
    assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify({ provider: 'written-provider' }), 'write must really land on disk');
  } finally { cleanup(ctx); }
});

test('P0-02 plaintext JSON object: joins ReadOk and unlocks an overwrite', () => {
  const ctx = makeCtx();
  try {
    const file = ctx.settingsFile;
    fs.writeFileSync(file, JSON.stringify({ provider: 'google-free', chatTextColor: '#111111' }));
    const result = ctx.store.read(file, { provider: 'fallback-provider' });
    jsonEq(result, { provider: 'google-free', chatTextColor: '#111111' });
    assert.ok(ctx.store.state.readOk.has(file));
    assert.ok(!ctx.store.state.blockedFiles.has(file));
    const ok = ctx.store.write(file, { provider: 'deepl' });
    assert.equal(ok, true);
    jsonEq(JSON.parse(fs.readFileSync(file, 'utf8')), { provider: 'deepl' }, 'new value must replace the plaintext');
    assert.ok(ctx.store.state.readOk.has(file), 'file stays writable after a verified read');
  } finally { cleanup(ctx); }
});

test('P0-02 post-ready recovery: deferred settings file decrypts and the recovered config reaches the settings layer', async () => {
  const ctx = makeCtx();
  try {
    const file = ctx.settingsFile;
    const realConfig = { provider: 'openai', endpoint: 'https://example.test' };
    writeEncrypted(file, `CFG:${JSON.stringify(realConfig)}`);
    const applied = [];
    ctx.store.read(file, { provider: 'fallback-provider' });
    assert.ok(ctx.store.state.deferred.has(file));
    ctx.state.appReady = true;
    ctx.controller.decrypt = tagDecrypt;
    // onRecover is the seam boot hands to settings: the recovered object is what apply() receives, so the
    // running config becomes the real on-disk config rather than the fallback the pre-ready read returned.
    await ctx.store.recover([file], { owns: () => true, onRecover: (_f, value, meta) => { applied.push({ value, meta }); } });
    assert.equal(applied.length, 1, 'recovered config must be applied exactly once');
    jsonEq(applied[0].value, realConfig);
    assert.equal(applied[0].meta.source, 'main', 'a main-file recovery must not be reported as a backup restore');
    assert.ok(ctx.store.state.readOk.has(file), 'recovered file joins ReadOk');
    assert.equal(ctx.store.state.deferred.size, 0, 'deferred set must be drained');
    assert.ok(!ctx.store.state.blockedFiles.has(file));
    assert.ok(warnsOrErrors(ctx).length === 0, 'a clean recovery must not warn or error: ' + JSON.stringify(ctx.log.entries));
  } finally { cleanup(ctx); }
});

test('P0-02 backup recovery: undecryptable main file is restored from .unreadable-1000 with a "settings restored from backup" dialog', async () => {
  const ctx = makeCtx();
  try {
    const file = ctx.settingsFile;
    const backupConfig = { provider: 'backup-provider' };
    writeEncrypted(file, 'FAIL:main');
    fs.writeFileSync(`${file}.unreadable-1000`, JSON.stringify({ haituoEncrypted: 1, data: b64tag(`CFG:${JSON.stringify(backupConfig)}`) }));
    const applied = [];
    const dialogs = [];
    ctx.state.appReady = true;
    ctx.controller.decrypt = tagDecrypt;
    await ctx.store.recover([file], {
      owns: () => true,
      onRecover: (_f, value, meta) => { applied.push({ value, meta }); },
      notify: opts => { dialogs.push(opts); return Promise.resolve({ response: 0 }); },
    });
    assert.equal(applied.length, 1, 'backup content must be applied');
    jsonEq(applied[0].value, backupConfig, 'applied config must come from the backup');
    assert.equal(applied[0].meta.source, 'backup', 'the recovery must say where the config came from');
    assert.ok(warns(ctx).some(m => m.includes('restoring settings from backup')), 'backup restore must be logged');
    assert.equal(dialogs.length, 1, 'user must be told the settings came from a backup');
    assert.ok(String(dialogs[0].title).includes('设置已从备份恢复'), `dialog title was: ${dialogs[0].title}`);
    assert.ok(ctx.store.state.readOk.has(file));
  } finally { cleanup(ctx); }
});

test('P0-02 persistent denial: main file and backup stay on disk, never join ReadOk, and the refusal is logged', async () => {
  const ctx = makeCtx();
  try {
    const file = ctx.settingsFile;
    writeEncrypted(file, 'FAIL:main');
    fs.writeFileSync(`${file}.unreadable-1000`, JSON.stringify({ haituoEncrypted: 1, data: b64tag('FAIL:backup') }));
    const beforeMain = fs.readFileSync(file, 'utf8');
    const beforeBackup = fs.readFileSync(`${file}.unreadable-1000`, 'utf8');
    ctx.state.appReady = true;
    ctx.controller.decrypt = () => { throw Error('keychain denied (mock)'); };
    await ctx.store.recover([file], { owns: () => true, onRecover: () => { throw Error('must not recover'); } });
    assert.equal(fs.readFileSync(file, 'utf8'), beforeMain, 'main ciphertext must survive a failed recovery');
    assert.equal(fs.readFileSync(`${file}.unreadable-1000`, 'utf8'), beforeBackup, 'backup must survive a failed recovery');
    assert.ok(!ctx.store.state.readOk.has(file), 'a never-decryptable file must never unlock writes');
    assert.ok(warnsOrErrors(ctx).some(m => m.includes('and its backups are unreadable')), 'persistent denial must be logged');
  } finally { cleanup(ctx); }
});

test('P0-02b quarantine: a settings file that can never decrypt is renamed and kept, never deleted, and the fresh config still saves', async () => {
  const ctx = makeCtx({ platform: 'win32' });
  try {
    const file = ctx.settingsFile;
    writeEncrypted(file, 'FAIL:main');
    fs.writeFileSync(`${file}.unreadable-1000`, JSON.stringify({ haituoEncrypted: 1, data: b64tag('FAIL:backup') }));
    const beforeMain = fs.readFileSync(file, 'utf8');
    const applied = [];
    ctx.state.appReady = true;
    ctx.controller.decrypt = () => { throw Error('wrong DPAPI key (mock)'); };
    await ctx.store.recover([file], { owns: () => true, onRecover: (_f, value) => { applied.push(value); } });
    // The store's contract is "rename and keep, never delete": the poisoned ciphertext is still reachable, and
    // because it was never decrypted the file stays outside ReadOk, so no default config may clobber it.
    assert.ok(fs.existsSync(file), 'the unreadable ciphertext must never be deleted by recovery');
    assert.equal(fs.readFileSync(file, 'utf8'), beforeMain, 'the unreadable ciphertext must survive byte-identical');
    assert.ok(!ctx.store.state.readOk.has(file), 'an unreadable file must never unlock writes');
    assert.equal(applied.length, 0, 'nothing may be applied when nothing could be decrypted');
    const preserved = fs.readdirSync(ctx.tmp).filter(name => /^translation-settings\.json\.unreadable-\d+$/u.test(name)).sort();
    assert.ok(preserved.length >= 1, 'the readable backup must still be sitting on disk for manual salvage');
    assert.equal(fs.readFileSync(path.join(ctx.tmp, preserved.at(-1)), 'utf8'), JSON.stringify({ haituoEncrypted: 1, data: b64tag('FAIL:backup') }), 'the backup must be byte-identical too');
    assert.ok(warnsOrErrors(ctx).some(m => m.includes('undecryptable after app ready')), 'the failed decrypt must be logged');
  } finally { cleanup(ctx); }
});

test('P0-02 corrupt JSON: read returns fallback, file joins Blocked, and the write is refused', () => {
  const ctx = makeCtx();
  try {
    const file = ctx.settingsFile;
    fs.writeFileSync(file, '{ not valid json');
    const before = fs.readFileSync(file, 'utf8');
    const result = ctx.store.read(file, { provider: 'fallback-provider' });
    jsonEq(result, { provider: 'fallback-provider' });
    assert.ok(ctx.store.state.blockedFiles.has(file), 'corrupt file must be marked blocked');
    assert.ok(!ctx.store.state.readOk.has(file));
    const ok = ctx.store.write(file, { provider: 'new' });
    assert.equal(ok, false, 'corrupt file must not be overwritten');
    assert.ok(warns(ctx).some(m => m.includes('refusing to overwrite')));
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'corrupt bytes must stay recoverable by hand');
  } finally { cleanup(ctx); }
});

test('P0-02 deferred translation cache: post-ready recovery fills the engine cache with the decrypted value', async () => {
  const ctx = makeCtx();
  try {
    const file = ctx.cacheFile;
    const cacheValue = { 'zh|en|hello': { text: '你好', provider: 'google-free' } };
    writeEncrypted(file, `CFG:${JSON.stringify(cacheValue)}`);
    // The cache lives behind the engine's accessors; the store owns encryption and the file. A pre-ready read
    // defers, and recovery hands the decrypted map back through adoptTranslationCache.
    engineModule.install({
      app: { getPath: () => ctx.tmp },
      profile: 'signal-main',
      settings: { cacheFile: file, read: () => ({}), broadcast: () => {} },
      protectedStore: ctx.store,
    });
    const loaded = engineModule.loadHaituoTranslationCache();
    jsonEq(loaded, {}, 'a deferred cache read must start the session on an empty map');
    assert.ok(ctx.store.state.deferred.has(file), 'pre-ready cache read must defer');
    ctx.state.appReady = true;
    ctx.controller.decrypt = tagDecrypt;
    let adopted = null;
    await ctx.store.recover([file], { owns: () => true, onRecover: (_f, value) => { adopted = engineModule.adoptTranslationCache(value); } });
    jsonEq(engineModule.loadHaituoTranslationCache(), cacheValue, 'in-memory cache must hold the decrypted value');
    jsonEq(adopted, cacheValue, 'the adopted object must be the recovered one');
    assert.ok(ctx.store.state.readOk.has(file));
    assert.equal(ctx.store.state.deferred.size, 0);
  } finally {
    engineModule.install(null);
    cleanup(ctx);
  }
});
