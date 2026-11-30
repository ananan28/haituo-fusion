# Bundle-anchored DOM suites, re-aimed at the 8.36.0 injection layer

`resident165.yml` runs exactly `node --test scripts/wa-rollback.dom.cjs scripts/signal-attachments.dom.cjs
scripts/context-menu.dom.cjs`, so those three paths have to keep working on the publisher bundle we now ship.
Two of them were anchored to 1.6.9-era mangled identifiers in `src/app/bundles/preload/main.js`. Measured against
the untouched 8.36.0 bundle (6 816 004 bytes) every one of those anchors is `-1`, so both files threw before a
single assertion could run:

| old anchor | measured offset in 8.36.0 | what it used to slice |
| --- | --- | --- |
| `source.indexOf('function EL({ariaLabel:')` | -1 | Signal's legacy context-menu component (`context-menu.dom.cjs`) |
| `source.indexOf('    var DL, XBt,')` | -1 | that component's dependency block — AL, DL, kL, XBt, OL, ZBt, YBt, $Bt, zD, eVt, e_, n |
| `bundle.indexOf('    function Ive({text:')` | -1 | the 1.6.9 **splice** component `CaishengMessageTranslation` (it never existed upstream) |
| `bundle.indexOf('    var w_, T_, Lve')` | -1 | its dependency declaration |
| `bundle.indexOf('    function E_(')` / `'    var D_, zve'` | -1 | vendor `MessageBody`, sliced for the long-message test |

Both suites now drive our own sources inside a jsdom document that mimics the 8.36.0 message DOM. That is the
point of the port: nothing left to re-anchor when the publisher renames its locals again.

## Old anchor -> new driving source

| old anchor | new driving source | tests that moved |
| --- | --- | --- |
| `'function EL({ariaLabel:'` … `'    var DL, XBt,'` | `src/app/js/haituo-context-menu.js` (`install()`), fed by a real `contextmenu` MouseEvent dispatched in a jsdom document, plus the string from `src/app/js/haituo-renderer.js` → `source('signal-main')` | right-click opens the menu on the owning window; the action label renders; clicking runs exactly one action; the menu closes |
| `'    function Ive({text:'` … `'    var w_, T_, Lve'` | `haituo-renderer.js` `source()` running in jsdom — `translate()` / `mount()` / `policy.refresh()` are the code that does this work now | auto attach, recycled row, quote, failed retry, pending job reuse, switch off/on, late result |
| `'    function E_('` … `'    var D_, zve'` (long message) | the same scan over `.module-message__text`: a collapsed body still carries its text in one element, so no vendor `MessageBody` is needed | long-message translation |
| `require('../src/app/js/haituo-signal-message-record.js')` | kept, and now exercised directly through `records.translate()` + `records.field`, alongside `createStore()` from `haituo-message-translations.js` (the shape `haituo-translate-routes.js` persists into) | durable record read-back, epoch invalidation |
| `.CaishengMessageTranslation` / `__result` / `__error`, `style.display` | `.haituo-signal-translation` — the class `haituo-renderer.js` emits and `src/app/stylesheets/haituo-layout.css:78` lays out | every mount/visibility assertion |

`scripts/wa-rollback.dom.cjs` was **not** rewritten: its two anchors live in our own
`src/app/js/caisheng-webview-preload.js` (`function haituoInstallMessageScanner(` at 97584,
`if (document.readyState === 'loading')` at 120263) and `scripts/wa-rollback-fixture.cjs` exists, so it still
tests what it always tested.

## Assertion counts (never lowered, never deleted)

| file | before | after | notes |
| --- | --- | --- | --- |
| `context-menu.dom.cjs` | 1 test, 4 assertions | 4 behavioural tests, 12 assertions + 1 static preflight test, 5 assertions (module load: 1) | the original four survive verbatim in meaning: popup targets the owner window, the action label exists, one action ran, the menu is gone |
| `signal-attachments.dom.cjs` | 11 tests, 24 assertions | 11 behavioural tests, 31 assertions + 1 static preflight test, 13 assertions (module load: 1) | each original test keeps its count or gains one; nothing was merged away |

## Behaviour gaps these suites exposed — three of four are now closed

These were measured against the frozen 8.36.0 bytes (`scripts/back-translation.test.cjs` preflight pins every
offset listed below, so a publisher rename fails a test instead of silently breaking a probe).

1. **Closed: group detection was dead.** `isGroupMessage()` used to probe only `.module-message__authorDisplayName`,
   `.module-message__modules__author-name` and `.module-message__container--group` — all three are -1 in the bytes we
   ship, so every message arrived with `group:false` and `groupBackTranslationEnabled` could not be enforced. The
   function now leads with the two markers 8.36.0 actually emits (`.module-message__author-avatar-container` at
   2055364, `.module-message__author` at 2037563) and keeps the old three as WhatsApp/child fallbacks. The memo in
   `remembered` also carries `isGroup` now, otherwise a row that only later shows its author line reused its old
   decision and slipped past the switch.
2. **Still open: outgoing bubbles are treated as incoming.** `translate()` only ever calls
   `policy.allows("incoming", isGroup)`; the 1.6.9 splice separated them with `.module-message--outgoing` (present
   in our bytes at 2071109) or `type==='outgoing'`. What *is* fixed: `backTranslationEnabled` and
   `groupBackTranslationEnabled` are now consulted in the page through `policy.allows("back", isGroup)` — the second
   clause of the original complaint — so 发送回译 off really stops the 回译 line.
3. **Closed: dead selector.** `.module-message-body__text` is no longer part of the primary comma-separated list; it
   is `TEXT_SELECTORS[1]`, a separate last-resort lookup tried only after the live list finds nothing, and the
   preflight asserts the literal stays absent from the shipped bundles.
4. **Closed: stale comment.** The panel block no longer claims the string "is appended here"; it states the real
   seam — `haituo-boot.js` concatenates `panelSource(ctx)` onto the same `executeJavaScript` payload — which is also
   the only path that writes it.
