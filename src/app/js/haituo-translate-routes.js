'use strict';
/*
The translation domain's main-process surface: the channels and bridge routes a renderer uses to reach
js/haituo-translate-engine.js.

In 1.6.x this wiring was spliced into bundles/main.js right next to `$p`/`Zp`/`Jp`. On the official 8.36.0 core
it lives here, and every borrowed identifier is replaced by the ctx the contract defines:
  $p()   -> ctx.settings.read()          (normalised, migrated)
  Zp     -> ctx.settings.snapshot()      (the last normalised save)
  $u     -> ctx.profile
  em()/haituoApplyTranslationConfig -> ctx.settings.apply() (unredact + requireResolved + persist + broadcast)
  haituoRedactTranslationConfig     -> ctx.settings.redact()
  haituoBroadcastTranslationConfig  -> ctx.settings.broadcast()
  Jp(url)             -> guardOrigin(url) below (same allow-list, same error text)
  HaituoWorkspaceBySession (a WeakMap keyed by a session object, owned by the web domain) -> ctx.workspaceForSession

The renderer has no require() and no ipcRenderer — injected page code reaches us through window.Haituo.call(),
which haituo-bridge hands to a route as (payload, eventOrRequest, ctx). So each channel is wired twice: an
ipcMain.handle for anything that still speaks ipcRenderer (caisheng-webview-preload.js does), and a bridge route
for injected page code. Both run the same body, and both build a senderFrame from the most trustworthy URL
available to them: the IPC event's frame, or the bridge request's own URL/referrer.
*/

const ALLOWED_TRANSLATION_HOSTS = new Set([ `web.whatsapp.com`, `web.telegram.org` ]);

// Jp(): only our own window (file:// or localhost) and the two chat hosts may ask for a translation.
function guardOrigin(rawUrl) {
    const protocol = (() => {
        try {
            return new URL(rawUrl).protocol;
        } catch {
            return ``;
        }
    })();
    let hostname = ``;
    try {
        hostname = new URL(rawUrl).hostname;
    } catch {}
    if (protocol !== `file:` && hostname !== `localhost` && hostname !== `127.0.0.1` && !ALLOWED_TRANSLATION_HOSTS.has(hostname)) {
        throw Error(`不允许的翻译请求来源`);
    }
}

// A bridge call carries no IpcRendererEvent, so the frame URL comes from the request itself. The payload is
// page-controlled and cannot vouch for its own origin — Jp() gated on event.senderFrame.url, which the IPC
// layer supplies. haituo-bridge hands a route (payload, eventOrRequest, ctx) with event = null today, so the
// web layer publishes the verified per-webContents origin here; without it there is no trusted frame and the
// allow-list below rejects the call rather than trusting a self-declared origin.
function frameUrl(eventOrRequest) {
    if (!eventOrRequest) return ``;
    try {
        if (eventOrRequest.senderFrame) return String(eventOrRequest.senderFrame.url || ``);
        if (typeof eventOrRequest.url === `string`) return eventOrRequest.url;
        if (typeof eventOrRequest.referrer === `string`) return eventOrRequest.referrer;
    } catch {}
    return ``;
}

function resolveFrame(ctx, eventOrRequest) {
    const direct = frameUrl(eventOrRequest);
    if (direct) return direct;
    // A bridge call carries no IpcRendererEvent. Rather than trust a page-declared origin — payload is entirely
    // renderer-controlled, and Jp() always gated on the Electron-supplied senderFrame.url — resolve the caller
    // from the webContents that actually run our injected layer. An unregistered sender stays rejected.
    const id = eventOrRequest && (eventOrRequest.contentsId ?? eventOrRequest.id);
    if (typeof id !== `number`) return ``;
    try {
        const contents = ctx.electron.webContents.fromId(id);
        if (!contents || contents.isDestroyed() || !contents.__haituoInjected) return ``;
        return String(contents.getURL() || ``);
    } catch {
        return ``;
    }
}

function sessionOf(eventOrRequest) {
    try {
        return eventOrRequest.sender.session || null;
    } catch {
        return null;
    }
}

// Mode is derived from the authenticated sender, never a renderer account field. The splice read the workspace
// identity out of a WeakMap the web domain owns; with no resolver installed there is simply no WhatsApp session
// here, so the WhatsApp-only cache path stays inert instead of inventing an identity.
function waSessionFor(ctx, eventOrRequest, url) {
    if (!/^https:\/\/web\.whatsapp\.com(?:\/|$)/iu.test(String(url || ``))) return null;
    const resolve = typeof ctx.workspaceForSession === `function` ? ctx.workspaceForSession : null;
    return resolve ? resolve(sessionOf(eventOrRequest)) || null : null;
}

// The splice passed the raw IPC event to haituoTranslateAttached, which reads senderFrame.url and sender.session.
function attachEvent(eventOrRequest, url) {
    return {
        senderFrame: { url },
        sender: { session: sessionOf(eventOrRequest) },
    };
}

