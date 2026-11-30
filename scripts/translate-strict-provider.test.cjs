'use strict';
// P0-03 execution-level regression: strictProvider must only bypass the
// translation pools for an explicit input-translation provider choice.
// Chat translation, back-translation (purpose 'chat' + smart-retranslate)
// and connection tests must stay pool-managed so backup keys actually get
// used.
//
// Retargeted for 1.7.5. The preamble sliced `p.ipcMain.handle(\`caisheng:translate\` …)` out of the splice in
// bundles/main.js and vm-ran it with bundle-local stubs. That channel is now registered by
// src/app/js/haituo-translate-routes.js: install(ctx) hands it a ctx whose settings/bridge/electron are the same
// seams this suite already stubbed, and register() puts the handler on ipcMain.handle (line 176-177), so the
// suite still dispatches the real registered handler — it just installs it through the module instead of cutting
// it out of minified publisher bytes. haituoTranslateWithMode is stubbed through the engine's own mutable seam
// (moduleExports.haituoTranslateWithMode, which routes read off `engine`), so every assertion about the request
// shape that reaches routing is unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');

const engine = require('../src/app/js/haituo-translate-engine.js');
const translateRoutes = require('../src/app/js/haituo-translate-routes.js');

function makeHarness(storedConfig = {}) {
  const calls = [];
  const handled = {};
  const routes = {};
  const settings = {
    // The splice stubbed $p() as a plain object; the ported body mutates the request it is handed (routes line
    // 214/221), so read() must hand out a fresh copy each call like the real settings module does.
    read: () => ({ ...storedConfig }),
    // The splice stubbed haituoUnredactConfigPatch as identity; the ported module reads unredact() off the
    // settings instance, so the same identity seam goes here.
    // The splice stubbed haituoUnredactConfigPatch as identity. The real settings.unredact returns a fresh
    // object, and translateBody assigns to the request it gets back (routes line 216/221), so the seam has to
    // copy too — otherwise this suite would be pinning a shape production never produces.
    unredact: patch => ({ ...patch }),
    redact: config => config,
    apply: () => ({ ok: true }),
    snapshot: () => ({ __v: 1, nativeTheme: 'dark' }),
    broadcast: () => {},
    version: () => 1,
    cacheFile: '',
  };
  const ctx = {
    profile: 'signal-main',
    settings,
    protectedStore: { read: () => ({}), write: () => true },
    electron: {
      ipcMain: { handle: (channel, fn) => { handled[channel] = fn; }, removeHandler: () => {} },
      app: { isReady: () => true },
      session: { fromPartition: () => ({}) },
      webContents: { getAllWebContents: () => [] },
    },
    log: { info: () => {}, warn: () => {}, error: () => {} },
    bridge: { addRoute: (name, fn) => { routes[name] = fn; } },
    mainWindow: () => null,
    windows: [],
    pendingFeatures: () => [],
  };
  // Stub the routing entry point exactly where the production code reads it.
  const original = engine.haituoTranslateWithMode;
  engine.haituoTranslateWithMode = (...args) => { calls.push(args); return Promise.resolve({ text: 'ok', provider: 'stub' }); };
  let installed = false;
  try {
    translateRoutes.install(ctx);
    installed = true;
  } finally {
    if (!installed) engine.haituoTranslateWithMode = original;
  }
  return {
    calls,
    restore: () => { engine.haituoTranslateWithMode = original; },
    invoke: (channel, ...args) => handled[channel](...args),
  };
}

const FRAME = { senderFrame: { url: 'https://web.whatsapp.com/' }, sender: { session: {} } };

const stored = {
  translationPools: { primary: [{ apiKey: '', endpoint: 'https://a.example/v1', model: 'm1' }], backup: [{ apiKey: '', endpoint: 'https://b.example/v1', model: 'm2' }] },
  inputTranslationProvider: 'google-free',
  chatTranslationProvider: 'google-free',
};

function strictProviderOf(call) {
  const carrier = call.find(arg => arg && typeof arg === 'object' && !Array.isArray(arg) && (`strictProvider` in arg || (arg.request && typeof arg.request === 'object' && `strictProvider` in arg.request)));
  assert.ok(carrier, `no request-like arg in call: ${JSON.stringify(call).slice(0, 200)}`);
  return `strictProvider` in carrier ? carrier.strictProvider : carrier.request.strictProvider;
}

