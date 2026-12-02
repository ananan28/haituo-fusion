'use strict';
/*
The web-workspace domain: everything the left rail needs from the main process — WhatsApp/Telegram login,
per-account unread badges, in-app notifications, the account/add menus, the account-note prompt and the native
settings window.

In 1.6.x this wiring was spliced into bundles/main.js next to `$p`/`Z`/`$u`. On the official 8.36.0 core it lives
here, and every borrowed identifier is replaced by the ctx the port contract defines:

  $p()      -> ctx.settings.read()        (normalised, migrated)
  Z         -> ctx.mainWindow()           (may be null early; nothing here assumes otherwise)
  $u        -> ctx.profile
  X         -> ctx.log
  p         -> ctx.electron               (BrowserWindow is the boot layer's subclass, so a window created here
                                           gets the renderer injection and ctx.attach for free)
  Yg/Xg     -> globalThis.haituoChildAccounts / haituoChildReady   (the child domain owns the process map; it
                                           publishes them at install time — see `children()` below)
  caishengBridge -> globalThis.caishengBridge                     (same seam, owned by haituo-child-routes.js)

Regions lifted out of `git show acba10a4:src/app/bundles/main.js` (= port204/tmpsyn/old-main.js):

| old region | lines | lands here |
| --- | --- | --- |
| `caisheng:login` (username-login POST + zod-shaped errors) | 29241-29294 | `login()` |
| `caisheng:web-unread-direct` / `reload-web-workspace` / `reload-web-contents` / `get-web-unread-count` / `web-native-send` | 25850-25883 | `registerWebIpc()` |
| `caisheng:webview-replace-text` | 25952-25978 | same block |
| `caisheng:edit-account-label` + `haituoPromptAccountLabel(InPage)` | 29316-29434 | `promptAccountLabel*`, `editAccountLabel()` |
| `haituoShowSettingsWindow` + its three channels | 29476-29641 | `showSettingsWindow()` |
| `caishengShowTopMenu` + `show-add-menu` / `show-account-menu` | 29657-29696 | `showTopMenu()` |
| `caisheng:clear-workspace-data` | 29910-29914 | `clearWorkspaceData()` |
| `caisheng:show-web-notification` + `set-badge-count` → `caisheng:unread-count` | 30819-30835 | `showWebNotification()`, `pushUnreadCount()` |
| MEDIA-01 permission request/check handlers | 29001-29014, 29043-29054 | exported as `mediaPermissionHandler` / `mediaPermissionCheckHandler` |
| gesture tracking on the attached guest (`did-attach-webview`) | 29015-29026 | `installGuestGestureTracking()` |
| `caishengSoftRefreshWindow` | 28564-28589 | `softRefreshMainWindow()` |
| `caishengKeepMainShellVisible` log gate | 29643-29655 | `keepMainShellVisible()` |
| `haituoMacOrderSelectedAccount` + `haituo:order-selected-account` | 28439-28452 | `orderSelectedAccount()` |
| workspace session maps (`HaituoWebContentsByWorkspace` / `HaituoWorkspaceBySession`) | 25613-25614 | module scope, published through ctx |

What deliberately did NOT move here, and what that costs (contract rule 4 — an honest hole, not a stub):

1. **The settings page itself.** The 1.6.9 panel was ~11 KB of HTML spliced inline at old-main.js:29523-29569, and
   the shipped settings UI now lives in `js/caisheng-webview-preload.js` (the React shell's
   `.CaishengPlatformShell__settingsButton`). This module reproduces the *route*: the window, the partition, the
   placement, the raise ordering, and the `haituo-settings://` navigation protocol that turns save/preview/close
   into `ctx.settings.apply()`. Until the page body is restored, the window loads an explicit placeholder that
   states what is missing instead of pretending to be settings. See `missing` in `describe()`.
2. **`caisheng:refresh-current` has no ipcMain listener.** In 1.6.9 it was one line of the renderer splice
   (`bundles/preload/main.js:636`, `caishengOnRefreshCurrent`), which listened for it and reloaded the focused
   account. That bundle is publisher bytes again and `js/haituo-renderer.js` is another agent's file, so the
   channel is wired as a bridge route only and the gap is reported.
3. **Crash isolation belongs to the child domain.** `render-process-gone` for managed WhatsApp guests is installed
   by `js/haituo-child-routes.js` (`installCrashIsolation`, old 639-652). Nothing here duplicates it; the reload
   paths this module owns are the user-requested ones.
*/

const path = require("node:path");
const {createHash} = require("node:crypto");

const APP_DIR = path.resolve(__dirname, "..");
const PRELOAD_PATH = path.join(APP_DIR, "js", "caisheng-webview-preload.js");
const LOGIN_ENDPOINT = process.env.HAITUO_LOGIN_ENDPOINT || "";
const LOGIN_API_KEY = process.env.HAITUO_LOGIN_APIKEY || "";

// 24637 qp + 24641 haituoIsAppFrame / 24648 Jp: our own window may ask for login/cleanup/unread work, the two chat
// hosts may ask for the webview-only channels, nothing else. Both error texts are the 1.6.9 ones verbatim.
const CHAT_HOSTS = new Set([ "web.whatsapp.com", "web.telegram.org" ]);

function hostOf(rawUrl) {
  try {
    return new URL(String(rawUrl || "")).hostname;
  } catch {
    return "";
  }
}
function protocolOf(rawUrl) {
  try {
    return new URL(String(rawUrl || "")).protocol;
  } catch {
    return "";
  }
}
function isAppFrame(rawUrl) {
  const host = hostOf(rawUrl);
  return protocolOf(rawUrl) === "file:" || host === "localhost" || host === "127.0.0.1";
}
function guardOrigin(rawUrl) {
  if (!isAppFrame(rawUrl) && !CHAT_HOSTS.has(hostOf(rawUrl))) throw Error(`不允许的翻译请求来源`);
}
function guardLoginOrigin(rawUrl) {
  if (!isAppFrame(rawUrl)) throw Error(`不允许的登录请求来源`);
}
function guardClearOrigin(rawUrl) {
  if (!isAppFrame(rawUrl)) throw Error(`不允许的清理请求来源`);
}

// A bridge call carries no IpcRendererEvent, so the sender URL comes from the request the protocol handler saw.
function frameUrl(eventOrRequest) {
  if (!eventOrRequest) return "";
  try {
    if (eventOrRequest.senderFrame) return String(eventOrRequest.senderFrame.url || "");
    if (typeof eventOrRequest.url === "string") return eventOrRequest.url;
    if (typeof eventOrRequest.referrer === "string") return eventOrRequest.referrer;
  } catch {}
  return "";
}
function senderUrl(eventOrRequest) {
  if (!eventOrRequest) return "";
  const fromFrame = frameUrl(eventOrRequest);
  if (fromFrame) return fromFrame;
  try {
    return String(eventOrRequest.sender?.getURL?.() || "");
  } catch {
    return "";
  }
}
function sessionOf(eventOrRequest) {
  try {
    return eventOrRequest.sender.session || null;
  } catch {
    return null;
  }
}
// The IPC half gets the guest straight off `event.sender`; a bridge request identifies its webContents by id, so
// both halves can act on the same contents and cannot drift apart.
function senderContents(eventOrRequest) {
  try {
    const sender = eventOrRequest?.sender;
    if (sender && typeof sender.isDestroyed === "function" && !sender.isDestroyed()) return sender;
    if (typeof eventOrRequest?.id === "number") {
      const found = require("electron").webContents.fromId(eventOrRequest.id);
      if (found && !found.isDestroyed()) return found;
    }
  } catch {}
  return eventOrRequest?.sender || null;
}
/* A bridge call has no sender, and two routes refuse to run without one: caisheng:clear-workspace-data and
 * caisheng:reload-web-contents both open with an origin guard, so under the injection layer 清除缓存 and the
 * guest ↻ button failed for every click on the rail — the page simply had no origin to name.
 *
 * js/haituo-bridge.js signs each window it injects with a random token that only that window ever receives, so
 * the shell sends the signature back and this resolves it to the live, still-injected webContents whose URL the
 * guards then read the same way they read an IPC sender's. The caller does not get to choose which window it is
 * claiming to be: a page we never injected (a WhatsApp guest) has no token, and an unguessable one is refused.
 */