function install(ctx) {
    if (!ctx || !ctx.settings || !ctx.protectedStore || !ctx.electron) {
        throw Error('haituo-translate-routes needs ctx.settings / ctx.protectedStore / ctx.electron');
    }
    const engine = require('./haituo-translate-engine.js');
    engine.install({
        electron: ctx.electron,
        app: ctx.electron.app,
        profile: ctx.profile,
        settings: ctx.settings,
        protectedStore: ctx.protectedStore,
        log: ctx.log,
    });

    const ipcMain = ctx.electron.ipcMain;
    const wired = [];

    // ------------------------------------------------------------------ config read (STORE-03 redaction)
    const getConfig = () => ctx.settings.redact({ ...ctx.settings.read(), ...engine.lastTranslationSnapshot() });

    // ------------------------------------------------------------------ config save
    // ctx.settings.apply does unredact() + requireResolved() + normalise + persist + broadcast, so the sentinel
    // round-trip and the refused-write report stay in exactly one place.
    const setConfig = patch => ctx.settings.apply(patch || {});

    const getShortcut = () => {
        const stored = ctx.settings.read();
        const value = stored.refreshShortcut ?? stored.shortcut;
        return typeof value == `string` ? value : `ctrl-r`;
    };

    // ------------------------------------------------------------------ caisheng:translate
    const translate = (request, eventOrRequest) => {
        const url = resolveFrame(ctx, eventOrRequest);
        guardOrigin(url);
        return translateBody(ctx, engine, request, url, eventOrRequest);
    };

    // ------------------------------------------------------------------ caisheng:webview-translate
    // The preload called this positionally: invoke('caisheng:webview-translate', text, targetLanguage, info).
    // Over the bridge there is a single JSON payload, so both shapes are accepted; `event` is the IPC event or,
    // for a route call, the bridge request (register() puts it in the same slot).
    const webviewTranslate = (event, ...args) => {
        const [ first, second, third ] = args;
        // The 1.6.9 preload called this positionally with the routing options in the fourth argument:
        // invoke('caisheng:webview-translate', text, targetLanguage, info), info carrying purpose and provider.
        // They have to be merged into the request, not left nested: the body reads purpose/provider off the
        // request itself, so a nested info made every webview input translation answer with chat semantics and
        // the chat provider — the input service the user configured was never used.
        const request = typeof first === `object` && first !== null
            ? first
            : Object.assign({}, typeof third === `object` && third !== null ? third : {}, { text: first, targetLanguage: second });
        return webviewTranslateBody(ctx, engine, request, event);
    };

    const register = (channel, routeName, handler) => {
        try {
            ipcMain.removeHandler(channel);
            ipcMain.handle(channel, handler);
            wired.push('ipc:' + channel);
        } catch (error) {
            ctx.log.error('haituo-translate: ipc ' + channel + ' failed: ' + String((error && error.message) || error));
        }
        if (ctx.bridge) {
            try {
                // A route is called as fn(payload, eventOrRequest, ctx); an ipcMain handler as (event, ...args).
                // The bridge request therefore takes the event slot, and resolveFrame() turns it into the URL a
                // real event would have carried — so one function serves both paths with the same Jp() gate.
                // haituo-bridge passes event = null today, so the page includes its own webContents id in the
                // payload; that id is verified against electron.webContents.fromId + __haituoInjected below and
                // is never taken as an origin claim.
                ctx.bridge.addRoute(routeName, (payload, eventOrRequest) => handler(mergeBridgeEvent(payload, eventOrRequest), payload));
                wired.push('route:' + routeName);
            } catch (error) {
                ctx.log.error('haituo-translate: route ' + routeName + ' failed: ' + String((error && error.message) || error));
            }
        }
    };

    register('caisheng:get-translation-config', 'caisheng.get-translation-config', () => getConfig());
    register('caisheng:set-translation-config', 'caisheng.set-translation-config', (_event, patch) => setConfig(patch));
    register('caisheng:get-translation-shortcut', 'caisheng.get-translation-shortcut', () => getShortcut());
    register('caisheng:translate', 'caisheng.translate', (event, request) => translate(request, event));
    register('caisheng:webview-translate', 'caisheng.webview-translate', (...args) => webviewTranslate(...args));

    // The `caisheng:translation-config-changed` broadcast itself belongs to settings (apply() and
    // haituoRecordTranslationStatus call ctx.settings.broadcast). This route is the pull-side equivalent for
    // injected page code that missed the push.
    if (ctx.bridge) {
        try {
            ctx.bridge.addRoute('caisheng.translation-status', () => ({
                ok: true,
                config: getConfig(),
                pendingFeatures: (ctx.pendingFeatures && ctx.pendingFeatures()) || [],
            }));
            wired.push('route:caisheng.translation-status');
        } catch (error) {
            ctx.log.error('haituo-translate: status route failed: ' + String((error && error.message) || error));
        }
    }

    ctx.log.info('haituo-translate: wired ' + wired.join(', '));
    return wired;
}

