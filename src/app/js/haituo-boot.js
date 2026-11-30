/*
Haituo boot layer — the only Haituo main-process code that runs before Signal's own bundle.

src/app/package.json points "main" here instead of at bundles/main.js. Two kinds of work move here that the
1.6.x line spliced into the publisher's bundle text: setup that has to happen before their module runs
(environment defaults, privileged scheme registration), and work that hangs off Electron's public API
(BrowserWindow construction, ipcMain, protocol, webContents events) which we install by wrapping those APIs
before their bundle requires electron.

Why bother, when 1.6.x spliced the bundle directly: a splice lives at a byte offset in minified output, and
every Signal release recompiles that output with different local names, so splices do not survive an upgrade.
Measured against 8.36.0: 38 of 969 main-process hook blocks could still be located from their own surrounding
text, and only 7 of 77 renderer hook sites inside React closures. Electron's public API does not churn like
that, so this layer is what makes the next upgrade a file copy instead of a re-derivation.

Ordering is the whole trick. The publisher's bundle runs `const p = require('electron')` at its top level, so
anything we want it to see has to be in place before we require it — hence this file, not a whenReady hook.
*/
const path = require("node:path");
const fs = require("node:fs");

const APP = path.resolve(__dirname, "..");

function note(message) {
  if (process.env.HAITUO_BOOT_LOG === "1") console.log("[haituo-boot] " + message);
}

/* ---------------------------------------------------------------- launch environment
 * --caisheng-profile=<name> picks the account this process owns; the main profile keeps Signal's own userData
 * so an upgraded install reads the database it already has. Child profiles get their own directory, which is
 * what the multi-account window set needs. This has to run before Signal's module resolves its paths.
 */
const PREFIX = "--caisheng-profile=";
const profileArg = process.argv.find(arg => arg.startsWith(PREFIX));
const profile = profileArg ? profileArg.slice(PREFIX.length) : "signal-main";

if (process.argv.includes("--haituo-legacy-windows")) process.env.HAITUO_INPROCESS = "0";
else if (process.env.HAITUO_INPROCESS !== "0" || process.argv.includes("--haituo-inprocess")) {
  process.env.HAITUO_INPROCESS = "1";
}
process.env.HAITUO_PROFILE = profile;

/* ------------------------------------------------------------------------- electron */
const electron = require("electron");

