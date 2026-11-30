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

const bootSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-boot.js'), 'utf8');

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
    tmp, log, state, controller, store, platform,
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

test('P0-02b Windows settings quarantine: the file that can never decrypt is renamed and kept, and saves are accepted again', async () => {
  const ctx = makeCtx({ platform: 'win32' });
  try {
    const file = ctx.settingsFile;
    writeEncrypted(file, 'FAIL:main');
    fs.writeFileSync(`${file}.unreadable-1000`, JSON.stringify({ haituoEncrypted: 1, data: b64tag('FAIL:backup') }));
    const beforeMain = fs.readFileSync(file, 'utf8');
    const fresh = [];
    const dialogs = [];
    ctx.state.appReady = true;
    ctx.controller.decrypt = () => { throw Error('wrong DPAPI key (mock)'); };
    await ctx.store.recover([{ file, kind: 'settings' }], {
      owns: () => true,
      platform: 'win32',
      onRecover: () => { throw Error('nothing may be applied that was not decrypted'); },
      onFresh: (file_, meta) => { fresh.push({ file: file_, meta }); },
      notify: opts => { dialogs.push(opts); return Promise.resolve({ response: 0 }); },
    });
    const preserved = fs.readdirSync(ctx.tmp).filter(name => /^translation-settings\.json\.unreadable-\d{10,}$/u.test(name)).sort();
    assert.equal(preserved.length, 1, 'the poisoned ciphertext must be renamed aside exactly once: ' + JSON.stringify(preserved));
    assert.equal(fs.readFileSync(path.join(ctx.tmp, preserved[0]), 'utf8'), beforeMain, 'the renamed file must hold the original bytes: recovery never deletes a user setting');
    assert.ok(!fs.existsSync(file), 'the poisoned file must leave the save path, or the next launch defers all over again');
    assert.ok(ctx.store.state.readOk.has(file), 'the fresh start must unlock writes: this is the whole point, a user who can never save is the bug');
    assert.ok(!ctx.store.state.blockedFiles.has(file) && !ctx.store.state.deferred.has(file), 'the file must leave both the blocked and the deferred bookkeeping');
    assert.equal(fresh.length, 1, 'the caller must be told to put defaults in place');
    assert.equal(fresh[0].file, file);
    assert.equal(fresh[0].meta.kind, 'settings', 'and told which file started fresh, so boot applies defaults to settings and not to the cache');
    jsonEq(fresh[0].meta.quarantined, path.join(ctx.tmp, preserved[0]), 'the hand-off must name the preserved file');
    assert.equal(dialogs.length, 1, 'a silent reset to defaults is exactly what he reports as "我的设置没了"');
    assert.equal(dialogs[0].type, 'warning');
    assert.match(String(dialogs[0].title), /设置文件无法解密/u, `dialog title was: ${dialogs[0].title}`);
    assert.match(String(dialogs[0].message), /默认设置继续运行/u, `dialog message was: ${dialogs[0].message}`);
    assert.ok(String(dialogs[0].detail).includes(preserved[0]) && /未删除/u.test(String(dialogs[0].detail)), `the dialog must name the kept file: ${dialogs[0].detail}`);
    assert.ok(warnsOrErrors(ctx).some(m => m.includes('undecryptable after app ready')), 'the failed decrypt must be logged');
    assert.ok(warns(ctx).some(m => m.includes('preserved the old file as') && m.includes('started fresh')), 'the log must say both what was kept and what changed: ' + JSON.stringify(warns(ctx)));
    // The claim being tested is that saves work again, so the suite has to make one.
    const ok = ctx.store.write(file, { provider: 'deepl', myLanguage: 'zh' });
    assert.equal(ok, true, 'a save after the quarantine must be accepted');
    jsonEq(JSON.parse(fs.readFileSync(file, 'utf8')), { provider: 'deepl', myLanguage: 'zh' }, 'and must land');
  } finally { cleanup(ctx); }
});

test('P0-02b an unclassified path is never renamed: the quarantine licence comes from the caller', async () => {
  const ctx = makeCtx({ platform: 'win32' });
  try {
    const file = ctx.settingsFile;
    writeEncrypted(file, 'FAIL:main');
    const before = fs.readFileSync(file, 'utf8');
    const fresh = [];
    ctx.state.appReady = true;
    ctx.controller.decrypt = () => { throw Error('wrong DPAPI key (mock)'); };
    await ctx.store.recover([file], { owns: () => true, platform: 'win32', onFresh: () => { fresh.push(1); }, onRecover: () => { throw Error('must not recover'); } });
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'a file nobody classified keeps its bytes and its address');
    assert.ok(!ctx.store.state.readOk.has(file), 'and it must not unlock writes');
    assert.equal(fresh.length, 0, 'nothing may be reset to defaults behind a caller that did not ask for it');
    assert.ok(warnsOrErrors(ctx).some(m => m.includes('and its backups are unreadable')), 'the refusal is still logged: ' + JSON.stringify(ctx.log.entries));
  } finally { cleanup(ctx); }
});

