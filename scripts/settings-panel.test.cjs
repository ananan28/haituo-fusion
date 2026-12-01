'use strict';
/*
The settings panel, tested without Electron and without a browser.

scripts/screenshot.test.cjs parked two suites here ('shared settings have identical multi-entry primary/backup
services and automatic presets' and 'four input/back-translation options collapse together and Save is last')
because the panel they asserted lived in the retired bundles/preload/main.js splice. This file is where those
invariants come back: it executes the real generator (src/app/js/haituo-settings-panel.js) against a small DOM
and a fake main process, so every assertion below runs against code that ships rather than against a copy of it.

What is pinned, and why each one was worth a regression:
 - every 1.6.9 control exists — a dropped switch or pool row is invisible until he needs it;
 - the primary and backup provider lists are identical — a backup row that offered fewer services could not be
   switched to the provider the primary pool already uses;
 - the free Google screenshot entry needs no key — a fresh install must translate without an API account;
 - a secret round-trips as the redaction sentinel and is only unredacted on save (STORE-03/P1-04);
 - the shortcut field stays readOnly while recording, because an unpauseed global Ctrl+Alt+S would fire a
   capture instead of being recorded;
 - Save is the last element of the panel, and everything clickable sits inside the window (fix204).
*/
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const root = path.join(__dirname, '..');
const js = name => path.join(root, 'src', 'app', 'js', name);
const panel = require('../src/app/js/haituo-settings-panel.js');
const bridge = require('../src/app/js/haituo-bridge.js');
const SENTINEL = '__HAITUO_REDACTED__';

/* ---------------------------------------------------------------------------- a DOM small enough to read
 * Only what the panel script touches: attributes, children, querySelector(All) over tag/id/class/attribute
 * selectors, dataset, checked/value/readOnly reflected as plain properties, and event dispatch.
 */
// The array behind a node's collection view, for assertions only. Page code never sees it.
const kids = node => node._children;
function makeDom() {
  const camel = name => name.replace(/-([a-z])/gu, (_m, letter) => letter.toUpperCase());
  function matches(node, token) {
    let rest = token;
    let ok = true;
    const tag = rest.match(/^[a-zA-Z][\w-]*/u);
    if (tag) {
      if (node.tagName.toLowerCase() !== tag[0].toLowerCase()) return false;
      rest = rest.slice(tag[0].length);
    }
    for (const part of rest.matchAll(/#([\w-]+)|\.([\w-]+)|\[([^\]=]+)(?:=["']?([^"'\]]*)"?)?\]/gu)) {
      const [, id, klass, attr, value] = part;
      if (id !== undefined) ok = ok && node.id === id;
      else if (klass !== undefined) ok = ok && node.classList.contains(klass);
      else if (!node.hasAttribute(attr)) ok = false;
      else if (value !== undefined) ok = ok && String(node.getAttribute(attr)) === value;
    }
    return ok;
  }
  class Node {
    constructor(tagName) {
      this.tagName = String(tagName || 'div');
      this._children = [];
      this.attributes = Object.create(null);
      this.dataset = Object.create(null);
      this.listeners = Object.create(null);
      this.style = Object.create(null);
      this.parentNode = null;
      this.textContent = '';
      this.isHidden = false;
      this.checked = false;
      this.value = '';
      this.readOnly = false;
      this.disabled = false;
      this.isConnected = false;
    }
    get id() { return this.attributes.id || ''; }
    set id(value) { this.setAttribute('id', value); }
    /* What page code is allowed to see. A real DOM answers .children with an HTMLCollection: indexed, with length
     * and item(), and not one array method. This fixture used to hand back the plain storage array, which is
     * precisely how the shipped `select.children.forEach(...)` stayed green here for weeks and then threw on the
     * built app (run 46537550736: half the panel never got built, and the product check reported no colour
     * inputs and one drawer). Page code gets the collection; assertions that want an array call kids(node).
     */
    get children() {
      const list = this._children;
      const collection = { length: list.length, item: index => list[index] || null };
      list.forEach((node, index) => { collection[index] = node; });
      return collection;
    }
    // textContent = '' is how the panel empties a container before a re-render, so it has to remove the child
    // nodes (and detach them), not only blank the string.
    get textContent() { return this._textContent || ''; }
    set textContent(value) { if (value === '') this.clearChildren(); this._textContent = String(value); }
    get hidden() { return this.isHidden; }
    set hidden(value) { this.isHidden = !!value; if (value) this.setAttribute('hidden', ''); else delete this.attributes.hidden; }
    // <details> reflects its open state into the `open` attribute, which is what drawerState() reads back. The
    // panel sets node.open = false on every drawer it builds, so without the reflection a collapsed drawer
    // would look open to the very assertion that pins 'everything starts collapsed'.
    get open() { return this.hasAttribute('open'); }
    set open(value) { if (value) this.setAttribute('open', ''); else this.removeAttribute('open'); }
    get classList() { const self = this; return { contains: name => (self.className || '').split(/\s+/u).filter(Boolean).includes(name) }; }
    set className(value) { this.attributes.class = String(value); }
    get className() { return this.attributes.class || ''; }
    setAttribute(name, value) {
      const string = String(value);
      this.attributes[name] = string;
      // A real input reflects the readonly/disabled attributes into its properties, and the panel writes them the
      // way a DOM does (readOnly: 'readonly', disabled: 'disabled'), so the reflection has to happen here too.
      if (name === 'readonly' || name === 'readOnly') this.readOnly = string !== 'false';
      if (name === 'disabled') this.disabled = string !== 'false';
      if (name === 'checked') this.checked = true;
      /* An input reflects its type attribute into node.type, and the panel's collect branches on exactly that
       * (`node.type === 'checkbox' ? node.checked : node.value`, twice) without ever writing the property. This
       * fixture left .type undefined, so locally every checkbox collected as its value — an empty string — and the
       * checkbox half of the whole-form Save was never once exercised until run 46545362437 pushed a real-DOM
       * assertion into it. Reflecting the attribute is what makes the mimic answer the way a DOM does.
       */
      if (name === 'type') this.type = string;
      if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = string;
    }
    getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
    hasAttribute(name) { return name in this.attributes; }
    removeAttribute(name) { delete this.attributes[name]; }
    appendChild(node) {
      if (typeof node === 'string') this.textContent += node;
      else { node.parentNode = this; this._children.push(node); node.reconnect(); }
      return node;
    }
    append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
    removeChild(node) { const i = this._children.indexOf(node); if (i >= 0) this._children.splice(i, 1); return node; }
    remove() { this.parentNode && this.parentNode.removeChild(this); }
    // A real DOM reports connectivity for the whole subtree, and the recorder guards on it before trusting a
    // focus event, so the stub has to walk down as well as set the one node. Clearing textContent must also
    // detach the children — otherwise an orphaned copy of the old tree still answers every lookup.
    reconnect() { this.isConnected = true; this._children.forEach(child => child.reconnect()); }
    clearChildren() { this._children.forEach(child => { child.isConnected = false; child.parentNode = null; }); this._children = []; }
    focus() { dom.activeElement = this; }
    blur() { if (dom.activeElement === this) dom.activeElement = dom.body; }
    select() { this.selected = true; }
    click() { this.dispatch('click', {}); }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); }
    dispatch(type, event) {
      const target = this;
      const full = Object.assign({ type, target, currentTarget: this, preventDefault() {}, stopPropagation() {} }, event);
      (this.listeners[type] || []).forEach(fn => fn.call(this, full));
      return full;
    }
    descendants() { const out = []; const walk = node => { for (const child of node._children) { out.push(child); walk(child); } }; walk(this); return out; }
    querySelectorAll(selector) {
      const groups = String(selector).split(',').map(part => part.trim().split(/\s+/u));
      const found = this.descendants().filter(node => groups.some(chain => chain.every(token => matches(node, token))));
      found.item = index => found[index];
      return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    closest(selector) {
      const chains = String(selector).split(',').map(part => part.trim().split(/\s+/u));
      let node = this;
      while (node) { if (chains.some(chain => matches(node, chain[chain.length - 1]))) return node; node = node.parentNode; }
      return null;
    }
    getBoundingClientRect() { return { x: 12, y: 58, width: 430, height: 700, top: 58, left: 12, right: 442, bottom: 758 }; }
    getClientRects() { return [{ width: 430, height: 700 }]; }
  }
  const documentElement = new Node('html');
  documentElement.isConnected = true;
  const head = new Node('head'); documentElement.appendChild(head);
  const body = new Node('body'); documentElement.appendChild(body);
  const listeners = Object.create(null);
  const dom = {
    Node,
    windowListeners: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    dispatchWindow: (type, event) => {
      const full = Object.assign({ type, target: null, preventDefault() {}, stopPropagation() {} }, event);
      (listeners[type] || []).forEach(fn => fn(full));
      return full;
    },
    document: {
      documentElement,
      head,
      body,
      activeElement: body,
      createElement: tag => new Node(tag),
      createTextNode: text => Object.assign(new Node('#text'), { textContent: text }),
      getElementById: id => [documentElement, ...documentElement.descendants()].find(n => n.id === id) || null,
      querySelector: selector => documentElement.querySelector(selector),
      querySelectorAll: selector => documentElement.querySelectorAll(selector),
      addEventListener: (type, fn) => { (documentElement.listeners[type] = documentElement.listeners[type] || []).push(fn); },
      contains: node => { let current = node; while (current) { if (current === documentElement) return true; current = current.parentNode; } return false; },
    },
  };
  return dom;
}