function providerOf(call) {
  const carrier = call.find(arg => arg && typeof arg === 'object' && !Array.isArray(arg) && (`provider` in arg || (arg.request && typeof arg.request === `object` && `provider` in arg.request)));
  if (!carrier) return undefined;
  const value = `provider` in carrier ? carrier.provider : carrier.request.provider;
  return typeof value === 'string' ? value : undefined;
}

function routedProviderOf(call) {
  const request = call[1];
  assert.ok(request && typeof request === 'object', `missing request arg in ${JSON.stringify(call).slice(0, 200)}`);
  return typeof request.provider === 'string' ? request.provider : undefined;
}

async function dispatch(h, channel, payload) {
  if (channel === 'caisheng:webview-translate') {
    // Signature: (event, text, targetLanguage, options) — kept positional by the port (routes line 140-145).
    await h.invoke(channel, FRAME, payload.text, payload.targetLanguage, payload);
    return;
  }
  await h.invoke(channel, FRAME, payload);
}

test('P0-03: chat translation with explicit provider stays pool-managed (strictProvider false)', async () => {
  const h = makeHarness(stored);
  try {
    await dispatch(h, 'caisheng:translate', { provider: 'deepl', purpose: 'chat', text: 'hi', targetLanguage: 'zh-CN' });
    assert.equal(h.calls.length, 1, 'one translate call');
    assert.equal(strictProviderOf(h.calls[0]), false, 'chat must enter the pool path even with an explicit provider');
  } finally { h.restore(); }
});

test('P0-03: back-translation (smart-retranslate, purpose chat) stays pool-managed', async () => {
  const h = makeHarness(stored);
  try {
    await dispatch(h, 'caisheng:translate', { provider: 'smart-retranslate', purpose: 'chat', text: 'hi', targetLanguage: 'en', forceRefresh: true });
    assert.equal(strictProviderOf(h.calls[0]), false);
  } finally { h.restore(); }
});

test('input translation with a configured pool is unified with chat (strictProvider false)', async () => {
  const h = makeHarness(stored);
  try {
    await dispatch(h, 'caisheng:translate', { provider: 'deepl', purpose: 'input', text: 'hi', targetLanguage: 'zh-CN' });
    assert.equal(strictProviderOf(h.calls[0]), false, 'chat, input and retranslate share the same ordered pool');
  } finally { h.restore(); }
});

test('AI retranslate with a configured pool is pool-managed (main then backup)', async () => {
  const h = makeHarness(stored);
  try {
    await dispatch(h, 'caisheng:translate', { provider: 'smart-retranslate', purpose: 'input', text: 'hi', targetLanguage: 'en', forceRefresh: true });
    assert.equal(strictProviderOf(h.calls[0]), false, 'retranslate must reach the pool instead of the legacy provider list');
    assert.equal(providerOf(h.calls[0]), 'smart-retranslate');
  } finally { h.restore(); }
});

test('legacy setup without a pool keeps the strict input provider bypass', async () => {
  const h = makeHarness({ inputTranslationProvider: 'google-free', chatTranslationProvider: 'google-free' });
  try {
    await dispatch(h, 'caisheng:translate', { provider: 'deepl', purpose: 'input', text: 'hi', targetLanguage: 'zh-CN' });
    assert.equal(strictProviderOf(h.calls[0]), true, 'no pool means the explicit choice stays authoritative');
  } finally { h.restore(); }
});

test('P0-03: input translation with auto routes to the configured input provider, no strict', async () => {
  const h = makeHarness(stored);
  try {
    await dispatch(h, 'caisheng:translate', { provider: 'auto', purpose: 'input', text: 'hi', targetLanguage: 'zh-CN' });
    assert.equal(strictProviderOf(h.calls[0]), false);
    assert.equal(providerOf(h.calls[0]), 'google-free', 'auto+input falls back to inputTranslationProvider');
    assert.equal(routedProviderOf(h.calls[0]), 'google-free', 'the resolved service must reach the routing request, not only the config');
  } finally { h.restore(); }
});

test('1.5.9: a provider-less chat request routes the configured chat service on the request', async () => {
  const h = makeHarness({ chatTranslationProvider: 'google-cloud', inputTranslationProvider: 'deepl', googleCloudApiKey: 'g' });
  try {
    await dispatch(h, 'caisheng:translate', { purpose: 'chat', text: 'hi', targetLanguage: 'zh-CN' });
    assert.equal(strictProviderOf(h.calls[0]), false);
    assert.equal(routedProviderOf(h.calls[0]), 'google-cloud', 'routing must not fall back to free when the configured chat service is unavailable by omission');
  } finally { h.restore(); }
});

