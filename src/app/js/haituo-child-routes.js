'use strict';
/*
Child-profile domain: the multi-account half of Haituo, ported out of the main-process splice.

What this owns, and where each region came from (all line numbers are `git show acba10a4:src/app/bundles/main.js`,
kept locally as port204/tmpsyn/old-main.js — `p`=electron, `X`=logger, `s`=path, `$u`=profile, `$`=app dir,
`Z`=main window, `$p`=read config, `Yg`=child map, `Xg`=ready set, `Zg`=selected-account payload):

| old region | lines | lands here |
| --- | --- | --- |
| child-side in-process backend + orphan guard | 28591-28659 (`$u !== signal-main && process.on('message', …)`) | `installChildSide()` |
| embedded quit gate + graceful stop | 25463-25486 (`haituoStopEmbeddedProfile`, `haituoInstallEmbeddedQuitGate`) | `stopEmbeddedProfile()`, `installEmbeddedQuitGate()` |
| in-process bridge object (views/sender/configs/syncData) | 29697-29748 (`globalThis.caishengBridge = {…}`) | `createBridge()` — its `register`/`dispose` is the region the parked `inprocess-view-lifecycle.test.cjs` sliced at `register(workspaceId, view) { const contentsId=` |
| `haituo-child-invoke` / `haituo-child-send` | 29723-29736 | same block, registered both as ipcMain handlers and as bridge routes |
| launch / refresh / sync / stop profile handlers | 29749-29909 | `launchProfile` / `refreshProfile` / `syncProfile` / `stopProfile` |
| crash isolation for managed WhatsApp guests | 639-652 (`const le = () => { p.app.on('render-process-gone' …)`), installed by boot | `installCrashIsolation()` |
| child settings forwarding | 28225 (`if ($u !== signal-main && process.connected) return haituoRequestGlobalSettings(t)`), 31648-31696 | `requestGlobalSettings` / `publishGlobalSettings` on the main side, the ack/update half in `installChildSide()` |
| WhatsApp `will-attach-webview` handler | 29055-29094 (`haituoAttachWebviewHandler`), attached at 29095 | `createAttachHandler()` |
| native Signal appearance CSS | 31402-31416 (`haituoApplyNativeSignalAppearance`) | `applyNativeAppearance()` |

Three things deliberately did NOT move here, listed by `describe()` so they stay visible instead of becoming
silent degradations (contract rule 4):

1. **The renderer-side forwarder.** The 1.6.x build spliced one line into `bundles/preload/wrapper.js`:
   ``process.argv.includes(`--caisheng-inprocess`)&&require('../../js/haituo-inprocess-ipc.js').wrapRenderer(t.ipcRenderer)``.
   That file is publisher bytes (`scripts/signal-upstream.json` pins its digest, `check-signal-frozen.py` fails
   on any `haituo` marker under `bundles/**`), so nothing owned may add it back. Until an injection-layer
   preload exists, a child *renderer*'s `ipcRenderer.invoke` still resolves against the child's own `ipcMain`.
   This module therefore also registers `haituo-child-invoke`/`haituo-child-send` in the child process (the
   frames land on real code the moment that wrapper line returns as an owned preload), and the child-side
   `process.on('message')` relay above is what answers them when they arrive over the pipe, as they did in 1.6.9.
2. **The child save forwarder.** `ctx.settings` is created inside `haituo-boot.js` with an empty `hooks` object
   before feature modules load, and `haituo-settings.js` may not be edited, so there is no seam to install
   `hooks.requestGlobalSettings`. `settingsForwarding.install()` wires the equivalent gate onto the instance;
   it reports `installed:false` rather than pretending.
3. **`caishengSoftRefreshWindow`** (28564-28588) reloads the shell renderer — window-layer work this module does
   not own — so `refreshProfile('signal-main')` returns `{ok:false}` with that reason instead of guessing.
*/

const path = require("node:path");
const {pathToFileURL} = require("node:url");

