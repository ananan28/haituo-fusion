'use strict';
/*
Screenshot domain wiring: the controller from js/haituo-screenshot.js plus the splice's
ipcMain/bridge surface, global-shortcut lifecycle and settings-visibility bookkeeping.

Lifted from the retired splice (`git show acba10a4:src/app/bundles/main.js`):
  old-main.js 32156-32159  createController(...) + configure($p()) on app ready
  old-main.js 28204-28211  haituoShortcutConfig() — the fields a save must compare
  old-main.js 29436-29459  haituoSetShortcutRecording / haituoSettingsVisibility + channels
  old-main.js 29474        haituo:start-screenshot
  old-main.js 29622        the settings window's own "screenshot" action
Dependency addresses moved exactly as in the voice module: $p() → ctx.settings.read(),
Yp → requestJSON over the `haituo-service-network` session, Z → ctx.mainWindow().

The logic itself stays in js/haituo-screenshot.js (createController, screenshotRoutes,
cropRect, parseResult) — this file only re-creates the wiring the bundle used to hold, so
the same code still runs for the overlay page, the injected Signal page and preload code.

Every surface is registered twice from one implementation: an ipcMain channel (preload /
child code) and a bridge route (injected page code through window.Haituo.call).
*/
const path = require('node:path');

// qp/Jp in the splice: our own windows are file:// pages, Signal's dev server is localhost,
// and only these two remote origins may drive translation-backed features.
const ALLOWED_SCREENSHOT_ORIGINS = new Set(['web.whatsapp.com', 'web.telegram.org']);

// The splice closed its settings panel before starting a capture. On the injection layer the
// settings UI lives inside the main renderer, so the message that tears it down is ours.
const CLOSE_SETTINGS_SCRIPT = `(()=>{try{window.dispatchEvent(new Event('haituo-close-settings'))}catch{}})()`;

function shortcutConfig(source) {
    return {
        screenshotEnabled: source?.screenshotEnabled === true,
        screenshotShortcut: String(source?.screenshotShortcut || 'CommandOrControl+Alt+O').trim(),
        screenshotCopyEnabled: source?.screenshotCopyEnabled === true,
        screenshotCopyShortcut: String(source?.screenshotCopyShortcut || 'CommandOrControl+Alt+S').trim()
    };
}

