'use strict';
/*
The account workbench, tested without Electron and without a browser.

scripts/native-attachments-check.cjs refuses to treat the page as installed unless `.CaishengPlatformShell` is
on screen, and scripts/inprocess-native-check.cjs switches accounts by clicking
`button[data-caisheng-tab-workspace="<id>"]` and then measures the guest against the bounds we sync. Both of
those run only in CI, against a real packaged app, so every one of those contracts is asserted here first —
against the generator that ships (src/app/js/haituo-workbench.js), not a copy of it.

What each test below is defending:

 - the shell exists only on the main profile. 1.6.9 rendered `caishengIsChildProfile ? app : shell(app)`, so a
   secondary account is bare Signal; a shell there would double the rail on screen.
 - the class/id names are exactly the ones CI selects on.
 - #app-container is moved into the shell's slot, because the layout's own hiding rules key off that nesting.
 - a corrupt or missing caisheng.workspaces.v3 still yields exactly one signal-main, first. Losing the install's
   own account is the difference between an empty rail and no app at all.
 - sync-signal-profile carries the content slot's box, so a child window lands where the rail drew it.
 - the settings column reserves 400 px and the geometry follows it, left-anchored (fix204).
 - guests are created with the partition the child domain owns and the user agent haituo-web-routes.js rewrites
   outbound traffic to, so the two halves cannot drift.
 - 清除缓存 and the guest reload carry the injection token, which is the only origin a bridge call can present.
 - a failed route prints a human-readable reason on screen instead of going quiet. That is this release's
   standing rule for every manual entry point, and the shell has more manual entry points than anything else.
*/
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), vm = require('node:vm');
const workbench = require('../src/app/js/haituo-workbench.js');

/* ---------------------------------------------------------------------------- a DOM small enough to read
 * Only what the shell script touches: attributes, children, classList, dataset, style.setProperty with priority,
 * querySelector(All) over tag/id/class/attribute selectors and descendant chains, closest, event dispatch, and
 * a fixed content-slot rectangle so the synced bounds are checkable.
 */