// A privileged scheme must be declared before app is ready, and Signal's own module is what reaches ready, so
// this call only works from in front of their require() below.
try {
  electron.protocol.registerSchemesAsPrivileged([
    {
      scheme: "haituo-bridge",
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
  ]);
  note("declared haituo-bridge: as privileged");
} catch (error) {
  note("scheme declaration skipped: " + error.message);
}

const windows = [];
let mainWindow = null;

function inject(contents) {
  try {
    if (!contents || contents.isDestroyed() || !contents.isMainFrame()) return;
  } catch (error) {
    return;
  }
  const href = String(contents.getURL() || "");
  // Only Signal's own window gets our renderer layer. The panels (Zoom, WhatsApp, web workspace) load remote
  // sites and are driven from their own webContents by js/haituo-wa-resident.js.
  if (!/background\.html|^file:/.test(href)) return;
  if (contents.__haituoInjected) return;
  contents.__haituoInjected = true;
  const css = path.join(APP, "stylesheets", "haituo-layout.css");
  try {
    if (fs.existsSync(css)) contents.insertCSS(fs.readFileSync(css, "utf-8"));
  } catch (error) {
    note("insertCSS failed: " + error.message);
  }
  try {
    const source = require("./haituo-renderer.js").source(profile);
    contents.executeJavaScript(source, true).then(() => note("renderer layer injected")).catch(error => {
      note("renderer injection failed: " + error.message);
    });
  } catch (error) {
    note("renderer source unavailable: " + error.message);
  }
}

const NativeWindow = electron.BrowserWindow;

class HaituoWindow extends NativeWindow {
  constructor(options) {
    super(options);
    windows.push(this);
    if (!mainWindow) mainWindow = this;
    this.webContents.on("did-finish-load", () => inject(this.webContents));
    this.webContents.on("dom-ready", () => inject(this.webContents));
    attach(this.webContents);
    this.webContents.once("destroyed", () => {
      const index = windows.indexOf(this);
      if (index >= 0) windows.splice(index, 1);
      if (mainWindow === this) mainWindow = windows[0] || null;
    });
  }
}

// Signal's bundle destructures BrowserWindow off the electron module after this file returns, so the subclass
// above is what its `new BrowserWindow(...)` calls find.
Object.defineProperty(electron, "BrowserWindow", { value: HaituoWindow, configurable: true, writable: true });
note("BrowserWindow wrapped, profile=" + profile);

/* ---------------------------------------------------------------------- our channel */
const fsReady = require("node:fs");
const pathReady = require("node:path");
const protectedStore = require("./haituo-protected-store.js").create({
  fs: fsReady,
  path: pathReady,
  electron,
  log: {
    info: message => note("store: " + message),
    warn: message => note("store: " + message),
    error: message => console.error("[haituo-store] " + message),
  },
});
const settings = require("./haituo-settings.js").create({
  app: electron.app,
  electron,
  profile,
  store: protectedStore,
  network: require("./haituo-network.js"),
  log: {
    info: message => note("settings: " + message),
    warn: message => note("settings: " + message),
    error: message => console.error("[haituo-settings] " + message),
  },
  hooks: {
    // Screenshot reconfiguration, child-profile fan-out and the settings window attach when those features
    // move out of the retired splices; until then a save simply persists and broadcasts.
  },
});

const bridge = require("./haituo-bridge.js");
bridge.register(electron, {
  profile,
  settings,
  electron,
  mainWindow: () => mainWindow,
  windows,
  inject,
});

/* --------------------------------------------------------------- per-window features
 * Everything here hangs off Electron's public webContents API, which is the point: it does not matter what
 * Signal's minified locals are called in 8.36, so these installs survive the next release unchanged.
 */
const network = require("./haituo-network.js");
const contextMenu = require("./haituo-context-menu.js");
const attached = new WeakSet();

function attach(contents) {
  if (!contents || contents.isDestroyed() || attached.has(contents)) return;
  attached.add(contents);
  try {
    network.installWebRecovery(contents, { setTimeout, clearTimeout }, message => note("web recovery: " + message));
  } catch (error) {
    note("web recovery not installed: " + error.message);
  }
  if (!contents.isMainFrame()) return;
  try {
    contextMenu.install({
      electron,
      contents,
      getWindow: () => electron.BrowserWindow.fromWebContents(contents) || mainWindow,
      labels: {},
      log: message => note("context menu: " + message),
    });
  } catch (error) {
    note("context menu not installed: " + error.message);
  }
}

/* ------------------------------------------------------------------ the app itself */
// Window creation, tray, deep links and every Signal behaviour come from the publisher's untouched bundle.
// Our layer loads before it so the bridge routes and the settings file exist by the time the first renderer
// asks for them.
require("../bundles/main.js");
note("official bundles/main.js required on electron " + process.versions.electron);

// The subclass above covers windows Signal constructs through the export we replaced; this hook and the sweep
// cover anything that reached a BrowserWindow by another route (a cached reference, a child profile).
try {
  electron.app.on("browser-window-created", (_event, window) => {
    try {
      if (window && !windows.includes(window)) windows.push(window);
      if (window) attach(window.webContents);
    } catch (error) {
      note("browser-window-created hook: " + error.message);
    }
  });
} catch (error) {
  note("window hook unavailable: " + error.message);
}
try {
  for (const contents of electron.webContents.getAllWebContents()) attach(contents);
} catch (error) {
  note("existing webContents sweep failed: " + error.message);
}


