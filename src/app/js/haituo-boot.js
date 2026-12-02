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
// The same shape js/haituo-child-routes.js:PROFILE_ID accepts, and the same reason: this string reaches a
// filesystem path below, so nothing looser than a fixed prefix plus a safe identifier may be honoured.
const PROFILE_ID = /^signal-[a-zA-Z0-9_-]{1,64}$/u;
const profileArg = process.argv.find(arg => arg.startsWith(PREFIX));
// An unusable identifier is not a profile: 1.6.9's splice fell back to the main profile rather than trusting it
// (`Qu && /^signal-[a-zA-Z0-9_-]{1,64}$/u.test(Qu) ? Qu : 'signal-main'`), and the fallback is what keeps a
// mistyped argument from creating a stray data directory.
const profile = profileArg && PROFILE_ID.test(profileArg.slice(PREFIX.length))
  ? profileArg.slice(PREFIX.length)
  : "signal-main";

if (process.argv.includes("--haituo-legacy-windows")) process.env.HAITUO_INPROCESS = "0";
else if (process.argv.includes("--haituo-inprocess")) process.env.HAITUO_INPROCESS = "1";
else if (process.env.HAITUO_INPROCESS !== "0" && process.env.HAITUO_INPROCESS !== "1") {
  /* The pane mechanism 1.6.9 shipped, per platform: on Windows an embedded account is a view inside the shell
   * (measured green there), on macOS it is a top-level window welded by js/haituo-window-glue.js — moveAbove plus
   * the 16 ms drag sync. The WebContentsView path is not the one his macOS install ever ran on. */
  process.env.HAITUO_INPROCESS = process.platform === "darwin" ? "0" : "1";
}
process.env.HAITUO_PROFILE = profile;

/* ------------------------------------------------------------------------- electron
 * Requiring the module goes through a seam, and the seam is load-bearing: measured on the real 44.1.0 runtime,
 * Object.getOwnPropertyDescriptor(require("electron"), "BrowserWindow") is
 * {get: function, set: undefined, configurable: false, enumerable: true}, so both ways of saying "this is the
 * window class now" throw — assignment gives "Cannot set property BrowserWindow of #<Object> which has only a
 * getter", defineProperty gives "Cannot redefine property: BrowserWindow". Run 46371314173 shipped exactly that
 * throw: this file died at module scope, Signal's bundle never ran, no page ever existed, and the packaged app
 * reported an empty log with no DevTools listener. The raw-runtime control probe in the same run printed the
 * TypeError with this file's path in its stack, which is how it was found.
 *
 * So boot hands out a copy of the module that delegates: one configurable accessor per own key, reads falling
 * through to the real module, writes landing on the copy. Identity is untouched — copy.app === real.app, and
 * every other export is the object Electron made — so nothing downstream can tell the difference, except that
 * its own properties can now be replaced, which is the whole point.
 */
const Module = require("node:module");

function haituoElectronView(realModule) {
  const view = {};
  const local = new Map();
  for (const key of Reflect.ownKeys(realModule)) {
    const descriptor = Object.getOwnPropertyDescriptor(realModule, key) || { enumerable: true };
    Object.defineProperty(view, key, {
      enumerable: descriptor.enumerable !== false,
      configurable: true,
      get() { return local.has(key) ? local.get(key) : realModule[key]; },
      set(value) { local.set(key, value); },
    });
  }
  return view;
}

const nativeModuleLoad = Module._load;
let haituoElectron = null;
Module._load = function haituoElectronSeam(request, parent, isMain) {
  const loaded = nativeModuleLoad.apply(this, arguments);
  if (request !== "electron") return loaded;
  if (!haituoElectron) haituoElectron = haituoElectronView(loaded);
  return haituoElectron;
};

const electron = require("electron");
note("electron module view installed, exports=" + Object.keys(electron).length);

/* ---------------------------------------------------------------------- the child's own user data
 * A child account is a second Electron process running the same bundle. If it keeps the default user data
 * directory it opens the SAME config.json and the SAME SQLCipher file as the main account: not two accounts but
 * one account with a lock fight, and the second profile either fails to initialise or writes over the first.
 * 1.6.9 prevented that with six lines spliced at the top of bundles/main.js (old code unit, byte 20444):
 *   if ($u !== `signal-main`) { process.platform !== `darwin` && app.disableHardwareAcceleration();
 *     let e = path.join(app.getPath(`appData`), `Haituo`, `SignalProfiles`, $u);
 *     fs.mkdirSync(e, {recursive: !0}); app.setPath(`userData`, e) }
 * bundles/** is byte-frozen here, so the same six lines live in front of the require instead of inside it — and
 * they have to be in front, because app.setPath("userData") is ignored once the app is ready and Signal resolves
 * its paths at module scope.
 *
 * That this was missing was measured, not guessed: run 46402442363's child process printed
 *   userData: C:\Users\runneradmin\AppData\Roaming\Signal
 * — the main account's directory — and the same run's packaged gate reported
 *   childDatabases: [Haituo/SignalProfiles/signal-ci-inprocess exists:false, … exists:false]
 * so no child ever had a database of its own. js/haituo-child-routes.js's `childStorageDir()` computes the same
 * path for the parent's side; the two must stay in step, and scripts/injection-layer.test.cjs proves both halves
 * from one launch.
 */
if (profile !== "signal-main") {
  try {
    // 1.6.9's own condition: a hidden backend window does not need the GPU process, and on Windows/Linux a second
    // GPU context competing with the shell's is what made embedded accounts stutter.
    if (process.platform !== "darwin") electron.app.disableHardwareAcceleration();
    const dir = path.join(electron.app.getPath("appData"), "Haituo", "SignalProfiles", profile);
    fs.mkdirSync(dir, { recursive: true });
    electron.app.setPath("userData", dir);
    note("child profile " + profile + " owns " + dir);
  } catch (error) {
    // Saying nothing here is how a child silently ends up sharing the main account's database.
    console.warn("[haituo-boot] child profile " + profile + " could not get its own user data directory: " + error.message);
  }
}

