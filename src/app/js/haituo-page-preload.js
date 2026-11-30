'use strict';
/*
The one owned preload every Haituo page runs: the shell window and each embedded account view.

Why this file exists — measured on run 46394220306, scripts/inprocess-native-check.cjs, in the packaged app:

  pageErrorSummary: 6× "Connecting to 'haituo-bridge://sync-signal-profile/' violates the following Content
                    Security Policy directive: \"connect-src 'self' https: wss: attachment: bundles: blob:\".
                    The action has been blocked."
  badge text:       "海拓注入层未连上主程序：Failed to fetch"
  childDatabases:   exists:false — because launch-signal-profile was blocked the same way, so no account ever
                    started. One cause, five failing checks.

The policy is a <meta http-equiv="Content-Security-Policy"> in src/app/background.html:16-28. That file is one of
scripts/check-signal-frozen.py's CHECKED_FILES: its sha256 is pinned in scripts/signal-upstream.json and its bytes
are scanned for the marker regex /haituo|caisheng/i. So widening connect-src is not a small edit, it is the end of
the "Signal core stays official" rule that makes the next upgrade a file copy — that door is closed on purpose.

1.6.9 never needed it. Its layer lived inside bundles/preload/main.js and talked to the main process with
ipcRenderer, and CSP governs network requests, not IPC. This file restores that transport on top of an untouched
core: it is the preload of a window we create, it chains the publisher's own wrapper.js, and it hands the page one
function — haituoPageBridge.call(name, payload) — which the main process already answers as the "caisheng:bridge"
channel (js/haituo-bridge.js:120, registered with the real ipcMain and handed event.sender for free).

Order inside this file is the load-bearing part, and test it is (scripts/page-preload.test.cjs):

  1. capture the raw ipcRenderer.invoke — our own door must not travel through the account relay;
  2. wrapRenderer(ipcRenderer) when this page belongs to an in-process account, so every ipc call that page makes
     afterwards is relayed to that account's own backend, exactly as 1.6.9's spliced preload did;
  3. require the publisher's wrapper.js, because that is where window.SignalContext and activeWindowService come
     from — and it has to run after step 2: a preload binds ipcRenderer methods at load time (ipc.invoke.bind(ipc)),
     so a wrapper applied later would be invisible to whatever Signal already captured;
  4. publish the door. A missing or throwing Signal preload is recorded and does not stop steps 1-4, because an
     account that shows a clear sentence on screen is worth more than an empty rectangle.
*/
const path = require("node:path");

const BRIDGE_CHANNEL = "caisheng:bridge";
const PROFILE_PREFIX = "--caisheng-renderer-profile=";
const PUBLISHER_PRELOAD = path.join("..", "bundles", "preload", "wrapper.js");

const {ipcRenderer, contextBridge} = require("electron");

const message = error => String((error && error.message) || error);

// Step 1. Bound now, while ipcRenderer.invoke is still Electron's own: steps below replace that property.
const rawInvoke = ipcRenderer.invoke.bind(ipcRenderer);

const state = {
  // What this page was asked to be, readable from the page and therefore from the packaged regression: a view
  // that came up without its relay or without Signal's preload says which one failed instead of rendering blank.
  signalPreload: "not-attempted",
  signalPreloadError: "",
  relay: "not-requested",
  relayError: "",
  door: "not-exposed",
  doorError: "",
  channel: BRIDGE_CHANNEL,
  profile: "",
  inprocess: false,
};

const profileArg = process.argv.find(arg => arg.startsWith(PROFILE_PREFIX));
if (profileArg) state.profile = profileArg.slice(PROFILE_PREFIX.length);

// Step 2.
state.inprocess = process.argv.includes("--caisheng-inprocess");
if (state.inprocess) {
  try {
    require("./haituo-inprocess-ipc.js").wrapRenderer(ipcRenderer);
    state.relay = "wrapped";
  } catch (error) {
    state.relay = "failed";
    state.relayError = message(error);
  }
}

// Step 3.
try {
  require(path.join(__dirname, PUBLISHER_PRELOAD));
  state.signalPreload = "loaded";
} catch (error) {
  state.signalPreload = "missing";
  state.signalPreloadError = message(error);
}

// Step 4.
const door = {
  // null rather than undefined: the protocol fallback sends JSON `null` for a route with no payload, and a route
  // must not be able to tell the two doors apart.
  call: (name, payload) => rawInvoke(BRIDGE_CHANNEL, {name, payload: payload === undefined ? null : payload}),
  // The page asks before it decides a route is missing: no door is a different failure from no answer.
  available: () => true,
  state: () => ({...state}),
};

function publish(api) {
  const viaBridge = () => {
    try {
      contextBridge.exposeInMainWorld("haituoPageBridge", api);
      return true;
    } catch (error) {
      state.doorError = message(error);
      return false;
    }
  };
  const viaWindow = () => {
    try {
      // No isolation (a plain node require, or a window built without contextIsolation): the same object is
      // reachable as a plain property, so the transport does not depend on which world this file ran in.
      window.haituoPageBridge = api;
      return true;
    } catch (error) {
      state.doorError = message(error);
      return false;
    }
  };
  state.door = viaBridge() ? "contextBridge" : viaWindow() ? "window" : "unreachable";
  // The status object goes out through whichever world the door used, after state.door is final.
  try {
    if (state.door === "contextBridge") contextBridge.exposeInMainWorld("haituoPagePreload", {...state});
    else window.haituoPagePreload = {...state};
  } catch {}
}

publish(door);

module.exports = {state, door, BRIDGE_CHANNEL, PUBLISHER_PRELOAD};
