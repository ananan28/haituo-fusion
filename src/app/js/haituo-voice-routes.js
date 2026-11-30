'use strict';
/*
Voice domain: transcription, media capture and the page-side capture hook.

Everything here was lifted out of the retired main-process splice
(`git show acba10a4:src/app/bundles/main.js`, handlers at old-main.js lines
25979-26113, helpers at 25001-25014) and re-anchored on Electron's public API plus
the ported settings/protected-store modules. Behaviour is unchanged; only the address
of each dependency moved:

  splice            this module
  $p()              ctx.settings.read()
  X (logger)        ctx.log
  Z (main window)   ctx.mainWindow()
  p (electron)      ctx.electron
  qp (origin set)   ALLOWED_VOICE_ORIGINS
  Jp(url)           guardOrigin()
  haituoProtectedRead/Write(ctx.settings.cacheFile)  cacheRead/cacheWrite
  HaituoNetwork     ./haituo-network.js
  haituoTranslationFetch   serviceFetch() — `haituo-service-network` session fetch

VOICE-01 (`haituoIsLoopbackHost`, `haituoValidateVoiceEndpoint`) existed only inside
the splice — js/haituo-settings.js never carried it — so both functions are lifted
verbatim below and run on every transcribe path through `transcribe()`.

Each surface is registered twice from one implementation: as an `ipcMain` channel (for
preload / child code such as js/caisheng-webview-preload.js) and as a bridge route (for
injected page code, which has no require() and no ipcRenderer). That is what keeps the
two entry points from drifting apart.
*/
const crypto = require('node:crypto');

// qp in the splice: the only non-app origins allowed to drive translation and voice.
const ALLOWED_VOICE_ORIGINS = new Set(['web.whatsapp.com', 'web.telegram.org']);

/* ------------------------------------------------------------------ VOICE-01 (verbatim) */
function haituoIsLoopbackHost(hostname) {
    // VOICE-01: plaintext HTTP is acceptable only for a local model server
    // (whisper.cpp and friends bind loopback); anything else must be HTTPS
    // so the Authorization header and audio never travel in cleartext.
    const host = String(hostname || ``).toLowerCase().replace(/^\[|\]$/gu, ``);
    return host === `localhost` || host === `::1` || host === `0:0:0:0:0:0:0:1` || /^127(?:\.\d{1,3}){3}$/u.test(host);
}

function haituoValidateVoiceEndpoint(raw) {
    const base = String(raw).trim().replace(/\/+$/u, ``).replace(/\/(chat\/completions|audio\/transcriptions)$/u, ``);
    const parsed = new URL(base);
    if ((parsed.protocol !== `https:` && !(parsed.protocol === `http:` && haituoIsLoopbackHost(parsed.hostname))) || parsed.username || parsed.password || parsed.search || parsed.hash) throw Error(`语音 API 地址格式错误：仅支持 HTTPS，或本机回环地址（localhost/127.0.0.1）的 HTTP 本地服务`);
    return `${base}/audio/transcriptions`;
}

/* ------------------------------------------------------------------- page-side hooks */
// VOICE-02/03/04 + the retention bounds of VOICE-05. Byte-for-byte the string the splice
// handed to executeJavaScript: only audio blobs over 256 bytes and under 100MB become data
// URLs, the queue resets on every capture session even when the hook stays installed, and
// both the entry count (6) and the retained bytes (25MB) are bounded.
const VOICE_CAPTURE_INSTALL_SCRIPT = `(()=>{try{window.__haituoVoiceCaptureActive=!0;window.__haituoVoiceBlobs=[];window.__haituoVoiceBlobBytes=0;if(window.__haituoVoiceBlobHook)return;window.__haituoVoiceBlobHook=!0;const native=URL.createObjectURL.bind(URL);URL.createObjectURL=function(blob){try{if(window.__haituoVoiceCaptureActive===!0&&blob instanceof Blob&&blob.size>256&&blob.size<=104857600&&String(blob.type||"").startsWith("audio/")){const reader=new FileReader;reader.onload=()=>{try{const value=String(reader.result||"");if(!value||window.__haituoVoiceCaptureActive!==!0)return;const list=window.__haituoVoiceBlobs||[];if((window.__haituoVoiceBlobBytes||0)+value.length>26214400)return;window.__haituoVoiceBlobBytes=(window.__haituoVoiceBlobBytes||0)+value.length;list.push({dataUrl:value,mimeType:blob.type,at:Date.now()});while(list.length>6)list.shift()}catch{}};reader.readAsDataURL(blob)}}catch{}return native(blob)}}catch{}})()`;
const VOICE_DRAIN_SCRIPT = `(()=>{const list=window.__haituoVoiceBlobs||[];const now=Date.now();while(list.length){const item=list[0];if(!item||now-item.at>30000){list.shift();continue}return list.shift()||null}return null})()`;
// VOICE-05: the hook stays installed for later captures but must stop converting (and
// retaining) background audio the moment this capture is over.
const VOICE_CAPTURE_CLEANUP_SCRIPT = `(()=>{window.__haituoVoiceCaptureActive=!1;window.__haituoVoiceBlobs=[];window.__haituoVoiceBlobBytes=0})()`;