/* Signal's own bundle calls registerSchemesAsPrivileged for {asset, attachment} at its top level (verified in
 * the 8.36.0 bytes), and it runs after this file. Whether a second call adds to or replaces the first is an
 * Electron implementation detail, and getting it wrong kills every bridge call — the page would just look dead.
 * So the API we hand them is a merge: whatever they declare lands beside ours, and ours can never be dropped.
 */
const PRIVILEGED_SCHEMES = [
  {
    scheme: "haituo-bridge",
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
];
const nativeRegisterSchemes = electron.protocol.registerSchemesAsPrivileged;
electron.protocol.registerSchemesAsPrivileged = schemes => {
  const theirs = Array.isArray(schemes) ? schemes.filter(s => s && s.scheme && s.scheme !== "haituo-bridge") : [];
  return nativeRegisterSchemes.call(electron.protocol, PRIVILEGED_SCHEMES.concat(theirs));
};
try {
  electron.protocol.registerSchemesAsPrivileged(PRIVILEGED_SCHEMES);
  note("declared haituo-bridge: as privileged");
} catch (error) {
  note("scheme declaration skipped: " + error.message);
}

/* ------------------------------------------------------------------------- single instance
 * Official 8.36.0 makes the app single-instance unconditionally. Measured in src/app/bundles/main.js at code
 * unit 621038:
 *   Z.info(`making app single instance`), f.app.requestSingleInstanceLock() ? (…handlers…) : (Z.info(
 *   `quitting; we are the second instance`), f.app.exit())
 * One instance per install is right for Signal and wrong for Haituo: a child account window is a second
 * Electron process that shares this install's user data, so on the publisher's bytes it reaches app.exit()
 * before it ever draws — the multi-account feature dies silently with a process that vanishes.
 * 1.6.9 handled it inside the splice (old bundles/main.js, code unit 1050489):
 *   const haituoSingleInstanceReady = $u !== `signal-main` || p.app.requestSingleInstanceLock();
 * i.e. only the main profile ever claims the lock. Restating it as a wrapper here keeps that capability without
 * touching bundles/** (non-negotiable 1): a child is told it owns the app and never claims anything, so the real
 * main instance keeps second-instance and deep-link handling — which a child must not take over anyway.
 */
const nativeRequestSingleInstanceLock = electron.app.requestSingleInstanceLock;
electron.app.requestSingleInstanceLock = function () {
  if (profile !== "signal-main") {
    note("child profile " + profile + " does not claim the single-instance lock");
    return true;
  }
  return nativeRequestSingleInstanceLock.apply(electron.app, arguments);
};
if (electron.app.requestSingleInstanceLock === nativeRequestSingleInstanceLock) {
  // An unwritable property would make the wrapper above a no-op, and every child account window would then
  // exit the moment Signal's bundle asked for the lock. Say it loudly instead of letting the feature vanish.
  console.warn("[haituo-boot] could not wrap app.requestSingleInstanceLock; child profiles will self-terminate");
}

/* Is this the top-level page of a window? The probe itself lives in js/haituo-contents.js, which carries the
 * measurement for why `contents.isMainFrame()` may not be asked directly on this runtime — in short: it is not,
 * and both attach() and inject() used to let that removed predicate decide whether the whole layer mounted.
 */
const { isMainFrameContents } = require("./haituo-contents.js");

const windows = [];
let mainWindow = null;

/*
The injected flag lives on the webContents, which is a main-process object: it outlives its page.

That made a reload the end of the product. The first document mounted everything, set
`contents.__haituoInjected`, and every later did-finish-load returned at that line — so one Ctrl+R (or Signal's
own reload/restart path, or the harness's Page.reload) left a window with no shell, no badge, no panel and no
translation route for the rest of its life. CI run 46386410508 is that story told six times: MAIN passed with
shell:true, the reload happened inside CHILD-PROFILE-CREATE, and every check after it failed on `null.click` or
"no injected Haituo world", which read like a broken child-account feature and was a dead main window.

So the guard has to be per document, not per contents. A main-frame navigation that is not in-place means the
old document is going away: clear the flag and let the next did-finish-load/dom-ready mount the layer again.
An in-place navigation (hash change, pushState — how Signal's own router moves) keeps the document, so the guard
stays and we do not inject twice into a live page.
*/
function rearmOnNavigation(contents) {
  // Subscribe once per webContents. inject() runs again after every reload, and a listener added each time would
  // stack one more pair per reload until Electron warns about the contents it is leaking.
  if (contents.__haituoRearmed === true) return;
  contents.__haituoRearmed = true;
  try {
    contents.on("did-start-navigation", (event, url, isInPlace, isMainFrame) => {
      if (isInPlace === true) return;
      if (isMainFrame === false) return;
      contents.__haituoInjected = false;
    });
    // A crashed renderer rebuilds the document without a navigation we would otherwise see.
    contents.on("render-process-gone", (_event, details) => {
      contents.__haituoInjected = false;
      // The reason and the code are the whole sentence: run 46516052978's step 13 lost a guest renderer to
      // `killed, exit code 2` and the only copy of that fact was in Electron's own stderr, which the harness
      // truncates. A pane that crashes and re-arms now says so in the boot log the harness has to prove exists.
      note("renderer for page " + contents.id + " exited: " + (details?.reason || "unknown reason")
        + ", exit code " + (details?.exitCode ?? "unknown"));
    });
  } catch (error) {
    note("rearm-on-navigation unavailable: " + error.message);
  }
}

/* options exists because a WebContentsView is not a window of its own profile:
 *   {profile}    whose account this page is, published as window.Haituo.profile (an embedded view is a child
 *                account, and the shell's own profile would label its translations with the wrong account);
 *   {workbench}  false for a page that lives inside the shell — the account rail belongs to the shell, and a
 *                second one inside the account would be a switcher for a window that cannot switch;
 *   {config}     false for a page whose switches come from its own backend. Pushing settings.snapshot() here would
 *                paint the main account's three回译 switches onto another account; the child page reads its own
 *                through caisheng.get-translation-config, which resolves the sender's workspace
 *                (configs.get(sender.get(contentsId)) in js/haituo-child-routes.js:637).
 */
function inject(contents, options) {
  const given = options && typeof options === "object" ? options : {};
  try {
    if (!contents || contents.isDestroyed() || !isMainFrameContents(contents, note)) return;
  } catch (error) {
    // Saying nothing here is what made the whole layer invisible for a release: a page that gets no injection
    // has no translation, no panel and no rail, and the log looked healthy.
    note("cannot inspect a page before injecting: " + error.message);
    return;
  }
  const href = String(contents.getURL() || "");
  // Only Signal's own window gets our renderer layer. The panels (WhatsApp, web workspace) load remote
  // sites and are driven from their own webContents by js/haituo-wa-resident.js.
  if (!/background\.html|^file:/.test(href)) return;
  if (contents.__haituoInjected) return;
  contents.__haituoInjected = true;
  rearmOnNavigation(contents);
  /* js/haituo-child-routes.js:registerView labels the view it embeds, because the page itself cannot answer whose
   * account it is: the shell and every embedded account load the same background.html, from the same-looking file
   * URL. The label is read here rather than passed from haituo-child-routes.js because the injection that actually
   * wins is the one the web-contents-created hook subscribes — it fires when Electron makes the view, long before
   * any caller could hand over options, and the __haituoInjected guard below lets only the first one through.
   * An explicit argument still wins, so a test can inject a labelled contents as a shell window.
   */
  const label = typeof contents.__haituoChildProfile === "string" && contents.__haituoChildProfile
    ? { profile: contents.__haituoChildProfile, workbench: false, config: false }
    : {};
  const opts = { ...label, ...given };
  const css = path.join(APP, "stylesheets", "haituo-layout.css");
  try {
    if (fs.existsSync(css)) contents.insertCSS(fs.readFileSync(css, "utf-8"));
  } catch (error) {
    note("insertCSS failed: " + error.message);
  }
  try {
    let source = require("./haituo-renderer.js").source(opts.profile || profile);
    // Which window this page is. A bridge call arrives with no IpcRendererEvent, so the two routes that guard an
    // origin (clear-workspace-data, reload-web-contents) can only be reached if the page names itself and the
    // main process recognises the signature. The token is minted per injection and handed to exactly one window.
    let identity = "";
    try {
      const token = bridge.issueToken(contents);
      // Once per webContents, not once per injection: a page that reloads a dozen times would otherwise stack a
      // dozen "destroyed" listeners and Electron would warn about it, and every one of them forgets the same id.
      if (contents.__haituoCleanup !== true) {
        contents.__haituoCleanup = true;
        contents.once("destroyed", () => bridge.forgetToken(contents.id));
      }
      /* Which storage this page really owns, measured with the API this Electron actually has.
       * The embedded accounts are separated by `persist:haituo-signal-<id>` (js/haituo-child-routes.js
       * launchProfile), so a page-side test must be able to tell the shell's window from a child pane without
       * reading another account's files. `session.partition` does not exist on electron 44.1.0 — measured over the
       * sources of that version: docs/api/session.md declares only `session.fromPartition()`/`defaultSession`, and
       * electron_api_session.cc registers no `partition` property — so run 46454913461 answered an empty string for
       * every pane even though electron_api_web_contents.cc:950 turns `webPreferences.partition` into
       * `Session::FromPartition` and the view was genuinely isolated. The old read therefore reported a
       * storage-isolation bug that was not there. What this core does answer is `ses.storagePath` and object
       * identity against `session.fromPartition()` (cached per partition string), and either one names the storage
       * the page owns. Publish the measurement, how it was proven, and the partition it was built for, as both a
       * property and a data attribute: an attribute is readable from every execution world and in a plain DOM dump.
       */
      const expectedPartition = String(contents.__haituoPartition || "");
      let partition = "";
      let partitionProof = "none";
      let storagePath = "";
      try {
        storagePath = String(contents.session?.storagePath || "");
      } catch {
        storagePath = "";
      }
      if (expectedPartition) {
        let sameSession = false;
        try {
          sameSession = contents.session === electron.session.fromPartition(expectedPartition);
        } catch {
          sameSession = false;
        }
        if (sameSession) {
          partition = expectedPartition;
          partitionProof = "session-identity";
        } else {
          /* On disk Electron names the folder MakePartitionName(partition): the `persist:` prefix goes and so does
           * anything the filesystem cannot hold (a colon on Windows). Match its tail instead of rebuilding a
           * spelling this process does not own. */
          const dir = storagePath.split(/[\\/]/u).pop() || "";
          if (dir && expectedPartition.endsWith(dir)) {
            partition = expectedPartition;
            partitionProof = "storage-path";
          }
        }
      }
      if (expectedPartition && !partition) {
        note(`page ${contents.id} is not on the partition it was built for (${expectedPartition}): its session reports storage ${storagePath || "(none)"}, so this embedded account shares the shell's storage`);
      }
      // Assign, do not guard: `window.Haituo&&…` was a silent no-op whenever the renderer layer before it stopped
      // early, which is exactly the class of bug this whole file exists to make visible.
      identity = ";(function(){var h=window.Haituo||(window.Haituo={});"
        + "h.token=" + JSON.stringify(token)
        + ",h.contentsId=" + JSON.stringify(contents.id)
        + ",h.partition=" + JSON.stringify(partition)
        + ",h.expectedPartition=" + JSON.stringify(expectedPartition)
        + ",h.partitionProof=" + JSON.stringify(partitionProof)
        + ",h.storagePath=" + JSON.stringify(storagePath)
        + ";"
        + "var d=document.documentElement&&document.documentElement.dataset;"
        + "if(d){d.haituoProfile=h.profile||\"\";d.haituoSessionPartition=h.partition;"
        + "d.haituoExpectedPartition=h.expectedPartition;d.haituoPartitionProof=h.partitionProof;"
        + "d.haituoStoragePath=h.storagePath;d.haituoContentsId=String(h.contentsId);}"
        + "})();";
    } catch (error) {
      note("bridge identity unavailable: " + error.message);
    }
    if (identity) source += identity;
    /* A pane the browser side calls visible while its own page calls hidden is a question about a notification, not
     * about a flag: Chromium pushes document.visibilityState down to the renderer, and a document that never received
     * the push looks, from outside, exactly like one that received it and was hidden again. Run 46516052978 is that
     * case on Windows — `widget:"shown"`, correct bounds, focus, a painted screenshot, `repair:"flag > resize >
     * re-attach(done)"`, and `visibilityState:"hidden"` — and nothing in the artifact could tell the two apart.
     * This journal is the only witness for it: the first entry is the state the document came up with, and every
     * later entry is one visibilitychange the renderer really received, stamped with its own clock.
     */
    source += ";(()=>{try{const w=window,j=w.__haituoVisibilityJournal=w.__haituoVisibilityJournal||[];"
      + "j.push(document.visibilityState+\"@\"+Math.round(performance.now()));"
      + "if(w.__haituoVisibilityWatched)return;w.__haituoVisibilityWatched=true;"
      + "document.addEventListener(\"visibilitychange\",()=>{if(j.length<24)j.push(document.visibilityState+\"@\""
      + "+Math.round(performance.now()))});}catch{}})();";
    // The settings panel ships in the same payload as the translation layer. The renderer string cannot build it
    // itself: js/haituo-settings-panel.js lives in the main process and its generator needs ctx, while the
    // injected world has no require() — the earlier "the panel appends itself" block was dead code that threw on
    // the first line and was swallowed by its own catch, so every page came up without a panel. Resolved here at
    // inject time, after REQUIRED_FEATURES has published ctx.haituoSettingsPanel; a missing module still leaves
    // the translation layer working and boot-info still reports haituo-settings-panel as pending.
    const panelSource = (() => {
      try {
        return ctx.haituoSettingsPanel && ctx.haituoSettingsPanel.source ? ctx.haituoSettingsPanel.source() : "";
      } catch {
        return "";
      }
    })();
    if (panelSource) source += panelSource;
    // The account rail goes last, because it reads window.Haituo.policy (renderer) and window.Haituo.settings
    // (panel) to wire the ⚙ button and absorb config pushes. Same reason as the panel: its generator needs ctx.
    const shellSource = opts.workbench === false ? "" : (() => {
      try {
        return ctx.haituoWorkbench && ctx.haituoWorkbench.source ? ctx.haituoWorkbench.source() : "";
      } catch {
        return "";
      }
    })();
    if (shellSource) source += shellSource;
    /* Two more 1.6.9 page layers, both of which used to live in the preload splice and neither of which is part
     * of the translation flow: 语音转文字并翻译 on a voice note (js/haituo-signal-voice.js, the port of
     * old-preload.js:21922-22017) and 划词复制 (js/haituo-clipboard.js:selectionCopySource, the keydown capture at
     * old-preload.js:231071). They are concatenated after the renderer string because they read window.Haituo —
     * the voice layer needs haituo.call and haituo.incomingTarget — and a page that got neither still gets the
     * translation layer, which is why a failure here is a note and not a throw.
     */
    const pageLayerSource = (() => {
      try {
        return require("./haituo-signal-voice.js").source() + require("./haituo-clipboard.js").selectionCopySource();
      } catch (error) {
        note("signal page layers could not be built: " + String((error && error.message) || error));
        return "";
      }
    })();
    if (pageLayerSource) source += pageLayerSource;
    contents.executeJavaScript(source, true).then(() => {
      note("renderer layer injected (panel=" + (panelSource ? "yes" : "no")
        + ", workbench=" + (opts.workbench === false ? "off" : shellSource ? "yes" : "no")
        + ", voiceLayer=" + (pageLayerSource ? "yes" : "no")
        + ", profile=" + (opts.profile || profile) + ")");
      // A window that appears between two saves still needs the switches it was configured with — but a page that
      // was asked not to take main-process switches (opts.config === false) must not receive them: an embedded
      // account's settings live in its own backend, and pushConfig would write the main profile's choices into it.
      if (opts.config !== false) pushConfig(contents, settings.snapshot());
    }).catch(error => {
      note("renderer injection failed: " + error.message);
    });
  } catch (error) {
    note("renderer source unavailable: " + error.message);
  }
}

const NativeWindow = electron.BrowserWindow;

/* ------------------------------------------------------------------ the page's door to the main process
 * background.html declares connect-src 'self' https: wss: attachment: bundles: blob: (src/app/background.html:19)
 * and that file is byte-frozen by scripts/check-signal-frozen.py — its hash is pinned and it is scanned for
 * Haituo markers — so the injected layer cannot be granted a fetch route. Run 46394220306 measured the result in
 * the packaged app: 12 refusals ("Connecting to 'haituo-bridge://launch-signal-profile/' violates the following
 * Content Security Policy directive"), a badge reading 海拓注入层未连上主程序：Failed to fetch, and zero child
 * accounts, because launch-signal-profile was one of the blocked calls.
 *
 * 1.6.9 never needed a network route: its layer ran inside bundles/preload/main.js and used ipcRenderer, which no
 * page policy governs. So every window this boot layer creates gets an owned preload — js/haituo-page-preload.js,
 * which chains the publisher's wrapper.js and then hands the page haituoPageBridge.call. Replacing webPreferences
 * is the only part of Signal's window options this file touches besides webviewTag.
 */
const OWNED_PRELOAD = path.join(__dirname, "haituo-page-preload.js");
const PUBLISHER_PRELOAD = "bundles/preload/wrapper.js";

function ownedPreload(requested) {
  if (typeof requested !== "string" || !requested) return "";
  const normalized = requested.replace(/\\/g, "/");
  // A store build asks for ts/windows/main/tsx.preload.js (measured in src/app/bundles/main.js). Displacing it
  // would take Signal's own window API away, so it is left as asked and said out loud instead.
  if (!normalized.endsWith(PUBLISHER_PRELOAD)) {
    note("preload kept as Signal asked (" + normalized + "), so the bridge stays CSP-blocked for this window");
    return "";
  }
  if (!fs.existsSync(OWNED_PRELOAD)) {
    note("owned preload missing at " + OWNED_PRELOAD + ", so the bridge stays CSP-blocked for this window");
    return "";
  }
  if (requested !== OWNED_PRELOAD) note("window preload -> haituo-page-preload.js, chaining " + normalized);
  return OWNED_PRELOAD;
}

const {backendShellWindow}=require("./haituo-backend-window.js");
const backendWindows=new WeakSet();
class HaituoWindow extends NativeWindow {
  show(...args){if(!backendWindows.has(this))return super.show(...args)}
  showInactive(...args){if(!backendWindows.has(this))return super.showInactive(...args)}
  focus(...args){if(!backendWindows.has(this))return super.focus(...args)}
  constructor(options) {
    // WhatsApp and Telegram accounts live in <webview> guests, which is 1.6.9's own hosting model, and a guest
    // tag only upgrades itself in a window that asked for webviewTag. Signal creates its window with the flag
    // off, so the main profile's windows say so here; a child account window is bare Signal and keeps whatever
    // the bundle asked for. Without this, js/haituo-child-routes.js's will-attach-webview handler never fires
    // and adding an account produces an empty rectangle instead of a login page.
    if (options && typeof options === "object") {
      try {
        const prefs = options.webPreferences && typeof options.webPreferences === "object" ? options.webPreferences : {};
        if (profile === "signal-main") prefs.webviewTag = true;
        const owned = ownedPreload(prefs.preload);
        if (owned) prefs.preload = owned;
        // A preload that require()s its own file needs the unsandboxed world. Signal asks for sandbox:false
        // already; if a release ever asks otherwise the door is noted as dead rather than flipped silently.
        if (owned && prefs.sandbox === true) {
          note("window asked sandbox:true, so haituo-page-preload.js cannot load — the bridge stays CSP-blocked");
        }
        options.webPreferences = prefs;
      } catch (error) {
        note("window options override failed: " + error.message);
      }
    }
    const backgroundBackend=backendShellWindow(process.platform,profile,typeof process.send==="function",process.env.HAITUO_INPROCESS,options?.webPreferences?.preload);
    if(backgroundBackend) options={...options,show:false,skipTaskbar:true,focusable:false};
    super(options);
    if(backgroundBackend) backendWindows.add(this);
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
// above is what its `new BrowserWindow(...)` calls find. Assignment rather than defineProperty because the view
// keeps a delegating accessor per export and writing through it is what makes the override visible while the
// delegation survives for everything else. And it is checked, not trusted: the packaged app of run 46371314173
// died here with an empty log, and a boot that only logs to a terminal nobody has is not a failure report.
try {
  electron.BrowserWindow = HaituoWindow;
} catch (error) {
  console.error("[haituo-boot] BrowserWindow override threw: " + error.message);
}
if (electron.BrowserWindow !== HaituoWindow) {
  console.error("[haituo-boot] BrowserWindow override did not take: web accounts will not host a guest tag");
}
note("BrowserWindow wrapped, profile=" + profile);

/* -------------------------------------------------------------------- our own modules */
const protectedStore = require("./haituo-protected-store.js").create({
  fs,
  path,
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
    // Screenshot reconfiguration, child-profile fan-out and the settings window attach from their own feature
    // modules below; until a module lands, a save simply persists and broadcasts.
  },
});

const pkg = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(APP, "package.json"), "utf8"));
  } catch (error) {
    note("cannot read package.json: " + error.message);
    return {};
  }
})();
// Three numbers, three jobs: pkg.version is Signal's own (its registration UA reads it), release is what the
// installer, the badge and the changelog carry, protocol names the core that ships byte-identical under bundles/.
const release = pkg.haituoVersion || pkg.version || "";
const protocol = pkg.signalProtocolVersion || pkg.version || "";
const log = {
  info: message => note("layer: " + message),
  warn: message => note("layer: " + message),
  error: message => console.error("[haituo] " + message),
};