const APP_DIR = path.resolve(__dirname, "..");
const PROFILE_ID = /^signal-[a-zA-Z0-9_-]{1,64}$/u;
const BACKGROUND_URL = path.join(APP_DIR, "background.html");
const WHATSAPP_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36`;

// R3 (startup-settings-sync): a monotonic stamp, so a stale child write-back can never overwrite newer settings.
// The splice kept one counter per main process (`HaituoConfigVersion` in bundles/main.js). installMain() is the
// main-process half and installChildSide() the child half, so each gets its own closure instance: a shared
// module global would let one window's saves reject another's, and — because this file is required once per
// process — it made the guard untestable without leaking state between suites.
let configVersionSeed = 0;
function createConfigVersion() {
  let value = 0;
  return {
    get current() { return value },
    // Accepting a frame advances the guard to that frame's stamp, never backwards. The process-wide seed only
    // keeps a freshly created guard from regressing below a stamp this process has already honoured — it can
    // never make a new guard reject a frame the previous one would have accepted.
    bump(candidate) {
      if (typeof candidate === "number" && candidate > value) value = candidate;
      configVersionSeed = Math.max(configVersionSeed, value);
      return value;
    },
  };
}

// G_() in the splice wrapped Signal's file URL with media-query parameters; the plain URL is what the embedded
// view must load, and it is the canonical origin haituo-inprocess-view-security pins.
function backgroundUrl() {
  return pathToFileURL(BACKGROUND_URL).href;
}

/* Why a frame cannot be sent, in the sender's own words. This function runs on both sides of the pipe, and the
 * two sides hand it different objects: the main process passes its ChildProcess (whose `exitCode` is null until
 * the child exits) and a child profile passes its own `process` (whose `exitCode` is *undefined* until someone
 * sets it). A strict `exitCode !== null` therefore read a perfectly alive child as already exited and dropped
 * every frame the child side tried to send — measured in run 46406871433, where the child found its own
 * sql/db.sqlite, read get-config, and then logged "inprocess backend ready … but the frame did not reach the
 * main process" while the parent waited out the whole 25s with an empty pane. Loose comparison (`!= null`) and a
 * `send` function check are what make one guard correct for both shapes.
 */
function pipeBlocked(child) {
  if (!child) return "this process has no pipe object";
  if (typeof child.send !== "function") return "this process was launched without an IPC channel";
  if (!child.connected) return "the IPC channel is not connected";
  if (child.killed) return "the process was killed";
  if (child.exitCode != null) return `the process already exited with code ${child.exitCode}`;
  return "";
}

function sendToChild(child, payload, log) {
  // 28320 caishengSendChild: a dead pipe during teardown is normal, never fatal.
  if (pipeBlocked(child)) return false;
  try {
    child.send(payload, error => {
      error && log.warn(`Haituo child IPC send failed: ${error.message ?? error}`);
    });
    return true;
  } catch (error) {
    log.warn(`Haituo child IPC send failed: ${error?.message ?? error}`);
    return false;
  }
}

function terminateChild(child) {
  // 28363 caishengTerminateSignalChild: on Windows the helper owns a process tree, so taskkill /T before kill().
  if (!child) return false;
  const pid = Number(child.pid);
  let terminated = false;
  if (process.platform === "win32" && Number.isInteger(pid) && pid > 0) {
    try {
      const result = require("node:child_process").spawnSync("taskkill.exe", [ "/PID", String(pid), "/T", "/F" ], { windowsHide: true, stdio: "ignore", timeout: 5000 });
      terminated = result.status === 0;
    } catch {}
  }
  try {
    child.exitCode === null && !child.killed && (terminated = child.kill() || terminated);
  } catch {}
  return terminated;
}

/* A pane that never announced its own SQL/database is worth saying so about 25s later, but the sentence must not
 * be able to throw: `view.webContents` is undefined once Electron has torn the pane down, which is the ordinary
 * state of a view 25s after a refresh that was followed by a stop. The old body optional-chained the method
 * (`isDestroyed?.()`) and not the receiver, and run 46488161005 (Windows) paid for it — the core's global_errors
 * handler wrote `Unhandled Error: TypeError: Cannot read properties of undefined (reading 'isDestroyed') at
 * Timeout._onTimeout (…js/haituo-child-routes.js:1400:32)` at level 50, 18:53:15.175, inside the very window the
 * CHILD-PROFILE-STOP gate is trying to read. A watchdog that throws is worse than one that never fires.
 */
function warnOnEmptyView(view, id, log, timers = { setTimeout }) {
  const handle = timers.setTimeout(() => {
    const contents = view?.webContents;
    if (!contents || contents.isDestroyed?.() || contents.getURL?.()) return;
    log.warn(`inprocess view (${id}) is still empty after 25s: ${id} never announced its own SQL/database, so nothing told this page to load`);
  }, 25000);
  handle?.unref?.();
  return handle;
}

/* ------------------------------------------------ the hidden account gives up the visible slot it is not using
 * 1.6.9 parked every background account on the selected account's rectangle and relied on setVisible(false) alone to
 * keep it out of the way (old-main.js:29740-29743, the code this module ports). On Windows a WebContentsView is a
 * child window, and a child window whose hide did not reach the HWND still covers what is under it — Chromium's own
 * occlusion tracker then answers `document.visibilityState === "hidden"` for the page underneath, which is the
 * account the user is trying to read. Measured in run 46494328177: pane `signal-ci-multi-2` was declared visible,
 * Electron's `getVisible()` said shown, its rectangle was the rail's {0,126,784,419}, the page had painted (191
 * characters of text, hit-test fine) — and it read hidden for the whole 6s the harness waited, while pane 1 sat at
 * exactly the same rectangle. macOS ran the same five accounts in the same run and never reported it, so the flag
 * was right on both platforms and only Windows lost the picture.
 *
 * The answer this module first reached was geometry: move a hidden pane outside the content box so nothing it might
 * still be painting can cover the account on screen. That is what run 46547422907 measured as fatal — an
 * off-screen child window is not composited, so a pane that had never painted could never be shown into — and the
 * real protection was never the rectangle but the child stack: the account on screen belongs on top of it, which is
 * what stepAsidePane and the raise in syncVisibility do. What is left here is the fallback for a build that gives
 * this process no content view to reorder, where the geometry is the only lever that can keep a pane from covering
 * the reader. The size is kept in every case, so returning to an account is not a reflow.
 */
function parkHiddenPane(view, id, log) {
  let box = null;
  try {
    box = typeof view.getBounds === "function" ? view.getBounds() : null;
  } catch (error) {
    log.warn(`inprocess pane (${id}) has no readable rectangle to park: ${error?.message ?? error}`);
    return false;
  }
  const width = Math.max(1, Math.round(Number(box?.width) || 1));
  const height = Math.max(1, Math.round(Number(box?.height) || 1));
  if (box && box.x <= -width) return false;
  try {
    view.setBounds({ x: -width, y: 0, width, height });
    // Counted and timed, because moving a pane out of the content box is the lever that can cost it a surface, and
    // a pane that boots slowly is the symptom it could plausibly cause. `__haituoAside` says which lever it was.
    view.__haituoParkCount = (view.__haituoParkCount || 0) + 1;
    view.__haituoParkedAt = Date.now();
    return true;
  } catch (error) {
    log.warn(`inprocess pane (${id}) could not be moved out of the visible slot: ${error?.message ?? error}`);
    return false;
  }
}
/* ------------------------------------------------ the first hide of a pane is a step aside, not a move off screen
 * `views::View::SetVisible` is a no-op when the flag already matches the request, and on Windows a child window that
 * is created *while invisible* is never handed a surface: runs 46502219856, 46512013351 and 46529710946 each ended
 * with the selected pane reported as `widget:"shown"` on the rail's own rectangle while its page answered
 * `{"painted":0,"stopped":true,"visibility":"hidden"}` for as long as the harness waited — not one requestAnimationFrame
 * callback ever arrived, so there was never a visibility notification for it to have missed. The flag, the resize and
 * the re-attach rungs all ran and none of them could undo it: a widget born hidden stays hidden, and attaching it to
 * the content view again does not buy it a first frame.
 *
 * The first answer was to park the pane off screen and leave it shown, and run 46547422907 falsified it with the
 * readout that had been added for exactly that question. Every one of the four never-shown panes said the same thing
 * about itself while it waited — `inprocess pane (signal-ci-multi-3) parked visible off screen says of itself:
 * {"painted":0,"stopped":true,"visibility":"hidden",…}` — and the pane the rail then picked stayed `page=background`
 * through `repair=flag > resize > re-attach(done)`. A child window drawn outside the content box is not composited
 * either, so the geometry move destroyed the very surface the park existed to buy, and the account the user switched
 * to inherited a widget that had never been drawn.
 *
 * So a pane gives up the visible slot with the *stack*, not the rectangle: it keeps the rail's rectangle and moves
 * under the account the user is reading. Electron exposes no getter for the child order, but adding a view again is
 * the documented way to place it — `addChildView(view)` puts it on top, `addChildView(view, 0)` at the bottom, and a
 * view already contained is moved rather than duplicated. Being at the top is what protects the reading account from
 * a hide that never reached its HWND, which is the complaint run 46494328177 actually measured (pane 1 and pane 2 on
 * one rectangle, the hidden one standing on the shown one); being inside the content box is what lets Chromium
 * composite the pane at all. Off-screen parking survives only as the fallback for a build that gives this process no
 * stack to reorder, because there the rectangle is the only lever left.
 *
 * Parking is only half of it, and run 46537550736 is the proof: every pane came up `born:"warm"` and the selected one
 * still answered `painted:0 / visibilityState:"hidden"`, because a parked pane's flag is already up and the rail's
 * show was therefore a no-op. The other half is syncVisibility forcing a real hide/raise for a pane it is bringing on
 * screen when Electron already holds the flag up — and raising it in the stack while it is down, so it comes back on
 * top of everything. See `forced` there.
 *
 * `PANE_WARM_MS` is the checkpoint at which a never-shown pane is asked what its own page saw and is then hidden for
 * real. The answer is written to the log and is *not* a condition on the hide. Run 46552205155 is why: the readout
 * came back `{"painted":0,"stopped":true,"visibility":"hidden"}` for every parked pane, which is exactly what a child
 * window sitting *under* the account on screen must say — being covered is the goal, not a fault — and an earlier
 * revision of this file treated that answer as proof that hiding was unsafe and left the flag up. Three parked panes
 * therefore stayed visible on the rail rectangle with `declared=false widget=shown`, the picked account was buried
 * under its own neighbours, and the step failed on `visibility` for the same reason run 46494328177 failed: the pane
 * the user is reading cannot paint while something opaque stands on it. That same run is the positive control for
 * hiding, too — `signal-ci-multi-1` was parked behind, hidden at its checkpoint, raised by the rail, and answered
 * `visibility:"visible"` with a real screenshot, so hide-then-raise is a working transition and the parked panes have
 * no excuse to stay up.
 *
 * The stamps carry this into the log: `__haituoBornVisible` (left shown instead of hidden at birth),
 * `__haituoParkedBehind` (parked inside the content box, under the shown pane), `__haituoAside` ("stack" or
 * "offscreen" — which lever moved it out of the way), `__haituoWarmTruth` (what it said about being drawn while it
 * waited), `__haituoWarmHide` (the callback scripts/pane-visibility.test.cjs fires instead of waiting four seconds)
 * and `__haituoHiddenAt`.
 */
const PANE_WARM_MS = 4000;

/* ---------------------------------------------------------------------- who is standing on top of whom
 * `setBounds` moves a child window and nothing else: two panes on the same rectangle are ordered by the content
 * view's child list, which this process cannot read back because Electron gives no getter (see paneWitness). Adding
 * a view again is the documented way to place it — index omitted puts it on top, index 0 puts it at the bottom — so
 * every decision about who may cover whom goes through here, and a build with no content view to reorder answers
 * `false` instead of pretending the pane moved.
 */
function stackPane(contentView, view, index, log, id) {
  if (!contentView || typeof contentView.addChildView !== "function") return false;
  try {
    index === undefined ? contentView.addChildView(view) : contentView.addChildView(view, index);
    return true;
  } catch (error) {
    log?.warn?.(`inprocess pane (${id}) could not be moved in the child stack: ${error?.message ?? error}`);
    return false;
  }
}

/* ------------------------------------------------------- the account that is not on screen steps aside
 * Two levers, in the order they are worth trying: the child stack (the rectangle stays, so returning to the account
 * is not a reflow and the pane stays inside the box Chromium composites) and, only when there is no stack to
 * reorder, the geometry (out of the content box, which is fatal to a pane that has never painted but is still the
 * only thing left that cannot stand on the account he is reading). Returns the lever it used, or null.
 */
function stepAsidePane(view, id, log, stack) {
  if (typeof stack === "function" && stack(0)) {
    view.__haituoAside = "stack";
    view.__haituoSteppedAt = Date.now();
    return "stack";
  }
  return parkHiddenPane(view, id, log) ? (view.__haituoAside = "offscreen", "offscreen") : null;
}

function parkWarmPane(view, id, log, { warmMs = PANE_WARM_MS, timers = { setTimeout }, stack = () => false } = {}) {
  let alive = false;
  try {
    alive = !!view.webContents && !view.webContents.isDestroyed();
  } catch {
    alive = false;
  }
  if (!alive) return false;
  /* Already parked is already parked: syncVisibility runs on every resize frame, and asking the content view to
   * move a child window that is already at the bottom would be a per-frame reorder for no new fact. The flag is
   * still re-asserted, because that write is a no-op inside Electron when nothing changed.
   */
  const alreadyParked = view.__haituoParkedBehind === true && view.__haituoAside === "stack";
  try {
    // Under first, so nothing this pane paints while it waits can stand on the account he is reading; then the flag
    // goes up, which is the condition Chromium needs for a surface at all.
    alreadyParked || stepAsidePane(view, id, log, stack);
    view.setVisible(true);
  } catch (error) {
    log.warn(`inprocess pane (${id}) could not be parked behind the shown pane: ${error?.message ?? error}`);
    return false;
  }
  view.__haituoBornVisible = true;
  view.__haituoParkedBehind = true;
  view.__haituoParkedVisibleAt = Date.now();
  if (view.__haituoWarmTimer !== undefined) return true; // one pending hide per pane, however many syncs ask for it
  view.__haituoWarmHide = () => {
    view.__haituoWarmTimer = undefined;
    try {
      // Selected again while it warmed, or torn down with its profile: either way nothing is hidden here.
      if (view.__haituoVisible || !view.webContents || view.webContents.isDestroyed()) return;
      /* The hide always lands. A pane parked under the account on screen is *expected* to report
       * `painted:0 / visibilityState:"hidden"` — run 46552205155 measured that, then treated it as a compositing
       * failure and left three parked panes visible on the rail, which buried the account the user had switched to
       * and failed the step on `visibility`. Whether it painted while covered is a fact for the log, not a condition
       * for the hide: the only pane that has to paint is the one on top, and the one on top is raised from this
       * hidden-and-under state by the rail, which the same run shows working.
       */
      const painted = Number(view.__haituoWarmTruth?.painted);
      view.setVisible(false);
      stepAsidePane(view, id, log, stack);
      view.__haituoHiddenAt = Date.now();
      log.info(`inprocess pane (${id}) parked behind the shown pane hid at its checkpoint (page said painted=${Number.isFinite(painted) ? painted : "unreadable"}, visibility=${view.__haituoWarmTruth?.visibility ?? "?"})`);
    } catch (error) {
      log.warn(`inprocess pane (${id}) could not be hidden after warming: ${error?.message ?? error}`);
    }
  };
  const handle = timers.setTimeout(view.__haituoWarmHide, warmMs);
  handle?.unref?.();
  view.__haituoWarmTimer = handle;
  /* Whether a pane that sits behind the account on screen is composited at all is the one thing only a real Windows
   * run can say, and nothing else in the log records it: by the time the rail picks the pane the parking is over. So
   * the parked pane is asked once, before the checkpoint, what its own page sees. `painted>0` means a covered child
   * window still gets a surface; `painted:0` means Chromium stopped drawing it because it is covered, which is the
   * intended state of a parked pane. Either way the hide lands — this read exists to explain a switch that fails, not
   * to decide whether to hide.
   *
   * One bounded read per pane, never a loop, and it says nothing when the page has already been picked up.
   */
  const probe = () => {
    view.__haituoWarmProbe = undefined;
    try {
      if (view.__haituoVisible || !view.webContents || view.webContents.isDestroyed()) return;
    } catch {
      return;
    }
    readPageFrameTruth(view).then(truth => {
      view.__haituoWarmTruth = truth;
      log.info(`inprocess pane (${id}) parked behind the shown pane says of itself: ${JSON.stringify(truth)}`);
    }, () => {});
  };
  const probeHandle = timers.setTimeout(probe, Math.max(200, Math.min(900, warmMs - 500)));
  probeHandle?.unref?.();
  view.__haituoWarmProbe = probeHandle;
  return true;
}

/* -------------------------------------------------- the shown pane's own word about being seen
 * `view.__haituoVisible` is what this process asked for and `view.getVisible()` is what Electron holds; neither is
 * what the user sees. The page itself is the only witness for the last step, and `executeJavaScript` reaches it from
 * the main process without a new protocol (js/haituo-child-routes.js:157 already runs JS in this same page for the
 * chat appearance). The read is bounded because a pane that is hung must not be able to hang the main process, and a
 * repair that cannot make the page visible after three tries is written down with the main process's own witness
 * instead of being retried forever — flickering an account the user is reading is worse than a logged failure.
 */
const PANE_REPAIR_DELAYS = [120, 400, 1200];
/* One action per delay, cheapest first, and the name of each is written into the log so a later run can be read as an
 * experiment rather than as a retry loop:
 *   0 "flag"      — drop the visible flag and raise it again. The only thing the embedding side truly owns.
 *   1 "resize"    — plus a 1px height nudge taken while the pane is hidden and restored before it comes back, because
 *                   a size change is what forces Chromium to recompute a RenderWidgetHostView's visibility.
 *   2 "re-attach" — plus removeChildView/addChildView, which tears the child window down and builds it again.
 * Run 46502219856 is the reason this is a ladder: the flag toggle ran three full times, the pane kept saying hidden,
 * and the screenshot the harness captured on failure shows the account painted normally. Repeating the one action we
 * already knew had failed was not a repair plan; three escalating actions with their names logged is the measurement
 * that says which of them, if any, makes Chromium agree.
 */
const PANE_REPAIR_RUNGS = [ "flag", "resize", "re-attach" ];

function readPageVisibility(view, timeoutMs = 900) {
  const contents = view?.webContents;
  if (!contents || contents.isDestroyed?.() || typeof contents.executeJavaScript !== "function") return Promise.resolve("gone");
  return new Promise(resolve => {
    let settled = false;
    const finish = value => { if (!settled) { settled = true; resolve(value) } };
    const timer = setTimeout(() => finish("unreadable"), timeoutMs);
    const done = value => { clearTimeout(timer); finish(typeof value === "string" && value ? value : "unreadable") };
    try {
      Promise.resolve(contents.executeJavaScript(`document.visibilityState`, true)).then(done, () => { clearTimeout(timer); finish("unreadable") });
    } catch (error) {
      clearTimeout(timer);
      finish("unreadable");
    }
  });
}

/* The two readings that tell "Chromium is not producing frames for this pane" from "it paints the pane and only the
 * visibility push is missing", plus the renderer's own journal of the pushes it received (js/haituo-boot.js installs
 * it in the same payload as the identity). `painted` counts real requestAnimationFrame callbacks: a renderer the
 * browser considers hidden stops getting them, so painted 3 with visibilityState "hidden" means the compositor and
 * the flag disagree, and painted 0 means the child window is genuinely not being drawn. The journal says whether the
 * document ever received a visibility notification at all.
 *
 * Run 46520964203's first reading came back `frame:"unreadable"` on Windows while the same pane answered
 * `document.visibilityState` three times — which is what a page-side deadline written inside the rAF callback looks
 * like when no callback ever arrives: the promise cannot settle, so "not composited" and "cannot execute script"
 * collapse into one word. The budget therefore now runs on a page timer as well, and the three answers are distinct:
 * `painted>0` composited, `painted:0` with `stopped:true` not composited, `"unreadable"` no script execution at all.
 */
function readPageFrameTruth(view, timeoutMs = 1400) {
  const contents = view?.webContents;
  if (!contents || contents.isDestroyed?.() || typeof contents.executeJavaScript !== "function") return Promise.resolve("gone");
  const expression = "(async()=>{let painted=0,stopped=false;const began=performance.now();"
    + "await new Promise(resolve=>{let settled=false;const done=()=>{if(settled)return;settled=true;resolve()};"
    + "const tick=()=>{painted+=1;if(painted>=3)return done();requestAnimationFrame(tick)};"
    + "requestAnimationFrame(tick);setTimeout(()=>{stopped=painted<3;done()},300)});return {painted,stopped,"
    + "visibility:document.visibilityState,focus:document.hasFocus(),ms:Math.round(performance.now()-began),"
    + "journal:(window.__haituoVisibilityJournal||[]).slice(-8)}})()";
  return new Promise(resolve => {
    let settled = false;
    const finish = value => { if (!settled) { settled = true; resolve(value) } };
    const timer = setTimeout(() => finish("unreadable"), timeoutMs);
    const done = value => { clearTimeout(timer); finish(value && typeof value === "object" ? value : "unreadable") };
    try {
      Promise.resolve(contents.executeJavaScript(expression, true)).then(done, () => { clearTimeout(timer); finish("unreadable") });
    } catch (error) {
      clearTimeout(timer);
      finish("unreadable");
    }
  });
}

/* One rung of the ladder, executed against a pane the page still calls hidden. Everything happens with the flag
 * down and the flag is raised again at the end, so the user never sees a resize or a re-attach. The label that comes
 * back says what was really applied — "resize(no rectangle)" and "re-attach(no seam)" are failures of the escalation,
 * not of the flag toggle, and a log that could not tell them apart would send the next reader after the wrong layer.
 */
async function applyPaneRepair(view, rung, { sleep, reattach }) {
  const label = PANE_REPAIR_RUNGS[Math.min(rung, PANE_REPAIR_RUNGS.length - 1)];
  let box = null;
  if (rung > 0) {
    try { box = typeof view.getBounds === "function" ? view.getBounds() : null } catch { box = null }
  }
  view.setVisible(false);
  await sleep(0);
  // Two different reasons to stop raising it, and they are not the same sentence: the rail may have picked another
  // account (the user moved on) or the pane may be gone (the account was stopped).
  if (!view.__haituoVisible) return { bail: "no-longer-selected", label };
  if (view.webContents?.isDestroyed?.()) return { bail: "gone", label };
  let applied = label;
  if (rung > 0) {
    const rect = box && Number.isFinite(Number(box.width)) && Number.isFinite(Number(box.height))
      ? { x: Math.round(Number(box.x)) || 0, y: Math.round(Number(box.y)) || 0, width: Math.max(1, Math.round(box.width)), height: Math.max(1, Math.round(box.height)) }
      : null;
    if (!rect) applied = `${label}(no rectangle)`;
    else try {
      view.setBounds({ ...rect, height: Math.max(1, rect.height - 1) });
      await sleep(0);
      view.setBounds(rect);
    } catch (error) {
      applied = `${label}(threw ${String(error?.message ?? error).slice(0, 60)})`;
    }
  }
  if (rung > 1) {
    if (typeof reattach !== "function") applied = `${label}(no seam)`;
    else try {
      applied = `${label}(${await reattach() === false ? "no content view" : "done"})`;
    } catch (error) {
      applied = `${label}(threw ${String(error?.message ?? error).slice(0, 60)})`;
    }
  }
  view.setVisible(true);
  return { bail: null, label: applied };
}

function repairPaneVisibility(view, id, log, options = {}) {
  const { timers = { setTimeout }, read = readPageVisibility, frame = readPageFrameTruth, delays = PANE_REPAIR_DELAYS, describe = null, reattach = null } = options;
  if (view.__haituoRepair) return view.__haituoRepair;
  const sleep = ms => new Promise(resolve => timers.setTimeout(resolve, ms));
  const operation = (async () => {
    let attempts = 0;
    let last = "unknown";
    const trail = [];
    for (const [ index, delay ] of delays.entries()) {
      await sleep(delay);
      if (!view.__haituoVisible) return { attempts, last, outcome: "no-longer-selected", trail };
      if (!view.webContents || view.webContents.isDestroyed?.()) return { attempts, last, outcome: "gone", trail };
      last = await read(view);
      attempts += 1;
      if (last === "visible") {
        if (attempts > 1) {
          // The repair that worked is the most interesting pane in the run: its frame count and journal are the
          // comparison the failing platform needs, and a pane the user is reading pays this one bounded read.
          view.__haituoFrameTruth = await frame(view);
          log.info(`inprocess pane (${id}) became visible after ${attempts - 1} visibility repair(s): ${trail.join(" > ")}: frame=${JSON.stringify(view.__haituoFrameTruth)}`);
        }
        return { attempts, last, outcome: "visible", trail };
      }
      if (last !== "hidden") return { attempts, last, outcome: "unreadable", trail };
      // Each rung is one action, escalated per attempt; the first rung is the drop-and-raise this repair has always
      // owned and the two that follow are the ones that give Chromium a reason to recompute the child window.
      const step = await applyPaneRepair(view, index, { sleep, reattach });
      trail.push(step.label);
      view.__haituoRepairTrail = trail.slice();
      if (step.bail) return { attempts, last, outcome: step.bail, trail };
    }
    let witness = null;
    try {
      witness = typeof describe === "function" ? describe() : null;
    } catch {}
    /* The last thing asked of a pane nobody believes is whether it is being drawn at all, and the answer is kept on
     * the view so the harness's own witness carries it into the failure too.
     */
    const truth = await frame(view);
    view.__haituoFrameTruth = truth;
    log.warn(`inprocess pane (${id}) is declared visible but its own page still reads document.visibilityState="hidden" after ${attempts} read(s) and ${trail.length} repair(s) [${trail.join(" > ")}]: frame=${JSON.stringify(truth)}`);
    /* And the witness itself, one line per pane: the boot logger cuts a message at 912 characters, which is how run
     * 46529710946 lost panes three to five of a five-account step — the whole point of the row is to say which pane
     * was covering which. Short form, nothing omitted, no JSON pasted across a boundary that eats it. */
    log.warn(`inprocess pane (${id}) witness: selected=${witness?.selected ?? "(none)"}, geometry=${JSON.stringify(witness?.geometry ?? null)}, root=${JSON.stringify(witness?.root?.bounds ?? null)}, rootVisible=${witness?.root?.visible ?? "?"}, minimized=${witness?.root?.minimized ?? "?"}, focused=${witness?.root?.focused ?? "?"}, count=${witness?.paneCount ?? 0}, visiblePanes=${witness?.visiblePanes ?? "?"}`);
    for (const row of (Array.isArray(witness?.panes) ? witness.panes : []).slice(0, 8)) {
      log.warn(`inprocess pane (${id}) witness row: ${row.id} declared=${row.declared} widget=${row.widget} born=${row.born ?? "?"} page=${row.page ?? "?"} rect=${row.bounds ? `${row.bounds.x},${row.bounds.y},${row.bounds.width},${row.bounds.height}` : "(none)"} overlap=${row.overlap} repair=${row.repair ?? "none"}`);
    }
    return { attempts, last, outcome: "hidden", trail };
  })().catch(error => {
    log.warn(`inprocess pane (${id}) visibility repair stopped: ${error?.message ?? error}`);
    return { attempts: 0, last: "error", outcome: "error" };
  }).then(result => {
    if (view.__haituoRepair === operation) view.__haituoRepair = undefined;
    return result;
  });
  view.__haituoRepair = operation;
  return operation;
}

/* ------------------------------------------------------- 31402 haituoApplyNativeSignalAppearance */
const nativeCssKeys = new WeakMap();
async function applyNativeAppearance(win, cfg, log) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  const mode = cfg.nativeTheme === "light" ? "light" : "dark";
  const size = Math.max(12, Math.min(24, Number(cfg.chatFontSize) || 15));
  let css = `.module-message__text,.MessageText,.module-message-body__text,.CaishengMessageTranslation__result{font-size:${size}px!important;line-height:1.4!important}`;
  if (/^#[0-9a-f]{6}$/iu.test(cfg.chatTextColor || "")) css += `.module-message__text,.module-message__text *,.MessageText,.MessageText *,.CaishengMessageTranslation__result{color:${cfg.chatTextColor}!important;-webkit-text-fill-color:${cfg.chatTextColor}!important}`;
  for (const [ direction, color ] of [ [ "incoming", cfg.incomingBubbleColor ], [ "outgoing", cfg.outgoingBubbleColor ] ]) {
    if (/^#[0-9a-f]{6}$/iu.test(color || "")) css += `.module-message__container--${direction}{background:${color}!important;background-image:none!important}`;
  }
  try {
    const oldKey = nativeCssKeys.get(win.webContents);
    if (oldKey) await win.webContents.removeInsertedCSS(oldKey);
    nativeCssKeys.set(win.webContents, await win.webContents.insertCSS(css));
    await win.webContents.executeJavaScript(`document.documentElement.style.colorScheme=${JSON.stringify(mode)};document.body.classList.toggle('dark-theme',${mode === "dark"});document.body.classList.toggle('light-theme',${mode === "light"});`);
  } catch (error) {
    log.warn(`Native appearance could not be applied: ${error?.message}`);
  }
}

/* ======================================================================== SQL database key */
/* 30258-30340 of the splice (`function Fv` + `function Iv`). This is NOT Signal's getSQLKey: upstream's own
 * version (1594 bytes in the official bundles/main.js) has no profile gate, no preserved recovery key, no
 * round-trip verification and no encrypt-throw guard. Those five behaviours are what scripts/key-recovery.test.cjs
 * pins — a child must never rewrite the shared config with its own per-userData safeStorage key (that is the
 * same single-writer rule as persistNow(), and it is what left files permanently undecryptable), and a boot that
 * needed the recovery key must not delete it. check-signal-frozen.py forbids putting this back into bundles/**,
 * so it lives here and reaches the core through the injection layer.
 *
 * deps mirrors the splice's borrowed locals so the retargeted suite drives the real function:
 *   electron.safeStorage / electron.app.isPackaged, crypto, log, profile, readConfig(ud), writeConfig(fd),
 *   isLinux, SafeStorageBackendChange, SafeStorageDecryptionError, decryptionChoice(Lv).
 */
function generateDatabaseKey(deps) {
  deps.log.info(`key/initialize: Generating new encryption key, since we did not find it on disk`);
  return deps.crypto.randomBytes(32).toString(`hex`);
}

function getSQLKey(deps) {
  const {electron, log, crypto, profile, readConfig, writeConfig} = deps;
  const isLinux = deps.isLinux ? deps.isLinux() : false;
  let needsPersist = false;
  const storedKey = readConfig(`key`);
  const encryptedKey = readConfig(`encryptedKey`);
  const previousBackend = isLinux ? readConfig(`safeStorageBackend`) : undefined;
  const currentBackend = isLinux && electron.safeStorage.getSelectedStorageBackend ? electron.safeStorage.getSelectedStorageBackend() : undefined;
  // The profile term is the whole point of porting this region: only signal-main may rewrite the shared key.
  const canEncrypt = (electron.app.isPackaged || !process.env.GENERATE_PRELOAD_CACHE) && profile === `signal-main` && electron.safeStorage.isEncryptionAvailable() && (!isLinux || currentBackend !== `basic_text`);
  if (isLinux && typeof previousBackend == `string` && previousBackend !== currentBackend) {
    console.error(`Detected change in safeStorage backend, can't decrypt DB key (previous: ${previousBackend}, current: ${currentBackend})`);
    throw new deps.SafeStorageBackendChange({ currentBackend: String(currentBackend), previousBackend });
  }
  if (profile !== `signal-main` && typeof encryptedKey == `string` && encryptedKey) {
    // A sub-account decrypts with its own key and never touches the recovery-key bookkeeping below: rewriting
    // `key`/`encryptedKey` from a child is exactly what made the file unreadable for everyone else.
    try {
      const key = electron.safeStorage.decryptString(Buffer.from(encryptedKey, `hex`));
      if (!key) throw Error(`getSQLKey: safeStorage returned an empty key`);
      return key;
    } catch (error) {
      if (typeof storedKey == `string`) return storedKey;
      throw error;
    }
  }
  let decrypted;
  let usedRecovery = false;
  if (typeof encryptedKey == `string` && encryptedKey) {
    if (!canEncrypt) throw Error(`Can't decrypt database key`);
    log.info(`getSQLKey: decrypting key`);
    const startedAt = Date.now();
    try {
      decrypted = electron.safeStorage.decryptString(Buffer.from(encryptedKey, `hex`));
      if (!decrypted) throw Error(`getSQLKey: safeStorage returned an empty key`);
      log.info(`getSQLKey: decrypted key in ${Date.now() - startedAt}ms`);
    } catch (error) {
      if (typeof storedKey != `string`) {
        log.warn(`getSQLKey: safeStorage decryption failed after ${Date.now() - startedAt}ms and no recovery key is available`);
        throw error;
      }
      log.warn(`getSQLKey: safeStorage decryption failed after ${Date.now() - startedAt}ms; using preserved recovery key`);
      decrypted = storedKey;
      usedRecovery = true;
    }
    if (typeof storedKey == `string`) {
      if (decrypted === storedKey) {
        log.info(`getSQLKey: recovery key verified`);
        !usedRecovery && process.platform !== `darwin` && writeConfig(`key`, void 0);
      } else {
        log.warn(`getSQLKey: decrypted modern key mismatch with legacy key`);
        if (deps.decryptionChoice() === `quit`) throw new deps.SafeStorageDecryptionError;
        decrypted = storedKey;
        usedRecovery = true;
      }
    }
    if (isLinux && previousBackend == null) {
      log.info(`getSQLKey: saving safeStorageBackend: ${currentBackend}`);
      writeConfig(`safeStorageBackend`, currentBackend);
    }
  } else if (typeof storedKey == `string`) {
    decrypted = storedKey;
    needsPersist = canEncrypt;
    needsPersist ? log.info(`getSQLKey: migrating key`) : log.info(`getSQLKey: using legacy key`);
  } else {
    log.warn(`getSQLKey: got key from config, but it wasn't a string`);
    decrypted = generateDatabaseKey({ crypto, log });
    needsPersist = true;
  }
  if (needsPersist && canEncrypt) {
    log.info(`getSQLKey: updating encrypted key in the config`);
    // P1-07: an encryptString throw (keychain locked mid-boot) must not kill startup — it degrades to the same
    // "keep the plaintext recovery key" path as a failed round-trip.
    let blob = null;
    try {
      blob = electron.safeStorage.encryptString(decrypted);
    } catch (error) {
      log.warn(`getSQLKey: safeStorage encrypt threw; keeping plaintext recovery key`);
    }
    // Only trust safeStorage after a round-trip check, and never drop the recovery key on unsigned macOS builds
    // or on any boot that already needed it; dropping it would brick the database forever. It goes on the next
    // boot where decryption genuinely succeeds. A throwing round-trip counts as a failed check, not a crash.
    let verified = false;
    try {
      verified = !!(blob?.length && electron.safeStorage.decryptString(blob) === decrypted);
    } catch (error) {
      log.warn(`getSQLKey: safeStorage round-trip check threw; keeping plaintext recovery key`);
    }
    if (verified) {
      writeConfig(`encryptedKey`, blob.toString(`hex`));
      if (process.platform === `darwin` || usedRecovery) {
        log.info(usedRecovery ? `getSQLKey: keeping plaintext recovery key after a decryption failure` : `getSQLKey: keeping plaintext recovery key for unsigned macOS builds`);
        writeConfig(`key`, decrypted);
      } else {
        log.info(`getSQLKey: dropping plaintext key once the encrypted key is stored`);
        writeConfig(`key`, void 0);
      }
      if (isLinux && currentBackend) {
        log.info(`getSQLKey: saving safeStorageBackend: ${currentBackend}`);
        writeConfig(`safeStorageBackend`, currentBackend);
      }
    } else {
      log.warn(`getSQLKey: safeStorage round-trip failed; keeping plaintext recovery key`);
      writeConfig(`key`, decrypted);
    }
  } else if (needsPersist) {
    log.info(`getSQLKey: updating plaintext key in the config`);
    writeConfig(`key`, decrypted);
  }
  if (!decrypted) throw Error(`getSQLKey: no usable database key`);
  return decrypted;
}

/* ============================================================================ attach handler */
/* 29055 haituoAttachWebviewHandler. Exported so scripts/wa-attach-handler.test.cjs runs the real handler:
 * the parked suite asserted the outer webPreferences are hardened *before* the session is configured, and that
 * a bootstrap validation throw blocks the outer event without producing a second (TDZ) error. */