/* ------------------------------------------------------------------------- installation */
function install(ctx) {
  const electron = ctx.electron;
  const settings = ctx.settings;
  const log = ctx.log || console;
  const clipboard = require('./haituo-clipboard.js');
  const isMainProfile = ctx.profile === 'signal-main';

  const wired = [];
  const record = (kind, name) => {
    wired.push(`${kind}:${name}`);
  };

  // ---- origin guard (Jp in the splice) -------------------------------------
  function guardOrigin(rawUrl) {
    let hostname = ``;
    try {
      hostname = new URL(rawUrl).hostname;
    } catch {}
    const protocol = (() => {
      try {
        return new URL(rawUrl).protocol;
      } catch {
        return ``;
      }
    })();
    if (protocol !== `file:` && hostname !== `localhost` && hostname !== `127.0.0.1` && !ALLOWED_VOICE_ORIGINS.has(hostname)) throw Error(`不允许的翻译请求来源`);
  }
  const frameUrl = event => String((event && event.senderFrame && event.senderFrame.url) || ``);

  // ---- translation cache ---------------------------------------------------
  // The splice kept one encrypted cache file per profile (appData/Haituo/
  // translation-cache[.<profile>].json). js/haituo-settings.js already resolves that
  // exact path as `cacheFile`, so voice results stay shared with the translate domain.
  const CACHE_LIMIT = 2000;
  let cacheObject = null;
  function trimCache() {
    if (!cacheObject || typeof cacheObject !== `object` || Array.isArray(cacheObject)) return;
    const entries = Object.entries(cacheObject);
    if (entries.length <= CACHE_LIMIT) return;
    // Keep the newest translations; every save rewrites and re-encrypts the
    // whole file, so an unbounded map gets slower and larger forever.
    entries.sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0));
    cacheObject = Object.fromEntries(entries.slice(0, CACHE_LIMIT));
  }
  function loadCache() {
    if (cacheObject) return cacheObject;
    cacheObject = settings && settings.cacheFile ? protectedRead(settings.cacheFile, {}) : {};
    trimCache();
    return cacheObject;
  }
  function saveCache() {
    trimCache();
    if (!settings || !settings.cacheFile) return;
    protectedWrite(settings.cacheFile, cacheObject);
  }
  function protectedRead(file, fallback) {
    try {
      return ctx.protectedStore.read(file, fallback);
    } catch (error) {
      log.warn(`voice: protected cache read failed: ${String(error?.message || error)}`);
      return fallback;
    }
  }
  function protectedWrite(file, value) {
    try {
      return ctx.protectedStore.write(file, value);
    } catch (error) {
      log.warn(`voice: protected cache write failed: ${String(error?.message || error)}`);
      return false;
    }
  }

  // ---- provider fetch (haituoTranslationFetch in the splice) -------------------
  // Transcription posts multipart FormData and reads `.text`, not a JSON completion, so it uses
  // the service session directly with its own error wording — exactly as the splice did. The JSON
  // wrapper `Yp` (HaituoNetwork.requestJSON, one attempt) belongs to the translate/screenshot paths.
  function serviceFetch(url, init) {
    // Main renderer intentionally intercepts HTTP(S). Keep that policy intact;
    // trusted service calls use a separate memory-only session with OS proxy support.
    return electron.session.fromPartition(`haituo-service-network`).fetch(url, init);
  }

  /* ---------------------------------------------------------------- caisheng:transcribe-audio */
  async function transcribeAudio(payload, event) {
    guardOrigin(frameUrl(event));
    const config = settings.read();
    const preferredVoiceProvider = typeof config.voiceTranscriptionProvider === `string` ? config.voiceTranscriptionProvider : `groq`;
    const groqKey = typeof config.groqApiKey === `string` ? config.groqApiKey.trim() : ``;
    const openAIKey = String(config.openaiVoiceApiKey ?? config.apiKey ?? ``).trim().replace(/^Bearer\s+/iu, ``);
    const kepplKey = typeof config.kepplApiKey === `string` ? config.kepplApiKey.trim() : ``;
    const kepplEndpoint = typeof config.kepplEndpoint === `string` ? config.kepplEndpoint.trim() : ``;
    if (!kepplKey && !groqKey && !openAIKey) throw Error(`请先填写Keppl、Groq或OpenAI语音识别 API Key`);
    if (preferredVoiceProvider === `openai` && !openAIKey) throw Error(`请在设置中填写 OpenAI API Key 并保存`);
    if (preferredVoiceProvider === `groq` && !groqKey) throw Error(`请在设置中填写 Groq API Key 并保存`);
    // A page that reached this over haituo-bridge:///call/<name> can only carry JSON, so js/haituo-signal-voice.js
    // sends the audio as base64 — the same shape the WhatsApp voice path already used (a dataUrl read at
    // caisheng-webview-preload.js:1559). `bytes` stays supported: 1.6.9's preload handed a typed array straight to
    // ipcRenderer.invoke (old-preload.js:21965), and the screenshot and child paths still do.
    const bytes = payload?.base64 ? Buffer.from(String(payload.base64), `base64`) : Buffer.from(payload?.bytes ?? []);
    if (!bytes.length || bytes.length > 104857600) throw Error(`语音文件为空或超过100MB`);
    const digest = crypto.createHash(`sha256`).update(bytes).digest(`hex`);
    const cache = loadCache();
    const key = `voice\0${preferredVoiceProvider}\0${config.openaiVoiceEndpoint ?? config.endpoint ?? ``}\0${config.openaiVoiceModel || ``}\0${crypto.createHash(`sha256`).update(preferredVoiceProvider === `openai` ? openAIKey : groqKey).digest(`hex`)}\0${digest}`;
    if (cache[key]?.text) return { text: cache[key].text, cached: !0 };
    const errors = [];
    const transcribe = async (url, key, model, provider) => {
      const form = new FormData();
      form.append(`model`, model), form.append(`response_format`, `json`), form.append(`file`, new Blob([ bytes ], {
        type: typeof payload?.mimeType === `string` && payload.mimeType ? payload.mimeType : `audio/ogg`
      }), typeof payload?.fileName === `string` && payload.fileName ? payload.fileName : `voice.ogg`);
      // VOICE-01: every outbound transcription call goes through the endpoint rule,
      // so a remote http:// address can never carry the Authorization header in clear.
      const endpoint = haituoValidateVoiceEndpoint(url);
      const response = await serviceFetch(endpoint, {
        method: `POST`, headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(6e4)
      });
      if (!response.ok) {
        const error = Error(response.status === 401 || response.status === 403 ? `${provider}认证失败（HTTP ${response.status}），请检查当前 API 地址与 API Key 是否匹配、密钥是否有效，并保存设置后重试` : `${provider}语音识别失败：HTTP ${response.status}`);
        let code = ``;
        try {
          const body = await response.json();
          const raw = String(body?.error?.code || body?.error?.type || ``);
          if (/^[a-zA-Z0-9_-]{1,80}$/u.test(raw)) code = raw;
        } catch {}
        error.message += `；地址：${endpoint}；语音模型：${model}${code ? `；服务错误：${code}` : ``}`;
        error.status = response.status;
        throw error;
      }
      const text = String((await response.json())?.text ?? ``).trim();
      if (!text) throw Error(`${provider}未返回转写文字`);
      return text;
    };
    let text = ``, provider = ``;
    if (preferredVoiceProvider === `keppl` && kepplKey && kepplEndpoint) try {
      text = await transcribe(kepplEndpoint, kepplKey, typeof config.kepplModel === `string` && config.kepplModel.trim() ? config.kepplModel.trim() : `whisper-large-v3`, `Keppl`), provider = `keppl`;
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) throw error;
      errors.push(error instanceof Error ? error.message : String(error));
    }
    if (!text && preferredVoiceProvider === `openai` && openAIKey) try {
      const endpoint = String(config.openaiVoiceEndpoint ?? config.endpoint ?? ``).trim() || `https://api.openai.com/v1`;
      text = await transcribe(endpoint, openAIKey, config.openaiVoiceModel || `gpt-4o-mini-transcribe`, `OpenAI`), provider = `openai-${config.openaiVoiceModel || `gpt-4o-mini-transcribe`}`;
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) throw error;
      errors.push(error instanceof Error ? error.message : String(error));
    }
    if (!text && preferredVoiceProvider === `openai` && openAIKey && !config.openaiVoiceModel) try {
      const endpoint = String(config.openaiVoiceEndpoint ?? config.endpoint ?? ``).trim() || `https://api.openai.com/v1`;
      text = await transcribe(endpoint, openAIKey, `whisper-1`, `OpenAI Whisper`), provider = `openai-whisper-1`;
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) throw error;
      errors.push(error instanceof Error ? error.message : String(error));
    }
    if (!text && preferredVoiceProvider === `groq` && groqKey) try {
      text = await transcribe(`https://api.groq.com/openai/v1`, groqKey, `whisper-large-v3-turbo`, `Groq`), provider = `groq-whisper-large-v3-turbo`;
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) throw error;
      errors.push(error instanceof Error ? error.message : String(error));
    }
    if (!text) throw Error(errors.join(`；`) || `语音识别失败`);
    cache[key] = { text, provider, updatedAt: Date.now() }, saveCache();
    return { text, provider, cached: !1 };
  }

  /* -------------------------------------------------------------- caisheng:capture-voice-media */
  async function captureVoiceMedia(payload, event) {
    guardOrigin(frameUrl(event));
    if (typeof payload?.muteOnly === `boolean`) {
      const contents = event.sender;
      const state = contents.__haituoVoiceMuteState || { count: 0, previouslyMuted: contents.isAudioMuted() };
      if (payload.muteOnly) {
        if (!state.count) state.previouslyMuted = contents.isAudioMuted();
        state.count += 1;
        contents.setAudioMuted(!0);
      } else {
        state.count = Math.max(0, state.count - 1);
        if (!state.count) contents.setAudioMuted(state.previouslyMuted);
      }
      contents.__haituoVoiceMuteState = state;
      return { ok: !0 };
    }
    const contents = event.sender, debug = contents.debugger, attachedHere = !debug.isAttached();
    const x = Math.max(0, Math.floor(Number(payload?.x) || 0)), y = Math.max(0, Math.floor(Number(payload?.y) || 0));
    if (attachedHere) debug.attach(`1.3`);
    const candidates = new Map, cleanup = async () => {
      debug.removeListener(`message`, onMessage);
      try { await debug.sendCommand(`Network.setCacheDisabled`, { cacheDisabled: !1 }); } catch {}
      try { await debug.sendCommand(`Network.disable`); } catch {}
      if (attachedHere && debug.isAttached()) try { debug.detach(); } catch {}
    };
    let resolveResult, finished = !1;
    const result = new Promise(resolve => { resolveResult = value => { if (!finished) finished = !0, resolve(value); }; });
    const onMessage = async (event, method, params) => {
      if (method === `Network.responseReceived`) {
        const mime = String(params.response?.mimeType || ``).toLowerCase(), url = String(params.response?.url || ``), type = String(params.type || ``);
        if (type === `Media` || mime.startsWith(`audio/`) || /(?:audio|voice|ptt|\.opus|\.ogg|\.mp3|\.m4a|\.wav)(?:[/?#]|$)/iu.test(url)) candidates.set(params.requestId, { mime, url });
        return;
      }
      if (method !== `Network.loadingFinished` || !candidates.has(params.requestId)) return;
      try {
        const body = await debug.sendCommand(`Network.getResponseBody`, { requestId: params.requestId }), bytes = body.base64Encoded ? Buffer.from(body.body, `base64`) : Buffer.from(body.body);
        if (bytes.length > 256 && bytes.length <= 104857600) resolveResult({ ok: !0, bytes, mimeType: candidates.get(params.requestId)?.mime || `audio/ogg` });
      } catch {}
    };
    debug.on(`message`, onMessage);
    try {
      await contents.executeJavaScript(VOICE_CAPTURE_INSTALL_SCRIPT, !0).catch(() => {});
      await debug.sendCommand(`Network.enable`, { maxTotalBufferSize: 104857600, maxResourceBufferSize: 104857600 }), await debug.sendCommand(`Network.setCacheDisabled`, { cacheDisabled: !0 });
      contents.focus(), contents.sendInputEvent({ type: `mouseMove`, x, y }), contents.sendInputEvent({ type: `mouseDown`, x, y, button: `left`, clickCount: 1 }), contents.sendInputEvent({ type: `mouseUp`, x, y, button: `left`, clickCount: 1 });
      const blobResult = (async () => {
        for (let attempt = 0; attempt < 72; attempt += 1) {
          await new Promise(resolve => setTimeout(resolve, 250));
          const captured = await contents.executeJavaScript(VOICE_DRAIN_SCRIPT, !0).catch(() => null);
          if (captured?.dataUrl) {
            const base64 = String(captured.dataUrl).split(`,`)[1] || ``, bytes = Buffer.from(base64, `base64`);
            if (bytes.length > 256) return { ok: !0, bytes, mimeType: captured.mimeType || `audio/ogg` };
          }
        }
        return { ok: !1 };
      })();
      const value = await Promise.race([ result, blobResult, new Promise(resolve => setTimeout(() => resolve({ ok: !1 }), 18e3)) ]);
      return value;
    } finally {
      // The hook stays installed for later captures, but it must not
      // keep converting background audio to data URLs (or retain it)
      // once this capture is over.
      try { await contents.executeJavaScript(VOICE_CAPTURE_CLEANUP_SCRIPT, !0); } catch {}
      await cleanup();
    }
  }

  /* ------------------------------------------------------------ caisheng:activate-voice-control */
  async function activateVoiceControl(payload, event) {
    guardOrigin(frameUrl(event));
    const x = Math.max(0, Math.floor(Number(payload?.x) || 0)), y = Math.max(0, Math.floor(Number(payload?.y) || 0));
    event.sender.focus(), event.sender.sendInputEvent({ type: `mouseMove`, x, y }), event.sender.sendInputEvent({ type: `mouseDown`, x, y, button: `left`, clickCount: 1 }), await new Promise(resolve => setTimeout(resolve, 35)), event.sender.sendInputEvent({ type: `mouseUp`, x, y, button: `left`, clickCount: 1 });
    return { ok: !0 };
  }

  /* ------------------------------------------------------------- caisheng:read-clipboard-image */
  // Lifted from the same splice block (old-main.js 25890): the image never leaves the main
  // process except as a bounded base64 PNG for the sender that asked for it.
  async function readClipboardImage(_payload, event) {
    guardOrigin(frameUrl(event));
    const image = await clipboard.readImage(electron);
    if (!image || image.isEmpty()) return null;
    const png = image.toPNG();
    if (!png?.length || png.length > 32 * 1024 * 1024) return null;
    return { type: `image/png`, name: `haituo-clipboard-${Date.now()}.png`, base64: png.toString(`base64`) };
  }

  /* ------------------------------------------------------------------------ registration */
  // One implementation, two surfaces. A page reaches these through window.Haituo.call(name)
  // (haituo-bridge:///call/<name>, or the caisheng:bridge ipc route boot installs); preload and
  // child code still invoke the original channel names.
  const SURFACES = [
    ['caisheng:transcribe-audio', 'transcribe-audio', transcribeAudio],
    ['caisheng:capture-voice-media', 'capture-voice-media', captureVoiceMedia],
    ['caisheng:activate-voice-control', 'activate-voice-control', activateVoiceControl],
    ['caisheng:read-clipboard-image', 'read-clipboard-image', readClipboardImage],
  ];
  for (const [channel, route, impl] of SURFACES) {
    // The splice called removeHandler first so a reload of our layer could not leave a stale
    // handler behind; ipcMain.removeHandler is safe when nothing is registered.
    try {
      electron.ipcMain.removeHandler(channel);
    } catch {}
    try {
      electron.ipcMain.handle(channel, async (event, payload) => impl(payload, event));
      record('ipc', channel);
    } catch (error) {
      log.error(`voice: channel ${channel} not registered: ${String(error?.message || error)}`);
    }
    try {
      ctx.bridge.addRoute(route, async (payload, event) => impl(payload, event));
      record('route', route);
    } catch (error) {
      log.error(`voice: bridge route ${route} not registered: ${String(error?.message || error)}`);
    }
  }

  // Child profiles do not own the settings file, the safeStorage key or the overlay windows:
  // in the splice every such call forwarded to the main process over the child IPC channel
  // (`process.send({type:'haituo-*'})`). That plumbing belongs to haituo-child-routes.js, so
  // until it lands a child voice call fails loudly instead of silently doing nothing.
  if (!isMainProfile) {
    log.warn('voice: child profile — transcription routes need the child IPC forwarder (haituo-child-routes) and will report unavailable');
  }

  return wired;
}

module.exports = {
  install,
  // Exported for scripts/voice-endpoint.test.cjs and scripts/voice-capture-hook.test.cjs:
  // the regression suites execute the real production strings and the real VOICE-01 rule
  // instead of slicing them out of a bundle.
  haituoIsLoopbackHost,
  haituoValidateVoiceEndpoint,
  VOICE_CAPTURE_INSTALL_SCRIPT,
  VOICE_CAPTURE_CLEANUP_SCRIPT,
  VOICE_DRAIN_SCRIPT,
};
