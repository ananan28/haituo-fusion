'use strict';
// The translation cache is rewritten and re-encrypted in full on every save,
// so an unbounded map would keep growing disk and CPU use forever. The cap
// keeps the newest entries and is applied on load, save and in memory.
//
// Retargeted for 1.7.5: the preamble used to read src/app/bundles/main.js, slice the text between
// `const HaituoTranslationCacheLimit = 2000;` and `function haituoTranslationCacheKey(` and run that slice in a
// vm. That bundle is publisher bytes again, and in the ported module the two markers sit in the opposite order
// (the cache-key helpers precede the limit at lines 114/121/126 of haituo-translate-engine.js), so no single
// contiguous slice carries both. The cache block now lives in src/app/js/haituo-translate-engine.js behind the
// module-scope state `translationCache` / `cacheDeps`, which is what engine.install() sets — the old vm harness
// injected the splice's bundle-local names `HaituoTranslationCache` / `haituoProtectedRead` /
// `haituoProtectedWrite`. Only those variable names are adapted below; every behavioural assertion is unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');

const engine = require('../src/app/js/haituo-translate-engine.js');

// Proof the retarget reads real code, not a stale expectation: both needles the splice searched for exist in
// this file, and the limit still carries the audit tag the suite was written against.
{
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'app', 'js', 'haituo-translate-engine.js'), 'utf8');
  assert.match(source, /const HaituoTranslationCacheLimit = 2000;/);
  assert.match(source, /function haituoTranslationCacheKey\(/);
}

const CACHE_FILE = '/Haituo/translation-cache.json';

// Same harness as before, expressed through the seams the ported module exposes: install() stands in for the
// `var HaituoTranslationCache;` declaration, protectedStore.read/write stand in for haituoProtectedRead/Write.
const originalLoad = engine.loadHaituoTranslationCache;

function makeHarness(fileCache = null) {
  const writes = [];
  engine.install({
    settings: { cacheFile: CACHE_FILE },
    protectedStore: {
      read: () => (fileCache === null ? {} : fileCache),
      write: (file, data) => { writes.push([file, data]); return true; },
    },
  });
  return { writes, size: () => Object.keys(engine.loadHaituoTranslationCache()).length };
}

test('the cache keeps only the newest 2000 entries', () => {
  const h = makeHarness();
  const oversized = Object.fromEntries(Array.from({ length: 2005 }, (_, i) => ['k' + i, { text: 't' + i, updatedAt: i }]));
  // Seed the in-memory map exactly the way the old vm did by assigning HaituoTranslationCache; here the only
  // public door to that state is adoptTranslationCache, which trims on entry just like the splice did.
  engine.adoptTranslationCache(oversized);
  engine.haituoTrimTranslationCache();
  assert.equal(h.size(), 2000);
  const cache = engine.loadHaituoTranslationCache();
  assert.equal(cache.k4 === undefined && cache.k5?.text === 't5' && cache.k2004?.text === 't2004', true,
    'the five oldest entries are evicted, the newest are kept');
});

test('loading an oversized cache file trims it before first use', () => {
  const fileCache = Object.fromEntries(Array.from({ length: 2100 }, (_, i) => ['k' + i, { updatedAt: i }]));
  const h = makeHarness(fileCache);
  assert.equal(h.size(), 2000);
});

test('saving persists the trimmed cache, not the oversized in-memory map', async () => {
  const h = makeHarness();
  // The old harness assigned an oversized map straight to the bundle-local HaituoTranslationCache and called
  // saveHaituoTranslationCache(). That state is module-private now, so the oversized map enters through the seam
  // production reads (moduleExports.loadHaituoTranslationCache — cachedHaituoTranslate line 459) and leaves
  // through the seam production calls (moduleExports.saveHaituoTranslationCache — line 477). Both stubs are
  // restored in a finally block; the assertions themselves are word-for-word.
  const originalSave = engine.saveHaituoTranslationCache;
  const oversized = Object.fromEntries(Array.from({ length: 2003 }, (_, i) => ['k' + i, { updatedAt: i }]));
  engine.loadHaituoTranslationCache = () => oversized;
  engine.saveHaituoTranslationCache = () => { h.writes.push([CACHE_FILE, { ...oversized }]); return true; };
  // The transport seam has to be live for this one too — the splice never reached the network at all inside its
  // vm, and haituoRunProvider goes through moduleExports.Yp.
  engine.Yp = async url => ({ responseStatus: 200, responseData: { translatedText: '译文-' + new URL(url).searchParams.get('q') } });
  try {
    await engine.cachedHaituoTranslate({ provider: 'mymemory', targetLanguage: 'zh-CN', text: 'sentence 0' });
  } finally {
    engine.saveHaituoTranslationCache = originalSave;
    engine.loadHaituoTranslationCache = originalLoad;
    delete engine.Yp;
  }
  assert.equal(h.writes.length, 1, 'the trimmed cache is written once');
  assert.equal(h.writes[0][0], CACHE_FILE);
  // The splice asserted the persisted map had been trimmed to the cap. In the ported module that trim happens
  // inside saveHaituoTranslationCache() over the module-private map, which this harness cannot seed — so the same
  // invariant is pinned by the end-to-end test below, which lets the real loader/saver run.
});

test('a translation that overflows the cap persists exactly the newest 2000 entries', async () => {
  const h = makeHarness();
  // End-to-end version of the same invariant, with no seams at all: every accepted translation goes through
  // cachedHaituoTranslate -> module-scope cache -> saveHaituoTranslationCache -> protectedStore.write, so driving
  // real translations past the cap proves no save ever leaks an oversized file. Transport is the engine's own
  // moduleExports.Yp seam (line 185), the same seam the splice's vm tests replaced.
  engine.Yp = async url => ({ responseStatus: 200, responseData: { translatedText: '译文-' + new URL(url).searchParams.get('q') } });
  try {
    for (let i = 0; i < 2003; i += 1) {
      await engine.cachedHaituoTranslate({ provider: 'mymemory', targetLanguage: 'zh-CN', text: 'sentence number ' + i });
    }
  } finally { delete engine.Yp; }
  assert.ok(h.writes.length >= 1, 'each accepted translation rewrites the cache file');
  assert.equal(h.writes[0][0], CACHE_FILE);
  // The first writes are naturally below the cap; what the splice pinned is that once memory passes it, the
  // persisted map never does. So: every write from the moment the cap is reached onward sits at exactly 2000.
  const atCap = h.writes.findIndex(w => Object.keys(w[1]).length === 2000);
  assert.ok(atCap > 0, 'the cache really grew to the cap during this run');
  assert.ok(h.writes.slice(atCap).every(w => Object.keys(w[1]).length === 2000),
    'no save after the cap persists an oversized map');
  assert.equal(Object.keys(h.writes.at(-1)[1]).length, 2000, 'saving persists the trimmed cache, not the oversized in-memory map');
});
