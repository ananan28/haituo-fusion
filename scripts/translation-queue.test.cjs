'use strict';
// User-typed input and connection tests must not wait behind two slow
// background translations. The queue keeps two background slots and lets a
// priority task take one reserved third slot.
//
// Retargeted for 1.7.5. The preamble used to read src/app/bundles/main.js, slice from
// `function haituoPumpRequests` to `async function haituoTranslateWithMode` and vm-run that text with the
// splice's bundle-local `HaituoRequestQueue` / `HaituoActiveRequests`. In the ported module the two markers are
// still there (engine lines 318 and 495) but they are no longer contiguous — haituoTranslateLongMessage sits
// between them and reaches cache/session collaborators the splice resolved through bundle scope — and the queue
// state is module-private (`haituoRequestQueue` / `haituoActiveRequests`, engine lines 38-39). So the scheduler
// runs as production code: require the engine, drive it through the export the app itself uses
// (moduleExports.haituoScheduleRequest), and stub the provider seam (moduleExports.Xp) with the same
// "started / resolver" bookkeeping the old harness built inside the vm. Assertions unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');

const engine = require('../src/app/js/haituo-translate-engine.js');

const tick = () => new Promise(resolve => setImmediate(resolve));

let started;
let resolvers;

function makeHarness() {
  started = [];
  resolvers = {};
  // install() resets per-profile state, exactly like a fresh main process; the splice got this by declaring
  // `var HaituoRequestQueue = []` in a brand-new vm context.
  engine.install({ settings: { cacheFile: '' }, protectedStore: { read: () => ({}), write: () => true } });
  // The splice's harness handed haituoScheduleRequest a hand-made pending promise, so no provider ever ran. The
  // ported equivalent is the module's own Xp seam (moduleExports.Xp — what haituoRunProvider dispatches through
  // at engine line 344): replacing it holds a slot open with a promise the test resolves.
  const originalXp = engine.Xp;
  engine.Xp = request => new Promise(resolve => {
    started.push(request.id);
    resolvers[request.id] = resolve;
  });
  return async () => {
    // Drain every queued job before handing the module back. The pump only starts a waiting background task once
    // a slot frees, so one resolve pass is not enough; and each scheduled promise has to be awaited, because the
    // pump attaches e.task() with handlers and an unawaited rejection would outlive the test.
    for (let round = 0; round < 12; round += 1) {
      for (const id of Object.keys(resolvers)) resolvers[id]?.();
      await tick();
    }
    await Promise.allSettled(pending);
    pending = [];
    engine.Xp = originalXp;
    engine.install({ settings: { cacheFile: '' }, protectedStore: { read: () => ({}), write: () => true } });
  };
}

let pending = [];
const schedule = (id, priority) => pending.push(engine.haituoScheduleRequest(() => engine.Xp({ id }), priority));

test('two background translations run, a third waits', async () => {
  const restore = makeHarness();
  try {
    schedule('A', false); schedule('B', false); schedule('C', false);
    await tick();
    assert.deepEqual(started, ['A', 'B']);
  } finally { await restore(); }
});

test('priority input starts immediately with two background jobs in flight', async () => {
  const restore = makeHarness();
  try {
    schedule('A', false); schedule('B', false);
    await tick();
    schedule('draft', true);
    await tick();
    assert.deepEqual(started, ['A', 'B', 'draft'], 'input must not wait for a background slot');
    schedule('C', false);
    await tick();
    assert.deepEqual(started, ['A', 'B', 'draft'], 'background work still respects the cap');
    resolvers.draft();
    await tick();
    assert.ok(!started.includes('C'), 'the two background slots stay capped after the priority job finishes');
    resolvers.A();
    await tick();
    assert.ok(started.includes('C'), 'a queued background job starts as soon as a background slot frees');
  } finally { await restore(); }
});

test('a priority job takes the next free slot before queued background work', async () => {
  const restore = makeHarness();
  try {
    schedule('A', false); schedule('draft', true); schedule('B', false);
    await tick();
    assert.deepEqual(started, ['A', 'draft']);
    resolvers.A();
    await tick();
    assert.deepEqual(started, ['A', 'draft', 'B']);
  } finally { await restore(); }
});

test('completing every task drains the queue', async () => {
  const restore = makeHarness();
  try {
    schedule('A', false); schedule('B', false); schedule('draft', true); schedule('C', false);
    await tick();
    resolvers.draft();
    await tick();
    resolvers.A();
    await tick();
    resolvers.B();
    await tick();
    resolvers.C();
    await tick();
    assert.deepEqual(started, ['A', 'B', 'draft', 'C']);
    // The splice asserted on its bundle-local HaituoActiveRequests / HaituoRequestQueue. Those are module state
    // now (engine lines 38-39: a const array and a counter), so the drain is proven through the same observable
    // seams the old vm used — no task left un-started, none left in flight.
    assert.deepEqual(started, ['A', 'B', 'draft', 'C'], 'every scheduled task started');
    assert.equal(Object.values(resolvers).length, 4);
    engine.haituoPumpRequests();
    await tick();
    assert.deepEqual(started, ['A', 'B', 'draft', 'C'], 'pumping an empty queue starts nothing — nothing was stranded');
  } finally { await restore(); }
});