const bridge = require("./haituo-bridge.js");
const ctx = {
  profile,
  settings,
  // The child half of the single-writer rule. haituo-child-routes accepts a pushed snapshot only after its
  // version guard clears it, then hands it here so the child's own settings.read() answers with what main
  // decided instead of with defaults — without this seam a child window opens an empty settings form and
  // translates with the wrong provider. receivePushed never persists and never re-broadcasts, so this cannot
  // echo a frame back to main.
  pushedSettings: value => settings.receivePushed(value),
  protectedStore,
  electron,
  mainWindow: () => mainWindow,
  windows,
  inject,
  attach,
  release,
  protocol,
  pkg,
  log,
};

/* Feature modules register their own bridge routes and ipcMain channels from their own file, so a port lands
 * as one new module instead of a diff inside the publisher's bundle. A module that is not there yet is
 * recorded, not swallowed: boot-info reports it, the injected badge shows it, and a release gate asserts the
 * list a version is allowed to be missing.
 */
const REQUIRED_FEATURES = [
  "haituo-translate-routes",
  "haituo-voice-routes",
  "haituo-screenshot-routes",
  "haituo-web-routes",
  "haituo-child-routes",
  // Last but one, so it can take over the get/set-translation-config channels the translate domain opens and
  // publish ctx.haituoSettingsPanel before the web domain's window asks for a body.
  "haituo-settings-panel",
  // Last, because the rail wires itself onto both layers above it: window.Haituo.policy for config pushes and
  // window.Haituo.settings for the ⚙ button. It registers no route of its own, so its only install cost is the
  // generator inject() concatenates, and its absence would leave the shell DOM missing — which is precisely
  // what scripts/native-attachments-check.cjs refuses to accept as an installed app.
  "haituo-workbench",
];
const pendingFeatures = [];
// The features get ctx itself, not a copy: haituo-settings-panel publishes ctx.haituoSettingsPanel, the web
// domain reads it back when its window is created, and inject() reads it per page. A shallow copy here made
// every one of those publications land on an object that died with the install call — the panel installed,
// logged wired routes, and was simply not there for anybody else to find.
ctx.bridge = bridge;
for (const name of REQUIRED_FEATURES) {
  if (!fs.existsSync(path.join(__dirname, name + ".js"))) {
    pendingFeatures.push(name);
    note("feature not ported yet: " + name);
    continue;
  }
  try {
    require("./" + name + ".js").install(ctx);
  } catch (error) {
    pendingFeatures.push(name + ": " + String((error && error.message) || error));
    log.error("feature install failed for " + name + ": " + String((error && error.stack) || error));
  }
}
ctx.pendingFeatures = () => pendingFeatures.slice();