const RECT = { x: 0, y: 88, width: 1600, height: 900, left: 0, top: 88, right: 1600, bottom: 988 };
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
  class Style {
    constructor() { Object.defineProperty(this, '_props', { value: Object.create(null) }); }
    setProperty(name, value, priority) {
      this._props[name] = { value: String(value), priority: priority || '' };
    }
    getPropertyValue(name) { return (this._props[name] || {}).value || ''; }
    priorityOf(name) { return (this._props[name] || {}).priority || ''; }
  }
  class Node {
    constructor(tagName) {
      this.tagName = String(tagName || 'div');
      this.children = [];
      this.attributes = Object.create(null);
      this.dataset = Object.create(null);
      this.listeners = Object.create(null);
      this.style = new Style();
      this.parentNode = null;
      this._textContent = '';
      this.isHidden = false;
      this.value = '';
      this.disabled = false;
      this.files = null;
      this.isConnected = false;
    }
    get id() { return this.attributes.id || ''; }
    set id(value) { this.setAttribute('id', value); }
    get textContent() {
      if (this.children.length) return this.children.map(node => node.textContent).join('');
      return this._textContent || '';
    }
    set textContent(value) {
      if (value === '') this.clearChildren();
      this._textContent = String(value);
    }
    get hidden() { return this.isHidden; }
    set hidden(value) { this.isHidden = !!value; if (value) this.setAttribute('hidden', ''); else delete this.attributes.hidden; }
    get classList() {
      const self = this;
      const list = () => (self.className || '').split(/\s+/u).filter(Boolean);
      return {
        contains: name => list().includes(name),
        add: name => { const items = list(); if (!items.includes(name)) items.push(name); self.className = items.join(' '); },
        remove: name => { self.className = list().filter(item => item !== name).join(' '); },
        toggle: (name, force) => {
          const has = list().includes(name);
          const next = force === undefined ? !has : !!force;
          self.className = (next ? list().concat(name) : list().filter(item => item !== name)).join(' ');
          return next;
        },
      };
    }
    set className(value) { this.attributes.class = String(value); }
    get className() { return this.attributes.class || ''; }
    setAttribute(name, value) {
      const string = String(value);
      this.attributes[name] = string;
      if (name === 'disabled') this.disabled = string !== 'false';
      if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = string;
    }
    getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
    hasAttribute(name) { return name in this.attributes; }
    removeAttribute(name) { delete this.attributes[name]; }
    appendChild(node) {
      if (typeof node === 'string') this._textContent += node;
      else { node.parentNode && node.parentNode.removeChild(node); node.parentNode = this; this.children.push(node); node.reconnect(); }
      return node;
    }
    insertBefore(node, before) {
      const index = before ? this.children.indexOf(before) : this.children.length;
      node.parentNode = this;
      this.children.splice(index < 0 ? this.children.length : index, 0, node);
      node.reconnect();
      return node;
    }
    removeChild(node) { const i = this.children.indexOf(node); if (i >= 0) this.children.splice(i, 1); node.parentNode = null; return node; }
    remove() { this.parentNode && this.parentNode.removeChild(this); }
    reconnect() { this.isConnected = true; this.children.forEach(child => child.reconnect()); }
    // Clearing textContent must detach the children — otherwise an orphaned copy of the old tab strip still
    // answers every lookup and a re-render would appear to duplicate the rail.
    clearChildren() { this.children.forEach(child => { child.isConnected = false; child.parentNode = null; }); this.children = []; }
    focus() { dom.document.activeElement = this; }
    blur() { if (dom.document.activeElement === this) dom.document.activeElement = dom.body; }
    select() { this.selected = true; }
    click() { this.dispatch('click', {}); }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); }
    dispatch(type, event) {
      const target = this;
      let stopped = false;
      const full = Object.assign({
        type, target, currentTarget: this,
        preventDefault() { full.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
      }, event);
      // Bubbles: a handler registered on document or window sees the event unless something stopped it, which is
      // how the shell's Escape and teardown listeners are reached from a click inside the rail.
      for (let node = this; node; node = node.parentNode) {
        for (const fn of (node.listeners[type] || []).slice()) {
          full.currentTarget = node;
          fn.call(node, full);
          if (stopped) return full;
        }
      }
      for (const fn of (dom.windowListenersMap[type] || []).slice()) fn(full);
      return full;
    }
    descendants() { const out = []; const walk = node => { for (const child of node.children) { out.push(child); walk(child); } }; walk(this); return out; }
    querySelectorAll(selector) {
      // Descendant combinators matter here: the shell itself queries
      // '.HaituoPlatformFilters button[data-haituo-filter="whatsapp"]' and '.CaishengPlatformShell__rename input'.
      // A harness that only matched compound selectors would answer null where a browser answers a node, and the
      // suite would then be asserting against a DOM that does not exist.
      const groups = String(selector).split(',').map(part => part.trim().split(/\s+/u).filter(Boolean));
      const matchesChain = (node, chain) => {
        if (!matches(node, chain[chain.length - 1])) return false;
        let current = node.parentNode;
        for (let index = chain.length - 2; index >= 0; index -= 1) {
          let found = false;
          while (current) {
            if (matches(current, chain[index])) { found = true; current = current.parentNode; break; }
            current = current.parentNode;
          }
          if (!found) return false;
        }
        return true;
      };
      return this.descendants().filter(node => groups.some(chain => matchesChain(node, chain)));
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    closest(selector) {
      const chains = String(selector).split(',').map(part => part.trim().split(/\s+/u));
      let node = this;
      while (node) { if (chains.some(chain => matches(node, chain[chain.length - 1]))) return node; node = node.parentNode; }
      return null;
    }
    getBoundingClientRect() { return dom.rectFor(this); }
  }
  const RAIL = { x: 8, y: 8, width: 300, height: 88, left: 8, top: 8, right: 308, bottom: 96 };
  const FLAT = { x: 0, y: 0, width: 200, height: 40, left: 0, top: 0, right: 200, bottom: 40 };
  const rects = new Map();
  const documentElement = new Node('html');
  documentElement.isConnected = true;
  const head = new Node('head'); documentElement.appendChild(head);
  const body = new Node('body'); documentElement.appendChild(body);
  const dom = {
    Node,
    Style,
    body,
    head,
    documentElement,
    windowListenersMap: Object.create(null),
    document: {
      documentElement,
      head,
      body,
      activeElement: body,
      createElement: tag => new Node(tag),
      createTextNode: text => Object.assign(new Node('#text'), { _textContent: text }),
      getElementById: id => [documentElement, ...documentElement.descendants()].find(n => n.id === id) || null,
      querySelector: selector => documentElement.querySelector(selector),
      querySelectorAll: selector => documentElement.querySelectorAll(selector),
      addEventListener: (type, fn) => { (documentElement.listeners[type] = documentElement.listeners[type] || []).push(fn); },
      contains: node => { let current = node; while (current) { if (current === documentElement) return true; current = current.parentNode; } return false; },
      execCommand: () => true,
    },
    nodes: { documentElement, head, body },
    contentRectOwner: null,
    RAIL,
    rects: new Map(),
    setRect(node, rect) { rects.set(node, Object.assign({}, rect)); return node; },
    // The content slot keeps its dedicated owner flag (tests 6/9 measure the synced child window against it);
    // every other node is a small flat box unless a test pins a rectangle on it, so a rail that has to be
    // measured — the settings column's top — is asked for by name rather than assumed from a default.
    rectFor(node) { return rects.get(node) || (dom.contentRectOwner === node ? Object.assign({}, RECT) : Object.assign({}, FLAT)); },
  };
  return dom;
}