test('P0-02b off Windows a settings file is left alone: a late keychain answer must not be spent on a reset', async () => {
  const ctx = makeCtx({ platform: 'darwin' });
  try {
    const file = ctx.settingsFile;
    writeEncrypted(file, 'FAIL:main');
    const before = fs.readFileSync(file, 'utf8');
    const fresh = [];
    ctx.state.appReady = true;
    ctx.controller.decrypt = () => { throw Error('keychain denied (mock)'); };
    await ctx.store.recover([{ file, kind: 'settings' }], {
      owns: () => true, platform: 'darwin', onFresh: () => { fresh.push(1); }, onRecover: () => { throw Error('must not recover'); },
      notify: () => { throw Error('no dialog expected'); },
    });
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'macOS keeps the ciphertext: the prompt may be answered on a later launch');
    assert.ok(!ctx.store.state.readOk.has(file), 'and the write gate stays shut, so defaults cannot clobber it');
    assert.equal(fresh.length, 0, 'no silent reset off Windows');
  } finally { cleanup(ctx); }
});

test('P0-02c an undecryptable translation cache is renamed on every platform and starts fresh, with no dialog', async () => {
  for (const platform of ['win32', 'darwin']) {
    const ctx = makeCtx({ platform });
    try {
      const file = ctx.cacheFile;
      writeEncrypted(file, 'FAIL:cache');
      const before = fs.readFileSync(file, 'utf8');
      const fresh = [];
      const dialogs = [];
      ctx.state.appReady = true;
      ctx.controller.decrypt = () => { throw Error('cross-platform ciphertext (mock)'); };
      await ctx.store.recover([{ file, kind: 'cache' }], {
        owns: () => true, platform,
        onRecover: () => { throw Error('must not recover'); },
        onFresh: (file_, meta) => { fresh.push({ file: file_, meta }); },
        notify: opts => { dialogs.push(opts); return Promise.resolve({}); },
      });
      const preserved = fs.readdirSync(ctx.tmp).filter(name => /^translation-cache\.json\.undecryptable-\d{10,}$/u.test(name));
      assert.equal(preserved.length, 1, platform + ': the cache must be renamed aside: ' + JSON.stringify(preserved));
      assert.equal(fs.readFileSync(path.join(ctx.tmp, preserved[0]), 'utf8'), before, platform + ': and kept byte-identical');
      assert.ok(ctx.store.state.readOk.has(file), platform + ': a fresh cache must be writable');
      assert.equal(fresh.length, 1, platform + ': the engine seam must be told to start a fresh map');
      assert.equal(fresh[0].meta.kind, 'cache', platform + ': and told it was the cache');
      assert.equal(dialogs.length, 0, platform + ': a lost translation cache is not worth interrupting the user for');
      assert.equal(ctx.store.write(file, { 'zh|en|hello': { text: '你好' } }), true, platform + ': the next cache save must land');
    } finally { cleanup(ctx); }
  }
});

test('P0-02d a child profile may not quarantine the shared settings file it does not own', async () => {
  const ctx = makeCtx({ platform: 'win32' });
  try {
    const file = ctx.settingsFile;
    writeEncrypted(file, 'FAIL:main');
    const before = fs.readFileSync(file, 'utf8');
    const fresh = [];
    ctx.state.appReady = true;
    ctx.controller.decrypt = () => { throw Error('wrong DPAPI key (mock)'); };
    await ctx.store.recover([{ file, kind: 'settings' }], {
      owns: () => false, platform: 'win32',
      onRecover: () => { throw Error('a child may not apply settings'); },
      onFresh: () => { fresh.push(1); },
      notify: () => { throw Error('a child must not show the dialog'); },
    });
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the single-writer rule covers the last resort as well as the save');
    assert.ok(!fs.readdirSync(ctx.tmp).some(name => /\.unreadable-\d{10,}$/u.test(name)), 'a child renaming the shared file would strand it under a key nobody can read');
    assert.equal(fresh.length, 0);
  } finally { cleanup(ctx); }
});

