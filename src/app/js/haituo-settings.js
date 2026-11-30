'use strict';
/*
Haituo's own settings: where they live, how they are normalised, and how secrets stay in the main process.

Everything in this file was lifted out of the splice that sat in bundles/main.js (scripts/../port-settings.py
copies it and renames the identifiers the splice borrowed from Signal's scope), so the behaviour pinned by
config-redaction.test.cjs and settings-single-writer.test.cjs survives the move to official 8.36 bundles.
Only three things changed address: p/electron, X/log, and the settings file itself — appData/Haituo/
translation-settings.json, the same path the 1.6/1.7 builds already use, so upgrading keeps his API pools.

The invariants worth reading before editing:
- STORE-03 / P1-04 / P1-06: secrets never leave the main process. redact() replaces every key with a sentinel
  that embeds its own dotted path; unredact() restores by that path, never by content matching, and a position
  with no stored original is dropped rather than refilled with a neighbour's key.
- single writer: only signal-main persists the shared file. safeStorage keys are per-userData, so a child
  write made every later save unreadable (16k refused writes, pools silently reset).
- a save that the write gate refused must not be reported as saved: persistNow() returning false is surfaced.
- __v guards against a stale settings panel overwriting a newer one.
*/
const path = require('node:path');
const fs = require('node:fs');

