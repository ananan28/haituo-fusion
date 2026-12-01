# 1.7.5 port contract — how a Haituo feature lands on the official 8.36.0 core

Scope, as stated by the product owner: 1.7.5 is **1.6.9 with the Signal protocol upgraded** and nothing else.
Nothing from the other desktop line (the one that ships separately as 1.7.3) enters this one — not its code and
not even its brand name: `scripts/version-model.test.cjs` reads every file we author and fails on a
single occurrence. Nothing that 1.6.9 could do may be lost, and no new capability may be invented while porting.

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
| `src/app/js/haituo-page-preload.js` | the preload every Haituo page runs: relay, Signal's own `bundles/preload/wrapper.js`, then `window.haituoPageBridge` | main agent |
| `src/app/js/haituo-window-layout.js` | shell window → pane geometry and visibility sync, including `focus`/`blur` | main agent |
| `src/app/js/haituo-signal-voice.js`, `haituo-clipboard.js` | page-world layers: the audio-button transliteration, selection copy | main agent |

`haituo-boot.js:inject()` concatenates, in this order, and the order is the contract: renderer, panel, shell, then
the page layers (`voice`, then `selectionCopy`), all in one `executeJavaScript`. Each of those last two is emitted as
`"(" + function + ")(" + JSON.stringify(config) + ");"` — the trailing `)();` is the feature. `"("+fn+");"` parses
fine, installs nothing and looks identical in a diff; that was the 划词复制 bug, and
`scripts/injection-layer.test.cjs` now asserts the last string in the payload calls itself while
`scripts/signal-voice-layer.test.cjs` asserts a real `mouseup` produces a clipboard write.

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

## Getting the core into the installer unchanged