/* The injected page code has no ipcRenderer, so a configuration change travels as a script straight into
 * window.Haituo.policy.refresh — that is where the translation switches are enforced. Only the redacted
 * snapshot ever leaves the main process, and wrapping the settings instance keeps a single broadcast path: a
 * save can no longer reach the renderers by one route and the rest of the app by another.
 */
function pushConfig(contents, config) {
  try {
    contents.executeJavaScript("window.Haituo && window.Haituo.policy && window.Haituo.policy.refresh("
      + JSON.stringify(settings.redact(config || settings.snapshot() || {})) + ")").catch(() => {});
  } catch (error) {
    log.warn("config push skipped for a destroyed or unresponsive page: " + String((error && error.message) || error));
  }
}
function pushConfigEverywhere(config) {
  for (const contents of electron.webContents.getAllWebContents()) {
    if (!contents.isDestroyed()) pushConfig(contents, config);
  }
}
const broadcastConfig = settings.broadcast;
settings.broadcast = config => {
  const result = broadcastConfig(config);
  pushConfigEverywhere(config);
  return result;
};
ctx.pushConfig = pushConfig;
ctx.pushConfigEverywhere = pushConfigEverywhere;

bridge.register(electron, ctx);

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
  if (!isMainFrameContents(contents, note)) return;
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

