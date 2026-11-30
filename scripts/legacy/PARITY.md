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

These four need only their preamble swapped from "read bundle, slice text, `vm.runInNewContext`" to
`require('../src/app/js/haituo-settings.js').create({ ... })` / `create({ fs, path, electron, log })` from
`haituo-protected-store.js`. Their assertions stay word-for-word.

## Pending the port of the feature they guard

| suite | behaviour that must come back, and where it goes |
| --- | --- |
| `translate-core`, `translation-validation` | `haituoTranslateWithMode`, `haituoRunProvider`, chunking, `finish_reason=length`, pool rotation and validation → `js/haituo-translate.js` behind bridge routes |
| `voice-endpoint`, `voice-capture-hook` | VOICE-01..05: HTTPS-or-loopback endpoint rule, `audio/transcriptions` path, capture hook memory bounds → bridge route + renderer hook |
| `attachment-ipc-scope`, `media-permission`, `signal-message-record-sql`, `preview-concurrency`, `screenshot`, `key-recovery`, `network`, `default-embedded-launch`, `web-loading-effect`, `inprocess-view-lifecycle`, `wa-attach-handler`, `wa-crash-isolation`, `wa-rollback`, `preload-completion` | the corresponding caisheng/webview/WhatsApp/attachment blocks from the splice, ported to `js/haituo-bridge.js` routes and the boot/renderer layers |
| `windows-staging` | replaced, not ported: it asserted the retired `prepare-windows.py` re-splice and that `package.json:version` carried the release number. The new version model (Signal's number stays, `haituoVersion` travels) is covered by `scripts/version-model.test.cjs` and by the `PACKAGED-VERSION` check in `scripts/capture-ui-electron.cjs`. |

## Retired build scripts

`patch-network.py`, `patch-startup.py`, `prepare-windows.py` rewrote bundle text at build time and are unused:
the official core already reports its own protocol version in the registration UA, and startup/network behaviour
is now reached through `js/haituo-boot.js`. `scripts/build.py` says so where they used to be called.