function create(deps) {
  const app = deps.app;
  const electron = deps.electron;
  const profile = deps.profile || 'signal-main';
  const store = deps.store;
  const network = deps.network || require('./haituo-network.js');
  const log = deps.log || console;
  const hooks = deps.hooks || {};

  const file = path.join(app.getPath('appData'), 'Haituo', 'translation-settings.json');
  const cacheFile = path.join(app.getPath('appData'), 'Haituo', profile === 'signal-main' ? 'translation-cache.json' : `translation-cache.${profile}.json`);
  const appReady = () => {
    try {
      return typeof app.isReady === 'function' ? app.isReady() : true;
    } catch {
      return true;
    }
  };
  const describeError = store.describeError;
  let version = 0;
  let snapshot = {};
  // What the screenshot domain actually has registered, as the projection hooks.shortcutConfig makes of it.
  // haituo-screenshot-routes registers its controller from settings.read() on app ready and keeps its own copy of
  // that projection (its `lastShortcutConfig`), so a save whose screenshot fields still match the config on disk is
  // not a change for it either — diffing against nothing instead made opening settings re-run a registration for
  // keys nobody retyped, which is how an occupied default key came to reject unrelated saves. Seeded lazily from
  // the first readable config; null only while the store cannot answer at all.
  // Only the two recorded combinations count as a registration request — turning the feature on or off registers
  // nothing new (configure() takes the keys, pausing them is the domain's own pause/resumeShortcut path), so a
  // switch-only change may not fail a save either.
  const HAITUO_REGISTERED_SHORTCUT_KEYS = [ 'screenshotShortcut', 'screenshotCopyShortcut' ];
  let haituoRegisteredShortcutConfig = null;
  const haituoSeedShortcutConfig = () => {
    if (haituoRegisteredShortcutConfig || typeof hooks.shortcutConfig !== `function`) return;
    try {
      haituoRegisteredShortcutConfig = hooks.shortcutConfig(read());
    } catch {
      // Leave it unseeded: the next read gets the chance.
    }
  };
  haituoSeedShortcutConfig();
  const nextVersion = () => {
    version += 1;
    return version;
  };

function childSnapshot() {
    // A child profile shares translation-settings.json with this main process
    // but not its safeStorage key (Windows derives the key from each
    // userData dir). Reading or writing that file here is exactly what left
    // it undecryptable and made every pool save vanish. Children run on the
    // unredacted snapshot pushed over IPC from the main process instead.
    const pushed = snapshot && typeof snapshot === `object` ? snapshot : {};
    return {
        chatTextColor: ``, outgoingBubbleColor: ``, incomingBubbleColor: ``, nativeTheme: `dark`, darkTheme: !0,
        _nativeAppearanceV1111: !0, translationMode: `normal`, translateShortcut: `triple-space`,
        blockChineseOutgoing: !0, backTranslationEnabled: !0, groupBackTranslationEnabled: !0,
        myLanguage: `zh`, telegramTranslationEnabled: !1, autoTranslateIncoming: !0, inputTranslationProvider: `google-free`,
        chatTranslationProvider: `google-free`, voiceTranscriptionProvider: `groq`, incomingBubbleLinked: !0,
        chatTextGradientIndex: 0, outgoingBubbleGradientIndex: 0,
        ...pushed
    };
}

const HaituoRedactedSecret = `__HAITUO_REDACTED__`;
const HaituoSecretConfigFields = [ `apiKey`, `groqApiKey`, `deepLApiKey`, `kepplApiKey`, `deepseekApiKey`, `deepseekApiKeys`, `googleCloudApiKey`, `screenshotApiKey`, `openaiVoiceApiKey` ];

function redact(config) {
    // P1-04: redaction is recursive over the pool shapes too, and every
    // sentinel embeds a stable dotted path (its position in this config), so
    // unredaction restores by index identity — never by content matching,
    // which is what merged different keys (P1-06).
    if (!config || typeof config !== `object`) return config;
    const redacted = { ...config };
    for (const field of HaituoSecretConfigFields) typeof redacted[field] === `string` && redacted[field] && (redacted[field] = `${HaituoRedactedSecret}:${field}`);
    if (Array.isArray(redacted.openaiApiKeys)) redacted.openaiApiKeys = redacted.openaiApiKeys.map((key, i) => typeof key === `string` && key ? `${HaituoRedactedSecret}:openaiApiKeys.${i}` : key);
    if (Array.isArray(redacted.openaiApiProfiles)) redacted.openaiApiProfiles = redacted.openaiApiProfiles.map((profile, i) => profile && typeof profile === `object` ? { ...profile, apiKey: typeof profile.apiKey === `string` && profile.apiKey ? `${HaituoRedactedSecret}:openaiApiProfiles.${i}` : profile.apiKey } : profile);
    if (redacted.translationPools && typeof redacted.translationPools === `object`) {
        const pools = { ...redacted.translationPools };
        for (const group of [ `primary`, `backup` ]) if (Array.isArray(pools[group])) pools[group] = pools[group].map((entry, i) => entry && typeof entry === `object` ? { ...entry, apiKey: typeof entry.apiKey === `string` && entry.apiKey ? `${HaituoRedactedSecret}:translationPools.${group}.${i}` : entry.apiKey } : entry);
        redacted.translationPools = pools;
    }
    if (Array.isArray(redacted.screenshotApiPool)) redacted.screenshotApiPool = redacted.screenshotApiPool.map((entry, i) => entry && typeof entry === `object` ? { ...entry, apiKey: typeof entry.apiKey === `string` && entry.apiKey ? `${HaituoRedactedSecret}:screenshotApiPool.${i}` : entry.apiKey } : entry);
    return redacted;
}

function unredact(patch) {
    // Renderer saves and translate requests carry stable-ID sentinels
    // (__HAITUO_REDACTED__:<dotted.path>) for secrets the user did not
    // retype. Resolve them back to the stored values here, the only place
    // that may hold plaintext. The sentinel's embedded path wins (a renderer
    // may reorder entries); legacy bare sentinels fall back to the field /
    // index being processed. Positions with no stored original are dropped
    // with a warning — never saved as a sentinel, never refilled with a
    // different key (P1-05/P1-06).
    if (!patch || typeof patch !== `object`) return patch;
    const stored = read();
    const clean = { ...patch };
    const isSentinel = value => typeof value === `string` && value.startsWith(HaituoRedactedSecret);
    const storedAtPath = parts => {
        let node = stored;
        for (const part of parts) {
            if (!node || typeof node !== `object`) return void 0;
            node = node[Array.isArray(node) ? Number(part) : part];
        }
        return node;
    };
    const resolveSentinel = (value, fallbackPath) => {
        const rel = value.slice(HaituoRedactedSecret.length).replace(/^:/u, ``);
        let storedValue = rel ? storedAtPath(rel.split(`.`)) : storedAtPath(fallbackPath);
        // Pool sentinels embed the entry's path (…primary.0), not the key
        // field. Resolving that path yields the entry object, so dereference
        // apiKey — otherwise every save treated the key as missing and wiped
        // all pool keys.
        storedValue && typeof storedValue === `object` && !Array.isArray(storedValue) && typeof storedValue.apiKey === `string` && (storedValue = storedValue.apiKey);
        return typeof storedValue === `string` ? storedValue : null;
    };
    for (const field of HaituoSecretConfigFields) {
        if (!isSentinel(clean[field])) continue;
        const resolved = resolveSentinel(clean[field], [ field ]);
        resolved === null ? delete clean[field] : clean[field] = resolved;
    }
    const restoreKeyArray = (incoming, name, keyField) => {
        if (!Array.isArray(incoming)) return incoming;
        const out = [];
        for (let i = 0; i < incoming.length; i += 1) {
            const item = incoming[i];
            const sentinel = item && typeof item === `object` ? item[keyField] : item;
            if (!isSentinel(sentinel)) { out.push(item); continue; }
            const rel = sentinel.slice(HaituoRedactedSecret.length).replace(/^:/u, ``);
            const shape = rel.split(`.`), expectedShape = shape[0] === name && /^\d+$/u.test(shape[1] || ``) && (shape.length === 2 || (shape.length === 3 && !!keyField && shape[2] === keyField));
            let resolved = resolveSentinel(sentinel, [ name, String(i), ...(item && typeof item === `object` ? [ keyField ] : []) ]);
            if ((resolved === null || !resolved) && rel && !expectedShape && item && typeof item === `object`) resolved = resolveSentinel(`${HaituoRedactedSecret}:${rel}.${keyField}`, null);
            if (resolved === null && rel && !expectedShape) {
                // Same trap as translationPools: typing inside the masked
                // placeholder corrupts its embedded path, and dropping the
                // entry here would also discard the profile's endpoint/model.
                // Only a malformed path (not a stale, well-formed index) may
                // recover the same position; a valid path always wins.
                const fallback = storedAtPath([ name, String(i), ...(item && typeof item === `object` ? [ keyField ] : []) ]);
                typeof fallback === `string` && fallback && (resolved = fallback);
            }
            if (resolved === null || !resolved) {
                log.warn(`haituo: dropping a redacted ${name} entry whose stored original is missing at index ${i}; re-enter the key to recreate it`);
                continue;
            }
            out.push(item && typeof item === `object` ? { ...item, [keyField]: resolved } : resolved);
        }
        return out;
    };
    if (Array.isArray(clean.openaiApiKeys)) clean.openaiApiKeys = restoreKeyArray(clean.openaiApiKeys, `openaiApiKeys`, ``);
    if (Array.isArray(clean.openaiApiProfiles)) clean.openaiApiProfiles = restoreKeyArray(clean.openaiApiProfiles, `openaiApiProfiles`, `apiKey`);
    if (Array.isArray(clean.screenshotApiPool)) clean.screenshotApiPool = restoreKeyArray(clean.screenshotApiPool, `screenshotApiPool`, `apiKey`);
    if (clean.translationPools && typeof clean.translationPools === `object`) {
        const pools = { ...clean.translationPools };
        for (const group of [ `primary`, `backup` ]) {
            if (!Array.isArray(pools[group])) continue;
            pools[group] = pools[group].map((entry, i) => {
                if (!entry || typeof entry !== `object` || !isSentinel(entry.apiKey)) return entry;
                let resolved = resolveSentinel(entry.apiKey, [ `translationPools`, group, String(i), `apiKey` ]);
                if (resolved === null) {
                    // Editing inside the masked placeholder turns its path
                    // into garbage. Fall back to the same position instead of
                    // wiping the stored key; only a malformed path may do
                    // this — a well-formed (even stale) path always wins, so
                    // entries can never swap keys. An empty stored value is
                    // still honoured — no neighbour's key is borrowed.
                    const shape = entry.apiKey.slice(HaituoRedactedSecret.length).replace(/^:/u, ``).split(`.`);
                    const wellFormed = (shape.length === 3 || shape.length === 4 && shape[3] === `apiKey`) && shape[0] === `translationPools` && shape[1] === group && /^\d+$/u.test(shape[2] || ``);
                    if (!wellFormed) {
                        const fallback = storedAtPath([ `translationPools`, group, String(i), `apiKey` ]);
                        typeof fallback === `string` && fallback && (resolved = fallback);
                    }
                }
                if (resolved === null || !resolved) {
                    log.warn(`haituo: clearing a redacted translationPools.${group} entry whose stored original is missing at index ${i}; re-enter the key to recreate it`);
                    return { ...entry, apiKey: `` };
                }
                return { ...entry, apiKey: resolved };
            });
        }
        clean.translationPools = pools;
    }
    return clean;
}

function broadcast(config) {
    const payload = redact({
        ...config,
        
    });
    for (const contents of electron.webContents.getAllWebContents()) try {
        contents.isDestroyed() || contents.send(`caisheng:translation-config-changed`, payload);
    } catch {}
}

function read() {
    if (profile !== `signal-main`) return childSnapshot();
    // Read first, then migrate. A migration failure must never replace a
    // successfully read config with defaults: the next save would persist
    // those defaults over the real settings read from disk.
    const e = store.read(file, {});
    try {
        let changed = !1;
        if (e.chatTextGradientIndex || e.outgoingBubbleGradientIndex) e.chatTextGradientIndex = 0, e.outgoingBubbleGradientIndex = 0, changed = !0;
        if (typeof e.incomingBubbleLinked !== `boolean`) e.incomingBubbleLinked = !0, changed = !0;
        if (e.incomingBubbleLinked && e.incomingBubbleColor !== e.outgoingBubbleColor) e.incomingBubbleColor = e.outgoingBubbleColor || ``, changed = !0;
        e._blockChineseDefaultV81613 || (e.blockChineseOutgoing = !0, e._blockChineseDefaultV81613 = !0, changed = !0), e._singleSpaceV2021 || (e._singleSpaceV2021 = !0, changed = !0), e.translateShortcut === `single-space` && (e.translateShortcut = `triple-space`, changed = !0), e._tripleSpaceV2025 || (e._tripleSpaceV2025 = !0, changed = !0), e._hideTranslationDefaultV2028 || (typeof e.hideTranslationBox===`boolean` || (e.hideTranslationBox=false), e._hideTranslationDefaultV2028 = !0, changed = !0), typeof e.inputTranslationProvider == `string` || (e.inputTranslationProvider = `google-free`, changed = !0), typeof e.chatTranslationProvider == `string` || (e.chatTranslationProvider = `google-free`, changed = !0), typeof e.voiceTranscriptionProvider == `string` || (e.voiceTranscriptionProvider = `groq`, changed = !0), typeof e.backTranslationEnabled == `boolean` || (e.backTranslationEnabled = !0, changed = !0), typeof e.groupBackTranslationEnabled == `boolean` || (e.groupBackTranslationEnabled = !0, changed = !0), typeof e.telegramTranslationEnabled == `boolean` || (e.telegramTranslationEnabled = !1, changed = !0), typeof e.autoTranslateIncoming == `boolean` || (e.autoTranslateIncoming = !0, changed = !0), typeof e.myLanguage == `string` && e.myLanguage || (e.myLanguage = `zh`, changed = !0),[ `normal`, `efficiency`, `precision` ].includes(e.translationMode) || (e.translationMode = `normal`, changed = !0), changed && persistNow(e);
        if (!e._nativeAppearanceV1111) {
            e._nativeAppearanceV1111 = true;
            e.nativeTheme = `dark`;
            for (const key of [`chatTextColor`,`outgoingBubbleColor`,`incomingBubbleColor`]) if (!/^#[0-9a-f]{6}$/iu.test(e[key] || ``)) e[key] = ``;
            e.accountLabelColor = ``;
            delete e.waterInkTheme; delete e.waterInkBackgroundUrl; e.darkTheme = true; persistNow(e);
        }
        e.nativeTheme = e.nativeTheme === `light` ? `light` : `dark`;
        delete e.waterInkTheme; delete e.waterInkBackgroundUrl; e.darkTheme = e.nativeTheme === `dark`;
        // Each migration step is guarded on its own. A step that throws — an unreadable pools module, a marker set
        // but the value it stands for never written — used to abort the whole sequence and take the final return
        // with it: read() then fell back to `{}` from store.read's own failure path or re-threw, so one broken
        // dependency turned into "settings vanished" instead of "this normalisation did not happen". The disk
        // config is still what the caller gets (that is the 1.5.8 invariant), the failure is logged, and the later
        // steps still run.
        const haituoMigrationStep = (name, run) => { try { run() } catch (error) { log.warn(`haituo: settings migration failed at ${name}; keeping the settings read from disk: ${describeError(error)}`) } };
        if(!e._screenshotDefaultsV144){e.screenshotEnabled=false;e.screenshotCopyEnabled=false;e._screenshotDefaultsV144=true;persistNow(e)}
        haituoMigrationStep('translation pools', () => { if (!e.translationPools && !e._translationPoolsV143) { e.translationPools = require('./haituo-translation-pools.js').fromLegacy(e); e._translationPoolsV143 = true; persistNow(e) } });
        return e;
    } catch (error) {
        log.warn(`haituo: settings migration failed; keeping the settings read from disk: ${describeError(error)}`);
        return e;
    }
}

function persistNow(e) {
    // Single-writer rule: only the main process may persist the shared
    // settings file. Child profiles have their own safeStorage key, so a
    // child write re-encrypts the file with a key nobody else can read and
    // every later save is refused by the read-back gate. Writes before app
    // ready would also fall back to plaintext (safeStorage unavailable).
    if (profile !== `signal-main` || !appReady()) return;
    return store.write(file, e);
}

function requireResolved(incoming, clean) {
    const masked=value=>typeof value===`string`&&value.startsWith(HaituoRedactedSecret);
    const valid=value=>typeof value===`string`&&!!value.trim()&&!masked(value);
    const reject=()=>{throw Error(`已保存的密钥占位信息已过期，本次设置未保存；请重新打开设置后再试，原配置已保留`)};
    for(const field of HaituoSecretConfigFields)if(masked(incoming?.[field])&&!valid(clean?.[field]))reject();
    const check=(before,after,field)=>{if(!Array.isArray(before))return;const hasMask=before.some(item=>masked(field?item?.[field]:item));if(hasMask&&(!Array.isArray(after)||before.length!==after.length))reject();before.forEach((item,index)=>{if(masked(field?item?.[field]:item)&&!valid(field?after?.[index]?.[field]:after?.[index]))reject()})};
    check(incoming?.openaiApiKeys,clean?.openaiApiKeys,null);
    for(const field of [`openaiApiProfiles`,`screenshotApiPool`])check(incoming?.[field],clean?.[field],`apiKey`);
    for(const group of [`primary`,`backup`])check(incoming?.translationPools?.[group],clean?.translationPools?.[group],`apiKey`);
}

  function apply(patch) {
    const incoming = patch || {};
    const cleaned = unredact(incoming);
    requireResolved(incoming, cleaned);
    const t = { ...read(), ...cleaned };
    if (profile !== 'signal-main' && process.connected) {
      // A child profile owns no settings file; the main process is the single writer and answers with the
      // snapshot every child reads through childSnapshot().
      return hooks.requestGlobalSettings ? hooks.requestGlobalSettings(t) : { ok: false, error: '子窗口的设置由主账号保存，请重试' };
    }
    const current = read();
    if (hooks.configureScreenshot && hooks.shortcutConfig) {
      // Re-registering on every save made an occupied screenshot shortcut reject unrelated changes (a model
      // pause, theme, API key). Only a change to the shortcut settings themselves may fail the save.
      haituoSeedShortcutConfig();
      const previous = hooks.shortcutConfig(haituoRegisteredShortcutConfig ?? current), next = hooks.shortcutConfig({ ...current, ...t });
      if (HAITUO_REGISTERED_SHORTCUT_KEYS.some(key => next[key] !== previous[key])) {
        hooks.configureScreenshot({ ...current, ...t });
        haituoRegisteredShortcutConfig = next;
      }
    }
    snapshot = {
        deepseekApiKey: String(t?.deepseekApiKey ?? read().deepseekApiKey ?? '').trim(),
        deepseekApiKeys: String(t?.deepseekApiKeys ?? read().deepseekApiKeys ?? '').trim(),
        deepseekEndpoint: String(t?.deepseekEndpoint ?? read().deepseekEndpoint ?? '').trim(),
        deepseekModel: String(t?.deepseekModel ?? read().deepseekModel ?? '').trim(),
        googleCloudApiKey: String(t?.googleCloudApiKey ?? read().googleCloudApiKey ?? '').trim(),
        screenshotTranslationProvider: ['ai','google-free','google-cloud'].includes(t?.screenshotTranslationProvider) ? t.screenshotTranslationProvider : (read().screenshotTranslationProvider || 'ai'),
        screenshotEnabled: (t?.screenshotEnabled ?? read().screenshotEnabled) === true,
        screenshotCopyEnabled: (t?.screenshotCopyEnabled ?? read().screenshotCopyEnabled) === true,
        translationPools: t?.translationPools===null?undefined:require('./haituo-translation-pools.js').sanitize(t?.translationPools ?? read().translationPools),
        screenshotApiPool: t?.screenshotApiPool===null?undefined:Array.isArray(t?.screenshotApiPool)?require('./haituo-translation-pools.js').sanitize({primary:t.screenshotApiPool}).primary:read().screenshotApiPool,
        screenshotCopyShortcut: String(t?.screenshotCopyShortcut || read().screenshotCopyShortcut || 'CommandOrControl+Alt+S'),
        screenshotShortcut: String(t?.screenshotShortcut || read().screenshotShortcut || 'CommandOrControl+Alt+O'),
        screenshotEndpoint: String(t?.screenshotEndpoint ?? read().screenshotEndpoint ?? '').trim(),
        screenshotApiKey: String(t?.screenshotApiKey ?? read().screenshotApiKey ?? '').trim(),
        screenshotModel: String(t?.screenshotModel ?? read().screenshotModel ?? '').trim(),
        provider: typeof t?.provider == `string` ? t.provider : `google-free`,
        inputTranslationProvider: typeof t?.inputTranslationProvider == `string` ? t.inputTranslationProvider : `google-free`,
        chatTranslationProvider: typeof t?.chatTranslationProvider == `string` ? t.chatTranslationProvider : `google-free`,
        voiceTranscriptionProvider: typeof t?.voiceTranscriptionProvider == `string` ? t.voiceTranscriptionProvider : `groq`,
        openaiVoiceEndpoint: typeof t?.openaiVoiceEndpoint===`string`?t.openaiVoiceEndpoint.trim():read().openaiVoiceEndpoint,
        openaiVoiceApiKey: typeof t?.openaiVoiceApiKey===`string`?t.openaiVoiceApiKey.trim():read().openaiVoiceApiKey,
        openaiVoiceModel: typeof t?.openaiVoiceModel===`string`?t.openaiVoiceModel.trim():read().openaiVoiceModel,
        apiKey: typeof t?.apiKey == `string` ? t.apiKey.trim() : ``,
        openaiApiKeys: Array.isArray(t?.openaiApiKeys) ? t.openaiApiKeys.filter(key => typeof key === `string`).map(key => key.trim()).filter(Boolean).slice(0, 12) : Array.isArray(read().openaiApiKeys) ? read().openaiApiKeys : [],
        openaiApiProfiles: Array.isArray(t?.openaiApiProfiles) ? t.openaiApiProfiles.filter(profile => profile && typeof profile.apiKey === `string`).map(profile => ({ apiKey: profile.apiKey.trim(), endpoint: typeof profile.endpoint === `string` ? profile.endpoint.trim() : ``, model: typeof profile.model === `string` ? profile.model.trim() : ``, vision:profile.vision === true, service:typeof profile.service==='string'?profile.service:'custom' })).slice(0, 11) : Array.isArray(read().openaiApiProfiles) ? read().openaiApiProfiles : [],
        groqApiKey: typeof t?.groqApiKey == `string` ? t.groqApiKey.trim() : ``,
        deepLApiKey: typeof t?.deepLApiKey == `string` ? t.deepLApiKey.trim() : ``,
        kepplApiKey: typeof t?.kepplApiKey == `string` ? t.kepplApiKey.trim() : ``,
        kepplEndpoint: typeof t?.kepplEndpoint == `string` ? t.kepplEndpoint.trim() : ``,
        kepplModel: typeof t?.kepplModel == `string` ? t.kepplModel.trim() : ``,
        endpoint: typeof t?.endpoint == `string` ? t.endpoint.trim() : ``,
        model: typeof t?.model == `string` ? t.model.trim() : ``,
        region: typeof t?.region == `string` ? t.region.trim() : ``,
        brandBadgeText: network.normalizeBadge(t?.brandBadgeText ?? read().brandBadgeText),
        targetLanguage: typeof t?.targetLanguage == `string` && t.targetLanguage ? t.targetLanguage : `en`,
        myLanguage: typeof t?.myLanguage === `string` && /^[a-z]{2,3}(?:-[a-zA-Z]{2,8})?$/u.test(t.myLanguage) ? t.myLanguage : typeof read().myLanguage === `string` ? read().myLanguage : `zh`,
        timeoutMs: t?.timeoutMs,
        translateShortcut: typeof t?.translateShortcut == `string` && t.translateShortcut !== `single-space` ? t.translateShortcut : `triple-space`,
        refreshShortcut: typeof t?.refreshShortcut == `string` ? t.refreshShortcut : typeof t?.shortcut == `string` ? t.shortcut : `ctrl-r`,
        shortcut: typeof t?.refreshShortcut == `string` ? t.refreshShortcut : typeof t?.shortcut == `string` ? t.shortcut : `ctrl-r`,
        blockChineseOutgoing: t?.blockChineseOutgoing !== !1,
        _blockChineseDefaultV81613: !0,
        accountLabelColor: typeof t?.accountLabelColor == `string` && /^#[0-9a-f]{6}$/iu.test(t.accountLabelColor) ? t.accountLabelColor : `#30343b`,
        chatTextColor: typeof t?.chatTextColor == `string` && /^#[0-9a-f]{6}$/iu.test(t.chatTextColor) ? t.chatTextColor : `#111827`,
        outgoingBubbleColor: typeof t?.outgoingBubbleColor == `string` && /^#[0-9a-f]{6}$/iu.test(t.outgoingBubbleColor) ? t.outgoingBubbleColor : `#2c6bed`,
        incomingBubbleLinked: t?.incomingBubbleLinked !== !1,
        incomingBubbleColor: t?.incomingBubbleLinked !== !1 ? typeof t?.outgoingBubbleColor == `string` && /^#[0-9a-f]{6}$/iu.test(t.outgoingBubbleColor) ? t.outgoingBubbleColor : `#2c6bed` : typeof t?.incomingBubbleColor == `string` && /^#[0-9a-f]{6}$/iu.test(t.incomingBubbleColor) ? t.incomingBubbleColor : `#e6dfcf`,
        chatTextGradientIndex: 0,
        outgoingBubbleGradientIndex: 0,
        chatFontSize: typeof t?.chatFontSize == `number` && t.chatFontSize >= 12 && t.chatFontSize <= 24 ? t.chatFontSize : 15,
        nativeTheme: t?.nativeTheme === `light` || t?.darkTheme === false ? `light` : `dark`,
        darkTheme: !(t?.nativeTheme === `light` || t?.darkTheme === false),
        _nativeAppearanceV1111: true,
        _hideTranslationDefaultV2028: true,
        hideTranslationBox: !!t?.hideTranslationBox,
        backTranslationEnabled: t?.backTranslationEnabled !== !1,
        groupBackTranslationEnabled: t?.groupBackTranslationEnabled !== !1,
        autoTranslateIncoming: t?.autoTranslateIncoming !== !1,
        telegramTranslationEnabled: t?.telegramTranslationEnabled === !0,
        translationMode: [ `normal`, `efficiency`, `precision` ].includes(t?.translationMode) ? t.translationMode : `normal`,
        efficiencyMode: t?.translationMode === `efficiency`
    };
    snapshot.chatTextColor = /^#[0-9a-f]{6}$/iu.test(t?.chatTextColor || ``) ? t.chatTextColor : ``;
    snapshot.outgoingBubbleColor = /^#[0-9a-f]{6}$/iu.test(t?.outgoingBubbleColor || ``) ? t.outgoingBubbleColor : ``;
    snapshot.incomingBubbleColor = snapshot.incomingBubbleLinked ? snapshot.outgoingBubbleColor : /^#[0-9a-f]{6}$/iu.test(t?.incomingBubbleColor || ``) ? t.incomingBubbleColor : ``;
    snapshot.__v = nextVersion();
    const haituoPersisted = persistNow(snapshot);
    broadcast(snapshot);
    hooks.publishGlobal && hooks.publishGlobal(snapshot);
    hooks.forwardChildren && hooks.forwardChildren();
    if (electron.nativeTheme) try {
      electron.nativeTheme.themeSource = snapshot.nativeTheme;
    } catch (error) {
      log.warn('haituo: native theme switch failed: ' + String(error?.message || error));
    }
    hooks.settingsPageUpdated && hooks.settingsPageUpdated(snapshot);
    // The verdict a caller acts on. `snapshot`/`version` are carried out because the cross-window __v guard in
    // haituo-child-routes must advance by what this save actually published, never by the stamp a child claimed
    // in its patch; nothing here ever returns undefined, so a refused write stays distinguishable from success.
    if (haituoPersisted === false) return { ok: false, error: '设置文件当前无法写入（可能损坏、被占用或加密不可用），本次修改只在当前运行期间有效；请重启应用后重试并查看日志', snapshot, version };
    return { ok: true, snapshot, version };
  }

  function receivePushed(value) {
    // The child side of the single-writer rule. A child profile owns no settings file — apply() sends the patch
    // to the main process and main pushes back the normalised, unredacted snapshot. Until now that frame was
    // accepted by haituo-child-routes and then dropped on the floor: the module-local snapshot still held
    // defaults, so the child window translated with the wrong provider and its settings form opened empty.
    // This only adopts what main already decided; it never persists, never broadcasts and never re-stamps a
    // frame that arrived stale (the caller's version guard is what rejected that before we got here).
    if (!value || typeof value !== 'object') return snapshot;
    snapshot = { ...value };
    if (typeof snapshot.__v === 'number' && snapshot.__v > version) version = snapshot.__v;
    else snapshot.__v = version;
    hooks.pushedSettingsApplied && hooks.pushedSettingsApplied(snapshot);
    return snapshot;
  }

  return {
    file,
    cacheFile,
    read,
    apply,
    receivePushed,
    redact,
    unredact,
    requireResolved,
    broadcast,
    persistNow,
    childSnapshot,
    snapshot: () => snapshot,
    version: () => version,
  };
}

module.exports = { create };