test('a quarantine that worked is not undone by the two things that can fail after it', async () => {
  /* Two independent seams run after the rename, and headless CI breaks the first one while a bad caller breaks the
   * second: notify can throw synchronously (no screen), and the fresh-start hand-off can throw (settings.apply
   * rejects a masked key). Neither may reach the outer catch, because the outer catch means "the file is still
   * poisoned" and the file is not — it is renamed, unlocked, and about to be saved over.
   */
  for (const [name, break_] of [['dialog', { notify: () => { throw Error('no dialog in this process (mock)'); } }], ['fresh start', { onFresh: () => { throw Error('defaults not wired (mock)'); } }]]) {
    const ctx = makeCtx({ platform: 'win32' });
    try {
      const file = ctx.settingsFile;
      writeEncrypted(file, 'FAIL:main');
      const fresh = [];
      const dialogs = [];
      ctx.state.appReady = true;
      ctx.controller.decrypt = () => { throw Error('wrong DPAPI key (mock)'); };
      await ctx.store.recover([{ file, kind: 'settings' }], {
        owns: () => true, platform: 'win32',
        onRecover: () => { throw Error('must not recover'); },
        onFresh: (f, meta) => { if (break_.onFresh) return break_.onFresh(f, meta); fresh.push(meta); },
        notify: opts => { if (break_.notify) return break_.notify(opts); dialogs.push(opts); return Promise.resolve({}); },
      });
      assert.ok(ctx.store.state.readOk.has(file), name + ': the quarantine still happened and the file is still unlocked');
      assert.ok(fs.readdirSync(ctx.tmp).some(n => /^translation-settings\.json\.unreadable-\d{10,}$/u.test(n)), name + ': and the bytes are still preserved under the new name');
      assert.ok(!warns(ctx).some(m => m.includes('recovery of') && m.includes('failed')), name + ': a broken seam after the rename is not reported as a failed recovery: ' + JSON.stringify(warns(ctx)));
      if (name === 'dialog') {
        assert.ok(warns(ctx).some(m => m.includes('settings dialog could not be shown')), 'the dialog failure is written down on its own');
        assert.equal(fresh.length, 1, 'and the fresh start still ran');
      } else {
        assert.equal(dialogs.length, 1, 'the user is still told his settings were preserved');
        assert.ok(warns(ctx).some(m => m.includes('the fresh start did not apply')), 'the failed hand-off has its own line: ' + JSON.stringify(warns(ctx)));
      }
    } finally { cleanup(ctx); }
  }
});

test('boot actually calls the recovery it deferred, on both files, without blocking ready', () => {
  /* The store and the settings layer carried the whole mechanism for four releases and nothing invoked it: the
   * deferred set filled up at pre-ready read and no caller ever drained it, so a keychain that answered late left
   * the app running on defaults and refusing every save for the rest of the session. Pins the call site, because a
   * mechanism nobody calls is not a feature.
   */
  assert.match(bootSource, /protectedStore\.recover\(\[/u, 'haituo-boot.js must drain the deferred reads after ready');
  assert.match(bootSource, /whenReady\(\)\.then\(\(\) => protectedStore\.recover/u, 'and it must be driven off app ready, not off a timer');
  assert.doesNotMatch(bootSource, /await protectedStore\.recover/u, 'recovery must never be awaited by ready: the retry loop is exactly what froze app ready in P0-02');
  assert.match(bootSource, /\{ file: settings\.file, kind: "settings" \}/u, 'the settings file must be classified, or the quarantine has no licence');
  assert.match(bootSource, /\{ file: settings\.cacheFile, kind: "cache" \}/u, 'and so must the translation cache');
  assert.match(bootSource, /owns: file => file !== settings\.file \|\| ownsSharedSettings/u, 'the single-writer rule has to reach recovery, not only persistNow');
  assert.match(bootSource, /translateEngine\.adoptTranslationCache\(value\)/u, 'a recovered cache goes back to the engine');
  assert.match(bootSource, /await settings\.apply\(value\)/u, 'a recovered config goes through settings.apply, so it persists and broadcasts');
  assert.match(bootSource, /await settings\.apply\(settings\.read\(\)\)/u, 'a fresh start applies the defaults read() seeds');
  assert.match(bootSource, /deferred settings recovery failed/u, 'a throwing recovery is written down instead of killing boot');
});


test('only the protected store renames a protected file', () => {
  /* A second renamer is how this chain would break next: the write gate lives in the store, so anything that
   * renames a protected file behind its back leaves readOk pointing at a path that no longer exists and the user is
   * refused again — this time with a log that says the file was quarantined. The engine had exactly such a helper;
   * it now receives the fresh map instead of moving the file.
   */
  const engineSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-translate-engine.js'), 'utf8');
  assert.doesNotMatch(engineSource, /undecryptable-|unreadable-/u, 'the translation engine must not rename protected files');
  assert.equal(typeof engineModule.discardUnreadableTranslationCache, 'undefined', 'and it must not still export a helper that did');
  /* The scan is over every module the app loads, because the failure this guards is two owners: one renames the
   * file, the other still believes the old path is the settings, and the user is refused again with a log that says
   * it was quarantined.
   */
  const renamers = fs.readdirSync(path.join(__dirname, '..', 'src', 'app', 'js'))
    .filter(name => name.endsWith('.js'))
    .filter(name => !name.startsWith('haituo-page-') && !name.startsWith('caisheng-'))
    .filter(name => /unreadable-|undecryptable-/u.test(fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', name), 'utf8')));
  assert.deepEqual(renamers, ['haituo-protected-store.js'], 'only the store may name a quarantined protected file: ' + JSON.stringify(renamers));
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
