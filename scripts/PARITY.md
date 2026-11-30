# Bundle-anchored DOM suites, re-aimed at the 8.36.0 injection layer

`resident165.yml` runs exactly `node --test scripts/wa-rollback.dom.cjs scripts/signal-attachments.dom.cjs
scripts/context-menu.dom.cjs`, so those three paths have to keep working on the publisher bundle we now ship.
Two of them were anchored to 1.6.9-era mangled identifiers in `src/app/bundles/preload/main.js`. Measured against
the untouched 8.36.0 bundle (6 920 533 bytes, hashed in `scripts/signal-upstream.json`) every one of those
anchors is `-1`, so both files threw before a
single assertion could run:

Offsets in this file are `fs.readFileSync(…,'utf8').indexOf(needle)` results, i.e. UTF-16 code units, not file
bytes: the same bundle is 6 920 533 bytes but 6 816 004 code units long, which is where this document's earlier
"6 816 004 bytes" came from. The distinction is what makes `scripts/back-translation.test.cjs` assert
`fs.statSync(bundlePath).size` separately from the offsets — a checkout that rewrites line endings moves the
code-unit positions while the byte count is still wrong in a different way, and both are gates.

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
| `.CaishengMessageTranslation` / `__result` / `__error`, `style.display` | two nodes, as 1.6.9 had them: `.haituo-signal-translation` carries the text directly under the row, and the sibling `.CaishengMessageTranslation` — 1.6.9's own class name, kept — carries 翻译 / 重新翻译 plus the two copy buttons and is stamped `data-haituo-message-id`. Both are laid out by `src/app/stylesheets/haituo-layout.css` | mount/visibility assertions here; the strip's labels, click payloads and failure sentence in `scripts/back-translation.test.cjs` |

`scripts/wa-rollback.dom.cjs` was **not** rewritten: its two anchors live in our own
`src/app/js/caisheng-webview-preload.js` (`function haituoInstallMessageScanner(` at 97584,
`if (document.readyState === 'loading')` at 120263) and `scripts/wa-rollback-fixture.cjs` exists, so it still
tests what it always tested.

## Assertion counts (never lowered, never deleted)

| file | before | after | notes |
| --- | --- | --- | --- |
| `context-menu.dom.cjs` | 1 test, 4 assertions | 4 behavioural tests, 12 assertions + 1 static preflight test, 5 assertions (module load: 1) | the original four survive verbatim in meaning: popup targets the owner window, the action label exists, one action ran, the menu is gone |
| `signal-attachments.dom.cjs` | 11 tests, 24 assertions | 11 behavioural tests, 31 assertions + 1 static preflight test, 13 assertions (module load: 1) | each original test keeps its count or gains one; nothing was merged away |

## Behaviour gaps these suites exposed — all four are now closed

These were measured against the frozen 8.36.0 bytes (`scripts/back-translation.test.cjs` preflight pins every
offset listed below, so a publisher rename fails a test instead of silently breaking a probe).

1. **Closed: group detection was dead.** `isGroupMessage()` used to probe only `.module-message__authorDisplayName`,
   `.module-message__modules__author-name` and `.module-message__container--group` — all three are -1 in the bytes we
   ship, so every message arrived with `group:false` and `groupBackTranslationEnabled` could not be enforced. The
   function now leads with the two markers 8.36.0 actually emits (`.module-message__author-avatar-container` at
   2055364, `.module-message__author` at 2037563) and keeps the old three as WhatsApp/child fallbacks. The memo in
   `remembered` also carries `isGroup` now, otherwise a row that only later shows its author line reused its old
   decision and slipped past the switch.
2. **Closed: outgoing bubbles were treated as incoming.** `translate()` used to call
   `policy.allows("incoming", isGroup)` for every row, so 发送回译 ruled nothing and a sent bubble was translated by
   the receiving switch. `isOutgoingMessage()` now probes both shapes 1.6.9 probed at old-preload.js:960350
   (`.module-message--outgoing` on the row itself, byte 2071109, and `.module-message__container--outgoing` inside
   it, 2068104), `policy.allows` carries the third branch, and the `remembered` memo carries `isOutgoing` beside
   `isGroup`. A refused row is taken down on the spot, because 1.6.9 recomputed `allowed()` per render and set
   `style.display` from it while a policy epoch only covers a switch actually moving. Two residuals, both from the
   injected world seeing DOM only: a *sent* bubble in a group carries no author marker, so `groupBackTranslationEnabled`
   can only ever hide received group rows here (1.6.9 asked `conversation.get('type')`); and the row gate now needs
   the class names, so a future rename fails the preflight instead of silently translating sent messages again.
3. **Closed: dead selector.** `.module-message-body__text` is no longer part of the primary comma-separated list; it
   is `TEXT_SELECTORS[1]`, a separate last-resort lookup tried only after the live list finds nothing, and the
   preflight asserts the literal stays absent from the shipped bundles.
