# Legacy regression suites and why they are parked here

`resident165.yml` runs `node --test scripts/*.test.cjs`. Until the 8.36.0 upgrade that glob covered 57 suites,
and most of them did their work by reading `src/app/bundles/main.js` or `bundles/preload/main.js`, slicing out
the spliced Haituo region by marker text, and executing that slice in a `vm`. The upgrade made those bundles
publisher bytes again (`scripts/check-signal-frozen.py` proves it, 37 files), so the slices are gone and the
suites below no longer describe code that exists.

They are **parked, not deleted**. Every one of them pins a real failure mode that 1.7.3 shipped with, and the
file that used to be the source of truth is now `git show acba10a4:src/app/bundles/main.js` (kept locally as
`port204/tmpsyn/old-main.js`). Each suite returns to `scripts/` when the behaviour it guards is ported to the
injection layer and its assertions run against the real module instead of a bundle slice.

## Already ported — retarget the loader and move the file back

| suite | code that now holds the behaviour |
| --- | --- |
| `config-redaction.test.cjs` | `src/app/js/haituo-settings.js` → `redact()`, `unredact()` (STORE-03, P1-04, P1-05, P1-06) |
| `config-secret-save.test.cjs` | same module → `apply()` + `requireResolved()` |
| `protected-config.test.cjs` | `src/app/js/haituo-protected-store.js` → `read()`, `write()`, `recover()` (P0-02 write gate, round-trip-verified encryption, quarantine-never-delete) |
| `sqlkey-encrypt-fallback.test.cjs` | `haituo-protected-store.js` write path (P1-07: an `encryptString` throw must not abort startup) |
| `translate-core.test.cjs`, `translation-validation.test.cjs` | `src/app/js/haituo-translate-engine.js` (TEXT-01/02/03, ROUTE-01/02/03, POOL-04..07, CACHE-01) behind `src/app/js/haituo-translate-routes.js`; the vm/slice preamble became `require('../src/app/js/haituo-translate-engine.js')` and the splice's bundle-local bindings became mutable seams on that module's exports |
| `pool-save-panel` (was split out of `translation-pools-pause.test.cjs`) | PANEL-01 → `haituo-settings-panel.js` `poolPatch()`, PANEL-02 → `enqueueSave()`/`savePatch()`; both now run in `scripts/settings-panel.test.cjs` as real clicks on real pool rows (pause toggle, blurred model field, add-row button) instead of a preload slice, so the file itself is gone rather than moved back. `chatTranslationProvider:changed.primary[0]` is pinned by its replacement: a save whose head row is paused must name the second entry, and an all-paused pool must not rewrite the selection at all. The remaining pools tests never touched the splice and stayed in `scripts/translation-pools-pause.test.cjs`. |

These four need only their preamble swapped from "read bundle, slice text, `vm.runInNewContext`" to
`require('../src/app/js/haituo-settings.js').create({ ... })` / `create({ fs, path, electron, log })` from
`haituo-protected-store.js`. Their assertions stay word-for-word.

## Pending the port of the feature they guard

| suite | behaviour that must come back, and where it goes |
| --- | --- |
| `voice-endpoint`, `voice-capture-hook` | VOICE-01..05: HTTPS-or-loopback endpoint rule, `audio/transcriptions` path, capture hook memory bounds → bridge route + renderer hook |
| `attachment-ipc-scope`, `media-permission`, `signal-message-record-sql`, `preview-concurrency`, `screenshot`, `key-recovery`, `network`, `default-embedded-launch`, `web-loading-effect`, `inprocess-view-lifecycle`, `wa-attach-handler`, `wa-crash-isolation`, `wa-rollback`, `preload-completion` | the corresponding caisheng/webview/WhatsApp/attachment blocks from the splice, ported to `js/haituo-bridge.js` routes and the boot/renderer layers |
| `windows-staging` | replaced, not ported: it asserted the retired `prepare-windows.py` re-splice and that `package.json:version` carried the release number. The new version model (Signal's number stays, `haituoVersion` travels) is covered by `scripts/version-model.test.cjs` and by the `PACKAGED-VERSION` check in `scripts/capture-ui-electron.cjs`. |

## Parked during the 1.7.5 suite retargeting (this branch)

Each row below is a suite (or part of one) whose splice region has no injection-layer owner yet. The behaviour
stays pinned here so nobody ships the regression twice-removed; the named file is where the port must land, and
the suite moves back to `scripts/` when it can drive that module instead of `git show acba10a4:` bundle text.

| suite | behaviour pinned, why it cannot run, and the file the port must land in |
| --- | --- |
| `signal-composer-sync` | COMPOSER-01..03: the quick-pair composer sync (`haituoQuickPairRef`, `haituoQuickNormalized`) spliced into the Signal renderer bundle. `src/app/bundles/main.js` is publisher bytes again, and `grep -rn "haituoQuickPairRef\|haituoQuickNormalized" src/app/js/` returns nothing — the injected page source does not carry the behaviour yet. Port target: `src/app/js/haituo-renderer.js` (WhatsApp's equivalent already lives in `src/app/js/caisheng-webview-preload.js:659` as `haituoPairQuickComposer`). |
| `window-start-tray` | WIN-01: launching with `--start-in-tray` must not show the main window. The 1.6.9 gate is recovered verbatim from the retired splice: `haituoMainStartHidden = h && (HaituoWindowGuards.isBackgroundLaunch(process.argv) || u === n.ot.MinimizeToAndStartInSystemTray)`, read at two sites the splice itself added (`ready-to-show` and a delayed startup `show()`). Measured on this branch: `grep -n "ready-to-show\|\.show()" src/app/js/haituo-boot.js` is empty — the injection layer never shows the window, Signal's own core does, and `MinimizeToAndStartInSystemTray` is a core key (2 hits in the byte-frozen `bundles/main.js`), so the *setting* path already works without us. What is genuinely missing is the *login-item flag* path: nothing consults `--start-in-tray`, and no code registers it. Port target: `src/app/js/haituo-boot.js` (a gate on the core's window, not a new show call — adding one is how a hidden-and-unreachable shell ships). |
| `window-second-instance` | WIN-02: a second instance asks the first to add itself as a login item before showing. `haituo-window-guards.js:secondInstanceShouldShow` still has no caller, and `app.requestSingleInstanceLock` in 1.7.5 is wrapped only to let child profiles bail (`haituo-boot.js:167-178`), not to hand a launch argv to the first instance. Depends on the same login-item work as WIN-01/WIN-03, so it is parked with them rather than ported half. |
| `window-auto-launch` | WIN-03: `haituoDisableLegacyAutoLaunch` neutralised Signal's own login-item writes so Haituo owns the flag. `grep -rn "setLoginItemSettings" src/app/js/` is empty. This is the root of the other two rows: without owning the login item, Haituo cannot register `--start-in-tray`, and without that flag WIN-01/WIN-02 have nothing to read. Port target: `src/app/js/haituo-window-guards.js`, wired from `src/app/js/haituo-boot.js`. |

## Retired build scripts

`patch-network.py`, `patch-startup.py`, `prepare-windows.py` rewrote bundle text at build time and are unused:
the official core already reports its own protocol version in the registration UA, and startup/network behaviour
is now reached through `js/haituo-boot.js`. `scripts/build.py` says so where they used to be called.
