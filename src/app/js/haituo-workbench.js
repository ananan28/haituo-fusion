'use strict';
/*
Haituo's account workbench — the top rail he clicks to move between Signal, WhatsApp and Telegram accounts.

This is the surface the 1.6.9 renderer splice built inside Signal's own React tree (old-preload.js, component
`SCr` around byte 10296443, module init `DCr` at 10357904). That component is ~700 lines of
`useState`/`useEffect`/JSX which needs Signal's React, its providers (`HP`, `Y0e`, `uCr`) and the splice site
that handed it `signal: QSr` — the app inside the shell. None of that exists on the injection layer, where
bundles/** is publisher bytes and we only ever get `executeJavaScript` after the page has painted. So this file
rebuilds the same surface from the outside: createElement instead of JSX, one state object plus `render()`
instead of hooks, and `#app-container` moved into the shell's content slot instead of React wrapping the app.

The contract is not cosmetic — three CI suites select on these names:
  scripts/inprocess-native-check.cjs      button[data-caisheng-tab-workspace="<id>"] + aria-pressed, then the
                                          guest's innerWidth/innerHeight must equal the bounds we sync
  scripts/windows-multi-signal-check.cjs / scripts/macos-multi-signal-check.cjs
                                          the same tabs, plus .CaishengPlatformShell__settingsButton and the
                                          platform filter rail
  scripts/native-attachments-check.cjs    .CaishengPlatformShell must exist before it treats the page as installed
Everything below is named as 1.6.9 named it: `CaishengPlatformShell`, `__nav`, `__tabs`, `__content`,
`__signal`, `__webview`, `__picker`, `__context`, `__rename`, `__refresh`, `__add`, `__settingsButton`,
`HaituoBrand`, `HaituoPlatformFilters`, `HaituoHomePage`, and the storage keys `caisheng.workspaces.v3` /
`caisheng.lastWorkspace` / `caisheng.translation.settings.v1`.

What each 1.6.9 behaviour became:

| old-preload.js (SCr)                    | here                                   |
|-----------------------------------------|----------------------------------------|
| xCr() read + signal-main repair          | readItems()                            |
| A(id, offset, forceVisible)             | syncTo(id, offset, forceVisible)       |
| ResizeObserver + window resize effects  | observeSize()                          |
| L(platformId) add account               | addAccount()                           |
| R/ee/z/B/V rename, upload, clear, delete | renameAccount/pickIcon/clearCache/removeAccount |
| te(event, account) right button         | openAccountMenu()                      |
| ne(account) refresh                     | refreshAccount()                       |
| caishengOnUnreadCount + direct badge    | applyUnread()/bindGuest()              |
| 1.8 s guest sweep                       | scanGuests()                           |
| qLoaded/qReady queue (3.5 s / 45 s)     | schedulePump()/markReady()             |
| mount-time profile launch (250+350·n)   | launchStoredProfiles()                 |
| platform filter auto-select             | enforceFilter()                        |
| selection persistence                   | select() writes caisheng.lastWorkspace |

Four places deliberately do not copy 1.6.9 byte-for-byte, so each reads as a decision:

1. `当前版本` shows the release this build carries (1.7.5), not the literal `1.5.0` 1.6.9 shipped. The version
   model test pins one release string across installer, badge and changelog; a stale number inside the shell
   would be the one place the app contradicts itself.
2. `haituoHome` (海拓首页) keeps its state and every side effect — guests hidden, profile synced with id null —
   but nothing turns it on, because 1.6.9 never sets it either: `haituoSetHome(!0)` appears nowhere in its
   bytes and every call site passes false. Reproducing a dormant state machine is parity; inventing a home
   button would be a new feature, and this release is 1.6.9 plus a protocol upgrade.
3. The id validator is our own, `/^(signal|whatsapp|telegram)-[A-Za-z0-9_-]{1,64}$/u`. 1.6.9 called `n.U(id)`
   out of Signal's workspace-registry chunk — frozen publisher code whose body the extraction did not yield.
   The replacement is pinned by the two ids 1.6.9 itself minted (`signal-ci-inprocess`,
   `whatsapp-paint-fixture`) and by haituo-child-routes.js's `PROFILE_ID`, so ids written here are ids the
   child domain can actually launch. This is the one place the port asserts a shape instead of reading one.
4. The install account is pinned to the first tab. 1.6.9 rendered the stored order and its own writer always kept
   `signal-main` at index 0, so the two agree on every file 1.6.9 produced; the pin only changes behaviour for a
   hand-edited or downgraded list, where a rail whose first tab is a guest has no anchor to come back to.

Child profiles get no shell: 1.6.9 rendered `caishengIsChildProfile ? QSr : shell(app)`, i.e. a secondary
account is bare Signal. That is what the profile early return is for, and why haituo-boot.js hands `source()`
the same profile string it hands the renderer layer.
*/

const WORKSPACE_KEY = 'caisheng.workspaces.v3';
const LAST_WORKSPACE_KEY = 'caisheng.lastWorkspace';
const TRANSLATION_SETTINGS_KEY = 'caisheng.translation.settings.v1';

// ECr in old-preload.js:10357904 — the install's own Signal account, which storage can never lose.
const MAIN_ACCOUNT = Object.freeze({ id: 'signal-main', platformId: 'signal', label: 'Signal', createdAt: 0 });

// _Cr in old-preload.js:10293362, minus allowedHosts (the main process owns those in haituo-web-routes.js).
const PLATFORMS = Object.freeze({
  signal: Object.freeze({ id: 'signal', label: 'Signal', runtime: 'native', startUrl: '', icon: 'images/haituo-signal.svg' }),
  whatsapp: Object.freeze({
    id: 'whatsapp', label: 'WhatsApp', runtime: 'web', startUrl: 'https://web.whatsapp.com/?lang=zh_CN', icon: 'images/haituo-whatsapp.svg',
  }),
  telegram: Object.freeze({
    id: 'telegram', label: 'Telegram', runtime: 'web', startUrl: 'https://web.telegram.org/k/', icon: '',
  }),
});

// TCr in old-preload.js:10357904. haituo-web-routes.js rewrites the guests' outbound UA to this same string, so
// the two halves have to agree or the site sees a Chrome that does not exist.
const GUEST_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const WORKSPACE_ID = /^(signal|whatsapp|telegram)-[A-Za-z0-9_-]{1,64}$/u;

/* The column the inline settings panel occupies, measured the way 1.6.9 measured it (a 390 px panel inside a
 * 400 px reservation). haituo-layout.css clamps #haituo-settings-panel to 388 px + 12 px inset so the number
 * here and the number on screen are the same box, and both the CSS shift of the account slot and the width we
 * hand sync-signal-profile use it.
 */
const SETTINGS_COLUMN = 400;

/* haituo-layout.css is the 1.6.9 override sheet: it decorates a shell that already had structure. Under the
 * injection layer nothing supplies that structure — Signal's own CSS has never heard of these class names — so
 * the skeleton lives here and the split is one job per file: this one places, that one decorates. Both are
 * load-bearing; scripts/inprocess-native-check.cjs measures the guest against the content slot, and a shell
 * without position:fixed puts the rail under Signal's header instead of above it.
 */