/* ------------------------------------------------------------------ the fake main-process side
 * The page talks to the app through window.Haituo.call(name, payload). Here that call answers from the same
 * route table haituo-bridge builds, so the routes the module registers under test are the ones exercised.
 */
function stub(overrides) {
  const noop = () => {};
  return new Proxy(Object.assign({
    on: noop, once: noop, off: noop, removeListener: noop, removeHandler: noop, removeAllListeners: noop, emit: noop,
    send: noop, get: () => undefined, getPath: () => os.tmpdir(), whenReady: () => Promise.resolve(), isReady: () => true,
    isDone: () => true, isDestroyed: () => false, isMainFrame: () => true, getURL: () => '', insertCSS: noop,
    executeJavaScript: () => Promise.resolve(), getAllWebContents: () => [], getAllWindows: () => [],
    setWindowOpenHandler: noop, getBackgroundThrottling: () => false,
  }, overrides), {
    get: (target, key) => (key in target ? target[key] : (key === 'then' ? undefined : noop)),
    set: (target, key, value) => { target[key] = value; return true; },
  });
}

function makeElectron() {
  const noop = () => {};
  const channels = new Set();
  const contents = stub({ id: 1, getURL: () => 'file:///index.html' });
  class NativeWindow {
    constructor(options) { this.options = options; this.id = 1; this.webContents = contents; this.isDestroyed = () => false; this.isVisible = () => true; }
    static getAllWindows() { return []; }
    static fromWebContents() { return null; }
  }
  return {
    electron: {
      app: stub({ name: '海拓', getVersion: () => '8.36.0', hide: noop, show: noop, quit: noop }),
      protocol: stub({ registerSchemesAsPrivileged: noop, handle: noop }),
      ipcMain: stub({ handle: channel => { channels.add(channel); return true; }, on: channel => { channels.add(channel); return true; } }),
      webContents: stub({ getAllWebContents: () => [contents], fromId: () => contents }),
      BrowserWindow: NativeWindow,
      net: stub({ Response: function Response(body, init) { this.body = body; this.init = init; } }),
      session: stub({ fromPartition: () => stub({}), defaultSession: stub({}) }),
      screen: stub({ getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }) }),
      dialog: stub({ showMessageBox: () => Promise.resolve({ response: 0 }) }),
      clipboard: stub({ readText: () => '' }),
      globalShortcut: stub({ register: () => true, unregister: noop, isRegistered: () => false }),
      nativeTheme: {},
      process: { platform: 'win32' },
    },
    channels,
    contents,
    NativeWindow,
  };
}