function createAttachHandler(deps) {
  const electron = deps.electron;
  const bootstrap = deps.bootstrap;
  const bySession = deps.workspaceBySession ?? new WeakMap();
  const log = deps.log ?? console;
  const crypto = require("node:crypto");
  const appDir = deps.appDir ?? APP_DIR;
  // Old 29011 `n.W(partition)` resolved a partition through Signal's workspace registry. That chunk is frozen
  // publisher code, so the same identity is read off the partition naming convention our own UI writes
  // (`persist:caisheng-<platform>-<workspaceId>`); an unrecognised partition stays unrecognised and is denied.
  const workspaceFor = deps.workspaceFor ?? (partition => {
    const match = /^persist:caisheng-(whatsapp|telegram)-(.+)$/u.exec(String(partition || ""));
    return match ? { platformId: match[1], id: match[2], workspaceId: match[2] } : null;
  });
  function mediaPermissionCheckHandler(contents, permission, _origin, details) {
    // 29043: audio-only within 8s of a user gesture. A blanket false here would veto getUserMedia before the
    // request handler ever ran, which is what killed voice capture in WhatsApp panels.
    if (permission === "notifications") return true;
    if (permission === "media") {
      const mediaTypes = details?.mediaTypes ?? [];
      return mediaTypes.includes("audio") && !mediaTypes.includes("video") && Date.now() - Number(contents?.haituoLastGestureAt ?? 0) < 8000;
    }
    return false;
  }
  function mediaPermissionHandler(event, permission, callback, details) {
    if (permission === "notifications") return callback(true);
    return callback(mediaPermissionCheckHandler(event, permission, null, details));
  }
  return function haituoAttachWebviewHandler(e, t, r) {
    let hostname = "", attachedWorkspaceId = "";
    try {
      const attachedUrl = new URL(r.src ?? "");
      hostname = attachedUrl.hostname;
      attachedWorkspaceId = attachedUrl.searchParams.get("haituoWorkspace") ?? "";
    } catch {
      e.preventDefault();
      return;
    }
    if (![ "web.whatsapp.com", "web.telegram.org" ].includes(hostname)) {
      e.preventDefault();
      return;
    }
    const workspace = workspaceFor(r.partition ?? "");
    const platform = hostname === "web.whatsapp.com" ? "whatsapp" : "telegram";
    if (workspace?.platformId !== platform) {
      e.preventDefault();
      return;
    }
    const workspaceId = String(attachedWorkspaceId || workspace?.id || workspace?.workspaceId || r.partition || "");
    hostname === "web.whatsapp.com" && workspaceId && (t.additionalArguments = [ ...(t.additionalArguments ?? []), `--haituo-canvas-profile=${crypto.createHash("sha256").update("haituo-canvas-v1:" + workspaceId).digest("hex")}` ]);
    workspaceId && (bySession.set(electron.session.fromPartition(r.partition ?? ""), workspaceId), t.additionalArguments = [ ...(t.additionalArguments ?? []), `--caisheng-web-workspace=${workspaceId}` ]);
    // P0-01 ordering: harden the plain webPreferences object first — it is not a WebContents, and treating it
    // as one threw a TypeError that aborted all of the UA/permission/header setup below.
    t.nodeIntegration = false;
    t.nodeIntegrationInWorker = false;
    t.contextIsolation = true;
    t.sandbox = true;
    t.preload = path.join(appDir, "js", "caisheng-webview-preload.js");
    electron.session.fromPartition(r.partition ?? "").setPermissionRequestHandler(mediaPermissionHandler);
    if (platform === "whatsapp") {
      // A throw here is handled by the caller on the outer event (see attachWebview in install()).
      bootstrap.prepare(t, r);
      bootstrap.installSession(electron.session.fromPartition(r.partition ?? ""), r.src);
      const whatsappSession = electron.session.fromPartition(r.partition ?? "");
      whatsappSession.preconnect({ url: `https://web.whatsapp.com`, numSockets: 6 });
      whatsappSession.setUserAgent(WHATSAPP_USER_AGENT, "zh-CN,zh");
      whatsappSession.setPermissionCheckHandler(mediaPermissionCheckHandler);
      whatsappSession.setPermissionRequestHandler(mediaPermissionHandler);
      whatsappSession.webRequest.onBeforeSendHeaders((headersEvent, done) => {
        const headers = headersEvent.requestHeaders;
        headers["User-Agent"] = WHATSAPP_USER_AGENT;
        headers["Accept-Language"] = "zh-CN,zh;q=0.9";
        headers["sec-ch-ua"] = `"Chromium";v="140", "Google Chrome";v="140", "Not=A?Brand";v="24"`;
        headers["sec-ch-ua-mobile"] = "?0";
        headers["sec-ch-ua-platform"] = `"Windows"`;
        done({ requestHeaders: headers });
      });
    }
  };
}

/* =========================================================================== crash isolation */
/* 639 `le`. Exported for scripts/wa-crash-isolation.test.cjs: a managed guest exit must be isolated (warned, then
 * recovered by haituo-wa-bootstrap's own reload ladder) while Signal's own renderers keep fatal reporting.
 *
 * Why owning the emitter slot is the whole point of this function. Run 46529710946, macOS step 13: the step log ends
 * with our own isolation line, then
 *   Render process is gone: Error: Reason: killed, Exit Code: 2
 *       at EventEmitter.<anonymous> (bundles:///main.js:12:2286)
 *       at EventEmitter.emit (node:events:521:24)
 *       at WebContents.<anonymous> (node:electron/js2c/browser_init:2:107248)
 * and nothing after it: the fixture's 2 s heartbeat, its 250 ms loop probe and its app-level witness all went silent,
 * the report froze at 15,009 ms and the launcher waited to 90,000 ms. A process that is merely awaiting keeps
 * servicing its timers, so that listener did not fail to answer — it never came back. At that address the frozen
 * core holds `oe(...)`, which is `dialog.showMessageBoxSync(...)` followed by `app.exit(1)`: a modal nobody clicks in
 * CI blocks the main loop forever. One WhatsApp guest dying took the product down with it.
 *
 * 1.6.9 could not do that, because 1.6.9 *edited* the function. Its splice lived inside bundles/main.js at
 * `const le = () => {`, so the app had exactly one render-process-gone listener and its `owns()` branch replaced the
 * fatal path. The injection layer may not touch bundle bytes, so now two listeners exist, and Node settles what
 * that means: `EventEmitter.prototype.emit` copies the handler array before calling anything in it, so neither a
 * return value, nor a throw, nor `stopImmediatePropagation()` inside our listener can stop the sibling that was
 * already queued — the first draft of this rewrite assumed they could, and that assumption is what the suite pins
 * now. A veto is only available before the emit, at registration time, so this takes the registration over:
 *   - listeners already on `app` for the event are absorbed into a private chain and removed from the emitter;
 *   - `on/addListener/prependListener/once/prependOnceListener` are wrapped so a listener registered afterwards —
 *     which is where the core's own `le()` lands — joins that chain in registration order instead of the emitter;
 *   - this dispatcher is then the only listener the emitter holds, and it walks the chain for every death it does not
 *     own with the original arguments, so the core's dialog and exit keep working unchanged for Signal's renderers;
 *   - `removeListener/off` are wrapped too, so anything that unregisters what it registered still finds its entry.
 * A death in a guest this layer owns stops here, exactly as it did in 1.6.9. `seam`, `absorbed` and `delegated` ride
 * in the warn line so a shipped run proves the takeover instead of asserting it: `seam=absorbed absorbed=0` at a
 * crash means nothing was ever handed to the core, and `seam=direct` means the emitter refused the wrapping and this
 * isolation is as weak as the one that hung step 13.
 *
 * The fingerprint (kind, id, page path — never a query, a cookie or a credential) is written by the one handler that
 * demonstrably runs, and it goes inside the message rather than in a second argument: this process' logger is
 * `warn: message => note("layer: " + message)` (haituo-boot.js) and drops everything after the first, which is also
 * why run 46529710946's `{reason, exitCode}` never reached anyone.
 */
function installCrashIsolation(deps) {
  const waBootstrap = deps.waBootstrap ?? require("./haituo-wa-bootstrap.js");
  const EVENT = "render-process-gone";
  const counts = { isolated: 0, reported: 0, absorbed: 0, delegated: 0, seam: "direct" };
  const fingerprint = contents => {
    const parts = [];
    try {
      parts.push(`type=${String(contents?.getType?.() || "unknown")}`);
      parts.push(`id=${contents?.id ?? "none"}`);
    } catch {
      parts.push("type=(unreadable)");
    }
    try {
      const url = String(contents?.getURL?.() || "");
      parts.push(`page=${((url.split("?")[0].split("#")[0]) || "(none)").slice(-60)}`);
    } catch {
      parts.push("page=(unreadable)");
    }
    return parts.join(" ");
  };
  /* The listeners this layer stands in front of, kept in the order they were registered on `app`. */
  const chain = [];
  const detach = entry => { const at = chain.indexOf(entry); at >= 0 && chain.splice(at, 1); };
  const absorb = (fn, { prepend = false, once = false } = {}) => {
    const entry = { fn, once };
    entry.wrapper = (...args) => { entry.once && detach(entry); fn(...args); };
    prepend ? chain.unshift(entry) : chain.push(entry);
    counts.absorbed += 1;
    return entry;
  };
  const dispatcher = (...args) => {
    const contents = args[1];
    const { reason, exitCode } = args[2] || {};
    // 1.6.9 gated on the reason before doing anything at all, so an ordinary teardown stays silent here too —
    // including for the absorbed chain, which is why that return comes first.
    if (reason === "clean-exit") return;
    if (waBootstrap.owns(contents)) {
      counts.isolated += 1;
      deps.log.warn(`WhatsApp guest renderer exited; isolated recovery: ${fingerprint(contents)}, reason=${reason}, exitCode=${exitCode}, seam=${counts.seam}, absorbed=${counts.absorbed}`);
      return; // the chain is not entered: this guest belongs to this layer, and its reload ladder owns the aftermath
    }
    counts.reported += 1;
    deps.onFatal(`Render process is gone`, Error(`Reason: ${reason}, Exit Code: ${exitCode}; ${fingerprint(contents)}`));
    for (const entry of [...chain]) { counts.delegated += 1; entry.wrapper(...args); }
  };
  const app = deps.electron.app;
  const raw = {};
  for (const name of ["on", "listeners", "removeAllListeners", "removeListener"]) {
    raw[name] = typeof app?.[name] === "function" ? app[name].bind(app) : null;
  }
  if (!raw.on) {
    counts.seam = "none";
    deps.log.warn(`WhatsApp crash isolation not installed: the app object exposes no on(), so no guest death can be gated`);
    return counts;
  }
  /* 1. Take the slot. Absorb first: if the core got here before this layer, its listener is already in the table and
   *    has to keep working for its own renderers. */
  /* `listeners()` is read defensively: a surface that answers with something other than an array — a stub, or a
   * future Electron object with a different shape — must not be able to throw here, because this runs during boot
   * and a throw takes the layer down with it. scripts/injection-layer.test.cjs drives exactly that bare surface. */
  let already = [];
  try {
    const listed = raw.listeners ? raw.listeners(EVENT) : [];
    if (Array.isArray(listed)) already = listed;
  } catch {}
  for (const fn of already) fn !== dispatcher && absorb(fn);
  raw.removeAllListeners?.(EVENT);
  raw.on(EVENT, dispatcher);
  /* 2. Stand in front of later registrations of this one event. Wrapped after step 1 so the `on` used above is still
   *    the emitter's own, and every other event keeps its original behaviour untouched. */
  for (const [name, opts] of [["on", {}], ["addListener", {}], ["prependListener", { prepend: true }],
                              ["once", { once: true }], ["prependOnceListener", { prepend: true, once: true }]]) {
    const original = app[name];
    if (typeof original !== "function") continue;
    try {
      app[name] = function (event, fn) {
        if (event !== EVENT || typeof fn !== "function") return original.apply(this, arguments);
        absorb(fn, opts);
        return this;
      };
      counts.seam = "absorbed";
    } catch {
      /* A sealed emitter. There is nothing to hide here: isolation then degrades to the exact best-effort that hung
       * run 46529710946, and the warn line reports seam=direct so no one reads a later green step as a passing one. */
    }
  }
  for (const name of ["removeListener", "off"]) {
    const original = app[name];
    if (typeof original !== "function") continue;
    try {
      app[name] = function (event, fn) {
        if (event !== EVENT) return original.apply(this, arguments);
        const at = chain.findIndex(entry => entry.fn === fn || entry.wrapper === fn);
        at >= 0 && chain.splice(at, 1);
        original.apply(this, arguments);
        return this;
      };
    } catch {}
  }
  return counts;
}

/* ------------------------------------------------------------------------ reading the core's own answers
 * Ask this process' own publisher handlers for the answer a renderer would get from `ipcRenderer.sendSync`,
 * without a renderer. Electron's ipcMain is an EventEmitter whose event only needs a writable `returnValue`, so
 * emitting with a stand-in event reads the same values Signal hands its own window — the only way owned code can
 * reach the renderer config and the i18n tables, which live inside the bundle's module scope.
 *
 * `askSync` waits for the answer (8.36.0's `get-config` handler is `async`); `readSync` answers immediately and
 * reports whether the handler settled, for a sendSync path that gets no second chance to reply. Each emits once,
 * and askSync settles on the first write — the core registers each of these channels exactly once, so there is no
 * later write to wait for, and waiting for one is impossible for a handler that answers on a microtask.
 */
function syncEvent(sender) {
  let value;
  let settled = false;
  return {
    event: {
      sender,
      senderFrame: { url: String(sender?.getURL?.() || backgroundUrl()) },
      reply: () => {},
      get returnValue() { return value },
      set returnValue(next) { value = next; settled = true },
    },
    get settled() { return settled },
    get value() { return value },
  };
}

function readSync(ipcMain, channel, sender) {
  const probe = syncEvent(sender);
  try {
    ipcMain.emit(channel, probe.event);
  } catch (error) {
    return { ok: false, error, value: undefined };
  }
  return { ok: probe.settled, value: probe.value };
}

function askSync(ipcMain, channel, sender, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let done = false;
    let timer;
    const finish = (settle, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      settle(value);
    };
    const probe = syncEvent(sender);
    // Swap the plain accessor for one that resolves the promise, then emit: a handler that sets returnValue
    // synchronously and one that awaits first both land here, which is what replaces the splice's
    // `const config = await haituoBuildRendererConfig()`.
    Object.defineProperty(probe.event, "returnValue", {
      configurable: true,
      get: () => undefined,
      set: next => finish(resolve, next),
    });
    timer = setTimeout(() => finish(reject, Error(`no answer within ${timeoutMs}ms`)), timeoutMs);
    try {
      ipcMain.emit(channel, probe.event);
    } catch (error) {
      finish(reject, error);
    }
  });
}

/* --------------------------------------------------------------------------- this process' own data root
 * app.getPath('userData') is the directory js/haituo-boot.js redirects for a child profile, and the one answer
 * both the readiness probe below and the diagnostics report need to agree on. Every read is optional-chained and
 * wrapped: this release has already been measured missing an Electron accessor the layer assumed (webContents.is-
 * Sandboxed, see js/haituo-contents.js), so a missing or throwing getPath must cost a log line, not the install.
 */
function ownUserData(ctx) {
  try {
    return String(ctx?.electron?.app?.getPath?.("userData") || "");
  } catch {
    return "";
  }
}

/* ========================================================================= "our own backend is up"
 * One implementation of the moment 1.6.9 spliced as `await Vv` (sql.initialize), because two halves of this
 * release need it and they must not drift: installChildSide()'s announce (below) and js/haituo-boot.js's
 * WhatsApp guest fixture, which may only replace the app's own attach handler once the core is really running.
 * Both read the same two facts — the publisher's `ipcMain.on('get-config')` exists and this process' own
 * `sql/db.sqlite` was created — because a boolean here is a claim about the shipped app, so it has to be a
 * measurement. `dir`/`sqlFile`/`handlers` come back with it so a failure can be named instead of asserted.
 */
const SQL_BACKEND_FILE = path.join("sql", "db.sqlite");
function backendState(ctx, fsImpl) {
  const dir = ownUserData(ctx);
  let handlers = 0;
  try {
    handlers = Number(ctx?.electron?.ipcMain?.listenerCount?.("get-config") || 0);
  } catch {
    handlers = 0;
  }
  let database = false;
  try {
    database = Boolean(dir) && Boolean(fsImpl?.existsSync?.(path.join(dir, SQL_BACKEND_FILE)));
  } catch {
    database = false;
  }
  return { up: Boolean(dir) && handlers > 0 && database, dir, sqlFile: dir ? path.join(dir, SQL_BACKEND_FILE) : "", handlers };
}
function backendIsUp(ctx, fsImpl) {
  return backendState(ctx, fsImpl).up;
}