function bridgeOwner(payload) {
  const token = payload && typeof payload == "object" ? payload.haituoToken : undefined;
  if (!token) return null;
  try {
    return require("./haituo-bridge.js").ownerOf(token);
  } catch {
    return null;
  }
}
function originOf(eventOrRequest, payload) {
  const direct = senderUrl(eventOrRequest);
  if (direct) return direct;
  const owner = bridgeOwner(payload);
  try {
    return owner && !owner.isDestroyed() ? String(owner.getURL() || "") : "";
  } catch {
    return "";
  }
}
// Every body below takes (event, ...args). A bridge route is called as fn(payload, request), so the request is
// handed in as the trailing argument and the payload fills the first one — one function, two entry points.
function asEvent(eventOrRequest, payload) {
  if (payload !== undefined && payload !== null && (!eventOrRequest || typeof eventOrRequest.sender === "undefined")) return payload;
  return eventOrRequest;
}

/* ------------------------------------------------------------------ the two identity maps (25613-25614)
 * HaituoWebContentsByWorkspace is the only handle the main process has on a <webview> guest: reload, unread
 * polling and the in-page note prompt all go through it. HaituoBySession is what the translate domain asks for
 * when it needs to know which account a session belongs to (attachment scoping). Both are published on ctx so a
 * module installed before or after this one reads the same objects instead of a copy.
 */
const webContentsByWorkspace = new Map();
const workspaceBySession = new WeakMap();

function forgetWorkspaceContents(id, contents) {
  // 25854: only drop the entry while it still points at this contents — a reload replaces the guest, and the old
  // one's `destroyed` fires after the new registration.
  if (webContentsByWorkspace.get(id) === contents) webContentsByWorkspace.delete(id);
}

/* ------------------------------------------------------------------------------- MEDIA-01 (29001-29054)
 * Voice recording asks for audio-only getUserMedia immediately after the user clicks record. The pre-1.6 build
 * denied every permission but notifications, so recording always failed. Approve audio-only media that follows a
 * recent gesture; video and gestureless probes stay denied — no silent microphone access.
 */
const GESTURE_WINDOW_MS = 8000;

function mediaPermissionDecision(contents, permission, details, now) {
  if (permission === "notifications") return true;
  if (permission === "media") {
    const mediaTypes = details?.mediaTypes ?? [];
    const lastGesture = Number(contents?.haituoLastGestureAt ?? 0);
    return mediaTypes.includes("audio") && !mediaTypes.includes("video") && now - lastGesture < GESTURE_WINDOW_MS;
  }
  return false;
}

function mediaPermissionHandler(webContents, permission, callback, details) {
  callback(mediaPermissionDecision(webContents, permission, details, Date.now()));
}

function mediaPermissionCheckHandler(webContents, permission, _requestingOrigin, details) {
  // Same policy as the request handler: the check handler runs before getUserMedia, so a blanket false here
  // would veto every mic request before the request handler ever ran.
  return mediaPermissionDecision(webContents, permission, details, Date.now());
}

// 29015 haituoTrackWebviewGuest: gesture stamps live on the real guest, because will-attach-webview hands us a
// plain webPreferences object, not WebContents (P0-01).
function trackWebviewGuest(_event, guest) {
  if (!guest || typeof guest.on !== "function") return;
  guest.on("before-input-event", (_e, input) => {
    (input.type === "mouseDown" || input.type === "keyDown") && (guest.haituoLastGestureAt = Date.now());
  });
  guest.on("ipc-message", (_e, channel) => {
    channel === "haituo-user-gesture" && (guest.haituoLastGestureAt = Date.now());
  });
}

function installGuestGestureTracking(electron, mainWindow) {
  const contents = mainWindow?.()?.webContents;
  if (!contents || contents.isDestroyed()) return false;
  if (contents.__haituoGuestTracking) return true;
  contents.__haituoGuestTracking = true;
  contents.on("did-attach-webview", trackWebviewGuest);
  return true;
}

// 29078/29085: the workspace session is where the grant has to be installed. The attach handler that decides
// *which* sessions are workspaces belongs to the child domain; this is the seam it calls, with the splice's own
// Electron signatures so it can be handed straight to setPermissionRequestHandler/setPermissionCheckHandler.
function applyWorkspacePermissions(targetSession) {
  if (!targetSession || typeof targetSession.setPermissionRequestHandler !== "function") return false;
  targetSession.setPermissionRequestHandler(mediaPermissionHandler);
  targetSession.setPermissionCheckHandler?.(mediaPermissionCheckHandler);
  return true;
}

// 29074: a WhatsApp guest gets a per-workspace canvas cache key, so two accounts on one machine never share the
// WebGL/IndexedDB canvas bucket. The attach handler is the child domain's; this is the value it appends.
function canvasProfileArgument(workspaceId) {
  return `--haituo-canvas-profile=${createHash("sha256").update("haituo-canvas-v1:" + String(workspaceId)).digest("hex")}`;
}

/* ------------------------------------------------------------------------- child-domain seams
 * The child domain (haituo-child-routes.js) owns the profile processes, the embedded views and the selected
 * account. This module reads them through the maps it publishes rather than keeping a second copy, so a refresh
 * or a note prompt can never act on a stale child.
 */
function childAccounts() {
  return globalThis.haituoChildAccounts instanceof Map ? globalThis.haituoChildAccounts : new Map();
}
function readyChildren() {
  return globalThis.haituoChildReady instanceof Set ? globalThis.haituoChildReady : new Set();
}
function bridgeObject() {
  return globalThis.caishengBridge && typeof globalThis.caishengBridge === "object" ? globalThis.caishengBridge : null;
}
function sendToChild(child, payload) {
  if (!child || child.killed || child.exitCode !== null || !child.connected) return false;
  try {
    child.send(payload, () => {});
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------- 28564 caishengSoftRefreshWindow (window layer)
 * A soft refresh reloads the main renderer. Doing that while the window is hidden resets the UI behind the
 * user's back, so it resumes only when shown; one navigation may be in flight at a time.
 */
let softRefreshPromise = null;

function softRefreshMainWindow(mainWindow, guards, log) {
  const win = mainWindow();
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false;
  if (!guards.keepShellVisibleAllowed({ visible: win.isVisible(), minimized: win.isMinimized() })) {
    log.info(`haituo: soft refresh skipped while window is hidden or minimized`);
    return false;
  }
  if (softRefreshPromise) return true;
  const contents = win.webContents;
  softRefreshPromise = new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      contents.removeListener("did-finish-load", loaded);
      contents.removeListener("destroyed", destroyed);
    };
    const loaded = () => {cleanup(); resolve()};
    const destroyed = () => {cleanup(); resolve()};
    contents.once("did-finish-load", loaded);
    contents.once("destroyed", destroyed);
    timer = setTimeout(() => {cleanup(); reject(new Error(`Signal refresh navigation timed out`))}, 30000);
    // Leave the initiating IPC/executeJavaScript stack before the native navigation.
    setImmediate(() => {
      if (contents.isDestroyed()) return destroyed();
      try {
        contents.reloadIgnoringCache();
      } catch (error) {cleanup(); reject(error)}
    });
  }).catch(error => log.warn(`Haituo refresh failed: ${error?.message ?? error}`)).finally(() => {
    softRefreshPromise = null;
  });
  return true;
}

