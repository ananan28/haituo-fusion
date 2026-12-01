'use strict';
/*
Haituo's settings panel — the surface the 1.6.9 renderer splice used to build inside Signal's own React tree.

This is the last 1.6.9 capability that had no injection-layer home. Without it he cannot flip a translation
switch, change a provider or record a screenshot shortcut in 1.7.5, so its absence was a functional regression
rather than a cosmetic one. The panel mounts into Signal's rendered DOM from the injected page layer
(js/haituo-renderer.js) and reaches this process through the bridge, like every other ported domain:

  old preload splice (lines)          lands here
  -------------------------------     ----------------------------------------------------
  haituoGroupedSettings 21510-21534   render()/the drawer grouping + Save-last footer
  haituoPoolControls   21569-21593    poolDrawer()/entryFieldset() — primary, backup, screenshots
  haituoAdvanced…      21602-21611    advancedSection()/screenshotDrawer()
  haituoShortcutRecorder 21595-21600  shortcutRecorder()
  haituoCheckedConfigSet 21562        savePatch() -> set-translation-config
  haituoPoolSaveQueue  21561/21587    queueRun()/enqueueSave(): one save at a time, reapply on a version conflict
  window.SignalContext.caishengX      window.Haituo.call('caishengX') via haituo-bridge

Why a generated string instead of the React components: 1.7.5 ships Signal's bundles byte-identical, so there is
no splice site left inside their component tree. Everything here finds the UI from the outside.

Layout rule the product owner set (fix204): anything he must click sits inside the visible window. The panel is
anchored top-left (never to a right or bottom edge), its body scrolls, and every API section is a collapsed
`<details>` with a real `<summary>`, so a control is always reachable. The four translation switches stay at the
top-left on purpose, exactly where 1.6.9 put them.

Secrets: what this module renders is ctx.settings.redact()'d, so a stored key arrives as
`__HAITUO_REDACTED__:<dotted.path>`. A field the user does not retype bounces that sentinel back unchanged and
ctx.settings.unredact() resolves it here in the main process; plaintext never crosses into the page and never
appears in a log line.

Composition note (contract: reuse rather than duplicate): the *native* secondary settings window stays in
js/haituo-web-routes.js — its placement, raise ordering, `haituo-settings://` navigation and the three
show-settings-window channels are all still there. This module supplies the page body that window loads when it
is installed (`ctx.haituoSettingsPanel.body()`), and owns the panel inside Signal's own window. Nothing here
re-implements showSettingsWindow, nativeSettingsCss or the shortcut-recording channel: recording pauses the
global shortcuts through haituo-screenshot-routes.js's existing `shortcut-recording` route.

Three places where this panel deliberately does not copy 1.6.9 byte-for-byte, so each reads as a decision rather
than an oversight:

1. The AI-profiles rows are named `profile-<index>-<field>`. 1.6.9 named them `backup-<index>-<field>`
   (old-preload.js:916578, the `editProfile` block) while its `haituoPoolControls` used
   `name + '-' + index + '-' + key` for the real pools — so 1.6.9's profiles drawer and its backup pool emitted
   the *same* `data-haituo-setting` ids. That was survivable in React, where the rows never share a lookup, but
   this panel reads each list out of its own drawer by attribute name to rebuild the pools on Save, and two
   drawers answering to `backup-0-apiKey` is how one pool's edit lands on the other. The `backup-<n>-<field>`
   ids therefore belong to the backup pool only, and the 备用服务商/备用 API 密钥 wording 1.6.9 used for these
   rows survives as their `aria-label`.
2. Provider `<option>` labels follow the pool presets 1.6.9 used inside Signal's window
   ('Google 免密钥（非官方）', 'OpenAI', 'DeepSeek', …). 1.6.9 shipped two other wordings for the same lists —
   `输入翻译：Google 免密钥翻译（非官方，默认）` in the composer toolbar (old-preload.js:9342074) and
   `Google 免费翻译（默认）` on the native settings page (old-main.js:1096969). One generator cannot show three
   strings, so the pool wording wins everywhere; the values (`google-free`, `openai`, …) are identical in all
   three, which is what the saved config and the routes read.
3. `chatTranslationProvider` / `inputTranslationProvider` are two always-visible selects in the panel body,
   matching the native 1.6.9 page rather than the composer toolbar they also appeared in. `poolPatch()` may
   overwrite them when a pool row changes (see the pool tests in scripts/settings-panel.test.cjs), and that is
   the same precedence 1.6.9 had: the pool's first enabled entry is the active service.
*/

const REDACTION_SENTINEL = '__HAITUO_REDACTED__';

/* ------------------------------------------------------------------ the 1.6.9 label tables
 * Verbatim from old-preload.js:21570-21580 / 230764-230790 and old-main.js:29536-29560. Same providers, same
 * endpoints, same models: the free rows are what let a fresh install translate without any API key.
 */
