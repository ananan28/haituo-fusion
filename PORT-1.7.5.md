# 1.7.5 port contract — how a Haituo feature lands on the official 8.36.0 core

Scope, as stated by the product owner: 1.7.5 is **1.6.9 with the Signal protocol upgraded** and nothing else.
No Zoom in this line (`fix/zoom-inapp-login` ships 1.7.3 separately). Nothing that 1.6.9 could do may be lost,
and no new capability may be invented while porting.

## What changed structurally

`src/app/bundles/**` are the publisher's 8.36.0 files, byte-identical to `scripts/signal-upstream.json`
(`scripts/check-signal-frozen.py` proves it, 37 files, and it fails if a `haituo`/`caisheng` marker appears
inside the core). The old build spliced ~1.3 MB of our code into `bundles/main.js` and 489 lines into
`bundles/preload/main.js`; that splice layer is retired and lives in git history:

```
git show acba10a4:src/app/bundles/main.js        # main-process splice  (local copy: port204/tmpsyn/old-main.js)
git show acba10a4:src/app/bundles/preload/main.js # renderer splice
```

## Layers we own, and who edits them

| file | role | owner |
| --- | --- | --- |
| `src/app/js/haituo-boot.js` | Electron entry (`package.json:main`). Privileged scheme, `BrowserWindow` subclass, per-window installs, builds `ctx`, installs feature modules | main agent |
| `src/app/js/haituo-bridge.js` | `haituo-bridge://` protocol + `caisheng:bridge` ipc route table; `addRoute(name, fn)` | main agent |
| `src/app/js/haituo-renderer.js` | the string handed to `executeJavaScript` + `insertCSS`; per-message translation policy enforcement lives here | main agent |
| `src/app/js/haituo-settings.js` | normalized config, sentinel redaction, save/broadcast | already ported |
| `src/app/js/haituo-protected-store.js` | encrypted read/write gates | already ported |
| `src/app/js/haituo-<domain>-routes.js` | one feature domain: its `ipcMain` channels, its bridge routes, its window work | one agent each |

The pre-existing feature modules (`js/haituo-translation-pools.js`, `haituo-google.js`, `haituo-network.js`,
`haituo-screenshot.js`, `haituo-message-translations.js`, `haituo-local-chat-records.js`, `haituo-wa-*.js`,
`haituo-signal-media.js`, `haituo-context-menu.js`, `haituo-scroll.js`, `haituo-window-guards.js`, …) already
hold the logic — 1.6.9 kept them as separate files and only *wired* them inside the bundle. Porting a domain
means re-creating that wiring against public Electron APIs, then calling the module. Do not rewrite the module
unless its entry point genuinely cannot be reached from outside the bundle.

## Feature module contract

```js
// src/app/js/haituo-<domain>-routes.js
'use strict';
function install(ctx) { /* register channels + bridge routes; return array of what you wired */ }
module.exports = { install };
```

`haituo-boot.js` calls `install()` for every name in `REQUIRED_FEATURES` and passes `ctx`:

| key | what it is |
| --- | --- |
| `ctx.electron` | the `electron` module (`app`, `ipcMain`, `BrowserWindow` (wrapped), `session`, `dialog`, `shell`, `net`, …) |
| `ctx.profile` | `signal-main` for the main process, `caisheng-<n>`/other for a child window profile |
| `ctx.mainWindow()` | the current main `BrowserWindow` (may be `null` early) |
| `ctx.windows` | array of every `HaituoWindow` we created |
| `ctx.settings` | the settings module instance: `read`, `apply`, `redact`, `unredact`, `broadcast`, `persistNow`, `childSnapshot`, `snapshot()`, `version()`, `file`, `cacheFile` |
| `ctx.protectedStore` | `read`, `write`, `recover`, `decryptPayload`, `decryptAfterReady`, `listBackups`, `state` |
| `ctx.inject(contents)` | install renderer layer on a webContents (idempotent) |
| `ctx.attach(contents)` | full per-window install (recovery + context menu) |
| `ctx.release`, `ctx.protocol`, `ctx.pkg` | `1.7.5`, `8.36.0`, packaged `package.json` |
| `ctx.log` | `info`/`warn`/`error`; never pass key material or full configs to it |
| `ctx.bridge` | `{ addRoute(name, fn) }` — page-side entry point |
| `ctx.pendingFeatures()` | names this build could not install |

Bridge route signature: `fn(payload, eventOrRequest, ctx)` returning a JSON-serializable value; throw to get a
`{ok:false,error}` 500. Renderer code reaches it with `window.Haituo.call(name, payload)`.

Old channels to reproduce (measured out of `old-main.js`, 30 `caisheng:*` + 7 `haituo*`):

```
caisheng: activate-voice-control capture-voice-media clear-workspace-data edit-account-label
  get-translation-config get-translation-shortcut get-web-unread-count launch-signal-profile login
  read-clipboard-image refresh-current refresh-signal-profile reload-web-contents reload-web-workspace
  set-translation-config show-account-menu show-add-menu show-settings-window show-settings-window-event
  show-settings-window-sync show-web-notification stop-signal-profile sync-signal-profile transcribe-audio
  translate translation-config-changed unread-count web-native-send web-unread-direct webview-replace-text
  webview-translate
haituo: settings-visibility shortcut-recording start-screenshot uninstall order-selected-account
  haituo-child-invoke haituo-child-send
```

## Non-negotiables

1. Never edit `src/app/bundles/**`, `background.html`, `stylesheets/manifest.css`, or `src/app/package.json`'s
   `version`/`main`.
2. Secrets: config reaches the renderer only through `settings.redact()`; `unredact()` resolves sentinels back
   to plaintext inside the main process. No key value in a log line, a test fixture, or a report.
3. Every ported behaviour comes back with the regression assertion that pinned it. `scripts/legacy/PARITY.md`
   lists which parked suite owns which invariant; move the file back into `scripts/` once it runs against the
   real module (swap the bundle-slicing preamble for `require('../src/app/js/…')`, keep the assertions).
4. Do not weaken or delete an assertion to get a pass, and do not stub a feature you did not port — an
   uninstalled module is reported through `pendingFeatures`, which is the honest state.
5. Validation happens on GitHub remote (`.github/workflows/resident165.yml`, dispatched against this branch).
   Locally: edit, `node --check`, read code. Do not run the test suites, do not install dependencies, do not
   launch the app.
6. Do not commit or push; the main agent reviews and lands everything.