// 29643 caishengKeepMainShellVisible: layout work may run while the app sits in the tray; restoring may not.
function keepMainShellVisible(mainWindow, guards, log) {
  const win = mainWindow();
  if (win && !win.isDestroyed() && !guards.keepShellVisibleAllowed({ visible: win.isVisible(), minimized: win.isMinimized() })) {
    const now = Date.now();
    if (now - keepVisibleLogAt > 60000) {
      keepVisibleLogAt = now;
      log.info(`haituo: keepVisible skipped while window is hidden or minimized`);
    }
  }
  return true;
}
let keepVisibleLogAt = 0;

/* ---------------------------------------------------------------- 29232 ov: server error message shape */
function serverError(error, fallback) {
  if (error && typeof error == "object") {
    const {error: message, message: detail} = error;
    if (typeof message == "string" && message) return message;
    if (typeof detail == "string" && detail) return detail;
  }
  return fallback;
}

/* ------------------------------------------------- 29243 iv/av: the login request/response shapes
 * The splice used the zod instances Signal's bundle already carried. Re-expressed with hand-written checks so
 * this module owns no bundler internals: same required fields, same coercion to string, same INVALID_REQUEST
 * answer on a mismatch. Phone numbers are validated by shape only and never logged.
 */
const LOGIN_USERNAME = /^[A-Za-z0-9_.@-]{1,64}$/u;
const LOGIN_PASSWORD = /^.{1,128}$/u;

function parseLoginRequest(value) {
  if (!value || typeof value != "object") return {success: false};
  const username = typeof value.username == "string" ? value.username.trim() : "";
  const password = typeof value.password == "string" ? value.password : "";
  if (!LOGIN_USERNAME.test(username) || !LOGIN_PASSWORD.test(password)) return {success: false};
  const data = { username, password };
  if (typeof value.proxyUrl == "string" && value.proxyUrl.trim()) data.proxyUrl = value.proxyUrl.trim().slice(0, 256);
  return { success: true, data };
}

function parseLoginResponse(value) {
  // av: the caller needs a token-ish payload back; anything without it is an incomplete server answer.
  if (!value || typeof value != "object") return { success: false };
  if (value.ok === false) return { success: true, data: { ok: false, code: String(value.code || "SERVER_ERROR"), error: String(value.error || "登录服务器返回的数据不完整") } };
  if (typeof value.token != "string" || !value.token.trim()) return { success: false };
  const data = { ok: true, token: value.token };
  for (const field of [ "userId", "email", "phone", "displayName", "plan", "expiresAt" ]) {
    if (typeof value[field] == "string" && value[field]) data[field] = value[field];
    else if (typeof value[field] == "number") data[field] = value[field];
  }
  return { success: true, data };
}