const STRUCTURAL_CSS = [
  '.CaishengPlatformShell{position:fixed;inset:0;display:flex;flex-direction:column;z-index:2147483000}',
  '.CaishengPlatformShell__content{flex:1 1 auto;min-height:0;position:relative;overflow:hidden;box-sizing:border-box}',
  '.CaishengPlatformShell__signal{position:absolute;inset:0;display:flex;flex-direction:column;min-height:0}',
  '.CaishengPlatformShell__signal>#app-container{flex:1 1 auto;min-height:0;height:100%;display:flex;flex-direction:column;overflow:hidden}',
  '.CaishengPlatformShell__webview{position:absolute;inset:0;width:100%;height:100%;background:#fff;border:0}',
  // Rail-relative, never screen-relative: his window can be wider than his display (fix204), and an entry
  // point pinned to a screen edge ends up off it.
  '.CaishengPlatformShell__picker,.CaishengPlatformShell__context{position:fixed;z-index:2147483600;display:grid;gap:6px;box-sizing:border-box;'
    + 'padding:8px;border-radius:10px;background:var(--haituo-bg,#fff);color:var(--haituo-fg,#111);border:1px solid var(--haituo-edge,#ccc);min-width:180px}',
  '.CaishengPlatformShell__rename{display:flex;gap:6px;align-items:center}',
  '.CaishengPlatformShell__rename input{min-width:120px;background:var(--haituo-field,#fff);color:var(--haituo-fg,#111);border:1px solid var(--haituo-edge,#ccc)}',
  '.CaishengPlatformShell__unread{position:absolute;top:-6px;right:-6px;min-width:16px;height:16px;padding:0 4px;border-radius:999px;'
    + 'background:#ef4444;color:#fff;font:700 11px/16px Arial,sans-serif;text-align:center}',
  '.CaishengPlatformShell__tabs button{position:relative;display:inline-flex;align-items:center;gap:6px}',
  '.CaishengPlatformShell__tabs button[draggable=true]{cursor:pointer}',
  '.CaishengPlatformShell__icon{width:20px;height:20px;object-fit:contain;border-radius:5px}',
  '.CaishengPlatformShell__iconFallback{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;'
    + 'border-radius:5px;background:#2f7d55;color:#fff;font:700 11px/20px Arial,sans-serif}',
  '.CaishengPlatformShell__tabLabel{max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '#haituo-boot-badge{position:static!important;order:20;min-height:28px;padding:0 10px;border-radius:8px;font-size:12px}',
  '.CaishengPlatformShell__loadError{position:absolute;left:8px;right:8px;top:8px;padding:10px;border-radius:8px;font-size:13px;'
    + 'background:#b42318;color:#fff;z-index:2147483400}',
  '.CaishengPlatformShell__context button.is-danger{color:#fff;background:#b42318;border:0}',
].join('\n');

function bundleFor(options) {
  const opts = options || {};
  return {
    workspaceKey: WORKSPACE_KEY,
    lastWorkspaceKey: LAST_WORKSPACE_KEY,
    translationSettingsKey: TRANSLATION_SETTINGS_KEY,
    mainAccount: MAIN_ACCOUNT,
    platforms: PLATFORMS,
    userAgent: GUEST_USER_AGENT,
    settingsColumn: SETTINGS_COLUMN,
    workspaceId: WORKSPACE_ID.source,
    workspaceIdFlags: WORKSPACE_ID.flags,
    release: String(opts.release || ''),
    css: STRUCTURAL_CSS,
  };
}

/* ------------------------------------------------------------------ the injected page script
 * A function value rather than a template, so `source()` composes the payload the same way
 * js/haituo-renderer.js does — no marker replacement, and one argument list to read. Everything the script
 * needs arrives as `bundle`, because the injected world has no require(). Written for plain DOM so
 * scripts/workbench.test.cjs can run this exact source under node's vm.
 */