/* ------------------------------------------------------------- a page plus a recording fake main process */
function boot(options = {}) {
  const dom = makeDom();
  const calls = [];
  const routes = options.routes || {};
  const storage = Object.create(null);
  if (options.stored !== undefined) storage['caisheng.workspaces.v3'] = JSON.stringify(options.stored);
  if (options.last !== undefined) storage['caisheng.lastWorkspace'] = options.last;
  const frames = [];
  const timers = [];
  let intervalCount = 0;
  const observers = [];

  const pending = { token: 'tok-main-2f', contentsId: 7 };
  const Haituo = {
    token: pending.token,
    contentsId: pending.contentsId,
    policy: { refresh(config) { Haituo.policy.last = config; return 1; }, epoch: 0 },
    settings: {
      open() { Haituo.settings.opened = (Haituo.settings.opened || 0) + 1; dom.panel.hidden = false; return true; },
      close() { Haituo.settings.closed = (Haituo.settings.closed || 0) + 1; dom.panel.hidden = true; return true; },
    },
    call(name, payload) {
      calls.push({ name, payload });
      if (name === 'get-translation-config') return Promise.resolve({ ok: true, config: Object.assign({ brandBadgeText: 'SVIP' }, options.config) });
      if (Object.prototype.hasOwnProperty.call(routes, name)) {
        const value = routes[name];
        if (typeof value === 'function') return Promise.resolve(value(payload));
        return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
      }
      return Promise.resolve({ ok: true });
    },
  };

  const panel = dom.document.createElement('div');
  panel.setAttribute('id', 'haituo-settings-panel');
  panel.hidden = true;
  dom.panel = panel;
  dom.body.appendChild(panel);
  const app = dom.document.createElement('div');
  app.setAttribute('id', 'app-container');
  dom.body.appendChild(app);

  const windowListeners = Object.create(null);
  // A fixed uuid would mint two accounts with the same id, and every id-keyed assertion below — the unread sum,
  // the tab lookup, storage — would then be measuring a collision instead of the rail.
  let uuidIndex = 0;
  const nextUuid = () => {
    uuidIndex += 1;
    return '3f1b9c2a-4d5e-4f60-8a7b-1c2d3e4f5a' + (uuidIndex + 15).toString(16).padStart(2, '0').slice(-2);
  };
  const sandbox = {
    document: dom.document,
    navigator: { platform: options.platform || 'Win32', clipboard: { writeText: () => Promise.resolve() } },
    localStorage: {
      getItem: key => (key in storage ? storage[key] : null),
      setItem: (key, value) => { storage[key] = String(value); },
      removeItem: key => { delete storage[key]; },
    },
    crypto: { randomUUID: () => options.uuid || nextUuid() },
    setTimeout: fn => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    setInterval: () => { intervalCount += 1; return intervalCount; },
    clearInterval: () => {},
    requestAnimationFrame: fn => { frames.push(fn); return frames.length; },
    confirm: () => options.confirm !== false,
    alert: () => {},
    FileReader: function FileReader() {
      this.readAsDataURL = () => { this.result = 'data:image/png;base64,AAAA'; this.onload && this.onload(); };
    },
    MutationObserver: function MutationObserver(fn) {
      observers.push(fn);
      this.observe = () => {};
      this.disconnect = () => {};
    },
    ResizeObserver: function ResizeObserver(fn) { this.observe = () => { this.trigger = fn; }; this.disconnect = () => {}; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.Haituo = Haituo;
  sandbox.windowListenersMap = windowListeners;
  sandbox.addEventListener = (type, fn) => { (windowListeners[type] = windowListeners[type] || []).push(fn); };
  sandbox.innerWidth = 1600;
  sandbox.innerHeight = 1080;
  sandbox.__haituoDom = dom;

  const context = vm.createContext(sandbox);
  vm.runInContext(workbench.source({ profile: options.profile || 'signal-main', release: options.release || '1.7.5' }), context);

  const api = {
    dom,
    sandbox,
    Haituo,
    calls,
    storage,
    names: () => calls.map(call => call.name),
    payloadFor: name => { const found = calls.filter(call => call.name === name); return found.length ? found[found.length - 1].payload : undefined; },
    payloadsFor: name => calls.filter(call => call.name === name).map(call => call.payload),
    flush: async () => {
      for (let round = 0; round < 4; round += 1) await Promise.resolve();
      while (frames.length) frames.shift()();
      for (let round = 0; round < 4; round += 1) await Promise.resolve();
      while (timers.length) timers.shift()();
      for (let round = 0; round < 4; round += 1) await Promise.resolve();
    },
    tick: () => observers.slice(),
    close: () => { dom.documentElement.dispatch('keydown', { key: 'Escape' }); },
  };
  return api;
}

const shellOf = api => api.dom.document.querySelector('.CaishengPlatformShell');
const tabOf = (api, id) => api.dom.document.querySelector('button[data-caisheng-tab-workspace="' + id + '"]');
const guestOf = (api, id) => api.dom.document.querySelector('[data-caisheng-workspace="' + id + '"]');
// An array built inside the vm is that realm's Array, and assert.deepEqual (strict) compares prototypes, so a
// list crossing the seam reads as identical yet never equals a host literal. Re-home it before comparing.
const hostList = list => Array.prototype.slice.call(list || []);
// Same reason for objects: a payload the page script built belongs to the vm realm.
const plain = value => JSON.parse(JSON.stringify(value === undefined ? null : value));

/* ==================================================================================== the tests */
test('a child profile stays bare Signal, exactly as 1.6.9 rendered it', async () => {
  const api = boot({ profile: 'signal-9f2c1a' });
  await api.flush();
  assert.equal(shellOf(api), null, 'no rail inside a secondary account window');
  assert.equal(api.sandbox.Haituo.workbench, undefined, 'no shell seam to drive either');
  assert.equal(api.sandbox.__haituoWorkbench.child, true, 'but the seam still reports why, so a boot-info probe can say so');
  assert.deepEqual(api.names(), [], 'and a child profile never asks main to position a window it does not own');
});

test('the rail carries every name CI selects on and takes Signal’s root into its slot', async () => {
  const api = boot();
  await api.flush();
  const shell = shellOf(api);
  assert.ok(shell, '.CaishengPlatformShell is what scripts/native-attachments-check.cjs waits for');
  for (const selector of ['.CaishengPlatformShell__nav', '.CaishengPlatformShell__tabs', '.CaishengPlatformShell__content',
    '.CaishengPlatformShell__signal', '.CaishengPlatformShell__add', '.CaishengPlatformShell__refresh',
    '.CaishengPlatformShell__settingsButton', '.HaituoBrand', '.HaituoPlatformFilters']) {
    assert.ok(shell.querySelector(selector), selector + ' must exist: the suites click it by name');
  }
  assert.equal(shell.querySelector('.CaishengPlatformShell__nav').getAttribute('aria-label'), '财盛多账号工作台');
  const app = api.dom.document.getElementById('app-container');
  assert.equal(app.parentNode, shell.querySelector('.CaishengPlatformShell__signal'),
    '#app-container moves into the slot: haituo-layout.css hides and shows the account area through that nesting');
  assert.equal(shell.querySelectorAll('.CaishengPlatformShell__tabs button').length, 1, 'a fresh install has one tab: itself');
  assert.equal(tabOf(api, 'signal-main').getAttribute('aria-pressed'), 'true');
  assert.equal(api.calls.length > 0, true, 'the shell pulls the translation config on boot');
  assert.equal(api.payloadFor('get-translation-config'), null);
});

test('a damaged workspace list still yields exactly one Signal main account, first', async () => {
  const api = boot({
    stored: [
      { id: 'whatsapp-ok', platformId: 'whatsapp', label: '可用', createdAt: 5 },
      { id: 'telegram_bad id!', platformId: 'telegram', label: '空格和感叹号', createdAt: 6 },
      { id: 'whatsapp-nolabel', platformId: 'whatsapp', createdAt: 7 },
      { id: 'facebook-x', platformId: 'facebook', label: '不存在的平台', createdAt: 8 },
      { id: 'signal-badicon', platformId: 'signal', label: '图标不是图片', createdAt: 9, iconUrl: 'https://evil.test/a.png' },
      { id: 'signal-nocreated', platformId: 'signal', label: '没有时间戳' },
      null,
      'string',
    ],
  });
  await api.flush();
  const items = hostList(api.Haituo.workbench.items());
  assert.deepEqual(items.map(item => item.id), ['signal-main', 'whatsapp-ok'],
    'one valid row survives; a bad id, a blank label, an unknown platform, a non-image icon and a missing '
    + 'createdAt are all dropped, and the install account is repaired in at the front');
  assert.equal(items.filter(item => item.id === 'signal-main').length, 1, 'never twice, whatever storage said');
  assert.equal(tabOf(api, 'signal-badicon'), null, 'a rejected row never reaches the screen as a tab he cannot manage');
});

test('main is first even when storage listed it last, and caisheng.lastWorkspace decides the selection', async () => {
  const api = boot({
    stored: [
      { id: 'whatsapp-ok', platformId: 'whatsapp', label: '可用', createdAt: 5 },
      { id: 'signal-main', platformId: 'signal', label: 'Signal', createdAt: 0 },
      { id: 'telegram-1', platformId: 'telegram', label: 'TG', createdAt: 6 },
    ],
    last: 'telegram-1',
  });
  await api.flush();
  assert.deepEqual(hostList(api.Haituo.workbench.items()).map(item => item.id), ['signal-main', 'whatsapp-ok', 'telegram-1']);
  assert.equal(api.Haituo.workbench.state.selected, 'telegram-1', 'the account he left open comes back open');
  assert.equal(tabOf(api, 'telegram-1').getAttribute('aria-pressed'), 'true');
  assert.equal(shellOf(api).querySelector('.CaishengPlatformShell__content').getAttribute('data-haituo-native-account'), 'false',
    'a web account is selected, so the rail says the native chat is not what is showing');
});

test('a lastWorkspace that no longer exists falls back to the install account', async () => {
  const api = boot({ stored: [{ id: 'whatsapp-ok', platformId: 'whatsapp', label: '可用', createdAt: 5 }], last: 'whatsapp-gone' });
  await api.flush();
  assert.equal(api.Haituo.workbench.state.selected, 'signal-main', 'a deleted account must not leave the rail pointing at nothing');
});

test('switching to a Signal child launches it and syncs the rail’s content box', async () => {
  const api = boot({ routes: { 'launch-signal-profile': { ok: true, pid: 4242 } } });
  const shell = shellOf(api);
  shell.querySelector('.CaishengPlatformShell__content');
  api.dom.contentRectOwner = api.dom.document.querySelector('.CaishengPlatformShell__content');
  const id = api.Haituo.workbench.add('signal');
  await api.flush();
  assert.match(id, /^signal-[0-9a-f]{32}$/u, 'ids are minted in the shape haituo-child-routes.js PROFILE_ID accepts');
  const launch = api.payloadFor('launch-signal-profile');
  assert.deepEqual(plain(launch), { id }, 'the tab click asks main to start the profile, no invented arguments');
  const sync = api.payloadFor('sync-signal-profile');
  assert.deepEqual(plain(sync), { id, x: 0, y: 88, width: 1600, height: 900, keepVisible: true },
    'the child window is positioned at the content slot the rail just drew');
  assert.equal(tabOf(api, id).getAttribute('aria-pressed'), 'true');
  assert.equal(api.storage['caisheng.workspaces.v3'].includes(id), true, 'the account survives a restart');
  assert.equal(api.storage['caisheng.lastWorkspace'], id, 'and comes back selected');
});

test('a failed launch says so on screen instead of going quiet', async () => {
  const api = boot({ routes: { 'launch-signal-profile': { ok: false, error: '没有可用的 Signal 数据目录' } } });
  api.dom.contentRectOwner = api.dom.document.querySelector('.CaishengPlatformShell__content');
  api.Haituo.workbench.add('signal');
  await api.flush();
  const error = api.dom.document.querySelector('.CaishengPlatformShell__loadError');
  assert.ok(error, 'his rule: every manual entry point reports its outcome in words on the screen');
  assert.match(error.textContent, /启动失败/u);
  assert.match(error.textContent, /没有可用的 Signal 数据目录/u, 'the real reason travels, not a generic toast');
});

test('a web account is one embedded pane, opened with the child partition and the workspace tag', async () => {
  /* What changed and what did not. A <webview> guest is unreachable on this core — measured, not assumed: the tag
   * builds its shadow root and iframe, then never attaches, and the main process sees no will-attach-webview at
   * all, so every web account was a white rectangle. The account now lives in the same WebContentsView machinery a
   * Signal child uses. Everything that made a 1.6.9 guest *itself* — the persist:caisheng-<platform>-<id> partition
   * the login is stored in, the WhatsApp workspace tag the preload reads its account name from, one host per
   * account, only the selected one painted — is still required here, by these lines. */
  const api = boot();
  const whatsapp = api.Haituo.workbench.add('whatsapp');
  const telegram = api.Haituo.workbench.add('telegram');
  await api.flush();
  for (const [id, platform, url] of [[whatsapp, 'whatsapp', 'https://web.whatsapp.com/?lang=zh_CN&haituoWorkspace=' + whatsapp],
    [telegram, 'telegram', 'https://web.telegram.org/k/']]) {
    const slot = guestOf(api, id);
    assert.ok(slot, platform + ' accounts keep the slot in the account area, same class the layout sheet hides');
    assert.equal(slot.getAttribute('class'), 'CaishengPlatformShell__webview');
    const opened = api.payloadsFor('open-web-workspace').filter(payload => payload.id === id);
    assert.equal(opened.length, 1, id + ' is asked for exactly one pane however many renders the queue runs through');
    assert.equal(opened[0].partition, 'persist:caisheng-' + platform + '-' + id,
      'the partition the login lives in is unchanged by the move off <webview>');
    assert.ok(String(opened[0].url).startsWith(url.split('?')[0]), 'url is the platform start URL');
    if (platform === 'whatsapp') assert.equal(opened[0].url, url,
      '1.6.9 marked a WhatsApp guest by URL so the guest preload can name its account');
    else assert.equal(opened[0].url, url, 'Telegram keeps its own URL untouched');
    assert.equal(slot.getAttribute('data-haituo-active'), id === telegram ? 'true' : 'false',
      'only the selected account is visible; the layout file hides the rest');
    const positioned = api.payloadsFor('sync-web-workspace').filter(payload => payload.id === id);
    assert.ok(positioned.length, id + ' is put on the rail by geometry — a rectangle nobody positions is the bug this test exists for');
    assert.equal(typeof positioned[0].x, 'number');
    assert.equal(typeof positioned[0].height, 'number');
  }
  assert.equal(api.payloadsFor('sync-signal-profile').some(payload => payload.id === telegram), false,
    'a web account id is not a Signal profile id, so it never goes to the profile route');
  assert.equal(api.payloadsFor('close-web-workspace').length, 0, 'mounting the rail does not tear down the panes it just made');
});

test('web accounts are painted one at a time, and every one of them is painted', async () => {
  // 1.6.9's queue (slice lines 166-177): 3.5 s between guests and a 45 s settle window for the one that is
  // loading. The numbers exist so a few hundred WhatsApp logins do not all reach for the line at once, and the
  // property that matters is the second half of the title — the queue has to actually finish.
  const api = boot({
    stored: [
      { id: 'signal-main', platformId: 'signal', label: 'Signal', createdAt: 0 },
      { id: 'whatsapp-a', platformId: 'whatsapp', label: 'A', createdAt: 1 },
      { id: 'telegram-b', platformId: 'telegram', label: 'B', createdAt: 2 },
      { id: 'whatsapp-c', platformId: 'whatsapp', label: 'C', createdAt: 3 },
    ],
  });
  assert.equal(api.payloadsFor('open-web-workspace').length, 0,
    'the rail does not open three browsers the moment it mounts');
  await api.flush();
  const state = api.Haituo.workbench.state;
  for (const id of ['whatsapp-a', 'telegram-b', 'whatsapp-c']) {
    assert.ok(hostList(state.loaded).includes(id), id + ' is reached by the queue, not left unpainted forever');
    assert.ok(hostList(state.guestReady).includes(id), id + ' leaves the loading slot so the next one can start');
    assert.ok(guestOf(api, id), id + ' has its slot once loaded');
    assert.equal(api.payloadsFor('open-web-workspace').filter(payload => payload.id === id).length, 1,
      id + ' got exactly one pane from the queue');
  }
  assert.equal(hostList(state.loaded).length, 3, 'the install account is not in a queue it cannot use');
});

test('opening the rail starts the stored Signal profiles, and macOS only starts the visible one', async () => {
  const stored = [
    { id: 'signal-main', platformId: 'signal', label: 'Signal', createdAt: 0 },
    { id: 'signal-aaaa', platformId: 'signal', label: '一号', createdAt: 1 },
    { id: 'signal-bbbb', platformId: 'signal', label: '二号', createdAt: 2 },
  ];
  const windows = boot({ stored, last: 'signal-bbbb' });
  await windows.flush();
  const started = hostList(windows.payloadsFor('launch-signal-profile')).map(payload => payload.id).sort();
  assert.deepEqual(started, ['signal-aaaa', 'signal-bbbb'],
    '1.6.9 lines 135-140: every stored child is launched 250+350·n ms after the rail mounts');
  const mac = boot({ stored, last: 'signal-bbbb', platform: 'MacIntel' });
  await mac.flush();
  assert.deepEqual(hostList(mac.payloadsFor('launch-signal-profile')).map(payload => payload.id), ['signal-bbbb'],
    'on macOS only the selected profile starts, because parallel window spawning fights the app’s own ordering');
});

test('the settings gear opens the inline panel and takes 400 px off the account area', async () => {
  const api = boot();
  api.dom.contentRectOwner = api.dom.document.querySelector('.CaishengPlatformShell__content');
  const shell = shellOf(api);
  // A rail tall enough to hold a few tabs: the panel has to start under whatever height the rail actually has,
  // so the measurement, not a constant, is what this asserts.
  api.dom.setRect(shell.querySelector('.CaishengPlatformShell__nav'), api.dom.RAIL);
  shell.querySelector('.CaishengPlatformShell__settingsButton').click();
  await api.flush();
  assert.equal(api.Haituo.settings.opened, 1, 'the rail opens the panel node instead of building a second one');
  assert.equal(shell.getAttribute('data-haituo-settings-open'), 'true', 'haituo-layout.css shifts the slot by this marker');
  const sync = api.payloadFor('sync-signal-profile');
  assert.equal(sync.x, 400, 'the column is reserved on the left, where it stays on screen (fix204)');
  assert.equal(sync.width, 1200, 'and the child window gives up exactly the panel’s width');
  const panel = api.dom.document.getElementById('haituo-settings-panel');
  assert.equal(panel.style.getPropertyValue('left'), '12px');
  assert.equal(panel.style.priorityOf('left'), 'important', 'the layout file pins the column with !important, so the rail has to outrank it');
  assert.equal(panel.style.getPropertyValue('top'), '104px',
    'below the rail’s measured bottom (96) plus the 8 px gap, not at a fixed offset (fix204)');
  assert.equal(panel.style.getPropertyValue('max-height'), '960px', 'and capped to what the window still has');
  assert.equal(panel.style.getPropertyValue('right'), 'auto');

  shell.querySelector('.CaishengPlatformShell__settingsButton').click();
  await api.flush();
  assert.equal(api.Haituo.settings.closed, 1);
  assert.equal(shell.getAttribute('data-haituo-settings-open'), 'false');
  assert.equal(api.payloadFor('sync-signal-profile').x, 0, 'the chat gets its width back when the panel closes');
  assert.equal(api.payloadFor('sync-signal-profile').width, 1600);
});

test('a screenshot run tears the panel down and the rail gives the column back', async () => {
  const api = boot();
  const shell = shellOf(api);
  shell.querySelector('.CaishengPlatformShell__settingsButton').click();
  await api.flush();
  assert.equal(shell.getAttribute('data-haituo-settings-open'), 'true');
  // haituo-screenshot-routes.js CLOSE_SETTINGS_SCRIPT dispatches this event on the page.
  api.dom.documentElement.dispatch('haituo-close-settings', {});
  await api.flush();
  assert.equal(shell.getAttribute('data-haituo-settings-open'), 'false',
    'the reserved column must not survive a panel the page closed on its own');
  assert.equal(api.payloadFor('sync-signal-profile').x, 0);
});

test('unread counts reach the tab badge and the platform filter total', async () => {
  const api = boot();
  const whatsapp = api.Haituo.workbench.add('whatsapp');
  api.Haituo.workbench.add('whatsapp');
  await api.flush();
  api.Haituo.workbench.unread({ id: whatsapp, count: 3, stableZero: true });
  api.Haituo.workbench.unread({ id: 'signal-main', count: 1, stableZero: true });
  const badge = tabOf(api, whatsapp).querySelector('.CaishengPlatformShell__unread');
  assert.ok(badge, 'the badge lives on the tab, written directly so a count never waits for a re-render');
  assert.equal(badge.textContent, '3');
  const total = api.dom.document.querySelector('.HaituoPlatformFilters button[data-haituo-filter="whatsapp"] .HaituoPlatformFilters__badge');
  assert.ok(total, 'the WhatsApp filter carries the sum, as 1.6.9’s rail did');
  assert.equal(total.textContent, '3');
  api.Haituo.workbench.unread({ id: whatsapp, count: 120, stableZero: true });
  assert.equal(tabOf(api, whatsapp).querySelector('.CaishengPlatformShell__unread').textContent, '99+');
  api.Haituo.workbench.unread({ id: whatsapp, count: 0, stableZero: true });
  assert.equal(tabOf(api, whatsapp).querySelector('.CaishengPlatformShell__unread'), null, 'a stable zero clears the badge');
  assert.equal(api.sandbox.__haituoDirectUnreadCounts[whatsapp], undefined, 'the direct table 1.6.9 exposed keeps the same agreement');
});

test('清除缓存 presents the injection token, which is the only origin a bridge call has', async () => {
  // A rejecting route is what an unregistered route does in the page: haituo-bridge.js answers an unknown name
  // with an error, and the rail's own menu is the fallback that keeps a web account manageable.
  const api = boot({ routes: { 'show-account-menu': new Error('账号菜单路由未注册') } });
  const whatsapp = api.Haituo.workbench.add('whatsapp');
  await api.flush();
  // Reach the shipped code path through the rail’s own fallback menu, so the payload is the one that ships.
  tabOf(api, whatsapp).dispatch('contextmenu', { clientX: 20, clientY: 90 });
  await api.flush();
  const context = api.dom.document.querySelector('.CaishengPlatformShell__context');
  assert.ok(context, 'the native menu was unavailable, so the rail rendered its own');
  const clearButton = context.querySelectorAll('button').filter(node => node.textContent === '清除缓存')[0];
  assert.ok(clearButton, 'a web account offers 清除缓存, as 1.6.9’s menu did');
  clearButton.click();
  await api.flush();
  const payload = api.payloadFor('clear-workspace-data');
  assert.ok(payload, 'the click reached the route instead of throwing on the way');
  assert.equal(payload.partition, 'persist:caisheng-whatsapp-' + whatsapp);
  assert.equal(payload.haituoToken, api.Haituo.token,
    'guardClearOrigin needs a sender and a bridge call has none; haituo-web-routes.js resolves this token');
});

test('right button asks for the native menu and falls back to the rail’s own when it is unavailable', async () => {
  const api = boot({ routes: { 'show-account-menu': new Error('Menu.popup failed') } });
  const tab = tabOf(api, 'signal-main');
  tab.dispatch('contextmenu', { clientX: 300, clientY: 120 });
  await api.flush();
  assert.ok(api.names().includes('show-account-menu'), '1.6.9 opened a native menu, so the shortcut still works unfocused');
  const context = api.dom.document.querySelector('.CaishengPlatformShell__context');
  assert.ok(context, 'and the account is still manageable when the native path fails');
  const labels = context.querySelectorAll('button').map(node => node.textContent);
  assert.deepEqual(labels, ['编辑备注', '刷新账号', '上传图标', '打开账号', '删除账号'],
    'the fallback menu holds 1.6.9’s entries for a Signal account (no 清除缓存, which never applied to one)');
  assert.match(api.dom.document.querySelector('.CaishengPlatformShell__loadError').textContent, /账号菜单不可用/u);
});

test('renaming writes through storage and Escape leaves, without losing the account', async () => {
  // haituo-web-routes.js showTopMenu resolves the picked role as a string, so 'edit' is the shipped way the
  // rename editor is reached; the rail's own menu list is only the fallback tested above.
  const api = boot({ routes: { 'show-account-menu': 'edit' } });
  const whatsapp = api.Haituo.workbench.add('whatsapp');
  await api.flush();
  api.Haituo.workbench.select(whatsapp);
  tabOf(api, whatsapp).dispatch('contextmenu', { clientX: 20, clientY: 90 });
  await api.flush();
  const opened = api.dom.document.querySelector('.CaishengPlatformShell__context');
  assert.ok(opened, 'the native menu’s answer opened the rename row, which 1.6.9 rendered in the same slot');
  assert.equal(opened.querySelectorAll('button').filter(node => node.textContent === '删除账号').length, 0,
    'and it opened the editor only — no second menu of entries to click by mistake');
  const input = api.dom.document.querySelector('.CaishengPlatformShell__rename input');
  assert.ok(input, 'the rename row is the in-page half of 1.6.9’s menu');
  input.value = '客户 A';
  input.dispatch('input', { currentTarget: input });
  input.dispatch('keydown', { key: 'Enter' });
  await api.flush();
  assert.equal(JSON.parse(api.storage['caisheng.workspaces.v3']).find(entry => entry.id === whatsapp).label, '客户 A');
  assert.equal(tabOf(api, whatsapp).querySelector('.CaishengPlatformShell__tabLabel').textContent, '客户 A');
  assert.equal(api.dom.document.querySelector('.CaishengPlatformShell__context'), null, 'the menu closes on save');
});

test('deleting the install account keeps it in the list and asks Signal to unlink', async () => {
  const api = boot({ routes: { 'show-account-menu': 'delete' } });
  let unlinked = false;
  api.sandbox.window.Whisper = { events: { emit: name => { if (name === 'unlinkAndDisconnect') unlinked = true; } } };
  const main = tabOf(api, 'signal-main');
  main.dispatch('contextmenu', { clientX: 20, clientY: 90 });
  await api.flush();
  assert.equal(api.dom.document.querySelector('.CaishengPlatformShell__context'), null,
    'the native menu answered, so no second menu is drawn');
  assert.equal(unlinked, true, 'the label is 删除账号 for the install, and 1.6.9 answered that with Signal’s own unlink');
  assert.deepEqual(hostList(api.Haituo.workbench.items()).map(item => item.id), ['signal-main'],
    'but the row is never removed: a rail with no main account has nowhere to come back to');
});

test('the platform filter hides other platforms and follows selection', async () => {
  const api = boot();
  const whatsapp = api.Haituo.workbench.add('whatsapp');
  await api.flush();
  assert.equal(tabOf(api, whatsapp).getAttribute('aria-pressed'), 'true');
  const signalFilter = api.dom.document.querySelector('.HaituoPlatformFilters button[data-haituo-filter="signal"]');
  signalFilter.click();
  await api.flush();
  assert.equal(api.dom.document.querySelectorAll('.CaishengPlatformShell__tabs button').length, 1,
    'only Signal rows survive a Signal filter');
  assert.equal(tabOf(api, 'signal-main').getAttribute('aria-pressed'), 'true',
    'a filter that hides the selected account moves selection to that platform’s first account');
  assert.equal(api.payloadFor('sync-signal-profile').id, null, 'and lands back on the install’s own window');
  api.dom.document.querySelector('.HaituoPlatformFilters button[data-haituo-filter="all"]').click();
  await api.flush();
  assert.ok(tabOf(api, whatsapp), '全部 brings every account back');
});

test('the filter badge sums per platform and clamps at 99+', async () => {
  const api = boot();
  const first = api.Haituo.workbench.add('whatsapp');
  const second = api.Haituo.workbench.add('whatsapp');
  await api.flush();
  api.Haituo.workbench.unread({ id: first, count: 60, stableZero: true });
  api.Haituo.workbench.unread({ id: second, count: 60, stableZero: true });
  const badge = api.dom.document.querySelector('.HaituoPlatformFilters button[data-haituo-filter="whatsapp"] .HaituoPlatformFilters__badge');
  assert.equal(badge.textContent, '99+', 'two real counts must not read as a smaller number than they are');
});

test('a config push from the main process repaints the rail without a second listener', async () => {
  const api = boot();
  assert.equal(api.Haituo.policy.__haituoWorkbenchHooked, true,
    'the shell wrapped the renderer policy.refresh instead of asking the main process for its own channel');
  const pulled = api.calls.filter(call => call.name === 'get-translation-config').length;
  // Let boot's own pull land first: a push that arrives while the pull is in flight is answered by the pull,
  // which is the same race the page has, and the assertion below is about the push.
  await api.flush();
  api.Haituo.policy.refresh({ brandBadgeText: '旗舰版', darkTheme: false, whatsappEnabled: false });
  await api.flush();
  assert.equal(api.calls.filter(call => call.name === 'get-translation-config').length, pulled,
    'a push carries the config, so the rail must not answer it with another pull');
  assert.equal(api.Haituo.policy.last.brandBadgeText, '旗舰版', 'the renderer layer still gets its own refresh');
  assert.equal(api.dom.document.querySelector('.HaituoBrand strong em').textContent, '旗舰版');
  const shell = shellOf(api);
  assert.equal(shell.classList.contains('is-haituo-dark'), false, 'the theme class follows the saved switch');
  assert.equal(api.Haituo.workbench.add('whatsapp'), null,
    'a platform the config turned off stops offering new accounts');
  assert.equal(shell.querySelector('webview[data-caisheng-workspace]'), null);
});

test('the release badge shows the version this build reports, not 1.6.9’s stale literal', async () => {
  const api = boot({ release: '1.7.5' });
  await api.flush();
  assert.match(shellOf(api).querySelector('.HaituoBrand small').textContent, /当前版本 1\.7\.5/u);
  assert.equal(/1\.5\.0/.test(workbench.source({ profile: 'signal-main', release: '1.7.5' })), false,
    'scripts/version-model.test.cjs pins one release string across installer, badge and changelog');
});

test('the generated payload stays a payload: no loader, no process, no other product line', () => {
  const payload = workbench.source({ profile: 'signal-main', release: '1.7.5' });
  for (const forbidden of ['require(', 'module.exports', 'process.', '__dirname', 'ipcRenderer']) {
    assert.equal(payload.includes(forbidden), false, forbidden + ' cannot exist in the injected world');
  }
  // Assembled from character codes for the reason scripts/version-model.test.cjs gives: this file is one of the
  // files that scan reads, so spelling the brand here would fail the release gate on its own needle.
  const brand = new RegExp(String.fromCharCode(122, 111, 111, 109), 'iu');
  assert.equal(brand.test(payload), false, 'this line is 1.6.9 plus the Signal protocol upgrade; the other desktop line is a different release');
  assert.equal(payload.startsWith('(') && payload.endsWith(');'), true, 'one self-contained expression, concatenated after the panel source');
  assert.match(payload, /caisheng\.workspaces\.v3/u);
  assert.match(payload, /haituo-settings-panel/u, 'the rail positions the panel node haituo-settings-panel.js owns');
});

test('boot concatenates the shell last, so it can see policy and settings', () => {
  const fs = require('node:fs');
  const boot = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-boot.js'), 'utf8');
  const renderer = boot.indexOf('haituo-renderer.js');
  const identity = boot.indexOf('h.token=');
  const panel = boot.indexOf('panelSource');
  const shell = boot.indexOf('shellSource');
  assert.ok(renderer < identity && identity < panel && panel < shell,
    'renderer, then identity, then panel, then rail: the shell reads window.Haituo.policy and window.Haituo.settings');
  assert.ok(boot.includes('h.contentsId='), 'a page-side caller needs its own id to reload a guest');
  assert.match(boot, /prefs\.webviewTag = true/u, 'a <webview> only upgrades in a window that asked for webviewTag');
  assert.match(boot, /"haituo-workbench"/u, 'the rail is a required feature, so its absence is a build failure');
});

test('the web-routes origin seam accepts a token and still refuses a stranger', async () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-web-routes.js'), 'utf8');
  assert.match(source, /function originOf\(eventOrRequest, payload\)/u);
  assert.match(source, /guardClearOrigin\(originOf\(event, body\)\)/u, 'the clear route reads the bridge origin too');
  assert.match(source, /guardOrigin\(originOf\(event, body\)\)/u, 'so does the guest reload');
  assert.match(source, /contents\.__haituoInjected/u, 'and ownerOf only answers for a window this process injected');
  const bridge = require('../src/app/js/haituo-bridge.js');
  assert.equal(typeof bridge.issueToken, 'function');
  assert.equal(bridge.ownerOf('never-issued'), null, 'a guessed token is no identity');
});