/* =============================================================================== install */
function install(ctx) {
  if (!ctx || !ctx.electron || !ctx.settings || !ctx.mainWindow) {
    throw Error("haituo-web-routes needs ctx.electron / ctx.settings / ctx.mainWindow");
  }
  const electron = ctx.electron;
  const {app, ipcMain, BrowserWindow, Notification, clipboard, dialog, net, session, shell, webContents: webContentsApi} = electron;
  const log = ctx.log;
  const guards = require("./haituo-window-guards.js");
  const network = require("./haituo-network.js");
  const mainWindow = () => ctx.mainWindow();
  const config = () => ctx.settings.read();

  const wired = [];
  const notes = [];
  const register = (kind, channel, routeName, handler) => {
    try {
      if (kind === "handle") {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, handler);
      } else {
        ipcMain.removeAllListeners(channel);
        ipcMain.on(channel, handler);
      }
      wired.push("ipc:" + channel);
    } catch (error) {
      log.error("haituo-web: ipc " + channel + " failed: " + String((error && error.message) || error));
      notes.push(channel + ": " + String((error && error.message) || error));
    }
    if (ctx.bridge && routeName) {
      try {
        // A route is called as fn(payload, eventOrRequest, ctx); an ipcMain handler gets (event, ...args). The
        // bridge request is handed in as the trailing argument so both halves run the same body unchanged.
        ctx.bridge.addRoute(routeName, kind === "on"
          ? (payload, eventOrRequest) => (handler(asEvent(eventOrRequest, payload), payload), { ok: true })
          : (payload, eventOrRequest) => handler(asEvent(eventOrRequest, payload), payload));
        wired.push("route:" + routeName);
      } catch (error) {
        log.error("haituo-web: route " + routeName + " failed: " + String((error && error.message) || error));
        notes.push("route " + routeName + ": " + String((error && error.message) || error));
      }
    }
  };

  /* ------------------------------------------------------------------ 29241 caisheng:login
   * Chat, login and media must never inherit a translation proxy, so the proxy is reset before the request and
   * the whole exchange answers with a shaped object — never a throw — so the page can render the reason.
   */
  async function login(_event, incoming) {
    guardLoginOrigin(senderUrl(_event));
    const parsed = parseLoginRequest(incoming);
    if (!parsed.success) return { ok: false, code: "INVALID_REQUEST", error: "账号或密码格式不正确" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      await session.defaultSession.setProxy(parsed.data.proxyUrl
        ? { proxyRules: String(parsed.data.proxyUrl).slice(0, 256) }
        : { mode: "system" });
      await session.defaultSession.closeAllConnections();
      const response = await net.fetch(LOGIN_ENDPOINT, {
        method: "POST",
        headers: {
          Accept: "application/json",
          apikey: LOGIN_API_KEY,
          Authorization: "Bearer " + LOGIN_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(parsed.data),
        signal: controller.signal,
      });
      const text = await response.text();
      let body;
      try {
        body = text ? JSON.parse(text) : void 0;
      } catch {
        body = void 0;
      }
      if (!response.ok) return { ok: false, code: "SERVER_ERROR", error: serverError(body, `登录服务器错误 (${response.status})`) };
      const shape = parseLoginResponse(body);
      return shape.success ? shape.data : { ok: false, code: "SERVER_ERROR", error: "登录服务器返回的数据不完整" };
    } catch (error) {
      return {
        ok: false,
        code: "NETWORK_ERROR",
        error: error instanceof Error && error.name === "AbortError"
          ? "连接登录服务器超时，请稍后重试"
          : "无法连接登录服务器，请检查网络或代理设置",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /* ------------------------------------------------------------- 25850 the web-account channels */
  function webUnreadDirect(event, payload) {
    // Only the guest that owns this workspace id may report its badge, and the report only reaches the shell.
    const id = String(payload?.id || "");
    const win = mainWindow();
    if (!payload?.id || !id || !win || win.isDestroyed()) return;
    const registered = webContentsByWorkspace.get(id);
    const sessionWorkspace = workspaceBySession.get(sessionOf(event));
    if ((registered && registered !== event.sender) || (!registered && sessionWorkspace !== id)) return;
    if (!registered) {
      webContentsByWorkspace.set(id, event.sender);
      event.sender.once("destroyed", () => forgetWorkspaceContents(id, event.sender));
    }
    win.webContents.send("caisheng:unread-count", { ...payload, id });
  }

  async function reloadWebWorkspace(_event, workspaceId) {
    const contents = webContentsByWorkspace.get(String(workspaceId));
    if (!contents || contents.isDestroyed()) throw Error(`网页账号不存在或尚未加载`);
    contents.stop();
    contents.reload();
    return { ok: true };
  }

  async function reloadWebContents(event, body) {
    // 1.6.9's shell passed a bare contents id over IPC; the rail passes {contentsId, haituoToken} because a
    // bridge call needs the signature to have an origin at all. Both shapes stay accepted.
    const contentsId = typeof body == "object" && body ? body.contentsId : body;
    guardOrigin(originOf(event, body));
    const contents = webContentsApi.fromId(Number(contentsId));
    // The account is whichever web contents this layer registered for that id, which since the pane rewrite is an
    // embedded view rather than a <webview> guest (see haituo-child-routes openWebWorkspace). The type test stays
    // for callers that only know a contents id.
    const hosted = contents && !contents.isDestroyed() && (contents.getType() === "webview" || [...webContentsByWorkspace.values()].includes(contents));
    if (!hosted) throw Error(`网页账号不存在或尚未加载`);
    contents.reload();
    return { ok: true };
  }

  async function getWebUnreadCount(_event, contentsId) {
    const contents = webContentsApi.fromId(Number(contentsId));
    if (!contents || contents.isDestroyed() || contents === mainWindow()?.webContents) return 0;
    const value = await contents.executeJavaScript(UNREAD_PROBE, true).catch(() => 0);
    return Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
  }

  async function webNativeSend(event) {
    const sender = event.sender;
    const frame = event.senderFrame;
    let url;
    try {
      url = new URL(frame?.url || "");
    } catch {
      return false;
    }
    // Only the two chat hosts, only their main frame, and only a window the user is actually looking at.
    if (frame !== sender.mainFrame || url.protocol !== "https:" || ![ "web.whatsapp.com", "web.telegram.org" ].includes(url.hostname)) return false;
    const host = BrowserWindow.fromWebContents(sender);
    if (!host || host.isDestroyed() || !host.isVisible() || host.isMinimized()) return false;
    host.focus();
    sender.focus();
    sender.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    sender.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
    return true;
  }

  async function webviewReplaceText(event, translated) {
    guardOrigin(frameUrl(event));
    if (typeof translated !== "string" || !translated.trim() || translated.length > 3e4) throw Error(`译文无效`);
    const original = await clipboard.readText();
    try {
      const selectAllModifier = process.platform === "darwin" ? "meta" : "control";
      event.sender.focus();
      event.sender.sendInputEvent({ type: "keyDown", keyCode: "A", modifiers: [ selectAllModifier ] });
      event.sender.sendInputEvent({ type: "keyUp", keyCode: "A", modifiers: [ selectAllModifier ] });
      event.sender.sendInputEvent({ type: "keyDown", keyCode: "Backspace" });
      event.sender.sendInputEvent({ type: "keyUp", keyCode: "Backspace" });
      await clipboard.writeText(translated);
      event.sender.paste();
      await new Promise(resolve => setTimeout(resolve, 120));
      return { ok: true };
    } finally {
      // The user's clipboard comes back whatever happened above — the replace is not allowed to eat it.
      await clipboard.writeText(original);
    }
  }

  /* --------------------------------------------------------- 30819 caisheng:show-web-notification */
  function showWebNotification(_event, payload) {
    if (!payload || typeof payload != "object") return false;
    const title = String(payload.title || "WhatsApp").slice(0, 80);
    const body = String(payload.body || "收到新消息").slice(0, 200);
    // No bounds and no anchor on purpose: the notification is the OS's to place. The floating pieces we do place
    // ourselves (menus, overlays) hang off the parent window's top-left, never off a screen edge — his window can
    // be wider than his display, and a right/bottom-anchored entry point ends up unreachable (fix204).
    if (Notification.isSupported()) new Notification({ title, body, silent: false }).show();
    const win = mainWindow();
    win && !win.isFocused() && win.flashFrame(true);
    return true;
  }

  // 30827: Signal's own badge count is also the shell's unread push for the main account.
  function drivePage(contents, script) {
    // Only a window this process injected is worth scripting into: a guest has no window.Haituo, and executing
    // into it would answer with a ReferenceError instead of the feature.
    try {
      if (!contents || contents.isDestroyed() || !contents.__haituoInjected) return false;
      contents.executeJavaScript(script, true).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  function pushUnreadCount(count, id) {
    const win = mainWindow();
    if (!win || win.isDestroyed()) return;
    const value = Math.max(0, Math.floor(Number(count) || 0));
    // The splice-era shell listened on ipcRenderer, so that channel still carries the payload. The injected rail
    // has no ipcRenderer at all, so the same number also travels as a call into window.Haituo.workbench.unread.
    // Dropping either half silences a badge for one of the two builds.
    win.webContents.send("caisheng:unread-count", { id, count: value });
    drivePage(win.webContents, "window.Haituo&&window.Haituo.workbench&&window.Haituo.workbench.unread("
      + JSON.stringify({ id, count: value, stableZero: true }) + ")");
  }

  // 30827: Signal's own badge channel is also the shell's unread push. The splice ran it in whichever process
  // owned the count — the main one writes straight to the shell, a child profile reports up over IPC (the child
  // domain relays that message back, see the child-process-message listener below).
  function setBadgeCount(_event, count) {
    app.setBadgeCount(count);
    if (ctx.profile === "signal-main") pushUnreadCount(count, "signal-main");
    else sendToChild(process, { type: "caisheng-unread-count", id: ctx.profile, count });
  }

  /* ------------------------------------------------------------- 29910 caisheng:clear-workspace-data */
  async function clearWorkspaceData(event, body) {
    // Same two shapes as reload-web-contents: a bare partition string from Signal's own IPC, or the rail's
    // {partition, haituoToken} over the bridge.
    const partition = typeof body == "object" && body ? body.partition : body;
    guardClearOrigin(originOf(event, body));
    if (typeof partition != "string" || !WORKSPACE_PARTITION.test(partition)) throw Error(`Invalid Caisheng workspace partition`);
    const target = session.fromPartition(partition);
    applyWorkspacePermissions(target);
    await target.clearStorageData();
    await target.clearCache();
    await target.closeAllConnections();
    return { ok: true };
  }

  /* ---------------------------------------------------------------- 29316 the account-note prompt */
  let labelPromptWindow;

  function promptAccountLabel(ownerWindow, label) {
    const current = typeof label == "string" ? label.slice(0, 40) : "";
    return new Promise(resolve => {
      if (!ownerWindow || ownerWindow.isDestroyed()) return resolve(null);
      labelPromptWindow && !labelPromptWindow.isDestroyed() && labelPromptWindow.destroy();
      const parentBounds = ownerWindow.getBounds(), width = 390, height = 164;
      const promptWindow = new BrowserWindow({
        parent: ownerWindow,
        modal: false,
        show: false,
        frame: false,
        alwaysOnTop: true,
        focusable: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        autoHideMenuBar: true,
        width,
        height,
        // Centred on the parent's own x, offset from its top: never anchored to a screen edge.
        x: Math.round(parentBounds.x + Math.max(0, (parentBounds.width - width) / 2)),
        y: Math.round(parentBounds.y + 76),
        backgroundColor: "#0b0906",
        webPreferences: { partition: "haituo-native-interface", nodeIntegration: false, contextIsolation: true, sandbox: true },
      });
      labelPromptWindow = promptWindow;
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        labelPromptWindow === promptWindow && (labelPromptWindow = void 0);
        resolve(typeof value == "string" && value.trim() ? value.trim().slice(0, 40) : null);
        promptWindow.isDestroyed() || promptWindow.destroy();
      };
      const reveal = () => {
        if (promptWindow.isDestroyed()) return;
        ownerWindow.isMinimized() && ownerWindow.restore();
        ownerWindow.isVisible() || ownerWindow.show();
        raiseOverlayWindow(promptWindow);
        try {
          promptWindow.moveTop(), promptWindow.focus();
        } catch {}
      };
      promptWindow.on("closed", () => finish(null));
      promptWindow.webContents.on("will-navigate", (navEvent, url) => {
        if (!url.startsWith("haituo-label://")) return;
        navEvent.preventDefault();
        try {
          const parsed = new URL(url);
          finish(parsed.hostname === "save" ? parsed.searchParams.get("value") : null);
        } catch {
          finish(null);
        }
      });
      const initial = JSON.stringify(current).replace(/</gu, "\\u003c");
      const html = LABEL_PROMPT_HTML(initial, nativeSettingsCss(config().nativeTheme));
      promptWindow.once("ready-to-show", reveal);
      promptWindow.webContents.once("did-finish-load", reveal);
      promptWindow.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)).then(reveal).catch(() => finish(null));
    });
  }

  function promptAccountLabelInPage(owner, label) {
    const target = owner && !owner.isDestroyed?.() ? owner : null;
    if (!target || target.webContents?.isDestroyed?.()) return Promise.resolve(null);
    const current = typeof label == "string" ? label.slice(0, 40) : "";
    const initial = JSON.stringify(current).replace(/</gu, "\\u003c");
    return target.webContents.executeJavaScript(accountLabelOverlayScript(initial), true)
      .then(value => typeof value == "string" && value.trim() ? value.trim().slice(0, 40) : null)
      .catch(() => null);
  }

  const pendingLabelRequests = new Map();
  let labelRequestSequence = 0;

  function requestChildLabel(child, current) {
    return new Promise(resolve => {
      if (!child || child.killed || child.exitCode !== null || !child.connected) return resolve(null);
      const requestId = `${process.pid}-${Date.now()}-${++labelRequestSequence}`;
      const timer = setTimeout(() => {
        const pending = pendingLabelRequests.get(requestId);
        pending && (pendingLabelRequests.delete(requestId), pending.resolve(null));
      }, 120000);
      pendingLabelRequests.set(requestId, { child, resolve, timer });
      sendToChild(child, { type: "caisheng-edit-account-label-in-page", requestId, label: current });
    });
  }

  async function editAccountLabel(event, payload) {
    const current = typeof payload?.label == "string" ? payload.label.slice(0, 40) : "";
    const win = mainWindow();
    if (ctx.profile === "signal-main" && payload?.platformId === "signal" && typeof payload?.id == "string" && payload.id !== "signal-main") {
      if (process.env.HAITUO_INPROCESS === "1") {
        const view = bridgeObject()?.viewFor?.(payload.id);
        return view ? promptAccountLabelInPage(view, current) : null;
      }
      const child = childAccounts().get(payload.id);
      if (child && !child.killed && child.exitCode === null && child.connected) return requestChildLabel(child, current);
    }
    if (ctx.profile === "signal-main" && payload?.platformId !== "signal" && typeof payload?.id == "string") {
      const webview = webContentsByWorkspace.get(payload.id);
      if (webview && !webview.isDestroyed()) return promptAccountLabelInPage({ webContents: webview, isDestroyed: () => false }, current);
    }
    return promptAccountLabelInPage(win, current);
  }

  /* ----------------------------------------------------------- 29296 overlay raising order (macOS) */
  const overlayWindows = new Set();

  function restackOverlays() {
    // macOS only: our floating windows must sit above the visible account window and below each other in
    // creation order. Nothing here touches screen coordinates.
    if (process.platform !== "darwin" || ctx.profile !== "signal-main") return;
    let above = mainWindow()?.getMediaSourceId?.();
    for (const win of overlayWindows) {
      if (!win || win.isDestroyed()) continue;
      try {
        if (above) win.moveAbove(above);
        above = win.getMediaSourceId?.() || above;
      } catch {}
    }
  }

  function raiseOverlayWindow(win) {
    if (!win || win.isDestroyed()) return false;
    if (process.platform === "darwin" && ctx.profile === "signal-main" && !overlayWindows.has(win)) {
      overlayWindows.add(win);
      win.on("show", restackOverlays);
      win.on("hide", restackOverlays);
      win.once("closed", () => {overlayWindows.delete(win); restackOverlays()});
    }
    try {
      orderSelectedAccount();
      win.setAlwaysOnTop(false);
      win.show();
      win.focus();
    } catch {
      try {
        win.show();
      } catch {}
    }
    // A user-requested overlay must not reclaim focus after another app is activated.
    return true;
  }

  /* ---------------------------------------------------- 28439 haituo:order-selected-account (mac only) */
  function orderSelectedAccount() {
    // Embedded accounts render inside the main window; their backend windows must never be ordered above it.
    if (process.env.HAITUO_INPROCESS === "1") return false;
    if (process.platform !== "darwin" || ctx.profile !== "signal-main") return false;
    const win = mainWindow();
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return false;
    const selected = selectedAccount();
    if (!selected || selected.width <= 0 || selected.height <= 0) return false;
    const child = childAccounts().get(selected.id);
    if (!child || !readyChildren().has(selected.id)) return false;
    sendToChild(child, { type: "haituo-order-account", parentSourceId: win.getMediaSourceId() });
    return true;
  }

  let selectedAccountPayload = null;
  function selectedAccount() {
    return globalThis.haituoSelectedAccount && typeof globalThis.haituoSelectedAccount === "object"
      ? globalThis.haituoSelectedAccount
      : selectedAccountPayload;
  }

  /* --------------------------------------------------------------- 29476 the native settings window */
  let settingsWindow;
  const settingsOwners = new Set();

  function setShortcutRecording(active) {
    if (ctx.profile !== "signal-main") {
      process.send?.({ type: "haituo-shortcut-recording", active: !!active });
      return;
    }
    clearTimeout(shortcutRecordingTimer);
    shortcutRecordingActive = !!active;
    if (shortcutRecordingActive) {
      shortcutRecordingTimer = setTimeout(() => setShortcutRecording(false), 30000);
    } else if (settingsOwners.size) {
      settingsVisibility(true, [...settingsOwners][0]);
    }
  }
  let shortcutRecordingActive = false;
  let shortcutRecordingTimer;

  function settingsVisibility(open, owner = "main") {
    // Escape is handled by before-input-event inside our own windows. A system-wide Escape shortcut would close
    // the settings from any other app, so none is registered.
    if (ctx.profile !== "signal-main") {
      process.send?.({ type: "haituo-settings-visibility", open, owner });
      return;
    }
    if (open) settingsOwners.add(owner);
    else settingsOwners.delete(owner);
  }

  function closeAllSettings() {
    settingsWindow?.close();
    const win = mainWindow();
    win && !win.isDestroyed() && win.webContents.send("haituo:close-settings");
    settingsOwners.clear();
    for (const child of childAccounts().values()) sendToChild(child, { type: "haituo-close-settings-view" });
  }

  // 29600/29612: the page talks back through a privileged-looking custom URL. It is never registered as a scheme
  // (nothing serves it) — the window's own will-navigate intercepts it, which is exactly how 1.6.9 worked.
  function handleSettingsNavigation(navEvent, url) {
    if (!url.startsWith("haituo-settings://")) return;
    navEvent.preventDefault();
    try {
      const parsed = new URL(url), action = parsed.hostname;
      if (action === "close") return void settingsWindow?.close();
      const payload = JSON.parse(parsed.searchParams.get("value") || "{}");
      const applied = ctx.settings.apply(payload);
      // Keep the window open on a refused write so the status line can show why; closing it would look like the
      // save succeeded.
      if (applied?.ok === false) throw Error(applied.error || "设置保存失败");
      if (action === "screenshot") {
        // 29622: the panel hands the pick straight to the screenshot domain, after a beat so it can close first.
        settingsWindow?.close();
        setTimeout(() => ctx.triggerScreenshot?.(), 250);
      }
      if (action === "save") settingsWindow?.close();
    } catch (error) {
      const status = settingsWindow && !settingsWindow.isDestroyed() ? settingsWindow.webContents : null;
      status && !status.isDestroyed() && status
        .executeJavaScript(`document.getElementById('status').textContent=${JSON.stringify(String(error.message || error))}`)
        .catch(() => {});
    }
  }

  function showSettingsWindow() {
    if (process.platform === "darwin") {
      if (ctx.profile !== "signal-main") {
        process.send?.({ type: "haituo-show-settings-panel" });
        return { ok: true };
      }
      const win = mainWindow();
      if (!win || win.isDestroyed()) return { ok: false };
      // The macOS shell keeps settings inside the React page; clicking its button is the 1.6.9 behaviour.
      win.webContents.executeJavaScript(`(()=>{if(!document.querySelector('.CaishengPlatformShell__settings'))document.querySelector('.CaishengPlatformShell__settingsButton')?.click()})()`).catch(() => {});
      return { ok: true };
    }
    const owner = mainWindow();
    if (!owner || owner.isDestroyed()) return { ok: false };
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      raiseOverlayWindow(settingsWindow);
      return { ok: true };
    }
    const width = 438;
    const height = Math.max(560, Math.min(790, owner.getBounds().height - 72));
    // Placed relative to the parent's own bounds, never to the display: a right-edge screen anchor would put the
    // panel off a window that is wider than the monitor.
    const place = () => {
      const win = mainWindow();
      if (!settingsWindow || settingsWindow.isDestroyed() || !win || win.isDestroyed()) return;
      const bounds = win.getBounds();
      settingsWindow.setBounds({
        x: Math.round(bounds.x + bounds.width - width - 14),
        y: Math.round(bounds.y + 58),
        width,
        height: Math.max(560, Math.min(790, bounds.height - 72)),
      }, false);
    };
    const hideWithParent = () => { settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.hide() };
    const showWithParent = () => { settingsWindow && !settingsWindow.isDestroyed() && (place(), raiseOverlayWindow(settingsWindow)) };
    const closeWithParent = () => { settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.destroy() };

    settingsWindow = new BrowserWindow({
      parent: owner,
      modal: false,
      show: false,
      frame: false,
      alwaysOnTop: true,
      focusable: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      width,
      height,
      backgroundColor: "#080704",
      webPreferences: { partition: "haituo-native-interface", nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    place();
    settingsVisibility(true, "native");
    settingsWindow.webContents.on("will-navigate", handleSettingsNavigation);
    settingsWindow.once("ready-to-show", () => raiseOverlayWindow(settingsWindow));
    settingsWindow.webContents.once("did-finish-load", () => raiseOverlayWindow(settingsWindow));
    settingsWindow.once("closed", () => {
      settingsVisibility(false, "native");
      owner.removeListener("move", place);
      owner.removeListener("resize", place);
      owner.removeListener("minimize", hideWithParent);
      owner.removeListener("hide", hideWithParent);
      owner.removeListener("restore", showWithParent);
      owner.removeListener("show", showWithParent);
      owner.removeListener("closed", closeWithParent);
      settingsWindow = void 0;
    });
    owner.on("move", place);
    owner.on("resize", place);
    owner.on("minimize", hideWithParent);
    owner.on("hide", hideWithParent);
    owner.on("restore", showWithParent);
    owner.on("show", showWithParent);
    owner.on("closed", closeWithParent);

    const stored = config();
    // The panel body belongs to haituo-settings-panel.js (it owns the control contract and the redaction
    // round-trip); this window is only the host. Without that module we still say what is missing instead of
    // showing a dead form.
    const redactedStored = ctx.settings.redact(stored);
    const configJson = JSON.stringify({
      ...redactedStored,
      brandBadgeText: network.normalizeBadge(redactedStored.brandBadgeText),
      screenshotShortcut: redactedStored.screenshotShortcut || "CommandOrControl+Alt+O",
    }).replace(/</gu, "\\u003c");
    const html = ctx.haituoSettingsPanel && typeof ctx.haituoSettingsPanel.body === "function"
      ? ctx.haituoSettingsPanel.body(configJson, nativeSettingsCss(stored.nativeTheme))
      : SETTINGS_PAGE_HTML(configJson, nativeSettingsCss(stored.nativeTheme));
    settingsWindow.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)).then(() => {
      raiseOverlayWindow(settingsWindow);
    }).catch(error => {
      log.warn(`Haituo native settings load failed: ${error?.code || "unknown"}`);
      settingsWindow?.close();
    });
    return { ok: true };
  }

  /* ------------------------------------------------------------- 29657 the two top-rail menus */
  let menuOpen = false;

  function showTopMenu(title, items) {
    if (process.env.HAITUO_WINDOW_TEST === "1" && process.env.HAITUO_TEST_ADD_ACCOUNT === "1") return Promise.resolve("signal");
    return new Promise(resolve => {
      const win = mainWindow();
      if (!win || win.isDestroyed()) return resolve(null);
      menuOpen = true;
      electron.nativeTheme.themeSource = config().nativeTheme === "light" ? "light" : "dark";
      if (process.platform === "darwin") {
        restackOverlays();
        orderSelectedAccount();
      }
      let settled = false;
      const menuTimer = process.platform === "darwin" ? setInterval(orderSelectedAccount, 40) : null;
      const finish = value => {
        if (settled) return;
        if (menuTimer) clearInterval(menuTimer);
        settled = true;
        menuOpen = false;
        resolve(typeof value == "string" ? value : null);
        setTimeout(restackOverlays, 80);
      };
      const menu = electron.Menu.buildFromTemplate([
        { label: String(title), enabled: false },
        { type: "separator" },
        ...items.map(item => ({ label: String(item.label), type: "normal", click: () => finish(String(item.value)) })),
      ]);
      // popup() against the window, not against cursor/screen coordinates — the anchor rule again.
      menu.popup({ window: win, callback: () => finish(null) });
      if (process.env.HAITUO_VERIFY_RUNTIME === "1" && title === "新增账号") {
        process.once("haituo-verify-select-add-account", () => {finish("signal"); menu.closePopup(win)});
      }
    });
  }

  /* ============================================================== registrations */
  register("handle", "caisheng:login", "caisheng.login", login);
  register("handle", "caisheng:reload-web-workspace", "caisheng.reload-web-workspace", reloadWebWorkspace);
  register("handle", "caisheng:reload-web-contents", "caisheng.reload-web-contents", reloadWebContents);
  register("handle", "caisheng:get-web-unread-count", "caisheng.get-web-unread-count", getWebUnreadCount);
  register("handle", "caisheng:web-native-send", "caisheng.web-native-send", webNativeSend);
  register("handle", "caisheng:webview-replace-text", "caisheng.webview-replace-text", webviewReplaceText);
  register("handle", "caisheng:show-web-notification", "caisheng.show-web-notification", showWebNotification);
  register("handle", "caisheng:clear-workspace-data", "caisheng.clear-workspace-data", clearWorkspaceData);
  register("handle", "caisheng:edit-account-label", "caisheng.edit-account-label", editAccountLabel);
  register("handle", "caisheng:show-account-menu", "caisheng.show-account-menu", () => showTopMenu("账号管理", ACCOUNT_MENU_ITEMS));
  register("handle", "caisheng:show-add-menu", "caisheng.show-add-menu", () => showTopMenu("新增账号", ADD_MENU_ITEMS));
  register("handle", "caisheng:show-settings-window", "caisheng.show-settings-window", () => showSettingsWindow());
  register("on", "caisheng:show-settings-window-event", "caisheng.show-settings-window-event", () => {
    showSettingsWindow().catch(() => {});
  });
  register("on", "caisheng:show-settings-window-sync", "caisheng.show-settings-window-sync", event => {
    try {
      showSettingsWindow().catch(error => log.warn(`Haituo settings window failed: ${error?.message ?? error}`));
      event.returnValue = { ok: true };
    } catch (error) {
      log.warn(`Haituo settings window failed: ${error?.message ?? error}`);
      event.returnValue = { ok: false };
    }
  });
  register("on", "haituo:order-selected-account", "haituo.order-selected-account", () => {orderSelectedAccount()});

  // 25850 caisheng:web-unread-direct is an ipcMain.on channel fed by the guest preload. It stays IPC-only: a
  // remote page must not be able to forge a badge for another account through the public bridge.
  try {
    ipcMain.removeAllListeners("caisheng:web-unread-direct");
    ipcMain.on("caisheng:web-unread-direct", webUnreadDirect);
    wired.push("ipc:caisheng:web-unread-direct");
  } catch (error) {
    notes.push("caisheng:web-unread-direct: " + String((error && error.message) || error));
  }

  // 25833: the refresh shortcut is caught by before-input-event in the main window and answered here.
  async function refreshCurrent() {
    const win = mainWindow();
    if (ctx.profile !== "signal-main") {
      softRefreshMainWindow(mainWindow, guards, log);
      return { ok: true };
    }
    // A child profile asks us to reload its own shell; the shell then re-asks per account, as in 1.6.9.
    win && !win.isDestroyed() && win.webContents.send("caisheng:refresh-current");
    // ...and the injected rail is asked directly, because it cannot hear the channel above.
    win && !win.isDestroyed() && drivePage(win.webContents,
      "window.Haituo&&window.Haituo.workbench&&window.Haituo.workbench.refresh()");
    return { ok: true };
  }
  register("handle", "caisheng:refresh-current", "caisheng.refresh-current", refreshCurrent);

  // 30827 set-badge-count is Signal's own channel; observing it is how the shell learns the main account count.
  try {
    ipcMain.removeAllListeners("set-badge-count");
    ipcMain.on("set-badge-count", setBadgeCount);
    wired.push("ipc:set-badge-count");
  } catch (error) {
    notes.push("set-badge-count: " + String((error && error.message) || error));
  }

  // Child-side unread relay: a secondary profile reports up, the shell fans it out (29833).
  if (ctx.profile === "signal-main") {
    const forward = (_event, message) => {
      if (!message || typeof message != "object" || message.type !== "caisheng-unread-count") return;
      const count = Number(message.count);
      typeof count == "number" && Number.isFinite(count) && pushUnreadCount(Math.max(0, Math.floor(count)), String(message.id || ""));
    };
    try {
      app.on("child-process-message", forward);
      wired.push("event:child-process-message");
    } catch (error) {
      notes.push("child-process-message: " + String((error && error.message) || error));
    }
  }

  /* ------------------------------------------------- publish the seams other domains read */
  ctx.workspaceBySession = workspaceBySession;
  ctx.workspaceForSession = target => (target ? workspaceBySession.get(target) : undefined);
  ctx.webContentsByWorkspace = webContentsByWorkspace;
  ctx.mediaPermissionHandler = mediaPermissionHandler;
  ctx.mediaPermissionCheckHandler = mediaPermissionCheckHandler;
  ctx.applyWorkspacePermissions = applyWorkspacePermissions;
  ctx.canvasProfileArgument = canvasProfileArgument;
  ctx.softRefreshMainWindow = () => softRefreshMainWindow(mainWindow, guards, log);
  ctx.showSettingsWindow = () => showSettingsWindow();
  // The window layer needs these three to honour the 1.6.9 stacking rules: a menu or panel that is open, or a
  // shortcut being recorded, must survive an account switch and must not be hidden behind a child window.
  ctx.windowGuardsState = {
    menuOpen: () => menuOpen,
    shortcutRecordingActive: () => shortcutRecordingActive,
    settingsOwners: () => [...settingsOwners],
  };

  // The guest listeners need a main window, which does not exist yet at module-install time.
  const trackGuests = () => installGuestGestureTracking(electron, mainWindow) || notes.push("did-attach-webview: no main window");
  if (!trackGuests()) app.once("ready", trackGuests);

  log.info("haituo-web: wired " + wired.join(", "));
  return wired;
}

/* ------------------------------------------------------------------ the two page bodies
 * Both are strings generated here rather than files under src/app/js so the settings window keeps the 1.6.9
 * partition/sandbox shape (a sandboxed window loading a data: URL — no extra preload, no extra scheme).
 */
function nativeSettingsCss(mode) {
  // 31398 haituoNativeSettingsCss, byte-for-byte: the shared palette the native panels use.
  const dark = mode !== "light";
  const bg = dark ? "#191919" : "#ffffff", fg = dark ? "#eeeeee" : "#202020";
  const field = dark ? "#292929" : "#f3f3f3", edge = dark ? "#555555" : "#c6c6c6";
  return `html,body{color-scheme:${dark ? "dark" : "light"};background:${bg}!important;color:${fg}!important}body,.title,.scroll,.intro,.section,.footer{background:${bg}!important;background-image:none!important;color:${fg}!important;border-color:${edge}!important;box-shadow:none!important}.row>span:first-child,.muted,.fontValue{color:${fg}!important}input,select,button{background:${field}!important;background-image:none!important;color:${fg}!important;border-color:${edge}!important;box-shadow:none!important}input:focus,select:focus{outline:2px solid #3a76f0}.primary{background:#306de1!important;color:#fff!important}.check input{accent-color:#306de1}`;
}

function escapeFragment(value) {
  return String(value).replace(/</gu, "\\u003c");
}

function LABEL_PROMPT_HTML(initial, css) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;font:14px "Microsoft YaHei UI",sans-serif;border-radius:12px;overflow:hidden}.title{-webkit-app-region:drag;padding:13px 16px 8px;font-weight:800;font-size:16px}.body{padding:4px 16px 16px}.hint{margin-bottom:8px}form{display:flex;gap:8px}input{flex:1;min-width:0;height:40px;border-radius:8px;padding:7px 10px;font-size:15px;outline:none}button{height:40px;border-radius:8px;font-weight:800;padding:0 16px;cursor:pointer}</style><style>${css}</style></head><body><div class="title">编辑账号备注</div><div class="body"><div class="hint">备注仅用于区分账号。</div><form><input maxlength="40" autocomplete="off"><button type="submit">保存</button><button class="cancel" type="button">取消</button></form></div><script>const input=document.querySelector('input');input.value=${initial};input.select();document.querySelector('form').onsubmit=e=>{e.preventDefault();location.href='haituo-label://save?value='+encodeURIComponent(input.value)};document.querySelector('.cancel').onclick=()=>location.href='haituo-label://cancel';addEventListener('keydown',e=>{if(e.key==='Escape')location.href='haituo-label://cancel'});</script></body></html>`;
}

// 29378 haituoPromptAccountLabelInPage: the note box is drawn inside the account's own page, so opening it never
// hides or shrinks the chat window.
function accountLabelOverlayScript(initial) {
  return `(() => new Promise(resolve => {
    document.getElementById('haituo-account-label-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'haituo-account-label-overlay';
    overlay.style.cssText = 'position:fixed!important;inset:0!important;z-index:2147483647!important;display:flex!important;align-items:flex-start!important;justify-content:center!important;padding-top:76px!important;background:rgba(0,0,0,.08)!important;box-sizing:border-box!important;pointer-events:auto!important;font-family:"Microsoft YaHei UI",sans-serif!important';
    const dialog = document.createElement('div');
    dialog.style.cssText = 'width:min(390px,calc(100vw - 24px))!important;min-height:164px!important;padding:13px 16px 16px!important;border:1px solid #c58b27!important;border-radius:12px!important;background:linear-gradient(145deg,#18130b,#070605)!important;color:#fff0c8!important;box-shadow:0 18px 55px #000d,0 0 28px #d49a2e44!important;box-sizing:border-box!important;pointer-events:auto!important';
    dialog.innerHTML = '<div style="color:#ffe09a;font-size:16px;font-weight:800;margin-bottom:7px">编辑账号备注</div><div style="color:#cfc4b2;font-size:14px;margin-bottom:10px">备注框位于当前聊天界面内，不会隐藏或缩小聊天窗口。</div><form style="display:flex;gap:8px;margin:0"><input maxlength="40" autocomplete="off" style="flex:1;min-width:0;height:40px;border:2px solid #d49a2e;border-radius:8px;background:#211b12;color:#fffaf0;padding:7px 10px;font:15px Microsoft YaHei UI,sans-serif;outline:none;box-sizing:border-box"><button type="submit" style="height:40px;border:1px solid #ffda71;border-radius:8px;background:linear-gradient(#ffe99b,#d89a25);color:#241700;font-weight:800;padding:0 16px;cursor:pointer">保存</button><button class="haituo-cancel" type="button" style="height:40px;border:1px solid #6f5527;border-radius:8px;background:#242018;color:#f7e6bc;font-weight:800;padding:0 16px;cursor:pointer">取消</button></form>';
    overlay.append(dialog);
    (document.body || document.documentElement).append(overlay);
    const input = dialog.querySelector('input'), form = dialog.querySelector('form'), cancel = dialog.querySelector('.haituo-cancel');
    input.value = ${initial};
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(value);
    };
    const onKey = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish(null);
    };
    document.addEventListener('keydown', onKey, true);
    dialog.addEventListener('keydown', event => event.stopPropagation());
    form.addEventListener('submit', event => {
      event.preventDefault();
      event.stopPropagation();
      finish(input.value);
    });
    cancel.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      finish(null);
    });
    setTimeout(() => { input.focus(); input.select(); }, 0);
    setTimeout(() => { input.focus(); input.select(); }, 120);
  }))()`;
}

/* --------------------------------------------------------------------- the unread probe (25867)
 * A webview guest has no Haituo preload contract for badge counts on every site version, so the shell polls the
 * DOM: prefer an explicit 未读/Unread label, fall back to a small filled numeric chip. Max of the two, floor at 0.
 */
const UNREAD_PROBE = `(()=>{try{let labelled=0,visual=0;for(const el of document.querySelectorAll('button,[role="button"],[role="tab"],[aria-label],span,div')){const text=String(el.innerText||el.textContent||'').replace(/\\s+/g,' ').trim(),label=String(el.getAttribute?.('aria-label')||'');const match=text.match(/^(?:未读|Unread)\\s*(\\d{1,4})$/i)||label.match(/(?:未读|unread)[^\\d]*(\\d{1,4})/i);if(match)labelled=Math.max(labelled,Number(match[1]));if(!/^\\d{1,4}$/.test(text)||el.children.length)continue;const rect=el.getBoundingClientRect(),style=getComputedStyle(el),bg=style.backgroundColor;if(rect.width>=12&&rect.width<=46&&rect.height>=12&&rect.height<=46&&style.display!=='none'&&style.visibility!=='hidden'&&bg!=='rgba(0, 0, 0, 0)'&&bg!=='transparent')visual=Math.max(visual,Number(text))}return Math.max(labelled,visual)}catch{return 0}})()`;

const ACCOUNT_MENU_ITEMS = [
  { value: "edit", label: "编辑备注" },
  { value: "refresh", label: "刷新账号" },
  { value: "upload", label: "上传图标" },
  { value: "open", label: "打开账号" },
  { value: "delete", label: "删除账号" },
];

const ADD_MENU_ITEMS = [
  { value: "signal", label: "新增 Signal" },
  { value: "whatsapp", label: "新增 WhatsApp 账号" },
  { value: "telegram", label: "新增 Telegram 账号" },
];

// A workspace partition is minted by the renderer shell (`persist:` + a platform prefix + the account id). The
// splice validated it with the schema the bundle carried; the equivalent public check is this shape, which is
// what the shell actually produces, and it is the only thing clearWorkspaceData accepts.
const WORKSPACE_PARTITION = /^persist:[a-z0-9][a-z0-9._-]{1,80}$/u;

function SETTINGS_PAGE_HTML(configJson, css) {
  // The full 1.6.9 panel body now lives in haituo-settings-panel.js (bodyHtml), and showSettingsWindow loads
  // that when the module is installed. This stays as the fallback for a build where it is not: the window then
  // names the hole instead of showing a dead form. The haituo-settings:// protocol, the status element and the
  // close button below are real either way.
  return `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;height:100%;font:14px "Microsoft YaHei UI",sans-serif}body{border-radius:12px;overflow:hidden;display:flex;flex-direction:column}.title{-webkit-app-region:drag;flex:0 0 46px;display:flex;align-items:center;padding:0 14px;font-size:17px;font-weight:800}.title button{-webkit-app-region:no-drag;margin-left:auto;width:32px;height:32px;padding:0;font-size:20px}.scroll{flex:1;min-height:0;overflow:auto;padding:12px 14px}.footer{flex:0 0 56px;display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:9px 14px}[hidden]{display:none!important}</style><style id="haituo-native-settings">${css}</style></head><body>