Non-negotiable 1 says bundles/** is not ours to edit. Run 46361594184 lost both builds proving the build itself
was the place that could still break that promise:

* **The checkout.** GitHub's Windows runner image sets `core.autocrlf=true`, so a clone without an EOL policy
  rewrites every LF in a text file to CRLF on the way to disk. `src/app/bundles/preload/main.js` has 1 282 of
  them, and `scripts/back-translation.test.cjs` measured `module-message__author` 502 positions late. That is a
  product defect before it is a test failure: `scripts/build.py` copies the staged tree into `app.asar`, so the
  installer would ship a Signal core that no longer matches `scripts/signal-upstream.json`, with a raw newline
  grown inside any publisher template literal that had one. `.gitattributes` (`* text=auto eol=lf`) is the fix,
  and it costs nothing: no tracked file in this repository is stored with CRLF.
* **The parser.** `node --check` used to run over `bundles/main.js` and `bundles/preload/main.js`. Signal 8.36.0
  writes attachments with `await using` (three sites: raw bytes 377423, 380030, 989825), and the runner's Node
  22.23.2 predates that grammar, so the publisher's own valid bytes failed the build. A syntax check was the
  wrong gate for a file we must not modify anyway — it accepts any syntax-preserving damage and rejects a
  correct file for being too new. `scripts/build.py:check_official_bundles` now hashes both the committed and
  the staged copy against `scripts/signal-upstream.json` and still runs `node --check` whenever the local node
  can parse `await using` (probed, not assumed; the skip is printed, not silent). Whether the syntax *runs* is
  answered downstream by `scripts/run-capture-ui.py`, which boots the staged app on electron 44.1.0.
* **The installer's own naming.** electron-builder 26's configuration schema has no root `version` key
  (`additionalProperties:false`, so inventing one fails the build — run 46362886323), and its `${version}` macro
  is `appInfo.version`, i.e. the packaged `package.json`'s version: Signal's `8.36.0`. So `scripts/build.py`
  passes `buildVersion` for the release (that is the key `NsisTarget.js` writes into FileVersion) and spells the
  release literally into `nsis.artifactName` — `Haituo-1.7.5-Windows-${arch}-Setup.${ext}` — so the file in
  Downloads is named for the number the app's badge reports. `scripts/version-model.test.cjs` validates every key
  we emit against the published schema and asserts the name carries `project.json`'s version.

## Behaviour the bundle owns, that we have to intercept

Some 1.6.9 capabilities lived *inside* the spliced bundle and are not reachable from a route table. They come
back as wrappers installed by `haituo-boot.js` before `require("../bundles/main.js")`, the same way the
privileged scheme comes back:

| publisher behaviour | measured bytes | what we do |
| --- | --- | --- |
| `f.app.requestSingleInstanceLock() ? (handlers) : f.app.exit()` — one instance per install | `bundles/main.js` code unit 621038 | a child profile (`--caisheng-profile=…`, not `signal-main`) is answered `true` without claiming the lock, exactly as 1.6.9's `haituoSingleInstanceReady` did at code unit 1050489 of the old bundle. Unpatched, every account window the product opens would exit before drawing. |
| `registerSchemesAsPrivileged` is theirs to call, once | top of `bundles/main.js` | the API is wrapped to merge, so `haituo-bridge:` survives their declaration (see `haituo-boot.js`) |

## Where a profile's data lives

| profile | user data directory | who sets it |
| --- | --- | --- |
| main (`signal-main`) | `<appData>/<app.getName()>` | `src/app/package.json`'s `name`/`productName`. Electron builds the userData path from `app.getName()`, which prefers `productName` and falls back to `name`; this release carries 1.6.9's values, so it resolves the same folder 1.6.9 filled and an upgrade opens the accounts that are already registered. Restoring the publisher's pair would rename the folder and answer a first launch with an empty profile list. |
| child (`--caisheng-profile=signal-…`) | `<appData>/Haituo/SignalProfiles/<profile>` | `js/haituo-boot.js`, before `require("../bundles/main.js")`, because `app.setPath("userData")` has no effect once the app is ready and Signal resolves its paths at module scope. The identifier is validated with the same `/^signal-[a-zA-Z0-9_-]{1,64}$/u` 1.6.9 used, so an unusable argument falls back to `signal-main` rather than creating a stray directory. `js/haituo-child-routes.js`'s `childStorageDir()` computes the same path for the parent's side, and `scripts/injection-layer.test.cjs` proves both halves from one launch. |

`--storage-path=` was dropped from the child launch arguments on purpose: that switch does not exist in 8.36.0 —
`storage-path` has no occurrence in `bundles/main.js`, and the `storagePath` hit near code unit 445710 is a
node-config key — so passing it changed nothing and every child opened the main account's `config.json` and
SQLCipher file. Run 46402442363 measured the result: a child logging `userData: …\AppData\Roaming\Signal` and
`childDatabases` reporting `exists:false` for both profile roots.

## When an embedded account may be shown

The parent calls `view.webContents.loadURL` only after the child announces its backend, because before that frame
the embedded pane is blank. Two rules, both learned from a failed run:

- The authority for "backend up" is this process' own `<userData>/sql/db.sqlite` existing **and** the publisher's
  `get-config` handler being registered. That is the moment 1.6.9's splice used: its six announce lines sat
  directly after `await Vv` (sql.initialize) and its error check, in the same statement that fsyncs
  `['config.json','sql/db.sqlite','sql/db.sqlite-wal','sql/db.sqlite-shm']`.
- The renderer's `signal-app-loaded` is *not* that moment on this core. Its only sender is `logAppLoadedEvent` in
  `bundles/preload/main.js` (code unit 4055348), reached only from inside `onEmpty` (code unit 6767004), which
  first waits on an authenticated socket and a drained MessageReceiver — a freshly created or idle child never
  sends it. It stays wired as a second trigger, never the only one.

The watch polls every 250ms for up to 120s and, if the file never appears, logs the reason instead of going quiet:
`never opened sql/db.sqlite: its own SQLCipher database did not initialise, so no embedded view can load`. The
same verdict is exposed on the parent's side as `relay.ready` / `describe().ready`, which is what the packaged
regression reads. Measured working in run 46408720227: the child's own `process` object is the pipe peer, so the
sender guard tests `exitCode != null` rather than `!== null`, and the parent printed
`inprocess backend ready (signal-ci-inprocess); SQL initialized` while its data directory showed
`AppData\Roaming\Haituo\SignalProfiles\signal-ci-inprocess exists:true`.

## Which pane is which account

Every Signal page — the shell and each embedded account — is the same `background.html`, so only the main process
knows whose account a page is. `js/haituo-boot.js` therefore publishes, per injection: the profile, a per-document
bridge token, the partition the page owns and **how that was proven**, and the partition the pane was built for
(`view.webContents.__haituoPartition`, written in `launchProfile`). Two facts and not one, because a pane that
came up on the default session is a storage-isolation bug, not a test nuisance, and the log has to say which
half is missing. The block assigns unconditionally (`var h=window.Haituo||(window.Haituo={})`) and mirrors the
values onto `<html>` data attributes: `window.Haituo&&…` was a silent no-op whenever the layer before it stopped
early, and a data attribute is readable from any execution world and in a plain DOM dump.

**Electron 44.1.0 has no `session.partition` property.** Measured against that version's own sources:
`docs/api/session.md` declares only `session.fromPartition()`, `session.fromPath()` and `session.defaultSession`,
and `shell/browser/api/electron_api_session.cc` registers no `partition` on the object. The first version of this
publish read it, so run 46454913461 reported "that account is reading the shell's storage" for a pane that was in
fact isolated — `electron_api_web_contents.cc:947-951` turns `webPreferences.partition` into
`Session::FromPartition`, and that is what `launchProfile` passes. What this runtime does answer:

| published | where it comes from | what it proves |
| --- | --- | --- |
| `Haituo.partition` + `partitionProof:"session-identity"` | `contents.session === session.fromPartition(built-for)` | Electron caches one Session per partition string (`electron_api_session.cc:1907` → `ElectronBrowserContext::From`), so object identity is the partition |
| `Haituo.partition` + `partitionProof:"storage-path"` | `ses.storagePath` (readonly, `docs/api/session.md`) | the folder Electron made for that session |
| `Haituo.storagePath` | `ses.storagePath` | where that account's cookies and local storage live, spelled by Electron rather than rebuilt by us |
| `Haituo.expectedPartition` | `view.webContents.__haituoPartition` | what the pane was built for, kept separate so the two are never confused |

The folder name is Electron's `MakePartitionName(partition)`, which drops the `persist:` prefix
(`electron_api_session.cc:1744`) and sanitises what a filesystem cannot hold — a colon on Windows. So a probe for
`<user-data-dir>/Partitions/persist:haituo-signal-<id>` reports `exists:false` for a session that exists, and a
test that writes a fixture there must use the measured `storagePath`; `scripts/inprocess-native-check.cjs` lists
`<user-data-dir>/Partitions` and reports the entries instead of guessing a spelling, and both
`scripts/startup-settings-sync.test.cjs` (R3, plus the shared-session case that must still be named) and
`scripts/injection-layer.test.cjs` fake a cached-per-partition session with a `storagePath`, because a stub that
returned a fresh object per call would make every pane look like it shared the shell.

A running account is not restarted because its pipe is slow: `launchProfile` treats a child as alive on
`exitCode === null && !killed`, and Node raises `child.connected` only once the IPC channel opens — seconds after
spawning an Electron app. Demanding both made run 46408720227 kill the backend that had already announced its SQL
and stack a fresh empty pane over the loaded one. A child whose channel is still opening gets its snapshot from the
announce handler, and the shell says so: `its IPC channel is still opening, so it receives its settings snapshot
when it announces its backend`.

## The page-side door a CI harness must use

Every packaged regression talks to the app through CDP, and the splice era's expressions are dead letters here:
`window.SignalContext.caishengLaunchSignalProfile/caishengStopSignalProfile/caishengIsChildProfile/
caishengGetTranslationConfig/caishengSetTranslationConfig/caishengTranslate` were our additions *inside*
`bundles/main.js`, and none of them survive on the 8.36.0 core (measured over `src/app/js` and the shipped
`bundles/preload/main.js`: 0 occurrences). A harness asking for them fails before it launches anything — which is
why steps 11–14 of `.github/workflows/resident165.yml` had never executed. The replacement is the documented door:

```js
window.Haituo.call('launch-signal-profile', { id })          // js/haituo-child-routes.js:1549
window.Haituo.call('stop-signal-profile', { id })
window.Haituo.call('caisheng.get-translation-config', null)  // short form also resolves: bridge.resolve('get-translation-config')
window.Haituo.call('caisheng.translate', { text, targetLanguage, purpose })
```

`scripts/native-attachments-check.cjs` publishes those three translation calls under their old names
(`window.__haituoApi`) inside `start()`, so its assertions still read as behaviour rather than as a property
name — and each of them crosses to the main process; nothing is stubbed. DOM anchors are a different case:
`.CaishengPlatformShell`, `.CaishengPlatformShell__settingsButton`,
`button[data-caisheng-tab-workspace="<id>"]` and the `caisheng.workspaces.v3` / `caisheng.lastWorkspace` keys are
`js/haituo-workbench.js` (lines 66-67, 424, 908, 1263) and stay valid. If a page-side check cannot find the door,
it says `TEST_BLOCKED:` with what it looked for, which is a real failure and not a skipped one.

## How an embedded pane gets its media, emoji and fonts

An Electron protocol handler belongs to one session, not to the app
([`docs/api/protocol.md`](https://www.electronjs.org/docs/latest/api/protocol): "if you define a `partition` or
`session` on your `browserWindow`'s `webPreferences`, then that window will use a different session and your custom
protocol will not work if you just use `electron.protocol.XXX`"). The publisher registers all three of its custom
schemes that way, on the default session of whichever process loaded it — measured in the frozen bytes:
`f.protocol.handle('emoji',…)` at code unit 581703, `…('asset',…)` at 583475, `f.protocol.handle('attachment',Ot)`
at 119835, and `registerSchemesAsPrivileged([{asset},{attachment}])` at 643387 (which *is* app-wide, so the scheme
exists in every session; only the handler does not).

So a pane on `persist:haituo-signal-<id>` has the schemes and no answer for them, and a page-side `fetch` reports
that as a bare `NetworkError: A network error occurred.` — the same shape for a font that never loads.
`js/haituo-signal-media.js` is the ported answer, in two halves that must both exist:

* `install(session, child)` — shell process, called from `bridge.ready()` for the view's own session. It registers
  `attachment`/`asset`/`emoji` there and forwards each request over the child's IPC pipe as
  `haituo-signal-media-v1` frames, streaming the reply in ≤64 KiB pulls so a video is never buffered.
* `serve(process, handlers)` — backend process, called from `installChild()`. It answers with **the core's own
  handler functions**, because only they know the disposition→directory map, the `weakReference` rule and the
  decrypt path. Those functions are obtained with `capture(electron.protocol)`, which wraps `protocol.handle`
  before `js/haituo-boot.js:647` requires `bundles/main.js` and records what the bundle registers. `capture()` also
  reports `alreadyHandled`: a scheme registered before the wrap exists is genuinely unreachable, and saying so
  beats inventing a substitute handler that could diverge from a byte-frozen bundle.

Run 46458737146 is why the capture half exists: `installChild()` passed `createRegistry().handlers` — an empty
`Map` — so every pane request hit `serve()`'s "no handler" branch, answered `op:'error'`, and the page could not
show one attachment or one symbol glyph on either platform. `scripts/signal-media.test.cjs` now pins the whole
seam: a fake protocol object receives the core's registrations, `capture()` records them, and a request made
through the fake pane session comes back with the core handler's exact bytes; the empty-map shape is pinned too, so
the bug cannot return silently.

Where a fixture file lives follows the same split, and getting it wrong tests nothing. The pane's *browser* storage
lives under `<user-data-dir>/Partitions/haituo-signal-<id>` (Electron's `MakePartitionName` drops `persist:`), but
`attachment://` resolves inside the backend process against **its own** `userData`, i.e.
`<appData>/Haituo/SignalProfiles/<id>/attachments.noindex` (`bundles/chunks/mini-1CPyQIfq.js` code unit 481640:
`attachments.noindex`, `drafts.noindex`, `stickers.noindex`, `avatars.noindex`, `downloads.noindex`, `temp`). The
packaged gate writes fixtures to the backend directories, refuses to run if the shell already owns the same file
name (then the two stores could not be told apart), and reports both roots.

## Two script worlds, and which door a probe must knock on

The shell window carries two worlds: the injected layer's (`window.Haituo.call`, from
`js/haituo-page-preload.js`) and the publisher's own renderer API (`window.SignalContext`, built at
`bundles/preload/main.js` code unit 34407 as `gt={activeWindowService:$e,config:De,…}` and installed at 35999 by
`window.SignalContext=yt`). Neither is wrong and neither sees the other's globals, so a check has to name the door
it needs instead of taking whichever world comes first. `apiEvaluate` prefers the Haituo world; when the
CHILD-FOCUS-SERVICE probe asked *it* for `window.SignalContext.activeWindowService.isActive()` it got
`TypeError: Cannot read properties of undefined` and reported a product failure that was really a wrong door. The
harness now has `coreEvaluate(target, expression, label)`, which measures every execution context against
`typeof window.SignalContext?.activeWindowService?.isActive==='function'` before choosing, and names the worlds it
inspected when none has it. Partition identity still comes from the Haituo door (`readPartition`), so the focus
comparison reads the same API in two windows rather than two different APIs.

Two more measurement rules that came out of the same run:

* A route whose own grace period is 6s (`stopEmbeddedProfile`, `js/haituo-child-routes.js:1123`) must not be judged
  by a 7s per-call CDP ceiling. CHILD-PROFILE-STOP now leaves the call running in the page, marks its outcome on
  `document.documentElement.dataset.haituoStop` — visible from both worlds — and polls for up to 40s while counting
  backend processes. The assertion is the same (`done|true`), plus elapsed time.
* Cleanup never overwrites a failure. The settings restore in the `finally` block used to assign `report.fatal`,
  which is how run 46458737146 reported only `TEST_BLOCKED …` and hid the timeout that caused it. It now appends a
  `SETTINGS-RESTORE:` line to the existing fatal and retries the door four times first; failing to restore still
  makes the run fatal.

## Who may call a pane visible, and how a gate sees it

`activeWindowService.isActive()` is the boolean Signal suppresses notifications with — measured at
`bundles/preload/main.js:31764`: `isActive(){return this.#t?Date.now()<this.#i+15e3:(this.#o>=this.#a?!1:Date.now()<this.#a+1e3)}`,
fed by `t.on('set-window-focus',(e,t)=>{this.#l(!!t)})` plus six capture listeners on the document. Upstream,
`NotificationService` returns early while it is true, as does `notifyForCall`, and `markRead` is guarded by it. So
for an embedded account the question "is this pane on screen" decides whether the user hears about a message at all,
and there is exactly one authority: the shell, which is the window the OS actually focuses.

Run 46465009368 measured `parentActive:false` against `childActive:true` on both platforms. Not a page inventing
focus: `js/haituo-inprocess-view-security.js:12` publishes `set-window-focus` from `syncVisibility` only, and
`syncVisibility` only ran when the selected tab changed. Nothing re-published the verdict when the shell window
itself gained or lost OS focus, so a pane kept whatever it was handed at selection time and either swallowed
notifications for an account the user was not looking at, or notified for one they were.

The fix is in three places, and each one is why a specific test exists:

* `js/haituo-window-layout.js` puts `focus` and `blur` in `SYNC_EVENTS`, so a window focus change runs the same
  `sync()` that a resize does (`scripts/window-layout-sync.test.cjs` asserts each event reaches `sync()` exactly
  once and records it as `lastReason`).
* `js/haituo-page-preload.js` step 2b subscribes to `set-window-focus` *after* `wrapRenderer`, which is what turns
  that name into the relayed `haituo-child-push:set-window-focus` the shell writes — the same subscription Signal's
  own preload makes, not a second protocol. It records the verdict twice: on `state` (live through
  `haituoPageBridge.state()`, because the object `contextBridge` published is a snapshot taken at load) and on
  `<html data-haituo-focus>`, which any page-world read can see without a door.
* `scripts/inprocess-native-check.cjs` CHILD-FOCUS-SERVICE now demands the witness before it compares: the pane must
  report `focusPushes > 0` and a boolean `focusActive`, and `focusActive === childActive`. Without that, a pane that
  never received a push and a pane that received the right one both read as `isActive() === false`, and the gate
  proves nothing; `scripts/page-preload.test.cjs` pins the push handler and the marker so the packaged gate can tell
  a missing channel from a correct one.

`workingSetMB` on macOS and the process kinds come from the same honesty rule: the darwin inventory is a `ps` parse
that no Windows run ever executed, and run 46465009368 was its first, dying on `/--type=/.u.test(tail)` — a legal
expression that reads the `u` property of a RegExp and calls `.test` on `undefined`.
`scripts/native-check-inventory.test.cjs` now runs the shipped `processInventory()` against real-shaped `ps` rows and
screens the whole harness for that flag-as-property shape, because `node --check` cannot see it and only a mac build
can reach it.

### What a pane's visibility actually means, and how a failing gate proves it

Windows' five-account regression reached `MULTI-SIGNAL` for the first time in run 46473021331 and died at its second
pane. `scripts/windows-multi-signal-check.cjs:inspect` read `document.visibilityState` and the field alone was wrong:
marker, size, text length, body visibility, hit-testing and the loading screen all passed. That sentence has three
possible authors, and a page cannot tell them apart:

* `bridge.syncVisibility` in `js/haituo-child-routes.js:1024` — the main process only shows a pane when its id equals
  `selectedAccount?.id` *and* the rail published numeric geometry; the `visible` expression reads
  `id === selected && root && !root.isDestroyed() && root.isVisible() && !root.isMinimized() && selectedAccount?.width > 0 && selectedAccount?.height > 0`.
* Electron's widget — a view can be declared visible and still not be shown, if the window it belongs to is hidden,
  minimized, or the view was never attached.
* The shell window itself — `root.isVisible()` and `!root.isMinimized()` are read from the same expression, so a
  window that cannot paint hides every pane regardless of what the rail asked for.

So `js/haituo-child-routes.js` ships a read-only route, `child-panes`, that returns all three: the selected id, the
geometry `selectedAccount` carries, and per pane its `declared` flag, Electron's own widget answer, its bounds, and
whether the view's URL is the embedded background page. The gate's throw message and the report both quote the witness
and the pane's focus record (`<html data-haituo-focus>`, `focusPushes`, `focusActive` from `haituoPageBridge.state()`),
so a CI failure reads as "main process refused to show it" or "main process showed it but the widget did not" rather
than "Selected child not usable: {...}". `scripts/child-pane-witness.test.cjs` slices the witness from the shipped
bytes and tests it against views whose `getBounds`, `getVisible` and `getURL` each answer normally, refuse, or do not
exist, and asserts the function contains no `setVisible(`, no write to `__haituoVisible` or `selectedAccount` and no
`throw` — a witness that could show a pane would let a failing test pass.

The ordering that produced that failure is fixed in the same file: Electron hands back a `WebContentsView` that is
visible, so the old creation path ran `addChildView(view)` → `setBounds(content box)` → `setVisible(false)` and stacked
a blank full-window pane over the account the user was reading while the next profile started. It now runs
`setVisible(false)` → `addChildView(view)` → `setBounds(rectangle)`, and repeats `setVisible(false)` after the
`haituo-window-layout.attach` call. The rectangle is the last one the rail published for that account, else the one
the selected account is using, else the content box: panes 3, 4 and 5 in that run were created at `{0,0,784,545}`
while the account on screen sat at `{0,126,784,419}`.

The witness then answered the question it was built for, and the answer was the third author: in run 46477572027 pane
two had `declared:true`, `widget:"shown"`, the rail's own bounds, `focusFlag:"true"` and `focusActive:true`, and its
page still reported `document.visibilityState === "hidden"` for the full six seconds the gate waited. The main process
had asked for it, Electron's flag agreed, and the notification never reached the renderer —
`views::View::SetVisible` returns early when the flag already says visible. So `bridge.syncVisibility` now takes the
event that caused it and, for the events that can desync a pane already shown — `create` (a renderer booting, another
account attaching to the same content view) and the window coming back to the user (`focus`, `show`, `restore`,
`unminimize`) — drops the flag and raises it again on the next tick, which is the only way an embedding process can
make that notification run. It is deliberately not done for `resize`/`maximize`/`blur`, which fire continuously and
would hide the account the user is reading, and the caret is handed back only to a pane that had it, so the re-assert
cannot pull focus out of the account rail. `scripts/pane-visibility.test.cjs` drives the real `install()` with a stub
window and stub views and pins all of that: the toggle order, the first show staying a single show, the per-frame
events staying untoggled, the hidden pane staying hidden, both focus rules, and a pane torn down between the two
ticks not throwing out of the main process. Whether the re-assert actually ran in the packaged app is read from
`multi-signal-startup.log`: `scripts/windows-multi-signal-check.cjs` now launches the app with `HAITUO_BOOT_LOG=1`,
the same switch `inprocess-native-check.cjs` uses, because every visibility decision this module makes is logged
through it.

### A step that is killed leaves nothing

The same run killed `Frozen Signal profile/startup regression` at its four-minute budget with no output at all: the
mac harness wrote `inprocess-native.json` once, at the end, so a timeout produced a red step and no evidence.
`scripts/inprocess-native-check.cjs`'s `check()` now stamps every entry with `ms`, prints
`INPROCESS_CHECK_START <id>` when it enters and `INPROCESS_CHECK <id> ok|FAIL <ms>` when it leaves, keeps the last
in-flight id in `report.running`, and rewrites the report file after each check. Log lines survive a kill where an
artifact does not, so the next timeout names the check that was running instead of the suite. This is measurement
only: no budget was raised and no gate was removed.

The stamps then caught a bug in the harness rather than the product: `CHILD-PROFILE-REFRESH` alone took 229000 ms of
that killed step. It skips a CDP target that refuses to answer instead of dying on it, but the 30-second deadline was
only read between rounds, and one round over several half-dead targets costs five seconds of handshake plus seven per
call. The deadline is now read inside the target loop and the execution-context loop, and the failure sentence names
the seconds each silent target cost, how long `refresh-signal-profile` took, and how much of the deadline was spent.

### The re-assert ran and the pane stayed hidden: a hidden account gives up the rectangle

Run 46494328177 (`0ba8a9b`) is the run where step 10 went green on both platforms and step 12 came back with the same
sentence as 46477572027 — and this time the log proved the repair had already been tried. `multi-signal-startup.log`
carries `inprocess pane (signal-ci-multi-2) visibility re-asserted after create` three times for the second account,
and the pane still read `document.visibilityState === "hidden"` for the whole six seconds, with `declared:true`,
`widget:"shown"`, the rail's `{0,126,784,419}`, 191 characters of painted text and `focusFlag:"true"`. Meanwhile
`signal-ci-multi-1` was recorded at exactly the same `{0,126,784,419}`.

That last fact is the mechanism, and it is Windows-only: a `WebContentsView` is a child window, and a child window
that covers another is what makes Chromium call the covered page hidden. 1.6.9's own code (old-main.js:29740-29743,
the lines this module ports) shows a background account with `view.setVisible(false)` and leaves its rectangle where
it was — so when that hide does not reach the HWND, the account the user is reading sits under an invisible window.
The port inherited the defect; it did not introduce it, which is why macOS runs the identical five accounts and never
reports it.

So a hidden pane no longer keeps the visible slot: `parkHiddenPane()` runs after `setVisible(false)`, keeps the size
(so coming back is not a reflow) and moves the origin to `x = -width`, outside the content box. The move follows the
hide so it is never on screen, and it is gated on `!visible` — an earlier draft parked the pane being shown too, which
`pane-visibility.test.cjs`'s restore test caught. `registerView()` also detaches and closes a view it replaces, so a
restarted account cannot leave a corpse sitting on the content view.

Because the flag is not the picture, the main process now also asks the page. `repairPaneVisibility()` runs at most
`PANE_REPAIR_DELAYS = [120, 400, 1200]` reads of `document.visibilityState` through `executeJavaScript`, each failed
read costing exactly one drop-and-raise, and it stops for four named reasons: the page says visible, the account is no
longer selected, the pane is gone, or the read cannot be answered. Giving up writes the pane's id, the fact and the
witness (`paneCount`, selected id, per-pane overlap) into the log rather than retrying forever — flickering an account
the user is reading is worse than a logged failure. `overlap` is the new witness field: how many *other* shown panes
hold a rectangle intersecting this one, which names a candidate cover without claiming to read child-window stacking.
`scripts/pane-visibility.test.cjs` pins the whole contract against the real `install()` — one loop per pane, a join
instead of a second loop, a hidden pane never read, no toggle on a healthy page, no focus theft, and the worst-case
repair fitting inside the 6 s the packaged gate allows.

`scripts/windows-multi-signal-check.cjs` was the other half of the lesson: its throw was the last thing the step said,
and an artifact with the field and the witness but no picture left the occlusion question to be argued from source. On
the failure path only, it now writes `multi-<id>-<stage>-FAILED.png` from the pane's own DevTools session and adds the
pane's identity row plus the number of `background.html` pages the endpoint lists. The gate itself — same fields, same
six-second window, same throw — did not move.

## The startup guest fixture (workflow step 13)

Step 13 of `.github/workflows/resident165.yml` runs `scripts/wa-guest-native-check.cjs`, which launches the packaged
app with `HAITUO_WA_GUEST_TEST=1` and `HAITUO_WA_GUEST_REPORT=<path>` and fails unless that JSON says `ok`. On 1.6.9
that wiring was spliced into the bundle (old-main.js code unit 1283194) and reached three bundle locals:
`HaituoWABootstrap`, the `haituoAttachWebviewHandler` listener read back off the app window, and `E_.close()` — the
core's `Database` (code unit 1051473, awaited in the app's own quit path at 1072517). None of them are reachable on
the frozen 8.36.0 core, and before this cycle `HAITUO_WA_GUEST_TEST` was read **nowhere** in `src/app/js`: the step
could only ever have timed out.

The same three objects are now published from outside the bundle:

* `js/haituo-child-routes.js` exports `ctx.webviewAttach = {handler, bootstrap, preloadPath, backendIsUp,
  backendState}` — the `will-attach-webview` listener this install really registered, the bootstrap it configures,
  the preload path it writes into `webPreferences`, and the readiness probe built from the two facts the app itself
  uses (`ipcMain.listenerCount('get-config') > 0` and `<userData>/sql/db.sqlite` existing).
* `js/haituo-boot.js` (end of file) runs the fixture for `profile === "signal-main"` only. It refuses to substitute:
  no `ctx.webviewAttach.handler` is a fatal naming `will-attach-webview`, `waitForAppReady()` waits for the live
  listener on a real window rather than accepting a stand-in, and `shutdown()` asks the app to quit and then will
  not claim a clean close while `sql/db.sqlite-wal` or `-shm` still exist. A failure writes `{ok:false,fatal}` and
  exits 1, because a step that cannot find its door must not read as a pass.
* `scripts/wa-guest-boot.test.cjs` drives the real boot script with a fake electron whose `BrowserWindow` carries
  44.1.0's non-configurable getter, whose sessions are cached per partition and expose `storagePath` (there is no
  `session.partition`), and which intercepts only the fixture module. It asserts `args.electron === view`, that
  `waitForAppReady()` resolves to the exact listener on the app window, then calls it for a real guest and checks
  the hardened `webPreferences` — sandbox, context isolation, no node integration, the shipped preload, the
  workspace argument — so a door that is not the production one cannot pass.

The door being present is itself now a claim the code has to earn. Run 46494328177 failed step 13 on macOS with the
harness's honest answer — `waitForAppReady()` waited the full 45 s and no live window carried the named listener —
and the reason is the seam, not Electron: on an injected build the publisher creates the app window, and
`js/haituo-boot.js` only assigns its `mainWindow` variable through the `BrowserWindow` subclass path
(`haituo-boot.js:465`), so the one-shot attach against `mainWindow()` could be attaching to `null` and every guest
then came up unhardened. `js/haituo-child-routes.js` therefore installs the pair of listeners three ways and
idempotently: once for every window that already exists at `install()`, once for each `browser-window-created`, and
once more at `ready`, each window marked with `__haituoAttachWebview` so a door cannot be attached twice — two
listeners would call `preventDefault` twice per guest. `scripts/wa-guest-boot.test.cjs`'s fixture now fires
`browser-window-created` the way Electron does (at the end of the constructor, with contents live), and its new test
asserts a window created before and a window created after the layer installed each carry exactly one copy of the
production handler, then hardens a guest through the late one.

## What an upgraded 1.6.9 config still has to mean

1.7.5 reads the same settings file a 1.6.9 install wrote, so every field 1.6.9 honoured has to keep resolving, and a
new field must never silently win by being *present but empty*. The screenshot pool is the case that shows the trap:
1.6.9 resolved routes as `screenshotApiPool && screenshotApiPool.length ? pool : [the entry built from
screenshotTranslationProvider / screenshotApiKey / googleCloudApiKey]` (tmpsyn/old-preload.js), while the 1.7.5 panel
normalizes `screenshotApiPool` to `[]` the first time it opens (`js/haituo-settings-panel.js:1451`). Under the literal
1.7.5 reading — `Array.isArray(pool)` outranks the legacy fields — his own install would have lost a Google Cloud key
it was already using, which is a capability 1.6.9 had. `js/haituo-screenshot.js` now splits that into
`screenshotRoutes` (rows win; a pool whose rows are all paused still degrades to the free route, because pausing the
last entry must not resurrect an account he turned off) and `legacyShotRoutes` (no pool, or an empty one), and
`scripts/screenshot.test.cjs` pins both halves plus the rule that the chat provider key is not spent on screenshot
OCR unless `screenshotApiKey` says so.

Two 1.6.9 screenshot behaviours are deliberately *not* restored, and they are differences rather than gaps:
1.6.9 derived the provider from `screenshotApiKey` even when the user had explicitly chosen `google-free`, and it
retried a failing back-translation up to four times before printing `回译暂时不可用`, where 1.7.5 reports the failing
route on the first attempt (`js/caisheng-webview-preload.js:774`). Both are recorded in the 1.6.9→1.7.5 capability
audit kept beside the reference bytes (outside this repository, `port204/parity-169-audit.md`); changing the send path
at this hour would trade a known cosmetic difference for an untested one.

## A read that never returns is not a test result

Run 46482457764 lost both platforms on the same step and told us nothing. macOS: the job was killed by its own
220-second budget and the last line in the CI log was `INPROCESS_CHECK_START CHILD-PROFILE-REFRESH` — a check that
polls to a 30-second deadline. Windows: `CHILD-PROFILE-STOP FAIL 13617ms CDP timeout Runtime.evaluate`, thirteen
seconds into a check with a 40-second window.

Both are harness bugs sitting on top of a product question, and they fail in opposite directions. `fetch()` has no
default timeout, and Chromium serves `/json/list` on the browser process's **main thread** — the same thread that
launches, refreshes and stops a profile. So while the product is busy or wedged the endpoint stops answering, and an
unbounded read parks the harness until GitHub kills the step: no report file, no artifact, no verdict. The Stop case
is the mirror image — one 7-second per-call timeout escaping a poll loop threw away the window the check had been
given, so a route that would have answered `done|true` a few seconds later was reported as a failure.

`scripts/cdp-read.cjs` is now the single door: `cdpList(port, ms)` returns `{ok, rows, ms, error}` — a hung read is a
*counted finding*, never an exception and never a void — plus `pageTargets` (page + `background.html`) and
`waitForPageTarget`. Every harness that polls the endpoint uses it, and each one carries the count into its failure
sentence ("`/json/list reads that did not answer: 4 (16000ms total…)`", "`N reads gave up … after 12.4s`"), because
"endpoint silent" and "the app has no panes" are different products of different bugs. Where a listing read has been
silent three times on macOS the harness also takes `sample <pid> 1 -mayDie` of the browser process: that stack is the
only thing that says *where* the main thread is stuck.

No gate moved. `CHILD-PROFILE-REFRESH` still requires a refreshed pane that proves its isolated partition inside 30s,
`CHILD-PROFILE-STOP` still requires the route to answer exactly `true`, and a missing baseline page list now fails as
`CDP endpoint did not answer before the refresh … no page list to diff against` rather than quietly treating every
pre-existing pane as "new". `scripts/cdp-read.test.cjs` pins the helper's contract and scans every `*-check.cjs` in
`scripts/` for a `/json/list` fetch that lacks `AbortSignal.timeout`, and
`scripts/native-check-refresh-probe.test.cjs` drives the real block with a fake endpoint that goes silent mid-check.

## Closing an account takes nine seconds, and a log has to say who wrote it

The bounded reads fixed the silence: run 46488161005 (Windows) reported `CHILD-PROFILE-REFRESH ok 1998ms`, a check
that had cost 229000ms and then nothing at all. `CHILD-PROFILE-STOP` then failed with a real sentence, and it was
worth more than its verdict: `never answered within 40s; backend processes seen while waiting:
[1,1,1,1,1,1,0,0,0,0,0] | reads that timed out: [{"at":12583,"error":"CDP timeout Runtime.evaluate"} …]` — the
backend really did exit, the shell process stayed alive, and the page simply stopped answering.

Reading the artifact's four log tails against that window turned up two product defects, both real, neither of which
the gate was describing:

- **A watchdog that throws.** `js/haituo-child-routes.js` armed a 25s "this pane never booted" timer whose body read
  `view.webContents.isDestroyed?.()` — the method optional-chained, the receiver not. `view.webContents` is
  undefined once Electron has released the pane, so the timer fired at 18:53:15.175 as
  `Unhandled Error: TypeError: Cannot read properties of undefined (reading 'isDestroyed')`, level 50, in the middle
  of the stop window. It is now `warnOnEmptyView(view, id, log, timers)`, exported so
  `scripts/inprocess-view-lifecycle.test.cjs` runs the real body against a released pane (no warning, no throw) and
  against a live empty one (the warning still fires at 25s).
- **A grace period shorter than the shutdown it waits for.** `stopEmbeddedProfile` gave the backend 6s, because that
  is what 1.6.9 measured. On the frozen 8.36.0 core an embedded account takes about nine: the child answers
  `haituo-bridge-stop` with its own `app.quit()`, and the core then waits out
  `maybeRequestCloseConfirmation` ("Response never received; continuing with close") before the window closes and
  the process goes — stop request ~18:53:11, `quit event` 18:53:19.977. Inside 6s the parent therefore called the
  stop a failure, `taskkill /T /F`'d a process that was already in
  `[background] shutdown: closing the database`, and answered `false` for a profile that had exited on its own. The
  window is 20s now, still bounded, still terminated past it, and the elapsed time is logged on both paths so a
  slower shutdown shows up as a number instead of becoming a kill. A hard stop mid-SQLCipher-close is not a style
  problem: it is his account's journal.

What the harness adds is the answer to the question this run could not settle. After the **first** dropped read it
takes a second, independent measurement: the HTTP target list (`answered, N targets and M background.html pages` or
`silent: <kind> after Nms`), whether this page is still listed, a **fresh** DevTools session reading the same
`dataset.haituoStop` attribute, and the live process counts. A fresh session that answers means the old socket or
target was the problem; one that times out while processes are healthy means the page really is stuck. The probe is
skipped when less than 14s of the window is left, so the diagnostic cannot be the reason the gate misses the marker.

Log files now carry their owner: `{name, role, file, size, head, tail}`, `role` being the embedded account's own
`SignalProfiles` folder, the CI `--user-data-dir`, or the default app-data folder. That is not decoration — the
8.36 shell and its backend are the same binary writing the same file names, and this run had a complete
`before-quit … quit event` sequence in one of two identically named `main.log` tails with no way to say whose.
`haituo-boot` prints `BrowserWindow wrapped, profile=<id>` in the first lines, so the head names the author outright.

**No gate moved.** `CHILD-PROFILE-STOP` still requires the route to answer exactly `done|true`, and
`STOPPED-PROFILE-HAS-NO-BACKEND-PROCESS` still requires zero backend processes. Still unproven, in this order: why
the shell page stopped answering DevTools while its process lived (the new probe says which layer), steps 11–12 (five
simultaneous accounts, the pane-visibility proof) which never ran because this step failed first, and macOS, whose
job in this run was `cancelled` with zero steps — it queued for fifteen minutes and never got a runner.

## Measured in run 46494328177 and deliberately not changed

`win/audit-results/multi-signal-startup.log` (step 12, the only harness that launches with `HAITUO_BOOT_LOG=1` and a
fresh `--user-data-dir`) carries 72 lines of

> `[haituo-boot] store: haituoProtectedRead: decryption failed for translation-settings.json; keeping the existing
> file so it stays recoverable: Error while decrypting the ciphertext provided to safeStorage.decryptString.`

and 288 of

> `[haituo-boot] store: haituoProtectedWrite: refusing to overwrite translation-settings.json because its current
> contents were never read back successfully this session`

`step 10's log has the same switch and neither line. The shape that explains both: `js/haituo-settings.js:32` pins the
file at `app.getPath('appData')/Haituo/translation-settings.json` on purpose — that is the path the 1.6/1.7 builds
already use, so upgrading keeps his API pools — while Windows safeStorage derives its key from the *current*
`--user-data-dir`. Any session that starts with a different user-data-dir than the one that last wrote the file reads
garbage, and the single-writer rule then refuses every save, which is the correct outcome (it keeps the file
recoverable) but means his translation settings silently stop persisting in that session. Which earlier step wrote it
is inferred from the run order, not measured.

This is not fixed here for three reasons: it may be 1.6.9 behaviour and this line's contract is "the same product,
upgraded protocol"; the fix is a product decision (move the file next to the key, or key it to the file's own folder),
not a port; and touching the protected store without his say-so is exactly the kind of silent change that makes the
next upgrade unrecognisable. It is written down so the next reader does not mistake it for a 1.7.5 regression, and the
counts above are the baseline to compare against.

The second gap is evidence, not product: `macos/audit-results/multi-signal-startup.log` is **0 bytes** although step 11
passed. `scripts/macos-multi-signal-check.cjs:100` launches through `/usr/bin/open -n -a`, and a LaunchServices
launch neither inherits the parent's environment (`HAITUO_BOOT_LOG` never reaches the app) nor its stdout pipe (the fd
`open` returns is not the app's). So macOS has no startup log for its five-account run at all, and any macOS pane
decision can only be read from the report JSON. Closing it means either launching `Contents/MacOS/海拓` directly with
the env set, or `open --stdout/--stderr` plus an argv switch for the log — both change a step that is currently green,
so neither was attempted in this cycle.

## Run 46502219856: the parking fix worked and the pane was still called hidden

Step 12 (five Windows accounts) failed again, but this time the evidence answers the question the previous run only
asked. From `win/audit-results/multi-signal-report.json` / the failure line:

```
inprocess pane (signal-ci-multi-2) is declared visible but its own page still reads
document.visibilityState="hidden" after 3 read(s) and 3 hide-and-show repair(s):
{"selected":"signal-ci-multi-2","panes":[{"id":"signal-ci-multi-1","declared":false,"widget":"hidden",
"bounds":{"x":-784,"y":0,"width":784,"height":419},"overlap":0}, … ,{"id":"signal-ci-multi-2",
"declared":true,"widget":"shown","bounds":{"x":0,"y":126,"width":784,"height":419},"overlap":0}],
"attachedViews":"unsupported"}
```

Three facts, all new in this run:

1. The four background panes really were parked (`x:-784`, `widget:"hidden"`) and the selected pane had `overlap:0`
   — nothing of this app's own rectangles is on top of it. Sibling occlusion is out as the whole explanation.
2. `childPages:{"rows":6,"background":6}` — six page targets, all on `background.html`, so the pane is live and loaded.
3. `win/audit-results/multi-signal-ci-multi-2-initial-FAILED.png`, the screenshot the harness now captures on the
   failure path, shows the account's QR-linking screen **fully painted**. The user would see the account; only
   Chromium's own visibility bookkeeping for the embedded child window says hidden.

So the repair was widened from one action into a named ladder in `repairPaneVisibility` / `applyPaneRepair`:
`flag` (drop and raise `setVisible`), `resize` (the same with a 1px height nudge taken while hidden and restored
before the raise), `re-attach` (`contentView.removeChildView` + `addChildView`, i.e. rebuild the child window). One
rung per attempt, each rung's outcome written to `view.__haituoRepairTrail`, quoted in the pane row of
`paneWitness()` as `repair` and in the giving-up line as `[flag > resize > re-attach(done)]`. A rung that could not
run is named as what it was — `resize(no rectangle)`, `re-attach(no seam)`, `re-attach(no content view)` — so the
next run reads as an experiment with a readout rather than as a retry loop. `scripts/pane-visibility.test.cjs` pins
the ladder, the exact bounds round trip (`…height:418` then `…height:419`, never left one pixel short), that the
re-attach happens only on the third rung and only with the flag down, and that a pane the page finally admits to logs
*which* rung did it.

## Step 13 was undiagnosable, and that is now fixed too

`mac/audit-results/wa-guest-startup.log` for this run is 17 lines: config dump, `userData:`, two Chromium warnings,
and the fatal. It contains none of the layer's own `will-attach-webview handler installed on N window(s)` lines —
because `scripts/wa-guest-native-check.cjs` launches the app **without** `HAITUO_BOOT_LOG=1`, and
`js/haituo-boot.js:25` gates every `note()` on exactly that variable. Step 12 has had the flag since it was written;
step 13 never did, so for three runs the same one-sentence fatal was read three different ways with no way to choose
between them. The harness now sets it.

The fatal itself now carries what it saw:

```
Production webview attach handler unavailable: no live window carries attachWebview or
haituoAttachWebviewHandler as a will-attach-webview listener. What was on screen after 45s:
{"count":2,"rows":[{"id":1,"url":"…/background.html","listeners":["someOtherDoor","(anonymous)"],"marked":true}, …]}
```

Window count, and per window its id, page, the **names** of the `will-attach-webview` listeners it really holds, and
whether the layer had marked it as hardened. That separates the three candidate faults — no window existed at all, the
door went on a window the scan does not reach, or the window carries a listener under a name `HANDLER_NAMES` rejects —
without a second build. `scripts/wa-guest-boot.test.cjs` proves the sentence is produced by the real 45s loop
(stepping `Date.now`, not shortening the wait) and that it names a foreign listener, an arrow, the page and the mark,
so the diagnostic cannot rot into an empty `what was on screen: {}`.

Two lines were added on the attaching side for the same reason: `attachWebviewListeners` logs
`will-attach-webview handler attached to window <contentsId>:<url>` for the window it just armed, and `waWindows()`
writes `will-attach-webview: electron.BrowserWindow.getAllWindows is unavailable on this electron view` into the boot
notes when the injected electron view does not expose that seam. Without them a run could only ever show the count,
not which side of the seam the window was missing on.

## Run 46508587299: the new sentence worked, and it said something nobody expected

`HAITUO_BOOT_LOG=1` is in step 13's spawn environment now, so the log for this run carries the layer's own lines —
and they contradict the fatal:

```
[haituo-boot] layer: will-attach-webview handler attached to window 1:(no url yet)
[haituo-boot] renderer layer injected (panel=yes, workbench=yes, voiceLayer=yes, profile=signal-main)
…
Production webview attach handler unavailable: … What was on screen after 45s: {"count":0,"rows":[]}
```

The door went on window 1. For the next 45 seconds `electron.BrowserWindow.getAllWindows()` listed **nothing** — not
a window without a listener, no window at all. So the run that this branch's step-12 evidence called "unreachable
seam" was in fact a window that existed, got armed, and then left the list while the fixture waited. Nothing in the
artifact can yet tell destroyed from a lying seam, because the witness only enumerated `BrowserWindow`.

Two things follow, and both are in this commit.

The gate now answers with `{fn, source}` and says which home it read: `wa fixture reads the production will-attach-webview
door from the app's own window` or `… from the fixture host window`. `js/haituo-wa-guest-fixture.js` creates its host
**before** it asks for the door and marks it `__haituoFixtureHost=true`, and the host is filtered to the second pass, so
the app's own window still wins whenever it exists. The fallback is not a weaker claim: the layer attaches the door on
`browser-window-created`, so a fixture host carries the same production listener, and
`scripts/wa-guest-boot.test.cjs` proves the returned function is one that window really holds and that it hardens a
guest (`sandbox` flipped to `true`, `preventDefault` not called). Binding step 13 to the shell's lifetime would have
made it a window-survival test wearing a hardening test's name; the surviving question is whether guests get sandboxed,
and that question is still answered.

`windowWitness()` now also reports `electron.webContents.getAllWebContents()` grouped by `getType()`, `app.isReady()`,
`app.isQuitRequested()`, and this module's own `tracked:{windows,mainWindow}` — whether the window it created is still
held or reported destroyed. That is what distinguishes "the app quit underneath the fixture" from "the seam lied" on the
next run, and it costs nothing when the run is healthy.

The same run died earlier on Windows, at step 8, before any of this: `scripts/run-capture-ui.py` failed inside
`@electron/get` while downloading Electron 44.1.0 (`subprocess.CalledProcessError`), which is the runner's network and
not this branch's code — steps 9–14 therefore never ran on Windows in that attempt. It needs a re-dispatch, and a
green Windows run is what will read out the pane ladder.

## Run 46512013351: both platforms answered, and each answer named a different seam

This is the first attempt where Windows got past step 8 — the `@electron/get` failure was the runner's network, and
the re-dispatch proved it — so both halves of the branch could be read at once.

### Windows, step 12: the pane paints, holds focus, and is still called hidden

```
Selected child not usable: {"id":"signal-ci-multi-2","stage":"initial","waitedMs":6067,"failedFields":["visibility"],
 "screenshot":{"bytes":62373},"visibility":"hidden","width":784,"height":419,"textLength":191,"bodyVisible":true,
 "hitElement":true,"loading":false,
 "witness":{"geometry":{"x":0,"y":126,"width":784,"height":419,"rightGap":0,"bottomGap":0},
   "root":{"visible":true,"minimized":false,"focused":true,"destroyed":false},
   "panes":[{"id":"…-1","widget":"hidden","bounds":{"x":-784,…},"repair":null},
            {"id":"…-2","declared":true,"widget":"shown","bounds":{"x":0,"y":126,…},"repair":"flag > resize > re-attach(done)"},
            {"id":"…-3"…"…-5","widget":"hidden","bounds":{"x":-784,…},"repair":null}],
   "page":{"focusFlag":"true","focusActive":true,"door":"function"}}}
```

Every field the gate needs except one is on screen: 62,373 bytes of pixels, `bodyVisible`, `hitElement`, 191 characters
of text, the window focused with correct geometry and `rightGap:0`, the other four accounts parked off-screen at
`x:-784` exactly as designed, and the page itself reporting focus. `failedFields` is `["visibility"]` and nothing else,
and the repair ladder had already spent itself — `flag > resize > re-attach(done)` with `widget:"shown"`.

That signature is Chromium's, not the app's: `views::View::SetVisible` returns early when the flag already matches, so a
view hidden *before it is added to a view hierarchy* never receives the show notification when it is later made visible.
The widget paints, hit-tests and takes focus while `document.visibilityState` stays `"hidden"` forever.

The order is the thing 1.7.5 changed. Run 46312185731 — the only green Windows step 12 on this line — passed the
identical gate, and the bytes it passed with are still readable: `addChildView(view)` → `setBounds(full)` →
`setVisible(false)` (`port204/tmpsyn/old-main.js:29769-29771`, the 1.6.9 splice). 1.7.5 hid the view first and attached
it afterwards. The parked suites recorded the same lesson in the splice's own words when 1.6.x hit it:
「要先 addChildView 再 setVisible（隐藏时加 view 会保持 hidden）」.

`src/app/js/haituo-child-routes.js` is back to the 1.6.9 order: attach, place, then hide. The hide cannot flash —
attach, `setBounds` and `setVisible` run inside one synchronous main-process task, so nothing is composited between
them. `scripts/pane-visibility.test.cjs` pins the order as a byte fact on the shipped module (its 20th test): the create
block must attach before it hides, must not contain a `view.setVisible(false)` above the attach, and must hide exactly
once. Stated honestly: that suite proves the order, not the outcome. Whether Windows now reads `visible` is only
answerable by the next run, which is why this section names the run it was measured on.

### macOS, step 13: `getAllWindows()` was the thing that was blind

```
Production webview attach handler unavailable: … What was on screen after 45s:
{"count":0,"rows":[],"contents":{"window":2},"ready":true,"quitRequested":"unsupported",
 "tracked":{"windows":4,"mainWindow":"held"}}
    at waitForAppReady (…/app.asar/js/haituo-boot.js:878:17)
    at async Object.run (…/app.asar/js/haituo-wa-guest-fixture.js:24:23)
```

The witness did its job, and the answer is not "the shell died". Two webContents were alive, the app was ready and not
quitting, and this module itself held four windows plus the main window — while Electron's own list returned zero. So
the run-46508587299 reading recorded above as "a window that left the list" was never a lifetime problem:
`BrowserWindow.getAllWindows()` on the byte-frozen 8.36.0 core does not list the windows this layer hands over. It also
explains why the fixture-host fallback added in b263f4b never fired — the host is built through that same wrapper and is
invisible to the same call, so the fallback was unreachable by construction.

`productionHandler()` and `windowWitness()` now read `knownWindows()`: Electron's list, this module's own `windows[]`,
and `mainWindow`, deduplicated with destroyed windows skipped. The witness prints `count` (what the scan could actually
reach) next to `listed` (Electron's answer) and flags every row `trackedOnly`, so a future run states the discrepancy
instead of hiding it behind an empty row list. Two tests in `scripts/wa-guest-boot.test.cjs` hold this: a window that
`getAllWindows()` refuses to list is still found, and the boot log still calls it `the app's own window`; and when the
door really is missing, the sentence must carry `"count":1,"listed":0` with `"trackedOnly":true` next to the listener it
found instead.

### Steps 11 and 12 now have to show their own evidence

Four runs of the multi-account suites reported a clean pass next to a 0-byte `multi-signal-startup.log`, because
`/usr/bin/open` starts the bundle through launchd: the app inherits neither `HAITUO_BOOT_LOG` nor this process's stdout,
so the boot log had no environment and nowhere to write. macOS now executes the bundle's own binary first
(`Contents/MacOS/<name>`), keeps `open` as the fallback, and records which launcher was reached in `report.startup` —
including the note that `open`'s exit code 0 says nothing about the app. Both platforms gained a fourth gate,
`STARTUP-EVIDENCE-WRITTEN`: the log must exceed 1,000 bytes, carry more than 20 `[haituo-boot]` lines and the layer's own
`renderer layer injected`, and it reports the attach-door lines, the visibility repairs and the stuck panes it found
inside. `scripts/multi-harness-evidence.test.cjs` keeps the two platforms' gate byte-identical and checks each grabbed
pattern against the strings the product really writes, because a gate that can only ever match nothing is exactly how
this stayed invisible for four runs.

## Run 46516052978: the create-order fix shipped, and it changed nothing

This run tested `eef48c2`, whose central change was restoring the 1.6.9 create order — `addChildView(view)` first,
then `setBounds`, then the single `setVisible(false)`, on the theory that a widget created while already invisible
never receives its show notification (`scripts/pane-visibility.test.cjs` pins those bytes).

macOS steps 5–12 went green, including the new `STARTUP-EVIDENCE-WRITTEN`, and its boot log reads exactly as a
healthy platform should: five `visibility re-asserted after create` lines, one per pane, each naming the pane being
created (`signal-ci-multi-1` … `-4`), plus one `after focus` for `-5`.

Windows step 12 failed with the same sentence as the run before it, and that is the finding:

```
inprocess pane (signal-ci-multi-2) is declared visible but its own page still reads
document.visibilityState="hidden" after 3 read(s) and 3 repair(s) [flag > resize > re-attach(done)]:
{"selected":"signal-ci-multi-2","geometry":{"x":0,"y":126,"width":784,"height":419, … "widget":"shown",
"bounds":{"x":0,"y":126,"width":784,"height":419},"page":"background","overlap":0 …}
```

with `waitedMs:6067`, `failedFields:["visibility"]` — every other field good: a 62,694-byte painted screenshot,
`textLength:191`, `bodyVisible:true`, `hitElement:true`, `childPages:{rows:6,background:6}`, `root.focused:true`,
`paneCount:5`, and pane 1 parked at `x:-784` so nothing stood on it. **The create-order hypothesis is falsified**:
the order is in the shipped bytes, the pane is still born into the same state, and the ladder still runs all three
rungs without moving `visibilityState`. Deleting the order fix would not help either — it is 1.6.9's own order and
1.6.9 passed this step.

The same log carries the one asymmetry between the platforms worth chasing next: Windows prints nine re-assert
lines, and **all eight `after create` lines name `signal-ci-multi-1`**, while the five macOS lines name the pane
each create was for. `bridge.syncVisibility(selectedAccount?.id, "create")` is what writes that id, so on Windows
the rail had not moved `selectedAccount` at any of the five create moments. Pane 2 did get its own
`re-asserted after focus`, so the lost-push-on-create theory does not cover the failure either — but a create path
that never names the pane it created is a difference this run measured for the first time, and it is the only
Windows-vs-macOS behavioural difference in the whole artifact.

## The same run's step 13: the door worked, and the fixture died silently

macOS got further than it ever had: `wa fixture reads the production will-attach-webview door from the fixture host
window` — the `knownWindows()` fallback fired and resolved the gate. Six guests were created, then

```
Render process is gone: Error: Reason: killed, Exit Code: 2
```

and the artifact contains `wa-guest-startup.log` but **no `wa-guest-startup.json` at all**, so the step surfaced as
the outer harness's `WA_GUEST_TEST_TIMEOUT`. The report write is in the `finally`, so the `finally` was never
reached: `await state.guest.executeJavaScript(...)` on a renderer that has been killed never settles. A step that
cannot die is a step that cannot report, which is how this step has now been blind three times in a row for three
different reasons.

## What this batch changed because of it, and what it still cannot see

1. `readPageFrameTruth` (js/haituo-child-routes.js) asks the page the one question no flag answers: do
   `requestAnimationFrame` callbacks run. `painted:0` with `visibility:"hidden"` is a pane Chromium is not
   compositing; `painted:3` with the same string is a lost visibility push. The ladder takes the reading when it
   gives up and when a repair succeeds — the success line is the control the failing platform has never had — and
   stores it on `view.__haituoFrameTruth`, quoted as `frame={…}` inside both sentences.
2. The injected payload (js/haituo-boot.js) journals `document.visibilityState` on the page's own clock and appends
   one entry per real `visibilitychange`, capped at 24, re-injection-safe, and inside `try/catch` so a document that
   cannot answer does not take the layer down. `scripts/injection-layer.test.cjs` slices the block out of the
   shipped boot file and runs it against a fake page, including a `visibilityState` getter that throws.
3. `paneWitness()` emits `frame` before `panes`, and scripts/windows-multi-signal-check.cjs lifts `frame` into the
   early keys of its failure sentence. Measured reason: the report's `fatal` line is capped at 2,600 bytes and this
   run's witness — five pane rows with rectangles — was cut mid pane 3, so `attachedViews` never arrived. A field at
   the tail of this object is a field CI does not have.
4. The evidence line cap went 300 → 700 on both harnesses (this run's stuck line is 806 bytes, so a 300-byte grab
   returned the geometry and nothing else), and `scripts/multi-harness-evidence.test.cjs` now asserts the cap against
   the worst realistic sentence instead of just asserting a cap exists.
5. Every renderer await in `haituo-wa-guest-fixture.js` goes through `bounded(promise,label,ms)` and `until()` takes
   a describer, so a timeout names the six slots' dom/handshake/load/crash counts; `render-process-gone` is recorded
   with `reason` and `exitCode`. `scripts/wa-guest-boot.test.cjs` scans the shipped fixture for any unbounded
   `await … executeJavaScript(`/`loadURL(` and rejects the file, then drives the real `bounded` against a promise
   that never settles.

Still unverified, and deliberately not guessed: whether Windows composites a `WebContentsView` whose widget says
shown. `contentView.getChildViews()` does not exist on Electron 44.1.0, so `attachedViews` stays `"unsupported"` —
that string is the honest answer, not a bug — and the `frame` reading is the first field that can disagree with the
widget flag in the artifact instead of restating it.

## Run 46520964203: the new fields arrived, and one of them proved my readout was blind

This run tested `8756267`. macOS was green from step 5 through step 12 again, and its evidence gate had real bytes
behind it this time: 36,086 log bytes, 112 `[haituo-boot]` lines, four `re-asserted after create` lines naming the
pane each create was for, zero stuck panes. Its step 12 report reads four checks, all true.

Windows failed step 12 on the same pane, in the same words, and the artifact is now readable where the last one was
cut: the report's `fatal` came back at 2,266 bytes — inside the 2,600-byte cap instead of past it — with `frame` in
the early keys, and the 94,710-byte log's single stuck line runs 804 bytes with its `frame=` clause at offset 185 and
`paneCount` at 442, so both survive the 700-byte grab that a 300-byte cap would have thrown away. The cap and the
`frame`-before-`panes` ordering are therefore not cosmetic: they are what made this run's sentence complete.

```
[haituo-boot] layer: inprocess pane (signal-ci-multi-2) is declared visible but its own page still reads
document.visibilityState="hidden" after 3 read(s) and 3 repair(s) [flag > resize > re-attach(done)]:
frame="unreadable" {"selected":"signal-ci-multi-2", … "paneCount":5,"frame":null,"panes":[ …
```

The word that matters is `unreadable`, and it is a finding about the instrument, not the product. `readFailures` is
`[]` and the same pane answered `document.visibilityState` three times, so script execution worked; what never
settled was my own page-side budget, because the deadline was checked *inside* the `requestAnimationFrame` callback.
A pane that receives no frames can never reach the code that gives up on it. So the run cannot say whether Windows
composits pane 2 — "not composited" and "cannot run script" collapsed into one string, which is precisely the
ambiguity the readout was built to remove. It also shows up as the ladder's own witness carrying `"frame":null`
beside `frame="unreadable"`: `describe()` is taken before the reading is stored on the view, which is correct
behaviour (the witness shows what the *previous* repair read) but worth knowing when the two disagree.

Fixed in this batch: the budget now also runs on a page timer, so the expression answers from the timer when no
frame arrives, and the three states are separate values — `painted>0` composited, `painted:0` with `stopped:true`
not composited, `"unreadable"` no script execution at all — plus `ms` so a slow-but-real read is distinguishable
from a timeout. `scripts/pane-visibility.test.cjs` slices that expression out of the shipped file and runs it
against a page that answers rAF nine times and a page that never does, so the fix is tested on the bytes CI ships
rather than on a copy.

macOS step 13 was silent for the third run in a row, for the reason the previous section predicted: the door
resolved (`wa fixture reads the production will-attach-webview door from the fixture host window`), six guests were
created, `Render process is gone: Error: Reason: killed, Exit Code: 2`, and the artifact has a 15,113-byte
`wa-guest-startup.log` with **no `wa-guest-startup.json`**. `bounded()` made each read fatal-with-a-sentence, but
the verdict still lived in a `finally` this process never reached. The fixture now writes as it learns: every check,
every crash and a 2 s heartbeat persist `wa-guest-startup.json`, phase markers are recorded, and the whole run keeps
inside a 60 s budget that is checked before each phase, so a step killed at the launcher's 90 s ceiling loses the
tail of a run instead of the entire answer. `scripts/wa-guest-boot.test.cjs` drives the fixture's own sliced
prelude — two checks and a stage, against a fake filesystem — and asserts the file on disk after each one names the
check ids *and* the phase reached, cross-checks `DEADLINE_MS` against the kill timeout parsed out of
`scripts/wa-guest-native-check.cjs`, and rejects any `await … executeJavaScript(`/`loadURL(` in the shipped file
that is not wrapped.

One gap this run made visible and this batch deliberately did not paper over: on Windows, step 12 dies at the first
`inspect()` before any check is pushed, so its report carries `checks: []` and the `STARTUP-EVIDENCE-WRITTEN` gate
never runs on the lane that needs it. The log is in the artifact regardless, so the evidence is not lost — only the
summary line is — and moving that gate into the `finally` is a harness change to make when there is a Windows
failure whose interpretation actually depends on it.

## The comparison that decides whether this is a port regression: 1.6.9's own green run

The claim this section rests on — that the 1.6.9 line passed the Windows five-account gate — was checked against CI
history rather than assumed, and it holds with three independent runs. The branch names are not written here because
one of them carries the other brand's word, and the whole line has to scan clean (`scripts/version-model.test.cjs`
reads every root `*.md`): run 41876952833 and run 41877843976 both ran on `fix/1.6.9-backtranslation-switches`, the
1.6.9 baseline this port started from, and run 46312185731 ran the same workflow on the other 1.6.9-line branch the
day before this port began. All three are `success`, and in all three the Windows job's step 12 —
"Five simultaneous Windows Signal accounts and rapid switching" — reports success.

The comparison is fair in the two ways it has to be. First, the gate is the same measurement: the baseline branch's
`scripts/windows-multi-signal-check.cjs` throws on `state.visibility!=='visible'` over the same field list (marker,
size, text length, body visibility, hit-testing, loading screen), and neither line rewrites the property —
`git grep visibilityState` over that branch's `src/app/js`, `src/app/bundles/main.js` and preload returns nothing,
while 1.7.5's only occurrences are the journal and this harness. A green there therefore means a real
`document.visibilityState === "visible"`, not a patched readout. Second, the runtime did not move:
`project.json`'s `tools.electron` reads 44.1.0 on all three branches and has been unchanged since `638b07e` (the
1.4.5 snapshot), so 1.6.9 and 1.7.5 put five `WebContentsView` panes into the same Electron 44.1.0 on the same
`windows-2022` image.

What that leaves is the layer. 1.6.9 built its panes inside the spliced bundle (`src/app/bundles/main.js:29765-29775`:
`new WebContentsView({... backgroundThrottling:!1, partition:persist:haituo-signal-<id>, preload:bundles/preload/wrapper.js})`,
then `addChildView` → `setBounds(full content box)` → `setVisible(false)` → a `did-finish-load` hook that calls
`syncVisibility(Zg?.id)`); 1.7.5 builds them in `js/haituo-child-routes.js` with the same keys and the same order
(restored in `eef48c2`), plus two things 1.6.9 does not have: a `haituo-window-layout.js` attach at create time and
`parkHiddenPane`, which moves a hidden pane to `x:-width` where 1.6.9 left hidden panes on the selected rectangle.
Both are 1.7.5-only writes to the geometry of a pane that is not shown, and neither has been excluded yet. The
`frame` reading decides which half of the space to search in: `painted>0` means Chromium draws the pane and only the
visibility notification is missing (a push-path question, where `parkHiddenPane` and the create-time layout attach
live), and `painted:0` with `stopped:true` means it does not draw at all (a compositor question, where the
off-screen rectangle is the only measured difference from a line that passed).


## Run 46524251997: step 13 answered at last, and the answer is a hang rather than a slow test

This run tested `da854b6`. macOS repeated its green step 12 — all four checks (`FIVE-INDEPENDENT-CHILD-VIEWS`,
`FIFTEEN-ACCOUNT-SWITCHES`, `OPEN-CLOSE-SETTINGS`, `STARTUP-EVIDENCE-WRITTEN`) — and for the first time its step 13
artifact contains `wa-guest-startup.json` (5,913 bytes) instead of only the captured stdout. The write-as-you-learn
change works: the report on disk holds ten checks, every one `ok:true`
(`SLOW-RESOURCE-NO-STARTUP-OVERLAY`, `GUEST-0…5-SANDBOX-PRELOAD`, `SIX-GUEST-RELOAD-0…2`), `errors: []`, and the
phase trail `six-initialized@1370 > six-page-reads@14447 > reloaded-0@14652 > reloaded-1@14810 > reloaded-2@14956`,
with `slowWaitMs:13000` and `elapsedMs:14956`.

What the report does *not* have is the point. There is no `ok` and no `fatal`, which means the run never reached the
line that sets either — and the last write is stamped 14,956 ms while the launcher killed the child at 90,000 ms.
The heartbeat that writes this file is a 2 s interval on the same main-process loop, so a run that is merely
awaiting a promise that never settles keeps stamping new writes all the way to the kill. It stopped at 14,956. The
main process stopped turning over, roughly at the moment the crash round began, and everything after that sentence
is a guess until the run says otherwise.

The second thing the artifact cannot say is *which* renderer died. Its log ends with the layer's own isolation line
(`[haituo-boot] layer: WhatsApp guest renderer exited; isolated recovery`), then the core's fatal
(`Render process is gone: Error: Reason: killed, Exit Code: 2`), and the stack under it reads
`at EventEmitter.<anonymous> (bundles:///main.js:12:2286) → at WebContents.<anonymous> (node:electron/js2c/browser_init…)`
— so the app-level event was emitted *from* a webContents event. Yet the fixture's per-guest listener, which
listens to that same event on all six guests and persists when it fires, recorded nothing: `events` holds 24
dom-ready entries (six slots × four documents) and zero crashes. Either the renderer that died is not one of the
six — the frozen core owns the shell window too — or our own listener did not run.

This batch instruments exactly those two open questions, and every claim below is executed against the shipped
bytes in `scripts/wa-guest-boot.test.cjs` (18 tests, all green) rather than asserted in prose:

1. the five per-guest watches are now registered **before** `bootstrap.attach(guest, …)`, and the test calls the
   sliced hook and reads the listener counts at the instant attach is entered (`{gone:1,dom:1,loads:1,ipc:1,preload:1}`),
   so a guest taken over — or lost — inside attach still reports what it did;
2. an app-level witness fingerprints every death: which slot held those contents, its id, `getType()`, its url, the
   reason and exit code, and the ms against the run clock. Each read is guarded on its own, because a contents
   Electron has begun tearing down can answer `getType()` and throw on `getURL()`; collapsing both into
   `"(unreadable)"` is how a guest would have been misread as an unknown renderer.
3. the crash round carries `armedMs` (before the call), `callReturnedMs` (only if the synchronous call came back)
   and a 250 ms `loopTickMs` probe. Those three distinguish the two shapes the next artifact can have: `armedMs`
   with no `callReturnedMs` is a block inside Electron's crash call; `callReturnedMs` with ticks running to the kill
   is an alive loop waiting on something silent. The test drives all three shapes out of the sliced block.
4. `report.slots` is snapshotted three times, because this run's log carries **120**
   `WA sandbox preload + isolated observer ready` lines for 24 documents — a ×5 multiplier the artifact cannot
   yet explain. The fixture's own `handshakes` counter can: it is this file's listener, one per document, so five
   log lines against `handshakes:1` means the layer listens to the same guest repeatedly and five against
   `handshakes:5` means the preload announces repeatedly. A repeated registration would be a leak, not noise, and
   it is now measurable instead of conspicuous.

Windows moved the other way: step 12 failed **earlier** than the previous run. `multi-signal-report.json` has
`checks: []` and
`fatal: "Error: Child profile did not initialize: signal-ci-multi-2 | pages seen: [… loading":true …] | /json/list
reads that did not answer: 0 (0ms total, last [])"` thrown from `findChild`
(`scripts/windows-multi-signal-check.cjs:60`) at the end of its 65 s window. That gate is `value?.profile===id &&
!value.loading` — the child must have published its identity *and* dropped its loading screen. Run 46520964203 got
past that and failed the visibility check; this one never got in.

The boot log says why the wait looks so much like pane 2 specifically. Load order on Windows was
1 (line 250) → 3 (395) → 4 (428) → 5 (463) → **2 (593)**, while macOS loaded 1→2→3→4→5 (76/118/162/206/248). The
injection lines split the same way: 3, 4 and 5 inject at 392/393/394 and again at 427/460/495; pane 2 injects once,
at 624. Between its load and its injection sit lines 594–623, the protected-store decrypt storm
(72 `decryption failed for translation-settings.json` and 288 `refusing to overwrite` across this one log) — the
deferred bug, arriving on the very path the harness is waiting for. Then the layer's witness at line 625:

```
inprocess pane (signal-ci-multi-2) is declared visible but its own page still reads
document.visibilityState="hidden" after 3 read(s) and 3 repair(s) [flag > resize > re-attach(done)]:
frame={"painted":0,"stopped":true,"visibility":"hidden","focus":false,"ms":314,"journal":["hidden@37145"]}
{"selected":"signal-ci-multi-2","geometry":{"x":0,"y":126,"width":784,"height":419,"rightGap":0,"bottomGap":0},
 "root":{"visible":true,"minimized":false,"focused":true,"destroyed":false,…},"paneCount":5,
 "panes":[{"id":"signal-ci-multi-1","declared":false,"widget":"hidden","bounds":{"x":-784,"y":0,…}},
          {"id":"signal-ci-multi-2","declared":true,"widget":"shown","bounds":{"x":0,"y":126,…}, …}
```

and at 639 the teardown: the other four embedded backends exit 117–149 ms after their stop request, and
`signal-ci-multi-2` needs the 20,001 ms fallback kill.

So the ambiguity the last section complained about resolved itself in one direction: 46520964203 read
`frame="unreadable"` (the pane could not run script) and this one reads `painted:0, stopped:true` (the page runs
script, answers in 314 ms, and Chromium produces no frames for it). That is the second of the three states, and per
the comparison above it puts the search on the compositor side — the two 1.7.5-only geometry writes,
`parkHiddenPane`'s `x:-width` rectangle and the create-time layout attach, with the pane visibly declared shown,
correctly bounded, and the root window live.

What this run still does not prove, stated plainly: the boot log has no wall timestamps, so "pane 2 loaded at line
593" cannot be placed inside or outside the harness's 65 s window from this artifact — the load order is evidence
of lateness, not of the timeout's cause. That is exactly what the new `bootMs`/`sinceDomReadyMs`/`sinceShownMs`/
`parkCount`/`parkMs`/`declaredVisible` fields on the pane's own load line are for, and `scripts/inprocess-view-
lifecycle.test.cjs` now drives the shipped `did-finish-load` handler to prove they measure what they say (including
that an unmeasured pane reads `null` rather than `0`). No budget was raised and no assertion was deleted in this
batch; the 65 s and 90 s ceilings are the ones that failed.

Neither platform is green: macOS hangs at step 13, Windows loses pane 2 at step 12. Nothing in this section is
delivery.

## Run 46529710946: the two failures are different animals, and one of them was never ours to lose

Both artifacts of that run are readable, which is the first run of this series where that sentence is true. They
say two different things, and neither of them is "the pane is slow".

**macOS, step 13.** The fixture's own report ends after the armed window is found and before any pane is examined,
with no thrown error — the process is alive and simply never returns. Reading the frozen core, that is expected:
`bundles/main.js` line 12 defines the listener installer (`const le=()=>{…app.on('render-process-gone',(e,t,n)=>…
oe('Render process is gone',Error(…))…}`) and line 46 calls it (`le(),process.umask(63)`), so 8.36.0 registers a
`render-process-gone` handler of its own before our layer runs. Its `oe()` path is
`console.error` → logger → `dialog.showMessageBoxSync(...)` → `app.exit(1)`, and a synchronous modal on the main
process thread is a hang in a headless runner: nobody is there to click 知道了. The fixture kills a guest renderer
on purpose, so every one of its five guests reached that handler.

The obvious fix — register ours first and stop propagation — does not work, and the reason is worth writing down
because it is the reason 1.7.x kept losing this fight: `EventEmitter.prototype.emit` copies the handler array
before it calls anything, so a sibling listener cannot be vetoed by `stopImmediatePropagation()`, by throwing, or by
returning. The only takeover that exists is at registration time, which is what 1.6.9 used (it edited `le` into one
ownership-aware handler inside the bundle). Since `bundles/` is frozen bytes now, `installCrashIsolation` performs
the same takeover from the outside: it captures the raw `on`, absorbs every listener already registered and every
listener registered afterwards into a private chain, calls `removeAllListeners('render-process-gone')`, and puts its
own dispatcher in through the captured `on`. An owned guest death is isolated and logged; anything else is delegated
to the absorbed chain verbatim, so Signal's own dialog and exit still happen for a crash we do not own. The counts
(`isolated/reported/absorbed/delegated`) and the `seam` field (`absorbed` = takeover succeeded, `direct` = the emitter
would not be wrapped, `none` = no `on()` to wrap at all) ride in the boot-info row, and
`scripts/wa-crash-isolation.test.cjs` drives the shipped function to prove each of them, including one test that
asserts the event object is never touched (`stopImmediatePropagation` is not what keeps the core out) and one that
feeds it a sealed emitter so the weak position is reported instead of assumed. The honesty entry for this seam changed
accordingly: unowned deaths now reach the core's real `oe`, so the old line claiming `reportFatal` stood in for it is
gone; what stays unproven is that the delegation reaches a screen, because the test drives the absorbed handler, not
Electron's dialog.

**Windows, step 12.** Pane 2 reads `frame={"painted":0,"stopped":true,…}` — the page runs script and answers in
314 ms, and Chromium composites nothing for it. That is the second of the three frame states, and it is not the same
fault as 46520964203's `frame="unreadable"`. The mechanism is in Chromium, not in our flag bookkeeping:
`views::View::SetVisible` returns immediately when the flag already matches, and a `WebContentsView` child window that
is *born* invisible is never given a surface, so `document.visibilityState` stays `"hidden"` for the rest of its life
and the ladder's three rungs — flag, resize, re-attach — each set a flag that already matched. Run 46494328177 is why
the answer is not "then never hide it": a hidden Windows child window whose hide never reached the HWND still covers
the visible pane. So the create path no longer hides at all. `syncVisibility` now distinguishes a pane that has been
on screen (`__haituoShownOnce`, hidden immediately as before) from one that has not, and the latter is **parked
off-screen but visible** by `parkWarmPane` for `PANE_WARM_MS` (4 s) before the real hide lands through
`view.__haituoWarmHide()`. Four new readout fields on the load line tell whether that policy is what a given run
needed: `bornVisible`, `warmMs`, `hiddenMs`, `shownOnce`, plus `born=warm|hidden` on each pane's witness row.

**Why the witness is now five lines instead of one.** The boot logger cuts a message at 912 characters — the giving-up
line of this run measured 912 — so a witness pasted into the sentence loses whichever panes fall off the end, which is
exactly how a five-account step ends up reporting two. The ladder now writes the verdict (with `frame=`), one
`witness:` state line, and one `witness row:` line per pane (`declared/widget/born/page/rect/overlap/repair`), and both
platform harnesses grab them into `stuckWitness` with a 32-line cap; `scripts/multi-harness-evidence.test.cjs` pins the
two blocks line-for-line identical and refuses a cap smaller than 24, and it now also asserts that every grab pattern
matches a sentence the product actually writes.

## The settings chain that was ported and never called

Same log, third finding: 72 `decryption failed for translation-settings.json` and 288 `refusing to overwrite`, all of
them the shared settings file, against 0 and 0 on macOS and 0 and 0 in 1.6.9's green run. The cause is not the store.
`haituo-protected-store.js` is a faithful port of 1.6.9's protected store, including the recovery that is supposed to
run once the app is ready — and in 1.7.5 nothing called it. Every encrypted read before ready parked its file in the
deferred set and returned the fallback, the write gate then refused every save because the real contents had never been
read back, and the deferred set just kept filling up for the whole session. A CI runner that gets a fresh
`--user-data-dir` per step has a fresh `Local State` key, so the shared ciphertext can never decrypt there and the
lockout is permanent: this is the 1.4.x "my settings disappeared / my settings never save" family, and the fix in
1.6.9 was not the store, it was the call.

`haituo-boot.js` now makes it, on `whenReady`, for both protected files, never awaited:
`{ file: settings.file, kind: "settings" }` and `{ file: settings.cacheFile, kind: "cache" }`, with
`owns: file => file !== settings.file || ownsSharedSettings` so the single-writer rule reaches recovery and not only
`persistNow`. `recover()` gained the two last-resort branches 1.6.9 carried, with its log and dialog wording kept
verbatim so his `main.log` reads the same across versions: a settings file that still cannot decrypt **on Windows** is
renamed to `.unreadable-<ts>`, kept, and the app starts on defaults with the 设置文件无法解密 dialog naming the
preserved file (off Windows it is left alone — a keychain prompt answered later is still a win); an undecryptable
translation cache is renamed to `.undecryptable-<ts>` on any platform and restarted silently. A bare path handed to
`recover()` gets no licence to rename anything, so the old behaviour is still what an unclassified caller sees. The
rename and the fresh hand-off each own their failure line: a process with no screen cannot make a successful quarantine
look like a failed recovery. `haituo-translate-engine.js` lost its dead `discardUnreadableTranslationCache` helper —
two owners of one rename is how the write gate ends up pointing at a path that no longer exists — and a test now scans
every app module to keep it that way. `scripts/startup-settings-deferred.test.cjs` drives all of it through the shipped
store: 18 tests, including that a save lands after the quarantine, that a child never touches the shared file, and that
boot's call site exists, is classified, is driven off ready, and is not awaited.

Local: `node --test scripts/*.test.cjs` → **601 tests, 601 pass, 0 fail**; `python scripts/check-signal-frozen.py` →
37 core files byte-identical to Signal 8.36.0. Nothing here is delivery: the two platform failures this section
describes are fixed in the layer and pinned in tests, and the numbers that will decide whether they are fixed in the
product come from the next dual-platform run.

## Run 46537550736: the crash seam came green, and it took the settings panel with it

Dispatched on b21add2. `integrate` passed in 66 s — 601 logic tests, the three CI-run `.dom.cjs` suites and the
frozen-core check, all on the pushed bytes. Then, per platform:

| step | macOS | Windows |
| --- | --- | --- |
| 10 frozen profile / startup | pass | pass |
| 11 five accounts, rapid switching | pass | **fail** (Selected child not usable) |
| 13 sandboxed WhatsApp webview | **pass** | skipped |
| 14 native settings + offline restart | **fail** | skipped |

Step 13 is the one that had been a 60-minute hang: taking over Signal's own `render-process-gone` listener instead of
adding a second modal made it answer in normal time. That closes the crash-isolation thread. What is left is two
failures that have nothing to do with each other except that both were invisible to every test I owned.

**macOS 14 was one crash, not six failed checks.** The page threw
`TypeError: select.children.forEach is not a function` out of `setSelected` ← `selectRow` ← `renderBody` ← `mount` ←
`toggleSettings`. `renderBody()` builds the 其他快捷键 drawer's children before appending it, so the throw cut the
section list off at its first `<select>`: `COLOR-INPUTS-VALID` saw `[]` because 聊天外观与颜色 was never built,
`DRAWERS-EXPAND-COLLAPSE` counted `1` instead of the stack, and `STALE-KEY-SAVE-REJECTED-WITHOUT-ERASING` failed
because the placeholder it submits came from a half form. The user got a truncated panel with nothing on screen
explaining it. `Array.prototype.forEach.call(select.querySelectorAll('option'), …)` is what a real `<select>` answers
with; `children` is an HTMLCollection and an HTMLCollection has no `forEach`.

The part worth sitting with: `scripts/settings-panel.test.cjs` had driven this exact module for weeks and stayed
green, because its fixture gives every node `this.children = []` — an array. The fixture was answering for the DOM
and lied. So the fixture was changed, not the assertions: page code now sees a collection with `length` and `item()`
and no array methods (`kids(node)` is for the suite's own bookkeeping). Verified by hand: reverting `setSelected` to
`select.children.forEach` turns 8 of those 32 tests red in 30 s locally, where before it took a 60-minute CI run on
a built app to find out. `scripts/context-menu.dom.cjs` also mounts the panel in real jsdom now — whole drawer stack,
valid colour inputs, exactly one `selected` option per select — because that file, `wa-rollback` and
`signal-attachments` are the only three jsdom suites the workflow runs, and I am not editing the workflow to add a
fourth. It also pins the second half in a real realm: with a door that answers `{ok:false, error}` (which is how
`haituo-renderer.js` reports a main-process refusal, deliberately, because every other injected caller reads that
shape), toggling a switch writes the refusal into the panel's status line and 保存设置 reads
`设置保存失败：已保存的密钥占位信息已过期…` — never `设置已保存`. That product half was already correct in `call()`; what was
wrong was my harness, which only watched for a throw and so could pass on the wrong half of the fact.
`scripts/native-attachments-check.cjs` now demands both: the refusal is visible **and** the stored key comes back
byte-identical.

**Windows 12 said the parking worked and the pane stayed unpainted.** Every witness row read `born:"warm"` — so
`parkWarmPane` did its job on b21add2 — and the selected pane still answered
`{"painted":0,"stopped":true,"visibility":"hidden","focus":false,"journal":["hidden@5706"]}` with `widget:"shown"`,
`repair:"flag > resize > re-attach(done)"` and `overlap:0`. Cause: `views::View::SetVisible` returns early when the
flag already matches, and a show that is not a state change is not a visibility notification. The rail asks for a pane
with `bridge.syncVisibility(next.id)` and **no reason**, so neither the create/focus/show/restore re-assert nor any
repair rung ever ran: I had fixed the birth and left the switch, and the parking itself had raised the flag that made
the switch a no-op. That is my own regression from b21add2, and the fix is in the same seam: `syncVisibility` now
reads `view.getVisible()` and, when a pane it is bringing on screen already holds the flag up, runs a real
hide/raise on it (`__haituoForcedShow` stamps which show was which; a pane already declared and already shown is
still never toggled, because that would be a flicker over what he is reading). `parkWarmPane` additionally asks the
parked pane once, mid-warm, what its own page sees, and logs it — that is the open question this run cannot answer:
if the next run prints `painted:0` for a pane parked off screen, then Chromium will not composite an off-screen child
window at all and parking has to move onto the rail rectangle behind the shown pane, which needs a z-order seam and a
stronger anti-cover witness. `paneWitness` carries `forced:1` when it fires (left `undefined` otherwise so the
five-account log line gains no characters).

Local after this batch: `node --test scripts/*.test.cjs` → **604 tests, 604 pass, 0 fail**;
`python scripts/check-signal-frozen.py` → 37 core files byte-identical to Signal 8.36.0; the other line's brand scan
stays 11/11. Neither platform failure is fixed until a green dual-platform run says so; nothing here is delivery.

## Run 46542309508: the new jsdom gate died on its own typo, and that killed the 保存设置 button with it

The run stopped inside `integrate` step 7 (`node --test` over the three jsdom suites), so no installer was ever
built. `port204/integrate-46542309508.log` has the two red lines, and they are not the same kind of fault:

1. `not ok 6` — `''[data-haituo-uninstall"]' is not a valid selector'`. My own harness bug: a stray quote in the
   marker list I added in `scripts/context-menu.dom.cjs`. The marker list is the test's whole idea of "the panel
   rendered", so a malformed entry makes the test about nothing. `MARKERS` is now grammar-checked in the static
   preflight (each entry must be a single balanced attribute selector, and the attribute must still be emitted by
   the panel), so the next typo names itself instead of arriving as a parse error from inside jsdom.
2. `not ok 7` — `TypeError: scope.querySelectorAll(...).filter is not a function`, thrown from `poolButtons` under
   `saveAll → collectVisible → pauseFlags → poolButtons`. That is shipped page code, and it is the same real-DOM
   fact that truncated the panel last run: a NodeList carries `length`, `item()` and `forEach`, and no `filter`.
   So on a built app the 保存设置 button has never worked on this line — the throw happens before a single field is
   collected. Fixed with `Array.prototype.slice.call(...)`; the commit that introduced it (8b02ff5) is mine, so this
   is our regression, not the publisher's.

Then the repair was checked, and the check found that `poolButtons` was the smaller of two faults on that path.
Driving the same collect through a DOM produced `translationPools: {primary: [], backup: []}` for a panel that
visibly held one primary row. `rowLists` parses each marker with `/^(\w+)-(\d+)-(\w+)$/` — and `panelScript()` is
one template literal, which eats a single backslash, so the page has always run `/^(w+)-(d+)-(w+)$/`: a regex that
matches no marker. Every pool, backup and screenshot row therefore collected as nothing, and a whole-form Save
wrote empty API lists over the ones on disk. Three escapes were affected, all in the page string:

| file line | written | page received | what that cost |
| --- | --- | --- | --- |
| `rowLists` marker parse | `(\w+)-(\d+)-(\w+)` | `(w+)-(d+)-(w+)` | 保存设置 emptied the translation pools, the backup pool, the screenshot pool and the AI profiles |
| `isPoolRow` guard | `-\d+-` | `-d+-` | the flat pass no longer recognised pool markers (harmless here: a hyphen already excludes them) |
| shortcut recorder | `/^F\d{1,2}$/` | `/^Fd{1,2}$/` | a bare F1–F12 was refused by a field whose own placeholder says F1–F24 work |

A fourth fault was sitting under that: `out[index][row[1] === 'profile' ? 'service' : row[1]]` keyed each row by the
marker's *first* group, so even with the regex repaired a pool row's four fields collapsed into one property called
`primary`. It now keys by the field name, which is what `provider`/`apiKey`/`endpoint`/`model` and the profile
rows' `service` all want.

What is pinned so this cannot come back quietly: `scripts/settings-panel.test.cjs` gained
`the panel hands the page the escapes it was written with` (it diffs the module's own text against
`panelScript()`'s output and names every swallowed escape; it also requires the three repaired regexes to be present
in the generated bytes verbatim) and
`a whole-form collect reads every pool field from its own input, and the pause flag from its button` (four fields,
four properties, and the pause flag read off the button while the panel's own config snapshot says live). Both were
proved by hand: reverting the one doubled escape turns both tests red with the messages above, and the collection
scan — `.querySelectorAll(...).<array method>` / `.children.<array method>` across 45 files in `src/app/js` — is now
a zero-hit gate in the same suite, with the shipped shapes as its positive control. The dom suite carries the same
pool case against jsdom, where the NodeList is real.

Local after this batch: **607 tests, 607 pass, 0 fail**; `python scripts/check-signal-frozen.py` → 37 core files
byte-identical to Signal 8.36.0; brand scan 11/11. The jsdom suites cannot run on this machine (no jsdom, and none
gets installed here), so items 1 and 2 above are verified only by the static grammar check, the repaired local
tests and the next CI run. No installer comes off a red run.

## Run 46545362437: the last red line named the queue, and the queue was the bug

Commit `689ba15` cleared three of the four things that were broken (the `MARKERS` typo, `poolButtons`, the
swallowed escapes) — tests 6, 8 and 9 went green remotely — and integrate step 7 came back with exactly one
failure, the same test as before but a different sentence:

```
not ok 7 - a refused save reads as a refusal in a real DOM, never as 设置已保存
  error: 'pressing 保存设置 against a refusing main process must not report success, it reported: 正在保存…'
  actual: '正在保存…'
```

`正在保存…` is the *transitional* status the button writes before it starts. The harness waits with
`flush: () => api.state.queue.catch(() => {})`, and `saveAll()` never touched `state.queue`: it called
`savePatch(collectVisible())` directly. So the wait resolved while the Save was still in flight and read the
button's own "working" text as its verdict.

That is not only a harness detail, and two things follow from the footer button living outside the queue that
every row switch uses:

| Fact | Consequence that ships |
| --- | --- |
| `savePatch()` stamps `__v = state.version`, the config the panel last read | a 保存设置 pressed after any row switch carried the version that write had already moved past, so the cross-window guard refused the whole form — one click, every field on screen lost |
| `state.queue` is the page's only "my writes are finished" handle | the button the user reads as final could not be waited on, logged, or gated by anything, in the product or in the tests |

Fix: the chain-building half of `enqueueSave()` became `queueRun()` (same conflict replay, which re-runs the
whole read-then-write), and `saveAll()` now runs its read → write → refresh → status sequence inside it, with a
trailing catch because the footer's `onClick` drops the promise and a rejected `state.queue` must not surface as
an unhandled rejection in the injected world. `state.queue` now settles only once 设置已保存 or 设置保存失败 has
landed on screen.

The second finding came from writing the local half of that gate. It asserted the stored value after a
whole-form Save and got `'' !== true`, because this suite's DOM mimic never reflected the `type` attribute — and
the panel collects with `node.type === 'checkbox' ? node.checked : node.value`, twice (`collectVisible()` and
`rowLists()`), never writing `.type` itself. In a real DOM the attribute reflects, so the shipped code is right and
the fixture was wrong; but it means the checkbox half of 保存设置 had never once been exercised locally. The
fixture reflects `type` now, and the new test asserts that reflection by name, so if it is ever dropped the
failure says "the fixture stopped behaving like a DOM" instead of pointing at a product bug that is not there.

Pinned, both halves, in `scripts/settings-panel.test.cjs` ('the footer Save queues, re-reads the config, and
cannot overtake a row switch'): the click replaces `state.queue`; the first call the Save makes is
`get-translation-config`; the write stamps the version it just read rather than the one it opened with; the
status after the awaited queue is never `正在保存…`; and a row switch already in flight keeps its own write ahead
of the whole-form write. `scripts/context-menu.dom.cjs` got the queue-identity assertion too, so a future red on
that line means the shipped ordering broke rather than the harness waiting for the wrong thing.

Self-proved, then restored: putting `saveAll` back off the queue reads
`pressing 保存设置 must hand the write to state.queue the way every row switch does, or nothing can tell when it
finished`; commenting out the `type` reflection reads
`the fixture must reflect the type attribute the way a DOM does, or the panel never reads .checked here and this
test stops proving anything`. No assertion was loosened, and only these two lines went red while each fault was
in place.

Local after this batch: **608 tests, 608 pass, 0 fail**; `python scripts/check-signal-frozen.py` → 37 core files
byte-identical to Signal 8.36.0; brand scan 11/11. The jsdom trio still cannot run on this machine, so the
real-DOM half is verified only by the next CI run. No installer comes off a red run.

## Run 46547422907: the parked pane never painted, because parking it off screen was the thing that stopped it painting

`689ba15 → 14cf126` cleared the settings panel. Integrate came back green end to end (608 logic tests plus the
three jsdom gates, `a pane standing on another rectangle is named as the cover, and a parked one is not` among
them) and macOS built clean. Windows failed one step, `Five simultaneous Windows Signal accounts and rapid
switching`, on one field:

```
MULTI_SIGNAL_SUMMARY … "fatal":"Error: Selected child not usable: {\"id\":\"signal-ci-multi-2\",
  \"failedFields\":[\"visibility\"], \"frame\":{\"painted\":0,\"stopped\":true,\"visibility\":\"hidden\",\"journal\":[\"hidden@9280\"]},
  \"childPages\":{\"rows\":6,\"background\":6},
  \"witness\":{\"paneCount\":5,\"panes\":[
    {\"id\":\"signal-ci-multi-1\",\"widget\":\"hidden\",\"bounds\":{\"x\":-784,\"y\":0,\"width\":784,\"height\":419},\"page\":\"background\",\"born\":\"warm\",\"overlap\":0},
    {\"id\":\"signal-ci-multi-2\",\"declared\":true,\"widget\":\"shown\",\"bounds\":{\"x\":0,\"y\":126,\"width\":784,\"height\":419},\"page\":\"background\",\"repair\":\"flag > resize > re-attach(done)\",\"born\":\"warm\",\"forced\":1},
    … multi-3/4/5 identical to multi-1 …], \"attachedViews\":\"unsupported\"}}"
```

Four accounts sat at `x=-784` and the account the rail had picked — on screen, full-size, `setVisible(true)`
acked, forced once, re-attached — reported `page:"background"` with `painted:0`. Read against the three runs
before it that had `born:"hidden"` (46502219856, 46512013351, 46529710946), the rule is now measured on both
sides: **Chromium does not composite a `WebContentsView` that is created while invisible, and it also does not
composite one that is drawn outside the content box.** `parkWarmPane` fixed the first half of that and the born
flag proved it — every pane in this run was born shown — and the second half, which was my replacement for the
first, turned out to be the same mistake in a different axis. `repair:"flag > resize > re-attach(done)"` is the
honest record of the code trying every in-process lever on a child window whose geometry is the reason it has no
frames: none of those levers can move the rectangle back on screen, because moving it back on screen is the whole
point of parking it.

The lever that was there the entire time is the child stack. `contentView.addChildView(view[, index])` puts a
pane under or over the others; a pane hidden *behind* the shown one keeps the rail rectangle, stays inside the
content box, and therefore keeps compositing frames — which is the condition `readPageFrameTruth` had already
been written to ask about. The 1.6.9 line attached newest-on-top, and run 46494328177 showed the cost of that
order (a hidden pane appended last stands on the reader); the fix is not append-always or index-0-always, it is
that the pane on screen is the pane on top, and the pane off screen is under it rather than beside it.

| Rule that ships | Seam |
| --- | --- |
| A new account joins at the bottom of the stack unless it is the one being shown | `Z?.contentView && (selectedAccount && id === selectedAccount.id ? addChildView(view) : addChildView(view, 0))` |
| Giving up the visible slot means going under the shown pane, keeping its rectangle; geometry is the fallback only when this build exposes no child stack to reorder | `stepAsidePane(view, id, log, stack)` → `__haituoAside = "stack"`, else `"offscreen"` |
| The account being put on screen is raised to the top before its flag goes up, once per transition and not per frame | `wasVisible \|\| stack(undefined)` in both the forced/re-assert path and the plain-show path |
| A parked pane's deferred hide only lands if its own page reported frames; a pane that never painted stays warm behind the rail rather than being hidden into the state we cannot recover from | `if (!(painted > 0)) { view.__haituoKeptWarm = true; … }` |
| A pane coming back onto the rail clears its aside mark, so it is not demoted again on the frame that showed it | `view.__haituoAside = undefined` when `visible` |

The boot line now says which lever moved a pane and whether it stayed warm:
`inprocess pane (X) parked behind the shown pane says of itself: {"painted":…}` and
`inprocess pane (X) stays parked behind the shown pane instead of hiding: its own page never reported a frame
(painted=0)`, and `paneWitness` reports `born:"behind"` for a pane parked inside the box. `attachedViews` is
still `"unsupported"` on Electron 44 — there is no public getter for child order, so the order is proven by the
calls the harness records rather than read back from the window.

Pinned in `scripts/pane-visibility.test.cjs` (30 → 34 tests), with the fixture itself under test: the fake
`contentView` is a real ordered array, and `the fake stack really moves a pane instead of copying it…` asserts
the recorded indices are `[undefined, undefined, undefined, 0]`, so a fixture that lost its move semantics fails
before any product assertion can pass for the wrong reason. The rest of the batch asserts the shipped rules:
attaching a second account leaves `children === [b, a]` with `__haituoAside === "stack"` and `parkCount` still
zero and the parked rectangle untouched at `{x:0,width:100}`; a pane that has been on screen gives up the slot
once, with `stackCalls` empty across `resize`/`maximize`/`drag`; both raise paths raise the shown pane above one
that drifted on top of it; `parkWarmPane` queues exactly one hide, does not reorder on a repeat park, and keeps
the flag up when the fed truth is `painted:0`; a build with no child stack (`stackable:false`) still gives up the
slot by geometry, `x:-784` with `__haituoAside === "offscreen"`; and the create site is read out of the shipped
text for the index-0 form, the `id === selectedAccount.id` split, and the absence of any `setVisible` at birth.

Self-proved, five faults, each restored after: preferring off-screen parking → 7 red; deleting the raise from the
plain-show path → 1 red; letting the deferred hide land without the frame proof → 1 red; appending every new pane
on top → 1 red; dropping the `view.__haituoAside \|\|` guard so the stack reorders every frame → 1 red. No
assertion was loosened or removed; seven tests that had pinned the off-screen truth were rewritten to pin the
stack truth, and one test (`x.stackCalls` per frame) got strictly stricter.

Local after this batch: **612 tests, 612 pass, 0 fail**; `python scripts/check-signal-frozen.py` → 37 core files
byte-identical to Signal 8.36.0; brand scan 11/11, no other product line anywhere we author. The jsdom trio
still runs only in CI. This is an experiment with a measured reason behind it, not a fix confirmed by a passing
mock: the next Windows run either reports `painted>0` for the parked panes and passes step 11, or it names the
next seam. No installer comes off a red run.

## Run 46552205155: the stack worked, the pane the rail picked painted, and my own frame gate buried it

`a83ab40` came back integrate green, macOS green, Windows red at the same step (`Five simultaneous Windows Signal
accounts and rapid switching`) with the same single field: `failedFields:["visibility"]`. The verification artifact
this time says something completely different from run 46547422907, and the first thing it says is that the design
was right:

```
witness row: signal-ci-multi-1 declared=false widget=hidden born=behind page=background rect=0,126,784,419 overlap=4
witness row: signal-ci-multi-2 declared=true  widget=shown  born=behind page=background rect=0,126,784,419 overlap=3 repair=flag > resize > re-attach(done)
witness row: signal-ci-multi-3 declared=false widget=shown  born=behind page=background rect=0,126,784,419 overlap=3
witness row: signal-ci-multi-4 declared=false widget=shown  born=behind page=background rect=0,126,784,419 overlap=3
witness row: signal-ci-multi-5 declared=false widget=shown  born=behind page=background rect=0,126,784,419 overlap=3
events: [{"id":"signal-ci-multi-1","stage":"initial","visibility":"visible","screenshotBytes":72013,…}]
fatal:  Error: Selected child not usable: {"id":"signal-ci-multi-2","waitedMs":6083,"failedFields":["visibility"],
        "frame":{"painted":0,"stopped":true,"visibility":"hidden","journal":["hidden@1713"]}}
```

Every pane is now `born=behind` on the rail rectangle — no off-screen geometry anywhere — and the pane that was
actually read, `signal-ci-multi-1`, was parked behind, hidden at its checkpoint, raised by the rail, and answered
`visibility:"visible"` with a real 72,013-byte screenshot. That retires the belief the whole parking design was
built on: **a pane that was hidden before it ever painted can be shown, provided it is raised above everything
else.** Runs 46502219856 through 46529710946 failed for a different reason than "born invisible is fatal".

The same run then explains why `multi-2` failed, and it is my gate, not the stack:

```
inprocess pane (signal-ci-multi-3) parked behind the shown pane says of itself: "unreadable"
inprocess pane (signal-ci-multi-3) stays parked behind the shown pane instead of hiding: its own page never reported a frame (painted=unknown)
inprocess pane (signal-ci-multi-3) parked behind the shown pane says of itself: {"painted":0,"stopped":true,"visibility":"hidden","journal":["hidden@968"]}
inprocess pane (signal-ci-multi-3) stays parked behind the shown pane instead of hiding: its own page never reported a frame (painted=0)
```

I had written `if (!(painted > 0)) return;` into the deferred hide, on the theory that a pane which never got a
surface must not be hidden. But `painted:0 / visibilityState:"hidden"` is exactly what a child window parked
*underneath* the account on screen has to report — being covered is the entire purpose of parking it there — so the
gate read success as failure, refused to hide panes three, four and five, and left three opaque full-rail windows
standing on the account the user had just switched to. `overlap=3` on `multi-2` is that fact, measured; `declared:false widget:shown`
on three panes is the state my code chose. The failure field is the same word the step has always reported, for the
same reason run 46494328177 reported it: the reader cannot paint under something opaque.

The fix is to stop letting a diagnostic decide behaviour. The checkpoint read stays — it is the only line that can
explain a future switch — and the hide lands unconditionally:

| Before (run 46552205155) | Now |
| --- | --- |
| `if (!(painted > 0)) { __haituoKeptWarm = true; return; }` | the page's answer is logged (`painted=0`, `painted=unreadable`) and never gates the hide |
| parked panes: `declared:false widget:shown`, standing on the reader | parked panes: `widget:hidden`, under the shown pane, rectangle intact |
| nothing in the witness said how many panes were visible at once | `visiblePanes` counts them, in the witness JSON and in the boot line, and the number has to be 1 |
| `keptWarm=` on the boot line, reporting a state that no longer exists | `warmTruth=painted/visibilityState` on the boot line, reporting what was measured |

Pinned in `scripts/pane-visibility.test.cjs` (34 → 35 tests): `parkWarmPane parks behind the shown pane, asks it
once, and hides it whatever it answered` now drives three checkpoint reads — `painted:4`, `painted:0`, and the
literal `"unreadable"` string that a pane whose document did not exist yet returns — and requires the hide to land
in all three, with the log line naming the number instead of an invented one. The new
`a five-account switch leaves exactly one pane holding the rail rectangle` builds the real run's shape (five
panes, every page reporting `noFrames` + `hidden`, two switches) and asserts the invariant the shipped build
violated: one visible pane, and it is the top of the child stack, and no pane's rectangle moved while doing it.
`scripts/child-pane-witness.test.cjs` pins `visiblePanes` at 2 for the covered pair and 1 for the parked one, so
the field cannot silently stop being computed; its slice guard moved from 3000 to 3100 bytes because the witness
really did grow by a field, and the comment now says the bound is headroom over the function, not a length limit.

Self-proved, three faults, restored byte-identical after each: putting the `painted>0` gate back → 2 red (the
checkpoint test and the five-account invariant); making the checkpoint never hide → 3 red; deleting
`visiblePanes` from the witness → 1 red. Nothing was relaxed to get these passes — the gate that caused the
failure is gone because the run measured it as the cause, and the invariant it broke is now asserted directly.

Local after this batch: **613 tests, 613 pass, 0 fail**; `python scripts/check-signal-frozen.py` → 37 core files
byte-identical to Signal 8.36.0; brand scan 11/11. The jsdom trio runs only in CI. What the next run has to show,
in its own words: `visiblePanes=1` in the witness, the parked panes' rows reading `widget=hidden`, and the picked
pane's `frame` carrying `painted>0` instead of `failedFields:["visibility"]`. If the picked pane is alone on the
rail and still reports zero frames, then the child stack is not the lever either and the next step is a real
`detach` (one attached view at a time), which is the only state this product has never measured. No installer comes
off a red run.

## Run 46555156798: integrate went red on a millisecond, and the pane measurement never happened

`72cb1e9` never reached a build. Integrate step 5 ran all 613 tests and lost exactly one:

```
not ok 562 - the fixture writes its verdict as it learns it, and keeps inside the launcher ceiling that killed it
  error: 'a clamped budget never falls under the floor that would fail a live renderer: 999ms'
# tests 613 / # pass 612 / # fail 1
```

`bounded()` in `src/app/js/haituo-wa-guest-fixture.js` clamps a too-small ask up to a floor —
`const budget = Math.max(1000, Math.min(ms, left()))` — and the test proved the clamp by measuring the wall clock
against that same 1000 with `>=`. `setTimeout` handed control back one millisecond before `Date.now()` crossed the
boundary on the runner, and a correct fixture failed. This is a bad assertion, not a bad product: the fact worth
pinning is the number the shipped code says it waited, which it writes into its own error sentence.

The test now reads that sentence (`a 20ms ask must become the floor, in the sentence the product itself writes`) and
asserts `budget === 1000`, keeping an elapsed bound only where a bound on elapsed time is the actual claim
(`waited >= 900` for "the wait really happened", `Date.now() - began < 4000` for "the race fires"). Proved both
ways: lowering the clamp to `Math.max(20, …)` in the fixture turns the test red on the new line with
`did not answer in 20ms`, and the suite is 18/18 with the shipped bytes. No other assertion in `scripts/` compares
a measured elapsed value against a timer boundary with `>=`, so this was the only instance of the class.

Nothing here touches the pane work, and because the builds were skipped, **run 46552205155's finding is still the
last measurement of it** — the `visiblePanes=1` state has not been exercised on a real Windows machine yet. The
next dispatch is that experiment. Local: 613 tests, 613 pass, 0 fail; frozen core 37 files byte-identical to Signal
8.36.0; brand scan 11/11.

## Run 46555720608: the parking landed, the raised pane painted, and then a backend went quiet without leaving a name

`feat/1.7.5-signal-8.36.0` at `e2f60de`. integrate green again (613 tests, the `999ms` case in the previous section
fixed), macOS green, Windows red at step 12 — but a *different* red, and the good half of it is measurable:

```
inprocess pane (signal-ci-multi-3) parked behind the shown pane hid at its checkpoint (page said painted=0, visibility=hidden)
inprocess pane (signal-ci-multi-4) parked behind the shown pane hid at its checkpoint (page said painted=0, visibility=hidden)
inprocess pane (signal-ci-multi-5) parked behind the shown pane hid at its checkpoint (page said painted=0, visibility=hidden)
inprocess pane (signal-ci-multi-2) parked behind the shown pane says of itself: {"painted":2,"stopped":true,"visibility":"visible",…}
inprocess pane (signal-ci-multi-2) visibility transition forced by the rail switch (the flag was already up)
```

Seven hides landed, none of them gated, and every parked pane answered the state a covered window is supposed to
have (`painted=0 / hidden`). The pane the rail then picked up — `signal-ci-multi-2`, parked behind, hidden at its
checkpoint — reported `visibility:"visible"` with frames on it. That is the design working: hide the ones that are
not wanted, raise the one that is, and the raised one paints.

The step did not get to the witness. After those lines the shell logged:

```
Error occurred in handler for 'haituo-child-invoke': Error: inprocess bridge timeout: sql-channel:read
    at Timeout._onTimeout (…\resources\app.asar\js\haituo-child-routes.js:2318:16)
layer: Embedded Signal graceful shutdown timed out (signal-ci-multi-2) after 20000ms; terminating backend
fatal: Error: Child profile did not initialize: signal-ci-multi-2
```

so `multi-signal-report.json` has `checks: []`, `events: []` beyond the first account, and `visiblePanes` never
printed. What the whole minute of waiting produced was one channel name. It did not say which account, whether that
account's embedded backend had died, gone quiet, or had never been sent to — and `sql-channel:read` is answered by a
separate OS process (`spawn(process.execPath, ["--caisheng-profile=…"])`, `stdio` inherited, `backgroundThrottling:
false` on the pane), so nothing in the pane layer can block its event loop. Comparing the same file from the previous
run makes that concrete: run 46552205155 has zero `bridge timeout` lines and all five backends exiting 140–602 ms
after their stop requests; this run has four exiting 131–167 ms and one that ignored both a read and a stop. One
process, wedged for the rest of its life.

Whether that is a runner stall or a deadlock in our bridge is exactly the question a 60-second wait should answer, and
the sentence refused to. So the readout is the fix here, not a retry:

- `inprocess bridge timeout: <channel> on <profile> after <ms>ms (pipe open — the backend never answered; N further
  request(s) from <profile> still unanswered)`. The pipe state is read when the timer fires, because *died while
  waiting* and *alive and silent* are different failures and only the second one is a deadlock worth chasing.
- An ask that `sendToChild` refuses no longer waits for a reply that can never arrive: `inprocess bridge: the ask for
  <channel> never reached <profile> (the process already exited with code N)`.
- The wait itself is unchanged at 60 s in the product. `ctx.bridgeReplyMs` exists so a test can drive the branch, and
  the first case asserts that leaving it absent keeps the shipped behavior.

Four cases in `scripts/startup-settings-sync.test.cjs` (23 in that file now, 617 in `node --test scripts/*.test.cjs`,
0 failing) run against the handler `installMain` registers and the same fake `ChildProcess` the launch tests use, and
they prove their own premise: the frame that goes out is `{type:"haituo-bridge-invoke", channel:"sql-channel:read",
requestId:"ipc-N"}`, and an answered ask resolves instead of timing out. Reverting each half turns the file red —
opaque sentence 2 fails, refusing-send-not-fatal 1, pipe-read-at-entry 1, leaked pending slot 1 — so the count in the
message is a measurement, not decoration. The frozen core is still 37 files byte-for-byte.

The pane question this branch exists to answer is still open: this run never reached `paneWitness`, so I do not yet
know whether the picked account sits alone on the rail with frames on it. The next run either says `visiblePanes=1`
and `frame.painted>0` on the picked pane, or names the account and pipe state that ate the minute. No installer comes
off a red run.

## Non-negotiables


1. Never edit `src/app/bundles/**`, `background.html`, `stylesheets/manifest.css`, or `src/app/package.json`'s
   `version`/`main`. The other identity fields in that file (`name`, `productName`, `desktopName`, `author`) are
   ours, and they decide which folder the accounts live in — see "Where a profile's data lives".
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