/* ---------------------------------------------------------------- 30611 the deferred settings recovery
 * P0-02 made every encrypted read before app ready a deferral: the caller got its fallback and the file was parked
 * for this call. 1.6.9 made that call from inside its own ready handler, and without it the deferral has no end —
 * the app runs on the fallback object, the write gate refuses every save because the real ciphertext was never read
 * back, and a user whose keychain answered late is locked out of saving forever. That is what the 1.7.5 Windows log
 * of run 46529710946 measured: refused reads and refused writes where 1.6.9 had none.
 * It runs here, after the feature modules installed (so haituo-translate-routes has handed the engine its cache
 * file) and after bundles/main.js was required (so the core's own ready handler exists first). Nothing may block
 * ready, which is why this promise is started and logged rather than awaited.
 */
const translateEngine = require("./haituo-translate-engine.js");
const ownsSharedSettings = profile === "signal-main";
electron.app.whenReady().then(() => protectedStore.recover([
  // Children share this file but hold a different safeStorage key, so they may neither recover nor rename it.
  ownsSharedSettings && { file: settings.file, kind: "settings" },
  { file: settings.cacheFile, kind: "cache" },
].filter(Boolean), {
  owns: file => file !== settings.file || ownsSharedSettings,
  onRecover: async (file, value) => {
    if (file === settings.cacheFile) translateEngine.adoptTranslationCache(value);
    else await settings.apply(value);
  },
  onFresh: async (file) => {
    /* The bytes are parked under a new name and the write gate is open, but the process is still holding the
     * fallback it read before ready. read() is what turns that into defaults — it seeds them and persists — and
     * apply() is what makes the running config, the disk and every renderer agree, which is the pair 1.6.9 called
     * haituoApplyTranslationConfig($p()) for.
     */
    if (file === settings.cacheFile) translateEngine.adoptTranslationCache({});
    else await settings.apply(settings.read());
  },
  notify: options => {
    try {
      return electron.dialog.showMessageBox(options);
    } catch (error) {
      note("settings dialog unavailable: " + String(error && error.message || error));
      return { response: 0 };
    }
  },
})).catch(error => note("deferred settings recovery failed: " + protectedStore.describeError(error)));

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