<div class="title">海拓设置<button id="close" title="关闭">×</button></div><div class="scroll"><b>当前配置</b><p>版本徽标：${escapeFragment(JSON.parse(configJson).brandBadgeText || "SVIP")} · Signal 协议 ${escapeFragment(process.env.HAITUO_PROTOCOL || "8.36.0")} · 海拓 ${escapeFragment(process.env.HAITUO_RELEASE || "1.7.5")}</p><p>快捷键与 API 池的设置页面正文尚未随注入层恢复（见 haituo-web-routes.js 头部说明）。此处保存不会修改任何设置。</p></div><div class="footer"><span id="status"></span><button id="cancel" type="button">关闭</button></div>
<script>const cfg=${configJson};function send(action){location.href='haituo-settings://'+action+'?value='+encodeURIComponent(JSON.stringify(cfg))}const close=()=>send('close');document.getElementById('close').onclick=close;document.getElementById('cancel').onclick=close;addEventListener('keydown',e=>{if(e.key==='Escape')close()});</script></body></html>`;
}

module.exports = {
  install,
  // Exported for the retargeted regression suites: they execute the real regions, not re-implementations.
  mediaPermissionHandler,
  mediaPermissionCheckHandler,
  mediaPermissionDecision,
  applyWorkspacePermissions,
  trackWebviewGuest,
  softRefreshMainWindow,
  keepMainShellVisible,
  isAppFrame,
  guardOrigin,
  parseLoginRequest,
  parseLoginResponse,
  nativeSettingsCss,
  SETTINGS_PAGE_HTML,
  accountLabelOverlayScript,
  UNREAD_PROBE,
  WORKSPACE_PARTITION,
  webContentsByWorkspace,
  workspaceBySession,
};
