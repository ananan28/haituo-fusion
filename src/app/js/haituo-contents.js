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

function isMainFrameContents(contents, onProblem) {
    if (!contents) return false;
    try {
        if (typeof contents.isMainFrame === `function`) return !!contents.isMainFrame();
        if (typeof contents.getType === `function`) return contents.getType() === `window`;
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
        url = String(contents.getURL && contents.getURL());
    } catch {}
    let type = ``;
    try {
        type = String(contents.getType && contents.getType());
    } catch {}
    return `type=` + (type || `?`) + ` url=` + (url || `?`) + ` api=` + (keys.join(`,`) || `none`);
}

module.exports = { isMainFrameContents, describeContents };