/* --------------------------------------------------------------------- every other page
 * A WebContentsView is not a BrowserWindow: the subclass above never sees it, and the embedded child Signal
 * account is exactly such a view (haituo-child-routes.js:801). Without this hook a child account opens as bare
 * Signal — no translation, no panel, no rail — which is the multi-account feature he runs hundreds of accounts
 * through. app's web-contents-created fires for every contents Electron makes, so widening the reach here is
 * what makes an embedded account a real one.
 *
 * It does not widen the blast radius: inject() still refuses any page that is not background.html or file:, and
 * isMainFrameContents still answers false for a <webview> guest (type "webview"), so WhatsApp and the web
 * workspaces stay on js/haituo-wa-resident.js the way 1.6.9 left them.
 */
try {
  electron.app.on("web-contents-created", (_event, contents) => {
    try {
      contents.on("did-finish-load", () => inject(contents));
      contents.on("dom-ready", () => inject(contents));
      contents.once("destroyed", () => bridge.forgetToken(contents.id));
      attach(contents);
    } catch (error) {
      note("web-contents-created hook: " + error.message);
    }
  });
} catch (error) {
  note("web-contents-created hook unavailable: " + error.message);
}

/* ------------------------------------------------- the WhatsApp guest fixture, step 13 of resident165.yml
 * scripts/wa-guest-native-check.cjs launches the packaged app with HAITUO_WA_GUEST_TEST=1 and
 * HAITUO_WA_GUEST_REPORT=<path>, then reads that JSON and fails unless it says ok. 1.6.9 answered the same two
 * variables from inside the bundle (old-main.js code unit 1283194), where the three things the fixture needs were
 * bundle locals: `HaituoWABootstrap`, the named `haituoAttachWebviewHandler` read back off the app window, and
 * `E_.close()` — the core's Database, constructed at code unit 1051473. `bundles/**` is byte-frozen in 1.7.5, so
 * those locals no longer exist to be reached; the same three live objects are published instead by
 * js/haituo-child-routes.js as ctx.webviewAttach, and the readiness moment is measured the way the embedded
 * account announce measures it (`sql/db.sqlite` present and the publisher's get-config handler registered).
 *
 * What this does NOT do is fake a pass. A fixture that cannot find a real window carrying the production
 * listener, or cannot find the database, throws — and the throw lands in the report as `fatal`, which the harness
 * turns into a failed build step. This is the only reason the app is allowed to exit by itself here.
 */