/* ============================================================================ child-side half */
/* 28591-28659, the `$u !== signal-main` message listener. Runs in every child main process. */
function installChildSide(deps) {
  const proc = deps.process;
  const ctx = deps.ctx;
  const backend = deps.backend;
  const log = deps.log;
  const fs = deps.fs ?? require("node:fs");
  const timers = deps.timers ?? { setTimeout, clearTimeout };
  // installChildSide() is idempotent per process: the relay, its state and its stamp guard are created once, so a
  // re-install (boot re-entry, or a suite that captures the live pipe listener) keeps writing into — and reading
  // freshness from — the very object the attached listener closes over.
  const state = ctx.childSideState ?? {
    heartbeat: Date.now(), snapshot: null, version: 0, orphanExitStarted: false, dispatches: 0,
    readySent: false, readyTrigger: "", readyError: "", readyAttempts: 0, readyFailures: new Set(),
  };
  // A re-install finds a state object from before these fields existed; the announce retry below needs them.
  state.readyFailures ??= new Set();
  state.readyAttempts ??= 0;
  if (state.relay) {
    // Same process, same pipe listener: keep the relay and its guard, adopt only the newest ctx so the frame
    // still reaches the live settings layer and renderer broadcast of this install.
    state.relay.ctx = ctx;
    return state.relay;
  }
  const pendingRequests = deps.pendingRequests ?? new Map();
  // Each process owns its own monotonic stamp (see createConfigVersion). The relay adopts the newest ctx so a
  // re-install still reaches the live settings layer and renderer broadcast; the guard and the snapshot stay.
  const configVersion = state.configVersion ?? deps.configVersion ?? createConfigVersion();
  state.configVersion = configVersion;
  const current = () => relay.ctx ?? ctx;

  const acceptPushedSettings = value => {
    // 31684: this process never reads translation-settings.json (its safeStorage key belongs to its own
    // userData dir), so the pushed snapshot IS its config. A frame carrying a lower __v than the guard has
    // already honoured is stale and loses; an unstamped frame carries no claim of being current, so it only
    // counts as fresh while nothing stamped has been accepted yet (seedChild/publishGlobalSettings always
    // attach __v, so production pushes are stamped). The guard — not `state.snapshot` — is the freshness memory:
    // an empty `{__v}` push must not disarm it for the next stale frame.
    const pushedVersion = typeof value.config?.__v == "number" ? value.config.__v : 0;
    if (pushedVersion < configVersion.current) return false;
    state.version = configVersion.bump(pushedVersion);
    // 31687: `Zp = {...value.config}` — Zp was the splice's module-level settings object, and in a child every
    // `$p()` read returned it (25796). haituo-settings.js keeps the equivalent as its private `snapshot`, which
    // childSnapshot() spreads into a *new* object on each call, so this layer cannot install the pushed frame
    // there; it holds it here instead and hands it to everything that needs it. ctx.pushedSettings is the seam
    // boot installs with create({pushedSettings}) so ctx.settings.read()/childSnapshot() answers with the push
    // instead of with defaults. describe().missing stays honest about a harness that supplies no such seam.
    state.snapshot = { ...value.config };
    try {
      if (current().pushedSettings) current().pushedSettings(state.snapshot);
    } catch (error) {
      log.warn(`haituo: child pushed settings hand-off failed: ${String(error?.message || error)}`);
    }
    try {
      current().electron.nativeTheme.themeSource = state.snapshot.nativeTheme === "light" ? "light" : "dark";
    } catch (error) {
      log.warn(`haituo: child native theme switch failed: ${String(error?.message || error)}`);
    }
    // The renderer still only ever sees the redacted copy — the push is trusted between processes, not toward
    // the page (STORE-03).
    try {
      const payload = current().settings.redact(state.snapshot);
      for (const contents of current().electron.webContents.getAllWebContents()) {
        try {
          contents.isDestroyed() || contents.send(`caisheng:translation-config-changed`, payload);
        } catch {}
      }
    } catch (error) {
      log.warn(`haituo: child settings broadcast failed: ${String(error?.message || error)}`);
    }
    return true;
  };

  const windowGlue = require("./haituo-window-glue.js").installChildGlue({
    electron: ctx.electron,
    platform: process.platform,
    ownWindow: () => current().mainWindow(),
    applyAppearance: (win, frame) => applyNativeAppearance(
      { webContents: win?.webContents, isDestroyed: () => !!win?.isDestroyed?.() }, frame, log),
    /* old-main.js:28640 — the geometry frame also carries the appearance, and 1.6.9 merged it into the child's
     * settings object before broadcasting. Same here: merge, then reuse the push path that already knows how to
     * redact and reach every webContents. */
    broadcastConfig: frame => acceptPushedSettings({
      config: { ...state.snapshot, ...frame, __v: state.version },
    }),
    log,
  });
  state.windowGlue = windowGlue;

  proc.on("message", value => {
    if (!value || typeof value != "object") return;
    const electron = current().electron;
    const Z = current().mainWindow();
    if (windowGlue.onMessage(value)) { state.heartbeat = Date.now(); return; }
    if (process.env.HAITUO_INPROCESS === "1" && value.type === `haituo-bridge-stop`) {
      state.heartbeat = Date.now();
      electron.app.quit();
      return;
    }
    if (process.env.HAITUO_INPROCESS === "1" && value.type === `haituo-bridge-invoke`) {
      if (!backend) return;
      state.dispatches += 1;
      const send = payload => { try { proc.send?.(payload) } catch {} };
      const event = { sender: Z?.webContents, senderFrame: { url: backgroundUrl() }, reply(channel, ...args) { Z?.webContents.send(channel, ...args) } };
      Promise.resolve()
        .then(() => backend.dispatch(value.channel, value.args || [], event))
        .then(result => {
          if (value.channel === `signal-app-loaded`) proc.send?.({ type: `haituo-bridge-renderer-ready` });
          send({ type: `haituo-bridge-result`, requestId: value.requestId, ok: true, result });
        })
        .catch(error => {
          log.error(`inprocess IPC failed (${value.channel}): ${error?.message || error}`);
          send({ type: `haituo-bridge-result`, requestId: value.requestId, ok: false, error: String(error?.message || error) });
        });
      return;
    }
    if (value.type === `haituo-global-settings-ack`) {
      const waiting = pendingRequests.get(value.requestId);
      if (!waiting) return;
      timers.clearTimeout(waiting.timer);
      pendingRequests.delete(value.requestId);
      value.ok ? waiting.resolve({ ok: true }) : waiting.reject(Error(value.error || `设置同步失败`));
      return;
    }
    if (value.type === `haituo-global-settings-update` && value.config) return acceptPushedSettings(value);
    if (value.type === `caisheng-soft-refresh` || value.type === `caisheng-heartbeat`) { state.heartbeat = Date.now(); return; }
  });

  /* ------------------------------------------------------- the "backend is up" frame the parent waits for
   * 1.6.9 spliced six lines into Signal's own `ready` handler, immediately after `await Vv` (sql.initialize) and
   * its error check, in the same statement that ends with the core's own fsync list:
   *   let {error: f} = await Vv; if (f) { X.error(`sql.initialize was unsuccessful; returning early`); … return }
   *   … if(HAITUO_INPROCESS===`1` && $u!==`signal-main`){const config=await haituoBuildRendererConfig();
   *     process.send?.({type:`haituo-bridge-ready`,config,sync:{'locale-data':Q().messages,…}})}
   *   … await ry([`config.json`,`sql/db.sqlite`,`sql/db.sqlite-wal`,`sql/db.sqlite-shm`])
   * So the moment 1.6.9 used was "this process' own SQLCipher file exists". `bundles/main.js` is byte-frozen now,
   * so the same facts are read through the publisher's public channels (see syncEvent above) and the same moment
   * is observed from the outside: `<userData>/sql/db.sqlite` is what that await produces, and it cannot exist
   * before the core's sql.initialize resolves without error.
   *
   * Choosing a different moment is what killed the embedded pane. The first port triggered on the renderer's
   * `signal-app-loaded`, on the assumption the renderer only sends it once SQL opened. Measured against this
   * release's bytes that assumption is wrong twice over: the sender is `bundles/preload/main.js` code unit
   * 4055348 (`logAppLoadedEvent:({processedCount:e})=>u.ipcRenderer.send('signal-app-loaded',…)`), it is called
   * from code unit 6767004 — inside `onEmpty`, which first waits on `waitForEmptyEventQueue()`, i.e. an
   * authenticated socket and a drained MessageReceiver — and nothing outside that function sends the frame.
   * A freshly created child profile has no socket and no queue, so it never reaches it: run 46402442363 printed
   * only "signal-ci-inprocess never reported signal-app-loaded in 20s", the parent's view stayed blank
   * ("Embedded pages seen: []"), and the pane's own 25s line named the missing announce.
   */
  const READY_CHANNELS = [ "get-config", "locale-data", "locale-display-names", "country-display-names", "OS.getClassName", "get-user-data-path" ];
  // The file the core's own fsync list names right after sql.initialize: proof the database opened, not a guess
  // that it will. It is relative to the userData this process was given — which is the child's own directory,
  // because js/haituo-boot.js redirects it before the bundle resolves its paths.
  const SQL_FILE = SQL_BACKEND_FILE;
  // Checked every 250ms for up to two minutes: a first launch has to create the schema, and a slow disk on the
  // Windows runner measured 4-6s from process start to the ready handler finishing. The limit only exists so the
  // failure gets a sentence instead of silence.
  const SQL_WATCH_STEP = 250;
  const SQL_WATCH_LIMIT = 120000;
  // Announce attempts are spaced further apart than the file check: `get-config` builds the whole renderer
  // config, and while the backend is still cold it can take seconds to answer. Retrying that every 250ms would
  // stack reads on a busy process; every 2s still opens the account within one keystroke of it becoming ready.
  const SQL_RETRY_AFTER = 2000;
  function sqlBackendIsUp() {
    // Both halves of the check live in backendIsUp now, so the announce and the WhatsApp fixture can never
    // disagree about what "the core is running" means. `fs` is this install's own (stubbed by
    // scripts/bridge-ready-handshake.test.cjs), which is what keeps the pinned suite driving the real region.
    return backendIsUp(ctx, fs);
  }
  // One sentence per distinct reason, however many announce attempts make it. The watch below retries, and a log
  // that repeats the same failure every two seconds buries the one line that matters.
  const fail = message => {
    state.readyError = message;
    if (!state.readyFailures.has(message)) {
      state.readyFailures.add(message);
      log.warn(`haituo: ${message}`);
    }
  };
  async function announceBackendReady(trigger) {
    if (state.readySent) return false;
    const ipcMain = ctx.electron?.ipcMain;
    if (!ipcMain) { fail("child cannot announce its backend: this process has no ipcMain"); return false }
    const contents = current().mainWindow()?.webContents;
    const sync = {};
    let config;
    // Read at once rather than in sequence: the channels are independent reads of the same backend, and a child
    // that answered them one by one would hold the embedded view blank for as long as the slowest handler is cold.
    const outcomes = await Promise.allSettled(READY_CHANNELS.map(channel => {
      // A channel this release does not register is not an error — 8.36.0's own preload never asks for
      // `locale-display-names`, for example — so don't spend the timeout or a warning line on it. It is recorded,
      // because the embedded page will not have that table and the log should say which ones were skipped.
      if (!ipcMain.listenerCount?.(channel)) return Promise.resolve({ skipped: true });
      return askSync(ipcMain, channel, contents).then(value => ({ value }));
    }));
    const skipped = [];
    outcomes.forEach((outcome, index) => {
      const channel = READY_CHANNELS[index];
      if (outcome.status === "rejected") {
        fail(`child could not read ${channel} for its embedded view: ${String(outcome.reason?.message || outcome.reason)}`);
        return;
      }
      if (outcome.value?.skipped) { skipped.push(channel); return }
      if (channel === "get-config") config = outcome.value.value;
      else sync[channel] = outcome.value.value;
    });
    if (skipped.length) log.info(`haituo: ${ctx.profile} has no ${skipped.join(", ")} handler in this build, so its embedded view loads without it`);
    if (!config || typeof config.userDataPath !== "string") {
      // Leave readySent false: the renderer can load later (a slow first start), and a second attempt is the only
      // way the account ever opens. bridge.ready() rejects a config without a userDataPath for the same reason.
      fail("inprocess backend not announced: get-config gave no userDataPath, so no embedded view can load");
      return false;
    }
    state.readySent = true;
    state.readyTrigger = trigger;
    if (!sendToChild(proc, { type: "haituo-bridge-ready", config, sync }, log)) {
      // Not sent means the account is still blank, so readySent goes back: the watch retries, and the parent can
      // only act on a frame that actually arrived.
      state.readySent = false;
      state.readyTrigger = "";
      fail(`inprocess backend is ready but its frame cannot reach the main process: ${pipeBlocked(proc) || "the send threw"}`);
      return false;
    }
    /* A legacy-mode account IS its own window, and the parent only sends it a geometry frame once the account is
     * in readyAccounts — which in 1.6.9 was the splice's own `caisheng-ready` (old-main.js:29825). Nothing in the
     * un-spliced child sent it, so a legacy account sat unready forever and the glue would have hidden it.
     */
    log.info(`inprocess backend SQL ready; renderer config prepared for ${ctx.profile} (${trigger})`);
    return true;
  }
  // The publisher registers its own `ipcMain.once('signal-app-loaded', …)` for its timing log; an extra `on`
  // listener is allowed and sees the same frame. Kept because for a busy account it is the better proof — it
  // means the whole app connected — but it is not the proof this process can rely on, so it is not the only one.
  // One announce at a time, whichever trigger asked for it: `readySent` is only set once the frame is built, so
  // two triggers landing in the same tick would otherwise each read the channels and hand the parent two frames
  // for one account.
  let announceInFlight = null;
  function tryAnnounce(trigger) {
    if (state.readySent || announceInFlight) return Promise.resolve(false);
    state.readyAttempts += 1;
    announceInFlight = announceBackendReady(trigger)
      .catch(error => { fail(`child backend announce threw: ${String(error?.message || error)}`); return false })
      .finally(() => { announceInFlight = null });
    return announceInFlight;
  }
  try {
    ctx.electron?.ipcMain?.on?.("signal-app-loaded", () => {
      tryAnnounce("signal-app-loaded");
    });
  } catch (error) {
    log.warn(`haituo: child cannot watch signal-app-loaded: ${String(error?.message || error)}`);
  }
  // The authority, then: look for the database the core's own `await sql.initialize()` produces and announce when
  // it is there. Polling rather than a filesystem watch because the file is created inside a directory this
  // process made at startup, and fs.watch on Windows has been measured to miss the create.
  //
  // A failed attempt does not end the watch. The first version of this returned as soon as it tried, so one cold
  // answer from `get-config` — measured in run 46397524964, where the parent then logged "Embedded pages
  // seen: []" — left the account blank for the rest of its life with no further attempt. The file condition is
  // cheap, so it is checked every SQL_WATCH_STEP; the announce itself is retried at SQL_RETRY_AFTER because a
  // backend that is still warming up answers slowly, and tryAnnounce keeps the attempts from overlapping.
  let sqlWaited = 0;
  let sinceAttempt = SQL_RETRY_AFTER;
  const watchForSql = () => {
    if (state.readySent) return;
    sinceAttempt += SQL_WATCH_STEP;
    if (sinceAttempt >= SQL_RETRY_AFTER && sqlBackendIsUp()) {
      sinceAttempt = 0;
      tryAnnounce(SQL_FILE);
    }
    sqlWaited += SQL_WATCH_STEP;
    // Measured, not worked around: run 46402442363 let the parent's gate time out on a blank pane with nothing to
    // say about the child, so a child that never opened its database has to name what it waited for.
    if (sqlWaited >= SQL_WATCH_LIMIT) {
      if (!state.readyError) {
        state.readyError = `no ${SQL_FILE} within ${SQL_WATCH_LIMIT / 1000}s`;
        log.warn(`haituo: ${ctx.profile} never opened ${SQL_FILE}: its own SQLCipher database did not initialise, so no embedded view can load`);
      } else {
        // The database was there and the announce kept failing; say which, rather than blaming the file.
        log.warn(`haituo: ${ctx.profile} gave up announcing its backend after ${SQL_WATCH_LIMIT / 1000}s: ${state.readyError}`);
      }
      return;
    }
    timers.setTimeout(watchForSql, SQL_WATCH_STEP).unref?.();
  };
  timers.setTimeout(watchForSql, SQL_WATCH_STEP).unref?.();

  proc.on("disconnect", () => {
    // 28656: the parent owns this process; if the pipe dies, leave rather than orphan a Signal backend.
    if (state.orphanExitStarted) return;
    state.orphanExitStarted = true;
    current().electron.app.exit(0);
  });

  const relay = { ctx, configVersion, pendingRequests, requestGlobalSettings: config => requestGlobalSettings(proc, pendingRequests, timers, log, config) };
  // Carried on the state object so the next installChildSide() finds the same relay instead of a second one.
  // The counters are read through `state`, never copied, or a re-install would report frozen values.
  Object.defineProperty(relay, 'snapshot', { get: () => state.snapshot, enumerable: true });
  Object.defineProperty(relay, 'version', { get: () => state.version, enumerable: true });
  Object.defineProperty(relay, 'heartbeat', { get: () => state.heartbeat, enumerable: true });
  Object.defineProperty(relay, 'dispatches', { get: () => state.dispatches, enumerable: true });
  // The announce's own outcome, read live: a packaged run that shows a blank embedded pane has to be able to say
  // whether the child never decided it was ready, decided and could not read the channels, or sent and lost it.
  Object.defineProperty(relay, 'ready', {
    get: () => ({
      sent: state.readySent,
      trigger: state.readyTrigger,
      error: state.readyError,
      attempts: state.readyAttempts,
      database: ownUserData(ctx) ? path.join(ownUserData(ctx), SQL_FILE) : "",
    }),
    enumerable: true,
  });
  state.relay = relay;
  ctx.childSideState = state;
  return relay;
}

/* 31650: ask the single writer to persist on our behalf. Rejects after 10s rather than hanging a save. */
function requestGlobalSettings(proc, pendingRequests, timers, log, config) {
  const requestId = `${proc.pid}-${++requestGlobalSettings.sequence}`;
  return new Promise((resolve, reject) => {
    const timer = timers.setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(Error(`设置同步超时，请重试`));
    }, 10000);
    pendingRequests.set(requestId, { resolve, reject, timer });
    try {
      proc.send({ type: `haituo-global-settings-request`, requestId, config }, error => {
        if (!error) return;
        timers.clearTimeout(timer);
        pendingRequests.delete(requestId);
        reject(error);
      });
    } catch (error) {
      timers.clearTimeout(timer);
      pendingRequests.delete(requestId);
      reject(error);
    }
    void log;
  });
}
requestGlobalSettings.sequence = 0;

