'use strict';
/*
One question about a webContents that Electron keeps changing how it answers: is this the window's own page?

1.6.x asked `contents.isMainFrame()`. On the runtime this release actually ships — Electron 44.1.0 — that method
is missing on the contents some pages arrive with, and the crash was silent in the worst place. CI run
46383524639 (head cd536be) printed, as the last two lines of its macOS boot log:

    [haituo-boot] official bundles/main.js required on electron 44.1.0
    [haituo-boot] browser-window-created hook: contents.isMainFrame is not a function

and the same run's page snapshot reported haituo:"undefined", bootMarker:null, badge:false, shell:false,
settings:false. Nothing had been injected at all: attach() threw the predicate out of the window hook, and
inject() hit the same line inside its own try/catch and returned. A dropped predicate is ordinary for this API —
the same runtime also no longer has webContents.isSandboxed, measured during the electron-seam work — so no part
of the layer may treat one as load-bearing.

getType() answers the identical question and has existed far longer: a window's main page reports "window", a
<webview> guest "webview", a BrowserView "browserView". When neither method is present the answer is "yes,
inject": a page injected twice is visible and survivable, a page never injected is a dead product.
*/

/*
Which webContents types are a page of ours. Electron's own list is window | browserView | webview | remote |
offscreen, and the distinction the layer cares about is main page versus embedded guest:

  window      — the Signal shell and each profile's own window. Injected.
  browserView — a WebContentsView added to the shell. This is how an embedded Signal account is shown
                (haituo-child-routes.js:801), and a child account without the translation layer is not an
                account: it must be injected, and inject() still refuses any page that is not background.html or
                file:, so a WhatsApp view stays on its own driver.
  offscreen   — the hidden backend window of a launched profile, which runs the same bundle and needs the same
                settings push.
  remote      — a devtools/remote frame. Not our page.
  webview     — a <webview> guest (WhatsApp, Telegram, a web workspace). Owned by js/haituo-wa-resident.js.
*/
const OUR_PAGE_TYPES = new Set([ `window`, `browserView`, `offscreen` ]);

function isMainFrameContents(contents, onProblem) {
    if (!contents) return false;
    try {
        // Prefer the direct answer when a runtime has it, but do not let a false here reject an embedded account:
        // isMainFrame() has been measured missing on exactly the contents this release hands the window hook, and
        // a dropped predicate used to mean no injection anywhere (CI run 46383524639).
        if (typeof contents.isMainFrame === `function` && contents.isMainFrame() === true) return true;
        if (typeof contents.getType === `function`) {
            const type = String(contents.getType() || ``);
            // An unknown type (including null, which Electron returns for a destroyed frame) still gets injected:
            // a page injected twice is visible and survivable, a page never injected is a dead product.
            return type ? OUR_PAGE_TYPES.has(type) : true;
        }
    } catch (error) {
        // Say it once per caller rather than swallowing the reason; the caller decides whether to still mount.
        if (onProblem) onProblem(`main-frame probe failed: ` + String((error && error.message) || error));
        return true;
    }
    return true;
}

// A one-line description for a log or a diagnostics report, built only from safe reads. Used by the packaged-app
// gate so a future Electron that changes this surface says what it changed instead of silently not mounting.
function describeContents(contents) {
    if (!contents) return `no contents`;
    const keys = [ `isMainFrame`, `getType`, `getURL`, `executeJavaScript` ].filter(key => typeof contents[key] === `function`);
    let url = ``;
    try {
        url = typeof contents.getURL === `function` ? String(contents.getURL()) : ``;
    } catch {}
    let type = ``;
    try {
        type = typeof contents.getType === `function` ? String(contents.getType()) : ``;
    } catch {}
    return `type=` + (type || `?`) + ` url=` + (url || `?`) + ` api=` + (keys.join(`,`) || `none`);
}

module.exports = { isMainFrameContents, describeContents };