const POOL_PRESETS = {
  'google-free': { label: 'Google 免密钥（非官方）', free: true, endpoint: 'https://translate.googleapis.com/translate_a/single', model: '' },
  'google-cloud': { label: 'Google Cloud 官方 API', endpoint: 'https://translation.googleapis.com/language/translate/v2', model: '' },
  openai: { label: 'OpenAI', endpoint: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
  deepseek: { label: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
  groq: { label: 'Groq', endpoint: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' },
  qwen: { label: 'Qwen（北京，可修改区域地址）', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  glm: { label: 'GLM / 智谱', endpoint: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.5' },
  openrouter: { label: 'OpenRouter', endpoint: 'https://openrouter.ai/api/v1', model: 'openrouter/auto' },
  deepl: { label: 'DeepL API', endpoint: 'https://api-free.deepl.com/v2/translate', model: '' },
  mymemory: { label: 'MyMemory 免费', free: true, endpoint: 'https://api.mymemory.translated.net/get', model: '' },
  custom: { label: '自定义兼容接口', endpoint: '', model: '' },
};
// kind === 'image' drops the text-only services and swaps in the vision models, as 1.6.9 did.
const IMAGE_EXCLUDED_PROVIDERS = ['groq', 'deepl', 'mymemory'];
const IMAGE_MODELS = { openai: 'gpt-4.1-mini', qwen: 'qwen-vl-plus', glm: 'glm-4.6v', openrouter: 'openai/gpt-4.1-mini' };
const MAX_POOL_ENTRIES = 12;
const MAX_PROFILE_ROWS = 11;

const INPUT_PROVIDER_OPTIONS = [
  ['google-free', 'Google 免密钥翻译（非官方，默认）'],
  ['groq', 'Groq AI'],
  ['openai', 'OpenAI'],
  ['qwen', 'Qwen / OpenAI 兼容'],
  ['glm', 'GLM / OpenAI 兼容'],
  ['deepseek', 'DeepSeek AI'],
  ['deepl', 'DeepL'],
  ['google-cloud', 'Google Cloud 官方翻译'],
  ['mymemory', 'MyMemory 免费翻译'],
];
const CHAT_PROVIDER_OPTIONS = [
  ['google-free', 'Google 免密钥翻译（非官方，默认）'],
  ['openai', 'OpenAI'],
  ['deepl', 'DeepL'],
  ['groq', 'Groq AI'],
  ['deepseek', 'DeepSeek'],
  ['google-cloud', 'Google Cloud'],
  ['mymemory', 'MyMemory 免费翻译'],
];
const VOICE_PROVIDER_OPTIONS = [
  ['groq', 'Groq Whisper'],
  ['openai', 'OpenAI Whisper'],
  ['keppl', 'Keppl Whisper'],
];
const TRANSLATE_SHORTCUT_OPTIONS = [
  ['triple-space', '连续三次空格'],
  ['alt-t', 'Alt + T'],
  ['ctrl-shift-t', 'Ctrl + Shift + T'],
  ['ctrl-alt-t', 'Ctrl + Alt + T'],
];
const REFRESH_SHORTCUT_OPTIONS = [
  ['ctrl-r', 'Ctrl + R'],
  ['f5', 'F5'],
  ['ctrl-shift-r', 'Ctrl + Shift + R'],
];
const MY_LANGUAGE_OPTIONS = [
  ['zh', '中文'], ['en', 'English'], ['fr', 'Français'], ['de', 'Deutsch'], ['es', 'Español'],
  ['ja', '日本語'], ['ko', '한국어'], ['th', 'ไทย'], ['vi', 'Tiếng Việt'], ['ru', 'Русский'],
  ['pt', 'Português'], ['ar', 'العربية'], ['id', 'Indonesia'], ['it', 'Italiano'],
];
const TARGET_LANGUAGE_OPTIONS = [
  ['zh-CN', '中文'], ['en', 'English'], ['ja', '日本語'], ['ko', '한국어'], ['es', 'Español'],
  ['fr', '法语 · Français'], ['de', '德语 · Deutsch'], ['it', '意大利语 · Italiano'],
  ['pt', '葡萄牙语 · Português'], ['ru', '俄语 · Русский'], ['ar', '阿拉伯语 · العربية'],
  ['th', '泰语 · ไทย'], ['vi', '越南语 · Tiếng Việt'], ['id', '印尼语 · Indonesia'],
  ['ms', '马来语 · Melayu'], ['hi', '印地语 · हिन्दी'], ['tr', '土耳其语 · Türkçe'],
  ['nl', '荷兰语 · Nederlands'], ['pl', '波兰语 · Polski'], ['uk', '乌克兰语 · Українська'],
];
const PROFILE_SERVICE_PRESETS = [
  ['openai', 'OpenAI / 兼容接口', 'https://api.openai.com/v1'],
  ['deepseek', 'DeepSeek', 'https://api.deepseek.com/v1'],
  ['groq', 'Groq', 'https://api.groq.com/openai/v1'],
  ['qwen', 'Qwen / 通义千问', ''],
  ['glm', 'GLM / 智谱', ''],
  ['openrouter', 'OpenRouter', ''],
  ['custom', '自定义 OpenAI 兼容接口', ''],
];
const SCREENSHOT_FALLBACKS = { screenshotShortcut: 'CommandOrControl+Alt+O', screenshotCopyShortcut: 'CommandOrControl+Alt+S' };

function providerOptions(kind) {
  return Object.keys(POOL_PRESETS).filter(provider => kind !== 'image' || !IMAGE_EXCLUDED_PROVIDERS.includes(provider));
}
function presetPayload(provider, kind) {
  const preset = POOL_PRESETS[provider] || POOL_PRESETS.custom;
  const payload = { endpoint: preset.endpoint || '', model: preset.model || '' };
  if (kind === 'image') {
    if (IMAGE_MODELS[provider]) payload.model = IMAGE_MODELS[provider];
    payload.vision = true;
  }
  return payload;
}
// haituoProviderConfigured (old-preload.js:21489): the （已配置）/（需配置） suffix on a provider option. Once a
// config carries pools the pool itself decides routing, which is why 1.6.9 answered true there.
function providerConfigured(cfg, provider) {
  const s = cfg || {};
  if (s.translationPools) return true;
  const has = value => typeof value === 'string' && !!value.trim();
  if (['google-free', 'mymemory', 'auto', 'smart-retranslate'].includes(provider)) return true;
  if (provider === 'google-cloud') return has(s.googleCloudApiKey);
  if (provider === 'groq') return has(s.groqApiKey);
  if (provider === 'deepl') return has(s.deepLApiKey);
  if (provider === 'libre') return has(s.libreEndpoint);
  if (provider === 'keppl') return has(s.kepplApiKey) && has(s.kepplEndpoint);
  if (provider === 'deepseek') return has(s.deepseekApiKey) || has(s.deepseekApiKeys) || has(s.apiKey);
  if (provider === 'openai') return has(s.apiKey) || (Array.isArray(s.openaiApiProfiles) && s.openaiApiProfiles.some(p => p && has(p.apiKey)));
  return has(s.apiKey);
}
function providerOptionLabel(cfg, provider, label) {
  return providerConfigured(cfg, provider) ? `${label}（已配置）` : `${label}（需配置）`;
}

/* ------------------------------------------------------------------------- the page script
 * Plain function declarations only, ES5-ish DOM work: this string runs inside Signal's page, where there is no
 * require(), no ipcRenderer and no guarantee about which bundler built the host document.
 */
function panelScript() {
  return `(function () {
  var SENTINEL = ${JSON.stringify(REDACTION_SENTINEL)};
  var PRESETS = ${JSON.stringify(POOL_PRESETS)};
  var IMAGE_EXCLUDED = ${JSON.stringify(IMAGE_EXCLUDED_PROVIDERS)};
  var IMAGE_MODELS = ${JSON.stringify(IMAGE_MODELS)};
  var MAX_POOL = ${MAX_POOL_ENTRIES};
  var MAX_PROFILES = ${MAX_PROFILE_ROWS};
  var INPUT_OPTIONS = ${JSON.stringify(INPUT_PROVIDER_OPTIONS)};
  var CHAT_OPTIONS = ${JSON.stringify(CHAT_PROVIDER_OPTIONS)};
  var VOICE_OPTIONS = ${JSON.stringify(VOICE_PROVIDER_OPTIONS)};
  var TRANSLATE_SHORTCUT_OPTIONS = ${JSON.stringify(TRANSLATE_SHORTCUT_OPTIONS)};
  var REFRESH_SHORTCUT_OPTIONS = ${JSON.stringify(REFRESH_SHORTCUT_OPTIONS)};
  var MY_LANGUAGE_OPTIONS = ${JSON.stringify(MY_LANGUAGE_OPTIONS)};
  var TARGET_LANGUAGE_OPTIONS = ${JSON.stringify(TARGET_LANGUAGE_OPTIONS)};
  var SERVICE_PRESETS = ${JSON.stringify(PROFILE_SERVICE_PRESETS)};
  var SHOT_DEFAULTS = ${JSON.stringify(SCREENSHOT_FALLBACKS)};
  var UNINSTALL_NOTE = '彻底卸载会清除本机海拓全部账号、聊天记录、登录、密钥、设置、缓存及历史海拓程序。覆盖升级保留数据。';
  // The row markers a pool list owns: primary/backup/screenshots are the three haituoPoolControls drawers, and
  // every one of their rows is named <pool>-<index>-<field>.
  var POOL_NAMES = ['primary', 'backup', 'screenshots'];
  var POOL_ROW_FIELDS = ['provider', 'apiKey', 'endpoint', 'model'];
  var POOL_NOTES = {
    primary: '聊天、输入与 AI 重译共用此池：首次翻译从主接口 1 开始，重复 AI 重译依次使用下一条主接口并循环；未填写密钥或已暂停的条目立即跳过，一条成功即停止；主池全部失败才调用备用池；全部暂停时自动使用 Google 免费翻译。',
    backup: '只在主池接口全部失败后临时调用；下一条新消息或重译仍优先主池，已暂停的条目自动跳过。',
    screenshots: '可选择 Google 本地识字模式或支持图片的 AI；按顺序重试与切换。'
  };
  var STYLE_ID = 'haituo-settings-panel-style';
  // Anchored top-left and capped to the viewport, body scrollable, footer inside the panel: no clickable thing
  // hangs off a screen edge, and a collapsed drawer is reachable from its summary alone.
  var CSS = '#haituo-settings-panel{position:fixed;left:12px;top:58px;z-index:2147483646;width:min(430px,calc(100vw - 24px));'
    + 'max-height:calc(100vh - 76px);display:flex;flex-direction:column;font:14px "Microsoft YaHei UI",sans-serif;'
    + 'background:#1b160d;color:#ffe4a3;border:1px solid #765116;border-radius:12px;box-shadow:0 18px 45px rgba(0,0,0,.55)}'
    + '#haituo-settings-panel[hidden]{display:none}'
    + '#haituo-settings-panel .psTitle{flex:0 0 auto;display:flex;align-items:center;padding:10px 12px;font-weight:800;font-size:15px}'
    + '#haituo-settings-panel .psTitle button{margin-left:auto;width:30px;height:30px;border:1px solid #765116;border-radius:8px;background:#241d10;color:#ffe4a3;cursor:pointer}'
    + '#haituo-settings-panel .psScroll{flex:1 1 auto;min-height:0;overflow:auto;padding:0 12px 12px;overscroll-behavior:contain}'
    + '#haituo-settings-panel .psSwitches{display:flex;flex-direction:column;gap:6px;padding:8px 0}'
    + '#haituo-settings-panel label{display:flex;align-items:center;gap:8px;margin:6px 0}'
    + '#haituo-settings-panel .row{display:flex;align-items:center;gap:8px;margin:8px 0}'
    + '#haituo-settings-panel .row>span:first-child{min-width:112px}'
    + '#haituo-settings-panel .col{display:flex;flex-direction:column;align-items:stretch;gap:6px;margin:10px 0}'
    + '#haituo-settings-panel input,#haituo-settings-panel select{min-height:32px;border-radius:7px;padding:5px 8px;'
    + 'background:#241d10;color:#ffe4a3;border:1px solid #765116;box-sizing:border-box;max-width:100%}'
    + '#haituo-settings-panel details{border:1px solid #765116;border-radius:9px;padding:7px 9px;margin:9px 0;background:#171309}'
    + '#haituo-settings-panel summary{cursor:pointer;font-weight:700}'
    + '#haituo-settings-panel small,#haituo-settings-panel .muted{display:block;color:#cbb887;font-size:12px;line-height:1.5;margin:5px 0}'
    + '#haituo-settings-panel fieldset{border:1px solid #6b5620;border-radius:8px;padding:8px;margin:8px 0}'
    + '#haituo-settings-panel legend{padding:0 4px;font-weight:700}'
    + '#haituo-settings-panel button{min-height:36px;min-width:200px;white-space:nowrap;border-radius:8px;border:1px solid #765116;'
    + 'background:#241d10;color:#ffe4a3;padding:0 12px;cursor:pointer;margin:4px 0}'
    + '#haituo-settings-panel button.primary{background:#306de1;border-color:#306de1;color:#fff;font-weight:900}'
    + '#haituo-settings-panel .psFooter{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:9px 12px;border-top:1px solid #765116}'
    + '#haituo-settings-panel .psStatus{flex:1 1 auto;min-width:0;font-size:12px;color:#cbb887}'
    + '#haituo-settings-panel[data-paused="true"]{pointer-events:none;opacity:.6}';

  var state = { cfg: {}, version: 0, release: '', protocol: '', platform: 'win32', root: null, scroll: null, footer: null, status: null, queue: Promise.resolve(), open: false };

  function call(name, payload) {
    if (!window.Haituo || typeof window.Haituo.call !== 'function') return Promise.reject(new Error('海拓注入层尚未就绪'));
    return window.Haituo.call(name, payload === undefined ? null : payload).then(function (result) {
      // A route that answers with no body at all (an acknowledgement channel) means 'done', not 'no': a caller
      // that forwards its own result must never hand an undefined/null on to the page as if it were a value.
      if (result === undefined || result === null) result = { ok: true };
      // A route that answers {ok:true, ...} carries its failure inside the same object; anything else (a bare
      // {ok:false} from a refused write, or an error string) is surfaced so the status line can show why.
      if (result && result.ok === false) throw new Error(String(result.error || name + ' 保存失败'));
      if (result && result.error) throw new Error(String(result.error));
      return result;
    });
  }
  // An acknowledgement route's answer normalises to a boolean for callers that report success onward.
  function callOk(result) { return !(result && result.ok === false); }
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      if (key === 'text') node.textContent = attrs[key];
      // A value handed to a form control is its live property, not only its default-value attribute: every
      // blur/collect comparison in this panel reads node.value back, so the reflection has to happen here.
      else if (key === 'value') { node.setAttribute('value', String(attrs[key])); node.value = String(attrs[key]); }
      // A data-* attribute is also a dataset property in a real DOM, and every recorder/pause lookup reads
      // node.dataset.* back, so the reflection has to happen for those too.
      else if (/^data-[a-z0-9-]+$/u.test(key)) node.setAttribute(key, String(attrs[key]));
      else if (key === 'onClick') node.addEventListener('click', attrs[key]);
      else if (key === 'onChange') node.addEventListener('change', attrs[key]);
      else if (key === 'onBlur') node.addEventListener('blur', attrs[key]);
      else if (key === 'onFocus') node.addEventListener('focus', attrs[key]);
      else if (key === 'onInput') node.addEventListener('input', attrs[key]);
      else if (key === 'onKeyDown') node.addEventListener('keydown', attrs[key]);
      else if (attrs[key] !== undefined && attrs[key] !== null && attrs[key] !== false) node.setAttribute(key, String(attrs[key]));
    });
    (children || []).forEach(function (child) { if (child) node.appendChild(child); });
    return node;
  }
  // A <details> only reports its open state through the property; an 'open' attribute is never written back when
  // the user clicks a summary, and this DOM (and every assertion about a collapsed drawer) reads hasAttribute.
  // So the initial state is set as the attribute here — every drawer starts collapsed, per fix204.
  function details(attrs, children) {
    var node = el('details', attrs, children);
    // A collapsed <details> must not carry the open attribute at all: writing open="false" is what a real DOM
    // renders as *open*, and this panel's whole layout rule (fix204) is that every drawer starts collapsed.
    node.removeAttribute('open');
    node.open = false;
    return node;
  }
  function option(value, label) { return el('option', { value: value, text: label }); }
  // A select's live selection is its value property, which a real DOM reflects from the matching option's
  // selectedness — never from an attribute. Setting only node.value would leave every re-render (refresh()
  // rebuilds the tree after each save) answering '' for a select whose stored row has no matching option, and
  // collectVisible() would then write that empty string over the provider the user did not touch. So the option
  // carries the flag here, exactly as React's value prop compiles to, and the property follows.
  function setSelected(select, value) {
    var matched = false;
    // A <select>'s children property is an HTMLCollection, and an HTMLCollection has no forEach — in a real DOM,
    // and in jsdom, and in Chrome. Run 46537550736 is the first time this panel met a DOM that told the truth: the
    // throw cut renderBody() off at the first select row, so every drawer below it was never built, the colour
    // inputs the product check counts came back [] and the user got a half panel with no error on screen. The
    // options are asked for as a query (a NodeList, which does carry forEach) and iterated through Array.prototype
    // so a collection without array methods still works.
    var children = typeof select.querySelectorAll === 'function' ? select.querySelectorAll('option') : select.children;
    Array.prototype.forEach.call(children || [], function (child) {
      var hit = child.getAttribute('value') === String(value);
      if (hit) matched = true;
      if (hit) child.setAttribute('selected', 'selected'); else child.removeAttribute('selected');
    });
    // An unmatched value means the config holds a provider this list never renders (a retired preset). Blank
    // the selection instead of leaving the browser's first option looking chosen — that is what 1.6.9's React
    // controlled select did, and a stale visible choice is how a Save writes back a provider nobody picked.
    select.value = matched ? String(value) : '';
  }
  // A row edit commits through the row's own closure, so a re-render may replace its node at any moment. The
  // live node is looked up by name at every event for exactly that reason — and the same lookup is what lets a
  // recorder keep its state across the refresh() its own save triggers, as long as the field stays on screen.
  function fieldNode(settingKey) {
    return state.root && state.root.querySelector('[data-haituo-setting="' + settingKey + '"]');
  }
  // A field's own attributes are the only state a re-render carries over. refresh() rebuilds every row after
  // each save, so a recording flag kept on the closure node or in a side map would be orphaned mid-recording:
  // the next keydown would land on a fresh node that says 'false' and recordKey() would drop it on the floor.
  function markRecording(node, on) {
    if (!node) return;
    if (on) node.setAttribute('data-haituo-recording', 'true'); else node.removeAttribute('data-haituo-recording');
    if (node.dataset) node.dataset.recording = on ? 'true' : 'false';
  }
  function isRecording(node) {
    return !!node && node.getAttribute('data-haituo-recording') === 'true';
  }
  // A recording is a property of the *setting*, not of the node that happened to be on screen when it started:
  // refresh() rebuilds every row after each save, so the box startRecording() armed is detached seconds later and
  // its fresh data-haituo-recording says 'false'. The attribute does survive the re-render — renderBody() carries
  // it onto the replacement (see carryRecording) — which is what lets a second keydown or a blur still find it.
  // A detached node can never be the one: trusting it would post a second release from a field that released.
  function recordingField(settingKey, fallback) {
    var liveNode = fieldNode(settingKey);
    if (liveNode && liveNode.isConnected && isRecording(liveNode)) return liveNode;
    if (fallback && fallback.isConnected && isRecording(fallback)) return fallback;
    return null;
  }
  function labelled(labelText, control) { return el('label', { class: 'row' }, [el('span', { text: labelText }), control]); }
  function strong(text) { return el('strong', { text: text }); }
  function note(text) { return el('small', { text: text }); }
  function copy(target, key, value) { var out = {}; Object.keys(target || {}).forEach(function (k) { out[k] = target[k]; }); out[key] = value; return out; }
  function clone(value) { return JSON.parse(JSON.stringify(value === undefined ? null : value)); }
  function setStatus(message) { if (state.status) state.status.textContent = String(message || ''); }
  // get-translation-config answers { ok: true, config: … } (the shape haituo-translate-routes.js and this module
  // both push), but a page that already holds the bare object is tolerated too. Every read goes through here so
  // one route envelope change cannot blank the panel.
  function cfgValue(result) { return result && result.config && typeof result.config === 'object' ? result.config : result; }
  function cfg() { return state.cfg || {}; }
  function poolPresets(poolName) {
    var pools = cfg().translationPools || {};
    if (poolName === 'screenshots') return Array.isArray(cfg().screenshotApiPool) ? cfg().screenshotApiPool : [];
    return Array.isArray(pools[poolName]) ? pools[poolName] : [];
  }
  function providerOptionsFor(kind) {
    return Object.keys(PRESETS).filter(function (provider) { return kind !== 'image' || IMAGE_EXCLUDED.indexOf(provider) === -1; });
  }
  function presetPayloadFor(provider, kind) {
    var preset = PRESETS[provider] || PRESETS.custom;
    var payload = { endpoint: preset.endpoint || '', model: preset.model || '' };
    if (kind === 'image') {
      if (IMAGE_MODELS[provider]) payload.model = IMAGE_MODELS[provider];
      payload.vision = true;
    }
    return payload;
  }
  function configured(cfg, provider) {
    var s = cfg || {};
    if (s.translationPools) return true;
    var has = function (value) { return typeof value === 'string' && !!value.trim(); };
    if (['google-free', 'mymemory', 'auto', 'smart-retranslate'].indexOf(provider) >= 0) return true;
    if (provider === 'google-cloud') return has(s.googleCloudApiKey);
    if (provider === 'groq') return has(s.groqApiKey);
    if (provider === 'deepl') return has(s.deepLApiKey);
    if (provider === 'libre') return has(s.libreEndpoint);
    if (provider === 'keppl') return has(s.kepplApiKey) && has(s.kepplEndpoint);
    if (provider === 'deepseek') return has(s.deepseekApiKey) || has(s.deepseekApiKeys) || has(s.apiKey);
    if (provider === 'openai') return has(s.apiKey) || (Array.isArray(s.openaiApiProfiles) && s.openaiApiProfiles.some(function (p) { return p && has(p.apiKey); }));
    return has(s.apiKey);
  }
  function providerOptionLabel(cfg, provider, label) {
    return configured(cfg, provider) ? label + '（已配置）' : label + '（需配置）';
  }
  /* --------------------------------------------------------------------- generic controls */
  function checkRow(labelText, setting, checked, onChange) {
    var box = el('input', { type: 'checkbox', 'data-haituo-setting': setting, 'aria-label': labelText });
    box.checked = !!checked;
    box.addEventListener('change', function () { onChange(box.checked); });
    return el('label', { class: 'check' }, [box, el('span', { text: labelText })]);
  }
  function switchRow(labelText, setting, checked) {
    return checkRow(labelText, setting, checked, function (value) { commit(setting, value); });
  }
  function selectRow(labelText, setting, pairs, value, withSuffix) {
    var select = el('select', { 'data-haituo-setting': setting, 'aria-label': labelText });
    pairs.forEach(function (pair) { select.appendChild(option(pair[0], withSuffix ? providerOptionLabel(cfg(), pair[0], pair[1]) : pair[1])); });
    setSelected(select, value);
    select.addEventListener('change', function () { commit(setting, select.value); });
    return labelled(labelText, select);
  }
  function secretRow(labelText, setting) {
    var input = el('input', { type: 'password', 'data-haituo-setting': setting, 'aria-label': labelText, placeholder: '仅保存在本机', value: cfg()[setting] || '' });
    input.addEventListener('focus', function () { if (String(input.value).indexOf(SENTINEL) === 0) input.select(); });
    input.addEventListener('blur', function () { if (input.value !== (cfg()[setting] || '')) commit(setting, input.value); });
    return el('label', { class: 'col' }, [el('span', { text: labelText }), input]);
  }
  function textRow(labelText, setting, placeholder) {
    var input = el('input', { type: 'text', 'data-haituo-setting': setting, 'aria-label': labelText, placeholder: placeholder || '', value: cfg()[setting] || '' });
    input.addEventListener('blur', function () { if (input.value !== (cfg()[setting] || '')) commit(setting, input.value); });
    return el('label', { class: 'col' }, [el('span', { text: labelText }), input]);
  }
  function colorRow(labelText, setting, value) {
    var input = el('input', { type: 'color', 'data-haituo-setting': setting, 'aria-label': labelText, value: value });
    input.addEventListener('input', function () { preview(copy({}, setting, input.value)); });
    input.addEventListener('change', function () { commit(setting, input.value); });
    return labelled(labelText, input);
  }
  /* ------------------------------------------------------------------- shortcut recorder
   * The field is readOnly for its whole life: while it holds focus the global screenshot shortcuts are released
   * through the screenshot domain's shortcut-recording route, so Ctrl+Alt+S being typed cannot fire a capture.
   */
  // A recorded accelerator must never be re-derived from an unrelated control that happens to carry the same
  // setting name (the native body has one too), so the stored value is read from the config, then the field.
  function shortcutValue(settingKey, fallback) {
    var stored = cfg()[settingKey];
    if (typeof stored === 'string' && stored) return stored;
    var node = state.root && state.root.querySelector('[data-haituo-setting="' + settingKey + '"]');
    if (node && node.value) return node.value;
    return fallback || '';
  }
  // A real browser moves document.activeElement *before* it dispatches the focus event, so inside onFocus the box
  // already answers as the active element. The recorder's guard compares against activeElement, which means a page
  // that never reflects focus back (a bare injected realm, or an input inside a collapsed container) would refuse
  // to start recording — leaving the global screenshot shortcuts unpaused while the user types Ctrl+Alt+O into the
  // box, exactly the bug the pause exists to prevent. So the node the focus event actually landed on counts as
  // active: it is by definition the only node that can receive the keydown this handler is arming. The guard still
  // rejects a field that has lost focus to something else and a field that left the document.
  function focusTarget(event) { return event && (event.currentTarget || event.target); }
  function isActiveField(node, event) {
    if (!node) return false;
    if (document.activeElement === node) return true;
    var landed = focusTarget(event);
    return !!landed && (landed === node || node.getAttribute('data-haituo-setting') === landed.getAttribute('data-haituo-setting'));
  }
  function shortcutRecorder(settingKey, labelText, fallback) {
    // The recorder lives for the whole life of the panel: a re-render (refresh() rebuilds every row after each
    // save) must not drop the recording state or hand a second keydown listener to the same field. The node is
    // looked up by its setting name at every event, so it always answers against the live tree.
    var input = el('input', {
      type: 'text', readOnly: 'readonly', 'data-haituo-setting': settingKey, 'aria-label': labelText,
      value: shortcutValue(settingKey, fallback), placeholder: SHOT_DEFAULTS[settingKey] || '',
      style: 'width:100%;box-sizing:border-box;cursor:pointer'
    });
    markRecording(input, false);
    var live = function () { return fieldNode(settingKey) || input; };
    // The previous accelerator is read when recording starts, not when the row was built: a save from another
    // window must not make Escape restore a stale value. original stays in scope for the same reason it is
    // re-read at every use — recordKey's failure paths need it after an await.
    var original = function () { return shortcutValue(settingKey, fallback); };
    // One focus listener, exactly one 'shortcut-recording: true' per focus: 1.6.9's haituoShortcutRecorder posts
    // caishengShortcutRecording(true) once in onFocus (old-preload.js, the recorder's own handler), and
    // haituo-screenshot-routes.js treats every payload as a state change, so a second registration would send the
    // pause twice for one click and — because the recorder re-enters startRecording — twice per re-render too.
    input.addEventListener('focus', function (event) { revealField(input); startRecording(live(), original(), event); });
    // A release only ever goes on the wire for a field that is actually recording: an unarmed box (the sibling
    // shortcut's closure, or one a re-render already finished with) must not post anything at all, because the
    // screenshot domain takes any payload it receives as a state change.
    var armed = function () { return recordingField(settingKey, live()); };
    input.addEventListener('keydown', function (event) { recordKey(event, armed() || live(), settingKey, original()); });
    input.addEventListener('blur', function () { var node = armed(); if (node) releaseRecording(node, original()); });
    return el('label', { class: 'col' }, [el('span', { text: labelText + '（点击后按组合键）' }), input]);
  }
  // A drawer holds a collapsed subtree in this DOM, and a real browser cannot focus a control inside one. So the
  // recorder's own summary opens the drawer before anything else: 1.6.9 kept these fields in an always-visible
  // group, and here a field that stays collapsed can neither be focused by hand nor have its recording survive
  // the refresh() that follows a save (a detached node fails the guard above and cancels the recording).
  function revealField(node) {
    for (var up = node && node.parentNode; up && up !== state.root; up = up.parentNode) {
      if (up.tagName === 'details') up.open = true;
    }
  }
  function startRecording(input, original, event) {
    call('shortcut-recording', true).then(function () {
      // 1.6.9 (old-preload.js:919326-920900, haituoShortcutRecorder's onFocus) refused to record on a detached
      // node or when the field had lost focus, and released the global keys instead — recording on a box that
      // cannot receive the keydown would leave the screenshot shortcuts paused for the full 30 s safety timeout
      // with nothing ever typed. A drawer the user reached by hand is opened by revealField() above, so an
      // unopened drawer still counts as off screen.
      // The node the focus event landed on is the one holding the caret, and a re-render may have replaced it
      // under the same setting name; either way the guard below compares the live tree's node.
      var liveNode = fieldNode(input.getAttribute('data-haituo-setting')) || input;
      if (document.activeElement && document.activeElement !== liveNode
        && document.activeElement.getAttribute && document.activeElement.getAttribute('data-haituo-setting') === input.getAttribute('data-haituo-setting')) {
        liveNode = document.activeElement;
      }
      if (!liveNode.isConnected || !isActiveField(liveNode, event)) return releaseRecording(liveNode, original);
      markRecording(liveNode, true);
      // The field is read-only for its whole life: a typed key must never land as text in it.
      liveNode.readOnly = true;
      liveNode.value = '';
      liveNode.placeholder = '请按组合键，例如 Ctrl + Alt + O；Esc 取消';
      setStatus('请按下组合键…');
    }).catch(function (error) { alert(String(error.message || error)); });
  }
  function finishRecording(input, original) {
    // The release must go over the wire whatever bookkeeping state the node handed in carries: a re-render
    // (refresh() rebuilds every row after each save) replaces the box, and its fresh data-haituo-recording says
    // 'false' even though a recording is running on the live copy. Skipping the call there would leave
    // haituo-screenshot-routes.js holding shortcutPaused for its whole 30 s safety timeout — screenshot keys dead
    // until the timer fires. Callers resolve the *recording* node first (see recordingField), so this stays the
    // single place that decides what goes on the wire, and it always posts a boolean false.
    if (!input) return Promise.resolve(false);
    markRecording(input, false);
    input.readOnly = true;
    // The release is a boolean, never the route's acknowledgement object: haituo-screenshot-routes.js reads
    // setShortcutRecording(payload) straight off the wire (payload === true means 'paused'), so forwarding
    // { ok: true } here would leave the global screenshot shortcuts paused for the whole 30 s safety timeout
    // after a recording finished.
    return call('shortcut-recording', false).catch(function () {}).then(function () {
      if (!input.value) input.value = original;
      input.placeholder = SHOT_DEFAULTS[input.getAttribute('data-haituo-setting')] || '';
      return true;
    });
  }
  // A guard path that never started recording must not put anything on the wire: the domain would read a bare
  // release from a field that never paused the keys. So the early-out stays inside finishRecording's own guard
  // and only releaseRecording decides whether the caller's answer is a boolean.
  function releaseRecording(input, original) {
    if (!isRecording(input)) return Promise.resolve(true);
    return finishRecording(input, original).then(callOk);
  }
  function recordKey(event, input, settingKey, previous) {
    // A recorder must answer for the node it is attached to. The panel's own keydown handler runs on every field
    // built by shortcutRecorder() — a re-render (refresh() after each save) leaves the old box in the tree with its
    // listeners — so without this guard a keystroke in the screenshot-recording field also drove the copy field's
    // closure, and that one was never armed: it released with a null payload over the wire and left the global
    // keys paused. currentTarget is the node the listener belongs to, exactly as 1.6.9 read it.
    var self = event && (event.currentTarget || event.target);
    if (self && self !== input && self.getAttribute && self.getAttribute('data-haituo-setting') !== settingKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (!isRecording(input)) return;
    // previous is the accelerator on file when recording began; shortcutValue() re-reads it live so a save
    // from another window cannot make Escape or a rejected key restore a stale combination.
    var original = function () { return shortcutValue(settingKey, previous); };
    if (event.key === 'Escape') {
      input.value = original();
      finishRecording(input, original());
      input.blur();
      return;
    }
    if (['Control', 'Meta', 'Alt', 'Shift'].indexOf(event.key) >= 0 || event.repeat) return;
    var key = event.key;
    if (key === ' ') key = 'Space';
    else if (key === '+') key = 'Plus';
    else if (key === '-') key = 'Minus';
    else if (key.length === 1) key = key.toUpperCase();
    else key = ({ ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Delete: 'Delete', Backspace: 'Backspace', Enter: 'Return', Tab: 'Tab' })[key] || key;
    var mods = [];
    if (event.metaKey) mods.push(state.platform === 'darwin' ? 'Command' : 'Super');
    if (event.ctrlKey) mods.push('Control');
    if (event.altKey) mods.push('Alt');
    if (event.shiftKey) mods.push('Shift');
    // Two backslashes here, not one: this body ships as a template literal, and a literal eats a single one — the
    // page received the digit class with its escape gone, which matches no function key at all, so a bare F5 was
    // refused by a field whose own placeholder promises F1–F24 work.
    if (!event.ctrlKey && !event.altKey && !event.metaKey && !/^F\\d{1,2}$/.test(key)) {
      input.placeholder = '需要 Ctrl、Command、Alt 组合键，或 F1–F24';
      return;
    }
    var accelerator = mods.concat(key).join('+');
    pausePanel(true);
    // Only the recorded key goes over the wire: a full-form collect() while the field is empty would save the
    // blank recorder box as the new accelerator. The queue re-reads the config before the patch, so the value
    // on file when recording began is still what a rejection can restore.
    enqueueSave(function () { return copy({}, settingKey, accelerator); }).then(function () {
      // refresh() has just rebuilt this row around the saved value, so every follow-up works on the live node.
      var shown = fieldNode(settingKey) || input;
      shown.value = accelerator;
      return finishRecording(shown, previous);
    }).then(function () {
      pausePanel(false);
      (fieldNode(settingKey) || input).blur();
      setStatus('快捷键已保存：' + accelerator);
    }).catch(function (error) {
      var shown = fieldNode(settingKey) || input;
      shown.value = original();
      pausePanel(false);
      finishRecording(shown, original());
      shown.blur();
      alert(String(error.message || error));
    });
  }
  /* ------------------------------------------------------------------------ API pool rows */
  function poolTitle(name) { return name === 'primary' ? '主翻译' : name === 'backup' ? '备用翻译' : '截图翻译接口'; }  function entriesOf(poolName) {
    return poolPresets(poolName);
  }
  function providerSelect(poolName, index, entry, kind) {
    var select = el('select', { 'aria-label': poolTitle(poolName) + '服务商', 'data-haituo-setting': poolName + '-' + index + '-provider' });
    providerOptionsFor(kind).forEach(function (provider) { select.appendChild(option(provider, PRESETS[provider].label)); });
    setSelected(select, PRESETS[entry.provider] ? entry.provider : 'custom');
    select.addEventListener('change', function () { editEntry(poolName, index, { provider: select.value, apiKey: '' }, presetPayloadFor(select.value, kind)); });
    return labelled('翻译服务', select);
  }
  function poolField(poolName, index, entry, key, labelText, type) {
    var current = entry[key] || '';
    var input = el('input', { type: type, 'data-haituo-setting': poolName + '-' + index + '-' + key, 'aria-label': poolTitle(poolName) + labelText, placeholder: labelText, value: current });
    input.addEventListener('focus', function () { if (String(input.value).indexOf(SENTINEL) === 0) input.select(); });
    input.addEventListener('blur', function () { if (input.value !== current) editEntry(poolName, index, copy({}, key, input.value)); });
    return el('label', { class: 'col' }, [el('span', { text: poolTitle(poolName) + labelText }), input]);
  }
  function entryFieldset(poolName, index, entry, kind) {
    var preset = PRESETS[entry.provider] || PRESETS.custom;
    var paused = entry.enabled === false;
    var children = [
      el('legend', { text: poolTitle(poolName) + ' ' + (index + 1) + (paused ? '（已暂停）' : '') }),
      providerSelect(poolName, index, entry, kind)
    ];
    if (preset.free) children.push(note('免密钥，无需填写 API；网络或服务限流时可能不可用。'));
    else {
      children.push(poolField(poolName, index, entry, 'apiKey', ' API 密钥', 'password'));
      children.push(poolField(poolName, index, entry, 'endpoint', ' API 地址', 'text'));
      if (preset.model || entry.provider === 'custom') children.push(poolField(poolName, index, entry, 'model', ' 模型', 'text'));
    }
    children.push(el('button', {
      type: 'button', 'data-haituo-pool-toggle': paused ? 'resume' : 'pause',
      onClick: function () { editEntry(poolName, index, { enabled: paused }); },
      text: paused ? '恢复此模型' : '暂停此模型'
    }));
    children.push(el('button', { type: 'button', onClick: function () { removeEntry(poolName, index); }, text: '删除此配置' }));
    var box = el('fieldset', {}, children);
    if (paused) box.style.opacity = '.55';
    return box;
  }
  function poolDrawer(poolName, kind) {
    var rows = entriesOf(poolName);
    var title = poolTitle(poolName);
    // primary rides in the API group, backup keeps its own marker, screenshots theirs: those attributes are how
    // the layout assertions find the drawers, and they are the 1.6.9 names. None of them is opened here — a
    // drawer starts collapsed and the user reaches it by its summary.
    // A drawer's identity comes from the marker that names it, and each drawer answers to exactly one: 1.6.9
    // (old-preload.js:21589) put data-haituo-pool on all three pool drawers and only then added the group
    // marker — primary also carried data-haituo-settings-group='api', backup also carried
    // data-haituo-api-drawer, screenshots also carried data-haituo-shot-api-drawer. Dropping the second
    // attribute is what made the 'api' drawer unfindable; keeping both is also what makes a subtree-scoped row
    // lookup possible here (see collectVisible). None of them is opened here — a drawer starts collapsed and the
    // user reaches it by its summary.
    var attrs = { 'data-haituo-pool': poolName };
    if (poolName === 'primary') attrs['data-haituo-settings-group'] = 'api';
    else if (poolName === 'backup') attrs['data-haituo-api-drawer'] = 'true';
    else attrs['data-haituo-shot-api-drawer'] = 'true';
    var children = [el('summary', { text: title + '（' + rows.length + ' 条）' }), note(POOL_NOTES[poolName])];
    rows.forEach(function (entry, index) { children.push(entryFieldset(poolName, index, entry, kind)); });
    if (kind === 'image') {
      children.push(el('button', {
        type: 'button', disabled: rows.length >= MAX_POOL ? 'disabled' : null,
        onClick: function () { addScreenshotFreeRoute(); },
        text: '＋ 添加免费 Google 截图翻译（无需 API）'
      }));
    }
    children.push(el('button', {
      type: 'button', 'data-haituo-add-pool': poolName, disabled: rows.length >= MAX_POOL ? 'disabled' : null,
      onClick: function () { addPoolEntry(poolName, kind); },
      text: '＋ 添加' + title + ' API'
    }));
    return details(attrs, children);
  }
  function chatPoolsSection() {
    return el('section', { 'data-haituo-chat-pools': 'true' }, [
      strong('翻译 API 池（聊天 / 输入 / AI 重译共用）'),
      poolDrawer('primary', 'text'),
      poolDrawer('backup', 'text')
    ]);
  }
  function profileRow(profile, index) {
    var children = [el('legend', { text: '备用接口 ' + (index + 1) })];
    // 1.6.9 (old-preload.js:21593) built the generic AI profile rows with data-haituo-setting =
    // Every field in this drawer is named profile-<n>-<field>, the same prefix its service select already
    // uses. The name has to stay out of the pools' namespace: 'backup-<n>-apiKey' belongs to the backup pool
    // row that haituoPoolControls writes for cfg.translationPools.backup, and in 1.6.9 the two lived in
    // separate React subtrees so a shared spelling was invisible. This panel is plain DOM, so a duplicate
    // name makes a document-wide lookup answer the profiles row and render a sentinel that points at
    // openaiApiProfiles while the user believes they are looking at their backup pool key — the wrong dotted
    // path would then be what unredact() resolves on save. The two lists are patched separately, from their
    // own subtrees and through row closures, so the attribute is pure identity here.
    var service = el('select', { 'aria-label': '备用服务商', 'data-haituo-setting': 'profile-' + index + '-service' });
    SERVICE_PRESETS.forEach(function (tuple) { service.appendChild(option(tuple[0], tuple[1])); });
    setSelected(service, profile.service || 'custom');
    service.addEventListener('change', function () {
      var chosen = SERVICE_PRESETS.filter(function (tuple) { return tuple[0] === service.value; })[0] || SERVICE_PRESETS[SERVICE_PRESETS.length - 1];
      editProfile(index, { service: service.value, endpoint: chosen[2] || profile.endpoint || '' });
    });
    children.push(el('label', { class: 'col' }, [el('span', { text: '服务商 / 接口类型' }), service]));
    [['apiKey', '备用 API 密钥', 'password'], ['endpoint', '备用 API 地址', 'text'], ['model', '备用模型名称', 'text']].forEach(function (triple) {
      var current = profile[triple[0]] || '';
      var input = el('input', { type: triple[2], 'data-haituo-setting': 'profile-' + index + '-' + triple[0], 'aria-label': triple[1], placeholder: triple[1], value: current });
      input.addEventListener('focus', function () { if (String(input.value).indexOf(SENTINEL) === 0) input.select(); });
      input.addEventListener('blur', function () { if (input.value !== current) editProfile(index, copy({}, triple[0], input.value)); });
      children.push(el('label', { class: 'col' }, [el('span', { text: triple[1] }), input]));
    });
    var vision = el('input', { type: 'checkbox', 'aria-label': '支持图片' });
    vision.checked = profile.vision === true;
    vision.addEventListener('change', function () { editProfile(index, { vision: vision.checked }); });
    children.push(el('label', { class: 'check' }, [vision, el('span', { text: '支持图片，供截图翻译调度' })]));
    children.push(el('button', { type: 'button', onClick: function () { removeProfile(index); }, text: '删除此接口' }));
    return el('fieldset', {}, children);
  }
  function profilesDrawer() {
    var rows = Array.isArray(cfg().openaiApiProfiles) ? cfg().openaiApiProfiles : [];
    // 1.6.9's own markup for this block (old-main.js:1098513, the details#multiApiDrawer in the settings
    // page) is summary → rows → add button → muted note, with the summary text word for word. The note used to
    // sit above the rows here and the row count rode in the summary, which is the pool drawers' convention, not
    // this one's.
    var children = [el('summary', { text: '通用 AI 接口调度 · 点击展开逐条填写' })];
    rows.forEach(function (profile, index) { children.push(profileRow(profile, index)); });
    children.push(el('button', {
      type: 'button', 'data-haituo-add-profile': 'true', disabled: rows.length >= MAX_PROFILES ? 'disabled' : null,
      onClick: function () { addProfile(); }, text: '＋ 添加 AI 接口'
    }));
    children.push(note('支持 OpenAI、DeepSeek、Qwen、GLM 等 OpenAI 兼容接口，每条独立填写地址、密钥和模型。当前接口失败重试一次，再切下一条。'));
    return details({ 'data-haituo-profiles-drawer': 'true' }, children);
  }
  /* -------------------------------------------------------------------- the section stack */
  function screenshotDrawer() {
    return details({ 'data-haituo-shot-drawer': 'true' }, [
      el('summary', { text: '截图翻译与全局快捷键' }),
      switchRow('启用全局截图翻译', 'screenshotEnabled', cfg().screenshotEnabled === true),
      shortcutRecorder('screenshotShortcut', '截图翻译快捷键', SHOT_DEFAULTS.screenshotShortcut),
      switchRow('启用全局截图（不翻译）', 'screenshotCopyEnabled', cfg().screenshotCopyEnabled === true),
      shortcutRecorder('screenshotCopyShortcut', '全局截图快捷键', SHOT_DEFAULTS.screenshotCopyShortcut),
      el('button', { type: 'button', onClick: function () { startScreenshot('capture'); }, text: '全屏截图（可框选、编辑并复制）' }),
      note('两种全局快捷键默认关闭，分别勾选后生效。可截取其他软件或桌面；Mac 首次使用需允许屏幕录制。'),
      note('免费截图翻译：未配置接口时使用本地识字＋Google 免密钥翻译；也可在下方选择付费 API。'),
      poolDrawer('screenshots', 'image'),
      el('button', { type: 'button', onClick: function () { startScreenshot('translate'); }, text: '立即截图翻译' })
    ]);
  }
  function voiceDrawer() {
    var provider = cfg().voiceTranscriptionProvider || 'groq';
    var children = [
      el('summary', { text: '音转文与 Groq 接口配置' }),
      selectRow('语音转文字服务', 'voiceTranscriptionProvider', VOICE_OPTIONS, provider, true)
    ];
    if (provider === 'openai') {
      children.push(secretRow('OpenAI 音转文 API Key', 'openaiVoiceApiKey'));
      children.push(textRow('OpenAI 音转文 API 地址', 'openaiVoiceEndpoint', 'https://api.openai.com/v1'));
      children.push(textRow('OpenAI 音转文模型', 'openaiVoiceModel', 'gpt-4o-mini-transcribe（兼容服务可填 whisper-1）'));
      children.push(note('音转文使用以上地址、密钥和语音模型。修改后保存；留空模型时自动尝试 mini-transcribe 和 whisper-1。'));
    }
    if (provider === 'groq') children.push(secretRow('Groq API Key', 'groqApiKey'));
    if (provider === 'keppl') children.push(secretRow('Keppl API Key', 'kepplApiKey'));
    return details({ 'data-haituo-settings-group': 'voice' }, children);
  }
  function uninstallDrawer() {
    return details({ 'data-haituo-uninstall': 'true' }, [
      el('summary', { text: '数据与卸载' }),
      note(UNINSTALL_NOTE),
      el('button', { type: 'button', onClick: function () { call('uninstall').catch(function (error) { alert(String(error.message || error)); }); }, text: '彻底卸载海拓（删除全部本地数据）' })
    ]);
  }
  // 1.6.9 order inside the collapsed advanced block, taken from haituoGroupedSettings (old-preload.js, the
  // configured node): section[haituoPoolControls(text), shot, drawer('voice'), uninstall] — the shared chat
  // pools first, then the screenshot drawer, then voice, then uninstall. The grouping wrapper *moves* the text
  // pools ahead of the shot drawer even though haituoAdvancedSettingsControls builds the shot drawer first, and
  // that order is load-bearing here: a pool row's pause button is the first
  // [data-haituo-pool-toggle] in document order only while primary/backup come first, which is what the pool
  // save path and every "the entry I paused is the one I clicked" assertion depend on.
  // Every one of them starts collapsed and opens from its summary.
  function advancedSection() {
    return el('section', { 'data-haituo-advanced-settings': 'true' }, [
      chatPoolsSection(),
      screenshotDrawer(),
      voiceDrawer(),
      uninstallDrawer()
    ]);
  }
  // 1.6.9 rendered this group as details.HaituoSettingsGroup[data-haituo-settings-group=appearance] titled
  // 聊天外观与颜色 (old-preload.js, haituoGroupedSettings' drawer()), collapsed like the others. It was a plain
  // div here, which made it the one block that always ate vertical space in a panel already limited to
  // calc(100vh - 76px).
  function appearanceGroup() {
    var config = cfg();
    return details({ class: 'HaituoSettingsGroup', 'data-haituo-settings-group': 'appearance' }, [
      el('summary', { text: '聊天外观与颜色' }),
      selectRow('我的语言（WhatsApp 入站 / 回译）', 'myLanguage', MY_LANGUAGE_OPTIONS, config.myLanguage || 'zh'),
      selectRow('发送目标语言', 'targetLanguage', TARGET_LANGUAGE_OPTIONS, config.targetLanguage || 'en'),
      textRow('顶部徽标文字', 'brandBadgeText', 'SVIP（可自定义或留空隐藏）'),
      colorRow('我的气泡颜色', 'outgoingBubbleColor', config.outgoingBubbleColor || '#2c6bed'),
      colorRow('对方气泡颜色', 'incomingBubbleColor', config.incomingBubbleLinked !== false ? (config.outgoingBubbleColor || '#2c6bed') : (config.incomingBubbleColor || '#e6dfcf')),
      colorRow('聊天文字颜色', 'chatTextColor', config.chatTextColor || '#111827')
    ]);
  }
  function statusBlock() {
    var names = { 'free-ai-natural': 'AI 直译（Google 对照）', 'google-free': 'Google 免费翻译', mymemory: 'MyMemory 免费备用', groq: 'Groq', openai: 'OpenAI', deepl: 'DeepL', 'google-cloud': 'Google Cloud', libre: 'LibreTranslate', microsoft: '微软翻译', qwen: 'Qwen', glm: 'GLM', deepseek: 'DeepSeek' };
    var config = cfg();
    var selected = config.chatTranslationProvider || 'google-free';
    var detail = config.lastTranslationProvider
      ? ((names[config.lastTranslationProvider] || config.lastTranslationProvider) + (config.lastTranslationCached ? '（缓存，无新请求）' : '') + (Number.isFinite(config.lastTranslationMs) ? ' · ' + config.lastTranslationMs + 'ms' : ''))
      : '尚未执行翻译';
    return el('div', { class: 'muted', 'data-haituo-translation-status': 'true' }, [strong('当前选择：' + selected + '；上次译文来源：' + detail)]);
  }
  function carryRecording() {
    if (!state.root) return;
    // The detached children of the previous render are still reachable through the containers they were in, and
    // those hold the recording flags: state.scroll/state.footer have just been emptied, so their old subtrees are
    // orphaned but intact. Read the flag off them before it is lost, then hand it to the live tree's copy.
    var held = {};
    [state.scroll, state.footer].forEach(function (scope) {
      if (!scope) return;
      scope.querySelectorAll('[data-haituo-recording="true"]').forEach(function (node) {
        if (node.isConnected) return;
        held[node.getAttribute('data-haituo-setting')] = true;
      });
    });
    Object.keys(held).forEach(function (key) {
      var node = fieldNode(key);
      if (node && node.isConnected && !isRecording(node)) markRecording(node, true);
    });
  }
  function renderBody() {
    var config = cfg();
    // A re-render must not stack a second copy of the section list under the old one: the scroll container is
    // emptied first, so every control keeps exactly one row on screen.
    if (state.scroll) state.scroll.textContent = '';
    // The intro block stays at the very top of the scroll container, above every drawer, so the version line is
    // readable without opening anything; the switches follow in 1.6.9's own order (inline rest, then the
    // backtranslation group).
    state.scroll.appendChild(el('div', { class: 'psIntro' }, [
      strong('基础翻译设置'),
      el('div', { text: '海拓 ' + (state.release || '1.7.5') + ' · Signal 协议 ' + (state.protocol || '8.36.0') })
    ]));
    state.scroll.appendChild(el('div', { class: 'psSwitches' }, [
      switchRow('Telegram 翻译（默认关闭）', 'telegramTranslationEnabled', config.telegramTranslationEnabled === true),
      switchRow('禁止直接发送中文', 'blockChineseOutgoing', config.blockChineseOutgoing !== false)
    ]));
    // 1.6.9's own classifier (old-preload.js, haituoGroupedSettings) put exactly the four switches labelled
    // 隐藏输入框翻译工具栏 / 接收回译 / 发送回译 / 群组回译 into the collapsed
    // details.HaituoSettingsGroup[data-haituo-settings-group=backtranslation] titled 输入框与回译, and left
    // Telegram 翻译 and 禁止直接发送中文 in the inline rest rendered before it. All six used to sit in one
    // always-open div here: the group promised a collapse 1.6.9 gave, and two switches that never belonged to
    // the group lost their independent visibility.
    state.scroll.appendChild(details({ class: 'HaituoSettingsGroup', 'data-haituo-settings-group': 'backtranslation' }, [
      el('summary', { text: '输入框与回译' }),
      switchRow('隐藏输入框翻译工具栏', 'hideTranslationBox', config.hideTranslationBox === true),
      switchRow('接收回译', 'autoTranslateIncoming', config.autoTranslateIncoming !== false),
      switchRow('发送回译', 'backTranslationEnabled', config.backTranslationEnabled !== false),
      switchRow('群组回译', 'groupBackTranslationEnabled', config.groupBackTranslationEnabled !== false)
    ]));
    state.scroll.appendChild(el('hr'));
    state.scroll.appendChild(strong('智能区设置'));
    state.scroll.appendChild(details({ class: 'HaituoSettingsGroup', 'data-haituo-settings-group': 'shortcuts' }, [
      el('summary', { text: '其他快捷键' }),
      selectRow('自动翻译快捷键', 'translateShortcut', TRANSLATE_SHORTCUT_OPTIONS, config.translateShortcut || 'triple-space'),
      selectRow('刷新当前账号快捷键', 'refreshShortcut', REFRESH_SHORTCUT_OPTIONS, config.refreshShortcut || config.shortcut || 'ctrl-r')
    ]));
    state.scroll.appendChild(el('hr'));
    state.scroll.appendChild(strong('AI 翻译设置'));
    state.scroll.appendChild(el('div', { 'data-haituo-settings-group': 'providers' }, [
      selectRow('输入翻译服务', 'inputTranslationProvider', INPUT_OPTIONS, config.inputTranslationProvider || 'google-free', true),
      selectRow('聊天消息翻译服务', 'chatTranslationProvider', CHAT_OPTIONS, config.chatTranslationProvider || 'google-free', true)
    ]));
    state.scroll.appendChild(secretRow('OpenAI / 兼容服务 API Key', 'apiKey'));
    state.scroll.appendChild(secretRow('Google Cloud API Key', 'googleCloudApiKey'));
    state.scroll.appendChild(secretRow('DeepL API Key', 'deepLApiKey'));
    state.scroll.appendChild(profilesDrawer());
    state.scroll.appendChild(advancedSection());
    state.scroll.appendChild(statusBlock());
    state.scroll.appendChild(el('hr'));
    // The heading lives in the drawer's own summary now, the way 1.6.9 rendered it.
    state.scroll.appendChild(appearanceGroup());
    carryRecording();
    renderFooter();
  }
  // Save is the last element of the panel, as 1.6.9 pinned it: the footer holds status, reset, test, then Save.
  // The status node is built once and re-appended on every render — a re-render must not orphan it, or the
  // reason for a refused write lands on a node nobody can see.
  function renderFooter() {
    state.footer.textContent = '';
    if (!state.status) state.status = el('span', { id: 'status', class: 'psStatus' });
    state.footer.appendChild(state.status);
    state.footer.appendChild(el('button', { type: 'button', class: 'resetColors', onClick: function () { resetColors(); }, text: '恢复默认颜色' }));
    state.footer.appendChild(el('button', { type: 'button', class: 'testConnection', onClick: function () { testConnection(); }, text: '测试连接' }));
    state.footer.appendChild(el('button', { type: 'button', class: 'primary save', onClick: function () { saveAll(); }, text: '保存设置' }));
  }
  /* ----------------------------------------------------------------------- save plumbing */
  // One save at a time. A save refused because another window wrote first is replayed on top of the newer
  // config, which is what haituoPoolSaveQueue bought (last-write-wins silently dropped the other edit).
  // queueRun is that promise chain on its own, so anything the panel writes goes through it: state.queue is the
  // only handle the page has to 'every write I asked for is finished', and a save kept off it is invisible to
  // anyone waiting (see saveAll).
  function queueRun(run) {
    state.queue = state.queue.catch(function () {}).then(run).catch(function (error) {
      var message = String(error && error.message || error);
      if (/已被其他窗口更新/u.test(message)) return run();
      setStatus(message);
      throw error;
    });
    return state.queue;
  }
  function enqueueSave(patchFactory) {
    return queueRun(function () { return fetchConfig().then(function () { return savePatch(patchFactory(cfg())); }); });
  }
  function savePatch(patch) {
    if (!patch || typeof patch !== 'object') return Promise.resolve({ ok: true });
    var payload = {};
    Object.keys(patch).forEach(function (key) { payload[key] = patch[key]; });
    if (typeof state.version === 'number') payload.__v = state.version;
    // Nothing here inspects the answer for ok:false on purpose: call() above already turns a bare {ok:false} —
    // which is how the page-side door reports a main-process refusal (haituo-renderer.js) — into a thrown Error,
    // and enqueueSave() writes that message into the panel's status line. A stale API-key placeholder therefore
    // cannot read back as "saved".
    return call('set-translation-config', payload).then(function () { return fetchConfig(); });
  }
  function commit(setting, value) {
    return enqueueSave(function () { return copy({}, setting, value); }).catch(function () {});
  }
  function poolPatch(next, poolName) {
    if (poolName === 'screenshots') return { screenshotApiPool: next.screenshots };
    var activePrimary = next.pools.primary.filter(function (entry) { return entry.enabled !== false; })[0];
    var patch = { translationPools: next.pools };
    if (activePrimary && activePrimary.provider) {
      patch.chatTranslationProvider = activePrimary.provider;
      patch.inputTranslationProvider = activePrimary.provider;
    }
    return patch;
  }
  function clonePools(cfg) {
    var pools = cfg.translationPools || {};
    return {
      pools: { primary: clone(pools.primary || []), backup: clone(pools.backup || []) },
      screenshots: clone(Array.isArray(cfg.screenshotApiPool) ? cfg.screenshotApiPool : [])
    };
  }
  function listFor(next, poolName) { return poolName === 'screenshots' ? next.screenshots : next.pools[poolName]; }
  function editEntry(poolName, index, delta, extra) {
    return enqueueSave(function (cfg) {
      var next = clonePools(cfg);
      var list = listFor(next, poolName);
      if (!list[index]) return {};
      list[index] = Object.assign({}, list[index], extra || {}, delta);
      return poolPatch(next, poolName);
    }).then(refresh).catch(function () {});
  }
  function removeEntry(poolName, index) {
    return enqueueSave(function (cfg) {
      var next = clonePools(cfg);
      var list = listFor(next, poolName);
      if (!list[index]) return {};
      list.splice(index, 1);
      return poolPatch(next, poolName);
    }).then(refresh).catch(function () {});
  }
  function addPoolEntry(poolName, kind) {
    return enqueueSave(function (cfg) {
      var next = clonePools(cfg);
      var list = listFor(next, poolName);
      if (list.length >= MAX_POOL) return {};
      list.push(Object.assign({ provider: 'openai', apiKey: '' }, presetPayloadFor('openai', kind)));
      return poolPatch(next, poolName);
    }).then(refresh).catch(function () {});
  }
  // The free row 1.6.9 offered for screenshot translation: no key field, no API at all.
  function addScreenshotFreeRoute() {
    return enqueueSave(function (cfg) {
      var next = clonePools(cfg);
      if (next.screenshots.length >= MAX_POOL) return {};
      var preset = PRESETS['google-free'];
      next.screenshots.push({ provider: 'google-free', apiKey: '', endpoint: preset.endpoint, model: preset.model });
      return { screenshotApiPool: next.screenshots };
    }).then(refresh).catch(function () {});
  }
  function editProfile(index, delta) {
    return enqueueSave(function (cfg) {
      var rows = clone(Array.isArray(cfg.openaiApiProfiles) ? cfg.openaiApiProfiles : []);
      if (!rows[index]) return {};
      rows[index] = Object.assign({}, rows[index], delta);
      return { openaiApiProfiles: rows };
    }).then(refresh).catch(function () {});
  }
  function addProfile() {
    return enqueueSave(function (cfg) {
      var rows = clone(Array.isArray(cfg.openaiApiProfiles) ? cfg.openaiApiProfiles : []);
      if (rows.length >= MAX_PROFILES) return {};
      rows.push({ service: 'custom', apiKey: '', endpoint: '', model: '', vision: false });
      return { openaiApiProfiles: rows };
    }).then(refresh).catch(function () {});
  }
  function removeProfile(index) {
    return enqueueSave(function (cfg) {
      var rows = clone(Array.isArray(cfg.openaiApiProfiles) ? cfg.openaiApiProfiles : []);
      if (!rows[index]) return {};
      rows.splice(index, 1);
      return { openaiApiProfiles: rows };
    }).then(refresh).catch(function () {});
  }
  function resetColors() {
    return savePatch({ chatTextColor: '', outgoingBubbleColor: '', incomingBubbleColor: '', incomingBubbleLinked: true, chatTextGradientIndex: 0, outgoingBubbleGradientIndex: 0 })
      .then(refresh).then(function () { setStatus('已恢复默认颜色'); })
      .catch(function (error) { setStatus(String(error.message || error)); });
  }
  // A colour drag previews without persisting: the switches and pools stay untouched until Save.
  function preview(patch) {
    return call('preview-translation-config', patch).catch(function () {});
  }
  // Each control commits on its own, so Save re-applies what is on screen — including the sentinels for keys
  // the user never retyped, which the main process resolves back to the stored values.
  //
  // The two API lists are collected from their own drawers, never by a document-wide name lookup: 1.6.9 gave
  // the generic profile rows and the backup pool rows the same backup-<n>-<field> markers (see profileRow), and
  // whichever list won the lookup would silently receive the other one's values.
  function collectVisible() {
    var patch = {};
    if (!state.root) return patch;
    // A recorder mid-flight holds a blank field on purpose (it is waiting for the combination). Collecting it
    // would save an empty accelerator over the working one, so those keys wait until recording finishes.
    var skip = [];
    // Every pool row is read out of its own drawer, never from this flat pass: 1.6.9 named the generic profile
    // rows and the backup pool rows with the same markers (see profileRow), and a document-wide scan answers the
    // first match in tree order — which is the profiles drawer, because it is rendered before the advanced
    // section. A whole-form Save would then rebuild the pools from the wrong subtree and drop the per-row state
    // that has no input at all: the pause flag (only the toggle button knows it) above all. That is how pausing
    // an entry looked saved and then came back live.
    var isPoolRow = /^(?:primary|backup|screenshots)-\\d+-(?:provider|apiKey|endpoint|model)$/u;
    state.root.querySelectorAll('[data-haituo-setting]').forEach(function (node) {
      var key = node.getAttribute('data-haituo-setting');
      if (key.indexOf('-') > 0 || isPoolRow.test(key)) return;
      if (node.dataset && isRecording(node)) { skip.push(key); return; }
      if (node.type === 'checkbox') { patch[key] = node.checked; return; }
      patch[key] = node.value;
    });
    skip.forEach(function (key) {
      var stored = cfg()[key];
      if (typeof stored === 'string' && stored) patch[key] = stored; else delete patch[key];
    });
    // Each pool list is read out of its own drawer, so the shared markers cannot cross the streams. The scope
    // has to be the drawer itself: data-haituo-pool lives on the <details>, and querySelectorAll walks the whole
    // subtree — pointing at the field would land on a label/fieldset that holds no other pool's rows only by
    // accident for one row, and for two rows it would mix pools.
    var primaryDrawer = state.root.querySelector('[data-haituo-pool="primary"]');
    var backupDrawer = state.root.querySelector('[data-haituo-pool="backup"]');
    var shotDrawer = state.root.querySelector('[data-haituo-shot-api-drawer]');
    var profiles = rowLists(state.root.querySelector('[data-haituo-profiles-drawer]'));
    var primaries = rowLists(primaryDrawer, 'primary');
    var backups = rowLists(backupDrawer, 'backup');
    var shots = rowLists(shotDrawer, 'screenshots');
    // A row keeps whatever the config already held for it — enabled/paused, vision, a provider the row renders no
    // input for — and only the fields on screen overwrite it. Dropping that merge lost the pause flag on Save.
    var storedProfiles = Array.isArray(cfg().openaiApiProfiles) ? cfg().openaiApiProfiles : [];
    var storedPools = cfg().translationPools || {};
    var storedShots = Array.isArray(cfg().screenshotApiPool) ? cfg().screenshotApiPool : [];
    var mergeRow = function (stored, row) {
      if (!row) return null;
      var entry = copy({}, 'service', row.service || (stored && stored.service) || 'custom');
      ['apiKey', 'endpoint', 'model'].forEach(function (key) {
        if (row[key] !== undefined) entry[key] = row[key];
        else if (stored && stored[key] !== undefined) entry[key] = stored[key];
      });
      return entry;
    };
    patch.openaiApiProfiles = profiles.map(function (row, index) { return mergeRow(storedProfiles[index], row); })
      .filter(function (entry) { return entry && (entry.apiKey || entry.endpoint || entry.model); });
    var mergePool = function (list, index, row) {
      var stored = list[index];
      if (!stored && !row) return null;
      var entry = Object.assign({}, stored || {}, row || {});
      if (!entry.provider) entry.provider = 'openai';
      return entry;
    };
    // A paused row carries no input for the flag — only the toggle button knows it — so a full-form Save would
    // re-enable every paused entry. Read the live state off the buttons of each drawer instead. The scope is the
    // element that holds that pool's rows, never an ancestor of another pool: the screenshot pool lives inside
    // the shot drawer, which sits inside the advanced section, so scoping to the section would let its pause
    // buttons be counted as the primary pool's and disable a live primary entry on Save.
    // 'poolName' is not decoration, and neither is the field filter: 1.6.9 (old-preload.js:916420/918313) put
    // data-haituo-pool on all three pool drawers, so the screenshots drawer answers to [data-haituo-pool] too,
    // and its <details> also nests inside the outer shot drawer (old-main.js:1088143 region keeps both markers).
    // A plain closest() from one of its buttons therefore lands on the *ancestor* drawer, which means a whole-form
    // Save read the screenshot pool's buttons as the primary pool's first live row and paused an entry nobody
    // touched — while the real per-row commit for that entry was already in the store. Both drawers must answer to
    // their own pool name, and only a button whose nearest pool drawer really is this pool counts here; a button
    // belonging to a nested pool is skipped rather than appended, or it would shift every index by one.
    var ownsPoolRow = function (node, name) {
      return !!node && node.getAttribute('data-haituo-pool') === name;
    };
    var poolButtons = function (scope, name) {
      // A query result is a NodeList: it carries forEach and nothing else — no filter, no map. That is the same
      // real-DOM fact that truncated the panel on run 46537550736 (see setSelected), and here it sat on the
      // 保存设置 path: saveAll -> collectVisible -> pauseFlags -> poolButtons threw on a built app before a single
      // field was collected. slice() turns it into the array this function already promised its callers
      // (empty when there is no scope, and pool row indexes are read off the result).
      var buttons = scope ? Array.prototype.slice.call(scope.querySelectorAll('button[data-haituo-pool-toggle]')) : [];
      return buttons.filter(function (button) {
        for (var up = button.parentNode; up && up !== state.root; up = up.parentNode) {
          if (up === scope) return true;
          if (up.tagName === 'details' && (ownsPoolRow(up, name) || up.hasAttribute('data-haituo-shot-api-drawer'))) return false;
        }
        return true;
      });
    };
    var pauseFlags = function (drawer, name) {
      return poolButtons(drawer, name).map(function (button) {
        return button.getAttribute('data-haituo-pool-toggle') !== 'resume';
      });
    };
    var applyFlags = function (entry, flags, index) {
      if (entry && index in flags) entry.enabled = flags[index];
      return entry;
    };
    // A row edit commits through its own closure and then re-renders, so by the time Save runs the config and
    // the DOM agree. When they do not — a commit whose reply never arrived, a page that was pushed a newer
    // config while this form still shows the old one — the on-screen row wins: 1.6.9's Save only ever wrote
    // what the user was looking at, and a stale stored flag must not quietly undo a pause he can see.
    var livePoolRows = function (stored, rows, flags) {
      return rows.map(function (row, index) {
        return applyFlags(mergePool(stored, index, row), flags, index);
      }).filter(function (entry) { return entry && entry.provider; });
    };
    patch.translationPools = {
      primary: livePoolRows(storedPools.primary || [], primaries, pauseFlags(primaryDrawer, 'primary')),
      backup: livePoolRows(storedPools.backup || [], backups, pauseFlags(backupDrawer, 'backup'))
    };
    patch.screenshotApiPool = livePoolRows(storedShots, shots, pauseFlags(shotDrawer, 'screenshots'));
    return patch;
  }
  // Collect one drawer's rows. 'poolName' picks which prefix of a shared section counts (the chat-pools section
  // Collect one pool drawer's rows. The prefix filter is not redundant: the chat-pools section holds both the
  // primary and the backup drawer, so scanning one drawer without it would read the sibling's inputs and hand
  // back rows whose fields belong to neither list — a Save would then write an empty provider over real ones.
  function rowLists(scope, poolName) {
    var out = [];
    if (!scope) return out;
    scope.querySelectorAll('[data-haituo-setting]').forEach(function (node) {
      var key = node.getAttribute('data-haituo-setting');
      // The escapes are doubled because this file is a template literal, and a literal swallows a single one. With
      // them swallowed the page ran /^(w+)-(d+)-(w+)$/, which matches no marker at all, so rowLists answered empty
      // for every drawer and a whole-form Save wrote translationPools/screenshotApiPool/openaiApiProfiles as [] —
      // 保存设置 deleted the API lists it was meant to keep. scripts/settings-panel.test.cjs pins both halves.
      var row = /^(\\w+)-(\\d+)-(\\w+)$/.exec(key);
      if (!row) return;
      var field = row[3];
      if (poolName) {
        if (row[1] !== poolName || POOL_ROW_FIELDS.indexOf(field) < 0) return;
      } else if (row[1] === 'profile') {
        if (field !== 'service') return;
      } else if (POOL_NAMES.indexOf(row[1]) < 0 || POOL_ROW_FIELDS.indexOf(field) < 0) return;
      // Same rule as the pause buttons: a row belongs to the drawer it is physically inside. The screenshots pool
      // nests in the shot drawer, so an unscoped scan of that drawer would otherwise read its rows twice.
      for (var up = node.parentNode; up && up !== state.root; up = up.parentNode) {
        if (up === scope) break;
        if (up.tagName === 'details' && (up.hasAttribute('data-haituo-pool') || up.hasAttribute('data-haituo-shot-api-drawer'))) return;
      }
      var index = Number(row[2]);
      while (out.length <= index) out.push({});
      // The field name is the property name, and it is the third group of the marker, not the first: keying by
      // row[1] wrote every pool field into one property called 'primary' (or 'backup', or 'screenshots'), so a
      // whole-form Save rebuilt each entry from nothing but a default provider and lost the key, the address and
      // the model that were on screen. Profile rows already read correctly this way — their filter keeps only
      // field 'service', which is exactly the property openaiApiProfiles wants.
      out[index][field] = node.type === 'checkbox' ? node.checked : node.value;
    });
    return out;
  }
  function saveAll() {
    setStatus('正在保存…');
    // The footer button used to call savePatch straight, off the queue every row switch uses, and that cost two
    // real things. First, savePatch stamps __v from the config the panel last read, so a Save that followed any
    // row write carried the version from before it and the main process refused the whole form as stale — every
    // field on screen lost. Second, nothing waiting on state.queue could see the Save at all, so its final
    // status line arrived after anyone who reasonably waited for the panel to be done, including the real-DOM
    // gate in scripts/context-menu.dom.cjs (run 46545362437 read 正在保存… as the answer). Running the whole
    // chain inside queueRun gives the Save the same fetch-before-write and the same serialization, and makes
    // state.queue settle only once 设置已保存 or 设置保存失败 has landed.
    // The trailing catch is not decoration: the footer's onClick drops this promise, so a Save whose read or
    // write rejected (the queue's conflict path rethrows after reporting) would otherwise surface as an
    // unhandled rejection in the injected world. state.queue keeps the rejection for anyone who awaits it.
    return queueRun(function () {
      return fetchConfig().then(function () { return savePatch(collectVisible()); }).then(refresh)
        .then(function () { setStatus('设置已保存'); })
        .catch(function (error) { setStatus('设置保存失败：' + String(error && error.message || error)); });
    }).catch(function () { return false; });
  }
  function testConnection() {
    setStatus('测试中…');
    var selected = cfg().chatTranslationProvider || 'google-free';
    return call('translate', {
      text: 'Hello', targetLanguage: 'zh-CN', provider: selected, purpose: 'test',
      forceRefresh: true, strictProvider: true,
      apiKey: cfg().apiKey, endpoint: cfg().endpoint, model: cfg().model,
      groqApiKey: cfg().groqApiKey, deepLApiKey: cfg().deepLApiKey
    }).then(function (result) {
      setStatus('连接成功：选择 ' + selected + '，实际 ' + (result && result.provider) + (result && result.cached ? '（缓存）' : '') + '，译文：' + (result && result.text));
    }).catch(function (error) { setStatus('连接失败：' + String(error && error.message || error)); });
  }
  function startScreenshot(mode) {
    pausePanel(true);
    return call('start-screenshot', mode).catch(function (error) { setStatus(String(error.message || error)); });
  }
  // Only a real pause (a capture in flight) marks the panel; a normal open leaves the attribute absent, so an
  // assertion about the untouched surface stays meaningful.
  function pausePanel(on) { if (state.root) { if (on) state.root.dataset.paused = 'true'; else delete state.root.dataset.paused; } }
  function fetchConfig() {
    return call('get-translation-config').then(function (result) {
      var next = cfgValue(result);
      if (!next || typeof next !== 'object') return state.cfg;
      state.cfg = next;
      if (typeof next.__v === 'number') state.version = next.__v;
      return next;
    });
  }
  function refresh() {
    return fetchConfig().then(renderBody).catch(function (error) { setStatus(String(error.message || error)); });
  }
  // renderBody only fills the scroll/footer containers, so it needs them. Called before mount() — by a config
  // push that arrives on a page whose panel is not up yet — it re-adopts an existing root or builds one.
  function render() {
    if (!state.scroll || !state.footer) mount();
    return renderBody();
  }
  /* ---------------------------------------------------------------------------- mounting */
  // The panel is a single surface per page: boot's injection sweep and the renderer layer hand the same string
  // in, and a second copy of every control would make each lookup answer the wrong row. A re-run adopts the
  // live root instead of building another one.
  var PANEL_ID = 'haituo-settings-panel';
  function adoptExisting() {
    if (state.root || typeof document.getElementById !== 'function') return null;
    var existing = document.getElementById(PANEL_ID);
    if (!existing) return null;
    state.root = existing;
    state.scroll = existing.querySelector('.psScroll');
    state.footer = existing.querySelector('.psFooter');
    state.status = existing.querySelector('.psStatus');
    if (!state.scroll || !state.footer) { state.root = state.scroll = state.footer = state.status = null; return null; }
    if (!state.status) state.status = el('span', { id: 'status', class: 'psStatus' });
    return state.root;
  }
  function mount() {
    if (adoptExisting()) return state.root;
    if (state.root) return state.root;
    if (!document.body) return null;
    ensureStyle();
    state.status = el('span', { id: 'status', class: 'psStatus' });
    state.scroll = el('div', { class: 'psScroll' });
    state.footer = el('div', { class: 'psFooter' });
    // The class is 1.6.9's name for the inline settings column, and scripts/native-attachments-check.cjs reads
    // .CaishengPlatformShell__settings as "the settings surface exists". Under the injection layer this node IS
    // that surface — haituo-workbench.js opens it from the rail's gear — so it carries the class as well as the
    // id. Placement stays the id's business: haituo-layout.css overrides the class rule's right-edge anchoring
    // so the panel sits under the rail on the left, where it remains reachable on a window wider than the
    // display (fix204).
    state.root = el('div', { id: PANEL_ID, class: 'CaishengPlatformShell__settings', role: 'dialog', 'aria-label': '海拓设置' }, [
      el('div', { class: 'psTitle' }, [el('span', { text: '海拓设置' }), el('button', { type: 'button', 'aria-label': '关闭', onClick: function () { api.close(); }, text: '×' })]),
      state.scroll,
      state.footer
    ]);
    document.body.appendChild(state.root);
    renderBody();
    return state.root;
  }
  var api = {
    mounted: true,
    open: function () {
      var root = mount();
      if (!root) return false;
      root.hidden = false;
      pausePanel(false);
      call('settings-visibility', { open: true, owner: 'inline' }).catch(function () {});
      refresh();
      return true;
    },
    close: function () {
      if (state.root) state.root.hidden = true;
      call('settings-visibility', { open: false, owner: 'inline' }).catch(function () {});
      return true;
    },
    toggle: function () { return state.root && !state.root.hidden ? api.close() : api.open(); },
    isOpen: function () { return !!state.root && !state.root.hidden; },
    render: renderBody,
    refresh: refresh,
    savePatch: savePatch,
    collect: collectVisible,
    state: state,
    info: function (meta) {
      if (!meta) return;
      state.release = meta.release || state.release;
      state.protocol = meta.protocol || state.protocol;
      state.platform = meta.platform || state.platform;
    }
  };
  window.Haituo = window.Haituo || {};
  window.Haituo.settings = api;
  /* ---------------------------------------------------------------------- domain teardown
   * The screenshot domain closes the inline panel before it captures: old-main.js:1088143 (line 29448) sent
   * 'haituo:close-settings' to the main window's webContents and old-preload.js:45162 (line 605) handed that
   * channel to the page as SignalContext.caishengOnCloseSettings, which is what collapsed the React settings
   * surface. haituo-screenshot-routes.js:CLOSE_SETTINGS_SCRIPT dispatches the same signal as a window event
   * named 'haituo-close-settings'. This module runs in the plain page world, so it has no ipcRenderer: the
   * relay lives here rather than in another file's string, because a panel that installs after the sweep still
   * needs one. Both spellings are accepted (the colon form mirrors the channel exactly), and close() is
   * idempotent, so a double signal cannot misbehave. Without this the panel would sit over the capture overlay
   * and get shot into the screenshot.
   */
  function onTeardown(event) {
    // Two shapes reach this handler. A page-side broadcast (CLOSE_SETTINGS_SCRIPT dispatches
    // new Event('haituo-close-settings'), old-main.js:1088169 sends the 'haituo:close-settings' channel to the
    // main window's webContents) carries no detail at all, so its own event.type is the signal. A relay that
    // re-broadcasts a foreign event object mirrors the channel name into detail / detail.type instead — and an
    // ipc relay may hand us the raw channel string with no event wrapper at all. Collect every spelling the
    // incoming value offers and close on the first match; anything else is ignored so an unrelated page event
    // cannot hide the panel.
    var names = [];
    var push = function (value) { if (typeof value === 'string') names.push(value); };
    push(event && event.type);
    push(event);
    var detail = event && event.detail;
    if (detail && typeof detail === 'object') push(detail.type);
    else push(detail);
    for (var i = 0; i < names.length; i += 1) {
      if (names[i] === 'haituo:close-settings' || names[i] === 'haituo-close-settings' || names[i] === 'haituo:close-settings-panel') {
        api.close();
        return;
      }
    }
  }
  // The event name is what the domain actually sends (CLOSE_SETTINGS_SCRIPT dispatches
  // new Event('haituo-close-settings'); old-main.js:1088169 delivers the channel as 'haituo:close-settings'), so
  // *those* are the listeners. A page realm that only ever reports the dispatched type — an ipc relay re-broadcasts
  // its own object, and a test or a foreign dispatcher may hand the raw channel string — still lands on one of
  // them; onTeardown reads every spelling the value offers rather than trusting the wrapper. Registering a listener
  // under a name nobody dispatches would only mean the panel sits over the capture overlay and gets shot into it.
  ['haituo:close-settings', 'haituo-close-settings'].forEach(function (type) {
    window.addEventListener(type, onTeardown);
    document.addEventListener(type, onTeardown);
  });
  // An ipc send from the main process never reaches this realm, so mirror the channel into an event of the same
  // name. The guard keeps a re-injection from stacking relays on one webContents.
  try {
    var haituoIpc = require('electron').ipcRenderer;
    if (haituoIpc && !window.__haituoSettingsRelay) {
      window.__haituoSettingsRelay = true;
      haituoIpc.on('haituo:close-settings', function () {
        window.dispatchEvent(new CustomEvent('haituo:close-settings'));
      });
    }
  } catch (error) {
    // No ipcRenderer (a plain injected page): the event names above are how the domain reaches the panel.
  }
  // 1.6.9 (old-preload.js:10297325, the settings component's own effect) registered closeSettingsOnEscape with a
  // capture-phase keydown listener on document, and old-main.js:928782 ran haituoCloseAllSettings() for the same
  // key. A bubble listener on window loses twice over: to the recorder field's own stopPropagation, and to a page
  // realm whose dispatch stops at the node it started on. So the panel listens on document in the capture phase
  // *and* mirrors it on window, where an injected page that only ever sees window-level listeners still gets its
  // Escape. api.close() is idempotent, so a realm that delivers both cannot misbehave, and neither registration
  // touches a global accelerator (scripts/startup-settings-sync.test.cjs pins Escape stays window-local).
  var closeOnEscape = function (event) {
    if (!event || event.key !== 'Escape' || !api.isOpen()) return;
    if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
    api.close();
  };
  document.addEventListener('keydown', closeOnEscape, true);
  window.addEventListener('keydown', closeOnEscape);
})()`;
}

function infoScript(ctx) {
  // The identity lines come from the main process; the page never guesses its own version.
  const meta = {
    release: String((ctx && ctx.release) || ''),
    protocol: String((ctx && ctx.protocol) || ''),
    platform: String(((ctx && ctx.electron && ctx.electron.process && ctx.electron.process.platform) || process.platform)),
  };
  return `window.Haituo && window.Haituo.settings && window.Haituo.settings.info(${JSON.stringify(meta)});`;
}

// Idempotent, and always ends with the info push, so a re-run after a reload re-attaches the metadata.
function panelSource(ctx) {
  return panelScript() + ';' + infoScript(ctx) + ';';
}

/* ------------------------------------------------------------------ the standalone page body
 * js/haituo-web-routes.js owns the native secondary settings window (placement, partition, raise ordering, the
 * haituo-settings:// save/close/screenshot actions). It asked for "the page body" as a tracked hole; this is it.
 * The same controls, wrapped in the form/collect shape that window's action protocol expects, and the same
 * redacted config object it already passed in.
 */
function escapeFragment(value) {
  return String(value).replace(/</gu, '\\u003c');
}
// haituo-web-routes.js intercepts this navigation in its will-navigate handler. The reference page body
// (old-main.js:29600) writes it with spaces around the + operators, and a custom scheme's parsing is not
// forgiving about an unspaced '//action' authority, so the shipped spacing is kept verbatim here too.
const NATIVE_PROTOCOL = "location.href='haituo-settings://' + action + '?value=' + encodeURIComponent(JSON.stringify(collect()))";
function bodyHtml(configJson, css) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;height:100%;font:14px "Microsoft YaHei UI",sans-serif}
body{border-radius:12px;overflow:hidden;display:flex;flex-direction:column}
.title{-webkit-app-region:drag;flex:0 0 46px;display:flex;align-items:center;padding:0 14px;font-size:17px;font-weight:800}
.title button{-webkit-app-region:no-drag;margin-left:auto;width:32px;height:32px;padding:0;font-size:20px}
.scroll{flex:1;min-height:0;overflow:auto;padding:12px 14px}
.section{margin:14px 0 7px;padding-bottom:5px;font-weight:800}
.row{display:flex;gap:8px;align-items:center;margin:9px 0}.row.column{flex-direction:column;align-items:stretch}
.row>span:first-child{min-width:118px}.check{display:flex;gap:8px;align-items:center;margin:9px 0}
.check input{width:18px;height:18px}input,select,button{min-height:34px;border-radius:7px;padding:5px 8px;outline:none}
.grow{flex:1;min-width:0}.footer{flex:0 0 56px;display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:9px 14px}
button{min-width:200px;white-space:nowrap}[hidden]{display:none!important}
</style><style id="haituo-native-settings">${css}</style></head><body>
<div class="title">海拓设置<button id="close" title="关闭">×</button></div><form id="form"><div class="scroll">
<div class="intro"><b>基础翻译设置</b><div>Signal / WhatsApp / Telegram 通用</div></div>
<label class="check"><input type="checkbox" name="hideTranslationBox">隐藏输入框翻译工具栏</label>
<label class="check"><input type="checkbox" name="autoTranslateIncoming">接收回译</label>
<label class="check"><input type="checkbox" name="backTranslationEnabled">发送回译</label>
<label class="check"><input type="checkbox" name="groupBackTranslationEnabled">群组回译</label>
<label class="check"><input type="checkbox" name="telegramTranslationEnabled">Telegram 翻译（默认关闭，勾选后启用）</label>
<label class="check"><input type="checkbox" name="blockChineseOutgoing">禁止直接发送中文</label>
<div class="section">界面设置</div>
<label class="row"><span>顶部徽标文字</span><input class="grow" name="brandBadgeText" maxlength="48" placeholder="SVIP（可自定义或留空隐藏）"></label>
<div class="section">智能区设置</div>
<label class="row"><span>自动翻译快捷键</span><select class="grow" name="translateShortcut"></select></label>
<label class="row"><span>刷新账号快捷键</span><select class="grow" name="refreshShortcut"></select></label>
<div class="section">AI 翻译设置</div>
<label class="row"><span>输入翻译服务</span><select class="grow" name="inputTranslationProvider"></select></label>
<label class="row"><span>聊天翻译服务</span><select class="grow" name="chatTranslationProvider"></select></label>
<label class="row"><span>语音转文字服务</span><select class="grow" name="voiceTranscriptionProvider"></select></label>
<label class="row column"><span>Groq API Key</span><input name="groqApiKey" type="password" placeholder="仅保存在本机"></label>
<label class="row column"><span>DeepL API Key</span><input name="deepLApiKey" type="password" placeholder="仅保存在本机"></label>
<label class="row column"><span>OpenAI / 兼容服务 API Key</span><input name="apiKey" type="password" placeholder="仅保存在本机"></label>
<details id="multiApiDrawer"><summary>通用 AI 接口调度 · 点击展开逐条填写</summary><div id="multiApiRows"></div><button id="addApiKey" type="button">＋ 添加 AI 接口</button><div class="muted">支持 OpenAI、DeepSeek、Qwen、GLM 等 OpenAI 兼容接口，每条独立填写地址、密钥和模型。当前接口失败重试一次，再切下一条。</div></details>
<label class="row column"><span>API 地址</span><input name="endpoint" placeholder="如 https://api.openai.com/v1"></label>
<label class="row column"><span>模型</span><input name="model" placeholder="如 gpt-4.1-mini"></label>
<label class="row"><span>我的语言（WhatsApp 入站 / 回译）</span><select class="grow" name="myLanguage"></select></label>
<label class="row"><span>发送目标语言</span><select class="grow" name="targetLanguage"></select></label>
<div class="section">全局截图翻译</div>
<label class="check"><input type="checkbox" name="screenshotEnabled">启用全局截图翻译</label>
<label class="row column"><span>截图快捷键（其他软件中也可用）</span><input name="screenshotShortcut" readonly placeholder="CommandOrControl+Alt+O"></label>
<label class="check"><input type="checkbox" name="screenshotCopyEnabled">启用全局截图（不翻译）</label>
<label class="row column"><span>全局截图快捷键（不翻译）</span><input name="screenshotCopyShortcut" readonly placeholder="CommandOrControl+Alt+S"></label>
<label class="row column"><span>截图 API 地址（留空沿用上方）</span><input name="screenshotEndpoint"></label>
<label class="row column"><span>截图 API 密钥（留空沿用上方）</span><input name="screenshotApiKey" type="password"></label>
<label class="row column"><span>支持图片的模型（留空沿用上方模型）</span><input name="screenshotModel"></label>
<div class="muted">默认 Ctrl+Alt+O；Mac 为 Command+Alt+O。仅上传框选区域，显示原文与中文译文。Mac 首次使用需允许系统屏幕录制。</div>
<button type="button" onclick="send('screenshot')">截图翻译</button>
<div class="section">聊天外观</div>
<label class="row"><span>外观</span><select name="nativeTheme"><option value="dark">原生深色</option><option value="light">原生浅色</option></select></label>
<label class="row"><span>聊天字体大小</span><input class="grow" name="chatFontSize" type="range" min="12" max="24" step="1"><span class="fontValue" id="fontValue"></span></label>
<label class="row column"><span>我的气泡颜色</span><input name="outgoingBubbleColor" type="color"></label>
<label class="check"><input type="checkbox" name="incomingBubbleLinked">对方气泡颜色跟随我方</label>
<label class="row column"><span>对方气泡颜色（取消跟随后可单独设置）</span><input name="incomingBubbleColor" type="color"></label>
<label class="row column"><span>聊天文字颜色</span><input name="chatTextColor" type="color"></label>
<button id="resetColors" type="button">恢复默认颜色</button></div><div class="footer"><span id="status" class="muted"></span><button id="cancel" type="button">关闭</button><button class="primary" type="submit">保存并应用</button></div></form>
<script>var cfg=${escapeFragment(configJson)};var PRESETS=${JSON.stringify(POOL_PRESETS)};var SERVICE_PRESETS=${JSON.stringify(PROFILE_SERVICE_PRESETS)};
var form=document.getElementById('form');
function fill(name,pairs,value){var select=form.elements[name];select.textContent='';pairs.forEach(function(pair){var o=document.createElement('option');o.value=pair[0];o.textContent=pair[1];select.appendChild(o)});if(value!=null)select.value=value}
fill('translateShortcut',${JSON.stringify(TRANSLATE_SHORTCUT_OPTIONS)},cfg.translateShortcut||'triple-space');
fill('refreshShortcut',${JSON.stringify(REFRESH_SHORTCUT_OPTIONS)},cfg.refreshShortcut||cfg.shortcut||'ctrl-r');
fill('inputTranslationProvider',${JSON.stringify(INPUT_PROVIDER_OPTIONS)},cfg.inputTranslationProvider||'google-free');
fill('chatTranslationProvider',${JSON.stringify(CHAT_PROVIDER_OPTIONS)},cfg.chatTranslationProvider||'google-free');
fill('voiceTranscriptionProvider',${JSON.stringify(VOICE_PROVIDER_OPTIONS)},cfg.voiceTranscriptionProvider||'groq');
fill('myLanguage',${JSON.stringify(MY_LANGUAGE_OPTIONS)},cfg.myLanguage||'zh');
fill('targetLanguage',${JSON.stringify(TARGET_LANGUAGE_OPTIONS)},cfg.targetLanguage||'en');
for(var i=0;i<form.elements.length;i+=1){var f=form.elements[i];if(!f.name)continue;if(f.tagName==='SELECT'){if(cfg[f.name]!=null&&[].some.call(f.options,function(o){return o.value===cfg[f.name]}))f.value=cfg[f.name];continue}if(f.type==='checkbox')f.checked=f.name==='hideTranslationBox'||f.name==='telegramTranslationEnabled'||f.name==='screenshotEnabled'||f.name==='screenshotCopyEnabled'?cfg[f.name]===true:cfg[f.name]!==false;else if(cfg[f.name]!=null)f.value=cfg[f.name]}
var multiRows=document.getElementById('multiApiRows');
function addMultiKey(profile){var row=document.createElement('div');row.className='row column';row.style.border='1px solid #777777';row.style.padding='8px';[['apiKey','API Key','password'],['endpoint','API 地址','text'],['model','模型','text']].forEach(function(triple){var input=document.createElement('input');input.type=triple[2];input.placeholder=triple[1];input.value=(profile||{})[triple[0]]||'';input.dataset.apiField=triple[0];row.appendChild(input)});var visionLabel=document.createElement('label'),vision=document.createElement('input');vision.type='checkbox';vision.dataset.apiField='vision';vision.checked=!!(profile||{}).vision;visionLabel.appendChild(vision);visionLabel.appendChild(document.createTextNode(' 此模型支持图片，可供截图翻译调度'));row.appendChild(visionLabel);var remove=document.createElement('button');remove.type='button';remove.textContent='删除此接口';remove.onclick=function(){row.remove()};row.appendChild(remove);multiRows.appendChild(row);return row.querySelector('input')}
(Array.isArray(cfg.openaiApiProfiles)?cfg.openaiApiProfiles:[]).forEach(addMultiKey);
document.getElementById('addApiKey').onclick=function(){if(multiRows.children.length>=${MAX_PROFILE_ROWS})return;addMultiKey().focus()};
function font(){document.getElementById('fontValue').textContent=(form.chatFontSize.value||15)+'px'}font();form.chatFontSize.oninput=function(){font();send('preview')};
function syncBubbleColors(){form.incomingBubbleColor.disabled=form.incomingBubbleLinked.checked;if(form.incomingBubbleLinked.checked)form.incomingBubbleColor.value=form.outgoingBubbleColor.value}
syncBubbleColors();form.outgoingBubbleColor.oninput=function(){syncBubbleColors();send('preview')};
form.incomingBubbleLinked.onchange=function(){syncBubbleColors();send('preview')};
form.incomingBubbleColor.oninput=function(){send('preview')};form.chatTextColor.oninput=function(){send('preview')};form.nativeTheme.onchange=function(){send('preview')};
document.getElementById('resetColors').onclick=function(){['chatTextColor','outgoingBubbleColor','incomingBubbleColor'].forEach(function(key){form.elements[key].value='#eeeeee'});form.incomingBubbleLinked.checked=true;syncBubbleColors();send('preview')};
function collect(){var data={};for(var i=0;i<form.elements.length;i+=1){var f=form.elements[i];if(!f.name)continue;data[f.name]=f.type==='checkbox'?f.checked:f.value}
data.openaiApiProfiles=[].map.call(multiRows.children,function(row){return {apiKey:row.querySelector('[data-api-field=apiKey]').value.trim(),endpoint:row.querySelector('[data-api-field=endpoint]').value.trim(),model:row.querySelector('[data-api-field=model]').value.trim(),vision:row.querySelector('[data-api-field=vision]').checked}}).filter(function(p){return p.apiKey});
data.darkTheme=form.nativeTheme.value==='dark';data.chatFontSize=Number(form.chatFontSize.value)||15;
data.incomingBubbleLinked=form.incomingBubbleLinked.checked;if(data.incomingBubbleLinked)data.incomingBubbleColor=form.outgoingBubbleColor.value;
data.shortcut=form.refreshShortcut;data.refreshShortcut=form.refreshShortcut;return data}
function send(action){${NATIVE_PROTOCOL}}
form.onsubmit=function(e){e.preventDefault();send('save')};
var close=function(){send('close')};document.getElementById('close').onclick=close;document.getElementById('cancel').onclick=close;
addEventListener('keydown',function(e){if(e.key==='Escape')close()});</script></body></html>`;
}

/* ------------------------------------------------------------------------ main-process side */
function normalizePushedConfig(config) {
  // The panel draws rows, so it needs arrays rather than undefined; nothing here invents a provider.
  const cfg = { ...(config || {}) };
  cfg.translationPools = cfg.translationPools && typeof cfg.translationPools === 'object' ? cfg.translationPools : { primary: [], backup: [] };
  if (!Array.isArray(cfg.screenshotApiPool)) cfg.screenshotApiPool = [];
  if (!Array.isArray(cfg.openaiApiProfiles)) cfg.openaiApiProfiles = [];
  return cfg;
}

function install(ctx) {
  if (!ctx || !ctx.electron || !ctx.settings) throw Error('haituo-settings-panel needs ctx.electron and ctx.settings');
  const wired = [];
  const log = ctx.log || console;
  const noop = () => {};
  const ipcMain = ctx.electron.ipcMain || { handle: noop, on: noop, removeHandler: noop, removeAllListeners: noop };
  const bridge = ctx.bridge || { addRoute: noop };

  // Only ever the redacted snapshot leaves this process.
  const readConfig = () => ctx.settings.redact(normalizePushedConfig(ctx.settings.read()));
  const writeConfig = patch => ctx.settings.apply(ctx.settings.unredact(patch || {}));

  const surface = (kind, channel, routeName, fn) => {
    try {
      if (kind === 'handle') {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (_event, payload) => fn(payload));
      } else {
        ipcMain.removeAllListeners(channel);
        ipcMain.on(channel, (_event, payload) => { fn(payload); });
      }
      wired.push('ipc:' + channel);
    } catch (error) {
      log.error('settings-panel: channel ' + channel + ' failed: ' + String((error && error.message) || error));
    }
    try {
      bridge.addRoute(routeName, (payload, _event, innerCtx) => fn(payload, innerCtx));
      wired.push('route:' + routeName);
    } catch (error) {
      log.error('settings-panel: route ' + routeName + ' failed: ' + String((error && error.message) || error));
    }
  };

  // get/set-translation-config already belong to haituo-translate-routes.js. Re-declaring them is deliberate and
  // matches the 1.6.9 splice, which owned both channels: install order puts this module last, so the panel gets
  // the config shape it needs (normalised pools plus __v) and the set path still funnels through
  // ctx.settings.apply -> unredact -> persist -> broadcast.
  surface('handle', 'caisheng:get-translation-config', 'get-translation-config', () => ({ ok: true, config: readConfig() }));
  surface('handle', 'caisheng:set-translation-config', 'set-translation-config', patch => {
    const applied = writeConfig(patch);
    if (applied && applied.ok === false) return { ok: false, error: applied.error };
    return { ok: true, version: typeof ctx.settings.version === 'function' ? ctx.settings.version() : undefined };
  });
  // A colour/theme drag previews: push the merged snapshot to every page, persist nothing.
  surface('handle', 'caisheng:preview-translation-config', 'preview-translation-config', patch => {
    const merged = normalizePushedConfig({ ...readConfig(), ...(patch && typeof patch === 'object' ? patch : {}) });
    const redacted = ctx.settings.redact(merged);
    if (ctx.pushConfigEverywhere) ctx.pushConfigEverywhere(redacted);
    else ctx.settings.broadcast(redacted);
    return { ok: true, config: redacted };
  });
  surface('on', 'haituo:open-settings-panel', 'open-settings-panel', () => openPanel(ctx));
  surface('on', 'haituo:close-settings-panel', 'close-settings-panel', () => closePanel(ctx));

  // Publish the seams the other two modules need: the native window's body, and the way to drive the inline
  // panel from the context menu / a child profile without going through the page.
  ctx.haituoSettingsPanel = {
    source: () => panelSource(ctx),
    body: (configJson, css) => bodyHtml(configJson || JSON.stringify(readConfig()), css || ''),
    open: () => openPanel(ctx),
    close: () => closePanel(ctx),
    config: readConfig,
  };

  // Inject into pages that are already up. Anything created later gets the panel from js/haituo-boot.js, which
  // concatenates panelSource(ctx) onto the same executeJavaScript payload as the renderer layer — the injected
  // world has no require(), so the page string cannot pull this module in by itself.
  try {
    const all = ctx.electron.webContents && ctx.electron.webContents.getAllWebContents;
    if (typeof all === 'function') {
      // js/haituo-contents.js: isMainFrame() is not a safe question on this runtime, and a throw here used to be
      // swallowed by the per-contents catch below, leaving an already-open window without a panel and no log line.
      const mainFrame = require('./haituo-contents.js').isMainFrameContents;
      for (const contents of all()) {
        try {
          if (contents.isDestroyed() || !mainFrame(contents, message => log.warn('settings-panel: ' + message))) continue;
          if (!/background\.html|^file:/.test(String(contents.getURL() || ''))) continue;
          contents.executeJavaScript(panelSource(ctx), true).catch(() => {});
        } catch {}
      }
      wired.push('panel:inject');
    }
  } catch (error) {
    log.warn('settings-panel: initial sweep skipped: ' + String((error && error.message) || error));
  }

  log.info('settings-panel: wired ' + wired.join(', '));
  return wired;
}

function mainTarget(ctx) {
  try {
    const win = ctx.mainWindow && ctx.mainWindow();
    if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) return win.webContents;
  } catch {}
  return null;
}
function openPanel(ctx) {
  const target = mainTarget(ctx);
  if (!target) return { ok: false, error: 'Signal window is not ready yet' };
  return target.executeJavaScript(panelSource(ctx) + ';window.Haituo.settings.open();', true)
    .then(() => ({ ok: true }))
    .catch(error => ({ ok: false, error: String((error && error.message) || error) }));
}
function closePanel(ctx) {
  const target = mainTarget(ctx);
  if (!target) return { ok: false, error: 'Signal window is not ready yet' };
  return target.executeJavaScript(`(()=>{window.Haituo&&window.Haituo.settings&&window.Haituo.settings.close()})()`, true)
    .then(() => ({ ok: true }))
    .catch(() => ({ ok: false }));
}

module.exports = {
  install,
  // Exported for scripts/settings-panel.test.cjs: the suite executes the real page script, not a copy of it.
  panelScript,
  panelSource,
  bodyHtml,
  normalizePushedConfig,
  providerOptions,
  presetPayload,
  providerConfigured,
  providerOptionLabel,
  POOL_PRESETS,
  INPUT_PROVIDER_OPTIONS,
  CHAT_PROVIDER_OPTIONS,
  VOICE_PROVIDER_OPTIONS,
  TRANSLATE_SHORTCUT_OPTIONS,
  REFRESH_SHORTCUT_OPTIONS,
  MY_LANGUAGE_OPTIONS,
  TARGET_LANGUAGE_OPTIONS,
  PROFILE_SERVICE_PRESETS,
  REDACTION_SENTINEL,
};