test('1.5.9: webview input with auto and no pool routes the input service and stays non-strict', async () => {
  const h = makeHarness({ chatTranslationProvider: 'google-cloud', inputTranslationProvider: 'deepl', googleCloudApiKey: 'g', deepLApiKey: 'd' });
  try {
    await dispatch(h, 'caisheng:webview-translate', { purpose: 'input', provider: 'auto', text: 'hi', targetLanguage: 'zh-CN' });
    assert.equal(strictProviderOf(h.calls[0]), false);
    assert.equal(routedProviderOf(h.calls[0]), 'deepl', 'auto + input uses inputTranslationProvider for both config and routing');
  } finally { h.restore(); }
});

test('P0-03: connection test purpose never bypasses pools', async () => {
  const h = makeHarness(stored);
  try {
    await dispatch(h, 'caisheng:translate', { provider: 'openai', purpose: 'test', text: 'hi', targetLanguage: 'zh-CN' });
    assert.equal(strictProviderOf(h.calls[0]), false, 'test connections must be pool-managed too');
  } finally { h.restore(); }
});

test('P0-03: chat with no provider routes to chatTranslationProvider, pool-managed', async () => {
  const h = makeHarness(stored);
  try {
    await dispatch(h, 'caisheng:translate', { purpose: 'chat', text: 'hi', targetLanguage: 'zh-CN' });
    assert.equal(strictProviderOf(h.calls[0]), false);
    assert.equal(providerOf(h.calls[0]), 'google-free');
  } finally { h.restore(); }
});

test('P0-03: webview-translate defaults to chat semantics (no purpose) → pool-managed', async () => {
  const h = makeHarness(stored);
  try {
    await dispatch(h, 'caisheng:webview-translate', { provider: 'deepl', text: 'hi', targetLanguage: 'zh-CN' });
    assert.ok(h.calls.length >= 1, 'webview translate dispatched');
    assert.equal(strictProviderOf(h.calls[0]), false);
  } finally { h.restore(); }
});

test('webview-translate with purpose input + configured pool uses the shared pool', async () => {
  const h = makeHarness(stored);
  try {
    await dispatch(h, 'caisheng:webview-translate', { purpose: 'input', provider: 'deepl', text: 'hi', targetLanguage: 'zh-CN' });
    assert.equal(strictProviderOf(h.calls[0]), false);
  } finally { h.restore(); }
});

test('webview-translate without a pool keeps the legacy strict input bypass', async () => {
  const h = makeHarness({ chatTranslationProvider: 'google-free' });
  try {
    await dispatch(h, 'caisheng:webview-translate', { purpose: 'input', provider: 'deepl', text: 'hi', targetLanguage: 'zh-CN' });
    assert.equal(strictProviderOf(h.calls[0]), true);
  } finally { h.restore(); }
});

test('DeepL request preserves the other provider keys and pool in child session config', async () => {
  const config = { __v: 7, apiKey: 'other-key', googleCloudApiKey: 'cloud-key', deepLApiKey: 'deepl-key', translationPools: { primary: [{ provider: 'google-cloud', apiKey: 'pool-cloud-key' }], backup: [] } };
  const h = makeHarness(config);
  try {
    await dispatch(h, 'caisheng:translate', { provider: 'deepl', purpose: 'input', text: '你好', targetLanguage: 'en', apiKey: 'deepl-key' });
    // The splice asserted the bundle-local Zp was untouched; the ported equivalent is that the stored config is
    // never mutated by a translate request — routing gets a merged copy (routes line 228-235).
    assert.equal(config.googleCloudApiKey, 'cloud-key');
    assert.equal(config.translationPools.primary[0].apiKey, 'pool-cloud-key');
    assert.equal(config.__v, 7);
    assert.equal(config.apiKey, 'other-key');
    assert.equal(config.deepLApiKey, 'deepl-key');
    assert.equal(h.calls.at(-1)[0].googleCloudApiKey, 'cloud-key');
    assert.equal(h.calls.at(-1)[0].translationPools.primary[0].apiKey, 'pool-cloud-key');
  } finally { h.restore(); }
});