// The renderer's window.Haituo.call(name, payload) has no way to name its own contents, so boot/rendering code
// adds `contentsId` to the payload envelope. Pull it out for the frame lookup and leave the rest untouched.
function mergeBridgeEvent(payload, eventOrRequest) {
    const base = eventOrRequest || {};
    const declared = payload && typeof payload === `object` ? payload.contentsId : undefined;
    if (base.contentsId !== undefined || declared === undefined) return base;
    return Object.assign({}, base, { contentsId: Number(declared) });
}

// --------------------------------------------------------------------------- caisheng:translate body

async function translateBody(ctx, engine, incoming, url, eventOrRequest) {
    const stored = ctx.settings.read();
    const request = ctx.settings.unredact(incoming || {});
    let selectedProvider = request.provider;
    // The configured pool is the single ordered route for chat, input and
    // retranslate. Only legacy key-only setups keep the strict single
    // provider choice; with a pool an empty first entry must fall through.
    request.strictProvider = !stored.translationPools && request.purpose === `input`
        && typeof request.provider == `string` && !!request.provider.trim() && request.provider !== `auto`;
    (!selectedProvider || selectedProvider === `auto`) && request.purpose === `input` && (selectedProvider = stored.inputTranslationProvider || `google-free`);
    (!selectedProvider || selectedProvider === `auto`) && request.purpose === `chat` && (selectedProvider = stored.chatTranslationProvider || `google-free`);
    // The resolved service must be on the request too: routing reads
    // request.provider, so leaving "auto" here sent chat/input to the
    // free-only branch and ignored the provider the user configured.
    request.provider = typeof selectedProvider == `string` && selectedProvider && selectedProvider !== `auto` ? selectedProvider : `google-free`;
    const waSession = waSessionFor(ctx, eventOrRequest, url);
    delete request.__haituoWhatsAppSession;
    if (waSession) { request.__haituoWhatsAppSession = waSession; request.messageScope = `whatsapp-session:${waSession}`; }
    if (waSession) { const saved = engine.haituoExistingChatTranslation(request); if (saved) return saved; }
    const config = {
        ...stored,
        ...request,
        provider: request.provider,
        apiKey: typeof request.apiKey == `string` && request.apiKey.trim() ? request.apiKey : stored.apiKey,
        endpoint: typeof request.endpoint == `string` && request.endpoint.trim() ? request.endpoint : stored.endpoint,
        model: typeof request.model == `string` && request.model.trim() ? request.model : stored.model
    };
    const startedAt = Date.now();
    const work = () => config.translationPools
        ? engine.haituoTranslateWithMode(config, request)
        : require('./haituo-network.js').retryTranslation(() => engine.haituoTranslateWithMode(config, request));
    const result = request.messageId
        ? await engine.haituoTranslateAttached(attachEvent(eventOrRequest, url), request, work)
        : await work();
    config.messageScope = request.messageScope;
    engine.haituoRememberChatTranslation(config, result);
    engine.haituoRecordTranslationStatus(result, startedAt);
    return result;
}

// --------------------------------------------------------------------------- caisheng:webview-translate body

async function webviewTranslateBody(ctx, engine, incoming, eventOrRequest) {
    const url = resolveFrame(ctx, eventOrRequest);
    guardOrigin(url);
    const stored = ctx.settings.read();
    const info = incoming && typeof incoming === `object` ? incoming : { context: typeof incoming === `string` ? incoming : `` };
    const purpose = typeof info.purpose == `string` ? info.purpose : `chat`;
    const configured = purpose === `input` ? stored.inputTranslationProvider : stored.chatTranslationProvider;
    const requested = typeof info.provider == `string` ? info.provider.trim() : ``;
    const provider = !requested || requested === `auto` ? configured || `google-free` : requested;
    const request = {
        ...ctx.settings.snapshot(),
        ...stored,
        text: info.text,
        targetLanguage: info.targetLanguage,
        context: typeof incoming === `string` ? incoming.slice(-6000) : typeof info.context == `string` ? info.context.slice(-6000) : ``,
        purpose,
        messageId: typeof info.messageId === `string` ? info.messageId : undefined,
        provider,
        strictProvider: !stored.translationPools && typeof info.purpose == `string` && info.purpose === `input` && !!requested && requested !== `auto`
    };
    const startedAt = Date.now();
    const work = () => request.translationPools
        ? engine.haituoTranslateWithMode(request, request)
        : require('./haituo-network.js').retryTranslation(() => engine.haituoTranslateWithMode(request, request));
    const result = request.messageId
        ? await engine.haituoTranslateAttached(attachEvent(eventOrRequest, url), request, work)
        : await work();
    engine.haituoRememberChatTranslation(request, result);
    engine.haituoRecordTranslationStatus(result, startedAt);
    return result;
}

module.exports = { install, guardOrigin, frameUrl, ALLOWED_TRANSLATION_HOSTS };