const PAGE_FUNCTION = function (profile, bundle) {
  // 1.6.9: `caishengIsChildProfile ? QSr : shell(app)` — a secondary account is bare Signal.
  if (profile !== 'signal-main') {
    window.__haituoWorkbench = { child: true, sync() {}, render() {} };
    return;
  }
  if (window.__haituoWorkbench && window.__haituoWorkbench.root) {
    window.__haituoWorkbench.sync();
    return;
  }

  const KEY = bundle.workspaceKey;
  const LAST = bundle.lastWorkspaceKey;
  const MAIN = bundle.mainAccount;
  const PLATFORMS = bundle.platforms;
  const UA = bundle.userAgent;
  const COLUMN = bundle.settingsColumn;
  const ID = new RegExp(bundle.workspaceId, bundle.workspaceIdFlags);

  const Haituo = window.Haituo || (window.Haituo = {});
  function call(name, payload) {
    if (typeof Haituo.call !== 'function') return Promise.reject(new Error('海拓注入层尚未就绪'));
    return Haituo.call(name, payload === undefined ? null : payload);
  }
  // haituo-bridge.js signs every injected window with a token; a route that clears data or reloads a guest
  // needs it, because a bridge request carries no IpcRendererEvent and the guard has nothing else to read.
  function signed(payload, extra) {
    const body = Object.assign({}, extra || {});
    if (payload !== undefined) body.contentsId = payload;
    body.haituoToken = Haituo.token || '';
    return body;
  }
  function callQuietly(name, payload) {
    return call(name, payload).catch(error => ({ ok: false, error: String((error && error.message) || error) }));
  }
  function report(message) {
    const line = String(message || '').slice(0, 200);
    if (!line) return;
    if (state.errors.indexOf(line) >= 0) return;
    state.errors.unshift(line);
    state.errors.length = Math.min(state.errors.length, 5);
    paintLoadError();
  }

  const state = {
    items: [],
    selected: MAIN.id,
    filter: 'all',
    home: false,
    addOpen: false,
    settingsOpen: false,
    context: null,
    renameId: null,
    renameValue: '',
    uploadFor: null,
    counts: {},
    loaded: [],
    guestReady: [],
    // A web account is a pane in main now, so the shell keeps the two things it can no longer read off a node:
    // the contents id main gave back when it built the pane, and the newest unread report that pane filed.
    paneContents: {},
    paneAsked: {},
    paneSeen: {},
    paneReports: {},
    config: {},
    errors: [],
    ready: false,
  };

  /* ---------------------------------------------------------------- storage (xCr at old 10294637) */
  function validId(id) {
    return typeof id === 'string' && id !== MAIN.id && ID.test(id);
  }
  function readItems() {
    let stored = null;
    try {
      stored = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    } catch {
      return [Object.assign({}, MAIN)];
    }
    if (!Array.isArray(stored)) return [Object.assign({}, MAIN)];
    const items = [];
    for (const raw of stored) {
      if (raw && raw.id === MAIN.id) continue;
      if (!raw || typeof raw !== 'object') continue;
      if (!validId(raw.id)) continue;
      if (raw.platformId !== 'signal' && raw.platformId !== 'whatsapp' && raw.platformId !== 'telegram') continue;
      if (typeof raw.label !== 'string' || !raw.label.trim()) continue;
      if (typeof raw.createdAt !== 'number') continue;
      if (raw.iconUrl !== undefined && (typeof raw.iconUrl !== 'string' || raw.iconUrl.indexOf('data:image/') !== 0)) continue;
      items.push(raw);
    }
    // Exactly one install account, always in the first slot. 1.6.9's own writer only ever produced a list that
    // began with it, so the pin is invisible on real storage; it matters for a hand-edited or downgraded file,
    // where losing the anchor tab would leave the rail with no account to come back to.
    items.unshift(Object.assign({}, MAIN));
    return items;
  }
  function writeItems(next) {
    state.items = next;
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch (error) {
      report('账号列表保存失败：' + ((error && error.message) || error));
    }
  }
  function readLast() {
    let last = null;
    try {
      last = localStorage.getItem(LAST);
    } catch {
      return MAIN.id;
    }
    return last && state.items.some(item => item.id === last) ? last : MAIN.id;
  }
  function itemOf(id) {
    return state.items.find(item => item.id === id) || null;
  }
  function partitionOf(item) {
    return 'persist:caisheng-' + item.platformId + '-' + item.id;
  }
  // 1.6.9 asked its auth context (hCr at old 10291700 — a local user whose three platform flags are all true).
  // The injection layer has no auth context, so true is the default and a saved config that says otherwise wins.
  function platformEnabled(platformId) {
    return state.config[platformId + 'Enabled'] !== false;
  }
  function visibleItems() {
    return state.items.filter(item => platformEnabled(item.platformId) && (state.filter === 'all' || item.platformId === state.filter));
  }
  function guestKind(item) {
    return item && (item.platformId === 'whatsapp' || item.platformId === 'telegram');
  }

  /* ------------------------------------------------------------------------ tiny DOM helpers */
  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(key => {
      const value = attrs[key];
      if (key === 'text') node.textContent = String(value);
      else if (key === 'hidden') node.hidden = !!value;
      else if (key === 'disabled') node.disabled = !!value;
      else if (key.indexOf('on') === 0 && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, String(value));
    });
    (children || []).forEach(child => child && node.appendChild(child));
    return node;
  }
  function styleOnce() {
    if (document.getElementById('haituo-workbench-style')) return;
    const style = el('style', { id: 'haituo-workbench-style' });
    style.textContent = bundle.css;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ------------------------------------------------------------------- the one geometry seam
   * syncTo is 1.6.9's A(). The native account windows are positioned by the main process, and this payload is
   * the only thing that tells it where the account area is. `offset` reserves the inline settings column — the
   * same 400 px 1.6.9 reserved, but on the left rather than the right, because the panel is anchored left here:
   * pinned to the window's right edge it lands off screen whenever the window is wider than the display
   * (fix204). `forceVisible` keeps a guest painted through the transitions where the rail's own state has not
   * settled yet (add, open, brand click, menu dismiss).
   */
  /* An embedded pane is native and always paints above this document, so no z-index reaches it: an open overlay
   * that shares the account rectangle has to have the pane taken off the rail for as long as it is up. The test is
   * geometric rather than a list of panels, because the settings column reserves part of the same rectangle and a
   * menu that is wide enough to clear it on a big window can sit on top of it on a small one.
   */
  function overlayCoversAccount(column) {
    if (!content || !content.getBoundingClientRect) return false;
    const box = content.getBoundingClientRect();
    const left = (box.x || 0) + Math.max(0, Number(column) || 0);
    const right = (box.x || 0) + (box.width || 0);
    const bottom = (box.y || 0) + (box.height || 0);
    if (right - left <= 0 || bottom - (box.y || 0) <= 0) return false;
    const lists = document.querySelectorAll('.CaishengPlatformShell__picker,.CaishengPlatformShell__context,#haituo-settings-panel');
    for (let i = 0; i < lists.length; i++) {
      const node = lists[i];
      if (node.hidden) continue;
      const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
      if (!rect || !rect.width || !rect.height) continue;
      if (rect.left < right && left < rect.right && rect.top < bottom && (box.y || 0) < rect.bottom) return true;
    }
    return false;
  }
  function syncTo(id, offset, forceVisible) {
    if (!content) return;
    const targetId = id === undefined ? state.selected : id;
    const item = itemOf(targetId);
    const rect = content.getBoundingClientRect ? content.getBoundingClientRect() : {};
    const column = Math.max(0, Number(offset) || 0);
    const overlayOpen = (Boolean(state.context || state.renameId || state.addOpen) || overlayCoversAccount(column)) && !forceVisible;
    const wanted = !overlayOpen && (forceVisible || !state.home)
      && item && item.id !== MAIN.id ? item.id : null;
    // A web account is a pane the same way a Signal child is, but it opens itself and its id is not a profile id,
    // so it goes to its own route; both routes end in the same geometry authority in main.
    const webPane = wanted !== null && guestKind(item);
    const frame = {
      id: wanted,
      x: (rect.x || 0) + column,
      y: rect.y || 0,
      width: Math.max(0, (rect.width || 0) - column),
      height: rect.height || 0,
      keepVisible: !!forceVisible,
    };
    // Only the web route is told what to open: caisheng:sync-signal-profile's payload stays exactly what a
    // Signal child has always received.
    if (webPane) {
      frame.url = startUrlFor(item);
      frame.partition = partitionOf(item);
    }
    callQuietly(webPane ? 'sync-web-workspace' : 'sync-signal-profile', frame).then(result => {
      result && result.ok === false && result.error && report('账号窗口定位失败：' + result.error);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-caisheng-workspace]'), node => {
      const active = (forceVisible || !state.home) && node.getAttribute('data-caisheng-workspace') === targetId;
      node.setAttribute('data-haituo-active', active ? 'true' : 'false');
      node.style.visibility = active && !overlayOpen ? 'visible' : 'hidden';
      node.style.pointerEvents = active && !overlayOpen ? 'auto' : 'none';
    });
    if (!signalSlot) return;
    const showNative = !state.home && targetId === MAIN.id && !overlayOpen;
    signalSlot.style.visibility = showNative ? 'visible' : 'hidden';
    signalSlot.style.pointerEvents = showNative ? 'auto' : 'none';
    signalSlot.style.zIndex = showNative ? '2' : '0';
  }
  function sync(offset, forceVisible) {
    syncTo(state.selected, offset, forceVisible);
  }
  // 1.6.9 re-ran A() with the panel's width whenever the inline settings column opened or closed.
  function syncWithOffset(forceVisible) {
    sync(state.settingsOpen ? COLUMN : 0, forceVisible === undefined ? !state.home : forceVisible);
  }

  /* ------------------------------------------------------------------------ guests (webview)
   * 1.6.9 never painted every webview at once. Two numbers from the old bundle (slice lines 166-177, the effect
   * whose deps are [accounts, filter, loaded, ready]) carry the whole policy: a guest that is loading is given
   * 45 s to settle before the next one starts, and when nothing is loading the next account is added 3.5 s
   * apart. With a few hundred WhatsApp logins that is the difference between a usable start and saturating the
   * line, and the countdown restarting on any list change is why adding an account does not jump the queue.
   */
  const LOAD_STAGGER = 3500;
  const READY_GRACE = 45000;
  let pumpTimer = null;
  let readyTimer = null;
  function markReady(id) {
    if (state.guestReady.indexOf(id) >= 0) return;
    state.guestReady.push(id);
    schedulePump();
  }
  function schedulePump() {
    clearTimeout(pumpTimer);
    clearTimeout(readyTimer);
    pumpTimer = readyTimer = null;
    const guests = visibleItems().filter(item => guestKind(item) && PLATFORMS[item.platformId].startUrl);
    const loading = guests.filter(item => state.loaded.indexOf(item.id) >= 0 && state.guestReady.indexOf(item.id) < 0)[0];
    if (loading) {
      readyTimer = setTimeout(() => markReady(loading.id), READY_GRACE);
      return;
    }
    const next = guests.filter(item => state.loaded.indexOf(item.id) < 0)[0];
    if (!next) return;
    pumpTimer = setTimeout(() => markLoaded(next.id), LOAD_STAGGER);
  }
  /* A placeholder rectangle has no events to bind, which is the whole point of the rewrite: the account lives in
   * main as a pane, and the two facts the shell used to read off the tag (its contents id and its unread reports)
   * come back from the routes instead. `open` is idempotent in main, so the stagger pump can call it for every
   * loaded account without building a second renderer for one an earlier pass already started.
   */
  function openPane(item) {
    const id = item.id;
    if (state.paneContents[id] || state.paneAsked[id]) return Promise.resolve({ ok: true, contentsId: state.paneContents[id] || 0 });
    state.paneAsked[id] = true;
    return callQuietly('open-web-workspace', { id, url: startUrlFor(item), partition: partitionOf(item) }).then(result => {
      if (!result || result.ok === false) {
        delete state.paneAsked[id];
        report(item.label + ' 打开失败：' + ((result && result.error) || '主进程未响应'));
        return result;
      }
      state.paneContents[id] = Number(result.contentsId) || 0;
      // The pump's contract was dom-ready → markReady. A pane that answers with a contents id is already loading,
      // and the sweep below promotes it once the document is there, so the queue never waits out the 45 s grace.
      result.reused !== true && markReady(id);
      return result;
    }, error => {
      delete state.paneAsked[id];
      report(item.label + ' 打开失败：' + ((error && error.message) || error));
      return null;
    });
  }
  function closePane(id) {
    delete state.paneContents[id];
    delete state.paneAsked[id];
    delete state.paneSeen[id];
    delete state.paneReports[id];
    callQuietly('close-web-workspace', { id });
  }
  function markLoaded(id) {
    if (state.loaded.indexOf(id) >= 0) return;
    state.loaded.unshift(id);
    render();
  }
  function forgetGuest(id) {
    state.loaded = state.loaded.filter(entry => entry !== id);
    state.guestReady = state.guestReady.filter(entry => entry !== id);
    delete state.counts[id];
  }
  function applyUnread(payload) {
    const id = String((payload && payload.id) || '');
    if (!id) return;
    const raw = Number(payload && payload.count);
    const count = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
    // 1.6.9 only wrote a zero when the source said the zero was stable, so a transient read cannot erase a badge.
    if (count > 0 || (payload && (payload.stableZero || payload.count === 0))) state.counts[id] = count;
    const direct = window.__haituoDirectUnreadCounts || (window.__haituoDirectUnreadCounts = {});
    count > 0 ? (direct[id] = count) : delete direct[id];
    const tab = document.querySelector('button[data-caisheng-tab-workspace="' + id + '"]');
    if (tab) {
      let badge = tab.querySelector('.CaishengPlatformShell__unread');
      if (count > 0) {
        if (!badge) {
          badge = el('span', { class: 'CaishengPlatformShell__unread' });
          tab.appendChild(badge);
        }
        badge.textContent = count > 99 ? '99+' : String(count);
      } else if (badge) {
        badge.remove();
      }
    }
    renderFilterBadges();
  }
  // Only the three filter badges need repainting; a full render() would rebuild every tab mid-drag.
  function renderFilterBadges() {
    if (!filtersBox) return;
    ['signal', 'whatsapp', 'telegram'].forEach(platformId => {
      const box = filtersBox.querySelector('button[data-haituo-filter="' + platformId + '"]');
      if (!box) return;
      const total = filterCount(platformId);
      let badge = box.querySelector('.HaituoPlatformFilters__badge');
      if (total > 0) {
        if (!badge) {
          badge = el('span', { class: 'HaituoPlatformFilters__badge' });
          box.appendChild(badge);
        }
        badge.textContent = total > 99 ? '99+' : String(total);
      } else badge && badge.remove();
    });
  }
  // old 1.6.9's 1.8 s sweep, now against the pane list main owns. Two badge sources, same precedence as the old
  // tag: the pane's preload files an authoritative report (with the stable-zero and increased flags the badge
  // logic needs) and the sweep carries it out; a pane that has nothing filed is read out of its own DOM.
  function scanGuests() {
    callQuietly('scan-web-workspaces', null).then(result => {
      const panes = (result && result.panes) || [];
      const alive = {};
      panes.forEach(pane => {
        const id = String((pane && pane.id) || '');
        const item = itemOf(id);
        if (!guestKind(item)) return;
        alive[id] = true;
        state.paneContents[id] = Number(pane.contentsId) || state.paneContents[id] || 0;
        if (pane.state === 'ready' && !state.paneSeen[id]) {
          state.paneSeen[id] = true;
          markReady(id);
        }
        const filed = pane.unread;
        if (filed && Number(filed.at) > Number(state.paneReports[id] || 0)) {
          state.paneReports[id] = Number(filed.at);
          applyUnread({ id, count: filed.count, increased: filed.increased, stableZero: filed.stableZero, archivedExcluded: filed.archivedExcluded });
          return;
        }
        !filed && Number(pane.contentsId) > 0 && call('get-web-unread-count', pane.contentsId).then(value => {
          const count = Number(value && value.result !== undefined ? value.result : value);
          Number.isFinite(count) && applyUnread({ id, count: Math.max(0, Math.floor(count)), stableZero: true });
        }).catch(() => {});
      });
      Object.keys(state.paneContents).forEach(id => { alive[id] || delete state.paneContents[id]; });
    }).catch(() => {});
  }

  /* ----------------------------------------------------------------------- state transitions */
  function select(id, options) {
    if (!itemOf(id)) return;
    state.selected = id;
    state.home = false;
    try {
      localStorage.setItem(LAST, id);
    } catch {}
    render();
    syncTo(id, state.settingsOpen ? COLUMN : 0, !!(options && options.forceVisible));
  }
  function focusGuest(item) {
    // The pane is the account: focus is a request to main, which only raises it while it is actually on the rail.
    callQuietly('focus-web-workspace', { id: item.id });
  }
  function openAccount(item) {
    state.home = false;
    if (typeof window.__haituoHideSignalTranslation === 'function') {
      try {
        window.__haituoHideSignalTranslation();
      } catch {}
    }
    guestKind(item) && markLoaded(item.id);
    if (item.platformId === 'signal' && item.id !== MAIN.id) {
      callQuietly('launch-signal-profile', { id: item.id }).then(result => {
        result && result.ok === false && result.error && report(item.label + ' 启动失败：' + result.error);
      });
      select(item.id, { forceVisible: true });
      return;
    }
    select(item.id, { forceVisible: true });
    focusGuest(item);
  }
  /* 1.6.9 lines 131-140: the rail opening is what starts his accounts. On Windows and Linux every stored child
   * profile is launched, 250 + 350·n ms apart, so a desk with 200 Signal logins comes up without a click each;
   * on macOS only the selected one is started, because spawning windows in parallel there fights the app's own
   * window ordering. A fresh install has no children, so this is quiet until he adds some.
   */
  function launchStoredProfiles() {
    const children = state.items.filter(item => item.platformId === 'signal' && item.id !== MAIN.id);
    if (!children.length) return;
    if (typeof navigator !== 'undefined' && String(navigator.platform || '') === 'MacIntel') {
      const selected = children.filter(item => item.id === state.selected)[0];
      selected && callQuietly('launch-signal-profile', { id: selected.id });
      return;
    }
    children.forEach((item, index) => setTimeout(() => {
      callQuietly('launch-signal-profile', { id: item.id }).then(result => {
        result && result.ok === false && report(item.label + ' 启动失败：' + (result.error || '未知原因'));
      });
    }, 250 + 350 * index));
  }
  function addAccount(platformId) {
    if (!PLATFORMS[platformId] || !platformEnabled(platformId)) return null;
    state.home = false;
    state.addOpen = false;
    const id = platformId + '-' + newIdSuffix();
    const taken = state.items.filter(item => item.platformId === platformId).length + 1;
    writeItems(state.items.concat([{ id, platformId, label: PLATFORMS[platformId].label + ' ' + taken, createdAt: Date.now() }]));
    // 1.6.9 line 94: a web account he just created is pushed to the front of the loaded list rather than waiting
    // for the 3.5 s queue, because the rail has already selected it and a selected-but-unpainted account is a
    // blank content slot. A Signal child is launched instead, and a launch that fails has to say so here: this
    // button is a manual entry point, and going quiet on him is the failure this release exists to remove.
    const item = itemOf(id);
    guestKind(item) && markLoaded(id);
    select(id, { forceVisible: true });
    platformId === 'signal' && callQuietly('launch-signal-profile', { id }).then(result => {
      result && result.ok === false && report(PLATFORMS[platformId].label + ' ' + taken + ' 启动失败：' + (result.error || '未知原因'));
    });
    render();
    return id;
  }
  function newIdSuffix() {
    try {
      return String(crypto.randomUUID()).replaceAll('-', '');
    } catch {
      return Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    }
  }
  function patchItem(id, patch) {
    writeItems(state.items.map(item => (item.id === id ? Object.assign({}, item, patch) : item)));
    render();
  }
  function renameAccount(item, label) {
    const next = String(label || '').trim().slice(0, 40);
    if (!next) {
      report('备注不能为空');
      return false;
    }
    // Clear the editor before writing: patchItem() is what re-renders, so closing afterwards would leave the row
    // on screen over a saved label and he would keep typing into a rename box that already committed.
    state.context = null;
    state.renameId = null;
    patchItem(item.id, { label: next });
    return true;
  }
  function removeAccount(item) {
    if (!window.confirm('删除 ' + item.label + '？')) return;
    if (item.id === MAIN.id) {
      state.context = null;
      state.renameId = null;
      render();
      // 1.6.9 asked Signal's own event bus to unlink the install. Whisper is publisher API, so the lookup is
      // defensive: the menu still closes and says why if Signal is not shaped that way.
      try {
        if (window.Whisper && window.Whisper.events) window.Whisper.events.emit('unlinkAndDisconnect');
        else report('Signal 未提供注销入口，请在 Signal 设置里注销本账号');
      } catch (error) {
        report('注销失败：' + ((error && error.message) || error));
      }
      return;
    }
    writeItems(state.items.filter(entry => entry.id !== item.id));
    forgetGuest(item.id);
    item.platformId === 'signal' && callQuietly('stop-signal-profile', { id: item.id });
    if (state.selected === item.id) state.selected = MAIN.id;
    state.context = null;
    state.renameId = null;
    render();
    sync();
  }
  function clearCache(item) {
    if (item.platformId === 'signal') return;
    if (!window.confirm('清除 ' + item.label + ' 的登录状态和缓存？')) return;
    state.context = null;
    state.renameId = null;
    render();
    call('clear-workspace-data', { partition: partitionOf(item), haituoToken: Haituo.token || '' }).then(result => {
      result && result.ok === false ? report('清除缓存失败：' + (result.error || '未知原因')) : window.alert(item.label + ' 的缓存已清除，请刷新账号重新登录');
      // A cleared partition is a logged-out guest: 1.6.9 dropped it from loaded so the tag is destroyed and the
      // queue can bring it back fresh, and the badge is cleared by the route's own zero rather than silently.
      state.loaded = state.loaded.filter(entry => entry !== item.id);
      state.guestReady = state.guestReady.filter(entry => entry !== item.id);
      render();
    }).catch(error => report('清除缓存失败：' + ((error && error.message) || error)));
  }
  function guestReloadFallback(node, item)
  {
    let contentsId = 0;
    try {
      contentsId = Number(node.getWebContentsId && node.getWebContentsId());
    } catch {
      contentsId = 0;
    }
    // A placeholder has no webContents of its own; the id main handed back when it built the pane is the handle.
    !contentsId && (contentsId = Number(state.paneContents[item.id] || 0));
    if (Number.isFinite(contentsId) && contentsId > 0) {
      return callQuietly('reload-web-contents', signed(contentsId)).then(result => {
        result && result.ok === false && reloadInPage(node, item);
        return result;
      });
    }
    reloadInPage(node, item);
    return Promise.resolve({ ok: true });
  }
  function reloadInPage(node, item) {
    try {
      if (typeof node.reload === 'function') node.reload();
      else if (node.src && typeof node.loadURL === 'function') node.loadURL(node.src);
      // Nothing in the page can drive a pane, so the last resort is to ask main to rebuild it from the same
      // partition: the account comes back rather than staying on a rectangle nobody is looking at.
      else if (item) callQuietly('open-web-workspace', { id: item.id, url: startUrlFor(item), partition: partitionOf(item) });
    } catch {}
  }
  function refreshAccount(item) {
    state.context = null;
    state.renameId = null;
    render();
    if (item.id === MAIN.id) {
      syncTo(MAIN.id, 0, true);
      callQuietly('refresh-signal-profile', { id: MAIN.id });
      requestAnimationFrame(() => syncTo(MAIN.id, 0, true));
      return;
    }
    if (item.platformId === 'signal') {
      syncTo(item.id, 0, true);
      select(item.id, { forceVisible: true });
      call('refresh-signal-profile', { id: item.id }).then(result => {
        (result && result.ok === false) && callQuietly('launch-signal-profile', { id: item.id });
      }).catch(() => callQuietly('launch-signal-profile', { id: item.id }));
      return;
    }
    // A guest that has never finished loading has nothing to reload; render() creates the tag, then retry.
    if (state.loaded.indexOf(item.id) < 0) {
      markLoaded(item.id);
      setTimeout(() => refreshAccount(item), 120);
      return;
    }
    const guest = document.querySelector('[data-caisheng-workspace="' + item.id + '"]');
    if (!guest) return;
    call('reload-web-workspace', item.id).then(result => (result && result.ok !== false ? result : guestReloadFallback(guest, item)))
      .catch(() => {
        reloadInPage(guest);
        return { ok: false, error: '主进程未响应，已在页面内重载' };
      }).then(result => {
        result && result.ok === false && result.error && report(item.label + ' 刷新失败：' + result.error);
      });
  }
  /* The 账号管理 menu is native in 1.6.9 (caishengShowAccountMenu → Menu.popup), and the DOM __context block is
   * only the rename editor. Keeping that split means the shortcuts keep working when the window loses focus and
   * the rail never has to reimplement Menu roles — but it also means a build without the route gets a visible
   * complaint rather than silence, which is what the catch below is for.
   */
  function openAccountMenu(event, item) {
    event.preventDefault();
    event.stopPropagation();
    state.addOpen = false;
    sync(0, true);
    call('show-account-menu', { id: item.id, label: item.label, platformId: item.platformId }).then(picked => {
      const value = picked && picked.result !== undefined ? picked.result : picked;
      if (value === 'edit') openRename(item);
      else if (value === 'refresh') refreshAccount(item);
      else if (value === 'upload') pickIcon(item.id);
      else if (value === 'open') {
        item.platformId === 'signal' && item.id !== MAIN.id && callQuietly('launch-signal-profile', { id: item.id });
        select(item.id, { forceVisible: true });
      } else if (value === 'delete') removeAccount(item);
      else requestAnimationFrame(() => sync(0, true));
      return null;
    }).catch(error => {
      // The in-page menu is the fallback rail: same seven entries, so the account stays manageable.
      report('账号菜单不可用：' + ((error && error.message) || error));
      state.context = { id: item.id, x: Math.max(8, Number(event.clientX || 8) - 8), y: Math.max(58, Number(event.clientY || 58) - 8) };
      render();
    });
  }
  function openRename(item) {
    const box = rail && rail.getBoundingClientRect ? rail.getBoundingClientRect() : { left: 8, bottom: 96 };
    state.context = {
      id: item.id,
      x: Math.max(8, Math.min(Math.max(8, window.innerWidth - 260), (box.left || 0) + 8)),
      y: Math.max(58, (box.bottom || 96) + 6),
    };
    state.renameId = item.id;
    state.renameValue = item.label;
    render();
    focusRename();
  }
  function focusRename() {
    const focus = () => {
      const input = document.querySelector('.CaishengPlatformShell__rename input');
      if (!input) return;
      input.focus();
      input.select && input.select();
    };
    requestAnimationFrame(focus);
    setTimeout(focus, 160);
  }
  function pickIcon(id) {
    state.uploadFor = id;
    state.context = null;
    state.renameId = null;
    render();
    try {
      fileInput && fileInput.click();
    } catch {}
  }
  function onIconChosen(event) {
    const input = event.currentTarget || event.target;
    const file = input.files && input.files[0];
    const id = state.uploadFor;
    input.value = '';
    if (!file || !id) return;
    if (!/^image\//u.test(file.type || '') || file.size > 256 * 1024) {
      report('图标请用 256KB 以内的图片');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' && patchItem(id, { iconUrl: reader.result });
    reader.onerror = () => report('图标读取失败，请换一张图片');
    try {
      reader.readAsDataURL(file);
    } catch (error) {
      report('图标读取失败：' + ((error && error.message) || error));
    }
  }

  /* ---------------------------------------------------------------------------- config feed */
  function absorbConfig(config) {
    if (!config || typeof config !== 'object') return;
    state.config = Object.assign({}, state.config, config);
    applyConfigStyle();
  }
  function applyConfigStyle() {
    const cfg = state.config;
    if (shell) {
      shell.classList.toggle('is-haituo-dark', cfg.darkTheme !== false);
      shell.style.setProperty('--haituo-account-label-color', cfg.accountLabelColor || '#30343b');
      shell.style.setProperty('--haituo-chat-text-color', cfg.chatTextColor || '#111827');
      shell.style.setProperty('--haituo-outgoing-bubble-color', cfg.outgoingBubbleColor || '#2c6bed');
    }
    const root = document.documentElement;
    root && root.setAttribute && root.setAttribute('data-haituo-native-theme',
      cfg.nativeTheme === 'light' || cfg.darkTheme === false ? 'light' : 'dark');
    badgeText && (badgeText.textContent = cfg.brandBadgeText || 'SVIP');
    versionText && (versionText.textContent = '当前版本 ' + (cfg.versionText || bundle.release || '1.7.5'));
    render();
  }
  function pullConfig() {
    return call('get-translation-config', null).then(info => {
      absorbConfig(info && info.config ? info.config : info);
    }).catch(() => {});
  }
  // haituo-boot.js pushes every saved config through policy.refresh; the shell listens on that same seam
  // rather than asking for a second broadcast path, so one save cannot reach the page two different ways.
  function hookConfigPush() {
    const policy = Haituo.policy;
    if (!policy || typeof policy.refresh !== 'function' || policy.__haituoWorkbenchHooked) return false;
    const original = policy.refresh;
    policy.refresh = function (config) {
      absorbConfig(config);
      return original.apply(policy, arguments);
    };
    policy.__haituoWorkbenchHooked = true;
    return true;
  }

  /* ----------------------------------------------------------------------------------- the rail */
  let shell = null;
  let rail = null;
  let tabs = null;
  let filtersBox = null;
  let content = null;
  let signalSlot = null;
  let badgeText = null;
  let versionText = null;
  let fileInput = null;
  let addButton = null;
  let settingsButton = null;
  let homePage = null;
  let loadError = null;
  let resizeObserver = null;
  let sweep = null;

  function brand() {
    badgeText = el('em', { text: 'SVIP' });
    versionText = el('small', { text: '当前版本 ' + (bundle.release || '1.7.5') });
    return el('div', {
      class: 'HaituoBrand',
      onClick: event => {
        // Clicking the brand must not hide the selected account — the 1.6.9 mac suite asserts exactly that.
        event.stopPropagation();
        state.addOpen = false;
        state.context = null;
        render();
        requestAnimationFrame(() => sync(0, true));
      },
    }, [
      el('img', { class: 'HaituoBrand__coin', src: 'images/haituo-coin.png', alt: '海拓' }),
      el('span', {}, [el('strong', {}, [document.createTextNode('海拓集团'), badgeText]), versionText]),
    ]);
  }
  function filterCount(platformId) {
    if (platformId === 'all') return 0;
    return state.items.filter(item => item.platformId === platformId)
      .reduce((sum, item) => sum + (Number(state.counts[item.id]) || 0), 0);
  }
  function filterButton(platformId, icon, alt, title) {
    const active = platformId === 'all' ? !state.home && state.filter === 'all' : !state.home && state.filter === platformId;
    const total = filterCount(platformId);
    const button = el('button', {
      type: 'button',
      'data-haituo-filter': platformId,
      class: active ? 'is-active' : null,
      title,
      'aria-label': title,
      onClick: event => {
        event.stopPropagation();
        state.home = false;
        state.filter = platformId;
        render();
        enforceFilter();
        requestAnimationFrame(() => sync(0, true));
      },
    }, [el('img', { src: icon, alt })]);
    if (total > 0) button.appendChild(el('span', { class: 'HaituoPlatformFilters__badge', text: total > 99 ? '99+' : String(total) }));
    return button;
  }
  function accountIcon(item) {
    if (item.iconUrl) return el('img', { class: 'CaishengPlatformShell__icon', src: item.iconUrl, alt: '' });
    if (item.platformId === 'signal' || item.platformId === 'whatsapp') {
      return el('img', { class: 'CaishengPlatformShell__icon', src: PLATFORMS[item.platformId].icon, alt: '' });
    }
    return el('span', { class: 'CaishengPlatformShell__iconFallback is-' + item.platformId, text: 'T' });
  }
  function reorderHandlers(item) {
    const types = event => {
      const data = event.dataTransfer;
      if (!data) return [];
      const raw = data.types;
      return Array.isArray(raw) ? raw : Array.prototype.slice.call(raw || []);
    };
    return {
      onDragstart: event => {
        const data = event.dataTransfer;
        if (!data) return;
        data.effectAllowed = 'move';
        try {
          data.setData('application/x-haituo-workspace', item.id);
        } catch {}
      },
      onDragover: event => {
        types(event).indexOf('application/x-haituo-workspace') < 0 && event.dataTransfer
          && event.dataTransfer.dropEffect !== 'none' && event.preventDefault();
        if (types(event).indexOf('application/x-haituo-workspace') >= 0) {
          event.preventDefault();
          event.dataTransfer && (event.dataTransfer.dropEffect = 'move');
        }
      },
      onDrop: event => {
        const sourceId = event.dataTransfer && event.dataTransfer.getData('application/x-haituo-workspace');
        if (!sourceId || sourceId === item.id) return;
        event.preventDefault();
        event.stopPropagation();
        moveItem(sourceId, item.id);
      },
    };
  }
  function moveItem(fromId, toId) {
    const from = state.items.findIndex(entry => entry.id === fromId);
    const to = state.items.findIndex(entry => entry.id === toId);
    if (from < 0 || to < 0) return;
    const next = state.items.slice();
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    writeItems(next);
    render();
  }
  function tabButton(item) {
    const active = !state.home && state.selected === item.id;
    const count = Number(state.counts[item.id]) || 0;
    const children = [accountIcon(item), el('span', { class: 'CaishengPlatformShell__tabLabel', text: item.label })];
    if (count > 0) children.push(el('span', { class: 'CaishengPlatformShell__unread', text: count > 99 ? '99+' : String(count) }));
    return el('button', Object.assign({
      type: 'button',
      'data-caisheng-tab-workspace': item.id,
      'aria-pressed': active ? 'true' : 'false',
      class: active ? 'is-active' : null,
      draggable: 'true',
      title: item.label + ' · 右键管理',
      onClick: () => openAccount(item),
      onContextmenu: event => openAccountMenu(event, item),
    }, reorderHandlers(item)), children);
  }
  function renderPicker() {
    if (!state.addOpen) return null;
    return el('div', {
      class: 'CaishengPlatformShell__picker',
      onClick: event => event.stopPropagation(),
    }, [
      el('button', { type: 'button', disabled: !platformEnabled('signal'), text: '新增 Signal', onClick: () => addAccount('signal') }),
      el('button', { type: 'button', disabled: !platformEnabled('whatsapp'), text: '新增 WhatsApp 账号', onClick: () => addAccount('whatsapp') }),
      el('button', { type: 'button', disabled: !platformEnabled('telegram'), text: '新增 Telegram 账号', onClick: () => addAccount('telegram') }),
    ]);
  }
  function renderContext() {
    const anchor = state.context;
    if (!anchor) return null;
    const item = itemOf(anchor.id);
    if (!item) return null;
    const box = el('div', {
      class: 'CaishengPlatformShell__context',
      style: 'left:' + anchor.x + 'px;top:' + anchor.y + 'px',
      onClick: event => event.stopPropagation(),
    });
    if (state.renameId === item.id) {
      const input = el('input', {
        type: 'text', maxlength: '40', spellcheck: 'false', 'aria-label': '账号备注',
        onPointerdown: event => event.stopPropagation(),
        onMousedown: event => {
          event.stopPropagation();
          try {
            event.currentTarget.focus();
          } catch {}
        },
        onClick: event => {
          event.stopPropagation();
          try {
            event.currentTarget.focus();
          } catch {}
        },
        onInput: event => (state.renameValue = event.currentTarget.value),
        onChange: event => (state.renameValue = event.currentTarget.value),
        onKeydown: event => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            renameAccount(item, state.renameValue);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            state.renameId = null;
            render();
          }
        },
      });
      input.value = state.renameValue;
      box.appendChild(el('div', { class: 'CaishengPlatformShell__rename' }, [
        input, el('button', { type: 'button', text: '保存', onClick: () => renameAccount(item, state.renameValue) }),
      ]));
      // 1.6.9's `.CaishengPlatformShell__context` held the rename editor and nothing else, and it stays that way
      // here: the row is opened from the native menu's 编辑备注 just as much as from the fallback list, and a
      // text field surrounded by 刷新账号/删除账号 is how an account gets deleted by accident.
      return box;
    } else {
      box.appendChild(el('button', {
        type: 'button', text: '编辑备注', onClick: () => openRename(item),
      }));
    }
    box.appendChild(el('button', { type: 'button', text: '刷新账号', onClick: () => refreshAccount(item) }));
    box.appendChild(el('button', { type: 'button', text: '上传图标', onClick: () => pickIcon(item.id) }));
    if (item.iconUrl) {
      box.appendChild(el('button', {
        type: 'button', text: '恢复默认图标', onClick: () => {
          state.context = null;
          patchItem(item.id, { iconUrl: undefined });
        },
      }));
    }
    box.appendChild(el('button', {
      type: 'button', text: '打开账号', onClick: () => {
        state.context = null;
        item.platformId === 'signal' && item.id !== MAIN.id
          ? callQuietly('launch-signal-profile', { id: item.id })
          : select(item.id, { forceVisible: true });
        render();
      },
    }));
    if (item.platformId !== 'signal') {
      box.appendChild(el('button', { type: 'button', text: '清除缓存', onClick: () => clearCache(item) }));
    }
    box.appendChild(el('button', { class: 'is-danger', type: 'button', text: '删除账号', onClick: () => removeAccount(item) }));
    return box;
  }
  function paintLoadError() {
    if (!content) return;
    if (!state.errors.length) {
      loadError && loadError.remove();
      loadError = null;
      return;
    }
    if (!loadError) loadError = el('div', { class: 'CaishengPlatformShell__loadError', role: 'status' });
    loadError.textContent = state.errors.join(' · ');
    loadError.parentNode || content.appendChild(loadError);
  }

  /* ----------------------------------------------------------------------- the account set
   * One placeholder rectangle per web account, and one pane per account in main. The node keeps the old class and
   * the old data attribute so the layout sheet's active/inactive rules (the ones that hide a guest behind another
   * account) still apply to the hole the pane sits over; it carries no document of its own.
   */
  function startUrlFor(item) {
    const base = PLATFORMS[item.platformId].startUrl;
    if (!base) return '';
    if (item.platformId !== 'whatsapp') return base;
    // 1.6.9 tagged a WhatsApp guest's URL so the guest preload can name the account it belongs to.
    return base + (base.indexOf('?') >= 0 ? '&' : '?') + 'haituoWorkspace=' + encodeURIComponent(item.id);
  }
  function renderGuests() {
    const wanted = state.items.filter(item => item.platformId !== 'signal' && platformEnabled(item.platformId)
      && (!guestKind(item) || state.loaded.indexOf(item.id) >= 0) && PLATFORMS[item.platformId].startUrl);
    const keep = new Set(wanted.map(item => item.id));
    Array.prototype.slice.call(content.querySelectorAll('[data-caisheng-workspace]')).forEach(node => {
      if (keep.has(node.getAttribute('data-caisheng-workspace'))) return;
      const gone = node.getAttribute('data-caisheng-workspace');
      node.remove();
      closePane(gone);
    });
    wanted.forEach(item => {
      let node = content.querySelector('[data-caisheng-workspace="' + item.id + '"]');
      if (!node) {
        node = el('div', {
          class: 'CaishengPlatformShell__webview',
          'data-caisheng-workspace': item.id,
          'data-haituo-active': 'false',
        });
        content.appendChild(node);
      }
      guestKind(item) && openPane(item);
    });
  }

  /* ------------------------------------------------------------------------------- rendering */
  function render() {
    if (!shell) return;
    tabs.textContent = '';
    visibleItems().forEach(item => tabs.appendChild(tabButton(item)));
    filtersBox.textContent = '';
    [
      ['all', 'images/haituo-all.svg', '全部', '显示全部账号'],
      ['signal', 'images/haituo-signal.svg', 'Signal', '只显示 Signal'],
      ['whatsapp', 'images/haituo-whatsapp.svg', 'WhatsApp', '只显示 WhatsApp'],
    ].forEach(args => filtersBox.appendChild(filterButton(args[0], args[1], args[2], args[3])));
    addButton && addButton.setAttribute('aria-expanded', state.addOpen ? 'true' : 'false');
    settingsButton && settingsButton.setAttribute('aria-expanded', state.settingsOpen ? 'true' : 'false');
    const selected = itemOf(state.selected);
    content.setAttribute('data-haituo-native-account',
      !state.home && selected && selected.platformId === 'signal' ? 'true' : 'false');
    closeOverlays();
    const picker = renderPicker();
    picker && rail.appendChild(picker);
    const context = renderContext();
    context && shell.appendChild(context);
    if (state.home) {
      homePage = el('div', { class: 'HaituoHomePage', 'aria-label': '海拓首页' });
      content.insertBefore(homePage, content.firstChild);
    } else if (homePage) {
      homePage.remove();
      homePage = null;
    }
    renderGuests();
    paintLoadError();
    // 1.6.9 re-ran the queue effect on every dependency change, which restarted the 3.5 s countdown; render() is
    // where this port's equivalent of those dependencies all land.
    schedulePump();
  }
  function closeOverlays() {
    Array.prototype.slice.call(rail.querySelectorAll('.CaishengPlatformShell__picker')).forEach(node => node.remove());
    Array.prototype.slice.call(shell.querySelectorAll('.CaishengPlatformShell__context')).forEach(node => node.remove());
  }
  // A filter that hides the current account has to move selection to that platform's first account, or the
  // rail shows an empty tab strip over a chat nobody selected.
  function enforceFilter() {
    if (state.filter === 'all') return;
    const list = state.items.filter(item => item.platformId === state.filter && platformEnabled(item.platformId));
    if (!list.length || list.some(item => item.id === state.selected)) return;
    openAccount(list[0]);
  }

  /* The inline panel belongs to haituo-settings-panel.js; the rail only opens and closes it and then hands the
   * account area the same 400 px 1.6.9 reserved. data-haituo-settings-open is what haituo-layout.css shifts the
   * slot by, placePanel puts the node under the rail rather than at a screen edge (fix204), and sync() tells the
   * native child windows the same numbers, so no account is ever painted under the panel.
   */
  function markColumn(open) {
    state.settingsOpen = open;
    shell && shell.setAttribute('data-haituo-settings-open', open ? 'true' : 'false');
  }
  function placePanel() {
    const panel = document.getElementById('haituo-settings-panel');
    if (!panel) return false;
    const rect = rail && rail.getBoundingClientRect ? rail.getBoundingClientRect() : null;
    // The rail wraps its tabs and grows, so the panel starts below whatever height it actually has, and its own
    // height is capped to what is left of the window — a footer button cut off at the bottom is unreachable.
    const top = Math.round(Math.max(8, Math.min(Math.max(160, window.innerHeight - 120), (rect && rect.bottom ? rect.bottom : 88) + 8)));
    // Important inline, because haituo-layout.css sets left/top/right with !important: a plain inline style would
    // lose to the sheet and the panel would stay at a fixed offset above or under a rail that has grown.
    panel.style.setProperty('left', '12px', 'important');
    panel.style.setProperty('right', 'auto', 'important');
    panel.style.setProperty('top', top + 'px', 'important');
    panel.style.setProperty('max-height', Math.max(240, Math.round(window.innerHeight - top - 16)) + 'px', 'important');
    return true;
  }
  function toggleSettings() {
    const next = !state.settingsOpen;
    state.addOpen = false;
    state.context = null;
    state.renameId = null;
    if (!next) {
      Haituo.settings && Haituo.settings.close && Haituo.settings.close();
      markColumn(false);
      render();
      requestAnimationFrame(() => sync(0, !state.home));
      return;
    }
    if (!(Haituo.settings && typeof Haituo.settings.open === 'function')) {
      // No inline panel in this page (the panel module did not install), so ask for the separate window and keep
      // the chat at full width: reserving a column for a panel that is not there would only shrink the window.
      callQuietly('show-settings-window', null).then(result => {
        result && result.ok === false && result.error && report('打开设置失败：' + result.error);
      });
      render();
      sync(0, !state.home);
      return;
    }
    Haituo.settings.open();
    markColumn(true);
    render();
    requestAnimationFrame(() => {
      placePanel();
      sync(COLUMN, !state.home);
    });
  }

  /* ---------------------------------------------------------------- Signal's root moves in
   * 1.6.9 passed the app as the shell's `signal` child. Under injection there is no such prop, so the container
   * element itself is moved into .CaishengPlatformShell__signal — the node, not React's output, which keeps every
   * listener Signal attached to it and every route it owns working.
   */
  function adoptApp() {
    const app = document.getElementById('app-container');
    if (!app || !signalSlot) return false;
    if (app.parentNode !== signalSlot) signalSlot.appendChild(app);
    return true;
  }
  function absorbBadge() {
    const badge = document.getElementById('haituo-boot-badge');
    badge && rail && badge.parentNode !== rail && rail.appendChild(badge);
  }

  function observeSize() {
    const onChange = () => {
      state.settingsOpen && placePanel();
      syncWithOffset(!state.home);
    };
    window.addEventListener('resize', onChange);
    if (typeof ResizeObserver === 'function' && content) {
      try {
        resizeObserver = new ResizeObserver(onChange);
        resizeObserver.observe(content);
      } catch {
        resizeObserver = null;
      }
    }
    if (navigator.platform === 'MacIntel' || (Haituo.boot && Haituo.boot.platform === 'darwin')) {
      // macOS window ordering: the selected account has to come forward after every click, three times, because
      // the child window raises asynchronously. 1.6.9 used the same 0/80/200 ms ladder.
      document.addEventListener('pointerup', () => {
        [0, 80, 200].forEach(delay => setTimeout(() => callQuietly('order-selected-account', null), delay));
      }, true);
    }
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (state.context || state.renameId) {
        event.preventDefault();
        event.stopPropagation();
        state.context = null;
        state.renameId = null;
        render();
        requestAnimationFrame(() => sync(0, !state.home));
        return;
      }
      if (state.addOpen) {
        state.addOpen = false;
        render();
        return;
      }
      if (state.settingsOpen) {
        toggleSettings();
        return;
      }
      // Signal owns the composer's Escape; this only leaves it alone when the focus is not ours.
      const active = document.activeElement;
      if (active && active.blur && active.closest && !active.closest('.CaishengPlatformShell')) active.blur();
    }, true);
    /* haituo-screenshot-routes.js tears the inline panel down before it captures, by dispatching
     * 'haituo-close-settings' (CLOSE_SETTINGS_SCRIPT). The panel closes its own node on that signal; the rail
     * has to give the reserved column back at the same moment, or the capture runs with a 400 px empty band and
     * the next click on an account syncs bounds the panel no longer occupies.
     */
    ['haituo:close-settings', 'haituo-close-settings'].forEach(type => {
      const onSignal = () => {
        if (!state.settingsOpen) return;
        markColumn(false);
        render();
        requestAnimationFrame(() => sync(0, !state.home));
      };
      window.addEventListener(type, onSignal);
      document.addEventListener(type, onSignal);
    });
  }

  function mount() {
    if (shell) return shell;
    styleOnce();
    shell = el('div', {
      class: 'CaishengPlatformShell',
      onClick: () => {
        // A click on the shell dismisses the transient pieces only. The settings column is not transient — it
        // collapses when the panel closes, which is the panel's own answer to its × button and to Escape.
        state.context = null;
        state.renameId = null;
        state.addOpen = false;
        render();
      },
    });
    rail = el('nav', { class: 'CaishengPlatformShell__nav', 'aria-label': '财盛多账号工作台' });
    filtersBox = el('div', { class: 'HaituoPlatformFilters' });
    tabs = el('div', { class: 'CaishengPlatformShell__tabs' });
    addButton = el('button', {
      type: 'button', class: 'CaishengPlatformShell__add', title: '新增账号', 'aria-label': '新增账号', 'aria-expanded': 'false', text: '＋',
      onPointerdown: event => event.stopPropagation(),
      onClick: event => {
        event.stopPropagation();
        state.context = null;
        state.addOpen = !state.addOpen;
        render();
        requestAnimationFrame(() => sync(0, !state.home));
      },
    });
    settingsButton = el('button', {
      type: 'button', class: 'CaishengPlatformShell__settingsButton', title: '翻译设置', 'aria-label': '翻译设置',
      'aria-expanded': 'false', text: '⚙',
      onPointerdown: event => event.stopPropagation(),
      onClick: event => {
        event.stopPropagation();
        toggleSettings();
      },
    });
    const refreshButton = el('button', {
      type: 'button', class: 'CaishengPlatformShell__refresh', title: '刷新当前账号', 'aria-label': '刷新当前账号', text: '↻',
      onClick: event => {
        event.stopPropagation();
        const item = itemOf(state.selected);
        item && refreshAccount(item);
      },
    });
    fileInput = el('input', {
      type: 'file', hidden: true, accept: 'image/png,image/jpeg,image/webp', onChange: onIconChosen,
    });
    content = el('section', { class: 'CaishengPlatformShell__content' });
    signalSlot = el('div', { class: 'CaishengPlatformShell__signal' });
    content.appendChild(signalSlot);
    rail.appendChild(brand());
    rail.appendChild(filtersBox);
    rail.appendChild(tabs);
    rail.appendChild(refreshButton);
    rail.appendChild(addButton);
    rail.appendChild(settingsButton);
    rail.appendChild(fileInput);
    shell.appendChild(rail);
    shell.appendChild(content);
    document.body.appendChild(shell);
    adoptApp();
    return shell;
  }

  // The entry points have to be inside the visible window (fix204), so the boot badge — which lives at the top
  // left by design — moves into the rail instead of floating over the conversation list.
  function adoptLater() {
    if (typeof MutationObserver !== 'function') {
      absorbBadge();
      return;
    }
    let ticks = 0;
    const observer = new MutationObserver(() => {
      absorbBadge();
      if (adoptApp() && document.getElementById('haituo-boot-badge')) {
        observer.disconnect();
        state.errors = state.errors.filter(line => line.indexOf('正在等待 Signal 界面') < 0);
        paintLoadError();
      } else if (++ticks > 400) {
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  /* --------------------------------------------------------------------- the seam for main */
  function expose() {
    Haituo.workbench = window.Haituo.workbench = {
      root: shell,
      state,
      sync: (offset, forceVisible) => sync(offset, forceVisible),
      render,
      items: () => state.items.slice(),
      add: addAccount,
      select: id => select(id, { forceVisible: true }),
      open: id => {
        const item = itemOf(id);
        item && openAccount(item);
        return !!item;
      },
      refresh: () => {
        const item = itemOf(state.selected);
        item && refreshAccount(item);
        return !!item;
      },
      unread: payload => applyUnread(payload || {}),
      config: absorbConfig,
      // haituo-web-routes.js closes the inline panel through this when the window's own Escape path fires.
      closeSettings: () => {
        if (!state.settingsOpen) return false;
        toggleSettings();
        return true;
      },
      openSettings: () => {
        state.settingsOpen || toggleSettings();
        return true;
      },
      hooks: { hookConfigPush },
    };
    window.__haituoWorkbench = Haituo.workbench;
  }

  state.items = readItems();
  state.selected = readLast();
  mount();
  const hooked = hookConfigPush();
  pullConfig();
  observeSize();
  expose();
  render();
  state.ready = true;
  requestAnimationFrame(() => sync(0, true));
  launchStoredProfiles();
  adoptLater();
  sweep = setInterval(scanGuests, 1800);
  if (!hooked) {
    // The renderer layer installs policy in the same payload, one statement earlier; no hook means that layer
    // did not load, and a shell that cannot hear config pushes is a partial build, not a quiet one.
    report('注入层未就绪：设置变更不会同步到工作台');
  }
  if (!adoptApp()) report('正在等待 Signal 界面接入工作台');
};

function source(options) {
  const opts = options || {};
  return '(' + PAGE_FUNCTION.toString() + ')(' + JSON.stringify(String(opts.profile || 'signal-main')) + ','
    + JSON.stringify(bundleFor(opts)) + ');';
}

/* ------------------------------------------------------------------ the main-process half
 * install() registers no route of its own: every one the rail needs already belongs to
 * haituo-child-routes.js (launch/stop/sync/refresh-signal-profile, order-selected-account) or
 * haituo-web-routes.js (the menus, cache clear, reload, unread counts). What it publishes is the generator
 * haituo-boot.js concatenates onto the injected payload beside the settings panel's — both need ctx, and the
 * injected world has no require().
 */
function install(ctx) {
  if (!ctx || !ctx.log) throw new Error('haituo-workbench needs ctx.log');
  ctx.haituoWorkbench = {
    source: () => source({ profile: ctx.profile, release: ctx.release }),
    structuralCss: STRUCTURAL_CSS,
    bundle: () => bundleFor({ release: ctx.release }),
    keys: { WORKSPACE_KEY, LAST_WORKSPACE_KEY, TRANSLATION_SETTINGS_KEY },
    platforms: PLATFORMS,
    mainAccount: MAIN_ACCOUNT,
    userAgent: GUEST_USER_AGENT,
    settingsColumn: SETTINGS_COLUMN,
    workspaceId: WORKSPACE_ID,
    validateId(id, platformId) {
      if (id === MAIN_ACCOUNT.id) return true;
      if (typeof id !== 'string' || !WORKSPACE_ID.test(id)) return false;
      return !platformId || id.indexOf(platformId + '-') === 0;
    },
  };
  ctx.log.info('haituo-workbench: shell generator published for profile ' + ctx.profile);
  return ['seam:ctx.haituoWorkbench'];
}

module.exports = {
  install,
  source,
  pageScript: source,
  PAGE_FUNCTION,
  bundleFor,
  STRUCTURAL_CSS,
  WORKSPACE_KEY,
  LAST_WORKSPACE_KEY,
  TRANSLATION_SETTINGS_KEY,
  MAIN_ACCOUNT,
  PLATFORMS,
  GUEST_USER_AGENT,
  WORKSPACE_ID,
  SETTINGS_COLUMN,
};