4. **Closed: stale comment.** The panel block no longer claims the string "is appended here"; it states the real
   seam — `haituo-boot.js` concatenates `panelSource(ctx)` onto the same `executeJavaScript` payload — which is also
   the only path that writes it.

## Shape deviations the row gate made visible (kept, on purpose)

`old-main.js:1095805` prints 1.6.9's own checkboxes, which fixes what each switch was named:
`autoTranslateIncoming` = 接收回译, `backTranslationEnabled` = 发送回译, `groupBackTranslationEnabled` = 群组回译.
Reading the row code (`old-preload.js:960340`) against those names leaves two places where 1.7.5 keeps a different
shape rather than different behaviour, and both are asserted rather than hidden:

* A **received** row is a pair of requests here: the forward answer is mounted, then a second request over that
  answer replaces it with `回译：<text>`. 1.6.9's `Ive` made one request per row (`run()` at :962410 calls
  `records.translate` once) and rendered it plainly; its `回译：` string came from the composer status card
  (`window.__haituoShowSignalTranslation?.(\`回译：${back}\`)`, :9341600), whose node is still open in
  `port204/parity-169-audit.md`. The prefix and its `回译暂时不可用` failure line are kept because 接收回译 is the
  label the user reads; that card is what would replace them, not this.
* A **sent** row is one plain request, mounted without a prefix (`policy.allows("outgoing", isGroup)`), because
  chaining a second pass over words the user typed himself would put a request on the provider that 1.6.9 never
  made. `scripts/signal-attachments.dom.cjs` test 11 and `scripts/back-translation.test.cjs` tests 11-12 pin it.


## The door the page uses: preload ipc, not `haituo-bridge://`

Run 46394220306 was the first packaged run whose failure could be read instead of argued about. The injection layer
came up (`handler=true when=on-ready scheme=haituo-bridge routes=44`, `renderer layer injected (panel=yes,
workbench=yes, profile=signal-main)`) and the page still said, on screen:

```
海拓注入层未连上主程序：Failed to fetch
```

with 12 matching page errors behind it — `Connecting to 'haituo-bridge://boot-info/' violates the following Content
Security Policy directive: "connect-src 'self' https: wss: attachment: bundles: blob:". One cause, five failing
checks: the badge, `BRIDGE-BOOT-INFO-ROUNDTRIP`, and `launch/refresh/stop-signal-profile`, which is why
`childDatabases` reported `exists:false` and `CHILD-VIEW-BOOTSTRAP-AND-SQL` saw no embedded page at all.

The policy is a `<meta http-equiv>` in `src/app/background.html:16-28`. That file is in
`scripts/check-signal-frozen.py`'s `CHECKED_FILES` — hashed against `scripts/signal-upstream.json` **and** scanned
for the `haituo|caisheng` marker — so naming our scheme there would end the "core stays official" rule that makes
the next Signal upgrade a file copy. The route was therefore moved, not the policy:

| | 1.6.9 splice | 1.7.5 before this change | 1.7.5 now |
| --- | --- | --- | --- |
| where the page-side code ran | inside `bundles/preload/main.js` (node world) | `executeJavaScript` in the page world | same page world |
| how it reached main | `ipcRenderer`, invisible to CSP | `fetch('haituo-bridge:///…')` → refused | `window.haituoPageBridge.call` → `ipcRenderer.invoke('caisheng:bridge')` |
| who exposed it | the spliced preload | nobody | `src/app/js/haituo-page-preload.js` |

`haituo-page-preload.js` is an owned preload — never a publisher file — that chains `bundles/preload/wrapper.js`
so `window.SignalContext` keeps coming up, and it is installed in two places: `haituo-boot.js` replaces
`webPreferences.preload` for every window whose requested preload ends in `bundles/preload/wrapper.js` (a store
build's `tsx.preload.js` is left alone and the fact is printed, because for that window the bridge stays blocked),
and `haituo-child-routes.js` puts it on the embedded `WebContentsView` that previously had no preload at all.

Ordering inside the preload is load-bearing and is asserted by `scripts/page-preload.test.cjs`, not commented:
capture `ipcRenderer.invoke` → `wrapRenderer(ipcRenderer)` (in-process accounts only) → `require(wrapper.js)` →
publish. A preload binds ipc methods at load time (`ipc.invoke.bind(ipc)`), so a wrapper applied after
`wrapper.js` would be invisible to everything Signal already captured — which was the claim the earlier draft of
this file made, and the test now contradicts it.

What a packaged run prints back: `transport` (`ipc` or `protocol`) and `door` (`contextBridge`/`window`) on the
badge and in `INPROCESS_NATIVE_SUMMARY`, and `BRIDGE-BOOT-INFO-ROUNDTRIP` fails if any page error is a CSP
refusal of `haituo-bridge://` or if the page answered over the fallback instead of the door.