/* =============================================================================== main process */
function installMain(ctx) {
  const electron = ctx.electron;
  const {app, ipcMain} = electron;
  const log = ctx.log;
  const inprocess = process.env.HAITUO_INPROCESS === "1";
  const bridgeRoutes = [];
  const channels = [];
  const notes = [];
  const viewSecurity = require("./haituo-inprocess-view-security.js");
  const mediaModule = require("./haituo-signal-media.js");

  const children = new Map;
  // The stamp installMain compares an incoming child frame against — one per main process, like `HaituoConfigVersion`.
  const configVersion = ctx.configVersion ?? createConfigVersion();
  const readyAccounts = new Set;
  const focusedSignals = new Set;
  const lastWindowPayload = new Map;
  const captchaPending = new Map;
  const refreshPromises = new Map;
  const stopPromises = new Map;
  const pendingSettings = new Map;
  const views = new Map;
  const sender = new Map;
  const pendingInvoke = new Map;
  const configs = new Map;
  const syncData = new Map;
  const workspaceBySession = new WeakMap();

  /* --------------------------------------------------- the core's sendSync answers, retargeted per account
   * 1.6.9 spliced `const profile=globalThis.caishengBridge?.configFor?.(e); e.returnValue=profile || await …` into
   * the publisher's own handlers for the channels its preload reads with sendSync (old-main.js:1170759), so a page
   * embedded in this process got its own account's config and translations instead of the shell's.
   * `bundles/main.js` is byte-frozen now, so the same authority is taken from outside: Signal registers those
   * handlers when its bundle loads, which happens after boot installs this layer, so wrapping ipcMain.on lets our
   * listener be registered immediately after each of the publisher's. Electron runs listeners in registration
   * order, so ours gets the last word on `event.returnValue` — and only for a sender that is one of our views.
   * The shell window and every other page keep Signal's own answer.
   */
  const SYNC_CHANNELS = new Set([ "get-config", "locale-data", "locale-display-names", "country-display-names", "OS.getClassName", "get-user-data-path" ]);
  const syncListeners = new Map();
  function embeddedSyncAnswer(event, channel) {
    // Same three maps bridge.configFor/bridge.syncFor read below (29697), reached through the contents id the
    // sender map records in registerView — so an embedded page and a bridge route can never disagree.
    const account = sender.get(event?.sender?.id);
    if (!account) return;
    const config = configs.get(account);
    const sync = syncData.get(account) || {};
    const answer = channel === "get-config" ? config
      : channel === "get-user-data-path" ? config?.userDataPath
      : sync[channel];
    if (answer === undefined) {
      // bridge.ready() is what fills both maps and it is the only thing that loads a view's URL, so asking before
      // it means the invariant broke. Signal's own answer then stands — the shell's config — which is a wrong
      // account on screen rather than a blank one, and it has to be written down somewhere a person can read.
      log.warn(`embedded account ${account} asked ${channel} before its backend answered: it is being served the shell's own ${channel}`);
      return;
    }
    event.returnValue = answer;
  }
  try {
    const realOn = ipcMain.on.bind(ipcMain);
    const realRemove = (channel, fn) => {
      try {
        typeof ipcMain.removeListener === "function" && ipcMain.removeListener(channel, fn);
      } catch {}
    };
    ipcMain.on = (channel, fn) => {
      const result = realOn(channel, fn);
      if (SYNC_CHANNELS.has(channel)) {
        // Re-append on every registration: if the core registers the channel twice, ours must still be last.
        const previous = syncListeners.get(channel);
        previous && realRemove(channel, previous);
        const ours = event => embeddedSyncAnswer(event, channel);
        syncListeners.set(channel, ours);
        realOn(channel, ours);
      }
      return result;
    };
    // Two load orders are possible and the port must work in both: this layer installed before the bundle
    // registers its handlers (the wrapper above catches it) or after (nothing will ever call ipcMain.on again for
    // that channel). For a channel the core already owns, append ours now so it is last and still answers.
    for (const channel of SYNC_CHANNELS) {
      if (syncListeners.has(channel) || !ipcMain.listenerCount?.(channel)) continue;
      const ours = event => embeddedSyncAnswer(event, channel);
      syncListeners.set(channel, ours);
      realOn(channel, ours);
    }
  } catch (error) {
    notes.push(`sendSync retarget: ${error.message}`);
  }
  let selectedAccount = null;
  let seq = 0;
  let settingsSeq = 0;
  let quitPending = false;
  let quitReady = false;

  const mainWindow = () => ctx.mainWindow();
  const currentSettings = () => ctx.settings.read();
  /* ------------------------------------------------ the 1.6.9 window glue, for a legacy-mode account
   * In-process panes cannot detach because they are not windows. A legacy account IS a window, so it needs the
   * three things 1.6.9 used to weld it to the shell (tmpsyn/old-main.js:28380/28476/28494/29125): the
   * caisheng-window geometry frame, the native owner/follower binding on Windows, and the macOS moveAbove plus the
   * 16 ms drag sync. Without this block a legacy account is a plain top-level window with no glue at all, which is
   * the "signal 全分离" the 1.7.6 macOS build showed.
   */
  const windowGlue = inprocess ? null : require("./haituo-window-glue.js").attachParent({
    electron,
    spawn: require("node:child_process").spawn,
    execFile: require("node:child_process").execFile,
    join: require("node:path").join,
    platform: process.platform,
    shellWindow: mainWindow,
    selectedAccount: () => selectedAccount,
    children: () => children,
    isReady: id => readyAccounts.has(id),
    settings: () => currentSettings(),
    sendToChild,
    log,
  });
  // The stamp the guard compares against is this process' own counter; when haituo-settings.js exposes a setter
  // for its private snapshot (ctx.installConfigVersion), every accepted save advances it too, so the two
  // __v sources can never drift apart.
  const trackVersion = candidate => {
    configVersion.bump(candidate);
    try {
      ctx.installConfigVersion && ctx.installConfigVersion(configVersion.current);
    } catch {}
  };

  /* --------------------------------------------------------------- 31668 publishGlobalSettings */
  function publishGlobalSettings(config) {
    // Children are trusted peers and can no longer decrypt the shared file (single-writer rule), so the real
    // config is pushed to them. Nothing here passes through redact() and nothing here logs a config: the
    // renderer continues to get its copy from settings.broadcast(), which does.
    if (!config) return;
    // The push IS the newest stamp, so the guard that judges the next child frame must know about it.
    if (typeof config.__v == "number") trackVersion(config.__v);
    for (const child of children.values()) sendToChild(child, { type: `haituo-global-settings-update`, config }, log);
  }

  function requestGlobalSettingsFromParent(config) {
    return requestGlobalSettings(process, pendingSettings, { setTimeout, clearTimeout }, log, config);
  }

  function seedChild(child) {
    const current = currentSettings();
    sendToChild(child, { type: `haituo-global-settings-update`, config: { ...current, __v: Math.max(configVersion.current, Number(current.__v) || 0) } }, log);
  }

  function handleSettingsRequest(child, message) {
    // 29810: the child asked us to persist. The authority on "newest" is this process' own guard — every stamped
    // frame accepted here and every snapshot published to a child raises it — so a frame stamped below it comes
    // from an older panel and is rejected rather than written over newer settings. Because a save always re-stamps
    // (nextVersion), the guard can never sit behind a stamp this window itself published, so rejecting by stamp
    // alone cannot lose a real change. An unstamped legacy patch makes no claim of being current at all, so it is
    // judged by whether this process has already honoured such a blind save once (configVersion.childAccepted):
    // the splice's HaituoConfigVersion left exactly that window open, and after it the newer stamp wins.
    // haituo-settings.js stamps its snapshots with a per-instance counter, which is why the harnesses seed this
    // guard through ctx.configVersion / publishGlobalSettings rather than assuming the two counts coincide.
    try {
      const incomingVersion = typeof message.config?.__v == "number" ? message.config.__v : null;
      if (incomingVersion === null ? configVersion.childAccepted === true : incomingVersion < configVersion.current) throw Error(`设置已被其他窗口更新，请重试`);
      const applied = ctx.settings.apply({ ...currentSettings(), ...message.config });
      if (applied?.ok === false) throw Error(applied.error || `设置保存失败`);
      // Only an accepted frame advances the guard, so a rejected stale frame can never lock out a newer one.
      // A stamped frame is tracked by what apply() actually published — never by the frame's own claim — so a
      // child cannot raise the authority that judges the next window just by naming a big number in its patch.
      // A blind legacy patch has nothing to be current against, so it may not move the cross-window guard either;
      // it only records that a blind save was honoured, which is what retires the next one.
      if (incomingVersion === null) configVersion.childAccepted = true;
      else trackVersion(applied?.snapshot?.__v ?? applied?.version ?? incomingVersion);
      sendToChild(child, { type: `haituo-global-settings-ack`, requestId: message.requestId, ok: true }, log);
    } catch (error) {
      sendToChild(child, { type: `haituo-global-settings-ack`, requestId: message.requestId, ok: false, error: String(error?.message || error) }, log);
    }
  }

  /* ---------------------------------------------------- 29697 globalThis.caishengBridge */
  const bridge = {
    childFor(event) {
      const id = sender.get(event?.sender?.id);
      return id && children.has(id) ? { id, child: children.get(id) } : null;
    },
    resolve(requestId, result) {
      const entry = pendingInvoke.get(requestId);
      entry && (pendingInvoke.delete(requestId), clearTimeout(entry.timer), entry.resolve(result));
    },
    reject(requestId, error) {
      const entry = pendingInvoke.get(requestId);
      entry && (pendingInvoke.delete(requestId), clearTimeout(entry.timer), entry.reject(new Error(error)));
    },
    focus(workspaceId) {
      const view = views.get(workspaceId);
      if (view?.__haituoVisible) view.webContents.focus();
    },
    viewFor(workspaceId) {
      const view = views.get(workspaceId);
      return view ? { webContents: view.webContents, isDestroyed: () => view.webContents.isDestroyed() } : null;
    },
    rendererReady(workspaceId) {
      const view = views.get(workspaceId);
      if (view) {
        viewSecurity.resetFocus(view.webContents);
        // A renderer that just booted is the moment its page's visibility state is sampled, so this is the other
        // point where "the shell says visible and the page says hidden" has to be repaired rather than accepted.
        bridge.syncVisibility(selectedAccount?.id, "create");
      }
    },
    configFor(event) {
      return configs.get(sender.get(event?.sender?.id));
    },
    syncFor(event, channel) {
      return syncData.get(sender.get(event?.sender?.id))?.[channel];
    },
    ready(workspaceId, config, sync) {
      const view = views.get(workspaceId);
      if (!view || !config || typeof config.userDataPath !== "string") return;
      configs.set(workspaceId, config);
      syncData.set(workspaceId, sync || {});
      if (!view.__haituoMedia) {
        // Wrapped on purpose: this runs inside child.on("message"), so an exception here would escape the pipe
        // listener and take the main window down, and it would do it after the account was otherwise ready to
        // show. Media attach is an enhancement; the embedded page loading is not.
        try {
          view.__haituoMedia = mediaModule.install(view.webContents.session, children.get(workspaceId));
          view.webContents.once("destroyed", () => view.__haituoMedia?.dispose());
        } catch (error) {
          log.warn(`inprocess media backend for ${workspaceId} could not attach: ${error?.message ?? error}`);
        }
      }
      view.__haituoBoot = { loadUrlAt: Date.now() };
      /* Stamped here rather than measured later, because run 46524251997's Windows lane died before pane
       * `signal-ci-multi-2` had a page to attach to — the harness's 65 s search gave up while the boot log says
       * panes 1, 3, 4 and 5 each reached `did-finish-load` first. Which pane is slow, and how long it spent hidden
       * and parked before anything painted, is the difference between "this Windows box boots five Signal cores
       * concurrently and the queue backs up" and "the second pane is special". One line per pane, and it is the
       * same line that already reports url, storage and partition.
       */
      view.webContents.loadURL(backgroundUrl()).catch(error => log.error(`inprocess view load failed: ${error.message}`));
    },
    push(workspaceId, channel, args) {
      views.get(workspaceId)?.webContents?.send(`haituo-child-push:${channel}`, { args: args || [] });
    },
    syncVisibility(selected, reason) {
      const root = mainWindow();
      for (const [ id, view ] of views) {
        const visible = !!(id === selected && root && !root.isDestroyed() && root.isVisible() && !root.isMinimized() && selectedAccount?.width > 0 && selectedAccount?.height > 0);
        if (visible) {
          const content = root.getContentBounds();
          const x = Math.max(0, Math.round(selectedAccount.x || 0));
          const y = Math.max(0, Math.round(selectedAccount.y || 0));
          const width = Math.max(1, Math.round(content.width - x - (selectedAccount.rightGap || 0)));
          const height = Math.max(1, Math.round(content.height - y - (selectedAccount.bottomGap || 0)));
          view.setBounds({ x, y, width, height });
        }
        const appearance = currentSettings();
        const signature = JSON.stringify([ appearance.nativeTheme, appearance.chatFontSize, appearance.chatTextColor, appearance.incomingBubbleColor, appearance.outgoingBubbleColor ]);
        if (view.__haituoAppearance !== signature && view.webContents.getURL().includes("background.html")) {
          view.__haituoAppearance = signature;
          applyNativeAppearance({ webContents: view.webContents, isDestroyed: () => view.webContents.isDestroyed() }, appearance, log);
        }
        const wasVisible = view.__haituoVisible;
        view.__haituoVisible = visible;
        /* Coming onto the rail means this pane has been raised, so the next time it leaves the rail it has to be put
         * under again — the lever is worth one reorder per transition, not one per sync. */
        if (visible) { view.__haituoShownAt = Date.now(); view.__haituoShownOnce = true; view.__haituoAside = undefined; }
        /* What Electron really holds, not what this process asked for. `views::View::SetVisible` does nothing when the
         * flag already says visible, and a show that is not a change of state is not a visibility notification: the
         * pane sits on the rail with the right rectangle and its page answers document.visibilityState === "hidden"
         * for as long as anything waits. Measured twice on Windows, and the second time it was this layer's own
         * doing — run 46477572027 with a pane born hidden, run 46537550736 with a pane parked visible by
         * parkWarmPane: the rail switched to it (syncVisibility with no reason) and `setVisible(true)` was a no-op
         * against a flag the parking had already raised, so the pane never got a first frame
         * (`painted:0, stopped:true`, one journal entry, `hidden@5706`, and `widget:"shown"` throughout).
         *
         * So a show is only skipped when Electron itself says the pane is already hidden — and the two events that
         * can desync a pane that is *already declared* shown (another account attached to the same content view, the
         * shell window coming back to the user) still get the drop-and-re-assert on the next tick. It is not done on
         * resize or drag: those fire every frame and the pane is already painted.
         */
        let flagUp = false;
        try { flagUp = typeof view.getVisible === "function" && view.getVisible() === true } catch { flagUp = false }
        const reassert = visible && wasVisible && (reason === "create" || reason === "focus" || reason === "show" || reason === "restore" || reason === "unminimize");
        // A pane the flag already holds up cannot be shown by asking for it to be up. This is the parked-warm pane
        // the rail just picked, and it needs the same real transition, not a no-op.
        const forced = visible && !wasVisible && flagUp;
        /* The two levers for who covers whom, read off the live window at the moment they are used rather than
         * cached: the shell can be rebuilt under us, and the raise above happens on a later tick than this sync.
         * The content view has no getter for the child order, so this is the only place that knows what it asked for.
         */
        const stack = index => {
          const host = mainWindow();
          return stackPane(host && !host.isDestroyed() ? host.contentView : null, view, index, log, id);
        };
        if (visible) view.__haituoForcedShow = forced; // the stamp describes the last show, never a past one
        if (reassert || forced) {
          forced && log.info(`inprocess pane (${id}) was already held visible, so showing it runs a real hide/raise instead of a flag that matched`);
          let hadFocus = false;
          try { hadFocus = view.webContents.isFocused() } catch {}
          view.setVisible(false);
          setImmediate(() => {
            /* Torn down between the two ticks is normal here — a pane whose profile was stopped or replaced. Reading
             * webContents on a destroyed view throws, and an uncaught throw on the immediate queue is a main-process
             * crash with nothing in the report, so the whole re-assert is allowed to fail quietly.
             */
            try {
              if (!view.__haituoVisible || view.webContents.isDestroyed()) return;
              /* On top before the flag goes up. A parked pane is by definition lying under the account that was on
               * screen until this tick, and Chromium calls an occluded page hidden (run 46494328177) — raising it
               * while it is invisible means the show lands on an unobstructed window instead of on a pane that is
               * drawn but not composited.
               */
              stack(undefined);
              view.setVisible(true);
              // Hiding a view can drop the text cursor with the paint. Put it back where it already was — and only
              // there: stealing focus out of the account rail on every window-focus event would be a new bug.
              if (hadFocus) view.webContents.focus();
            } catch {}
          });
          log.warn(forced
            ? `inprocess pane (${id}) visibility transition forced by the rail switch (the flag was already up)`
            : `inprocess pane (${id}) visibility re-asserted after ${reason ?? "an event"}`);
        } else if (visible) {
          /* Same rule as the forced path, once: the account being put on screen goes to the top of the child stack
           * before its flag goes up, so a pane behind it that kept painting through a lost hide cannot be the one
           * covering it (run 46494328177). A pane this process already calls shown is not moved again — syncVisibility
           * runs on every resize frame, and a per-frame reorder is a per-frame child-window rebuild, which is the
           * flicker the setVisible guard above exists to prevent.
           */
          wasVisible || stack(undefined);
          view.setVisible(true);
        } else if (!view.__haituoShownOnce) {
          /* A pane that has never been on screen is parked behind the account on screen instead of hidden, because
           * being hidden — or being drawn outside the content box, which is what run 46547422907 measured — leaves a
           * Windows child window with no surface at all and impossible to show into. Under the shown pane it is
           * inside the box, and under it is also where it cannot cover the account he is reading. See parkWarmPane. */
          parkWarmPane(view, id, log, { stack });
        } else {
          // Under first, then hidden: a pane that has painted owns a surface, so the hide reaches it, and the one
          // case where it does not (the flag is right and the HWND is not) is answered by the raise above. The
          // reorder is asked for once, not on every resize frame, and the flag write after it is a no-op when
          // nothing changed. Parking the account that is on screen would put the reader's own window off the rails.
          view.__haituoAside || stepAsidePane(view, id, log, stack);
          view.setVisible(false);
        }
        viewSecurity.publishFocus(view.webContents, visible && root.isFocused());
        if (visible && !wasVisible) {
          view.webContents.send(`haituo-child-push:activate`, { args: [] });
          view.webContents.focus();
        }
        // Ask the page whether it was believed: this is the only place the product learns that a pane it shows is
        // not the pane Chromium paints. Bounded, one loop per pane, and it never touches a pane that is hidden.
        visible && (reassert || !wasVisible) && repairPaneVisibility(view, id, log, {
          describe: paneWitness,
          /* The last rung: a child window that Chromium insists is occluded can be made from scratch instead, and
           * Views rebuilds the widget when the view comes back into the hierarchy. Detaching while the flag is
           * already down keeps the swap off screen; the ladder raises the flag again afterwards. Returns false when
           * this build gives no content view to detach from, which the repair writes into its log rather than
           * pretending the rung ran.
           */
          reattach: () => {
            const root = mainWindow();
            const contentView = root && !root.isDestroyed() ? root.contentView : null;
            if (!contentView || typeof contentView.removeChildView !== "function" || typeof contentView.addChildView !== "function") return false;
            contentView.removeChildView(view);
            contentView.addChildView(view);
            return true;
          },
        });
      }
    },
  };
  // Pinned by scripts/inprocess-view-lifecycle.test.cjs, which slices exactly this region out of the splice at
  // `register(workspaceId, view) { const contentsId=` up to `dispose(`. Electron can clear view.webContents
  // right after the destroyed event fires, so the handler must use the id captured at registration and must
  // only evict the registry entries while *this* view is still the registered one: an old view being torn
  // down must never delete the replacement profile's view or its config.
  function registerView(workspaceId, view) {
    const contentsId = view.webContents.id;
    /* One account, one pane. Replacing the registry entry alone used to leave the old view attached and hidden in the
     * same content slot — a child window with the rectangle of the account on screen, which is a memory leak, a blank
     * overlay and a candidate for "who is covering this pane". The destroyed handler below is already guarded so the
     * old view cannot evict the new registration, which is exactly the case scripts/inprocess-view-lifecycle.test.cjs
     * pins from the other side.
     */
    const previous = views.get(workspaceId);
    if (previous && previous !== view) {
      try {
        mainWindow()?.contentView?.removeChildView(previous);
      } catch (error) {
        log.warn(`inprocess view (${workspaceId}) could not be detached after replacement: ${error?.message ?? error}`);
      }
      const old = previous.webContents;
      if (old && typeof old.isDestroyed === "function" && !old.isDestroyed()) {
        sender.delete(old.id);
        try {
          old.close();
        } catch (error) {
          log.warn(`inprocess view (${workspaceId}) replacement left a page open: ${error?.message ?? error}`);
        }
      }
      log.info(`inprocess pane (${workspaceId}) replaced: the previous view was detached and closed`);
    }
    views.set(workspaceId, view);
    sender.set(contentsId, workspaceId);
    // Tell the injector (js/haituo-boot.js:inject) that this page is an embedded account rather than the shell.
    // Without it a child view got the shell's payload: window.Haituo.profile named the wrong account, a second
    // account rail was drawn inside the account it was supposed to switch, and pushConfig painted the main
    // account's 回译 switches over an account whose own settings resolve through sender.get(contentsId) below.
    view.webContents.__haituoChildProfile = workspaceId;
    view.webContents.once("destroyed", () => {
      sender.delete(contentsId);
      if (views.get(workspaceId) === view) {
        views.delete(workspaceId);
        configs.delete(workspaceId);
        syncData.delete(workspaceId);
      }
    });
  }
  function disposeView(workspaceId) {
    const view = views.get(workspaceId);
    if (view) {
      view.__haituoMedia?.dispose();
      // Same trap as registerView(): after close()/crash the getter may already be cleared by Electron.
      const contents = view.webContents;
      if (contents && typeof contents.isDestroyed === "function" && !contents.isDestroyed()) {
        sender.delete(contents.id);
        contents.close();
      }
      views.delete(workspaceId);
      configs.delete(workspaceId);
      syncData.delete(workspaceId);
      try {
        mainWindow()?.contentView?.removeChildView(view);
      } catch (error) {
        log.warn(`inprocess view detach failed: ${error?.message ?? error}`);
      }
    }
    for (const [ key, entry ] of pendingInvoke) {
      if (entry.workspaceId === workspaceId) {
        pendingInvoke.delete(key);
        clearTimeout(entry.timer);
        entry.reject(Error(`子账号已关闭`));
      }
    }
  }
  bridge.register = registerView;
  bridge.dispose = disposeView;
  globalThis.caishengBridge = bridge;

  /* --------------------------------------------------------- 29644 caishengKeepMainShellVisible */
  let keepVisibleLogAt = 0;
  function keepMainShellVisible() {
    const Z = mainWindow();
    if (!Z || Z.isDestroyed()) return;
    const guards = require("./haituo-window-guards.js");
    if (!guards.keepShellVisibleAllowed({ visible: Z.isVisible(), minimized: Z.isMinimized() })) {
      const now = Date.now();
      if (now - keepVisibleLogAt > 60000) {
        keepVisibleLogAt = now;
        log.info(`haituo: keepVisible skipped while window is hidden or minimized`);
      }
    }
  }

  /* ------------------------------------------------------------ 25463 haituoStopEmbeddedProfile */
  /* 1.6.9 gave the backend 6s to close its own database before the parent terminated it. Run 46488161005
   * (Windows) measured what an embedded account on the frozen 8.36.0 core actually needs: the child receives
   * `haituo-bridge-stop`, calls its own `app.quit()`, and the core then waits out its
   * `maybeRequestCloseConfirmation` round-trip ("Response never received; continuing with close") before the
   * window closes and the process goes — 18:53:11 push to 18:53:19.98 `quit event`, ≈9s. Inside that 6s window the
   * parent therefore declared a shutdown failed while the child was already in
   * `[background] shutdown: closing the database`, answered `false` for a profile that had in fact exited on its
   * own, and ran `taskkill /T /F` against a process mid-SQLCipher-close. Both halves of that are wrong: the gate
   * reports a graceful stop as a broken one, and a user closing an account can leave a hot journal on his own
   * sqlcipher file. The window now covers the measured path with room to spare and logs how long the child took,
   * so a backend that needs longer than this is visible in the log rather than silently becoming a kill.
   */
  const GRACEFUL_STOP_MS = 20000;
  function stopEmbeddedProfile(id, child) {
    if (stopPromises.has(id)) return stopPromises.get(id);
    if (!child || child.exitCode !== null || child.killed || !child.connected) return Promise.resolve(true);
    const operation = new Promise(resolve => {
      const began = Date.now();
      let timer;
      const finish = () => {
        clearTimeout(timer);
        log.info(`embedded Signal backend exited (${id}) ${Date.now() - began}ms after its stop request`);
        resolve(true);
      };
      child.once("exit", finish);
      timer = setTimeout(() => {
        log.warn(`Embedded Signal graceful shutdown timed out (${id}) after ${Date.now() - began}ms; terminating backend`);
        child.removeListener("exit", finish);
        terminateChild(child);
        resolve(false);
      }, GRACEFUL_STOP_MS);
      sendToChild(child, { type: `haituo-bridge-stop` }, log);
    });
    stopPromises.set(id, operation);
    operation.finally(() => { if (stopPromises.get(id) === operation) stopPromises.delete(id) });
    return operation;
  }

  function installEmbeddedQuitGate() {
    app.on("before-quit", event => {
      if (quitReady || !children.size) return;
      event.preventDefault();
      if (quitPending) return;
      quitPending = true;
      Promise.all([...children].map(([ id, child ]) => stopEmbeddedProfile(id, child))).finally(() => {
        quitReady = true;
        app.quit();
      });
    });
  }

  /* ------------------------------------------------------------- the child's own data directory
   * A launched account is a second Electron process running the same bundle. Without a directory of its own it
   * opens the SAME config.json and the SAME SQLCipher file as the main account, which is not two accounts but
   * one account with a lock fight: the second profile either fails to initialise or writes over the first.
   * 1.6.9 did the redirect inside its splice; bundles/** is byte-frozen here, so js/haituo-boot.js performs it in
   * the child process before requiring the bundle (`app.setPath("userData", …Haituo/SignalProfiles/<id>)`), and
   * this function only computes the same path so the parent can report and inspect it.
   *
   * It used to also pass `--storage-path=<dir>` on the strength of a reading of the bundle that was wrong: the
   * core's `storagePath` is a node-config key (`r.t.has('storagePath')`, code unit 445710), not a command-line
   * switch — `storage-path` appears nowhere in bundles/main.js — so the argument was ignored and the child silently
   * kept the main account's directory. Run 46402442363 measured exactly that: the child logged
   * `userData: C:\Users\runneradmin\AppData\Roaming\Signal` and the gate found no profile folder at all.
   * The identifier is confined to PROFILE_ID, so nothing user-supplied reaches the path as a separator.
   */
  function childStorageDir(id) {
    if (!PROFILE_ID.test(String(id || ""))) return "";
    try {
      return path.join(app.getPath("appData"), "Haituo", "SignalProfiles", String(id));
    } catch (error) {
      log.warn(`child storage path unavailable: ${error && error.message}`);
      return "";
    }
  }

  /* ------------------------------------------------- the embedded view's own preload (1.6.9's splice slot)
   * A WebContentsView renders the same background.html as the shell window, so it inherits the same CSP: with no
   * preload of its own the account had no way to reach the main process, and the only route that could start its
   * backend was one of the fetches run 46394220306 measured as refused. js/haituo-page-preload.js is the entry
   * point 1.6.9 used its spliced preload for — it chains bundles/preload/wrapper.js, applies
   * wrapRenderer(ipcRenderer) under --caisheng-inprocess, then publishes haituoPageBridge.call over the
   * caisheng:bridge channel that js/haituo-bridge.js:120 already answers. scripts/page-preload.test.cjs proves
   * all three halves, including that Signal's own captured ipc bindings are the relayed ones.
   */
  function ownedPreload() {
    const file = path.join(__dirname, "haituo-page-preload.js");
    if (!require("node:fs").existsSync(file)) {
      log.warn(`owned preload missing at ${file}: an embedded account cannot reach the main process`);
      return undefined;
    }
    return file;
  }

  /* ------------------------------------------------------------- 29749 caisheng:launch-signal-profile */
  async function launchProfile(eventOrId, maybeId) {
    const id = typeof eventOrId === "string" ? eventOrId : maybeId;
    if (typeof id != "string" || !PROFILE_ID.test(id)) throw Error(`Signal 账号标识无效`);
    let child = children.get(id);
    /* Alive means the process has not exited — not that its IPC channel has finished opening. Node sets
     * `child.connected` when the channel connects, which for an Electron child is seconds after spawn, and the
     * shell asks for the same account twice on a normal day (the reload-restored workspace and the tab click).
     * Measured in run 46408720227: that second ask tore down the backend which had just announced its SQL
     * (log line "inprocess backend ready (signal-ci-inprocess); SQL initialized" at 63, then a fresh child boot at
     * 130) and left the loaded view hidden behind a new empty one. A child whose pipe is still opening receives
     * its snapshot from the announce handler at child.on("message") instead, which is what already happens.
     */
    if (child && child.exitCode === null && !child.killed) {
      child.connected || log.warn(`Signal account ${id} is already running; its IPC channel is still opening, so it receives its settings snapshot when it announces its backend`);
      return keepMainShellVisible(), { ok: true };
    }
    if (child) {
      log.warn(`restarting Signal account ${id}: ${child.killed ? "it was killed" : `its backend process exited with code ${child.exitCode}`}`);
      // Retire the pane that belonged to the dead backend before making a new one, otherwise the shell keeps an
      // empty view stacked under the live one. The child's own "exit" handler skips dispose once children.delete
      // has run, so this is the only place that can still reach the old view.
      try {
        inprocess && bridge.dispose(id);
      } catch (error) {
        log.warn(`the retired pane for ${id} could not be closed: ${error?.message ?? error}`);
      }
      children.delete(id);
      readyAccounts.delete(id);
      terminateChild(child);
    }
    const spawnOptions = {
      detached: false,
      serialization: inprocess ? "advanced" : "json",
      stdio: (inprocess || process.env.HAITUO_WINDOW_TEST === "1" || process.env.HAITUO_VERIFY_RUNTIME === "1" || process.env.HAITUO_SETTINGS_TEST === "1") ? [ "ignore", "inherit", "inherit", "ipc" ] : [ "ignore", "ignore", "ignore", "ipc" ],
      windowsHide: false,
      env: inprocess ? { ...process.env, HAITUO_INPROCESS: "1" } : process.env,
    };
    const storage = childStorageDir(id);
    // One argument, and it is the one the child reads for itself: js/haituo-boot.js turns
    // --caisheng-profile=<id> into that process' own userData before Signal's bundle resolves any path.
    const launchArgs = [ `--caisheng-profile=${id}` ];    child = require("node:child_process").spawn(process.execPath, launchArgs, spawnOptions);
    if (inprocess) {
      try {
        const Z = mainWindow();
        const preload = ownedPreload();
        const view = new electron.WebContentsView({
          webPreferences: {
            nodeIntegration: false,
            nodeIntegrationInWorker: false,
            sandbox: false,
            contextIsolation: true,
            backgroundThrottling: false,
            webviewTag: false,
            partition: `persist:haituo-signal-${id}`,
            additionalArguments: [ "--caisheng-inprocess", `--caisheng-renderer-profile=${id}` ],
            preload,
            spellcheck: false,
          },
        });
        // Carried on the view object so a diagnostics reader (and scripts/startup-settings-sync.test.cjs R3) can
        // check the pane and the process behind it were pointed at the same account directory.
        view.__haituoData = storage;
        /* The partition this pane was built for, on the webContents so js/haituo-boot.js can publish it with the
         * session it measures. Two facts, not one: if the pane ever comes up on the default session the embedded
         * account is reading the shell's cookies, and the log says so instead of a test timing out.
         */
        view.webContents.__haituoPartition = `persist:haituo-signal-${id}`;
        viewSecurity.install(view.webContents, backgroundUrl(), url => electron.shell.openExternal(url).catch(() => {}));
        require("./haituo-context-menu.js").install({ electron, contents: view.webContents, getWindow: () => Z, log: message => log.warn(message) });
        bridge.register(id, view);
        /* 1.6.9's order, restored: attach the view, give it its rectangle, then let the sync below decide whether it
         * is shown or hidden. That is the sequence in tmpsyn/old-main.js:29769-29771, and it is the byte order that
         * passed this very Windows gate green — run 46312185731, step 12, five accounts,
         * `document.visibilityState === "visible"` for every one of them.
         *
         * Hiding *before* the attach (added here while chasing run 46473021331) is what the two runs after this
         * branch's parking fix measured as the failure: the child widget is then created already invisible, and
         * `views::View::SetVisible` does nothing when the flag it holds already equals the request, so the pane that
         * comes up while another account is showing never receives the visibility notification and reports
         * `document.visibilityState === "hidden"` for its whole life — runs 46502219856 and 46512013351 both said
         * `repair: "flag > resize > re-attach(done)"` with `widget: "shown"`, geometry correct and the account
         * visibly painted. Attaching it to the content view again does not undo a widget born hidden.
         *
         * One thing 1.6.9 did not do, and the one thing this adds: the new pane joins the child stack *underneath*
         * whatever is on screen unless it is the account the rail is already showing. Run 46494328177 died on the
         * opposite order — the pane appended last was the hidden one, and a hidden pane whose hide never reached its
         * HWND stood on the account the user was reading, which answered "hidden" while every flag in the product
         * said shown. Appending is how a child window gets to the top, so a background account is inserted at index 0
         * and the shown account is raised in the sync below, and no pane is ever on top of the reader's by accident.
         *
         * The blank-pane flash that the old hide-early order was meant to prevent cannot happen: addChildView,
         * setBounds and the sync all run inside one synchronous main-process task, so no frame is produced with the
         * new account stacked on top of the one he is reading. The rectangle is set before the sync for the same
         * reason.
         */
        Z?.contentView && (selectedAccount && id === selectedAccount.id
          ? Z.contentView.addChildView(view)
          : Z.contentView.addChildView(view, 0));
        const bounds = Z?.getContentBounds();
        /* A pane that is not the selected one has no business owning the whole window. It is hidden, but its
         * rectangle is the rectangle the compositor is handed, and "full content box" is what let a newly attached
         * account sit on top of the account he was reading (see the re-assert in syncVisibility). Take the last
         * rectangle the rail published for this account, else the one the selected account is using, else the
         * content box.
         */
        if (bounds) {
          // Every account is drawn in the same content slot, so the selected account's rectangle is the right
          // placeholder for one the rail has never positioned: it keeps a new pane inside the box the user is
          // looking at instead of covering the shell's own top bar.
          const known = lastWindowPayload.get(String(id)) || selectedAccount;
          const x = Math.max(0, Math.round(known?.x || 0));
          const y = Math.max(0, Math.round(known?.y || 0));
          view.setBounds({
            x, y,
            width: Math.max(1, bounds.width - x - (known?.rightGap || 0)),
            height: Math.max(1, bounds.height - y - (known?.bottomGap || 0)),
          });
        }
        /* 1.6.9 kept a pane glued to its window from the shell side (tmpsyn/old-main.js:29132), and this is the
         * same seam: without it the pane keeps the rectangle it was created with until the rail re-publishes
         * geometry, so maximizing the window leaves a gutter and a macOS titlebar drag leaves the account
         * trailing the window. Attached here, at the first pane, because that is the moment the geometry matters
         * and the module is idempotent per window. See js/haituo-window-layout.js.
         */
        if (Z) require("./haituo-window-layout.js").attach({ window: Z, platform: process.platform, sync: reason => bridge.syncVisibility(selectedAccount?.id, reason), log: message => log.warn(message) });
        /* No `view.setVisible(false)` here any more, and that is the Windows fix rather than a tidy-up: this second
         * hide after the attach produced a child window that was never shown, and every one of those panes answered
         * `painted:0 / document.visibilityState:"hidden"` for its whole life however the ladder pulled on it. The
         * sync two lines below is the one place that decides what this pane looks like — on top and shown if the rail
         * is already on it, parked behind the shown pane with its flag up if it is not — and it runs in this same
         * synchronous task, so the new pane never gets a frame painted on top of the account he is reading.
         */
        view.webContents.on("dom-ready", () => { view.__haituoDomReadyAt = Date.now(); });
        // Attaching a child window to the same content view is one of the two moments a pane that is already
        // shown can lose its visibility notification (the other is the shell window coming back), so the visible
        // pane is re-asserted here rather than only when this new one finishes loading.
        bridge.syncVisibility(selectedAccount?.id, "create");
        view.webContents.on("did-finish-load", () => {
          /* How long this pane took, and what its geometry was while it took it. `declaredVisible` and `parkMs` are
           * read before the reset below, because that reset is 1.6.9's own behaviour and reporting it as the pane's
           * state at load time would describe nothing.
           */
          const boot = view.__haituoBoot || {};
          const now = Date.now();
          const span = stamp => (Number.isFinite(stamp) ? now - stamp : null);
          const declaredVisible = view.__haituoVisible === true;
          const parkMs = Number.isFinite(view.__haituoParkedAt) ? Math.max(0, (view.__haituoShownAt || now) - view.__haituoParkedAt) : null;
          /* `bornVisible` is the experiment: true means this pane was left shown instead of hidden at birth, which
           * is what runs 46502219856 through 46529710946 could not do. `aside` says how it got out of the way —
           * "stack" is the child order with its rectangle intact, "offscreen" is the geometry move that run
           * 46547422907 measured as fatal to a pane that had never painted — and `warmTruth` is what the page said
           * about itself while it waited behind the account on screen (`painted/visibilityState`, or "unreadable"
           * when the read ran before the document existed). `warmMs` says how long it had been parked when the page
           * finished loading and `hiddenMs` that the deferred hide landed.
           */
          const bornVisible = view.__haituoBornVisible === true;
          const warmMs = Number.isFinite(view.__haituoParkedVisibleAt) ? Math.max(0, now - view.__haituoParkedVisibleAt) : null;
          const hiddenMs = span(view.__haituoHiddenAt);
          view.__haituoVisible = false;
          view.__haituoAppearance = null;
          // Said from the main process, because a page-side check can only look at a pane DevTools lists. This one
          // line separates "the pane never loaded" from "the pane loaded and DevTools could not see it", which run
          // 46408720227 could not tell apart: its log proved the backend announced and the pane was built, while the
          // Chrome DevTools list reported only pages with no partition at all.
          let paneStorage = "";
          try {
            paneStorage = String(view.webContents.session?.storagePath || "(none)");
          } catch {
            paneStorage = "(unreadable)";
          }
          log.info(`inprocess pane (${id}) finished loading: url=${view.webContents.getURL?.() || "(none)"}, storage=${paneStorage}, partition=${measuredPartition || "(none)"}, bootMs=${span(boot.loadUrlAt)}, sinceDomReadyMs=${span(view.__haituoDomReadyAt)}, sinceShownMs=${span(view.__haituoShownAt)}, parkCount=${view.__haituoParkCount || 0}, parkMs=${parkMs}, declaredVisible=${declaredVisible}, bornVisible=${bornVisible}, aside=${view.__haituoAside || "(none)"}, warmTruth=${view.__haituoWarmTruth ? `${view.__haituoWarmTruth.painted}/${view.__haituoWarmTruth.visibility}` : "unreadable"}, warmMs=${warmMs}, hiddenMs=${hiddenMs}, shownOnce=${view.__haituoShownOnce === true}`);
          viewSecurity.resetFocus(view.webContents);
          bridge.syncVisibility(selectedAccount?.id, "create");
        });
        view.webContents.on("preload-error", (_event, _file, error) => log.error(`inprocess preload failed (${id}): ${error.message}`));
        view.webContents.on("did-fail-load", (_event, code, description) => log.warn(`inprocess view (${id}) could not load its page: ${code} ${description}`));
        /* Recorded because this single line separates the two ways an embedded account can be blank: no view at
         * all (this line never prints) versus a view waiting for the child's haituo-bridge-ready frame, which is
         * the only thing that calls loadURL (bridge.ready below). The storage facts are measured, never restated:
         * electron 44.1.0 has no `session.partition` property at all (js/haituo-boot.js explains what was read
         * before, and why it answered empty for a view that was in fact isolated), so what proves the partition is
         * the Session object itself — Electron hands back the same object for the same partition string — plus the
         * folder that object says it owns. A refused partition shows up here as "(none)".
         */
        const partitionName = `persist:haituo-signal-${id}`;
        let measuredPartition = "";
        let partitionProof = "none";
        let sessionStorage = "";
        try {
          sessionStorage = String(view.webContents.session?.storagePath || "");
        } catch {
          sessionStorage = "";
        }
        try {
          if (view.webContents.session === electron.session.fromPartition(partitionName)) {
            measuredPartition = partitionName;
            partitionProof = "session-identity";
          }
        } catch {
          partitionProof = "unreadable";
        }
        if (!measuredPartition) {
          const dir = sessionStorage.split(/[\\/]/u).pop() || "";
          if (dir && partitionName.endsWith(dir)) {
            measuredPartition = partitionName;
            partitionProof = "storage-path";
          }
        }
        measuredPartition || log.warn(`inprocess view (${id}) is not on the partition it was built for (${partitionName}): its session owns ${sessionStorage || "no storage path"}, so that account is reading the shell's storage`);
        log.info(`inprocess view created (${id}): shell=${Z ? "yes" : "no"}, attached=${Z?.contentView ? "yes" : "no"}, preload=${preload ? path.basename(preload) : "MISSING"}, partition=${measuredPartition || "(none)"}${measuredPartition ? ` proved by ${partitionProof}` : ""}, asked-for=${partitionName}, storage=${sessionStorage || "(none)"}, data=${storage || "MISSING"}`);
        // The "this pane never booted" watchdog; see warnOnEmptyView for why it cannot be allowed to throw.
        warnOnEmptyView(view, id, log);
      } catch (error) {
        log.warn(`inprocess child view failed: ${error?.message ?? error}`);
      }
    }
    children.set(id, child);
    // The listeners go on the shell window at the first account, which is the moment a frame exists to send.
    windowGlue && windowGlue.installShellListeners();
    inprocess && readyAccounts.add(id);
    child.on("error", error => {
      log.error(`Haituo Signal profile failed to start (${id}): ${error?.message ?? error}`);
      children.get(id) === child && (children.delete(id), readyAccounts.delete(id), lastWindowPayload.delete(id));
      windowGlue && windowGlue.tick();
    });
    child.on("message", message => {
      if (inprocess && children.get(id) === child && message?.type === `haituo-bridge-renderer-ready`) { bridge.rendererReady(id); return; }
      if (children.get(id) === child && message?.type === `haituo-bridge-ready`) {
        log.info(`inprocess backend ready (${id}); SQL initialized`);
        /* 1.6.9's Xg (old-main.js:29825) held "this account's backend is up", and the window glue may only send a
         * visible frame for an account in it. In-process mode got that marking from the view creation; a legacy
         * account has no view, so nothing marked it and the glue would have hidden every account window.
         */
        readyAccounts.add(id);
        windowGlue && windowGlue.tick();
        // The hidden backend may never emit ready-to-show, so seed its trusted snapshot before the embedded
        // renderer loads — it cannot read the encrypted settings file itself.
        seedChild(child);
        inprocess && bridge.ready(id, message.config, message.sync);
        return;
      }
      if (inprocess && children.get(id) === child && message?.type === `haituo-bridge-result`) {
        const settle = message.ok ? bridge.resolve : bridge.reject;
        settle(message.requestId, message.ok ? message.result : message.error);
        return;
      }
      if (inprocess && children.get(id) === child && message?.type === `haituo-bridge-push`) { bridge.push(id, message.channel, message.args || []); return; }
      if (children.get(id) === child && message?.type === `haituo-captcha-pending`) { captchaPending.set(id, message.seq); return; }
      if (children.get(id) === child && message?.type === `haituo-account-focus`) {
        const newlyFocused = message.focused && !focusedSignals.has(id);
        message.focused ? focusedSignals.add(id) : focusedSignals.delete(id);
        const Z = mainWindow();
        if (newlyFocused && process.platform === "darwin" && selectedAccount?.id === id && Z?.isVisible() && !Z.isMinimized()) {
          Z.showInactive();
          Z.moveTop();
        }
        return;
      }
      if (children.get(id) === child && message?.type === `haituo-account-user-activation`) {
        const Z = mainWindow();
        if (selectedAccount?.id === id && Z?.isVisible() && !Z.isMinimized()) {
          focusedSignals.add(id);
          Z.showInactive();
          Z.moveTop();
        }
        return;
      }
      if (children.get(id) === child && message?.type === `haituo-global-settings-request`) { handleSettingsRequest(child, message); return; }
      if (children.get(id) === child && message?.type === `caisheng-ready`) {
        // 29825: the account is live. It never reads the shared settings file itself, so hand it the values now.
        readyAccounts.add(id);
        seedChild(child);
        return;
      }
      if (children.get(id) === child && message?.type === `caisheng-unread-count`) {
        const count = message.count;
        const Z = mainWindow();
        typeof count == "number" && Number.isFinite(count) && Z?.webContents.send(`caisheng:unread-count`, { id, count: Math.max(0, Math.floor(count)) });
      }
    });
    child.once("exit", (code, signal) => {
      if (process.env.HAITUO_VERIFY_RUNTIME === "1") console.error(`Account helper exit`, id, code, signal);
      if (children.get(id) === child) bridge.dispose(id);
      captchaPending.delete(id);
      children.get(id) === child && (children.delete(id), readyAccounts.delete(id), focusedSignals.delete(id), lastWindowPayload.delete(id));
    });
    return { ok: true };
  }

  /* ---------------------------------------------------------- 29847 caisheng:refresh-signal-profile */
  async function refreshProfile(eventOrId, maybeId) {
    keepMainShellVisible();
    const id = typeof eventOrId === "string" ? eventOrId : maybeId;
    // Refreshing the main workspace must never restart Haituo (old macOS relaunch looked like an unrequested
    // reboot). The shell reload itself lives in the window layer, not in this domain.
    if (id === `signal-main`) return { ok: false, error: `主窗口刷新由窗口层提供，尚未接入注入层` };
    if (typeof id != "string" || !PROFILE_ID.test(id)) throw Error(`Signal 账号标识无效`);
    if (inprocess) {
      if (refreshPromises.has(id)) return refreshPromises.get(id);
      const operation = (async () => {
        const child = children.get(id);
        if (!child) return { ok: false };
        if (!(await stopEmbeddedProfile(id, child))) return { ok: false };
        bridge.dispose(id);
        return launchProfile(id);
      })();
      refreshPromises.set(id, operation);
      try { return await operation } finally { if (refreshPromises.get(id) === operation) refreshPromises.delete(id) }
    }
    if (process.platform === "darwin" && refreshPromises.has(id)) return refreshPromises.get(id);
    const child = children.get(id);
    if (!child || child.exitCode !== null || child.killed || !child.connected) return { ok: false };
    if (process.platform === "darwin") {
      // Signal's backend belongs to the process; a bare renderer reload is insufficient.
      const refresh = (async () => {
        const exited = await new Promise(resolve => {
          const finish = () => { clearTimeout(timer); resolve(true) };
          const timer = setTimeout(() => { child.removeListener("exit", finish); resolve(false) }, 5000);
          child.once("exit", finish);
          terminateChild(child);
        });
        if (!exited) return { ok: false };
        lastWindowPayload.delete(id);
        return launchProfile(id);
      })();
      refreshPromises.set(id, refresh);
      try { return await refresh } finally { refreshPromises.delete(id) }
    }
    sendToChild(child, { type: `caisheng-soft-refresh` }, log);
    setImmediate(keepMainShellVisible);
    return { ok: true };
  }

  /* -------------------------------------------------------------- 29890 caisheng:sync-signal-profile */
  function syncProfile(eventOrPayload, maybePayload) {
    const incoming = eventOrPayload && typeof eventOrPayload === "object" && !("sender" in eventOrPayload) ? eventOrPayload : maybePayload;
    if (!incoming || typeof incoming != "object") throw Error(`Signal 窗口参数无效`);
    if (incoming.id !== null && (typeof incoming.id != "string" || !PROFILE_ID.test(incoming.id))) throw Error(`Signal 账号标识无效`);
    return applyAccountFrame(incoming);
  }

  /* The one geometry authority. `caisheng:sync-signal-profile` and `caisheng:sync-web-workspace` both end here, so a
   * pane cannot be positioned by one route and hidden by the other: whichever id lands in `selectedAccount` is the
   * pane bridge.syncVisibility raises, and every pane not named is put under and hidden by the same pass.
   */
  function applyAccountFrame(incoming) {
    for (const key of [ "x", "y", "width", "height" ]) {
      if (typeof incoming[key] != "number" || !Number.isFinite(incoming[key])) throw Error(`Signal 窗口 ${key} 无效`);
    }
    const contentBounds = mainWindow()?.getContentBounds();
    const next = contentBounds ? {
      ...incoming,
      rightGap: Math.max(0, contentBounds.width - incoming.x - incoming.width),
      bottomGap: Math.max(0, contentBounds.height - incoming.y - incoming.height),
    } : { ...incoming };
    next.keepVisible && keepMainShellVisible();
    selectedAccount = next;
    lastWindowPayload.set(String(next.id), next);
    next.keepVisible && setImmediate(keepMainShellVisible);
    bridge.syncVisibility(next.id);
    windowGlue && windowGlue.tick();
    return { ok: true };
  }

  /* ------------------------------------------- web accounts on the same pane machinery as Signal
   * 1.6.9 hosted WhatsApp and Telegram in `<webview>` guests inside the shell page. That model is not reachable on
   * this core, and the reason is outside our code: measured on the shipped build (CDP against the live shell page),
   * a bare `<webview src="https://example.com">` appended to that document gets its shadow root and its iframe but
   * never issues an attach — no `guestinstance`, no instance id, and not one `will-attach-webview` line in the
   * main-process log, while the window does carry this layer's listener. The binary still contains
   * `setupWebView`/`attachGuestInstance`, but the strings the old attach path is named after
   * (`view-attach`/`guestinstance`/`did-attach-inner`) are absent from it entirely: Electron moved the path and the
   * tag no longer completes the handshake in this page. A blank rectangle is not a product, so a web account is now
   * one more embedded pane — the same `WebContentsView`, the same `selectedAccount` geometry, the same
   * raise/park/hide ladder that the user confirmed does not detach.
   *
   * What is deliberately NOT rewritten is the hardening. `openWebWorkspace` runs the production
   * `haituoAttachWebviewHandler` (the same function `will-attach-webview` is wired to, and the one
   * scripts/wa-attach-handler.test.cjs pins) against a synthetic attach event, and builds the view out of the
   * webPreferences that handler writes. Partition naming, the WhatsApp UA and header rewrites, the per-workspace
   * canvas key, `--caisheng-web-workspace`, the session permission handlers and `haituo-wa-bootstrap` all stay in
   * that one place; if the handler refuses the src/partition pair, there is no pane.
   */
  const WEB_ID = /^(whatsapp|telegram)-[a-zA-Z0-9_-]{1,64}$/u;
  const WEB_HOST_PLATFORM = { "web.whatsapp.com": "whatsapp", "web.telegram.org": "telegram" };
  const webPanes = new Map;
  function openWebWorkspace(payload) {
    const id = String(payload?.id || "");
    const match = WEB_ID.exec(id);
    if (!match) throw Error(`网页账号标识无效`);
    const live = views.get(id);
    if (live && !live.webContents?.isDestroyed?.()) {
      webPanes.set(id, live);
      return { ok: true, contentsId: live.webContents.id, reused: true };
    }
    let url;
    try {
      url = new URL(String(payload?.url || ""));
    } catch {
      throw Error(`网页账号地址无效`);
    }
    const platform = WEB_HOST_PLATFORM[url.hostname];
    if (!platform || platform !== match[1]) throw Error(`网页账号地址不在允许清单内`);
    const partition = `persist:caisheng-${platform}-${id}`;
    if (payload?.partition && String(payload.partition) !== partition) throw Error(`网页账号分区与账号不匹配`);
    if (platform === "whatsapp") url.searchParams.set("haituoWorkspace", id);
    const prefs = {};
    let refused = false;
    const accepted = attachWebview({ preventDefault: () => { refused = true } }, prefs, { src: url.href, partition });
    if (refused || !accepted) throw Error(`网页账号未通过挂载校验`);
    // The handler writes what a guest needs; a pane additionally has to stay live while it sits under another
    // account on the rail, which is what backgroundThrottling=false buys (and what the old `webpreferences`
    // attribute on the tag asked for, verbatim).
    prefs.partition = partition;
    prefs.backgroundThrottling = false;
    const view = new electron.WebContentsView({ webPreferences: prefs });
    const contents = view.webContents;
    const contentsId = contents.id;
    const openedAt = Date.now();
    views.set(id, view);
    webPanes.set(id, view);
    sender.set(contentsId, id);
    ctx.webContentsByWorkspace?.set?.(id, contents);
    view.__haituoVisible = false;
    view.__haituoWebWorkspace = id;
    contents.__haituoPartition = partition;
    contents.__haituoChildProfile = null;
    // Gesture stamps and the host allowlist for the guest's own navigations, taken from the same function
    // `did-attach-webview` feeds a real guest.
    trackWebviewGuest(null, contents);
    const root = mainWindow();
    if (root && !root.isDestroyed() && root.contentView) {
      stackPane(root.contentView, view, selectedAccount?.id === id ? undefined : 0, log, id);
    }
    contents.on("dom-ready", () => log.info(`web pane (${id}) dom-ready: url=${String(contents.getURL?.() || "").slice(0, 90)}, sinceOpenMs=${Date.now() - openedAt}`));
    contents.on("did-fail-load", (_event, code, description, validatedUrl) => log.warn(`web pane (${id}) could not load: ${code} ${description} url=${String(validatedUrl || "").slice(0, 90)}`));
    contents.on("render-process-gone", (_event, details) => log.warn(`web pane (${id}) renderer went away: ${details?.reason} code=${details?.exitCode}`));
    contents.once("destroyed", () => {
      sender.delete(contentsId);
      if (views.get(id) === view) views.delete(id);
      webPanes.delete(id);
      if (ctx.webContentsByWorkspace?.get?.(id) === contents) ctx.webContentsByWorkspace.delete(id);
    });
    contents.loadURL(url.href).catch(error => log.error(`web pane (${id}) loadURL failed: ${error?.message ?? error}`));
    log.info(`web pane (${id}) created: partition=${partition} preload=${String(prefs.preload || "").split(/[\\/]/u).pop() || "(none)"} sandbox=${prefs.sandbox === true} url=${url.href.slice(0, 90)}`);
    return { ok: true, contentsId };
  }

  /* caisheng:sync-web-workspace — the rail picked a WhatsApp/Telegram account. Same rectangle contract as
   * sync-signal-profile, and it is the route that brings the pane onto the rail: opening is idempotent, so a tab
   * clicked twice does not build a second view.
   */
  function syncWebWorkspace(eventOrPayload, maybePayload) {
    const incoming = eventOrPayload && typeof eventOrPayload === "object" && !("sender" in eventOrPayload) ? eventOrPayload : maybePayload;
    if (!incoming || typeof incoming != "object") throw Error(`网页账号窗口参数无效`);
    openWebWorkspace(incoming);
    return applyAccountFrame(incoming);
  }

  function closeWebWorkspace(eventOrPayload, maybePayload) {
    const id = typeof eventOrPayload === "string" ? eventOrPayload : String(maybePayload?.id || "");
    const view = views.get(id);
    if (!view) return { ok: true, closed: false };
    if (selectedAccount?.id === id) {
      selectedAccount = { ...selectedAccount, id: null };
      bridge.syncVisibility(null, "web-closed");
    }
    try {
      mainWindow()?.contentView?.removeChildView(view);
    } catch {}
    webPanes.delete(id);
    views.delete(id);
    const contents = view.webContents;
    if (contents && !contents.isDestroyed()) {
      sender.delete(contents.id);
      if (ctx.webContentsByWorkspace?.get?.(id) === contents) ctx.webContentsByWorkspace.delete(id);
      contents.close();
    }
    return { ok: true, closed: true };
  }

  /* caisheng:scan-web-workspaces — the shell polls this instead of owning guest nodes, so unread badges come from the
   * same `get-web-unread-count` the 1.6.9 sweep called, and a pane whose renderer died shows up as unreachable here
   * rather than as a permanently stale number on the rail.
   */
  function scanWebWorkspaces() {
    const out = [];
    for (const [ id, view ] of webPanes) {
      const contents = view?.webContents;
      if (!contents || contents.isDestroyed()) {
        webPanes.delete(id);
        continue;
      }
      let state = "loading";
      try {
        state = contents.isLoading() ? "loading" : "ready";
      } catch {}
      const filed = contents.__haituoUnreadReport;
      out.push({ id, contentsId: contents.id, state, unread: filed || undefined, url: String(contents.getURL?.() || "").slice(0, 120) });
    }
    return { ok: true, panes: out };
  }

  /* ------------------------------------------------ haituo-child-panes: this process's own account of a pane
   * A regression that reads document.visibilityState can prove a pane is hidden but not who hid it, and there are
   * three separate answers: this process sets the flag (bridge.syncVisibility, which also owns the geometry it used),
   * Electron's widget decides what the page actually sees, and the shell window decides whether any of it can paint.
   * Returning all three turns "Selected child not usable" into a named cause instead of a fourth guess. It is
   * read-only on purpose — a witness that could show a pane would let a test pass without the product working.
   * Electron exposes the child stack through the View.children property. Widget visibility alone does not prove paint.
   * `frame` is emitted before `panes`: the repair ladder writes this witness one line per pane rather than as one
   * JSON blob, because the boot logger cuts a message at 912 characters and a five-account step has more panes than
   * fit in a sentence — but a reader who wants the whole witness as data still gets the fields in this order, with the
   * one field nobody else can read (the frame) placed where a truncation would cost the least.
   *
   * Two more things ride on a pane for the run that follows this one. `forced:1` on the row says picking this pane
   * needed a real hide/raise because Electron already held the flag up (the parked-warm case run 46537550736 died
   * on), and it stays `undefined` otherwise so JSON.stringify leaves a healthy row exactly as long as it was. What
   * a parked pane says about itself while it waits is carried by parkWarmPane's own log line instead of by this row,
   * because a five-account witness has no characters to spare — `painted:0` there is the number that falsified
   * off-screen parking in run 46547422907, and `born:"behind"` on a row is what this build sends back instead: parked
   * on the rail rectangle, under the shown pane, inside the box Chromium composites. Run 46552205155 read that row
   * correctly and still failed, because three parked panes kept `widget:"shown"` and stood on the picked account;
   * `visiblePanes` is the witness's own check on that, and the number has to be 1.
   */
  function paneWitness() {
    const root = mainWindow();
    let rootBounds = null;
    try { rootBounds = root ? root.getContentBounds() : null } catch { rootBounds = null }
    const panes = [];
    const rects = [];
    for (const [ id, view ] of views) {
      let bounds = null;
      try { bounds = view.getBounds() } catch { bounds = null }
      let widget = "unsupported";
      if (typeof view.getVisible == "function") {
        try { widget = view.getVisible() ? "shown" : "hidden" } catch (error) { widget = `unreadable: ${error?.message ?? error}` }
      }
      let url = "";
      try { url = String(view.webContents?.getURL?.() || "") } catch { url = "(unreadable)" }
      rects.push({ shown: widget === "shown", bounds });
      panes.push({ id, declared: !!view.__haituoVisible, widget, bounds, page: url.includes("background.html") ? "background" : url.slice(0, 60) || "(none)", repair: (view.__haituoRepairTrail || []).join(" > ") || null, born: view.__haituoParkedBehind === true ? "behind" : view.__haituoBornVisible === true ? "warm" : "hidden",
        forced: view.__haituoForcedShow ? 1 : undefined, overlap: 0 });
    }
    for (const [ i, pane ] of panes.entries()) {
      const own = rects[i].bounds;
      let overlap = 0;
      if (own) for (const [ j, other ] of rects.entries()) {
        if (i === j || !other.shown || !other.bounds) continue;
        const box = other.bounds;
        if (box.x < own.x + own.width && own.x < box.x + box.width && box.y < own.y + own.height && own.y < box.y + box.height) overlap += 1;
      }
      pane.overlap = overlap;
    }
    const selectedView = selectedAccount ? views.get(selectedAccount.id) : null;
    let attachedViews = "unreadable";
    try {
      const children = root?.contentView?.children;
      if (Array.isArray(children)) attachedViews = {count: children.length, order: children.map((v,index) => ({
        index, bounds:v.getBounds(), visible:v.getVisible(), isTarget:v===selectedView
      }))};
    } catch {}
    return {
      selected: selectedAccount?.id ?? null,
      geometry: selectedAccount ? {
        x: selectedAccount.x, y: selectedAccount.y, width: selectedAccount.width, height: selectedAccount.height,
        rightGap: selectedAccount.rightGap ?? null, bottomGap: selectedAccount.bottomGap ?? null,
      } : null,
      root: root ? { visible: root.isVisible(), minimized: root.isMinimized(), focused: root.isFocused(), destroyed: root.isDestroyed(), bounds: rootBounds } : null,
      paneCount: panes.length, visiblePanes: panes.filter(pane => pane.widget === "shown").length, frame: selectedView?.__haituoFrameTruth ?? null, panes, attachedViews,
    };
  }

  /* -------------------------------------------------------------- 29904 caisheng:stop-signal-profile */
  async function stopProfile(eventOrId, maybeId) {
    const id = typeof eventOrId === "string" ? eventOrId : maybeId;
    if (typeof id != "string") throw Error(`Signal 账号标识无效`);
    const child = children.get(id);
    if (inprocess) {
      const graceful = await stopEmbeddedProfile(id, child);
      bridge.dispose(id);
      return graceful;
    }
    bridge.dispose(id);
    children.delete(id);
    readyAccounts.delete(id);
    return terminateChild(child);
  }

  /* --------------------------------------------------- 29723 haituo-child-invoke / haituo-child-send */
  /* Run 46555720608, Windows, step 12: the acceptance script stopped with
   *   Error occurred in handler for 'haituo-child-invoke': Error: inprocess bridge timeout: sql-channel:read
   * followed by `Child profile did not initialize: signal-ci-multi-2`, and that channel name was the entire readout.
   * It said nothing about which account was stuck, whether its embedded backend was alive, or whether the request
   * had even been written to the pipe — so the run could not tell a wedged process apart from an unwired call, and
   * the pane measurement the step existed to take never happened. The wait is 60 s because a five-account switch on
   * a CI runner really can park a backend for tens of seconds; what it must not be is silent. `ctx.bridgeReplyMs`
   * exists only so scripts/startup-settings-sync.test.cjs can drive both branches below without sleeping a minute.
   */
  const bridgeReplyMs = Math.max(1, Number(ctx?.bridgeReplyMs) || 60000);

  function childInvoke(event, payload) {
    const link = bridge.childFor(event);
    if (!link || !link.child?.connected) throw new Error(`inprocess bridge: no child`);
    const requestId = `ipc-${++seq}`;
    const child = link.child;
    return new Promise((resolve, reject) => {
      const settled = () => {
        clearTimeout(timer);
        pendingInvoke.delete(requestId);
      };
      const timer = setTimeout(() => {
        /* The pipe state is read here, not at entry: a backend that was connected when the ask left and died while
         * waiting is a different failure than one that stayed connected and never answered, and only the second one
         * is a deadlock worth chasing in the bridge.
         */
        settled();
        const stuck = [...pendingInvoke.values()].filter(entry => entry.workspaceId === link.id).length;
        reject(new Error(`inprocess bridge timeout: ${payload?.channel} on ${link.id} after ${bridgeReplyMs}ms (${pipeBlocked(child) || "pipe open — the backend never answered"}; ${stuck} further request(s) from ${link.id} still unanswered)`));
      }, bridgeReplyMs);
      pendingInvoke.set(requestId, { resolve, reject, timer, workspaceId: link.id });
      /* A false here means sendToChild refused the payload (dead or closing channel), so no answer can ever arrive:
       * waiting 60 s for a request that was never written would just bury the reason.
       */
      if (sendToChild(child, { type: `haituo-bridge-invoke`, channel: payload?.channel, args: payload?.args || [], requestId }, log) === false) {
        settled();
        reject(new Error(`inprocess bridge: the ask for ${payload?.channel} never reached ${link.id} (${pipeBlocked(child)})`));
      }
    });
  }

  function childSend(event, payload) {
    const link = bridge.childFor(event);
    link && link.child?.connected && sendToChild(link.child, { type: `haituo-bridge-invoke`, channel: payload?.channel, args: payload?.args || [], requestId: `send-${++seq}` }, log);
  }

  /* --------------------------------------------- 29055/29095 the will-attach-webview installation */
  const waBootstrap = require("./haituo-wa-bootstrap.js").createBootstrap({
    app,
    webContents: electron.webContents,
    log: message => log.warn(message),
    preloadPath: path.join(APP_DIR, "js", "caisheng-webview-preload.js"),
  });
  const attachHandler = createAttachHandler({ electron, bootstrap: waBootstrap, workspaceBySession, log });
  function attachWebview(event, prefs, params) {
    try {
      attachHandler(event, prefs, params);
      return true;
    } catch (error) {
      // 29080: a preload-validation failure blocks the OUTER event — the guest never attaches half-configured,
      // and the rejection is reported once, not re-thrown out of the webContents listener.
      log.error(`WhatsApp preload validation failed: ${error.message}`);
      event.preventDefault();
      return false;
    }
  }
  function trackWebviewGuest(_event, guest) {
    // 29015 haituoTrackWebviewGuest: gesture tracking lives on the real guest, because will-attach-webview
    // hands us a plain webPreferences object (P0-01). Without this the mic permission always saw 0 gestures.
    if (!guest || typeof guest.on !== "function") return;
    guest.on("before-input-event", (_e, input) => {
      (input.type === "mouseDown" || input.type === "keyDown") && (guest.haituoLastGestureAt = Date.now());
    });
    guest.on("ipc-message", (_e, channel) => {
      channel === `haituo-user-gesture` && (guest.haituoLastGestureAt = Date.now());
    });    guest.on("will-navigate", (navEvent, url) => {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        navEvent.preventDefault();
        return;
      }
      if (![ "http:", "https:" ].includes(parsed.protocol)) return;
      const host = parsed.hostname;
      if (host === "web.whatsapp.com" || host === "web.telegram.org" || host.endsWith(".whatsapp.com") || host.endsWith(".telegram.org")) return;
      navEvent.preventDefault();
      log.info(`haituo: blocked webview navigation to ${String(url).slice(0, 200)}; opening externally`);
      electron.shell.openExternal(url).catch(() => {});
    });
  }
  function attachWebviewListeners(win) {
    if (!win || win.isDestroyed()) return false;
    // Twice on one window would run the guest configuration twice per attach, so the window says whether it has one.
    if (win.__haituoAttachWebview) return true;
    win.__haituoAttachWebview = true;
    win.webContents.on("will-attach-webview", attachWebview);
    win.webContents.on("did-attach-webview", trackWebviewGuest);
    // Which window, said out loud: run 46502219856 failed step 13 with the same sentence as the run before, and
    // nothing in the artifact could tell "no window existed" from "the listener went on a window the fixture does
    // not scan" from "this module never got a BrowserWindow to scan at all".
    let described = "?";
    try {
      described = `${win.webContents.id}:${String(win.webContents.getURL() || "(no url yet)").slice(0, 60)}`;
    } catch {}
    log.info(`will-attach-webview handler attached to window ${described}`);
    return true;
  }
  /* 1.6.9 attached this handler once, to the window it had made itself. On the injected build the window belongs to
   * the publisher's bundle, which is required after this module runs, so `mainWindow()` answers null both here and on
   * the `ready` retry whenever the app reaches ready before the window exists — and on macOS (run 46494328177, step
   * 13) it did exactly that for the full 45s the fixture waits. That is not only a red build step: a WhatsApp guest
   * opened in a window that carries no `will-attach-webview` listener gets no partition, no preload and no gesture
   * stamp, i.e. an unhardened panel. So watch for windows instead of guessing when one exists, and cover the window
   * that was already there when this module loaded.
   */
  const waWindows = () => {
    const list = [ mainWindow() ];
    if (typeof electron.BrowserWindow?.getAllWindows !== "function") {
      // Not a cosmetic note: without this seam the sweep below can only ever see mainWindow(), and a build whose
      // window comes from the publisher's bundle would then be unhardened with nothing on screen to say why.
      notes.push("will-attach-webview: electron.BrowserWindow.getAllWindows is unavailable on this electron view");
      return list;
    }
    try {
      for (const win of electron.BrowserWindow.getAllWindows()) list.push(win);
    } catch (error) {
      notes.push(`will-attach-webview: getAllWindows threw ${error?.message ?? error}`);
    }
    return list;
  };
  const attachEveryWindow = source => {
    let attached = 0;
    for (const win of waWindows()) {
      if (attachWebviewListeners(win)) attached += 1;
    }
    attached && log.info(`will-attach-webview handler installed on ${attached} window(s) from ${source}`);
    return attached;
  };
  if (!attachEveryWindow(`install`)) {
    notes.push(`will-attach-webview: no window yet at install`);
  }
  try {
    app.on("browser-window-created", (_event, window) => {
      attachWebviewListeners(window) || notes.push(`will-attach-webview: a window arrived without contents`);
    });
  } catch (error) {
    notes.push(`will-attach-webview: window hook unavailable: ${error.message}`);
  }
  app.once("ready", () => {
    attachEveryWindow(`ready`) || notes.push(`will-attach-webview: no main window after ready`);
  });

  /* The door step 13 of .github/workflows/resident165.yml knocks on.
   * 1.6.9 answered it from inside the bundle (old-main.js code unit 1283194): the splice handed
   * js/haituo-wa-guest-fixture.js the bundle's own `HaituoWABootstrap`, read the production listener back off the
   * app window with `listeners('will-attach-webview').find(fn => fn.name === 'haituoAttachWebviewHandler')`, and
   * awaited `E_.close()` (the bundle's Database, constructed at code unit 1051473). On the frozen core none of
   * those three are reachable as locals — so the fixture is given the same live objects from the outside: the
   * listener this install really registered, the bootstrap that handler configures, and the preload path the
   * handler writes into webPreferences. Nothing here is a stand-in: if the fixture cannot harden a guest through
   * `handler`, the six-session suite reports it as a rejection rather than passing.
   */
  ctx.webviewAttach = {
    handler: attachWebview,
    bootstrap: waBootstrap,
    preloadPath: path.join(APP_DIR, "js", "caisheng-webview-preload.js"),
    backendIsUp: () => backendIsUp(ctx, require("node:fs")),
    backendState: () => backendState(ctx, require("node:fs")),
  };

  /* ------------------------------------------------------- 639 render-process-gone crash isolation */
  const crashCounts = installCrashIsolation({
    electron,
    log,
    onFatal: (title, error) => {
      // A death this layer does not own is delegated to Signal's own handler verbatim — that handler is `oe`, which
      // shows the dialog and exits — so stopping it is not ours to decide. What is ours is that the reason is written
      // down before the core's modal blocks the main loop: once `oe` returns the process is gone and the boot log is
      // the only surviving account of why.
      log.error(`${title}: ${String(error?.message || error)}`);
    },
  });

  /* ------------------------------------------------------ 25463/28225 the embedded quit gate */
  inprocess && installEmbeddedQuitGate();

  /* ============================================================== registrations (both halves) */
  const registerChannel = (kind, channel, fn) => {
    try {
      ipcMain[kind](channel, fn);
      channels.push(channel);
    } catch (error) {
      notes.push(`${channel}: ${error.message}`);
    }
  };
  const registerRoute = (name, fn) => {
    try {
      ctx.bridge.addRoute(name, fn);
      bridgeRoutes.push(name);
    } catch (error) {
      notes.push(`route ${name}: ${error.message}`);
    }
  };

  registerChannel("handle", `caisheng:launch-signal-profile`, launchProfile);
  registerChannel("handle", `caisheng:stop-signal-profile`, stopProfile);
  registerChannel("handle", `caisheng:sync-signal-profile`, syncProfile);
  registerChannel("handle", `caisheng:refresh-signal-profile`, refreshProfile);
  registerChannel("handle", `haituo-child-invoke`, childInvoke);
  registerChannel("on", `haituo-child-send`, childSend);
  /* A guest's own page reports gestures with ipcRenderer.send, and only a webview additionally mirrors that as an
   * `ipc-message` on the host. An embedded pane has no host, so the mic gate would only ever see
   * before-input-event; this covers the record-button click the preload watches for. */
  registerChannel("on", `haituo-user-gesture`, event => {
    event?.sender && !event.sender.isDestroyed?.() && (event.sender.haituoLastGestureAt = Date.now());
  });
  /* An account in a pane reports its badge to ipcMain, and this seam has no main-to-shell event bus to carry it
   * the rest of the way, so the report is filed on the contents and the rail reads it out of
   * `caisheng:scan-web-workspaces` on its next 1.8 s sweep. Only the contents that owns the id may file it, which
   * is the same rule haituo-web-routes' webUnreadDirect applies to a guest. */
  registerChannel("on", `caisheng:web-unread-direct`, (event, payload) => {
    const contents = event?.sender;
    if (!contents || contents.isDestroyed?.() || !payload?.id) return;
    const id = String(payload.id);
    const registered = ctx.webContentsByWorkspace?.get?.(id);
    if (registered && registered !== contents) return;
    contents.__haituoUnreadReport = {
      id, count: Number(payload.count) || 0, increased: Boolean(payload.increased),
      stableZero: Boolean(payload.stableZero), archivedExcluded: Boolean(payload.archivedExcluded), at: Date.now(),
    };
  });

  registerRoute(`launch-signal-profile`, payload => launchProfile(payload?.id ?? payload));
  registerRoute(`stop-signal-profile`, payload => stopProfile(payload?.id ?? payload));
  registerRoute(`sync-signal-profile`, payload => syncProfile(null, payload));
  registerRoute(`refresh-signal-profile`, payload => refreshProfile(payload?.id ?? payload));
  registerRoute(`open-web-workspace`, payload => openWebWorkspace(payload));
  registerRoute(`sync-web-workspace`, payload => syncWebWorkspace(null, payload));
  registerRoute(`close-web-workspace`, payload => closeWebWorkspace(payload?.id ?? payload));
  registerRoute(`scan-web-workspaces`, () => scanWebWorkspaces());
  registerRoute(`focus-web-workspace`, payload => (bridge.focus(String(payload?.id || "")), { ok: true }));
  registerRoute(`child-invoke`, (payload, event) => childInvoke(event, payload));
  registerRoute(`child-send`, (payload, event) => (childSend(event, payload), { ok: true }));
  registerRoute(`child-accounts`, () => ({ accounts: [...children.keys()].filter(id => children.get(id)?.connected) }));
  registerRoute(`child-panes`, paneWitness);

  /* ------------------------------------- the settings-forwarding seam (see header note 2) */
  const settingsForwarding = {
    installed: false,
    requestGlobalSettings: requestGlobalSettingsFromParent,
    publishGlobalSettings,
    forwardChildren: () => publishGlobalSettings(ctx.settings.snapshot()),
  };
  try {
    const hooks = ctx.settings.hooks;
    if (hooks && typeof hooks === "object") {
      Object.assign(hooks, { requestGlobalSettings: requestGlobalSettingsFromParent, publishGlobalSettings, forwardChildren: settingsForwarding.forwardChildren });
      settingsForwarding.installed = Boolean(hooks.publishGlobalSettings && hooks.requestGlobalSettings);
    } else {
      notes.push(`settings hooks: ctx.settings exposes no hooks object`);
    }
  } catch (error) {
    notes.push(`settings hooks: ${error.message}`);
  }

  return {
    profile: ctx.profile,
    channels,
    bridgeRoutes,
    notes,
    describe: () => ({
      regions: [
        `child-process-spawn(29749)`, `graceful-stop(25463)`, `embedded-quit-gate(25479)`, `inprocess-bridge(29697)`,
        `child-invoke-send(29723)`, `refresh(29847)`, `sync(29890)`, `stop(29904)`, `crash-isolation(639)`,
        `settings-forwarding(31648/28225)`, `wa-attach(29055)`, `native-appearance(31402)`,
        // 1.6.9 patched the publisher's own `ipcMain.on('get-config'|'locale-data'|…)` to answer
        // globalThis.caishengBridge.configFor(e) first; installMain rebuilds that as an ipcMain.on wrapper.
        `sendSync-retarget(1170759)`,
      ],
      // Honest holes — a release gate should assert these are empty before 1.7.5 ships.
      missing: [
        // Closed: js/haituo-page-preload.js is the owned injection-layer preload that applies
        // wrapRenderer(ipcRenderer), and it is the preload of both the shell window (js/haituo-boot.js) and this
        // view. bundles/preload/wrapper.js itself is still untouched, which was the point of doing it this way.
        `child save forwarder: haituo-settings.js builds its hooks object at create() time, so hooks.requestGlobalSettings is wired only if the instance exposes it (installed=${settingsForwarding.installed})`,
        `signal-main soft refresh: caishengSoftRefreshWindow(28564) belongs to the window layer`,
        `fatal-error dialog: an unowned renderer death is delegated to Signal's own absorbed handler (oe) verbatim, so the dialog and the exit are the core's; reportFatal only writes the reason into the boot log first. What stays unproven here is that the delegation reaches the dialog on a real desktop: scripts/wa-crash-isolation.test.cjs drives the absorbed handler itself, not Electron's screen.`,
      ],
      crashCounts,
      settingsForwarding,
    }),
    state: { children, views, readyAccounts, captchaPending, configs, syncData, bridge, waBootstrap, attachHandler, settingsForwarding, configVersion, stopEmbeddedProfile, gracefulStopMs: GRACEFUL_STOP_MS },
  };
}

