/*
The bridge: how injected page code reaches the main process, without touching Signal's bundle or preload.

The code we inject runs in the web page, where there is no require() and no ipcRenderer — Signal runs with
context isolation and hands the page only window.SignalContext. A custom protocol closes that gap: the page
fetches haituo-bridge:///call/<name>, the main process answers JSON, and the CORS headers are ours because we
own the scheme. Nothing here depends on the bundle's internals, so it keeps working across Signal releases.

addRoute(name, fn) is the extension point. Every Haituo feature that used to be a splice inside
bundles/main.js becomes a route here plus a call from js/haituo-renderer.js, and registers itself from its own
module instead of from the publisher's file.
*/
const crypto = require("crypto");

const routes = new Map();
const BRIDGE_SCHEME = "haituo-bridge";

/*
 * Which webContents asked. A route called over IPC gets that from event.sender for free; a route called from the
 * injected page gets nothing, because protocol.handle hands us a Request whose URL is the route name. That gap
 * used to make two of them unreachable: caisheng:clear-workspace-data and caisheng:reload-web-contents both
 * start by guarding the sender's origin, and with no sender they rejected the shell's own clicks — 清除缓存 and
 * the guest refresh did nothing at all.
 *
 * So inject() signs each window it touches with a random token that only that window ever sees, and a page-side
 * call that needs origin proof carries it back. ownerOf() resolves it to the live webContents and re-checks
 * __haituoInjected, which is the part that makes this proof rather than a convention: a WhatsApp guest is never
 * injected, so it cannot obtain a token, and guessing one is a 128-bit miss. It is not a capability system — a
 * page that legitimately holds a token can act as its own window and no other.
 */
const tokens = new Map();
let webContentsApi = null;

function issueToken(contents) {
  const token = crypto.randomBytes(16).toString("hex");
  tokens.set(token, contents.id);
  return token;
}

function ownerOf(token) {
  const id = tokens.get(String(token || ""));
  if (!id || !webContentsApi) return null;
  let contents = null;
  try {
    contents = webContentsApi.fromId(id);
  } catch {
    return null;
  }
  if (!contents || contents.isDestroyed() || !contents.__haituoInjected) {
    tokens.delete(String(token));
    return null;
  }
  return contents;
}

// Token maps are keyed by contents id, so a window that closes must take its entry with it or a long-lived
// session accumulates one dead id per reload.
function forgetToken(contentsId) {
  for (const [token, id] of tokens) if (id === contentsId) tokens.delete(token);
}

function addRoute(name, fn) {
  if (typeof fn !== "function") throw new Error("route " + name + " needs a function");
  routes.set(name, fn);
  return true;
}

/*
 * One table, three spellings. The injected page code calls the short form ("translate"), feature modules keep
 * the channel names 1.6.9 used ("caisheng:translate"), and a module may register the dotted form
 * ("caisheng.translate") because that is how its ipc channel reads without a colon collision. Whichever a
 * module picks, the route must be reachable from both sides: a page call that misses its route fails as
 * {ok:false} in the renderer and looks like a dead feature, not like a naming disagreement.
 */
function resolve(name) {
  const raw = String(name || "");
  const bare = raw.replace(/^caisheng[:.]/u, "");
  for (const key of [raw, "caisheng:" + raw, "caisheng." + raw, bare, "caisheng:" + bare, "caisheng." + bare]) {
    const fn = routes.get(key);
    if (fn) return fn;
  }
  return null;
}

function register(electron, ctx) {
  const report = [];
  const { ipcMain, protocol, app } = electron;
  webContentsApi = electron.webContents || null;

  const call = async (name, payload, event) => {
    const route = resolve(name);
    if (!route) throw new Error("unknown bridge route: " + name);
    return route(payload, event, ctx);
  };

  addRoute("boot-info", () => ({
    ok: true,
    profile: ctx.profile,
    windows: ctx.windows.length,
    // The page must be able to tell the three identities apart, and see what this build does not do yet:
    // a feature whose module is missing is a hole in the release, not a silent degradation.
    release: ctx.release,
    signalProtocolVersion: ctx.protocol,
    pendingFeatures: (ctx.pendingFeatures && ctx.pendingFeatures()) || [],
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  }));

  const handle = (channel, fn) => {
    try {
      ipcMain.handle(channel, fn);
      return true;
    } catch (error) {
      report.push(channel + ": " + error.message);
      return false;
    }
  };

  handle("caisheng:bridge", (event, payload) => call(payload && payload.name, payload && payload.payload, event));

  const json = (body, status) =>
    new electron.net.Response(JSON.stringify(body), {
      status: status || 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "content-type",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      },
    });

  // protocol.handle only accepts registrations after app is ready; the scheme itself was declared earlier, in
  // js/haituo-boot.js, which is the reason a privileged scheme needs the boot layer at all.
  const attach = () => {
    let attached = false;
    try {
      protocol.handle(BRIDGE_SCHEME, async request => {
        if (request.method === "OPTIONS") return json({ ok: true });
        const name = decodeURIComponent(new URL(request.url).pathname.replace(/^\//, "") || "boot-info");
        let payload = null;
        if (request.method === "POST") {
          const text = await request.text();
          try {
            payload = text ? JSON.parse(text) : null;
          } catch (error) {
            return json({ ok: false, error: "body is not json" }, 400);
          }
        }
        try {
          return json(await call(name, payload, null));
        } catch (error) {
          return json({ ok: false, error: String(error && error.message ? error.message : error) }, 500);
        }
      });
      attached = true;
      report.push(BRIDGE_SCHEME + ":// handler attached");
    } catch (error) {
      report.push(BRIDGE_SCHEME + " handler failed: " + error.message);
    }
    /* Print the verdict at the moment it becomes true, not at module scope. The line above this one only says
     * how many routes were registered; the report at the bottom of register() is written before app is ready, so
     * a packaged log that reads `[haituo-bridge] ` with nothing after it proves nothing about the handler. Run
     * 46386410508 reported badge:false / bootInfo:null and there was no way to tell an unattached handler from a
     * CORS rejection from a page that never fetched — this is the one line that separates them.
     */
    if (process.env.HAITUO_BOOT_LOG === "1") {
      console.log("[haituo-bridge] handler=" + attached + " when=" + when + " scheme=" + BRIDGE_SCHEME + " routes=" + routes.size);
    }
    return attached;
  };
  /* Wait for ready only if ready has not already happened. The layer used to subscribe with app.once("ready")
   * unconditionally, which is a silent dead end for any install path that loads the bundle after startup — the
   * scheme stays privileged, every fetch to it fails, and the page renders as an app with no Haituo layer.
   */
  let when = "on-ready";
  let already = false;
  try {
    already = typeof app.isReady === "function" && app.isReady() === true;
  } catch (error) {
    report.push("app.isReady threw: " + error.message);
  }
  if (already) {
    when = "already-ready";
    attach();
  } else {
    app.once("ready", () => {
      when = "on-ready";
      attach();
    });
  }

  if (process.env.HAITUO_BOOT_LOG === "1") console.log("[haituo-bridge] " + report.join(" | "));
  return report;
}

module.exports = { register, addRoute, resolve, routes, issueToken, ownerOf, forgetToken, BRIDGE_SCHEME };