function install(ctx) {
  const electron = ctx.electron;
  const settings = ctx.settings;
  const log = ctx.log || console;
  const network = require('./haituo-network.js');
  const wired = [];

  function guardOrigin(rawUrl) {
    let hostname = ``;
    try {
      hostname = new URL(rawUrl).hostname;
    } catch {}
    const protocol = (() => {
      try {
        return new URL(rawUrl).protocol;
      } catch {
        return ``;
      }
    })();
    if (protocol !== `file:` && hostname !== `localhost` && hostname !== `127.0.0.1` && !ALLOWED_SCREENSHOT_ORIGINS.has(hostname)) throw Error(`不允许的翻译请求来源`);
  }
  const readConfig = () => settings.read();

  // Yp in the splice: one attempt, no sleep/retry — an overlay selection must fail fast and
  // fall through to the next configured screenshot route instead of stalling the picker.
  async function requestJSON(url, init, timeout) {
    const session = electron.session.fromPartition(`haituo-service-network`);
    return network.requestJSON((target, options) => session.fetch(target, options), url, init, timeout, undefined, 1);
  }

  /* ------------------------------------------------------------------ controller lifecycle */
  let controller = null;
  let shortcutPaused = false;
  let shortcutRecordingTimer = null;
  let lastShortcutConfig = null;
  const settingsOwners = new Set();

  function serviceSessionFetch() {
    // createController hands every provider call to requestJSON above; the partition has to
    // exist before the first selection, and boot installs this before app.ready.
    try {
      return electron.session.fromPartition(`haituo-service-network`);
    } catch {
      return null;
    }
  }

  function ensureController() {
    if (controller) return controller;
    if (!serviceSessionFetch()) return null;
    try {
      controller = require('./haituo-screenshot.js').createController({
        electron,
        getConfig: readConfig,
        requestJSON,
        getAppWindow: () => ctx.mainWindow(),
        openSettings: async () => {
          const win = ctx.mainWindow();
          if (!win || win.isDestroyed()) return;
          win.show();
          win.focus();
          await win.webContents.executeJavaScript(`(()=>{if(!document.querySelector('.CaishengPlatformShell__settings'))document.querySelector('.CaishengPlatformShell__settingsButton')?.click();setTimeout(()=>{document.querySelectorAll('[data-haituo-shot-drawer],[data-haituo-shot-api-drawer]').forEach(el=>el.open=true);document.querySelector('[data-haituo-setting="screenshots-0-apiKey"]')?.scrollIntoView({block:'center'})},250)})()`).catch(() => {});
        },
      });
      lastShortcutConfig = shortcutConfig(readConfig());
      // The splice configured shortcuts inside app.whenReady(); boot installs this module
      // earlier than that, so registering lazily keeps createController's precondition
      // (globalShortcut available) true without losing the keys. createController.configure()
      // takes the whole config and reads the four fields itself — pass the config, not its projection.
      try {
        controller.configure(readConfig());
      } catch (error) {
        log.warn('截图快捷键注册失败：' + String(error?.message || error));
      }
      if (shortcutPaused) {
        try {
          controller.pauseShortcut();
        } catch {}
      }
    } catch (error) {
      controller = null;
      log.error('screenshot: controller unavailable: ' + String(error?.stack || error));
    }
    return controller;
  }

  // The splice created the controller inside app.whenReady().then(...). Do the same so the
  // configured shortcuts exist as soon as Electron allows registration, and re-read them on
  // every settings save whose screenshot fields actually changed.
  electron.app.whenReady().then(() => {
    ensureController();
  }).catch(error => log.warn('screenshot: ready hook failed: ' + String(error?.message || error)));

  // verifyUI in js/haituo-screenshot.js is the self-check that the shipped overlay really works:
  // it opens a window on the `haituo-screenshot-ui` partition (never Signal's session), runs the
  // bundled system OCR and asserts the in-place/compare rendering and the clipboard round-trip.
  // In the splice only HAITUO_SETTINGS_TEST called it; the injection layer exposes it as a route so
  // scripts/capture-ui-electron.cjs and the packaged check can drive it from the page side too.
  let uiAudit = null;
  async function verifyScreenshotUI(payload) {
    if (!ensureController()) throw Error('截图功能尚未就绪，无法自检');
    const result = await controller.verifyUI(typeof payload === 'string' ? payload : undefined);
    // The splice recorded this stage as `actual-screenshot-ui-session`; keep the same name so the
    // packaged audit report still carries the marker scripts/screenshot.test.cjs pins.
    uiAudit = { source: 'actual-screenshot-ui-session', ...result, ok: true };
    return uiAudit;
  }
  function screenshotState() {
    // js/haituo-window-guards.js and the macOS ordering helpers used to read
    // `haituoScreenshotController?.capturing` straight out of bundle scope; a feature module owns
    // its state, so this is what another module can consume without reaching into this closure.
    return { capturing: !!controller?.capturing, uiAudit };
  }

  /* ------------------------------------------------------------------------- start a capture */
  async function startScreenshot(payload, event) {
    if (event) guardOrigin(String((event.senderFrame && event.senderFrame.url) || ''));
    const mode = payload === 'capture' || payload?.mode === 'capture' ? 'capture' : 'translate';
    if (ctx.profile !== 'signal-main') {
      // Child profiles own no overlay: the splice forwarded {type:'haituo-start-screenshot'}
      // to the main process over the child IPC channel. That plumbing is owned by
      // haituo-child-routes.js; report honestly rather than capturing the wrong screen.
      log.warn('screenshot: a child profile asked for a capture; the child forwarder is not ported yet');
      return { ok: false, error: '子窗口的截图由主账号执行，请从海拓主窗口使用截图' };
    }
    if (!ensureController()) return { ok: false, error: '截图功能尚未就绪，请稍后重试' };
    closeAllSettings();
    // 250ms: the settings panel and the overlay cannot fight over focus, exactly as in the splice.
    setTimeout(() => {
      controller.start({ mode }).catch(error => log.warn('screenshot: start failed: ' + String(error?.message || error)));
    }, 250);
    return { ok: true };
  }

  function closeAllSettings() {
    const win = ctx.mainWindow();
    try {
      if (win && !win.isDestroyed()) win.webContents.executeJavaScript(CLOSE_SETTINGS_SCRIPT, true).catch(() => {});
    } catch {}
    settingsOwners.clear();
  }

  /* ------------------------------------------------------- shortcut recording (key capture) */
  // While the settings panel is capturing a key combination, the global screenshot shortcuts
  // must be released or CommandOrControl+Alt+S would fire instead of being recorded.
  function setShortcutRecording(active) {
    clearTimeout(shortcutRecordingTimer);
    shortcutPaused = !!active;
    if (active) {
      if (controller) {
        try {
          controller.pauseShortcut();
        } catch (error) {
          log.warn('screenshot: pause shortcut failed: ' + String(error?.message || error));
        }
      }
      // A lost renderer (closed settings window) never sends the release; cap the pause.
      shortcutRecordingTimer = setTimeout(() => setShortcutRecording(false), 30000);
    } else {
      if (controller) {
        try {
          controller.resumeShortcut();
        } catch (error) {
          log.warn('screenshot: resume shortcut failed: ' + String(error?.message || error));
        }
      }
      if (settingsOwners.size) settingsVisibility(true, [...settingsOwners][0]);
    }
    return { ok: true };
  }

  /* ----------------------------------------------------------- settings visibility bookkeeping */
  // Escape is handled by before-input-event inside our own windows. Never
  // register a system-wide Escape shortcut: while settings are open it
  // would also close them when the user presses Escape in another app.
  // The wire shape differs per caller, exactly as in 1.6.9: old-preload.js:45174 wired
  // send('haituo:settings-visibility', !!open, owner) — two positional scalars, no body object — while the
  // injected panel posts one bridge body {open, owner}. Accept both, and treat only an explicit false as a
  // close: a bare ipcMain.on with no arguments means "the window is telling us about itself", never "closed".
  function settingsVisibility(payload, owner) {
    const open = payload && typeof payload === 'object' ? payload.open !== false : payload !== false;
    const claimed = (payload && typeof payload === 'object' ? payload.owner : undefined) || owner || 'main';
    const normalized = claimed === 'composer' ? 'composer' : 'inline';
    if (open) settingsOwners.add(normalized);
    else settingsOwners.delete(normalized);
    return { ok: true };
  }

  /* ------------------------------------------------------------------- reconfigure on save */
  // Only a change to the shortcut fields may re-register (and therefore fail) a save; an
  // unrelated model pause or theme switch must not be rejected because a key is occupied.
  function refreshShortcuts(config) {
    if (!controller) return;
    const next = shortcutConfig(config);
    if (lastShortcutConfig && Object.keys(next).every(key => next[key] === lastShortcutConfig[key])) return;
    lastShortcutConfig = next;
    try {
      controller.configure(config);
    } catch (error) {
      log.warn('截图快捷键注册失败：' + String(error?.message || error));
    }
  }

  /* ------------------------------------------------------------------------ re-registration */
  // Two entry points, one implementation. The overlay page itself talks to the channels
  // createController installs from its own preload (js/haituo-screenshot-preload.js); those are
  // deliberately not duplicated here. `haituo:settings-visibility` was an ipcMain.on listener in
  // the splice (fire and forget), so it stays a listener and takes {open, owner} as a bridge body.
  const SURFACES = [
    { channel: 'haituo:start-screenshot', route: 'start-screenshot', listener: false, impl: startScreenshot },
    {
      channel: 'haituo:shortcut-recording',
      route: 'shortcut-recording',
      listener: false,
      impl: (payload, event) => {
        if (event) guardOrigin(String((event.senderFrame && event.senderFrame.url) || ''));
        return setShortcutRecording(payload);
      },
    },
    {
      channel: 'haituo:settings-visibility',
      route: 'settings-visibility',
      listener: true,
      impl: (payload, event) => {
        if (event) guardOrigin(String((event.senderFrame && event.senderFrame.url) || '') || String(event.sender?.getURL?.() || ''));
        return settingsVisibility(!!payload?.open, payload?.owner);
      },
    },
    { channel: 'haituo:screenshot-verify-ui', route: 'screenshot-verify-ui', listener: false, impl: verifyScreenshotUI },
    { channel: 'haituo:screenshot-state', route: 'screenshot-state', listener: true, impl: () => screenshotState() },
  ];
  // A listener surface has two callers with two different wire shapes, so the adapter is picked per channel.
  // haituo:screenshot-state carries no request body at all — its ipcMain.on arguments *are* the optional
  // filter the page passes — while haituo:settings-visibility mirrors 1.6.9's preload, which sent
  // send('haituo:settings-visibility', !!open, owner) as two positional scalars and a bridge body as one
  // object. Spreading that object into positional parameters handed impl() {open,owner} as 'open', so every
  // visibility report read as open=true and a close could never be recorded.
  const LISTENER_ARGS = {
    // settingsVisibility() reads the shape itself (object body or positional scalars), so both spellings survive.
    'haituo:settings-visibility': (event, payload) => (payload === undefined ? event : payload),
    'haituo:screenshot-state': (event, payload) => (payload === undefined ? event : payload),
  };
  for (const surface of SURFACES) {
    try {
      electron.ipcMain.removeHandler(surface.channel);
    } catch {}
    try {
      if (surface.listener) {
        // An ipcMain.on listener receives the positional arguments the sender passed, so the adapter is picked
        // per channel from LISTENER_ARGS rather than assuming one wire format for both listener surfaces.
        const args = LISTENER_ARGS[surface.channel] || ((event, payload) => (payload === undefined ? event : payload));
        electron.ipcMain.on(surface.channel, (event, payload) => surface.impl(args(event, payload), event));
      } else electron.ipcMain.handle(surface.channel, async (event, payload) => surface.impl(payload, event));
      wired.push(`ipc:${surface.channel}`);
    } catch (error) {
      log.error(`screenshot: channel ${surface.channel} not registered: ${String(error?.message || error)}`);
    }
    try {
      ctx.bridge.addRoute(surface.route, async (payload, event) => surface.impl(payload, event));
      wired.push(`route:${surface.route}`);
    } catch (error) {
      log.error(`screenshot: bridge route ${surface.route} not registered: ${String(error?.message || error)}`);
    }
  }

  // A settings save reaches this module through the same broadcast the renderer gets, which is
  // how the ported haituo-settings.js notifies feature modules without boot owning them.
  electron.ipcMain.on('caisheng:translation-config-changed', (_event, config) => refreshShortcuts(config || {}));

  return wired;
}

module.exports = {
  install,
  shortcutConfig,
  // scripts/screenshot.test.cjs asserts the editor window really loads our own page with an
  // isolated session rather than reaching into Signal's webContents.
  EDITOR_PAGE: path.join(__dirname, 'haituo-screenshot.html'),
};