/* ============================================================================== child process */
function installChild(ctx) {
  const log = ctx.log;
  const inprocess = process.env.HAITUO_INPROCESS === "1";
  const channels = [];
  const notes = [];
  let backend = null;
  let mediaCapture = null;
  if (inprocess) {
    // 21-23 of the splice: this process owns the SQLCipher key, so it serves its own attachment/asset/emoji
    // protocol responses to the parent over the IPC pipe.
    backend = require("./haituo-inprocess-ipc.js").capture(ctx.electron.ipcMain);
    const mediaModule = require("./haituo-signal-media.js");
    /* The map handed to serve() used to come from `createRegistry().handlers` — an empty Map nothing ever filled,
     * because that registry records handlers *this* module registers, not the publisher's. Every frame from an
     * embedded pane therefore hit serve()'s `!handler` branch and answered `op:'error'`, which install() turns into
     * "Signal media unavailable" and Chromium surfaces in the page as
     * `NetworkError: A network error occurred.` (run 46458737146, CHILD-PARTITION-MEDIA-AND-SYMBOL-FONT, on both
     * platforms). capture() is the missing half: it wraps electron.protocol.handle now, before
     * js/haituo-boot.js:647 requires bundles/main.js, so the three handlers the core registers itself are the ones
     * served to the pane.
     */
    mediaCapture = mediaModule.capture(ctx.electron.protocol, scheme => notes.push(`media capture: ${scheme}`));
    mediaModule.serve(process, mediaCapture.handlers);
    if (!mediaCapture.patched) notes.push(`media capture could not wrap protocol.handle: ${mediaCapture.error}`);
    if (mediaCapture.already.length) notes.push(`media schemes already handled before capture, so a pane cannot be served for: ${mediaCapture.already.join(",")}`);
  }
  // The relay — pipe listener, pushed snapshot and stamp guard — is created once per child process and cached on
  // ctx.childSideState, so a re-install never splits freshness across two objects (see installChildSide()).
  const childSide = installChildSide({ process, ctx, backend, log });
  // The two child channels exist on both sides of the pipe: the parent forwards renderer IPC that arrived
  // over `haituo-child-*`, and (once the preload wrapper hook returns) these answer it directly here.
  try {
    ctx.electron.ipcMain.handle(`haituo-child-invoke`, (_event, payload) => {
      if (!backend) throw new Error(`inprocess bridge: no child`);
      const Z = ctx.mainWindow();
      const event = { sender: Z?.webContents, senderFrame: { url: backgroundUrl() }, reply(channel, ...args) { Z?.webContents.send(channel, ...args) } };
      return backend.dispatch(payload?.channel, payload?.args || [], event);
    });
    channels.push(`haituo-child-invoke`);
    ctx.electron.ipcMain.on(`haituo-child-send`, (_event, payload) => {
      if (!backend) return;
      const Z = ctx.mainWindow();
      const event = { sender: Z?.webContents, senderFrame: { url: backgroundUrl() }, reply(channel, ...args) { Z?.webContents.send(channel, ...args) } };
      backend.dispatch(payload?.channel, payload?.args || [], event).catch(error => log.error(`inprocess IPC send failed (${payload?.channel}): ${error?.message || error}`));
    });
    channels.push(`haituo-child-send`);
  } catch (error) {
    notes.push(`child ipcMain: ${error.message}`);
  }
  return {
    profile: ctx.profile,
    channels,
    bridgeRoutes: [],
    notes,
    describe: () => ({
      regions: [
        `child-message-relay(28591)`, `orphan-exit(28656)`, `pushed-settings-snapshot(31684)`,
        `inprocess-backend-capture(21)`,
        // 1.6.9 spliced the announce into Signal's own `ready` handler right after `await Vv` (sql.initialize),
        // using bundle-internal helpers; announceBackendReady() rebuilds it from the publisher's public channels.
        `bridge-ready-announce(1159198)`,
      ],
      missing: [
        // Closed for the pages this module creates: js/haituo-page-preload.js is the owned preload that applies
        // wrapRenderer(ipcRenderer) when the page carries --caisheng-inprocess, and bundles/preload/wrapper.js is
        // still untouched. What remains true is narrower — a window that keeps the publisher's preload and does NOT
        // carry that flag (the child's own hidden window) has no relay, which is correct: that renderer already
        // resolves against its own process's ipcMain.
        ...(inprocess ? [] : [ `this child was started without HAITUO_INPROCESS=1, so it has no pipe to the shell and cannot announce its backend to an embedded view` ]),
        // acceptPushedSettings() hands the accepted frame to ctx.pushedSettings() — the seam boot installs so
        // ctx.settings.read()/childSnapshot() answers with the push. Until that seam exists this stays true.
        ...(ctx.pushedSettings ? [] : [ `the pushed snapshot is held here, not in haituo-settings.js: childSnapshot() returns a fresh object per call, so ctx.settings.read() still answers with defaults until that module exposes a setter for it` ]),
      ],
      inprocess,
      // Whether this process can answer a pane's media request, and with which of the core's own handlers.
      mediaCapture: mediaCapture && {
        patched: mediaCapture.patched,
        schemes: [ ...mediaCapture.handlers.keys() ],
        alreadyHandled: mediaCapture.already,
        error: mediaCapture.error,
      },
      child: childSide,
      // What the announce decided, read live: `{sent:false, error:""}` means the child is still waiting for its
      // own database file, which is the state a blank embedded pane is in when the parent's gate times out.
      ready: childSide.ready,
    }),
    // installedState is the object the relay's own listeners close over, so tests and later readers see the
    // live snapshot/version instead of the copy `{...state}` would have frozen at install time.
    state: { backend, child: childSide, installedState: childSide },
  };
}