if (process.env.HAITUO_WA_GUEST_TEST === "1" && profile === "signal-main") {
  const fixtureReport = process.env.HAITUO_WA_GUEST_REPORT || (() => {
    try {
      return path.join(electron.app.getPath("temp"), "haituo-wa-guest-startup.json");
    } catch {
      return path.join(require("node:os").tmpdir(), "haituo-wa-guest-startup.json");
    }
  })();
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const reportFailure = error => {
    const message = String((error && error.stack) || error);
    console.error("[haituo-wa-fixture] " + message);
    try {
      fs.mkdirSync(path.dirname(fixtureReport), { recursive: true });
      fs.writeFileSync(fixtureReport, JSON.stringify({
        scope: "REAL_ELECTRON_SIX_WEBVIEWS_SYNTHETIC_PAGES",
        realAccount: "UNTESTED",
        versions: process.versions,
        checks: [],
        errors: [],
        events: [],
        ok: false,
        fatal: message,
      }, null, 2));
    } catch (writeError) {
      console.error("[haituo-wa-fixture] could not write " + fixtureReport + ": " + writeError.message);
    }
    try {
      electron.app.exit(1);
    } catch {
      process.exit(1);
    }
  };
  // 1.6.9's lookup, kept: the handler is taken off a live window, so a green fixture is proof the production
  // listener is actually attached to a real window and not only constructed in a closure. `attachWebview`
  // is this release's registered listener; `haituoAttachWebviewHandler` is the name inside it.
  const HANDLER_NAMES = ["attachWebview", "haituoAttachWebviewHandler"];
  const doorOn = win => {
    try {
      if (!win || win.isDestroyed() || typeof win.webContents?.listeners !== "function") return null;
      return win.webContents.listeners("will-attach-webview").find(fn => HANDLER_NAMES.includes(fn && fn.name)) || null;
    } catch {
      // A window torn down between getAllWindows and the read is not the one to learn from.
      return null;
    }
  };
  /* Run 46512013351 settled which side of the seam was lying. Its fatal read
   * {"count":0,"rows":[],"contents":{"window":2},"ready":true,"quitRequested":"unsupported",
   *  "tracked":{"windows":4,"mainWindow":"held"}}
   * — two live window-type webContents, this module holding four windows and its own main window not destroyed, and
   * `electron.BrowserWindow.getAllWindows()` answering with an empty list. The windows were there; that one accessor
   * could not see them on the frozen core, and the fixture host made through this same seam was invisible to it too,
   * which is why the fallback added in b263f4b did not fire. So every window this process knows about is scanned:
   * Electron's list, the list this file keeps, and the main window it holds. A window that is destroyed is skipped,
   * because reading its webContents is how a diagnostic used to become a crash.
   */
  const knownWindows = () => {
    const seen = new Set();
    const out = [];
    const add = win => {
      if (!win || seen.has(win)) return;
      seen.add(win);
      try {
        if (typeof win.isDestroyed === "function" && win.isDestroyed()) return;
      } catch {
        return;
      }
      out.push(win);
    };
    try {
      for (const win of electron.BrowserWindow.getAllWindows() || []) add(win);
    } catch {
      // Said in the witness below: the seam's own list is only one of the three sources.
    }
    for (const win of windows) add(win);
    add(mainWindow);
    return out;
  };
  /* Two passes, and which one answered is said out loud. The app's own window is the stronger witness — it is the
   * window a user actually opens WhatsApp in — and that is what 1.6.9 proved. The fixture's disposable host is the
   * fallback, and it proves the other half of the same guarantee: every window Electron creates carries the door,
   * because js/haituo-child-routes.js attaches it on `browser-window-created` rather than only to the one window
   * that existed when the layer installed.
   *
   * The fallback exists because run 46508587299 measured `{"count":0,"rows":[]}` on macOS after 45 s: the layer had
   * armed a window (its own log says `will-attach-webview handler attached to window 1:(no url yet)` minutes
   * earlier) and by the time the gate gave up the scan found nothing. Binding the fixture's verdict to that accessor's
   * lifetime would make step 13 a window-survival test wearing a hardening test's name.
   */
  const productionHandler = () => {
    const wins = knownWindows();
    for (const win of wins.filter(item => !item?.__haituoFixtureHost)) {
      const found = doorOn(win);
      if (found) return { fn: found, source: "the app's own window" };
    }
    for (const win of wins.filter(item => item?.__haituoFixtureHost)) {
      const found = doorOn(win);
      if (found) return { fn: found, source: "the fixture host window" };
    }
    return null;
  };
  electron.app.whenReady().then(async () => {
    const attach = ctx.webviewAttach;
    if (!attach || typeof attach.handler !== "function" || !attach.bootstrap) {
      throw Error("js/haituo-child-routes.js installed no will-attach-webview handler, so the fixture would be "
        + "hardening guests through a door that does not exist in this build");
    }
    return require("./haituo-wa-guest-fixture.js").run({
      electron,
      bootstrap: attach.bootstrap,
      preloadPath: attach.preloadPath,
      reportPath: fixtureReport,
      waitForAppReady: async () => {
        const began = Date.now();
        // Run 46494328177 and 46502219856 both ended step 13 on the sentence below and nothing else, which left
        // three different faults indistinguishable: no window at all, a window whose listener went on the wrong
        // seam, or a window carrying the listener under a name the scan does not accept. Each live window is
        // therefore written out with the names it actually holds. Ids and URLs only: no credentials, no paths.
        const windowWitness = () => {
          const rows = [];
          // `listed` is Electron's own answer and `count` is what this process can actually reach: run 46512013351
          // needed both, because count 0 next to four tracked windows is the finding, not an empty row list.
          let listed = [];
          let listedError = null;
          try {
            listed = electron.BrowserWindow.getAllWindows() || [];
          } catch (error) {
            listedError = String(error?.message ?? error).slice(0, 120);
          }
          const wins = knownWindows();
          for (const win of wins.slice(0, 6)) {
            const row = { id: null, url: "(unreadable)", listeners: "(unreadable)" };
            try {
              row.id = win.id ?? win.webContents?.id ?? null;
              row.url = String(win.webContents?.getURL?.() || "(no url yet)").slice(0, 70);
              row.listeners = (win.webContents?.listeners?.("will-attach-webview") || [])
                .map(fn => fn?.name || "(anonymous)");
              row.marked = Boolean(win.__haituoAttachWebview);
              row.trackedOnly = !listed.includes(win);
            } catch (error) {
              row.error = String(error?.message ?? error).slice(0, 90);
            }
            rows.push(row);
          }
          return {
            count: wins.length,
            listed: listedError ? "unreadable: " + listedError : listed.length, rows,
            /* The three readings that tell "the window was destroyed" apart from "getAllWindows is not listing a
             * window that is alive": every webContents Electron still holds, whether the app is on its way out, and
             * what this file's own window list says. Run 46508587299 showed count 0 for the whole 45 s on macOS
             * while this module's own attach log had armed a window minutes earlier, and none of those three could be
             * told apart from inside the sentence as it was. */
            contents: (() => {
              try {
                const kinds = {};
                for (const contents of electron.webContents.getAllWebContents()) {
                  const kind = contents?.getType?.() || "unknown";
                  kinds[kind] = (kinds[kind] || 0) + 1;
                }
                return kinds;
              } catch (error) {
                return `unreadable: ${String(error?.message ?? error).slice(0, 60)}`;
              }
            })(),
            ready: (() => { try { return electron.app.isReady() } catch { return "unreadable" } })(),
            quitRequested: (() => { try { return electron.app.isQuitRequested?.() ?? "unsupported" } catch { return "unreadable" } })(),
            tracked: { windows: windows.length, mainWindow: mainWindow ? (mainWindow.isDestroyed?.() ? "destroyed" : "held") : "none" },
          };
        };
        const end = Date.now() + 45000;
        let state = attach.backendState();
        let door = productionHandler();
        while (!(state.up && door) && Date.now() < end) {
          await wait(50);
          state = attach.backendState();
          door = productionHandler();
        }
        if (!state.up) {
          throw Error("Application database initialization did not start or failed: "
            + (state.dir ? "no " + state.sqlFile : "this process has no userData directory")
            + " with " + state.handlers + " get-config handler(s) registered");
        }
        if (!door) {
          throw Error("Production webview attach handler unavailable: no live window carries "
            + HANDLER_NAMES.join(" or ") + " as a will-attach-webview listener. "
            + "What was on screen after " + Math.round((Date.now() - began) / 1000) + "s: "
            + JSON.stringify(windowWitness()).slice(0, 900));
        }
        note("wa fixture reads the production will-attach-webview door from " + door.source);
        return door.fn;
      },
      // 1.6.9 awaited E_.close() on the bundle's Database. The core owns that handle now, so the same outcome is
      // asked for through the app's own shutdown and then measured: SQLite removes sql/db.sqlite-wal and -shm when
      // the connection closes, and those two files are in the core's own fsync list (js/haituo-child-routes.js:576).
      shutdown: async () => {
        const dir = attach.backendState().dir;
        const pending = ["sql/db.sqlite-wal", "sql/db.sqlite-shm"];
        electron.app.quit();
        const end = Date.now() + 15000;
        let left = pending;
        while (Date.now() < end) {
          left = pending.filter(name => {
            try {
              return dir && fs.existsSync(path.join(dir, name));
            } catch {
              return false;
            }
          });
          if (!left.length) return;
          await wait(250);
        }
        throw Error("Application database never closed: " + left.join(", ") + " was still present in "
          + (dir || "an unknown userData directory") + " 15s after app.quit()");
      },
    });
  }).catch(reportFailure);
}