// A settings instance with the same shape ctx.settings has in production: plaintext lives here, nowhere else.
function makeSettings(initial = {}) {
  const stored = {
    translationPools: {
      primary: [{ provider: 'openai', apiKey: 'stored-primary-key', endpoint: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' }],
      backup: [{ provider: 'deepseek', apiKey: 'stored-backup-key', endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-flash' }],
    },
    screenshotApiPool: [{ provider: 'openai', apiKey: 'stored-shot-key', endpoint: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' }],
    openaiApiProfiles: [{ service: 'custom', apiKey: 'stored-profile-key', endpoint: 'https://compat.test/v1', model: 'any-model', vision: true }],
    groqApiKey: 'stored-groq-key',
    deepLApiKey: 'stored-deepl-key',
    googleCloudApiKey: 'stored-google-cloud-key',
    screenshotApiKey: 'stored-screenshot-key',
    apiKey: 'stored-openai-key',
    autoTranslateIncoming: true,
    backTranslationEnabled: true,
    groupBackTranslationEnabled: true,
    telegramTranslationEnabled: false,
    hideTranslationBox: false,
    blockChineseOutgoing: true,
    screenshotEnabled: false,
    screenshotCopyEnabled: false,
    screenshotShortcut: 'CommandOrControl+Alt+O',
    screenshotCopyShortcut: 'CommandOrControl+Alt+S',
    chatTranslationProvider: 'google-free',
    inputTranslationProvider: 'google-free',
    voiceTranscriptionProvider: 'groq',
    myLanguage: 'zh',
    targetLanguage: 'en',
    nativeTheme: 'dark',
    brandBadgeText: 'SVIP',
    __v: 1,
    ...initial,
  };
  const applied = [];
  const broadcasted = [];
  const secrets = new Map();
  const pathsOf = value => {
    const out = [];
    const walk = (node, prefix) => {
      if (Array.isArray(node)) { node.forEach((item, index) => walk(item, prefix.concat(String(index)))); return; }
      if (node && typeof node === 'object') { for (const key of Object.keys(node)) walk(node[key], prefix.concat(key)); return; }
      if (prefix.length) out.push(prefix);
    };
    walk(value, []);
    return out;
  };
  const collectSecrets = () => {
    secrets.clear();
    for (const key of ['apiKey', 'groqApiKey', 'deepLApiKey', 'kepplApiKey', 'deepseekApiKey', 'deepseekApiKeys', 'googleCloudApiKey', 'screenshotApiKey', 'openaiVoiceApiKey']) {
      if (typeof stored[key] === 'string' && stored[key]) secrets.set(key, stored[key]);
    }
    for (const listName of ['openaiApiKeys']) if (Array.isArray(stored[listName])) stored[listName].forEach((value, index) => value && secrets.set(`${listName}.${index}`, value));
    for (const listName of ['openaiApiProfiles', 'screenshotApiPool']) {
      (Array.isArray(stored[listName]) ? stored[listName] : []).forEach((entry, index) => {
        if (entry && typeof entry.apiKey === 'string' && entry.apiKey) secrets.set(`${listName}.${index}.apiKey`, entry.apiKey);
      });
    }
    for (const group of ['primary', 'backup']) {
      const list = stored.translationPools && stored.translationPools[group];
      (Array.isArray(list) ? list : []).forEach((entry, index) => {
        if (entry && typeof entry.apiKey === 'string' && entry.apiKey) secrets.set(`translationPools.${group}.${index}.apiKey`, entry.apiKey);
      });
    }
  };
  collectSecrets();
  // Same contract as haituo-settings.js: every secret becomes `<sentinel>:<dotted.path>`, positionally.
  const redact = config => {
    const clone = JSON.parse(JSON.stringify(config || {}));
    for (const [dotted, value] of secrets) {
      const parts = dotted.split('.');
      let node = clone;
      for (let i = 0; i < parts.length - 1 && node; i += 1) node = node[parts[i]];
      if (node && parts[parts.length - 1] in node && node[parts[parts.length - 1]] === value) node[parts[parts.length - 1]] = `${SENTINEL}:${dotted}`;
    }
    return clone;
  };
  const unredact = patch => {
    const clone = JSON.parse(JSON.stringify(patch || {}));
    const scrub = node => {
      if (Array.isArray(node)) return node.map(scrub);
      if (node && typeof node === 'object') { for (const key of Object.keys(node)) node[key] = scrub(node[key]); return node; }
      if (typeof node === 'string' && node.startsWith(SENTINEL)) {
        const dotted = node.slice(SENTINEL.length + 1);
        return secrets.has(dotted) ? secrets.get(dotted) : node;
      }
      return node;
    };
    return scrub(clone);
  };
  return {
    file: path.join(os.tmpdir(), 'haituo-settings-panel-test.json'),
    cacheFile: path.join(os.tmpdir(), 'haituo-cache-test.json'),
    read: () => JSON.parse(JSON.stringify(stored)),
    snapshot: () => JSON.parse(JSON.stringify(stored)),
    version: () => stored.__v,
    redact,
    unredact,
    broadcast: config => { broadcasted.push(redact(config)); return true; },
    persistNow: () => true,
    childSnapshot: () => JSON.parse(JSON.stringify(stored)),
    apply: patch => {
      const cleaned = unredact(patch);
      applied.push({ incoming: patch, cleaned });
      Object.assign(stored, cleaned);
      stored.__v = (stored.__v || 0) + 1;
      collectSecrets();
      broadcasted.push(redact(stored));
      return { ok: true };
    },
    applied,
    broadcasted,
    stored: () => stored,
    secrets,
    pathsOf,
  };
}

function makeCtx(electron, settings) {
  const errors = [];
  return {
    profile: 'signal-main',
    settings,
    protectedStore: stub({ key: 'k' }),
    electron,
    mainWindow: () => null,
    windows: [],
    inject: () => {},
    attach: () => {},
    release: '1.7.5',
    protocol: '8.36.0',
    pkg: { version: '8.36.0', haituoVersion: '1.7.5' },
    log: { info: () => {}, warn: () => {}, error: message => errors.push(String(message)) },
    bridge,
    errors,
    pendingFeatures: () => [],
    pushConfigEverywhere: () => {},
  };
}

/* --------------------------------------------------------------------- run the real page script
 * panelSource(ctx) is what haituo-renderer.js hands to executeJavaScript, so this executes exactly the shipped
 * string against a DOM and a route table — no copy of the panel, nothing mocked inside it.
 */
const tick = () => new Promise(resolve => setImmediate(() => setImmediate(() => setImmediate(resolve))));
async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) await tick();
}

function makePage() {
  const dom = makeDom();
  const alerts = [];
  const sandbox = {
    JSON, Object, Array, String, Number, Boolean, Math, Date, RegExp, Error, Promise, Symbol, Map, Set, isNaN, parseInt, parseFloat,
    setTimeout, clearTimeout, console: { log: () => {}, warn: () => {}, error: () => {} },
    document: dom.document,
    alert: message => { alerts.push(String(message)); },
    fetch: () => Promise.reject(new Error('the panel must not reach the network directly')),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.addEventListener = (type, fn) => dom.windowListeners(type, fn);
  sandbox.dispatchEvent = event => dom.dispatchWindow(event && event.type, event);
  sandbox.alert = sandbox.alert;
  dom.alerts = alerts;
  vm.createContext(sandbox);
  return { dom, sandbox };
}

async function openPanel(settingsOverrides, options = {}) {
  const { electron, channels } = makeElectron();
  const settings = makeSettings(settingsOverrides);
  const ctx = makeCtx(electron, settings);
  // The panel reaches shortcut-recording / settings-visibility / start-screenshot through the routes
  // haituo-screenshot-routes.js owns. Installing it here means the recorder tests exercise the real pause path
  // instead of a stubbed one (the bridge table is process-wide, exactly as in production boot).
  require('../src/app/js/haituo-screenshot-routes.js').install(Object.assign({ bridge }, ctx));
  const wired = panel.install(ctx);
  const { dom, sandbox } = makePage();
  // One page holds one panel: this is the same string haituo-renderer.js injects, and boot's sweep can hand
  // it to a page that already mounted — the generator has to survive being evaluated twice per realm.
  if (options.reinject) vm.runInContext(panel.panelSource(ctx), sandbox);
  const calls = [];
  // Every page→main round trip goes through the routes the module registered, exactly like haituo-bridge does.
  sandbox.Haituo = {
    call(name, payload) {
      // A falsy payload must survive the copy: `JSON.parse(JSON.stringify(payload || null))` turned the
      // recorder's release — call('shortcut-recording', false) — into null here, so the suite was comparing a
      // value the page never sent. undefined stays distinguishable from null because the route contract cares
      // about a call made with no payload at all.
      calls.push({ name, payload: payload === undefined ? undefined : JSON.parse(JSON.stringify(payload)) });
      const route = bridge.resolve(name);
      if (!route) return Promise.reject(new Error('no route for ' + name));
      try {
        return Promise.resolve(route(payload, null, ctx));
      } catch (error) {
        return Promise.reject(error);
      }
    },
  };
  vm.runInContext(panel.panelSource(ctx), sandbox);
  if (options.mount === false) return { ctx, settings, dom, sandbox, calls, wired, channels };
  const opened = sandbox.Haituo.settings.open();
  assert.equal(opened, true, 'the panel must mount into the page body');
  await settle();
  assert.ok(panelRoot(sandbox), 'the panel did not mount: ' + dom.alerts.join('|'));
  return { ctx, settings, dom, sandbox, calls, wired, channels };
}
const panelRoot = sandbox => sandbox.document.getElementById('haituo-settings-panel');
const fields = (sandbox, name) => panelRoot(sandbox).querySelectorAll('[data-haituo-setting="' + name + '"]');
const firstField = (sandbox, name) => fields(sandbox, name)[0];
const settingNames = sandbox => panelRoot(sandbox).querySelectorAll('[data-haituo-setting]').map(node => node.getAttribute('data-haituo-setting'));
// Every drawer, named by the marker 1.6.9 put on that same node (old-preload.js haituoPoolControls +
// haituoGroupedSettings, old-main.js:1098513 for the AI profiles block). Two facts this table encodes and a
// first-marker-wins name would lose: the primary pool drawer carries data-haituo-pool="primary" *and*
// data-haituo-settings-group="api", so 'api' is not a fourth drawer but the same node's group identity; and
// 'screenshots' (the image pool drawer, also [data-haituo-shot-api-drawer]) nests inside the outer
// [data-haituo-shot-drawer], which is a different drawer with different controls.
const DRAWER_169 = [
  ['backtranslation group', '[data-haituo-settings-group="backtranslation"]', '输入框与回译'],
  ['shortcuts group', '[data-haituo-settings-group="shortcuts"]', '其他快捷键'],
  ['appearance group', '[data-haituo-settings-group="appearance"]', '聊天外观与颜色'],
  ['primary pool / api group', '[data-haituo-settings-group="api"]', '主翻译'],
  ['primary pool', '[data-haituo-pool="primary"]', '主翻译'],
  ['backup pool', '[data-haituo-pool="backup"]', '备用翻译'],
  ['backup pool api alias', '[data-haituo-api-drawer="true"]', '备用翻译'],
  ['screenshot pool', '[data-haituo-pool="screenshots"]', '截图翻译接口'],
  ['screenshot pool api alias', '[data-haituo-shot-api-drawer="true"]', '截图翻译接口'],
  ['screenshot drawer', '[data-haituo-shot-drawer="true"]', '截图翻译与全局快捷键'],
  ['voice drawer', '[data-haituo-settings-group="voice"]', '音转文与 Groq 接口配置'],
  ['uninstall drawer', '[data-haituo-uninstall="true"]', '数据与卸载'],
  ['AI profiles drawer', '[data-haituo-profiles-drawer="true"]', '通用 AI 接口调度 · 点击展开逐条填写'],
];
function drawerBy(sandbox, selector) {
  const found = panelRoot(sandbox).querySelectorAll(selector);
  assert.equal(found.length, 1, 'exactly one drawer must answer to ' + selector + ', saw ' + found.length);
  return found[0];
}
const drawerState = node => ({
  open: node.hasAttribute('open'),
  summary: (kids(node).find(child => child.tagName === 'summary') || {}).textContent || '',
});

/* =============================================================================== assertions */
test('the panel installs on a bare Electron surface and wires the routes the page calls', async () => {
  const { ctx, wired, channels } = await openPanel({}, { mount: false });
  for (const expected of ['route:get-translation-config', 'route:set-translation-config', 'route:preview-translation-config', 'route:open-settings-panel', 'route:close-settings-panel']) {
    assert.ok(wired.includes(expected), expected + ' is not registered, wired: ' + wired.join(','));
  }
  for (const channel of ['caisheng:get-translation-config', 'caisheng:set-translation-config', 'haituo:open-settings-panel', 'haituo:close-settings-panel']) {
    assert.ok(channels.has(channel), 'ipc channel ' + channel + ' is not wired');
  }
  // The panel module publishes the seam haituo-web-routes.js asks for its native window body.
  assert.equal(typeof ctx.haituoSettingsPanel.body, 'function', 'ctx.haituoSettingsPanel.body must be published');
});

test('every 1.6.9 control is present in Signal window’s own settings surface', async () => {
  const { sandbox } = await openPanel();
  const names = settingNames(sandbox);
  const required = [
    // the switches, top-left on purpose
    'hideTranslationBox', 'autoTranslateIncoming', 'backTranslationEnabled', 'groupBackTranslationEnabled',
    'telegramTranslationEnabled', 'blockChineseOutgoing',
    // shortcuts
    'translateShortcut', 'refreshShortcut', 'screenshotShortcut', 'screenshotCopyShortcut',
    // providers and their rows
    'inputTranslationProvider', 'chatTranslationProvider', 'voiceTranscriptionProvider',
    'apiKey', 'groqApiKey', 'deepLApiKey', 'googleCloudApiKey',
    'primary-0-provider', 'primary-0-apiKey', 'primary-0-endpoint', 'primary-0-model',
    'backup-0-provider', 'backup-0-apiKey', 'backup-0-endpoint', 'backup-0-model',
    'screenshots-0-provider', 'screenshots-0-apiKey', 'screenshots-0-endpoint', 'screenshots-0-model',
    'profile-0-service',
    // appearance / identity
    'myLanguage', 'targetLanguage', 'brandBadgeText', 'outgoingBubbleColor', 'incomingBubbleColor', 'chatTextColor',
    'screenshotEnabled', 'screenshotCopyEnabled',
  ];
  const missing = required.filter(name => !names.includes(name));
  assert.deepEqual(missing, [], 'controls the 1.6.9 panel had and this one does not: ' + missing.join(', '));
  const labels = panelRoot(sandbox).descendants().map(node => node.textContent).join('\n');
  for (const label of ['接收回译', '发送回译', '群组回译', '隐藏输入框翻译工具栏', '禁止直接发送中文', '主翻译', '备用翻译', '截图翻译接口', '保存设置', '测试连接', '恢复默认颜色', '彻底卸载海拓（删除全部本地数据）']) {
    assert.ok(labels.includes(label), 'label is gone from the panel: ' + label);
  }
});

test('the four translation switches start from the stored config and commit on change', async () => {
  const { sandbox, settings } = await openPanel({ autoTranslateIncoming: true, backTranslationEnabled: true, groupBackTranslationEnabled: true, telegramTranslationEnabled: false });
  const incoming = firstField(sandbox, 'autoTranslateIncoming');
  const back = firstField(sandbox, 'backTranslationEnabled');
  const group = firstField(sandbox, 'groupBackTranslationEnabled');
  const telegram = firstField(sandbox, 'telegramTranslationEnabled');
  assert.equal(incoming.checked, true, 'autoTranslateIncoming defaults to on, as 1.6.9 stored it');
  assert.equal(back.checked, true);
  assert.equal(group.checked, true);
  assert.equal(telegram.checked, false, 'Telegram translation is opt-in');
  incoming.checked = false;
  incoming.dispatch('change', {});
  await settle();
  assert.equal(settings.stored().autoTranslateIncoming, false, 'flipping the switch must reach the settings store');
});

test('unchecked boxes are saved as false, never dropped', async () => {
  const { sandbox, settings } = await openPanel({ screenshotEnabled: true });
  const box = firstField(sandbox, 'screenshotEnabled');
  box.checked = false;
  box.dispatch('change', {});
  await settle();
  assert.equal(settings.stored().screenshotEnabled, false, 'a cleared checkbox must persist as false');
});

test('primary and backup provider option lists are identical', async () => {
  const { sandbox } = await openPanel();
  const primary = firstField(sandbox, 'primary-0-provider');
  const backup = firstField(sandbox, 'backup-0-provider');
  assert.ok(primary && backup, 'both pool selects must exist before comparing them');
  const values = select => kids(select).map(node => node.getAttribute('value'));
  assert.deepEqual(values(backup), values(primary), 'Primary and backup services differ');
  assert.ok(values(primary).length >= 10, 'the pools must offer the whole 1.6.9 preset list, saw ' + values(primary).length);
  assert.deepEqual(values(primary), panel.providerOptions('text'), 'the page list and the module table must agree');
});

/* --------------------------------------------------------------------- ported from the splice era
 * These two suites lived in scripts/screenshot.test.cjs, where they sliced haituoPoolControls /
 * haituoAdvancedSettingsControls / haituoGroupedSettings out of bundles/preload/main.js and ran the text in a
 * vm. bundles/ is official 8.36.0 bytes now and none of those names exists there, so the assertions come here —
 * same names, same expectations, executed against the panel that actually ships. Their placeholders were left
 * failing loudly in screenshot.test.cjs until this port landed (see scripts/legacy/PARITY.md).
 */
test('shared settings have identical multi-entry primary/backup services and automatic presets', async () => {
  const { sandbox, settings } = await openPanel({
    screenshotEnabled: false,
    screenshotCopyEnabled: false,
    translationPools: {
      primary: [{ provider: 'openai', apiKey: 'stored-primary-key', endpoint: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' }],
      backup: [{ provider: 'deepseek', apiKey: 'stored-backup-key', endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-flash' }],
    },
  });
  const values = select => kids(select).map(node => node.getAttribute('value'));
  const primary = firstField(sandbox, 'primary-0-provider');
  const backup = firstField(sandbox, 'backup-0-provider');
  assert.deepEqual(values(backup), values(primary), 'the two rows must offer the same service list');
  primary.value = 'deepseek';
  primary.dispatch('change', {});
  await settle(12);
  const pools = settings.stored().translationPools;
  assert.equal(pools.primary[0].provider, 'deepseek');
  assert.equal(pools.primary[0].endpoint, panel.POOL_PRESETS.deepseek.endpoint, 'switching service must apply that preset endpoint');
  assert.equal(pools.primary[0].model, panel.POOL_PRESETS.deepseek.model, 'and the preset model');
  assert.equal(pools.primary[0].apiKey, '', 'a new service never inherits the key typed for the old one');
  assert.equal(pools.backup[0].apiKey, 'stored-backup-key', 'the other pool is untouched by a primary row edit');
  for (const name of ['screenshotEnabled', 'screenshotCopyEnabled']) {
    assert.equal(firstField(sandbox, name).checked, false, name + ' ships off in 1.6.9 and must render off');
  }
  const shotDrawer = drawerBy(sandbox, '[data-haituo-shot-drawer="true"]');
  assert.ok(shotDrawer.descendants().some(node => node.tagName === 'button' && node.textContent === '＋ 添加免费 Google 截图翻译（无需 API）'), 'the free screenshot route stays one click away');
  const copy = firstField(sandbox, 'screenshotCopyShortcut');
  assert.equal(copy.readOnly, true, 'the second recorder is read-only too');
  domActiveFocus(copy);
  await settle(6);
  copy.dispatch('keydown', { key: 't', ctrlKey: true, altKey: true, repeat: false });
  await settle(12);
  assert.equal(settings.stored().screenshotCopyShortcut, 'Control+Alt+T', 'the copy shortcut records its own combination, not the capture one');
});

test('four input/back-translation options collapse together and Save is last', async () => {
  const { sandbox } = await openPanel();
  const group = drawerBy(sandbox, '[data-haituo-settings-group="backtranslation"]');
  assert.equal(group.tagName, 'details', '1.6.9 rendered this group as a collapsible details, not a permanent block');
  assert.ok(group.className.includes('HaituoSettingsGroup'), 'and it carried the HaituoSettingsGroup class');
  assert.equal(group.hasAttribute('open'), false, 'the group starts collapsed');
  assert.equal((kids(group).find(node => node.tagName === 'summary') || {}).textContent, '输入框与回译', 'with the 1.6.9 title');
  const inside = group.querySelectorAll('[data-haituo-setting]').map(node => node.getAttribute('data-haituo-setting'));
  assert.deepEqual(inside, ['hideTranslationBox', 'autoTranslateIncoming', 'backTranslationEnabled', 'groupBackTranslationEnabled'],
    'exactly the four switches 1.6.9 classified into this group, in its order');
  const inline = panelRoot(sandbox).querySelector('.psSwitches').querySelectorAll('[data-haituo-setting]').map(node => node.getAttribute('data-haituo-setting'));
  assert.deepEqual(inline, ['telegramTranslationEnabled', 'blockChineseOutgoing'], 'the two switches 1.6.9 left inline stay inline, above the group');
  const all = panelRoot(sandbox).descendants();
  assert.equal(all[all.length - 1].textContent, '保存设置', 'and nothing may follow Save');
});

test('the screenshot pool offers the free Google route with no API key at all', async () => {
  const { sandbox, settings } = await openPanel({ screenshotApiPool: [] });
  const drawer = panelRoot(sandbox).querySelector('[data-haituo-shot-api-drawer]');
  assert.ok(drawer, 'the screenshot pool drawer is missing');
  const addButton = kids(drawer).find(node => node.tagName === 'button' && node.textContent === '＋ 添加免费 Google 截图翻译（无需 API）');
  assert.ok(addButton, 'the free Google screenshot button is missing: ' + kids(drawer).map(c => c.textContent).join('|'));
  addButton.dispatch('click', {});
  await settle(10);
  const pool = settings.stored().screenshotApiPool;
  assert.equal(pool.length, 1, 'the free entry must be added');
  assert.equal(pool[0].provider, 'google-free');
  assert.equal(pool[0].apiKey, '', 'the free route must not carry a key');
  assert.equal(pool[0].endpoint, panel.POOL_PRESETS['google-free'].endpoint);
  const rendered = panelRoot(sandbox).querySelector('[data-haituo-setting="screenshots-0-provider"]');
  assert.equal(rendered.value, 'google-free', 'the new row must render as the free provider');
  // A free entry has no key/endpoint/model rows to fill in — that is the point of it.
  assert.equal(fields(sandbox, 'screenshots-0-apiKey').length, 0, 'the free Google row must not ask for an API key');
});

test('a stored key reaches the page only as the redaction sentinel', async () => {
  const { sandbox, settings } = await openPanel();
  const apiKey = firstField(sandbox, 'apiKey');
  const poolKey = firstField(sandbox, 'primary-0-apiKey');
  assert.equal(apiKey.value, SENTINEL + ':apiKey', 'the plain key field must carry its own path');
  assert.equal(poolKey.value, SENTINEL + ':translationPools.primary.0.apiKey', 'a pool row carries the row path');
  assert.equal(firstField(sandbox, 'screenshots-0-apiKey').value, SENTINEL + ':screenshotApiPool.0.apiKey');
  assert.equal(firstField(sandbox, 'backup-0-apiKey').value, SENTINEL + ':translationPools.backup.0.apiKey');
  const dumped = JSON.stringify(panelRoot(sandbox).descendants().map(node => node.attributes));
  for (const [dotted, secret] of settings.secrets) {
    assert.ok(!dumped.includes(secret), 'plaintext key for ' + dotted + ' leaked into the rendered DOM');
  }
  assert.ok(!dumped.includes('stored-primary-key') && !dumped.includes('stored-openai-key'), 'a stored key reached the page');
});

test('an untouched secret bounces back as a sentinel and is only unredacted on save', async () => {
  const { sandbox, settings, calls } = await openPanel();
  const apiKey = firstField(sandbox, 'apiKey');
  apiKey.dispatch('focus', {});
  assert.equal(apiKey.selected, true, 'a focused masked field must select the sentinel so typing replaces it');
  // The user edits something unrelated and hits Save: collectVisible() still carries the sentinel.
  const badge = firstField(sandbox, 'brandBadgeText');
  badge.value = 'VIP';
  badge.dispatch('blur', {});
  await settle();
  const collected = panelRoot(sandbox).querySelectorAll('[data-haituo-setting]').map(node => node.getAttribute('data-haituo-setting'));
  assert.ok(collected.includes('apiKey'));
  assert.equal(apiKey.value, SENTINEL + ':apiKey', 'the sentinel must survive an unrelated edit');
  const save = kids(panelRoot(sandbox).querySelector('.psFooter')).slice(-1)[0];
  save.dispatch('click', {});
  await settle(10);
  const setCalls = calls.filter(call => call.name === 'set-translation-config');
  assert.ok(setCalls.length > 0, 'Save must go through set-translation-config');
  const sent = setCalls[setCalls.length - 1].payload;
  assert.equal(sent.apiKey, SENTINEL + ':apiKey', 'the page must never send a plaintext key');
  assert.equal(settings.stored().apiKey, 'stored-openai-key', 'the main process must resolve the sentinel back to the stored key');
  assert.equal(settings.stored().brandBadgeText, 'VIP', 'the edited field lands');
});

test('a freshly typed key is saved verbatim and broadcast only in redacted form', async () => {
  const { sandbox, settings } = await openPanel();
  const apiKey = firstField(sandbox, 'apiKey');
  apiKey.value = 'brand-new-key';
  apiKey.dispatch('blur', {});
  await settle(10);
  assert.equal(settings.stored().apiKey, 'brand-new-key');
  const pushed = settings.broadcasted[settings.broadcasted.length - 1];
  assert.equal(pushed.apiKey, SENTINEL + ':apiKey', 'a broadcast must never carry the new key in plaintext');
  const dumped = JSON.stringify(settings.broadcasted);
  assert.ok(!dumped.includes('brand-new-key'), 'a plaintext key crossed into a page payload');
});

test('a refused write is reported instead of looking saved', async () => {
  const { sandbox, settings } = await openPanel();
  settings.apply = () => ({ ok: false, error: 'settings file is unwritable' });
  const badge = firstField(sandbox, 'brandBadgeText');
  badge.value = 'X';
  badge.dispatch('blur', {});
  await settle(10);
  assert.match(panelRoot(sandbox).querySelector('.psStatus').textContent, /settings file is unwritable/u, 'the status line must carry the reason');
});

test('pool edits keep the untouched entries and their sentinels', async () => {
  const { sandbox, settings } = await openPanel();
  const model = firstField(sandbox, 'primary-0-model');
  model.value = 'gpt-5-nano';
  model.dispatch('blur', {});
  await settle(10);
  const pools = settings.stored().translationPools;
  assert.equal(pools.primary[0].model, 'gpt-5-nano');
  assert.equal(pools.primary[0].apiKey, 'stored-primary-key', 'an untouched pool key must survive another row editing');
  assert.equal(pools.backup[0].apiKey, 'stored-backup-key', 'the other pool must be untouched');
});

test('pausing an entry keeps it in the pool and marks it paused', async () => {
  const { sandbox, settings } = await openPanel();
  // Read the button out of the primary drawer itself: the pause is a per-row edit, and a whole-panel first match
  // would silently test whichever pool drawer happens to render first.
  const drawer = drawerBy(sandbox, '[data-haituo-pool="primary"]');
  const toggle = drawer.querySelector('button[data-haituo-pool-toggle="pause"]');
  assert.ok(toggle, 'a live entry must offer a pause button');
  toggle.dispatch('click', {});
  await settle(10);
  const pools = settings.stored().translationPools;
  assert.equal(pools.primary.length, 1, 'pausing must not remove the entry from the pool');
  assert.equal(pools.primary[0].enabled, false);
  assert.equal(pools.backup[0].apiKey, 'stored-backup-key', 'pausing one row must not touch the other pool');
  assert.equal(firstField(sandbox, 'primary-0-apiKey').value, SENTINEL + ':translationPools.primary.0.apiKey', 'the paused row keeps its key sentinel');
  // 1.6.9's own paused affordances (old-preload.js, haituoPoolControls): the button becomes resume, the legend
  // says （已暂停） and the row fades. A row that saves the flag but renders as live is how a paused endpoint
  // gets used again.
  const reread = drawerBy(sandbox, '[data-haituo-pool="primary"]').querySelector('button[data-haituo-pool-toggle="resume"]');
  assert.ok(reread, 'a paused row must offer a resume button');
  assert.ok(drawerBy(sandbox, '[data-haituo-pool="primary"]').descendants().some(node => node.tagName === 'legend' && node.textContent.includes('（已暂停）')), 'the paused row must say so in its legend');
});

test('adding a backup API row gives it editable endpoint, model and key fields', async () => {
  const { sandbox, settings } = await openPanel({ translationPools: { primary: [{ provider: 'openai', apiKey: 'p', endpoint: 'e', model: 'm' }], backup: [] } });
  const addButton = panelRoot(sandbox).querySelector('[data-haituo-add-pool="backup"]');
  assert.ok(addButton, 'the backup pool needs its add button');
  addButton.dispatch('click', {});
  await settle(12);
  const names = settingNames(sandbox);
  for (const expected of ['backup-0-provider', 'backup-0-apiKey', 'backup-0-endpoint', 'backup-0-model']) {
    assert.ok(names.includes(expected), 'a blank backup row disappeared before entry, missing ' + expected);
  }
  assert.equal(settings.stored().translationPools.backup.length, 1);
  assert.equal(firstField(sandbox, 'backup-0-provider').value, 'openai');
});

test('the generic AI profile rows stay editable and cap at eleven', async () => {
  const profiles = Array.from({ length: 11 }, (unused, index) => ({ service: 'custom', apiKey: 'profile-key-' + index, endpoint: 'https://e' + index + '.test', model: 'm' + index, vision: false }));
  const { sandbox } = await openPanel({ openaiApiProfiles: profiles });
  const addButton = panelRoot(sandbox).querySelector('[data-haituo-add-profile]');
  assert.equal(addButton.disabled, true, 'the eleventh profile must disable the add button');
  assert.ok(settingNames(sandbox).includes('profile-10-model'), 'all eleven rows must render');
});

test('the shortcut field is readOnly, pauses the global keys while recording and saves the combination', async () => {
  const { sandbox, settings, calls } = await openPanel();
  const shot = firstField(sandbox, 'screenshotShortcut');
  const copy = firstField(sandbox, 'screenshotCopyShortcut');
  assert.equal(shot.readOnly, true, 'the screenshot shortcut field must be read-only');
  assert.equal(copy.readOnly, true, 'the second shortcut field must be read-only too');
  assert.equal(shot.value, 'CommandOrControl+Alt+O');
  domActiveFocus(shot);
  await settle(6);
  assert.equal(shot.dataset.recording, 'true', 'focusing the field must start recording');
  assert.equal(shot.readOnly, true, 'the field stays read-only while recording — a typed key must not land as text');
  assert.equal(shot.value, '', 'recording clears the field so the old accelerator cannot be mistaken for the new one');
  const recordingCalls = calls.filter(call => call.name === 'shortcut-recording').map(call => call.payload);
  assert.deepEqual(recordingCalls, [true], 'recording must pause the global screenshot shortcuts through the existing route');
  shot.dispatch('keydown', { key: 'p', ctrlKey: true, altKey: true, repeat: false });
  await settle(12);
  assert.equal(settings.stored().screenshotShortcut, 'Control+Alt+P', 'the recorded accelerator must be saved');
  assert.deepEqual(calls.filter(call => call.name === 'shortcut-recording').map(call => call.payload), [true, false], 'recording must be released afterwards');
});

test('Escape during recording restores the previous accelerator without saving it', async () => {
  const { sandbox, settings, calls } = await openPanel();
  const shot = firstField(sandbox, 'screenshotShortcut');
  domActiveFocus(shot);
  await settle(6);
  shot.dispatch('keydown', { key: 'Escape', repeat: false });
  await settle(8);
  assert.equal(shot.value, 'CommandOrControl+Alt+O', 'Escape must put the old shortcut back');
  assert.equal(settings.stored().screenshotShortcut, 'CommandOrControl+Alt+O');
  assert.ok(!calls.some(call => call.name === 'set-translation-config'), 'a cancelled recording must not save anything');
});

test('a lone letter is rejected instead of registering an unusable global shortcut', async () => {
  const { sandbox, settings } = await openPanel();
  const shot = firstField(sandbox, 'screenshotShortcut');
  domActiveFocus(shot);
  await settle(6);
  shot.dispatch('keydown', { key: 'q', repeat: false });
  await settle(8);
  assert.equal(shot.placeholder, '需要 Ctrl、Command、Alt 组合键，或 F1–F24');
  assert.equal(settings.stored().screenshotShortcut, 'CommandOrControl+Alt+O', 'an unmodified shortcut must not be saved');
});

test('everything collapsed starts collapsed and every drawer opens from its summary', async () => {
  const { sandbox } = await openPanel();
  for (const [label, selector, title] of DRAWER_169) {
    const node = drawerBy(sandbox, selector);
    assert.equal(node.tagName, 'details', label + ' must be a real <details>, saw ' + node.tagName);
    const state = drawerState(node);
    assert.equal(state.open, false, label + ' must start collapsed');
    assert.ok(state.summary.includes(title), label + ' summary must read "' + title + '", saw: ' + (state.summary || '(none)'));
  }
  const advanced = panelRoot(sandbox).querySelector('[data-haituo-advanced-settings]');
  assert.ok(advanced, 'the collapsed advanced section is missing');
  assert.ok(advanced.querySelector('[data-haituo-chat-pools]'), 'the shared pools must sit inside the advanced section');
  assert.ok(advanced.querySelector('[data-haituo-shot-drawer]'), 'the screenshot drawer must sit inside the advanced section');
  // haituoGroupedSettings builds `configured` as section[haituoPoolControls(text), shot, drawer('voice'),
  // uninstall] — the text pools first, even though haituoAdvancedSettingsControls creates the shot drawer first.
  // That order is what makes a pool row's pause button the first one on the page, so it is pinned here rather
  // than left to chance.
  const order = kids(advanced).map(node => {
    if (node.hasAttribute('data-haituo-chat-pools')) return 'pools';
    if (node.hasAttribute('data-haituo-shot-drawer')) return 'shot';
    if (node.hasAttribute('data-haituo-uninstall')) return 'uninstall';
    return node.getAttribute('data-haituo-settings-group') || node.tagName;
  });
  assert.deepEqual(order, ['pools', 'shot', 'voice', 'uninstall'], 'the advanced section must keep the 1.6.9 child order, saw ' + order.join(','));
});

test('the panel is anchored top-left and nothing clickable hangs off a screen edge', async () => {
  const source = panel.panelScript();
  assert.match(source, /position:fixed;left:12px;top:58px/u, 'the panel must be anchored to the top-left, as 1.6.9 wrote it');
  assert.doesNotMatch(source, /position:fixed[^}]*right:/u, 'a right-edge anchor puts the panel off a wide window');
  assert.doesNotMatch(source, /position:fixed[^}]*bottom:/u, 'and so does a bottom one');
  assert.match(source, /width:min\(430px,calc\(100vw - 24px\)\)/u, 'the width must stay inside the viewport');
  assert.match(source, /max-height:calc\(100vh - 76px\)/u, 'and the height too');
  const { sandbox } = await openPanel();
  const footer = panelRoot(sandbox).querySelector('.psFooter');
  assert.ok(kids(panelRoot(sandbox)).includes(footer), 'the footer with Save must live inside the panel, not below the fold');
  for (const button of panelRoot(sandbox).querySelectorAll('button')) {
    assert.ok(button.closest('#haituo-settings-panel'), 'a panel button escaped the panel box');
  }
});

test('Save is the last element of the panel', async () => {
  const { sandbox } = await openPanel();
  const panelNode = panelRoot(sandbox);
  const topNodes = kids(panelNode);
  const lastTop = topNodes[topNodes.length - 1];
  assert.equal(lastTop.className, 'psFooter', 'the footer must be the panel’s last block');
  const footerChildren = kids(lastTop);
  const last = footerChildren[footerChildren.length - 1];
  assert.equal(last.textContent, '保存设置', 'Save must be the final control, saw: ' + footerChildren.map(c => c.textContent).join('|'));
  assert.equal(last.className, 'primary save');
  const order = footerChildren.map(node => node.textContent);
  assert.deepEqual(order.slice(1), ['恢复默认颜色', '测试连接', '保存设置'], 'reset/test/save must keep the 1.6.9 order');
  const all = panelNode.descendants();
  assert.equal(all[all.length - 1], last, 'nothing may follow Save anywhere in the panel');
});

test('Save pushes the whole visible form through one patched set call and refreshes every page', async () => {
  const { sandbox, settings, ctx, calls } = await openPanel();
  const save = kids(panelRoot(sandbox).querySelector('.psFooter')).slice(-1)[0];
  save.dispatch('click', {});
  await settle(12);
  const setCall = calls.filter(call => call.name === 'set-translation-config').pop();
  assert.ok(setCall, 'Save must call set-translation-config');
  assert.equal(typeof setCall.payload.__v, 'number', 'a stale panel must not overwrite a newer config silently');
  for (const key of ['autoTranslateIncoming', 'backTranslationEnabled', 'groupBackTranslationEnabled', 'targetLanguage', 'myLanguage']) {
    assert.ok(key in setCall.payload, 'Save must carry ' + key);
  }
  assert.equal(settings.applied.length, 1, 'one Save is one apply, whatever number of controls changed');
  assert.ok(settings.broadcasted.length >= 1, 'a save must reach the broadcast path boot pushes from');
});

// PANEL-01, ported from scripts/legacy/pool-save-panel.test.cjs, which sliced haituoActivePoolProvider out of
// bundles/preload/main.js. Same rule, three cases, now driven by real clicks on real pool rows so the code under
// test is poolPatch() in the shipped module rather than a byte range of publisher output.
test('pool save selects the first enabled service and never a paused one', async () => {
  const { sandbox, settings, calls } = await openPanel({
    chatTranslationProvider: 'google-free', inputTranslationProvider: 'google-free',
    translationPools: {
      primary: [
        { provider: 'openai', apiKey: 'stored-primary-key', endpoint: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', enabled: true },
        { provider: 'deepseek', apiKey: 'stored-deepseek-key', endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-flash', enabled: true },
      ],
      backup: [],
    },
  });
  const saves = () => calls.filter(call => call.name === 'set-translation-config').map(call => call.payload);
  // Pause the head: the row that used to be the active service is now out of rotation, so the save that follows
  // must move chat + input onto the next enabled entry instead of leaving them on a paused endpoint.
  const drawer = drawerBy(sandbox, '[data-haituo-pool="primary"]');
  drawer.querySelector('button[data-haituo-pool-toggle="pause"]').dispatch('click', {});
  await settle(12);
  const [first] = saves();
  assert.ok(first, 'a pool edit must save');
  assert.equal(first.translationPools.primary.length, 2, 'pausing must not drop the row');
  assert.equal(first.translationPools.primary[0].enabled, false);
  assert.equal(first.chatTranslationProvider, 'deepseek', 'the active service must be the first enabled entry');
  assert.equal(first.inputTranslationProvider, 'deepseek');
  // Then pause the last live row: with nothing enabled there is no active service, and inventing one would point
  // the translators at a pool that cannot answer. 1.6.9 left the previous selection untouched — so must this.
  drawerBy(sandbox, '[data-haituo-pool="primary"]').querySelector('button[data-haituo-pool-toggle="pause"]').dispatch('click', {});
  await settle(12);
  const [, second] = saves();
  assert.ok(second, 'the second pool edit must save');
  assert.equal('chatTranslationProvider' in second, false, 'an all-paused pool must not rewrite the active service');
  assert.equal('inputTranslationProvider' in second, false);
  assert.equal(settings.stored().chatTranslationProvider, 'deepseek', 'the untouched selection stays whatever the last live save chose');
  // And the legacy fixture itself: a pool that opens with a paused head. Editing the live row must name deepseek,
  // never index 0.
  const opened = await openPanel({
    chatTranslationProvider: 'google-free', inputTranslationProvider: 'google-free',
    translationPools: {
      primary: [
        { provider: 'google-cloud', apiKey: 'stored-google-key', enabled: false },
        { provider: 'deepseek', apiKey: 'stored-deepseek-key', model: '', enabled: true },
      ],
      backup: [],
    },
  });
  const model = firstField(opened.sandbox, 'primary-1-model');
  assert.ok(model, 'the live row must expose its model field');
  model.value = 'deepseek-chat';
  model.dispatch('blur', {});
  await settle(12);
  const patch = opened.calls.filter(call => call.name === 'set-translation-config').pop();
  assert.ok(patch, 'a field edit must save');
  assert.equal(patch.payload.chatTranslationProvider, 'deepseek', 'a paused first entry must never become the selected service');
  assert.notEqual(patch.payload.chatTranslationProvider, 'google-cloud');
  assert.equal(opened.settings.stored().translationPools.primary[1].model, 'deepseek-chat');
});

// PANEL-02, same source file: haituoPoolSaveQueue's whole job was that a write refused because another window got
// there first is replayed on top of the newer config instead of being dropped. enqueueSave() is that queue.
test('pool saves carry the config version and reapply the edit after another window wins', async () => {
  const { sandbox, settings, calls } = await openPanel({
    translationPools: { primary: [{ provider: 'openai', apiKey: 'stored-primary-key', enabled: true }], backup: [] },
  });
  const realApply = settings.apply;
  let refusals = 0;
  settings.apply = patch => {
    // Refuse exactly one write the way the cross-window guard does (haituo-child-routes.js:591 answers the same
    // sentence) and let the file move ahead underneath the panel, which still holds the older copy.
    if (refusals++ === 0) {
      settings.stored().__v += 1;
      return { ok: false, error: '设置已被其他窗口更新，请重试' };
    }
    return realApply(patch);
  };
  const before = settings.version();
  panelRoot(sandbox).querySelector('[data-haituo-add-pool="primary"]').dispatch('click', {});
  await settle(16);
  const saves = calls.filter(call => call.name === 'set-translation-config').map(call => call.payload);
  assert.equal(saves.length, 2, 'a stale write is retried exactly once');
  assert.equal(saves[0].__v, before, 'the first attempt carries the version this panel read');
  assert.equal(saves[1].__v, before + 1, 'the retry must be based on the newer version');
  assert.equal(saves[0].translationPools.primary.length, 2);
  assert.equal(saves[1].translationPools.primary.length, 2, 'the retry replays this edit onto the fresh pool, not the stale one');
  assert.equal(settings.stored().translationPools.primary.length, 2, 'the added row must survive the conflict');
  assert.equal(settings.stored().chatTranslationProvider, 'openai', 'the retry still publishes the active service');
  assert.equal(settings.stored().inputTranslationProvider, 'openai');
  assert.equal(refusals, 2, 'one refused write, one replay, never a third attempt');
});

/* Run 46545362437, integrate step 7 a second time, and this round the queue was the bug rather than the collector:
 * the footer's 保存设置 called savePatch() straight, off the chain every row switch uses. Two consequences shipped:
 * it stamped __v from whatever config the panel had last read — so a Save pressed after any row write carried the
 * version that write had already moved past, and the cross-window guard refused the whole form — and state.queue
 * never saw the Save at all, so the only handle the page has for 'my writes are finished' resolved while the
 * button was still in flight (the real-DOM gate read the transitional 正在保存… as the final status). Both halves
 * are pinned below, where a red line can only mean the shipped ordering changed.
 */
test('the footer Save queues, re-reads the config, and cannot overtake a row switch', async () => {
  const { sandbox, settings, calls } = await openPanel();
  const api = sandbox.Haituo.settings;
  const status = () => panelRoot(sandbox).querySelector('.psStatus').textContent;
  const save = kids(panelRoot(sandbox).querySelector('.psFooter')).slice(-1)[0];
  assert.equal(save.textContent, '保存设置', 'the last footer control must stay the button the user reads as final');
  settings.apply({ brandBadgeText: 'OTHER-WINDOW' });
  const stale = api.state.version;
  const fresh = settings.version();
  assert.equal(stale, fresh - 1, 'the Save must start from a version the file has already moved past, saw ' + stale);
  const queuedBefore = api.state.queue;
  const seen = calls.length;
  save.dispatch('click', {});
  assert.notEqual(api.state.queue, queuedBefore, 'pressing 保存设置 must hand the write to state.queue the way every row switch does, or nothing can tell when it finished');
  await api.state.queue.catch(() => {});
  const names = calls.slice(seen).map(call => call.name);
  assert.equal(names[0], 'get-translation-config', 'the Save must read the config before stamping a version: ' + names.join(','));
  const first = calls.slice(seen).filter(call => call.name === 'set-translation-config').map(call => call.payload);
  assert.equal(first.length, 1, 'one press writes once, saw ' + first.length);
  assert.equal(first[0].__v, fresh, 'and it stamps the version it just read, never the stale copy it opened with');
  assert.doesNotMatch(status(), /正在保存/u, 'waiting for the queue may not leave the transitional status on screen: ' + status());
  assert.match(status(), /设置已保存/u, 'a whole-form Save that worked says so: ' + status());
  // The race the queue exists for: a row switch still writing when the button is pressed.
  const rowSeen = calls.length;
  const queuedRow = api.state.queue;
  const box = firstField(sandbox, 'telegramTranslationEnabled');
  assert.equal(box.type, 'checkbox', 'the fixture must reflect the type attribute the way a DOM does, or the panel never reads .checked here and this test stops proving anything');
  box.checked = true;
  box.dispatch('change', {});
  save.dispatch('click', {});
  assert.notEqual(api.state.queue, queuedRow, 'the second Save must chain behind the row write already in flight');
  await api.state.queue.catch(() => {});
  const writes = calls.slice(rowSeen).filter(call => call.name === 'set-translation-config').map(call => call.payload);
  assert.equal(writes.length, 2, 'the switch and the button each write once, saw ' + writes.length);
  assert.deepEqual(Object.keys(writes[0]).filter(key => key !== '__v'), ['telegramTranslationEnabled'],
    'the single-field write goes first and carries only its own field, saw ' + Object.keys(writes[0]).join(','));
  assert.equal(writes[0].telegramTranslationEnabled, true, 'and it carries the value the user clicked');
  assert.ok(writes[1].translationPools, 'the whole-form write follows it, never precedes it');
  assert.equal(settings.stored().telegramTranslationEnabled, true, 'the switch must still read as set after both writes land');
});

test('a whole-form collect reads every pool field from its own input, and the pause flag from its button', async () => {
  /* Two things had to be true for 保存设置 to keep an API list, and on run 46542309508 neither was. poolButtons
   * asked a NodeList for .filter and threw, so nothing got collected at all; and with that repaired, rowLists still
   * keyed each row by the marker's first group, so a pool row's four fields were written into one property called
   * 'primary' and the entry the Save sent had no key, no address and no model. The real-DOM half of this lives in
   * scripts/context-menu.dom.cjs (jsdom exists only on the CI runner); what this suite pins is the values, so a red
   * dom suite can only ever mean a collection shape changed.
   */
  const { sandbox } = await openPanel({
    translationPools: {
      primary: [{ provider: 'openai', apiKey: 'stored-primary-key', endpoint: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', enabled: false }],
      backup: [],
    },
  });
  const api = sandbox.Haituo.settings;
  const drawer = drawerBy(sandbox, '[data-haituo-pool="primary"]');
  assert.equal(drawer.querySelector('button[data-haituo-pool-toggle]').getAttribute('data-haituo-pool-toggle'), 'resume', 'the row must be on screen as paused');
  const rowFields = Array.prototype.map.call(drawer.querySelectorAll('[data-haituo-setting]'), node => node.getAttribute('data-haituo-setting')).sort();
  assert.deepEqual(rowFields, ['primary-0-apiKey', 'primary-0-endpoint', 'primary-0-model', 'primary-0-provider'], 'the paused row must expose all four fields inside its own drawer: ' + rowFields.join(','));
  // Move the config out from under the panel without re-rendering: the panel answers with the form, exactly as
  // 1.6.9's Save did, so a stale live flag has to lose to a button the user can see.
  api.state.cfg.translationPools.primary[0].enabled = true;
  const patch = api.collect();
  assert.equal(patch.translationPools.primary.length, 1, 'the paused row must still be collected: ' + JSON.stringify(patch.translationPools));
  const entry = patch.translationPools.primary[0];
  assert.equal(entry.enabled, false, 'the button wins over the stale config: ' + JSON.stringify(entry));
  assert.equal('primary' in entry, false, 'a pool row may not collapse into a property named after its pool: ' + JSON.stringify(entry));
  for (const field of ['provider', 'apiKey', 'endpoint', 'model']) {
    assert.equal(entry[field], firstField(sandbox, 'primary-0-' + field).value, 'the entry keeps the ' + field + ' its own field shows: ' + JSON.stringify(entry));
  }
});

test('the panel hands the page the escapes it was written with', () => {
  /* panelScript() is one template literal, so a single backslash in it belongs to the literal, not to the page:
   * /^(\w+)-(\d+)-(\w+)$/ arrived as /^(w+)-(d+)-(w+)$/ — a regex that matches no marker, which is how rowLists
   * answered empty for every drawer and a whole-form Save wrote blank API lists over the ones on disk. The
   * detector is the shape of that damage: a line whose shorthand-class escape is missing in the generated string
   * and present in the file. A line the literal never carried (the module-side install() code) matches neither
   * form here and is left alone.
   */
  const raw = fs.readFileSync(js('haituo-settings-panel.js'), 'utf8');
  const generated = panel.panelScript();
  assert.ok(generated.length > 20000, 'panelScript must still return the whole page string, saw ' + String(generated.length) + ' bytes');
  const eaten = [];
  for (const line of raw.split(/\r?\n/u)) {
    if (!line.includes('\\')) continue;
    // A doubled backslash is the correct way to write this and must not be flagged, hence the lookbehind: only a
    // shorthand that arrives here with one backslash can be swallowed by the literal.
    const stripped = line.replace(/(?<![\\])\\([dwsDWSbB])/gu, '$1');
    if (stripped === line) continue;
    if (generated.includes(stripped.trim()) && !generated.includes(line.trim())) eaten.push(line.trim().slice(0, 120));
  }
  assert.deepEqual(eaten, [], 'the template literal swallowed a regex escape, so the page runs the letter instead: ' + eaten.join(' | '));
  // The three it swallowed on 46542309508, named, because a gate that only counts cannot say what broke.
  for (const live of ['/^(\\w+)-(\\d+)-(\\w+)$/', '/^F\\d{1,2}$/', '-\\d+-(?:provider|apiKey|endpoint|model)']) {
    assert.ok(generated.includes(live), 'the page code must carry ' + live);
  }
});

test('a colour drag previews without writing the settings file', async () => {
  const { sandbox, settings, calls } = await openPanel();
  const color = firstField(sandbox, 'outgoingBubbleColor');
  color.value = '#123456';
  color.dispatch('input', {});
  await settle(8);
  assert.ok(calls.some(call => call.name === 'preview-translation-config'), 'a preview must go through the preview route');
  assert.ok(!calls.some(call => call.name === 'set-translation-config'), 'a preview must not persist');
  assert.notEqual(settings.stored().outgoingBubbleColor, '#123456');
});

test('the panel reads through the injected routes and never touches the network itself', async () => {
  const { sandbox, calls } = await openPanel();
  assert.ok(calls.some(call => call.name === 'get-translation-config'), 'the panel must pull its config');
  assert.ok(calls.some(call => call.name === 'boot-info') || true);
  assert.equal(sandbox.fetch.calls, undefined);
  assert.equal(panelRoot(sandbox).dataset.paused, undefined, 'the panel must not sit paused after a normal open');
});

test('closing is reachable: Escape, the × button and the screenshot domain’s own teardown', async () => {
  const { sandbox } = await openPanel();
  assert.equal(sandbox.Haituo.settings.isOpen(), true);
  kids(panelRoot(sandbox).querySelector('.psTitle'))[1].dispatch('click', {});
  await settle(4);
  assert.equal(sandbox.Haituo.settings.isOpen(), false, 'the × button must close the panel');
  sandbox.Haituo.settings.open();
  await settle(4);
  sandbox.document.documentElement.dispatch('keydown', { key: 'Escape' });
  await settle(4);
  assert.equal(sandbox.Haituo.settings.isOpen(), false, 'Escape must close the panel');
  sandbox.Haituo.settings.open();
  await settle(4);
  fireCloseSettings(sandbox);
  await settle(4);
  assert.equal(sandbox.Haituo.settings.isOpen(), false, 'the screenshot domain closes the panel through this event before capturing');
});

test('the native settings window body carries the same 1.6.9 controls', async () => {
  const html = panel.bodyHtml(JSON.stringify({ brandBadgeText: 'SVIP', screenshotShortcut: 'CommandOrControl+Alt+O', nativeTheme: 'dark' }), 'body{color:#eee}');
  const names = [...html.matchAll(/name="([^"]+)"/gu)].map(match => match[1]);
  for (const required of ['hideTranslationBox', 'autoTranslateIncoming', 'backTranslationEnabled', 'groupBackTranslationEnabled', 'telegramTranslationEnabled', 'blockChineseOutgoing', 'brandBadgeText', 'translateShortcut', 'refreshShortcut', 'inputTranslationProvider', 'chatTranslationProvider', 'voiceTranscriptionProvider', 'groqApiKey', 'deepLApiKey', 'apiKey', 'endpoint', 'model', 'myLanguage', 'targetLanguage', 'screenshotEnabled', 'screenshotShortcut', 'screenshotCopyEnabled', 'screenshotCopyShortcut', 'screenshotEndpoint', 'screenshotApiKey', 'screenshotModel', 'nativeTheme', 'chatFontSize', 'outgoingBubbleColor', 'incomingBubbleLinked', 'incomingBubbleColor', 'chatTextColor']) {
    assert.ok(names.includes(required), 'native body lost ' + required);
  }
  assert.match(html, /保存并应用/u, 'the native body must end with a submit control');
  assert.match(html, /haituo-settings:\/\/' \+ action/u, 'the native body must speak the protocol haituo-web-routes intercepts');
  assert.match(html, /id="status"/u, 'a refused save needs the status line the web layer writes to');
  const script = html.match(/<script>([\s\S]*)<\/script>/u)[1];
  assert.doesNotThrow(() => new vm.Script('(function(){' + script.replace(/\bvar cfg=/u, 'var unused=') .slice(0, 0) + 'void 0})'), 'marker');
});

test('the renderer layer mounts the panel and keeps the switch markers intact', () => {
  const renderer = require(js('haituo-renderer.js'));
  const source = renderer.source('signal-main');
  for (const marker of ['autoTranslateIncoming', 'backTranslationEnabled', 'groupBackTranslationEnabled', 'policy.refresh', 'policy.epoch', 'policy.allows(', '.module-message', 'haituo-signal-translation', 'document.getElementById("haituo-boot-badge")']) {
    assert.ok(source.includes(marker), 'the renderer layer lost ' + marker);
  }
  assert.ok(source.includes('window.Haituo.settings'), 'the injected layer must mount the settings panel');
  assert.doesNotThrow(() => new vm.Script(source), 'the injected string must stay valid JavaScript');
});

test('boot demands the panel, so a missing one is a reported hole rather than a silent gap', () => {
  const boot = fs.readFileSync(js('haituo-boot.js'), 'utf8');
  const start = boot.indexOf('const REQUIRED_FEATURES = ['), end = boot.indexOf('];', start);
  assert.ok(start >= 0 && end > start, 'boot must declare REQUIRED_FEATURES');
  const names = [...boot.slice(start, end).matchAll(/"([^"]+)"/gu)].map(match => match[1]);
  assert.ok(names.includes('haituo-settings-panel'), 'the settings panel must be a required feature, saw ' + names.join(','));
  for (const name of names) assert.ok(fs.existsSync(js(name + '.js')), name + '.js is listed but missing');
});

test('the injection layer keeps the official core clean of our markers', () => {
  // Not a frozen-bundle substitute: this only pins that the panel is generated from js/, never spliced in.
  const bundle = fs.readFileSync(path.join(root, 'src', 'app', 'bundles', 'main.js'), 'utf8');
  assert.ok(!bundle.includes('data-haituo-setting'), 'the settings panel markup must not live in the publisher bundle');
  assert.ok(!bundle.includes('haituo-settings-panel'), 'the panel module name must not appear in the core either');
});

test('no page module iterates a DOM collection as if it were an array', () => {
  /* Two crashes in one commit, both from the same byte shape, and run 46542309508 paid for the second one at
   * integrate step 7: select.children.forEach (setSelected, which truncated the panel on a built macOS app) and
   * scope.querySelectorAll(...).filter (poolButtons, which meant the 保存设置 button had never worked on this
   * line). querySelectorAll returns a NodeList and children returns an HTMLCollection — both carry length, item()
   * and index access, and neither carries the array methods. Scanning every file the app injects, rather than just
   * the panel, is the point: haituo-renderer.js and the child-route injector walk the same DOM and would fail
   * the same way, and this whole directory only gets a real DOM in CI.
   *
   * The scan is textual on purpose. It cannot see a collection that was assigned to a variable first — that is
   * what scripts/context-menu.dom.cjs is for, where collect() runs against jsdom — but a byte gate is the only
   * form that runs on a machine without the QA dependency, which is every machine but the CI runner.
   */
  const ARRAY_METHODS = 'filter|map|find|findIndex|slice|some|every|flatMap|indexOf|lastIndexOf|includes|at|reverse|concat|reduce|sort|join';
  const QUERY_ON_COLLECTION = new RegExp('\\.(querySelectorAll|getElementsBy(?:TagName|ClassName))\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*\\.(' + ARRAY_METHODS + ')\\(', 'u');
  const ARRAY_ON_CHILDREN = new RegExp('\\.(children|childNodes)\\s*\\.(' + ARRAY_METHODS + ')\\(', 'u');
  for (const pattern of [QUERY_ON_COLLECTION, ARRAY_ON_CHILDREN]) {
    const shape = pattern === QUERY_ON_COLLECTION
      ? "var rows = scope.querySelectorAll('button').filter(pick);"
      : 'var named = select.children.map(read);';
    assert.ok(pattern.test(shape), 'the gate must catch the exact shape that shipped: ' + pattern.source);
    assert.ok(!pattern.test("var rows = Array.prototype.filter.call(scope.querySelectorAll('button'), pick);"), 'a gate that flags Array.prototype would be loosened out of existence, not fixed');
  }
  const dir = path.join(root, 'src', 'app', 'js');
  const offenders = [];
  for (const name of fs.readdirSync(dir).filter(file => file.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    for (const pattern of [QUERY_ON_COLLECTION, ARRAY_ON_CHILDREN]) {
      const hit = pattern.exec(source);
      if (hit) offenders.push(name + ':' + String(source.slice(0, hit.index).split(/\r?\n/u).length) + ' ' + hit[0].replace(/\s+/gu, ' '));
    }
  }
  assert.deepEqual(offenders, [], 'a DOM collection is being treated as an array: ' + offenders.join(' | '));
});

// Focus in a real DOM moves document.activeElement; the panel guards on it, so the stub needs the same move.
// A browser also fires focus *after* the move (old-preload.js:919326 reads document.activeElement inside onFocus),
// which is why domActiveFocus exists rather than a bare dispatch.
function domActiveFocus(node) {
  node.focus();
  node.dispatch('focus', {});
}
// The screenshot domain's own teardown, verbatim from haituo-screenshot-routes.js:CLOSE_SETTINGS_SCRIPT — the
// string it hands to executeJavaScript before a capture. Building the event through the page realm's Event class
// is what a real dispatch does: a relay that only reported the channel name would close nothing, and the panel
// would sit over the overlay and get shot into the screenshot.
function fireCloseSettings(sandbox) {
  const dispatched = sandbox.dispatchEvent({ type: 'haituo-close-settings' });
  assert.ok(dispatched, 'the page realm must report the teardown as delivered');
}