function install(ctx) {
  if (!ctx || !ctx.electron || !ctx.settings) throw Error(`haituo-child-routes: ctx.electron and ctx.settings are required`);
  return ctx.profile === "signal-main" ? installMain(ctx) : installChild(ctx);
}

module.exports = {
  install,
  // exported for the retargeted regression suites — they execute the real regions, not re-implementations.
  createAttachHandler,
  installCrashIsolation,
  createBridge: () => {
    throw Error(`haituo-child-routes: the in-process bridge registry lives inside installMain(ctx); scripts/inprocess-view-lifecycle.test.cjs builds it from the ported region`);
  },
  getSQLKey,
  generateDatabaseKey,
  backgroundUrl,
  // The single "this process' core is running" probe, exported so scripts/wa-guest-boot.test.cjs can pin that the
  // fixture and the embedded announce agree on it.
  backendIsUp,
  backendState,
  sendToChild,
  terminateChild,
  // The empty-pane watchdog, exported because the bug it carried was exactly this: a timer body that throws when
  // Electron has already released the view's webContents. scripts/inprocess-view-lifecycle.test.cjs runs the real
  // body against a destroyed pane and against a live one.
  warnOnEmptyView,
  // The two halves of "the shown pane is the painted pane", exported so scripts/pane-visibility.test.cjs drives the
  // real bodies: a hidden account must give up the visible rectangle, and a pane this process shows is checked
  // against its own document.visibilityState instead of against this process's belief.
  parkHiddenPane,
  parkWarmPane,
  stepAsidePane,
  stackPane,
  PANE_WARM_MS,
  repairPaneVisibility,
  applyPaneRepair,
  readPageVisibility,
  readPageFrameTruth,
  PANE_REPAIR_DELAYS,
  PANE_REPAIR_RUNGS,
  createConfigVersion,
  // The bridge-ready handshake, both halves, driven from a suite instead of re-implemented: the child's announce
  // (installChildSide reading its own backend) and the single-emit probe it uses (askSync must never emit a
  // publisher channel twice — 'signal-app-loaded' and the locale handlers have real side effects).
  installChildSide,
  askSync,
  readSync,
  syncEvent,
};
