"use strict";
// P0-01/P2-11: report real user gestures (record-button clicks) to the main
// process so the media permission gate can distinguish "user just clicked
// record" from silent probes. before-input-event alone is not reliably
// delivered inside webviews, so the page reports pointer/key activity too.
try {
    const haituoGestureIpc = require("electron").ipcRenderer;
    const haituoReportGesture = event => { if (!event?.isTrusted) return; try { haituoGestureIpc.send("haituo-user-gesture"); } catch {} };
    addEventListener("pointerdown", haituoReportGesture, { passive: !0, capture: !0 });
    addEventListener("keydown", haituoReportGesture, { passive: !0, capture: !0 });
} catch {}
// Translation-only layout transaction. Never observe or continuously write scrollTop.
function haituoTranslationScroller(node) {
    for(let parent=node?.parentElement;parent;parent=parent.parentElement) {
        const css=getComputedStyle(parent);
        if(/^(auto|scroll)$/.test(css.overflowY) && parent.clientHeight>0)return parent;
    }
    return null;
}
function haituoKeepTranslationPosition(node, update) {
    const root=haituoTranslationScroller(node);
    if(!root || !root.isConnected)return update();
    const bounds=root.getBoundingClientRect();
    const atBottom=root.scrollHeight-root.clientHeight-root.scrollTop<=24;
    const candidates=root.querySelectorAll('.module-message,[data-testid="message"],.message-in,.message-out,[data-id]');
    const anchor=[...candidates].find(item=>{const r=item.getBoundingClientRect();return r.bottom>bounds.top&&r.top<bounds.bottom});
    const top=anchor?.getBoundingClientRect().top, oldTop=root.scrollTop;
    const identity=anchor?.getAttribute('data-id')||anchor?.id;
    const oldAnchor=root.style.getPropertyValue('overflow-anchor'),priority=root.style.getPropertyPriority('overflow-anchor');
    const oldBehavior=root.style.getPropertyValue('scroll-behavior'),behaviorPriority=root.style.getPropertyPriority('scroll-behavior');
    root.style.setProperty('overflow-anchor','none','important');
    root.style.setProperty('scroll-behavior','auto','important');
    try {
        const result=update();
        if(!root.isConnected)return result;
        if(atBottom)root.scrollTop=Math.max(0,root.scrollHeight-root.clientHeight);
        else if(anchor?.isConnected && (anchor.getAttribute('data-id')||anchor.id)===identity) {
            const delta=anchor.getBoundingClientRect().top-top;
            if(Math.abs(delta)>.5)root.scrollTop+=delta;
        } else root.scrollTop=oldTop;
        return result;
    } finally {
        oldAnchor?root.style.setProperty('overflow-anchor',oldAnchor,priority):root.style.removeProperty('overflow-anchor');
        oldBehavior?root.style.setProperty('scroll-behavior',oldBehavior,behaviorPriority):root.style.removeProperty('scroll-behavior');
    }
}

// Apply only to WhatsApp. The stable account seed never enters HTTP headers.
// This partitions Canvas text readback; it does not spoof OS/GPU or change audio.
const haituoProfileArg = process.argv.find(value => /^--haituo-canvas-profile=[a-f0-9]{64}$/.test(value));
if (haituoProfileArg && (location.hostname === 'web.whatsapp.com' || (process.argv.includes('--haituo-environment-fixture') && location.protocol === 'file:'))) {
    const profileSeed = haituoProfileArg.split('=')[1];
    require('electron').contextBridge.executeInMainWorld({
        func: function(seed) {
            const tagged = new WeakSet();
            const ctxProto = CanvasRenderingContext2D.prototype;
            const read = ctxProto.getImageData;
            const put = ctxProto.putImageData;
            const getContext = HTMLCanvasElement.prototype.getContext;
            const bytes = seed.match(/../g).map(value => parseInt(value,16));
            for (const name of ['fillText','strokeText']) {
                const original = ctxProto[name];
                ctxProto[name] = function(...args) { const result=Reflect.apply(original,this,args);tagged.add(this.canvas);return result; };
            }
            const protectedCanvas = canvas => tagged.has(canvas) && canvas.width>0 && canvas.height>0 && canvas.width<=1024 && canvas.height<=512;
            const noise = image => {
                // Touch RGB only, on opaque pixels: transparent pixels and alpha are preserved.
                let index=0;
                for(let offset=0;offset<image.data.length && index<bytes.length*8;offset+=4) {
                    if(image.data[offset+3]!==255)continue;
                    image.data[offset] ^= (bytes[Math.floor(index/8)] >>> (index%8)) & 1; index++;
                }
                return image;
            };
            ctxProto.getImageData = function(...args) {
                const result=Reflect.apply(read,this,args);
                return protectedCanvas(this.canvas) ? noise(result) : result;
            };
            const copy = canvas => {
                const source=Reflect.apply(getContext,canvas,['2d']);
                if(!source)return canvas;
                const image=noise(Reflect.apply(read,source,[0,0,canvas.width,canvas.height]));
                const clone=document.createElement('canvas');clone.width=canvas.width;clone.height=canvas.height;
                Reflect.apply(put,Reflect.apply(getContext,clone,['2d']),[image,0,0]);return clone;
            };
            for(const name of ['toDataURL','toBlob']) {
                const original=HTMLCanvasElement.prototype[name];
                HTMLCanvasElement.prototype[name]=function(...args) {
                    return Reflect.apply(original,protectedCanvas(this)?copy(this):this,args);
                };
            }
        }, args: [profileSeed]
    });
}


const {ipcRenderer: ipcRenderer, webFrame: webFrame} = require("electron"), HAN = /[\u3400-\u9fff]/u, busy = new WeakSet, recentSends = new WeakMap, voiceProcessed = new WeakSet;

let panel, settingsPanel, translatorFooter, backTranslationPreview, backTranslationTimer, backTranslationWatchdog, quickClearTimer, panelPreferencePendingUntil = 0, localPanelPreference = null, backTranslationGeneration = 0, backTranslationExpectedText = "", backTranslationOutgoingMatches = 0, backTranslationComposer = null, activeComposer, quickComposerSyncLock = 0, chineseConfirmBypassUntil = 0, recentAction = {
    key: "",
    at: 0
}, settings = {
    provider: "google-free",
    inputTranslationProvider: "google-free",
    chatTranslationProvider: "google-free",
    voiceTranscriptionProvider: "groq",
    apiKey: "",
    openaiApiKeys: [],
    openaiApiProfiles: [],
    groqApiKey: "",
    deepLApiKey: "",
    kepplApiKey: "",
    kepplEndpoint: "",
    kepplModel: "whisper-large-v3",
    endpoint: "",
    model: "gpt-4.1-mini",
    region: "",
    targetLanguage: "en",
    blockChineseOutgoing: !0,
    accountLabelColor: "#30343b",
    chatTextColor: "",
    outgoingBubbleColor: "",
    incomingBubbleColor: "",
    incomingBubbleLinked: !0,
    chatTextGradientIndex: 0,
    outgoingBubbleGradientIndex: 0,
    chatFontSize: 15,
    darkTheme: !1,
    hideTranslationBox: !1,
    translationMode: "normal",
    efficiencyMode: !1,
    translateShortcut: "triple-space",
    refreshShortcut: "ctrl-r",
    shortcut: "ctrl-r"
    ,backTranslationEnabled: !0
    ,autoTranslateIncoming: !0
    ,groupBackTranslationEnabled: !0
    ,telegramTranslationEnabled: !1
    ,translationProxyEnabled: !1
    ,translationProxyPool: ""
};

let whatsappDarkObserver, whatsappDarkTimer;

let haituoAppliedWhatsAppMode, haituoAppliedWhatsAppBody;
function forceWhatsAppDarkTheme() {
    if (!isWhatsApp() || !document.documentElement) return;
    const mode = settings.nativeTheme === "light" ? "light" : "dark";
    if (haituoAppliedWhatsAppMode === mode && haituoAppliedWhatsAppBody === document.body) return;
    haituoAppliedWhatsAppMode = mode;
    haituoAppliedWhatsAppBody = document.body;
    document.documentElement.classList.toggle("dark",mode === "dark");
    document.documentElement.classList.toggle("light",mode === "light");
    document.documentElement.dataset.theme = mode;
    document.documentElement.style.colorScheme = mode;
    if (document.body) {
        document.body.classList.toggle("dark",mode === "dark");
        document.body.classList.toggle("light",mode === "light");
        document.body.dataset.theme = mode;
    }
    try {if (localStorage.getItem("theme") !== JSON.stringify(mode)) localStorage.setItem("theme",JSON.stringify(mode));} catch {}
}
forceWhatsAppDarkTheme();

function applyWhatsAppMessageAppearance() {}

function applyWhatsAppWelcomeSurface() {}

function exposeWhatsAppLoginBackground() {}

function applyWhatsAppComposerSurface() {}

function applyChatColor() {
    if (!document.documentElement) return;
    forceWhatsAppDarkTheme();
    let style = document.getElementById("haituo-native-message-appearance");
    if (!style) {style=document.createElement("style");style.id="haituo-native-message-appearance";(document.head||document.documentElement).append(style);}
    const text = (isTelegram()?'.bubbles .message .translatable-message,.Message .text-content,.message-list-item .text-content,':'')+'#main .selectable-text,#main [data-testid="selectable-text"],#main [data-testid="msg-text"],#main [data-testid="conversation-text"],.haituo-wa-message-translation,.haituo-voice-result';
    const size=Math.max(6,Math.min(24,Number(settings.chatFontSize)||15));
    let css=`${text}{font-size:${size}px!important;line-height:1.4!important}`;
    if (/^#[0-9a-f]{6}$/i.test(settings.chatTextColor||"")) css+=`${text},#main .selectable-text *,#main [data-testid="selectable-text"] *{color:${settings.chatTextColor}!important;-webkit-text-fill-color:${settings.chatTextColor}!important}`;
    for (const [direction,color] of [["incoming",settings.incomingBubbleColor],["outgoing",settings.outgoingBubbleColor]]) {
        if (!/^#[0-9a-f]{6}$/i.test(color||"")) continue;
        // WhatsApp's current bubbles and tails use WDS variables. Keep the old
        // variables too for accounts still served the previous web interface.
        css+=`:root,html body #app{--WDS-systems-bubble-surface-${direction}:${color}!important;--${direction}-background:${color}!important;--${direction}-background-deeper:${color}!important}`;
        const oldDirection=direction==='incoming'?'in':'out';
        css+=`#app .message-${oldDirection} [data-testid="msg-container"],#app .message-${oldDirection} [data-testid="msg-container"]>div{background-color:${color}!important;background-image:none!important}`;
    }
    if (style.textContent!==css) style.textContent=css;
}


function applyTranslatorTheme() {
    if (!document.documentElement) return;
    const dark=settings.nativeTheme!=="light",bg=dark?"#202020":"#ffffff",fg=dark?"#eeeeee":"#202020",field=dark?"#303030":"#f3f3f3",edge=dark?"#555555":"#c6c6c6";
    let style=document.getElementById("haituo-native-translator-theme");
    if(!style){style=document.createElement("style");style.id="haituo-native-translator-theme";(document.head||document.documentElement).append(style);}
    const css=`#haituo-whatsapp-translator,#haituo-api-settings{color-scheme:${dark?"dark":"light"};background:${bg}!important;background-image:none!important;color:${fg}!important;-webkit-text-fill-color:${fg}!important;border:1px solid ${edge}!important;box-shadow:none!important}#haituo-whatsapp-translator :is(strong,label,span),#haituo-api-settings :is(strong,label,span){color:${fg}!important;-webkit-text-fill-color:${fg}!important}#haituo-whatsapp-translator :is(button,input,select,textarea),#haituo-api-settings :is(button,input,select,textarea){background:${field}!important;background-image:none!important;color:${fg}!important;-webkit-text-fill-color:${fg}!important;border-color:${edge}!important}#haituo-whatsapp-translator textarea::placeholder{color:${dark?"#bbbbbb":"#666666"}!important;-webkit-text-fill-color:${dark?"#bbbbbb":"#666666"}!important}#haituo-whatsapp-translator.haituo-collapsed{background:transparent!important;border:0!important;box-shadow:none!important}#haituo-whatsapp-translator.haituo-collapsed button{background:#306de1!important;color:#fff!important;-webkit-text-fill-color:#fff!important}body:has([data-testid=media-viewer],[data-testid=media-editor],[role=dialog][aria-modal=true]) :is(#haituo-whatsapp-translator,#haituo-backtranslation-preview,#haituo-whatsapp-quick-input){display:none!important;visibility:hidden!important;opacity:0!important;pointer-events:none!important}`;
    if(style.textContent!==css) style.textContent=css;
}


ipcRenderer.on("caisheng:translation-config-changed", (event, next) => {
    if (next && "object" == typeof next && !(Number.isSafeInteger(next.__v)&&next.__v<settings.__v)) {
        const localHidden = settings.hideTranslationBox, localBlock = settings.blockChineseOutgoing;
        settings = { ...settings, ...next, ...haituoPendingValues() };
        settings.chatTextGradientIndex = 0;
        settings.outgoingBubbleGradientIndex = 0;
        settings.incomingBubbleLinked !== !1 && (settings.incomingBubbleColor = settings.outgoingBubbleColor);
        localPanelPreference = null;
        if(!!localHidden !== !!settings.hideTranslationBox){panel?.remove();panel=null;if(findComposer())showPanel(findComposer());}
        haituoSyncTranslationPolicy(); applyChatColor(), applyTranslatorTheme(), haituoSyncOutgoingControls(), haituoSyncChatPreview();
        if (isTelegram() && settings.telegramTranslationEnabled !== !0) { panel?.remove(), panel = null, hidePanels(), hideBackTranslation(); }
    }
});

let haituoSaveQueue = Promise.resolve(), haituoSaveRevision = 0;
const haituoPendingSettings = new Map();
function haituoPendingValues() { return Object.fromEntries([...haituoPendingSettings].map(([key, entry]) => [key, entry.value])); }
function haituoSyncOutgoingControls() {
    const quick = document.getElementById("haituo-whatsapp-quick-input");
    if (quick) quick.placeholder = settings.translateShortcut === "triple-space" ? "输入中文后按 Enter 翻译并填入，确认后回车发送；Shift+Enter 换行；连续三次空格仅翻译" : "输入中文后按 Enter 翻译并填入，确认后回车发送；Shift+Enter 换行";
    const send = panel?.querySelector('[data-haituo-translate-action="send"]');
    if (send) send.textContent = settings.blockChineseOutgoing ? "翻译并发送" : "直接发送";
    const block = panel?.querySelector('[data-haituo-block-chinese]');
    if (block) block.checked = !!settings.blockChineseOutgoing;
}

async function refreshSettings() {
    try {
        const wasHidden = !!settings.hideTranslationBox;
        const e = await ipcRenderer.invoke("caisheng:get-translation-config");
        e && "object" == typeof e && !(Number.isSafeInteger(e.__v)&&e.__v<settings.__v) && (settings = {
            ...settings,
            ...e, ...haituoPendingValues()
        }), settings.targetLanguage || (settings.targetLanguage = "en"), 
        localPanelPreference = null,
        haituoSyncTranslationPolicy(), applyChatColor(), applyTranslatorTheme(), haituoSyncOutgoingControls(), haituoSyncChatPreview(), wasHidden !== !!settings.hideTranslationBox && (panel?.remove(), panel = null, findComposer() && showPanel(findComposer()));
    } catch {}
}

async function saveSettings(e) {
    const revision = ++haituoSaveRevision;
    for (const [key, value] of Object.entries(e)) haituoPendingSettings.set(key, { revision, value });
    Object.prototype.hasOwnProperty.call(e, "hideTranslationBox") && (panelPreferencePendingUntil = Date.now() + 3000);
    settings = { ...settings, ...e };
    haituoSyncTranslationPolicy(); applyChatColor(); applyTranslatorTheme(); haituoSyncOutgoingControls();
    const operation = haituoSaveQueue.then(() => ipcRenderer.invoke("caisheng:set-translation-config", e));
    haituoSaveQueue = operation.catch(() => {});
    try { await operation; }
    catch (error) {
        for (const key of Object.keys(e)) if (haituoPendingSettings.get(key)?.revision === revision) haituoPendingSettings.delete(key);
        await refreshSettings();
        toast(`设置保存失败：${error instanceof Error ? error.message : String(error)}`, !0);
        return !1;
    }
    for (const key of Object.keys(e)) if (haituoPendingSettings.get(key)?.revision === revision) haituoPendingSettings.delete(key);
    haituoSyncOutgoingControls();
    return !0;
}

function isWhatsApp() {
    return /(^|\.)web\.whatsapp\.com$/i.test(location.hostname);
}

function isTelegram() {
    return /(^|\.)web\.telegram\.org$/i.test(location.hostname);
}

// Telegram translation ships OFF: every translation surface stays dormant until
// the user turns on "Telegram 翻译" in HaiTuo settings.
function webTranslationActive() {
    return isWhatsApp() || (isTelegram() && settings.telegramTranslationEnabled === !0);
}

function composerHost(e) {
    if (!(e instanceof Element)) return null;
    if (e.closest("footer")) return e.closest("footer");
    return isTelegram() ? e.closest(".input-container,.input-message-container,.input-field,.chat-input-container,.chat") : null;
}

function isTelegramGroupChat() {
    if (!isTelegram()) return !1;
    if (document.querySelector(".bubbles .peer-title")) return !0;
    const status = document.querySelector(".topbar .person .status,.topbar .status,.person .status");
    return /(?:成员|members?|订阅者|subscribers?)/iu.test(String(status?.textContent || ""));
}

function isWhatsAppGroupConversation() {
    const root=document.querySelector('#main');
    const header=root?.querySelector('header,[data-testid="conversation-header"]');
    const title=haituoWAStableTitle(header), selected=root?.ownerDocument?.querySelector('#pane-side [aria-selected="true"]');
    const row=root?.querySelector('[data-id]:not([data-id=""])'), firstId=row?.getAttribute?.('data-id')||'';
    const jid=/^(?:true|false)_([^_]+@(g\.us|c\.us|s\.whatsapp\.net|lid))_/i.exec(firstId);
    const previous=isWhatsAppGroupConversation.active;
    const same=previous && root===previous.root && title===previous.title &&
        !(selected&&previous.selected&&selected!==previous.selected) &&
        (header===previous.header || !!(firstId&&firstId===previous.firstId));
    const record=group=>{isWhatsAppGroupConversation.active={root,header,title,selected:selected||(same&&previous.selected),firstId,group};return group};
    if(jid)return record(jid[2].toLowerCase()==='g.us');
    if(root?.querySelector('[data-id*="@g.us_"],header [data-icon="default-group"],header [data-testid="default-group"]'))return record(true);
    if(same&&previous.group)return true;
    const lines=String(header?.innerText||'').split(/\r?\n/u).slice(1);
    if(lines.some(line=>/(?:\+\d[\d ()-]{4,}.*[,，、].*\+\d)|(?:^|\s)\d+\s*(?:members?\b|位成员|名成员)/iu.test(line)))return record(true);
    const metas = document.querySelectorAll('#main [data-pre-plain-text]');
    for (let i = metas.length - 1; i >= 0 && i >= metas.length - 40; i -= 1) {
        const meta = metas[i];
        if (meta.closest('.message-out')) continue;
        const body = meta.querySelector('.selectable-text,[data-testid="selectable-text"],[data-testid="msg-text"]');
        if (!body) continue;
        const author = [ ...meta.querySelectorAll('span[dir="auto"]') ].find(span => {
            if (span.closest('.haituo-wa-message-translation,.haituo-voice-result,.selectable-text,[data-testid="selectable-text"],[data-testid="msg-text"],[data-testid="quoted-message"]')) return !1;
            if (span.closest('[data-testid*="forward" i],[data-icon*="forward" i]')) return !1;
            return !!String(span.textContent || "").trim();
        });
        if (author) return record(true);
    }
    return record(false);
}

// Use the chat title only: the next header line can change from members to "typing".
function haituoWAStableTitle(header){
 const label=header?.querySelector?.('[data-testid="conversation-info-header-chat-title"],[data-testid="conversation-header-title"],span[title]');
 return String(label?.getAttribute?.('title')||label?.textContent||header?.innerText||header?.textContent||'').trim().split(/\r?\n/u)[0].trim();
}

function isGroupConversation() {
    if (isTelegram()) return isTelegramGroupChat();
    if (isWhatsApp()) return isWhatsAppGroupConversation();
    return !1;
}

// 群组回译 governs group chats; 接收回译 governs one-to-one chats.
function haituoMessageTranslationOn(node) {
    if (!webTranslationActive()) return false;
    const outgoing=!!node?.closest('.message-out,.bubble.is-out,[data-is-outgoing="true"]');
    if (outgoing) return settings.backTranslationEnabled !== false && (!isGroupConversation() || settings.groupBackTranslationEnabled !== false);
    return incomingTranslationOn();
}
let haituoTranslationPolicyEpoch=0, haituoTranslationPolicySignature;
function haituoSyncTranslationPolicy() {
    const signature=JSON.stringify([settings.autoTranslateIncoming!==false,settings.backTranslationEnabled!==false,settings.groupBackTranslationEnabled!==false,haituoMessageTarget()]);
    if(signature===haituoTranslationPolicySignature)return;
    haituoTranslationPolicySignature=signature;haituoTranslationPolicyEpoch++;
    if(settings.backTranslationEnabled===false)hideBackTranslation();
    for(const row of document.querySelectorAll('#main [data-id],.bubbles [data-mid]')) {
        if(haituoMessageTranslationOn(row))continue;
        row.querySelectorAll('.haituo-wa-message-translation,.haituo-wa-translation-error').forEach(node=>node.remove());
        for(const key of ['haituoTranslationDone','haituoTranslationPending','haituoTranslationRetryAt','haituoTranslationRetryCount','haituoAttachmentMiss'])delete row.dataset[key];
    }
    window.dispatchEvent(new Event('haituo-translation-policy-change'));
}
function incomingTranslationOn() {
    return ((isGroupConversation() ? settings.groupBackTranslationEnabled : settings.autoTranslateIncoming) !== !1) && webTranslationActive();
}

function recentMessageNodes() {
    const selector = isTelegram() ? '.bubbles [data-mid],.bubbles .bubble' : '[data-testid="msg-container"],.message-in,.message-out';
    return [ ...document.querySelectorAll(selector) ];
}

function editable(e) {
    return e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e instanceof HTMLElement && e.isContentEditable;
}

function usableComposer(e) {
    if (!editable(e) || !e.isConnected || !composerHost(e)) return !1;
    const t = e.getBoundingClientRect(), n = getComputedStyle(e);
    return t.width > 80 && t.height > 10 && n.display !== "none" && n.visibility !== "hidden";
}

function composerFrom(e) {
    if (!(webTranslationActive() && e instanceof Element)) return null;
    const t = e.closest('[contenteditable="true"],[contenteditable="plaintext-only"],textarea,input');
    return t && usableComposer(t) ? t : null;
}

function findComposer() {
    const e = composerFrom(document.activeElement);
    if (e) return e;
    const selector = isTelegram()
        ? 'footer textarea,footer input,footer [contenteditable="true"],.input-message-input[contenteditable="true"],.input-field [contenteditable="true"],.chat-input-container [contenteditable="true"]'
        : 'footer textarea,footer input,footer [contenteditable="true"][role="textbox"],footer [contenteditable="plaintext-only"][role="textbox"],footer [data-lexical-editor="true"][contenteditable="true"],footer [contenteditable="true"]';
    const t = [ ...document.querySelectorAll(selector) ].filter(usableComposer);
    return t.sort((e, t) => t.getBoundingClientRect().bottom - e.getBoundingClientRect().bottom)[0] || null;
}

let clipboardImagePasteBusy = !1;

async function readClipboardImageFile() {
    const payload = await ipcRenderer.invoke("caisheng:read-clipboard-image");
    if (!payload?.base64) return null;
    const bytes = Uint8Array.from(atob(payload.base64), e => e.charCodeAt(0));
    return new File([ bytes ], payload.name || "haituo-clipboard.png", {
        type: payload.type || "image/png",
        lastModified: Date.now()
    });
}

document.addEventListener("paste", event => {
    if (!webTranslationActive() || clipboardImagePasteBusy) return;
    const composer = composerFrom(event.target) || findComposer();
    if (!composer || event.clipboardData?.files?.length || [ ...event.clipboardData?.items || [] ].some(e => "file" === e.kind)) return;
    const hasText = !!String(event.clipboardData?.getData("text/plain") || event.clipboardData?.getData("text/html") || "").trim();
    hasText || (event.preventDefault(), event.stopPropagation());
    setTimeout(async () => {
        try {
            const file = await readClipboardImageFile();
            if (!file) return;
            const transfer = new DataTransfer();
            transfer.items.add(file), clipboardImagePasteBusy = !0;
            composer.focus(), composer.dispatchEvent(new ClipboardEvent("paste", {
                clipboardData: transfer,
                bubbles: !0,
                cancelable: !0,
                composed: !0
            }));
        } catch {} finally {
            clipboardImagePasteBusy = !1;
        }
    }, 0);
}, !0);

let telegramChineseApplied = !1;

function localizeTelegramLogin() {
    if (!isTelegram()) return;
    document.documentElement.lang = "zh-CN";
    const chineseLink = [ ...document.querySelectorAll("button,a,[role=button]") ].find(e => /使用简体中文继续/.test(String(e.textContent || "")));
    if (chineseLink && !telegramChineseApplied) {
        telegramChineseApplied = !0, chineseLink.click();
        return;
    }
    const exact = new Map([ [ "Sign in to Telegram", "登录 Telegram" ], [ "Please confirm your country code and enter your phone number.", "请确认国家/地区代码并输入手机号码。" ], [ "Country", "国家/地区" ], [ "Phone Number", "手机号码" ], [ "NEXT", "下一步" ], [ "LOG IN BY QR CODE", "使用二维码登录" ], [ "LOG IN BY PASSKEY", "使用通行密钥登录" ] ]);
    for (const node of document.querySelectorAll("h1,h2,h3,p,label,button,a,span")) {
        const source = String(node.textContent || "").replace(/\s+/g, " ").trim(), replacement = exact.get(source);
        replacement && node.children.length === 0 && (node.textContent = replacement);
    }
}

localizeTelegramLogin(), document.addEventListener("DOMContentLoaded", localizeTelegramLogin, {
    once: !0
}), setInterval(localizeTelegramLogin, 1e3);

function read(e) {
    return (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement ? e.value : e.innerText).replace(/\u00a0/g, " ").replace(/[\u200b-\u200d\ufeff]/g, "");
}

function normalized(e) {
    return e.replace(/\s+/gu, " ").trim();
}

function clearComposer(e) {
    if (e.focus(), e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) {
        const t = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, n = Object.getOwnPropertyDescriptor(t, "value")?.set;
        if (!n) throw new Error("无法清空输入框");
        n.call(e, "");
        e.dispatchEvent(new InputEvent("input", {
            bubbles: !0,
            composed: !0,
            inputType: "deleteContentBackward",
            data: null
        }));
        return;
    }
    const t = getSelection(), n = document.createRange();
    n.selectNodeContents(e), t.removeAllRanges(), t.addRange(n), e.dispatchEvent(new InputEvent("beforeinput", {
        bubbles: !0,
        composed: !0,
        cancelable: !0,
        inputType: "deleteContentBackward",
        data: null
    })), document.execCommand("delete", !1), read(e).trim() && (e.replaceChildren(), 
    e.dispatchEvent(new InputEvent("input", {
        bubbles: !0,
        composed: !0,
        inputType: "deleteContentBackward",
        data: null
    })));
}

function write(e, t) {
    if (e.focus(), e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) {
        const n = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, o = Object.getOwnPropertyDescriptor(n, "value")?.set;
        if (!o) throw new Error("无法同步输入框状态");
        return o.call(e, t), e.dispatchEvent(new InputEvent("input", {
            bubbles: !0,
            composed: !0,
            inputType: "insertText",
            data: t
        })), void e.dispatchEvent(new Event("change", {
            bubbles: !0,
            composed: !0
        }));
    }
    const n = getSelection(), o = document.createRange();
    o.selectNodeContents(e), n.removeAllRanges(), n.addRange(o);
    if (document.execCommand("insertText", !1, t) && read(e).trim() === t.trim() || (e.textContent = t, 
    e.dispatchEvent(new InputEvent("input", {
        bubbles: !0,
        composed: !0,
        inputType: "insertReplacementText",
        data: null
    }))), read(e).trim() === `${t}${t}`.trim()) {
        const o = document.createRange();
        o.selectNodeContents(e), n.removeAllRanges(), n.addRange(o), document.execCommand("insertText", !1, t);
    }
}

function toast(e, t = !1) {
    document.getElementById("haituo-translation-toast")?.remove();
    const n = document.createElement("div");
    n.id = "haituo-translation-toast", n.textContent = e, Object.assign(n.style, {
        position: "fixed",
        right: "20px",
        bottom: "82px",
        zIndex: 2147483647,
        padding: "10px 16px",
        borderRadius: "8px",
        color: "#fff",
        background: t ? "#c63d3d" : "#202a3b"
    }), document.body.append(n), setTimeout(() => n.remove(), 2600);
}

async function copyTranslationText(e, label = "译文") {
    const t = String(e || "").trim();
    if (!t) return;
    try {
        await navigator.clipboard.writeText(t);
    } catch {
        const e = document.createElement("textarea");
        e.value = t, e.style.position = "fixed", e.style.opacity = "0", document.body.append(e), e.select(), document.execCommand("copy"), e.remove();
    }
    toast(`${label}已复制`);
}

function selectedPageText() {
    const selection = window.getSelection?.();
    if (!selection || selection.isCollapsed || selection.rangeCount < 1) return "";
    return String(selection.toString() || "");
}

document.addEventListener("keydown", e => {
    if (!("c" === String(e.key || "").toLowerCase() && (e.ctrlKey || e.metaKey) && !e.altKey)) return;
    const text = selectedPageText();
    if (!text) return;
    e.preventDefault(), e.stopPropagation(), e.stopImmediatePropagation(), copyTranslationText(text, "所选文字");
}, !0);

function translationAction(e, t, n, icon = "📋") {
    const o = document.createElement("button");
    return o.type = "button", o.textContent = icon, o.title = t, o.setAttribute("aria-label", t), Object.assign(o.style, {
        margin: "0",
        padding: "0",
        width: "30px",
        minWidth: "30px",
        height: "28px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        border: "0",
        borderRadius: "6px",
        background: "transparent",
        color: "inherit",
        cursor: "pointer",
        userSelect: "none",
        fontSize: "16px",
        lineHeight: "1"
    }), [ "pointerdown", "mousedown", "mouseup", "dblclick" ].forEach(e => o.addEventListener(e, e => {
        e.preventDefault(), e.stopPropagation(), e.stopImmediatePropagation();
    }, !0)), o.addEventListener("click", e => {
        e.preventDefault(), e.stopPropagation(), e.stopImmediatePropagation(), n(e);
    }, !0), o;
}

async function translate(e) {
    const t = e.trim();
    if (!HAN.test(t)) return t;
    const n = await ipcRenderer.invoke("caisheng:translate", {
        text: t,
        targetLanguage: settings.targetLanguage || "en",
        provider: settings.inputTranslationProvider || "google-free",
        purpose: "input"
    });
    if (!n || "string" != typeof n.text || !n.text.trim()) throw new Error("翻译服务未返回结果");
    return polishOutgoingEnglish(t, n.text.trim());
}

function polishOutgoingEnglish(source, text) {
    return text;
}

async function translateMessage(e, t = !1, messageId, attachmentOnly = !1, n = haituoMessageTarget()) {
    const context = recentMessageNodes().slice(-10).map(node => String(node.innerText || node.textContent || "").trim()).filter(Boolean).join("\n").slice(-6000), o = await ipcRenderer.invoke("caisheng:translate", {
        text: e,
        targetLanguage: n,
        provider: t ? "smart-retranslate" : settings.chatTranslationProvider || "google-free",
        purpose: "chat",
        localMessageRecord: false,
        apiKey: settings.apiKey,
        groqApiKey: settings.groqApiKey,
        deepLApiKey: settings.deepLApiKey,
        context,
        forceRefresh: !!t,
        messageId, attachmentOnly
    });
    if (o?.notFound) return "";
    if (!o || "string" != typeof o.text || !o.text.trim()) throw new Error("消息回译失败");
    return o.text.trim();
}

function formatMessageParagraphs(source, translation) {
    const paragraphs = String(source || "").replace(/\r\n/g, "\n").split(/\n\s*\n+/u).map(part => part.trim()).filter(Boolean);
    const output = String(translation || "").trim();
    if (paragraphs.length < 2 || !output) return output;
    const existing = output.split(/\n\s*\n+/u).map(part => part.trim()).filter(Boolean);
    if (existing.length === paragraphs.length) return existing.join("\n\n");
    const lines = output.split(/\n+/u).map(part => part.trim()).filter(Boolean);
    if (lines.length === paragraphs.length) return lines.join("\n\n");
    const flat = output.replace(/\s*\n\s*/gu, " ").trim();
    const candidates = [ ...flat.matchAll(/[。！？；;!?]|\.(?=\s|$)/gu) ].map(match => match.index + match[0].length);
    if (candidates.length < paragraphs.length - 1)
        candidates.push(...[ ...flat.matchAll(/\s+/gu) ].map(match => match.index));
    const sorted = [ ...new Set(candidates) ].sort((a, b) => a - b);
    const total = paragraphs.reduce((sum, part) => sum + part.length, 0);
    let sourceLength = 0, previous = 0;
    const parts = [];
    for (let index = 0; index < paragraphs.length - 1; index += 1) {
        sourceLength += paragraphs[index].length;
        const target = Math.round(flat.length * sourceLength / total);
        const remainingCuts = paragraphs.length - index - 2;
        const remaining = sorted.filter(position => position > previous + 1 && position < flat.length);
        const available = remaining.filter((position, candidateIndex) => remaining.length - candidateIndex - 1 >= remainingCuts);
        if (!available.length) return output;
        const boundary = available.reduce((best, position) => Math.abs(position - target) < Math.abs(best - target) ? position : best);
        parts.push(flat.slice(previous, boundary).trim());
        previous = boundary;
    }
    parts.push(flat.slice(previous).trim());
    return parts.every(Boolean) ? parts.join("\n\n") : output;
}

async function translateVoiceText(e, message) {
    const targetLanguage = haituoMessageTarget(e,message);
    const result = await ipcRenderer.invoke("caisheng:translate", { text: e, targetLanguage, provider: settings.chatTranslationProvider || "google-free", purpose: "chat" });
    if (!result || "string" != typeof result.text || !result.text.trim()) throw new Error("语音文字翻译未返回结果");
    return result.text.trim();
}

function showBackTranslationText(e, t = !1) {
    const n = activeComposer?.isConnected ? activeComposer : findComposer(), o = n?.getBoundingClientRect();
    backTranslationPreview || (backTranslationPreview = document.createElement("div"), backTranslationPreview.id = "haituo-backtranslation-preview", Object.assign(backTranslationPreview.style, {
        position: "fixed",
        zIndex: 2147483647,
        padding: "7px 10px",
        border: "1px solid #f59e0b",
        borderRadius: "9px",
        color: "#fff",
        background: "#232124",
        boxShadow: "0 6px 18px #0005",
        fontSize: "12px",
        lineHeight: "1.35",
        whiteSpace: "pre-wrap",
        maxHeight: "62px",
        overflow: "auto",
        boxSizing: "border-box"
    }), document.body.append(backTranslationPreview));
    const r = Math.max(12, o?.left ?? 22), a = Math.max(12, innerWidth - (o?.right ?? innerWidth - 22));
    backTranslationPreview.style.left = `${r}px`, backTranslationPreview.style.right = `${a}px`, backTranslationPreview.style.width = "auto", backTranslationPreview.style.minHeight = "40px", backTranslationPreview.style.bottom = `${Math.max(68, innerHeight - (o?.top ?? innerHeight - 72) + 7)}px`, backTranslationPreview.style.display = "block", backTranslationPreview.style.borderColor = t ? "#ef4444" : "#f59e0b", backTranslationPreview.textContent = e, backTranslationPreview.classList.add("is-visible"), clearTimeout(backTranslationTimer), backTranslationTimer = t ? setTimeout(hideBackTranslation, 3500) : null;
}

function hideBackTranslation() {
    backTranslationGeneration += 1, backTranslationExpectedText = "", backTranslationOutgoingMatches = 0, backTranslationComposer = null, clearTimeout(backTranslationTimer), clearInterval(backTranslationWatchdog), backTranslationTimer = null, backTranslationWatchdog = null, backTranslationPreview?.remove(), backTranslationPreview = null;
}

function haituoPairQuickComposer(quick, composer, translation) {
    quick && (quick.__haituoPairedComposer = composer ? {
        composer,
        translation: normalized(translation || "")
    } : null);
}

function haituoQuickEmptied(quick) {
    const pair = quick?.__haituoPairedComposer;
    if (quickComposerSyncLock || !pair || String(quick.value || "").trim()) return !1;
    quick.__haituoPairedComposer = null, hideBackTranslation();
    const composer = pair.composer;
    if (!composer?.isConnected) return !1;
    const current = normalized(read(composer));
    if (!current) return !0;
    if (current !== pair.translation) return !1;
    const refocusQuick = document.activeElement === quick;
    haituoWithoutQuickComposerSync(() => clearComposer(composer));
    refocusQuick && quick.isConnected && quick.focus({
        preventScroll: !0
    });
    return !0;
}

function haituoComposerEmptied(composer) {
    if (quickComposerSyncLock || !composer?.isConnected || normalized(read(composer))) return !1;
    const quick = document.getElementById("haituo-whatsapp-quick-input");
    if (!quick || quick.__haituoPairedComposer?.composer !== composer || !String(quick.value || "").trim()) return !1;
    quick.__haituoPairedComposer = null, hideBackTranslation(), quick.value = "";
    return !0;
}

function haituoWithoutQuickComposerSync(action) {
    quickComposerSyncLock += 1;
    try {
        return action();
    } finally {
        quickComposerSyncLock -= 1;
    }
}

let haituoComposerEmptyCheckTimer = 0;
function scheduleComposerEmptyCheck(composer) {
    const deadline = Date.now() + 280;
    clearTimeout(haituoComposerEmptyCheckTimer);
    const tick = () => {
        const current = composer?.isConnected ? composer : findComposer() || activeComposer;
        if (!current || haituoComposerEmptied(current)) return;
        Date.now() < deadline && (haituoComposerEmptyCheckTimer = setTimeout(tick, 40));
    };
    tick();
}

function countMatchingOutgoingMessages(expected) {
    expected = normalized(expected || "");
    if (!expected) return 0;
    const selector = isTelegram() ? ".bubbles .is-out,.bubbles .bubble.is-out" : '[data-testid="msg-container"].message-out,.message-out[data-id],.message-out';
    const messages = [ ...document.querySelectorAll(selector) ].slice(-8);
    return messages.filter(message => normalized(String(message.innerText || message.textContent || "")).includes(expected)).length;
}

function backTranslationWasSent() {
    return !!backTranslationExpectedText && countMatchingOutgoingMessages(backTranslationExpectedText) > backTranslationOutgoingMatches;
}

function hideBackTranslationForSendControl(event) {
    if (!backTranslationPreview || !(event.target instanceof Element)) return;
    const composer = backTranslationComposer?.isConnected ? backTranslationComposer : findComposer() || activeComposer, control = event.target.closest('button,[role="button"],[data-testid="compose-btn-send"],.btn-send');
    if (!control) return;
    const exact = !!control.matches('button[aria-label*="Send" i],button[aria-label*="发送"],button[data-testid="compose-btn-send"],[data-testid="compose-btn-send"],button.btn-send,.btn-send') || !!control.querySelector('span[data-icon="send"],[data-icon="send"],svg[class*="send" i],.icon-send');
    const candidate = composer && sendButtonFor(composer), composerRect = composer?.getBoundingClientRect(), controlRect = control.getBoundingClientRect(), besideComposer = !!composerRect && controlRect.left >= composerRect.right - 24 && controlRect.top < composerRect.bottom + 30 && controlRect.bottom > composerRect.top - 30;
    if (!exact && candidate !== control && !besideComposer) return;
    hideBackTranslation(), setTimeout(hideBackTranslation, 0), setTimeout(hideBackTranslation, 250), setTimeout(hideBackTranslation, 800);
}

function watchBackTranslationComposer() {
    clearInterval(backTranslationWatchdog), backTranslationWatchdog = setInterval(() => {
        if (!backTranslationPreview || !backTranslationExpectedText) return void (clearInterval(backTranslationWatchdog), backTranslationWatchdog = null);
        const composer = backTranslationComposer;
        (!composer?.isConnected || normalized(read(composer)) !== normalized(backTranslationExpectedText) || backTranslationWasSent()) && hideBackTranslation();
    }, 120);
}

async function updateBackTranslation(e, composerHint = null) {
    if (settings.backTranslationEnabled === false) return hideBackTranslation();
    if (!e?.trim()) return;
    const expected = e.trim(), composer = composerHint?.isConnected ? composerHint : activeComposer?.isConnected ? activeComposer : findComposer();
    if (!composer?.isConnected || normalized(read(composer)) !== normalized(expected)) return hideBackTranslation();
    const generation = ++backTranslationGeneration;
    backTranslationExpectedText = expected, backTranslationOutgoingMatches = countMatchingOutgoingMessages(expected), backTranslationComposer = composer;
    showBackTranslationText("正在回译确认…"), watchBackTranslationComposer();
    try {
        let t;
        try {
            t = await Promise.race([ ipcRenderer.invoke("caisheng:translate", {
                text: e,
                targetLanguage: haituoMessageTarget(),
                provider: settings.chatTranslationProvider || "google-free",
                purpose: "chat"
            }), new Promise((e, t) => setTimeout(() => t(new Error("回译线路响应超时")), 1800)) ]);
        } catch {
            if(settings.backTranslationEnabled===false || generation!==backTranslationGeneration)return;
            t = await ipcRenderer.invoke("caisheng:translate", {
                text: e,
                targetLanguage: haituoMessageTarget(),
                provider: "google-free"
            });
        }
        if(generation!==backTranslationGeneration)return;
        if (settings.backTranslationEnabled===false || !backTranslationComposer?.isConnected || normalized(read(backTranslationComposer)) !== normalized(expected)) return hideBackTranslation();
        if (!t?.text?.trim()) throw new Error("回译服务未返回结果");
        showBackTranslationText(`回译：${t.text.trim()}`);
    } catch (e) {
        if(generation!==backTranslationGeneration)return;
        if (settings.backTranslationEnabled===false || !backTranslationComposer?.isConnected || normalized(read(backTranslationComposer)) !== normalized(expected)) return hideBackTranslation();
        showBackTranslationText(`回译失败：${e instanceof Error ? e.message : "请稍后重试"}`, !0);
    }
}

function mediaSendButton() {
    for (const e of [ '[data-testid="media-editor"] button[aria-label*="Send" i]', '[data-testid="media-editor"] [data-icon="send"]', '[role="dialog"] button[aria-label*="Send" i]', '[role="dialog"] [data-icon="send"]' ]) {
        const t = document.querySelector(e), n = t?.closest('button,[role="button"]') || (t instanceof HTMLElement ? t : null);
        if (n) {
            const e = n.getBoundingClientRect(), t = getComputedStyle(n);
            if (e.width > 0 && e.height > 0 && t.display !== "none" && t.visibility !== "hidden") return n;
        }
    }
    return null;
}

function sendButtonFor(e) {
    const m = mediaSendButton();
    if (m) return m;
    const t = composerHost(e) || document;
    const selectors = isTelegram()
        ? [ 'button.btn-send', '.btn-send', 'button[aria-label*="Send" i]', 'button[aria-label*="发送"]', 'button svg[class*="send" i]', 'button .icon-send' ]
        : [ 'button[aria-label*="Send" i]', 'button[aria-label*="发送"]', 'button[data-testid="compose-btn-send"]', '[data-testid="compose-btn-send"]', 'button span[data-icon="send"]', 'span[data-icon="send"]', '[role="button"] [data-icon="send"]' ];
    for (const selector of selectors) {
        const n = t.querySelector(selector), o = n?.closest('button,[role="button"]') || (n instanceof HTMLElement ? n : null);
        if (o) return o;
    }
    return null;
}

async function settleComposer(e, t, allowChinese = !1) {
    for (let n = 0; n < 40; n += 1) {
        await new Promise(e => setTimeout(e, 25));
        const o = findComposer() || e, a = read(o).trim();
        if ((allowChinese || !HAN.test(a)) && normalized(a) === normalized(t)) return o;
        8 !== n && 20 !== n || haituoWithoutQuickComposerSync(() => {
            clearComposer(o), write(o, t);
        });
    }
    throw new Error("输入状态同步失败，未发送");
}

async function sendOnce(e, t, expectedMode = !!settings.blockChineseOutgoing) {
    const n = recentSends.get(e), o = Date.now();
    if (n && n.text === t && o - n.at < 1500) return !1;
    if (expectedMode !== !!settings.blockChineseOutgoing) throw new Error("发送模式已变化，未发送；请重试");
    if (!e.isConnected || normalized(read(e).trim()) !== normalized(t.trim())) throw new Error("输入内容已变化，未发送");
    recentSends.set(e, { text: t, at: o });
    const button = sendButtonFor(e);
    if (button) button.click();
    else {
        e.focus();
        if (!await ipcRenderer.invoke("caisheng:web-native-send")) throw new Error("无法发送，请使用发送按钮");
    }
    return !0;
}

async function run(e, t = null) {
    t = t || findComposer() || activeComposer;
    if (!t) return;
    if (busy.has(t)) return void toast("正在翻译，请稍候…");
    const n = read(t).trim(), outgoingMode = !!settings.blockChineseOutgoing, direct = e && !outgoingMode;
    if (!n) return;
    const o = `${location.hostname}\0${e ? "send" : "replace"}\0${n}`;
    if (!(recentAction.key === o && Date.now() - recentAction.at < 1800)) {
        recentAction = {
            key: o,
            at: Date.now()
        }, busy.add(t), panel?.querySelectorAll('[data-haituo-translate-action]').forEach(e => e.disabled = !0), toast("正在翻译，请稍候…");
        try {
            const o = direct ? n : await translate(n);
            if (!direct && HAN.test(o)) throw new Error("译文仍含中文，已禁止发送");
            if (!t.isConnected || findComposer() !== t || read(t).trim() !== n || e && outgoingMode !== !!settings.blockChineseOutgoing) throw new Error("消息框已变化，未覆盖或发送；请重试");
            haituoWithoutQuickComposerSync(() => {
                clearComposer(t), write(t, o);
            }), await new Promise(e => setTimeout(e, 40)), t = await settleComposer(t, o, direct);
            if (e && !direct && HAN.test(read(t))) throw new Error("原中文未清除，已停止发送");
            e || void (settings.backTranslationEnabled !== !1 && updateBackTranslation(o, t));
            if (e && !await sendOnce(t, o, outgoingMode)) return;
            if (e && (await new Promise(e => setTimeout(e, 350)), read(t).trim() === o.trim())) throw new Error("未确认发送，请点击发送按钮");
            toast(e ? direct ? "已发送原文" : "已翻译并发送" : "已翻译并替换"), e && (hidePanels(), hideBackTranslation());
        } catch (e) {
            recentAction = {
                key: "",
                at: 0
            }, toast(e instanceof Error ? e.message : "翻译失败", !0);
        } finally {
            setTimeout(() => busy.delete(t), 350), panel?.querySelectorAll('[data-haituo-translate-action]').forEach(e => e.disabled = !1);
        }
    }
}

function makeInput(e, t, n = "text") {
    const o = document.createElement("label");
    o.style.display = "flex", o.style.gap = "6px", o.append(document.createTextNode(e));
    const a = document.createElement("input");
    return a.type = n, a.value = settings[t] || "", a.onchange = () => {
        saveSettings({
            [t]: a.value
        });
    }, o.append(a), o;
}

function toggleApiSettings() {
    if (settingsPanel) return settingsPanel.remove(), void (settingsPanel = null);
    settingsPanel = document.createElement("div"), settingsPanel.id = "haituo-api-settings", Object.assign(settingsPanel.style, {
        position: "fixed",
        right: "22px",
        bottom: "130px",
        zIndex: 2147483647,
        display: "grid",
        gap: "7px",
        background: "#fff",
        color: "#111",
        border: "1px solid #ccd3da",
        borderRadius: "10px",
        padding: "10px",
        boxShadow: "0 8px 28px #0004",
        minWidth: "360px",
        maxHeight: "min(72vh, 650px)",
        overflowY: "auto"
    });
    const providerOptions = [ [ "google-free", "Google 免费翻译（默认）" ], [ "openai", "OpenAI" ], [ "deepl", "DeepL" ], [ "groq", "Groq AI" ], [ "deepseek", "DeepSeek AI" ], [ "google-cloud", "Google Cloud" ], [ "mymemory", "MyMemory" ], [ "libre", "LibreTranslate" ], [ "microsoft", "微软翻译" ], [ "qwen", "Qwen" ], [ "glm", "GLM" ] ];
    const makeProviderSelect = (label, key, options = providerOptions) => {
        const wrap = document.createElement("label"), select = document.createElement("select");
        wrap.style.display = "grid", wrap.style.gap = "4px", wrap.append(document.createTextNode(label));
        for (const [value, text] of options) { const option = document.createElement("option"); option.value = value, option.textContent = text, select.append(option); }
        select.value = settings[key] || (key === "voiceTranscriptionProvider" ? "groq" : "google-free");
        select.onchange = () => saveSettings({ [key]: select.value });
        return wrap.append(select), wrap;
    };
    const version = document.createElement("div");
    version.innerHTML = "<strong>海拓 1.5.0 翻译设置</strong>", Object.assign(version.style, { padding: "8px 10px", borderRadius: "7px", fontSize: "13px", lineHeight: "1.45" }), settingsPanel.append(version);
    settingsPanel.append(makeProviderSelect("输入翻译服务", "inputTranslationProvider"), makeProviderSelect("聊天翻译服务", "chatTranslationProvider"), makeProviderSelect("语音转文字服务", "voiceTranscriptionProvider", [ [ "groq", "Groq Whisper（默认）" ], [ "openai", "OpenAI Whisper" ], [ "keppl", "Keppl Whisper" ] ]), makeInput("OpenAI API Key", "apiKey", "password"), makeInput("DeepL API Key", "deepLApiKey", "password"), makeInput("Groq API Key", "groqApiKey", "password"), makeInput("Keppl 音转文 API Key", "kepplApiKey", "password"), makeInput("Keppl 音转文地址", "kepplEndpoint"), makeInput("Keppl 音转文模型", "kepplModel"), makeInput("API 地址", "endpoint"), makeInput("模型", "model"), makeInput("区域", "region")), 
    document.body.append(settingsPanel), applyTranslatorTheme();
    const drawerButton = document.createElement("button"), drawer = document.createElement("div"), rows = document.createElement("div"), add = document.createElement("button");
    drawerButton.type = add.type = "button";
    drawerButton.textContent = "▾ 多 API 调度 · 逐条填写";
    drawerButton.setAttribute("aria-expanded", "false");
    Object.assign(drawer.style, { display: "grid", gap: "7px", maxHeight: "0", overflow: "hidden", transition: "max-height 220ms ease" });
    Object.assign(rows.style, { display: "grid", gap: "6px" });
    add.textContent = "＋ 添加 OpenAI 接口";
    const draftProfiles = [ ...(Array.isArray(settings.openaiApiProfiles) ? settings.openaiApiProfiles : []) ];
    const render = () => {
        rows.replaceChildren();
        draftProfiles.forEach((profile, index) => {
            const row = document.createElement("div"), remove = document.createElement("button");
            Object.assign(row.style, { display: "grid", gap: "5px", border: "1px solid #777777", padding: "7px", borderRadius: "8px" });
            for (const [ field, label, type ] of [ [ "apiKey", "API Key", "password" ], [ "endpoint", "API 地址", "text" ], [ "model", "模型", "text" ] ]) {
                const input = document.createElement("input");
                input.type = type;
                input.placeholder = `接口 ${index + 2} · ${label}`;
                input.value = profile[field] || "";
                input.onchange = () => {
                    draftProfiles[index] = { ...draftProfiles[index], [field]: input.value.trim() };
                    if (draftProfiles[index].apiKey) saveSettings({ openaiApiProfiles: draftProfiles.filter(item => item.apiKey) });
                };
                row.append(input);
            }
            remove.type = "button";
            remove.textContent = "删除";
            remove.onclick = () => {
                draftProfiles.splice(index, 1);
                saveSettings({ openaiApiProfiles: draftProfiles.filter(item => item.apiKey) });
                render();
            };
            row.append(remove);
            rows.append(row);
        });
    };
    add.onclick = () => {
        if (draftProfiles.length >= 11) return toast("最多支持 12 个 OpenAI 接口", !0);
        draftProfiles.push({ apiKey: "", endpoint: "", model: "" });
        render();
        rows.lastElementChild?.querySelector("input")?.focus();
    };
    drawerButton.onclick = () => {
        const expanded = drawerButton.getAttribute("aria-expanded") !== "true";
        drawerButton.setAttribute("aria-expanded", String(expanded));
        drawer.style.maxHeight = expanded ? "480px" : "0";
        drawerButton.textContent = `${expanded ? "▴" : "▾"} 多 API 调度 · 逐条填写`;
    };
    render();
    drawer.append(rows, add);
    settingsPanel.insertBefore(drawerButton, settingsPanel.children[5]);
    drawerButton.after(drawer);
}

function hidePanels() {
    if (translatorFooter?.isConnected) translatorFooter.style.removeProperty("margin-bottom");
    translatorFooter = null;
    panel && (panel.style.display = "none"), settingsPanel && (settingsPanel.remove(), 
    settingsPanel = null);
}

function positionTranslator(composer) {
    if (!panel?.isConnected) return;
    composer = composer?.isConnected ? composer : findComposer();
    if (!composer?.isConnected || !usableComposer(composer) || document.querySelector('[data-testid="media-viewer"],[data-testid="media-editor"],[role="dialog"][aria-modal="true"]')) {
        if (panel.style.display !== "none") panel.style.display = "none";
        if (translatorFooter?.style.getPropertyValue("margin-bottom")) translatorFooter.style.removeProperty("margin-bottom");
        return;
    }
    const footer = composer.closest("footer") || composer;
    if (translatorFooter && translatorFooter !== footer && translatorFooter.isConnected)
        translatorFooter.style.removeProperty("margin-bottom");
    translatorFooter = footer;
    // The actual composer footer shrinks when the media/contact sidebar opens.
    const bounds = footer.getBoundingClientRect();
    const left = Math.max(8, bounds.left + 8);
    const right = Math.min(innerWidth - 8, bounds.right - 8);
    if (settings.hideTranslationBox) {
        footer.style.removeProperty("margin-bottom");
        const input = composer.getBoundingClientRect();
        panel.style.setProperty("left", `${Math.min(innerWidth - 46, Math.max(8, right - 43))}px`, "important");
        panel.style.setProperty("right", "auto", "important");
        panel.style.setProperty("bottom", "auto", "important");
        panel.style.setProperty("top", `${Math.max(4, input.top - 43)}px`, "important");
        panel.style.bottom = "auto";
        return;
    }
    panel.style.top = "auto";
    panel.style.left = `${left}px`;
    panel.style.right = "auto";
    panel.style.width = `${Math.max(0, right - left)}px`;
    panel.style.maxWidth = `${Math.max(0, right - left)}px`;
    panel.style.minWidth = "0";
    panel.style.overflow = "auto";
    const expanded = panel.style.display !== "none";
    if (expanded) {
        const height = Math.ceil(panel.getBoundingClientRect().height);
        const margin = `${height + 3}px`;
        if (footer.style.getPropertyValue("margin-bottom") !== margin)
            footer.style.setProperty("margin-bottom", margin, "important");
        panel.style.bottom = `${Math.max(3, innerHeight - footer.getBoundingClientRect().bottom - height)}px`;
    } else {
        footer.style.removeProperty("margin-bottom");
        const rect = footer.getBoundingClientRect();
        panel.style.width = "38px";
        panel.style.left = `${Math.min(innerWidth - 46, Math.max(left, rect.right - 48))}px`;
        panel.style.bottom = `${Math.max(0, innerHeight - rect.top + 2)}px`;
    }
}

function toggleTranslatorPanel(hidden, composer, event) {
    event?.preventDefault();
    event?.stopPropagation();
    settings.hideTranslationBox = hidden;
    localPanelPreference = hidden;
    panelPreferencePendingUntil = Date.now() + 3000;
    panel?.remove();
    panel = null;
    showPanel(findComposer() || composer);
    saveSettings({ hideTranslationBox: hidden }).catch(error => toast(`翻译框收纳保存失败：${error instanceof Error ? error.message : String(error)}`, !0));
}

function showPanel(e) {
    if (!webTranslationActive()) return;
    if (activeComposer = e, panel) return positionTranslator(e);
    panel = document.createElement("div"), panel.id = "haituo-whatsapp-translator", 
    Object.assign(panel.style, {
        position: "fixed",
        right: "22px",
        bottom: "8px",
        zIndex: 2147483647,
        display: "flex",
        flexDirection: "column",
        flexWrap: "nowrap",
        alignItems: "stretch",
        justifyContent: "flex-start",
        gap: "7px",
        background: (settings.nativeTheme === "light" ? "#ffffff" : "#202020"),
        color: (settings.nativeTheme === "light" ? "#202020" : "#eeeeee"),
        border: "1px solid #777777",
        borderRadius: "10px",
        padding: "8px",
        boxSizing: "border-box",
        width: "min(1100px, calc(100vw - 44px))",
        maxWidth: "calc(100vw - 44px)",
        height: "auto",
        minHeight: "52px",
        boxShadow: "0 8px 28px #0008",
        overflow: "visible"
    });
    if (settings.hideTranslationBox) {
        const restore = document.createElement("button");
        restore.type = "button";
        restore.id = "haituo-wa-translator-toggle";
        restore.textContent = "⌃";
        restore.title = "展开翻译工具栏";
        restore.setAttribute("aria-label", "展开翻译工具栏");
        restore.style.setProperty("all", "initial", "important");
        Object.assign(restore.style, {
            position: "fixed", zIndex: "2147483647", width: "38px", height: "34px",
            borderRadius: "50%", border: "1px solid #306de1", background: "#306de1",
            color: "#ffffff", boxShadow: "0 3px 10px #0006", fontSize: "20px",
            fontWeight: "700", cursor: "pointer", padding: "0", lineHeight: "1"
        });
        for (const [name, value] of Object.entries({ position: "fixed", display: "flex", width: "38px", "min-width": "38px", "max-width": "38px", height: "38px", "min-height": "38px", "max-height": "38px", padding: "0", margin: "0", "border-radius": "50%", "box-sizing": "border-box", "z-index": "2147483647", "background-color": "#306de1", "background-image": "#306de1", color: "#ffffff", "border-color": "#306de1", "align-items": "center", "justify-content": "center" })) restore.style.setProperty(name, value, "important");
        restore.onclick = event => toggleTranslatorPanel(!1, e, event);
        panel = restore;
        document.body.append(panel);
        positionTranslator(e);
        return;
    }
    const t = document.createElement("strong");
    t.textContent = "海拓翻译", Object.assign(t.style, {
        display: "inline-block",
        width: "auto",
        minWidth: "64px",
        whiteSpace: "nowrap",
        flex: "0 0 auto",
        margin: "0"
    });
    const n = document.createElement("select");
    n.setAttribute("aria-label", "目标语言"), Object.assign(n.style, {
        display: "inline-block",
        width: "92px",
        minWidth: "92px",
        height: "34px",
        flex: "0 0 92px",
        margin: "0"
    });
    for (const [e, t] of [["zh-CN", "中文"], ["en", "English"], ["ja", "日本語"], ["ko", "한국어"], ["es", "Español"], ["fr", "法语 · Français"], ["de", "德语 · Deutsch"], ["it", "意大利语 · Italiano"], ["pt", "葡萄牙语 · Português"], ["ru", "俄语 · Русский"], ["ar", "阿拉伯语 · العربية"], ["th", "泰语 · ไทย"], ["vi", "越南语 · Tiếng Việt"], ["id", "印尼语 · Indonesia"], ["ms", "马来语 · Melayu"], ["hi", "印地语 · हिन्दी"], ["tr", "土耳其语 · Türkçe"], ["nl", "荷兰语 · Nederlands"], ["pl", "波兰语 · Polski"], ["uk", "乌克兰语 · Українська"]]) {
        const o = document.createElement("option");
        o.value = e, o.textContent = t, n.append(o);
    }
    n.value = settings.targetLanguage || "en", n.onchange = () => {
        saveSettings({
            targetLanguage: n.value
        });
    };
    const o = document.createElement("button");
    o.type = "button", o.textContent = "API 设置", o.onclick = toggleApiSettings;
    const a = document.createElement("button");
    a.type = "button", a.dataset.haituoTranslateAction = "replace", a.textContent = "翻译并替换", a.onclick = () => {
        quick?.value.trim() ? runQuick(!1, !1) : run(!1);
    };
    const s = document.createElement("button");
    s.type = "button", s.dataset.haituoTranslateAction = "send", s.textContent = "翻译并发送", s.onclick = () => {
        quick?.value.trim() ? runQuick(!1, !0) : run(!0);
    };
    for (const e of [ o, a, s ]) Object.assign(e.style, {
        display: "inline-block",
        width: "auto",
        minWidth: "0",
        height: "34px",
        padding: "0 10px",
        whiteSpace: "nowrap",
        flex: "0 0 auto",
        margin: "0"
    });
    const i = document.createElement("label"), r = document.createElement("input");
    r.type = "checkbox", r.setAttribute("data-haituo-block-chinese", ""), r.checked = !!settings.blockChineseOutgoing, r.onchange = () => {
        saveSettings({
            blockChineseOutgoing: r.checked
        });
    }, i.append(r, document.createTextNode("禁止直接发送中文")), 
    Object.assign(i.style, {
        display: "inline-flex",
        width: "auto",
        alignItems: "center",
        gap: "4px",
        whiteSpace: "nowrap",
        flex: "0 0 auto",
        margin: "0"
    });
    const collapse = document.createElement("button");
    collapse.type = "button", collapse.textContent = "⌄", collapse.title = "收起翻译工具栏", collapse.setAttribute("aria-label", "收起翻译工具栏"), Object.assign(collapse.style, {
        width: "38px",
        height: "38px",
        border: "1px solid #306de1",
        borderRadius: "50%",
        background: "#306de1",
        color: "#ffffff",
        boxShadow: "0 3px 10px #0006",
        fontSize: "18px",
        cursor: "pointer",
        padding: "0"
    }), collapse.onclick = event => {
        toggleTranslatorPanel(!0, e, event);
    };
    const controls = document.createElement("div");
    Object.assign(controls.style, { display: "flex", alignItems: "center", gap: "7px", width: "100%", minWidth: "0" }), controls.append(t, n, o, a, s, i, collapse);
    const quickRow = document.createElement("div"), quick = document.createElement("textarea"), quickTranslate = document.createElement("button"), quickRetranslate = document.createElement("button");
    quick.id = "haituo-whatsapp-quick-input";
    Object.assign(quickRow.style, { display: "grid", gridTemplateColumns: "minmax(220px,1fr) auto auto", gap: "7px", width: "100%" }), Object.assign(quick.style, { minHeight: "42px", maxHeight: "92px", resize: "vertical", borderRadius: "8px", padding: "8px 10px", boxSizing: "border-box" }), quick.placeholder = settings.translateShortcut === "triple-space" ? "输入中文后按 Enter 翻译并填入，确认后回车发送；Shift+Enter 换行；连续三次空格仅翻译" : "输入中文后按 Enter 翻译并填入，确认后回车发送；Shift+Enter 换行";
    quick.addEventListener("input", () => haituoQuickEmptied(quick), !0);
    let quickSpaceCount = 0, quickSpaceAt = 0;
    let quickActionPending = !1;
    const runQuick = async (forceAi, sendAfter = !1) => {
        const source = quick.value.trim(), composer = findComposer() || activeComposer, direct = sendAfter && !forceAi && !settings.blockChineseOutgoing;
        if (!source || !composer || quickActionPending || busy.has(composer)) return;
        const nativeBefore = read(composer), outgoingMode = !!settings.blockChineseOutgoing;
        quickActionPending = !0; busy.add(composer);
        quickTranslate.disabled = quickRetranslate.disabled = a.disabled = s.disabled = !0, toast(direct ? "正在发送原文…" : forceAi ? "正在结合上下文重新翻译…" : "正在翻译…");
        try {
            const context = recentMessageNodes().slice(-10).map(node => String(node.innerText || node.textContent || "").trim()).filter(Boolean).join("\n").slice(-6000), result = direct ? { text: source } : forceAi ? await ipcRenderer.invoke("caisheng:translate", { text: source, targetLanguage: settings.targetLanguage || "en", provider: "smart-retranslate", purpose: "input", apiKey: settings.apiKey, groqApiKey: settings.groqApiKey, deepLApiKey: settings.deepLApiKey, context, forceRefresh: !0 }) : { text: await translate(source) }, translated = String(result?.text || "").trim();
            if (!translated || !direct && HAN.test(translated)) throw new Error("译文仍含中文，未填入消息框");
            if (!composer.isConnected || findComposer() !== composer || read(composer) !== nativeBefore || sendAfter && outgoingMode !== !!settings.blockChineseOutgoing) throw new Error("消息框已变化，未覆盖或发送；请重试");
            haituoWithoutQuickComposerSync(() => {
                clearComposer(composer), write(composer, translated);
            }), await settleComposer(composer, translated, direct), haituoPairQuickComposer(quick, composer, translated);
            if (sendAfter) {
                if (!await sendOnce(composer, translated, outgoingMode)) throw new Error("发送操作过快，请稍候再试");
                let sent = !1;
                for (let attempt = 0; attempt < 14; attempt += 1) {
                    await new Promise(resolve => setTimeout(resolve, 90));
                    const currentComposer = findComposer() || composer;
                    if (!read(currentComposer).trim()) {
                        sent = !0;
                        break;
                    }
                }
                if (!sent) throw new Error("未确认发送，请点击发送按钮重试");
                const currentQuick = document.getElementById("haituo-whatsapp-quick-input");
                currentQuick && (currentQuick.__haituoPairedComposer = null, currentQuick.value = "", currentQuick.dispatchEvent(new Event("input", {
                    bubbles: !0,
                    composed: !0
                }))), hideBackTranslation(), toast(direct ? "已发送原文" : "已翻译并发送");
            } else (settings.backTranslationEnabled !== !1 ? updateBackTranslation(translated, composer) : void 0), toast("已翻译并自动填入上方输入框");
        } catch (error) {
            toast(error instanceof Error ? error.message : "翻译失败", !0);
        } finally {
            quickActionPending = !1; busy.delete(composer);
            quickTranslate.disabled = quickRetranslate.disabled = a.disabled = s.disabled = !1, sendAfter && setTimeout(() => {
                quick.focus({
                    preventScroll: !0
                }), quick.setSelectionRange(quick.value.length, quick.value.length);
            }, 0);
        }
    };
    quick.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing && event.keyCode !== 229) {
            return event.preventDefault(), event.stopPropagation(), quickSpaceCount = 0, void runQuick(!1, !1);
        }
        const shortcut = settings.translateShortcut || "triple-space", key = String(event.key || "").toLowerCase(), shortcutPressed = shortcut === "alt-t" && event.altKey && !event.ctrlKey && !event.shiftKey && key === "t" || shortcut === "ctrl-shift-t" && event.ctrlKey && event.shiftKey && !event.altKey && key === "t" || shortcut === "ctrl-alt-t" && event.ctrlKey && event.altKey && !event.shiftKey && key === "t";
        if (shortcutPressed && !event.isComposing) return event.preventDefault(), event.stopPropagation(), quickSpaceCount = 0, void runQuick(!1);
        if (shortcut === "triple-space" && (event.key === " " || event.code === "Space") && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
            const now = Date.now();
            quickSpaceCount = now - quickSpaceAt < 1200 ? quickSpaceCount + 1 : 1, quickSpaceAt = now;
            if (quickSpaceCount >= 3) return quickSpaceCount = 0, event.preventDefault(), event.stopPropagation(), void runQuick(!1);
            return;
        }
        event.isComposing || event.key === "Process" || (quickSpaceCount = 0);
    }, !0), quickTranslate.type = quickRetranslate.type = "button", quickTranslate.textContent = "翻译", quickRetranslate.textContent = "AI重译", quickRetranslate.title = "AI 重译：忠实原意，精准直译", quickRetranslate.setAttribute("aria-label", "AI 重译"), quickTranslate.onclick = () => runQuick(!1), quickRetranslate.onclick = () => runQuick(!0);
    for (const button of [ quickTranslate, quickRetranslate ]) Object.assign(button.style, { height: "42px", alignSelf: "stretch", padding: "0 14px", whiteSpace: "nowrap" });
    Object.assign(quickRetranslate.style, { width: "auto", minWidth: "68px", padding: "0 12px", borderRadius: "10px", fontSize: "14px", fontWeight: "700", lineHeight: "1" });
    quickRow.append(quick, quickTranslate, quickRetranslate), panel.append(controls, quickRow), document.body.append(panel), haituoSyncOutgoingControls(), positionTranslator(e);
}

function syncPanel(e) {
    activeComposer = e;
    showPanel(e);
    if (panel) panel.style.display = "flex";
    positionTranslator(e);
}

window.addEventListener("resize", () => positionTranslator(findComposer()));

function clearQuickTranslatorAfterSend() {
    const quick = document.getElementById("haituo-whatsapp-quick-input");
    if (!(quick instanceof HTMLTextAreaElement)) return;
    quick.__haituoPairedComposer = null;
    if (!quick.value) return;
    quick.value = "", quick.dispatchEvent(new InputEvent("input", {
        bubbles: !0,
        composed: !0,
        inputType: "deleteContentBackward",
        data: null
    })), quick.dispatchEvent(new Event("change", {
        bubbles: !0
    })), requestAnimationFrame(() => {
        quick.isConnected && (quick.focus({
            preventScroll: !0
        }), quick.setSelectionRange(0, 0));
    });
}

function watchNativeSendAndClearQuick(composerHint) {
    const composer = composerHint?.isConnected ? composerHint : findComposer() || activeComposer;
    if (!composer || !read(composer).trim()) return;
    clearInterval(quickClearTimer);
    let attempts = 0;
    quickClearTimer = setInterval(() => {
        attempts += 1;
        const current = findComposer() || (composer.isConnected ? composer : null);
        if (!current || !read(current).trim()) {
            clearInterval(quickClearTimer), quickClearTimer = void 0, clearQuickTranslatorAfterSend();
            return;
        }
        attempts >= 25 && (clearInterval(quickClearTimer), quickClearTimer = void 0);
    }, 100);
}

function blockChinese(e, t) {
    if (!t || !HAN.test(read(t))) return !1;
    if (!settings.blockChineseOutgoing) {
        if (Date.now() < chineseConfirmBypassUntil) return !1;
        if (window.confirm("检测到消息中包含中文，确定直接发送吗？")) return chineseConfirmBypassUntil = Date.now() + 1800, !1;
        return e.preventDefault(), e.stopPropagation(), e.stopImmediatePropagation(), !0;
    }
    return e.preventDefault(), e.stopPropagation(), e.stopImmediatePropagation(), toast("已禁止发送中文，请先翻译。", !0), !0;
}

document.addEventListener("beforeinput", e => {
    const t = composerFrom(e.target);
    if (t && "insertParagraph" === e.inputType && HAN.test(read(t))) blockChinese(e, t);
    t && /^delete/u.test(String(e.inputType || "")) && scheduleComposerEmptyCheck(t);
}, !0), document.addEventListener("focusin", e => {
    const t = composerFrom(e.target);
    t && syncPanel(t);
}, !0), document.addEventListener("input", e => {
    const t = composerFrom(e.target);
    t && (syncPanel(t), haituoComposerEmptied(t), scheduleComposerEmptyCheck(t), backTranslationExpectedText && normalized(read(t)) !== normalized(backTranslationExpectedText) ? hideBackTranslation() : read(t).trim() || hideBackTranslation());
}, !0), document.addEventListener("keyup", e => {
    if ("Backspace" === e.key || "Delete" === e.key) {
        const t = composerFrom(e.target);
        t && scheduleComposerEmptyCheck(t);
    }
}, !0), document.addEventListener("cut", e => {
    const t = composerFrom(e.target);
    t && scheduleComposerEmptyCheck(t);
}, !0), document.addEventListener("click", e => {
    if (!(webTranslationActive() && e.target instanceof Element)) return;
    if (e.target.closest('[data-testid="media-editor"],[role="dialog"]')) return;
    settings.hideTranslationBox || composerFrom(e.target) || panel?.contains(e.target) || settingsPanel?.contains(e.target) || hidePanels();
    if (e.target.closest('button[aria-label*="Send" i],button[aria-label*="发送"],button[data-testid="compose-btn-send"],[data-testid="compose-btn-send"],span[data-icon="send"],button.btn-send,.btn-send')) {
        const composer = findComposer() || activeComposer;
        hideBackTranslation();
        if (blockChinese(e, composer)) return;
        watchNativeSendAndClearQuick(composer), setTimeout(() => {
            const current = findComposer() || activeComposer;
            (!current || !read(current).trim()) && hideBackTranslation();
        }, 250);
    }
}, !0), document.addEventListener("keydown", e => {
    const t = composerFrom(e.target);
    ("Backspace" === e.key || "Delete" === e.key) && t && scheduleComposerEmptyCheck(t);
    if ("Enter" === e.key && !e.shiftKey) {
        const n = mediaSendButton();
        if (n) return;
        hideBackTranslation();
        if (t && HAN.test(read(t))) {
            if (settings.blockChineseOutgoing) {
                e.preventDefault(), e.stopPropagation(), e.stopImmediatePropagation();
                return void run(!1);
            }
            return void blockChinese(e, t);
        }
        t && read(t).trim() && watchNativeSendAndClearQuick(t);
    }
    const n = e.key.toLowerCase(), o = settings.translateShortcut || "triple-space", a = "alt-t" === o && e.altKey && !e.ctrlKey && !e.shiftKey && "t" === n || "ctrl-shift-t" === o && e.ctrlKey && e.shiftKey && !e.altKey && "t" === n || "ctrl-alt-t" === o && e.ctrlKey && e.altKey && !e.shiftKey && "t" === n;
    if (t && a) return e.preventDefault(), e.stopImmediatePropagation(), void run(!1);
    const s = settings.refreshShortcut || settings.shortcut || "ctrl-r";
    ("ctrl-r" === s && e.ctrlKey && !e.shiftKey && "r" === n || "ctrl-shift-r" === s && e.ctrlKey && e.shiftKey && "r" === n || "f5" === s && "F5" === e.key) && (e.preventDefault(), 
    e.stopImmediatePropagation(), location.reload());
}, !0), document.addEventListener("pointerdown", hideBackTranslationForSendControl, !0), document.addEventListener("submit", () => hideBackTranslation(), !0);

let spaces = 0, spaceAt = 0, lastUnreadCount = null, lastIncomingKey = "", lastUnreadKey = "", incomingReady = !1, lastNativeNotificationAt = 0, zeroUnreadScans = 0, unreadObserverTimer = 0;

window.addEventListener("haituo-wa-native-notification", () => {
    lastNativeNotificationAt = Date.now();
    const count = isTelegram() ? getTelegramUnreadCount() : getWhatsAppUnreadCount(), workspaceId = process.argv.find(e => e.startsWith("--caisheng-web-workspace="))?.slice("--caisheng-web-workspace=".length);
    ipcRenderer.sendToHost("caisheng:unread-count", { count, increased: !0, incomingChanged: !0, authoritative: count > 0, stableZero: !1, archivedExcluded: !1 });
    workspaceId && ipcRenderer.send("caisheng:web-unread-direct", { id: workspaceId, count, increased: !0, incomingChanged: !0, authoritative: count > 0, stableZero: !1, archivedExcluded: !1 });
    reportWhatsAppUnreadRealtime();
});

function installWhatsAppNotificationBridge() {
    webFrame.executeJavaScript(`(()=>{try{if(window.__haituoNotificationBridge)return;window.__haituoNotificationBridge=true;const notify=()=>window.dispatchEvent(new Event("haituo-wa-native-notification"));if(typeof Notification==="function"){const NativeNotification=Notification;window.Notification=new Proxy(NativeNotification,{construct(target,args,newTarget){notify();return Reflect.construct(target,args,newTarget)},apply(target,thisArg,args){notify();return Reflect.apply(target,thisArg,args)}})}const proto=window.ServiceWorkerRegistration&&ServiceWorkerRegistration.prototype;if(proto&&typeof proto.showNotification==="function"&&!proto.__haituoWrapped){const nativeShow=proto.showNotification;Object.defineProperty(proto,"__haituoWrapped",{value:true});proto.showNotification=function(...args){notify();return nativeShow.apply(this,args)}}}catch(e){}})()`).catch(() => {});
}

function getWhatsAppIncomingKey() {
    if (!isWhatsApp() || isWhatsAppArchivedSurface()) return "";
    const items = [ ...document.querySelectorAll('[data-id^="false_"],[data-testid="msg-container"].message-in,.message-in[data-id],.message-in') ];
    const last = items.at(-1);
    if (!last) return "";
    const id = last.getAttribute("data-id") || last.closest("[data-id]")?.getAttribute("data-id") || last.querySelector("[data-id]")?.getAttribute("data-id") || "";
    const text = String(last.innerText || last.textContent || "").trim().slice(-500);
    return `${id}\u0000${text}`;
}

function isWhatsAppArchivedSurface() {
    if (!isWhatsApp()) return !1;
    if (/(?:^|[\/#?])(archive|archived)(?:[\/#?]|$)/iu.test(`${location.pathname}${location.search}${location.hash}`)) return !0;
    for (const node of document.querySelectorAll('h1,h2,h3,[role="heading"]')) {
        if (!(node instanceof HTMLElement)) continue;
        const text = String(node.innerText || node.textContent || "").replace(/\s+/gu, " ").trim();
        if (!/^(?:已归档(?:的)?(?:聊天)?|归档(?:的)?(?:聊天)?|Archived(?: chats?)?)$/iu.test(text)) continue;
        const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
        if (rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.top < 110 && style.display !== "none" && style.visibility !== "hidden") return !0;
    }
    return !1;
}

function getWhatsAppUnreadCount() {
    if (!isWhatsApp() || isWhatsAppArchivedSurface()) return 0;
    let directCount = 0;
    for (const e of document.querySelectorAll('button,[role="button"],[aria-label],[data-testid],[data-icon]')) {
        if (!(e instanceof HTMLElement)) continue;
        const text = String(e.innerText || e.textContent || "").replace(/\s+/gu, " ").trim(), rect = e.getBoundingClientRect();
        if (!text || rect.width <= 0 || rect.height <= 0 || rect.width > 180 || rect.height > 70) continue;
        const labelMatch = text.match(/^(?:未读|Unread)\s*(\d{1,4})$/iu) || String(e.getAttribute("aria-label") || "").match(/(?:未读|unread)[^\d]*(\d{1,4})/iu);
        if (labelMatch) directCount = Math.max(directCount, Number(labelMatch[1]));
    }
    const rows = new Map;
    for (const e of document.querySelectorAll('[data-testid="icon-unread-count"],[data-icon="unread-count"],[aria-label*="unread" i],[aria-label*="未读"],[class*="unread" i]')) {
        const marker = `${e.getAttribute?.("aria-label") || ""} ${e.getAttribute?.("data-testid") || ""} ${e.getAttribute?.("data-icon") || ""} ${e.className || ""}`;
        const text = String(e.textContent || "").trim();
        if (!/unread|未读/iu.test(marker) && !/^\d{1,4}$/u.test(text)) continue;
        const t = e.closest('[role="listitem"],[data-testid="cell-frame-container"],div[tabindex="-1"]') || e;
        if (/(?:已归档|Archived)/iu.test(String(t.innerText || t.textContent || ""))) continue;
        const current = rows.get(t), explicit = /unread|未读/iu.test(marker);
        (!current || explicit) && rows.set(t, e);
    }
    let rowCount = 0;
    for (const [e, fallback] of rows) {
        const t = e.querySelector('[data-testid="icon-unread-count"],[data-icon="unread-count"],[aria-label*="unread message" i],[aria-label*="未读消息"]') || fallback;
        const n = `${t.getAttribute?.("aria-label") || ""} ${t.textContent || ""}`.match(/\d+/u);
        rowCount += n ? Math.max(1, Number(n[0])) : 1;
    }
    let visualBadgeCount = 0;
    const pane = document.querySelector("#pane-side");
    if (pane) for (const marker of pane.querySelectorAll("span")) {
        const value = String(marker.textContent || "").trim();
        if (!/^\d{1,4}$/u.test(value)) continue;
        const row = marker.closest('[role="listitem"],[data-testid="cell-frame-container"],[role="row"],div[tabindex="-1"]');
        if (!row || /(?:已归档|Archived)/iu.test(String(row.innerText || row.textContent || ""))) continue;
        const rect = marker.getBoundingClientRect(), style = getComputedStyle(marker), color = style.backgroundColor;
        if (rect.width >= 12 && rect.width <= 42 && rect.height >= 12 && rect.height <= 42 && style.display !== "none" && style.visibility !== "hidden" && color !== "rgba(0, 0, 0, 0)" && color !== "transparent") visualBadgeCount += Number(value);
    }
    let count = Math.max(directCount, rowCount, visualBadgeCount);
    if (!count) {
        const bodyMatch = String(document.body?.innerText || "").match(/(?:^|\n)\s*(?:未读|Unread)\s+(\d{1,4})(?:\s|$)/imu);
        count = bodyMatch ? Number(bodyMatch[1]) : 0;
    }
    return Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
}

function getTelegramUnreadCount() {
    if (!isTelegram()) return 0;
    let count = 0;
    for (const row of document.querySelectorAll(".chatlist-chat,.chatlist .row,[class*='chatlist-chat']")) {
        for (const badge of row.querySelectorAll("[class*='badge' i],[class*='unread' i]")) {
            const value = String(badge.textContent || "").trim();
            if (!/^\d{1,4}$/u.test(value)) continue;
            const rect = badge.getBoundingClientRect(), style = getComputedStyle(badge);
            if (rect.width <= 0 || rect.height <= 0 || style.display === "none" || style.visibility === "hidden") continue;
            count += Number(value);
            break;
        }
    }
    return count;
}

function getTelegramIncomingKey() {
    if (!isTelegram()) return "";
    const last = [ ...document.querySelectorAll(".bubbles [data-mid]") ].at(-1);
    if (!last) return "";
    return `${last.getAttribute("data-mid") || ""}\u0000${String(last.innerText || last.textContent || "").trim().slice(-500)}`;
}

function getTelegramUnreadKey() {
    if (!isTelegram()) return "";
    const parts = [];
    for (const row of document.querySelectorAll(".chatlist-chat")) {
        const badge = [ ...row.querySelectorAll("[class*='badge' i],[class*='unread' i]") ].find(node => /^\d{1,4}$/u.test(String(node.textContent || "").trim()));
        if (!badge) continue;
        parts.push(`${row.getAttribute("data-mid") || row.innerText?.slice(0, 120) || ""}|${String(badge.textContent || "").trim()}`);
    }
    return parts.join("\n");
}

function webPlatformLabel() {
    return isTelegram() ? "Telegram" : "WhatsApp";
}

function reportWhatsAppUnreadRealtime() {
    if (!(isWhatsApp() || isTelegram())) return;
    clearTimeout(unreadObserverTimer), unreadObserverTimer = setTimeout(() => {
        const count = isTelegram() ? getTelegramUnreadCount() : getWhatsAppUnreadCount(), loaded = !!document.querySelector("#pane-side,[aria-label*='WhatsApp'],[data-testid='chat-list'],.chatlist,.chatlist-container");
        zeroUnreadScans = count === 0 && loaded ? zeroUnreadScans + 1 : 0;
        const increased = lastUnreadCount !== null && count > lastUnreadCount;
        if (count > 0) document.title = `(${count}) ${webPlatformLabel()}`;
        ipcRenderer.sendToHost("caisheng:unread-count", {
            count,
            increased,
            incomingChanged: !1,
            authoritative: !0,
            stableZero: loaded && zeroUnreadScans >= 2,
            archivedExcluded: isWhatsAppArchivedSurface()
        });
        const workspaceId = process.argv.find(e => e.startsWith("--caisheng-web-workspace="))?.slice("--caisheng-web-workspace=".length);
        workspaceId && ipcRenderer.send("caisheng:web-unread-direct", { id: workspaceId, count, increased, authoritative: !0, stableZero: loaded && zeroUnreadScans >= 2, archivedExcluded: isWhatsAppArchivedSurface() });
        lastUnreadCount = count;
    }, 600);
}

function installWhatsAppUnreadObserver() {
    if ((!isWhatsApp() && !isTelegram()) || window.__haituoUnreadObserverInstalled || !document.body) return;
    window.__haituoUnreadObserverInstalled = !0;
    const observer = new MutationObserver(reportWhatsAppUnreadRealtime);
    observer.observe(document.body, { subtree: !0, childList: !0 });
    reportWhatsAppUnreadRealtime();
}

function getWhatsAppUnreadKey() {
    if (!isWhatsApp() || isWhatsAppArchivedSurface()) return "";
    const parts = [];
    for (const row of document.querySelectorAll('#pane-side [role="listitem"],#pane-side [data-testid="cell-frame-container"],#pane-side [role="row"]')) {
        if (/(?:已归档|Archived)/iu.test(String(row.innerText || row.textContent || ""))) continue;
        const markers = [ ...row.querySelectorAll('[data-testid="icon-unread-count"],[data-icon="unread-count"],[aria-label*="unread" i],[aria-label*="未读"],span[dir="auto"]') ].filter(marker => {
            const value = `${marker.getAttribute?.("aria-label") || ""} ${marker.getAttribute?.("data-testid") || ""} ${marker.getAttribute?.("data-icon") || ""} ${marker.textContent || ""}`;
            return /unread|未读/iu.test(value) || /^\s*\d{1,4}\s*$/u.test(marker.textContent || "");
        });
        if (!markers.length) continue;
        parts.push(`${row.getAttribute("data-id") || row.innerText?.slice(0, 120) || ""}|${markers.map(marker => marker.textContent || marker.getAttribute?.("aria-label") || "1").join(",")}`);
    }
    return parts.join("\n");
}

async function getWhatsAppInternalUnreadCount() {
    if (!isWhatsApp()) return 0;
    const value = await webFrame.executeJavaScript(`(()=>{try{
        const number=v=>{v=typeof v==="function"?(()=>{try{return v()}catch{return 0}})():v;v=Number(v);return Number.isFinite(v)&&v>0?Math.floor(v):0};
        const chatId=chat=>String(chat?.id?._serialized||chat?.id?.user||chat?.id||chat?.wid?._serialized||chat?.wid||chat?.__x_id?._serialized||chat?.__x_id||"");
        const unread=chat=>Math.max(number(chat?.unreadCount),number(chat?.__x_unreadCount),number(chat?.unreadMessages),number(chat?.unread));
        const collections=[];
        const add=value=>{if(value&&Array.isArray(value.models)&&value.models.some(chat=>chat&&typeof chat==="object"&&(chat.id||chat.wid||"unreadCount" in chat||"__x_unreadCount" in chat)))collections.push(value)};
        add(window.Store?.Chat);add(window.Store?.ChatCollection);add(window.WWebJS?.Store?.Chat);
        if(!collections.length&&Array.isArray(window.webpackChunkwhatsapp_web_client)){
          window.webpackChunkwhatsapp_web_client.push([["haituo_unread_"+Date.now()],{},req=>{for(const id of Object.keys(req.m||{})){let src="";try{src=String(req.m[id])}catch{}if(!/unreadCount|unreadMessages/.test(src))continue;try{const exp=req(id),queue=[exp,exp?.default];for(const root of queue){if(!root)continue;add(root);for(const item of Object.values(root).slice(0,80))add(item)}}catch{}}}]);
        }
        let aggregate=0;const chats=new Map;
        const archived=chat=>Boolean(chat?.archive||chat?.archived||chat?.isArchived||chat?.__x_archive||chat?.__x_archived||chat?.get?.("archive")||chat?.get?.("archived")||chat?.get?.("isArchived"));
        for(const collection of collections)for(const chat of collection.models||[]){if(archived(chat))continue;const count=unread(chat);if(!count)continue;const id=chatId(chat)||String(chats.size);chats.set(id,Math.max(chats.get(id)||0,count))}
        return [...chats.values()].reduce((sum,count)=>sum+count,0);
    }catch{return 0}})()`).catch(() => 0);
    return Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
}

async function automaticallyLoadVoiceAudio(message, trigger, knownAudio) {
    let audio = message.querySelector("audio"), control = trigger?.closest?.('button,[role="button"]') || trigger;
    const activate = async () => {
        if (!(control instanceof HTMLElement)) return;
        const rect = control.getBoundingClientRect();
        try {
            const result = await ipcRenderer.invoke("caisheng:activate-voice-control", { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
            if (result?.ok) return;
        } catch {}
        const options = { bubbles: !0, cancelable: !0, composed: !0, button: 0, buttons: 1 };
        try { control.dispatchEvent(new PointerEvent("pointerdown", options)); } catch {}
        control.dispatchEvent(new MouseEvent("mousedown", options));
        try { control.dispatchEvent(new PointerEvent("pointerup", { ...options, buttons: 0 })); } catch {}
        control.dispatchEvent(new MouseEvent("mouseup", { ...options, buttons: 0 })), control.click();
    };
    audio ||= [...document.querySelectorAll("audio")].find(a=>(a.currentSrc||a.src) && knownAudio.get(a)!==(a.currentSrc||a.src));
    audio || await activate();
    for (let attempt = 0; attempt < 70; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 150));
        const allAudio = [ ...document.querySelectorAll("audio") ];
        audio = message.querySelector("audio") || allAudio.find(a => (a.currentSrc||a.src) && knownAudio.get(a)!==(a.currentSrc||a.src));
        if (audio) {
            const source = audio.currentSrc || audio.src || audio.querySelector("source")?.src;
            if (source) return audio;
        }
        attempt === 20 && await activate();
    }
    throw new Error("语音文件自动获取失败，请检查网络后重试");
}

async function recordCompleteVoice(audio) {
    const seconds = Number(audio.duration);
    if (!Number.isFinite(seconds) || seconds <= 0) throw Error("未能读取语音时长，请等待下载完成");
    const origin = audio.currentSrc || audio.src, stream = audio.captureStream(), recorder = new MediaRecorder(stream);
    let timer, ended = false, fail, onEnd, onError;
    const chunks = [];
    const done = new Promise((resolve,reject) => {
        fail=reject;recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
        recorder.onerror=()=>reject(Error("音频录制失败"));
        recorder.onstop=()=>ended && chunks.length ? resolve(new Blob(chunks,{type:recorder.mimeType||"audio/webm"})) : reject(Error("语音未录完整"));
        onError=()=>reject(Error("语音播放中断，请重试"));
        onEnd=()=>{ended=audio.ended && Math.abs(audio.currentTime-seconds)<1.5 && (audio.currentSrc||audio.src)===origin;if(recorder.state!=="inactive")recorder.stop();else if(!ended)onError()};
    });
    try {
        audio.addEventListener("ended",onEnd);audio.addEventListener("error",onError);audio.addEventListener("emptied",onError);
        audio.currentTime=0;recorder.start(250);
        timer=setTimeout(()=>fail(Error("等待完整语音超时，请重试")),Math.min(2147483000,Math.ceil(seconds*1000/Math.max(0.1,audio.playbackRate||1))+30000));
        Promise.resolve(audio.play()).catch(onError);
        return await done;
    } finally {
        clearTimeout(timer);audio.removeEventListener("ended",onEnd);audio.removeEventListener("error",onError);audio.removeEventListener("emptied",onError);
        if(recorder.state!=="inactive")recorder.stop();audio.pause();for(const track of stream.getTracks())track.stop();
    }
}
async function fetchVoiceBlob(audio) {
    const source = audio?.currentSrc || audio?.src || audio?.querySelector?.("source")?.src;
    if (source) try {
        const response = await fetch(source,{credentials:"include"});
        if (response.ok && response.status!==206) {const blob=await response.blob();if(blob.size)return blob}
    } catch {}
    if (source) {
        const result=await webFrame.executeJavaScript(`(async()=>{const src=${JSON.stringify(source)};const res=await fetch(src);if(!res.ok||res.status===206)return null;const blob=await res.blob();if(!blob.size)return null;return new Promise((resolve,reject)=>{const r=new FileReader;r.onload=()=>resolve({dataUrl:r.result,type:blob.type});r.onerror=reject;r.readAsDataURL(blob)})})()`).catch(()=>null);
        if(result?.dataUrl){const bytes=Uint8Array.from(atob(result.dataUrl.split(",")[1]),x=>x.charCodeAt(0));if(bytes.length)return new Blob([bytes],{type:result.type||"audio/ogg"})}
    }
    if(typeof audio?.captureStream==="function" && typeof MediaRecorder==="function")return recordCompleteVoice(audio);
    throw Error("无法读取完整语音，请等待这条语音下载完成后重试");
}

function getVoiceMessageMount(message, trigger) {
    let node = trigger?.parentElement, best = message;
    while (node && node !== message) {
        const rect = node.getBoundingClientRect();
        if (!node.matches?.("button,[role=button]") && rect.width >= 180 && rect.height >= 36) best = node;
        node = node.parentElement;
    }
    return best;
}

document.addEventListener("keydown", e => {
    if (composerFrom(e.target) && "triple-space" === (settings.translateShortcut || "triple-space")) if (" " !== e.key && "Space" !== e.code || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.isComposing || 229 === e.keyCode) e.isComposing || "Process" === e.key || (spaces = 0); else {
        const t = Date.now();
        spaces = t - spaceAt < 1200 ? spaces + 1 : 1, spaceAt = t, spaces >= 3 && (spaces = 0, 
        e.preventDefault(), e.stopImmediatePropagation(), run(!1));
    }
}, !0), refreshSettings(), setInterval(() => {
    const domCount = isTelegram() ? getTelegramUnreadCount() : getWhatsAppUnreadCount();
    if (domCount > 0) {
        const expectedTitle = `(${domCount}) ${webPlatformLabel()}`;
        document.title !== expectedTitle && (document.title = expectedTitle), ipcRenderer.sendToHost("caisheng:unread-count", { count: domCount, increased: lastUnreadCount !== null && domCount > lastUnreadCount, incomingChanged: !1, authoritative: !0, stableZero: !1 });
    }
    const t = domCount, incomingKey = isTelegram() ? getTelegramIncomingKey() : getWhatsAppIncomingKey(), unreadKey = isTelegram() ? getTelegramUnreadKey() : getWhatsAppUnreadKey();
        const incomingChanged = incomingReady && (incomingKey && incomingKey !== lastIncomingKey || unreadKey && unreadKey !== lastUnreadKey);
        const e = lastUnreadCount !== null && t > lastUnreadCount || incomingChanged && Date.now() - lastNativeNotificationAt > 2500;
        zeroUnreadScans = t === 0 && !e && !incomingChanged && Date.now() - lastNativeNotificationAt > 6000 ? zeroUnreadScans + 1 : 0;
        ipcRenderer.sendToHost("caisheng:unread-count", {
            count: t,
            increased: e,
            incomingChanged,
            authoritative: !0,
            stableZero: !1,
            archivedExcluded: isWhatsAppArchivedSurface()
    }), lastUnreadCount = t, incomingKey && (lastIncomingKey = incomingKey), unreadKey && (lastUnreadKey = unreadKey), incomingReady = !0, refreshSettings();
}, 1500);

// Own only the message text subtree: expanded text and translation share normal flow.
function haituoWhatsAppTranslationMount(message, roots) {
    let mount = roots.at(-1)?.parentElement;
    while (mount && mount !== message && !roots.every(root => mount.contains(root))) mount = mount.parentElement;
    const metadata = roots.at(-1)?.closest('[data-pre-plain-text]');
    if (metadata && message.contains(metadata) && roots.every(root => metadata.contains(root))) mount = metadata;
    while (mount && mount !== message && /^(inline|contents)$/u.test(getComputedStyle(mount).display)) mount = mount.parentElement;
    if (!mount || !message.contains(mount)) return null;
    for (const root of roots) {
        for (let node = root; node && node !== message; node = node.parentElement) {
            for (const [name, value] of Object.entries({height:'auto','max-height':'none',overflow:'visible','-webkit-line-clamp':'unset'})) node.style.setProperty(name,value,'important');
            if (getComputedStyle(node).display === '-webkit-box') node.style.setProperty('display','block','important');
            // Include outer text wrappers whose fixed height can otherwise clip expanded content.
        }
    }
    // A bounded text flow prevents an inline/grid wrapper from sharing a row with its translation.
    mount.style.setProperty('display','flow-root','important');
    mount.style.setProperty('height','auto','important');
    mount.style.setProperty('max-height','none','important');
    mount.style.setProperty('overflow','visible','important');
    return mount;
}

function haituoWebMessageId(node) {
    return node.getAttribute("data-id") || node.closest("[data-id]")?.getAttribute("data-id") || (isTelegram() ? node.getAttribute("data-mid") : undefined);
}
function haituoCurrentWebMessage(item) {
    return item.e.isConnected && item.e.dataset.haituoTranslationSource === item.n && (!item.target || item.e.dataset.haituoTranslationTarget === item.target) && haituoWebMessageId(item.e) === item.messageId;
}
// 1.6.4 observer reattach mode. Resident/SQLCipher view deliberately disabled.
let haituoLocalBilingualView = null;
if(isWhatsApp()){
    const haituoReportPreloadReady=()=>ipcRenderer.send('haituo-wa-preload-ready',{hooksReady:true,mode:'observer-1.6.4',url:location.href});
    ipcRenderer.on('haituo-wa-preload-probe',haituoReportPreloadReady);
    document.addEventListener('DOMContentLoaded',haituoReportPreloadReady,{once:true});
    window.addEventListener('pageshow',haituoReportPreloadReady);
    haituoReportPreloadReady();
}
function haituoMessageTarget(text, node) {
    if (!node?.closest('.message-out,.bubble.is-out,[data-is-outgoing="true"]')) return "zh-CN";
    const value=String(text).replace(/https?:\/\/\S+|www\.\S+/giu,` `);
    return (value.match(/\p{Script=Han}/gu)||[]).length > (value.match(/[a-z]+(?:['’][a-z]+)?/giu)||[]).length ? settings.targetLanguage || `en` : `zh-CN`;
}
function haituoInstallMessageScanner() {
    if (window.__haituoMessageScannerInstalled) return;
    window.__haituoMessageScannerInstalled = true;
    let e,scrolling=false;
    // Session-only renderer memo; no chat-ID parser or disk cache is involved.
    const sessionTranslations=new Map,accountScope=new URL(window.location.href).searchParams.get('haituoWorkspace')||'isolated-webview';
    const messageContainer=()=>document.querySelector('#main [data-testid="conversation-panel-messages"]')||document.querySelector('#main');
    const conversationScope=()=>{const root=document.querySelector('#main'),header=root?.querySelector('header,[data-testid="conversation-header"]');return haituoWAStableTitle(header)||'current-conversation'};
    const sessionKey=(text,target)=>JSON.stringify([accountScope,conversationScope(),target,String(text).normalize('NFKC').replace(/\s+/gu,' ').trim()]);
    // Resident cache is disabled; use the ordinary 1.6.4 message observer.
    installWhatsAppNotificationBridge(), installWhatsAppUnreadObserver();
    refreshSettings().then(() => {
        const e = findComposer();
        e && syncPanel(e);
    });
    let regionScanBusy = !1, activeRequests=0;
    let retryTimer, retryDue=Infinity;
    const retryAt=when=>{if(when>=retryDue)return;clearTimeout(retryTimer);retryDue=when;
        retryTimer=setTimeout(()=>{retryDue=Infinity;scan()},Math.max(1,when-Date.now()))};
    const waiters=[];
    const reserve=()=>activeRequests<2?(activeRequests++,Promise.resolve()):new Promise(resolve=>waiters.push(resolve));
    const release=()=>{const next=waiters.shift();if(next)next();else activeRequests--};
    const onScreen=item=>{const box=item.e.getBoundingClientRect();return box.height>0&&box.width>0&&box.bottom>72&&box.top<innerHeight-86};
    const t = async (changedNodes=null,cacheOnly=false) => {
        if (regionScanBusy) return;
        regionScanBusy = !0;
        try {
        applyWhatsAppMessageAppearance();
        const messageCandidates = changedNodes || (isTelegram()
            ? [...document.querySelectorAll('.bubbles [data-mid],.bubbles .bubble')].map(node => node.closest('[data-mid]') || node)
            : [...(messageContainer()?.querySelectorAll('[data-id]')||[])]);
        const visibleMessages = [ ...new Set(messageCandidates) ].filter(e => {
            const t = e.getBoundingClientRect();
            return e.isConnected && (isTelegram()||messageContainer()?.contains(e)) && t.width > 0 && t.height > 0 && t.bottom > 72 && t.top < innerHeight - 86;
        });
        // WhatsApp must repair every visible row, including virtual-list replicas.
        // Keep the pre-existing Telegram bound unchanged.
        if(isTelegram())visibleMessages.splice(0,Math.max(0,visibleMessages.length-24));
        for (const e of visibleMessages) {
            const voiceTrigger = e.querySelector('audio,button[aria-label*="voice" i],button[aria-label*="audio" i],button[aria-label*="语音"],button[aria-label*="播放"],[data-icon*="audio-play" i],[data-icon*="ptt" i],[data-testid*="audio" i],[data-testid*="voice" i],[class*="icon-voice" i],.bubble.is-voice');
            if (voiceTrigger && webTranslationActive() && !voiceProcessed.has(voiceTrigger) && !e.querySelector(".haituo-voice-transcribe,.haituo-voice-result")) {
                voiceProcessed.add(voiceTrigger);
                const voiceMount = getVoiceMessageMount(e, voiceTrigger);
                const voice = document.createElement("button");
                voice.type = "button", voice.className = "haituo-voice-transcribe", voice.textContent = "语音转文字并翻译";
                Object.assign(voice.style, { display: "block", marginTop: "6px", border: "0", background: "transparent", color: "inherit", textDecoration: "underline", cursor: "pointer" });
                const rowId=e.getAttribute("data-id")||e.getAttribute("data-mid");
                const sameRow=()=>voice.isConnected && (e.getAttribute("data-id")||e.getAttribute("data-mid"))===rowId;
                let savedTranscript="",transcriptLine=null;
                voice.onclick = async event => {
                    event.preventDefault(), event.stopPropagation(), voice.disabled = !0, voice.textContent = "识别中…";
                    let muteAcquired=false, stage="获取语音";
                    const releaseMute=async()=>{
                        if(muteAcquired){
                            muteAcquired=false;
                            const pause=e.querySelector('button[aria-label*="pause" i],button[aria-label*="暂停"],[data-icon*="audio-pause" i],[data-icon*="ptt-pause" i]');
                            try{(pause?.closest('button,[role="button"]')||pause)?.click()}catch{}
                            try{e.querySelector("audio")?.pause()}catch{}
                            await ipcRenderer.invoke("caisheng:capture-voice-media",{muteOnly:false}).catch(()=>{});
                        }
                    };
                    try {
                        if(!sameRow())return;
                        if(!savedTranscript){
                        await ipcRenderer.invoke("caisheng:capture-voice-media",{muteOnly:true});muteAcquired=true;
                        const control = voiceTrigger.closest?.('button,[role="button"]') || voiceTrigger, rect = control.getBoundingClientRect();
                        const player=e.querySelector("audio"), playing=[...document.querySelectorAll("audio")].filter(a=>!a.paused && (a.currentSrc||a.src));
                        const hasPause=e.querySelector('button[aria-label*="pause" i],button[aria-label*="暂停"],[data-icon*="audio-pause" i],[data-icon*="ptt-pause" i]');
                        const current=player&&(player.currentSrc||player.src||player.querySelector("source[src]")) ? player : (hasPause && playing.length===1 ? playing[0] : null);
                        const beforeCapture=new Map([...document.querySelectorAll("audio")].map(a=>[a,a.currentSrc||a.src]));
                        let captured=null,bytes,mimeType;
                        if(!current)try{captured=await ipcRenderer.invoke("caisheng:capture-voice-media",{x:rect.left+rect.width/2,y:rect.top+rect.height/2})}catch{}
                        if(captured?.ok && captured.bytes?.length){bytes=new Uint8Array(captured.bytes);mimeType=captured.mimeType||"audio/ogg"}
                        else{
                            const audio=current || await automaticallyLoadVoiceAudio(e,voiceTrigger,beforeCapture),blob=await fetchVoiceBlob(audio);
                            bytes=new Uint8Array(await blob.arrayBuffer());mimeType=blob.type||audio.getAttribute("type")||"audio/ogg";
                        }
                        const extension = /webm/iu.test(mimeType) ? "webm" : /mp4|m4a/iu.test(mimeType) ? "m4a" : /mpeg|mp3/iu.test(mimeType) ? "mp3" : /wav/iu.test(mimeType) ? "wav" : "ogg";
                        await releaseMute();
                        if(!sameRow())return;
                        stage="转写";
                        const result = await ipcRenderer.invoke("caisheng:transcribe-audio", { bytes, mimeType, fileName: `voice.${extension}` });
                        if(!sameRow())return;
                        savedTranscript=String(result?.text||"").trim();if(!savedTranscript)throw Error("服务未返回文字");
                        transcriptLine=document.createElement("div");transcriptLine.className="haituo-voice-transcript";
                        transcriptLine.textContent="原文："+savedTranscript;voice.before(transcriptLine);
                        }
                        stage="翻译";voice.textContent = "翻译中…";
                        const result={text:savedTranscript},translated = await translateVoiceText(savedTranscript,e);
                        if(!sameRow())return;
                        const output = document.createElement("div"), transcript = document.createElement("div"), translation = document.createElement("div"), voiceActions = document.createElement("span");
                        output.className = "haituo-voice-result", Object.assign(output.style, { display: "grid", gap: "5px", width: "100%", maxWidth: "420px", boxSizing: "border-box", marginTop: "7px", padding: "9px 11px", borderRadius: "10px", background: "rgba(255,255,255,.46)", border: "1px solid rgba(127,127,127,.22)", userSelect: "text", cursor: "text", whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: "1.45" }), transcript.textContent = `原文：${result.text}`, translation.textContent = `译文：${translated}`;
                        Object.assign(voiceActions.style, { display: "flex", alignItems: "center", gap: "4px", whiteSpace: "nowrap", width: "max-content", marginTop: "3px", marginRight: "34px", transform: "translateY(-1px)", userSelect: "none" }), voiceActions.append(translationAction("原文", "复制语音转写原文", event => {
                            copyTranslationText(result.text, "原文");
                        }, "📄"), translationAction("译文", "复制语音译文", event => {
                            copyTranslationText(translated, "译文");
                        }, "🌐")), output.append(transcript, translation, voiceActions);
                        transcriptLine?.remove();voice.replaceWith(output);
                    } catch (error) {
                        if(!sameRow())return;
                        const raw=String(error?.message||error||""),status=raw.match(/HTTP\s+(\d{3})/i)?.[1];
                        const reason=status ? "HTTP "+status : /API Key|密钥/u.test(raw) ? "请检查转写或翻译服务的密钥设置" : /timeout|超时|aborted/iu.test(raw) ? "请求超时" : stage==="获取语音" ? "未取得完整音频" : "服务未返回有效结果";
                        voice.disabled=false;voice.textContent=stage+"失败："+reason+"，点击重试";voice.title=voice.textContent;

                    } finally {
                        await releaseMute();
                    }
                }, voiceMount.append(voice);
            }
            
        }
        const quoteSelector = isTelegram() ? '.reply,.reply-media,.quiz,.poll' : '[data-testid*="quoted" i],[data-testid="quote"],[data-testid="quoted-message"],[aria-label*="Quoted" i],[aria-label*="引用"]';
        const isQuoted = node => Boolean(node.closest(quoteSelector));
        const textRootSelector = isTelegram()
            ? '.translatable-message,.bubble .message[dir="auto"]'
            : '.selectable-text,[data-testid="selectable-text"],[data-testid="msg-text"],[data-testid="conversation-text"],[data-pre-plain-text] span[dir="auto"]';
        const translationTargets = [], localRecords = [];
        for (const e of visibleMessages) {
            if(!haituoMessageTranslationOn(e)){
                e.querySelectorAll('.haituo-wa-message-translation,.haituo-wa-translation-error').forEach(node=>node.remove());
                for(const key of ['haituoTranslationDone','haituoTranslationPending','haituoTranslationRetryAt','haituoTranslationRetryCount','haituoAttachmentMiss'])delete e.dataset[key];
                continue;
            }
            // One chat bubble is one translation job. Nested selectable spans and
            // paragraph breaks must not produce separate translations.
            const more = [ ...e.querySelectorAll('button,[role="button"],span') ].find(node =>
                /^(?:查看更多|显示更多|Read more|See more)$/iu.test(node.textContent?.trim() || "") &&
                !node.closest(".haituo-wa-message-translation") && !isQuoted(node));
            if (more) {
                more.click();
                continue;
            }
            const candidates = [ ...e.querySelectorAll(textRootSelector) ]
                .filter(node => node instanceof HTMLElement && !isQuoted(node) && !node.closest(".haituo-wa-message-translation,.haituo-voice-result,.haituo-wa-translation-error"));
            const bodies=isWhatsApp()?candidates.filter(node=>node.matches('.selectable-text,[data-testid="selectable-text"],[data-testid="msg-text"],[data-testid="conversation-text"]')):[];
            const sourceNodes=bodies.length?bodies:candidates;
            const roots = sourceNodes.filter(node => !sourceNodes.some(parent => parent !== node && parent.contains(node)));
            const n = roots.map(node => {
                const exclude=quoteSelector+",.haituo-wa-message-translation,.haituo-wa-translation-error,.haituo-voice-result";
                if (!node.querySelector(exclude)) return node.innerText?.trim() || "";
                const copy=node.cloneNode(true);copy.querySelectorAll(exclude).forEach(quote=>quote.remove());
                return copy.textContent?.trim() || "";
            }).filter(Boolean).join("\n\n").trim();
            if (!n || /^\d{1,2}:\d{2}$/.test(n) || /^https?:\/\/\S+$/iu.test(n)) continue;
            const messageId = haituoWebMessageId(e);
            if(haituoLocalBilingualView && haituoLocalChatConversation(messageId)) localRecords.push({id:messageId,source:n,metadata:e.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') || ``});
            if (!webTranslationActive()) continue;
            if (e.dataset.haituoTranslationSource !== n || e.dataset.haituoTranslationMessageId !== (messageId || "") || e.dataset.haituoTranslationTarget !== haituoMessageTarget(n,e) || e.dataset.haituoTranslationConversation !== conversationScope()) {
                e.querySelectorAll(".haituo-wa-message-translation").forEach(node => node.remove());
                e.dataset.haituoTranslationSource = n;
                e.dataset.haituoTranslationMessageId = messageId || "";
                e.dataset.haituoTranslationTarget = haituoMessageTarget(n,e);
                e.dataset.haituoTranslationConversation = conversationScope();
                delete e.dataset.haituoTranslationPending;
                delete e.dataset.haituoTranslationRetryAt;
                delete e.dataset.haituoAttachmentMiss;
                delete e.dataset.haituoTranslationRetryCount;
                delete e.dataset.haituoTranslationDone;
            }
            const mount = haituoWhatsAppTranslationMount(e, roots);
            if (e.dataset.haituoTranslationDone === "1" && (haituoLocalBilingualView?.isActive() || e.querySelector(".haituo-wa-message-translation"))) continue;
            const memoKey=sessionKey(n,haituoMessageTarget(n,e));
            const memoHit=isWhatsApp()&&sessionTranslations.has(memoKey);
            // Virtual rows retain data-* flags after their child DOM is replaced.
            // A memory hit repairs missing DOM regardless of pending/retry flags.
            if(!memoHit && e.dataset.haituoTranslationPending==="1")continue;
            const due=Number(e.dataset.haituoTranslationRetryAt||0);
            if(!memoHit && due>Date.now()){if(Number.isFinite(due))retryAt(due);continue}
            e.dataset.haituoTranslationPending = "1";
            if (!mount || !e.contains(mount)) {
                delete e.dataset.haituoTranslationPending;
                continue;
            }
            translationTargets.push({ e, t: e, n, mount, messageId, target:haituoMessageTarget(n,e), memoKey:sessionKey(n,haituoMessageTarget(n,e)),conversation:conversationScope(), attachmentOnly: false,policyEpoch:haituoTranslationPolicyEpoch });
        }
        if(haituoLocalBilingualView && localRecords.length) await haituoLocalBilingualView.observe(localRecords,visibleMessages);
        const applyTranslation = item => {
        if(isWhatsApp() && haituoLocalBilingualView && haituoLocalChatConversation(item.messageId)){if(item.error)haituoLocalBilingualView.showError(item.error,item.messageId);else haituoLocalBilingualView.refresh(item.messageId).catch(error=>toast(error.message,!0));return;}
        haituoKeepTranslationPosition(item.e, () => {
            if (!haituoMessageTranslationOn(item.e)||item.policyEpoch!==haituoTranslationPolicyEpoch||item.conversation!==conversationScope()) return;
            const { e, t, n, r, mount } = item;
            const liveId = e.getAttribute("data-id") || e.closest("[data-id]")?.getAttribute("data-id") || (isTelegram() ? e.getAttribute("data-mid") : undefined);
            if (item.messageId !== liveId) return;
            if (e.isConnected && mount?.isConnected && e.dataset.haituoTranslationSource === n) {
                let status = e.querySelector('.haituo-wa-translation-error');
                if (item.error) {
                    if (!status) {
                        status = document.createElement('button'); status.type = 'button';
                        status.className = 'haituo-wa-translation-error';
                        Object.assign(status.style,{display:'block',color:'inherit',background:'transparent',border:'0',padding:'5px 0',cursor:'pointer',fontSize:'12px'});
                        status.onclick = event => { event.preventDefault(); event.stopPropagation(); delete e.dataset.haituoTranslationRetryAt; delete e.dataset.haituoTranslationRetryCount; scan(); };
                        mount.append(status);
                    }
                    status.textContent = Number.isFinite(Number(e.dataset.haituoTranslationRetryAt))?'翻译失败，自动重试中 · 点击重试':'翻译失败 · 点击重试'; status.title = item.error;
                } else status?.remove();
            }
            if (!t || !r || !e.isConnected || !t.isConnected || !mount?.isConnected || !e.contains(mount) || e.dataset.haituoTranslationSource !== n || e.querySelector(".haituo-wa-message-translation")) return;
            const o = document.createElement("div");
            o.className = "haituo-wa-message-translation", Object.assign(o.style, {
                display: "block",
                position: "static",
                clear: "both",
                width: "100%",
                maxWidth: "100%",
                height: "auto",
                boxSizing: "border-box",
                borderTop: "1px solid #ffffff66",
                marginTop: "6px",
                paddingTop: "6px",
                fontSize: "13px",
                lineHeight: "1.35",
                opacity: "0.92",
                overflowAnchor: "none",
                userSelect: "text",
                cursor: "text",
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere"
            });
            const translationText = document.createElement("span"), actions = document.createElement("span");
            Object.assign(translationText.style, { display: "block", whiteSpace: "pre-wrap", overflowWrap: "anywhere" });
            Object.assign(actions.style, { display: "flex", alignItems: "center", gap: "7px", whiteSpace: "nowrap", width: "max-content", marginTop: "5px", marginRight: "34px", transform: "translateY(-1px)", userSelect: "none" }), translationText.textContent = formatMessageParagraphs(n, r), actions.append(translationAction("原文", "复制原文", event => {
                copyTranslationText(n, "原文");
            }, "📄"), translationAction("译文", "复制译文", event => {
                copyTranslationText(translationText.textContent, "译文");
            }, "🌐")), o.append(translationText, actions), mount.append(o);
                const retryButton = document.createElement("button");
                retryButton.type = "button", retryButton.textContent = "✨", retryButton.title = "AI 重译：忠实原意，精准直译", retryButton.setAttribute("aria-label", "AI 重译"), Object.assign(retryButton.style, {
                    margin: "0",
                    width: "28px",
                    minWidth: "28px",
                    height: "28px",
                    padding: "0",
                    border: "0",
                    borderRadius: "50%",
                    background: "transparent",
                    color: "inherit",
                    cursor: "pointer",
                    userSelect: "none",
                    fontSize: "17px",
                    lineHeight: "1"
                }), retryButton.onclick = async t => {
                    t.preventDefault(), t.stopPropagation();
                    const a = t.currentTarget;
                    a.disabled = !0, a.textContent = "…";
                    try {
                        const result=await translateMessage(n,!0,item.messageId,false,item.target);if(isWhatsApp())sessionTranslations.set(item.memoKey,result);translationText.textContent=formatMessageParagraphs(n,result);a.textContent="✨";
                    } catch (e) {
                        toast(e instanceof Error ? e.message : "智能重新翻译失败", !0), a.textContent = "✨";
                    } finally {
                        a.disabled = !1;
                    }
                }, actions.append(retryButton);
        });

        };
        // Memory hits are attached in this scan, before any await/provider IPC.
        const missing=[];
        for(const item of translationTargets){const saved=isWhatsApp()?sessionTranslations.get(item.memoKey):undefined;if(saved){item.r=saved;delete item.e.dataset.haituoTranslationPending;item.e.dataset.haituoTranslationDone='1';applyTranslation(item)}else if(!cacheOnly&&!scrolling)missing.push(item);else delete item.e.dataset.haituoTranslationPending}
        const translated = [], queue = isWhatsApp()?missing:missing.slice(0,24);
        let queueIndex = 0;
        const worker = async () => {
            while (queueIndex < queue.length) {
                const item = queue[queueIndex++];
                await reserve();
                try{
                if(scrolling||!haituoCurrentWebMessage(item)||!onScreen(item)||item.conversation!==conversationScope()){if(haituoCurrentWebMessage(item))delete item.t.dataset.haituoTranslationPending;continue}
                if(!haituoMessageTranslationOn(item.e)||item.policyEpoch!==haituoTranslationPolicyEpoch){delete item.t.dataset.haituoTranslationPending;continue}
                try {
                    item.r = await translateMessage(item.n, !1, item.messageId, item.attachmentOnly, item.target);
                    if(isWhatsApp()&&item.r)sessionTranslations.set(item.memoKey,item.r);
                    if (item.policyEpoch===haituoTranslationPolicyEpoch && haituoCurrentWebMessage(item)) {
                        item.t.dataset.haituoTranslationDone = "1";
                        if (!item.r && item.attachmentOnly) item.t.dataset.haituoAttachmentMiss = "1";
                        delete item.t.dataset.haituoTranslationRetryCount;
                        delete item.t.dataset.haituoTranslationRetryAt;
                    }
                } catch (error) {
                    item.error = error instanceof Error ? error.message : String(error);
                    const retry = Number(item.t.dataset.haituoTranslationRetryCount || 0) + 1;
                    if (item.policyEpoch===haituoTranslationPolicyEpoch && haituoCurrentWebMessage(item)) item.t.dataset.haituoTranslationRetryCount = String(retry), item.t.dataset.haituoTranslationRetryAt = String(retry<=3?Date.now() + [ 0, 600, 1500, 3500 ][retry]:Infinity), retryAt(Number(item.t.dataset.haituoTranslationRetryAt));
                } finally {
                    if (item.policyEpoch===haituoTranslationPolicyEpoch && haituoCurrentWebMessage(item)) delete item.t.dataset.haituoTranslationPending;
                }
                applyTranslation(item);
                }finally{release()}
            }
        };
        regionScanBusy = !1;
        await Promise.all(Array.from({ length: Math.min(2, queue.length) }, worker));
        } finally {
            regionScanBusy = !1;
        }
    };
    const scan = (nodes=null,cacheOnly=false) => t(nodes,cacheOnly).catch(error => console.error('HaiTuo message scan failed', error));
    window.addEventListener('haituo-translation-policy-change',()=>scan());
    // No animation-frame loop and no periodic WhatsApp full scan. Scroll only
    // schedules one trailing full pass; DOM mutations scan affected rows.
    if(isTelegram())setInterval(scan,2000);
    const settle=()=>{clearTimeout(e);e=setTimeout(()=>{scrolling=false;scan()},120)};
    document.addEventListener('scroll',()=>{if(isTelegram()){clearTimeout(e);e=setTimeout(scan,120);return}scrolling=true;settle()},true);
    document.addEventListener('wheel',()=>{if(isTelegram())return;scrolling=true;settle()}, {capture:true,passive:true});
    document.addEventListener('scrollend',settle,true);
    const reconcileComposer=()=>{const composer=findComposer();if(backTranslationComposer){if(backTranslationWasSent()||!composer||normalized(read(composer))!==normalized(backTranslationExpectedText))hideBackTranslation();else if(composer!==backTranslationComposer){backTranslationComposer=composer;activeComposer=composer;const text=backTranslationPreview?.textContent||'正在回译确认…';showBackTranslationText(text,text.startsWith('回译失败'))}}composer?syncPanel(composer):hidePanels()};
    new MutationObserver(records=>{
        if(records.every(record=>record.target instanceof Element&&record.target.closest('.haituo-wa-message-translation,.haituo-wa-translation-error,.haituo-voice-result,#haituo-whatsapp-translator,#haituo-backtranslation-preview')))return;
        if(isTelegram()){clearTimeout(e);e=setTimeout(()=>{reconcileComposer();scan()},60);return}
        const nodes=new Set,container=messageContainer();
        for(const record of records){const target=record.target.nodeType===1?record.target:record.target.parentElement;const row=target?.closest('[data-id]');if(row&&container?.contains(row))nodes.add(row);for(const added of record.addedNodes||[]){if(added.nodeType!==1)continue;if(added.matches('[data-id]')&&container?.contains(added))nodes.add(added);for(const child of added.querySelectorAll('[data-id]'))if(container?.contains(child))nodes.add(child)}}
        if(nodes.size)scan([...nodes],scrolling);
        reconcileComposer();
    }).observe(document.documentElement,{attributes:true,attributeFilter:['data-id','data-mid'],characterData:true,childList:true,subtree:true});
    scan();
}
if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', haituoInstallMessageScanner, {once:true});
else haituoInstallMessageScanner();

let haituoTranslatorLayoutFrame = 0;
const haituoScheduleTranslatorLayout = () => {
    if (haituoTranslatorLayoutFrame) return;
    haituoTranslatorLayoutFrame = requestAnimationFrame(() => {
        haituoTranslatorLayoutFrame = 0;
        positionTranslator(findComposer());
    });
};
function haituoObserveTranslatorLayout() {
if (!document.documentElement) return;
new MutationObserver(records => {
    if (document.querySelector('[data-testid="media-viewer"],[data-testid="media-editor"],[role="dialog"][aria-modal="true"]')) positionTranslator(findComposer());
    if (records.some(record => !record.target.closest?.('#haituo-whatsapp-translator,#haituo-api-settings,footer,style'))) haituoScheduleTranslatorLayout();
}).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style','hidden']});
}
if (document.documentElement) haituoObserveTranslatorLayout();
else document.addEventListener('DOMContentLoaded',haituoObserveTranslatorLayout,{once:true});

// HAITUO_CHAT_PREVIEW_START
function haituoInstallChatHoverPreview({ document, window, translate, delayMs = 650 }) {
    const wa = !isTelegram();
    const waLists = '#pane-side,#side,[data-testid="drawer-left"],[data-testid="chat-list"],[aria-label="Chat list"],[aria-label="聊天列表"],[data-testid*="archiv" i],[aria-label*="Archived" i],[aria-label*="归档"]';
    const waRow = '[role="row"],[role="listitem"],[data-testid="chat-list-item"],[data-testid="cell-frame-container"]';
    // Archived chats can be a separate drawer, alongside the still-mounted inbox.
    // Its chat cells may be identifiable even if the drawer has no accessible name.
    const rows = wa ? ':is('+waLists+') :is('+waRow+'),[data-testid="cell-frame-container"],[data-testid="chat-list-item"]'
        : '.chatlist .chatlist-chat,.chatlist-chat,.chatlist a[href],[class*="chatlist-chat"],#LeftColumn .ListItem.Chat,#LeftColumn .chat-item-clickable,.chatlist [data-peer-id]';
    function rowAt(el){
        const item=el?.closest?.(rows);if(!item||!wa||!item.matches)return item;
        if(item.closest('#main,[data-testid="conversation-panel-wrapper"]'))return null;
        return item.closest('[role="row"],[role="listitem"]')||item;
    }
    const cache = new Map(), pending = new Map(), nativeTitles = new Map();
    let active, snapshot, timer, popup, sequence = 0, observer;
    const textOf = node => {
        const visible = String(node?.innerText || node?.textContent || '');
        const held = nativeTitles.get(node);
        const title = node?.getAttribute('title') || (held?.visible === visible ? held.title : '');
        return String(title || visible).replace(/\u200e|\u200f/gu, '').trim();
    };
    function read(row) {
        if (isTelegram()) {
            const name = String(row.querySelector('.peer-title,.fullName,.chat-title,.title h3')?.textContent || '').replace(/\u200e|\u200f/gu, '').trim();
            const node = row.querySelector('.last-message,.last-message-summary,.row-subtitle,.subtitle,.dialog-subtitle,[class*="subtitle" i]');
            const text = String(node?.textContent || '').replace(/\u200e|\u200f/gu, '').trim();
            if (!name || !text) return null;
            // 草稿与"正在输入"属于未发送内容，不进悬停翻译。
            if (/^(?:草稿|draft|正在输入|输入中|typing|录制语音|recording)/iu.test(text)) return null;
            return { text, name, node, key: name + '\0' + text };
        }
        const heading = row.querySelector('[data-testid="cell-frame-title"], [data-testid="cell-frame-primary"] [title], [data-testid="cell-frame-primary"], [role="gridcell"] span[title]') || row.querySelector('span[title]');
        const name = textOf(heading);
        const secondary = row.querySelector('[data-testid="cell-frame-secondary"], [data-testid="chat-list-subtitle"]');
        let node = [...nativeTitles.keys()].find(el => secondary?.contains(el)) || secondary?.querySelector('span[title],span[dir="auto"],[dir="auto"]') || secondary;
        if (!node) node = [...row.querySelectorAll('span[title]'),...nativeTitles.keys()].filter(el => row.contains(el) && el !== heading && !heading?.contains(el) && textOf(el) !== name && !/^\d{1,2}:\d{2}$|^\d+$/u.test(textOf(el))).at(-1);
        if (!node) node = [...row.querySelectorAll('[dir="auto"],[dir="ltr"]')].filter(el =>
            !el.contains(heading) && el !== heading && !heading?.contains(el) && !el.querySelector('[dir]') &&
            !el.closest('time,[data-icon],[data-testid="cell-frame-title"],[data-testid="cell-frame-primary"]') &&
            textOf(el) && textOf(el)!==name && !/^\d+(?:[:.]\d+)?$/u.test(textOf(el))).at(-1);
        const text = textOf(node);
        if (/^(?:草稿[:：]|Draft:|正在输入|typing…)/iu.test(text)) return null;
        return text ? { text, name, node, key: JSON.stringify([chatKey(row,name),name,text]) } : null;
    }
    const valid = (row, data, id) => sequence === id && active === row && row.isConnected && read(row)?.key === data.key;

    // ---- Unread accumulation -------------------------------------------
    // Both WhatsApp Web and Telegram Web keep only the LAST message in each
    // chat-list row. Opening a chat to read the rest would send read
    // receipts, so instead every snippet change observed while the app runs
    // is accumulated per chat (bounded, session-scoped). On hover the row's
    // unread badge decides how many of the recorded messages to show; when
    // fewer were observed than the badge reports, the popup says so instead
    // of pretending. No click, focus, navigation or read receipt is ever
    // issued here.
    const MAX_MESSAGES = 8, MAX_SNIPPETS = 16, MAX_TEXT = wa ? 16384 : 4000, HISTORY_KEY = wa ? 'haituo-unread-preview-wa-v2' : 'haituo-unread-preview-v1';
    const history = new Map();
    try {
        const saved = JSON.parse(window.sessionStorage.getItem(HISTORY_KEY) || '[]');
        for (const [key, entry] of Array.isArray(saved) ? saved : []) {
            if (typeof key !== 'string' || !entry || !Array.isArray(entry.texts)) continue;
            if (Date.now() - Number(entry.updatedAt || 0) > 24 * 60 * 60 * 1000) continue;
            const texts = entry.texts.filter(item => item && typeof item.text === 'string' && item.text).map(item => ({ text: item.text.slice(0, MAX_TEXT), at: Number(item.at || 0) }));
            if (texts.length) history.set(key, { texts: texts.slice(-MAX_SNIPPETS), count: Number(entry.count) || 0, updatedAt: Number(entry.updatedAt || 0) });
        }
    } catch {}
    function saveHistory() {
        try {
            let budget = 400000;
            const saved = [];
            for (const [key, entry] of [...history.entries()].slice(-40).reverse()) {
                const size = entry.texts.reduce((sum, item) => sum + item.text.length, 0);
                if (size > budget) continue;
                saved.unshift([key, {texts: entry.texts, count: entry.count, updatedAt: entry.updatedAt}]);
                budget -= size;
            }
            window.sessionStorage.setItem(HISTORY_KEY, JSON.stringify(saved));
        } catch {}
    }
    const chatKey = (row, name) => String(row.getAttribute?.('data-chat-id') || row.getAttribute?.('data-peer-id') || row.getAttribute?.('data-id') || (!wa && name) || '').replace(/\u200e|\u200f/gu, '').trim();
    function unreadCount(row) {
        // Returns >0 for a numeric or dot badge, 0 only when we can see there
        // is no unread badge at all. A badge we cannot parse counts as 1.
        if (isTelegram()) {
            const badges = row.querySelectorAll('.unread,.dialog-badge,[class*="unread" i],[class*="badge" i]');
            let seen = false;
            for (const el of badges) {
                const text = String(el.textContent || '').trim();
                if (!text) continue;
                seen = true;
                const count = Number(text.replace(/[^\d]/gu, ''));
                if (Number.isFinite(count) && count > 0) return count;
            }
            return seen ? 1 : 0;
        }
        const labels = [row.getAttribute('aria-label') || '', ...[...row.querySelectorAll('[aria-label]')].map(el => el.getAttribute('aria-label') || '')].join(' ');
        const match = labels.match(/(?:unread|未读)[^\d]{0,16}(\d{1,4})/iu) || labels.match(/(\d{1,4})[^\d]{0,16}(?:unread|未读)/iu);
        if (match && Number(match[1]) > 0) return Number(match[1]);
        let seen = false;
        for (const el of row.querySelectorAll('[data-testid="icon-unread-count"],[data-icon="unread-count"],[aria-label*="unread" i],[aria-label*="未读" i],[data-testid="unread-count"],[data-testid="unread-badge"],[data-testid="cell-frame-unread-count"]')) {
            const text = String(el.textContent || '').trim().replace(/[^\d]/gu, '');
            seen = true;
            const count = Number(text);
            if (Number.isFinite(count) && count > 0) return count;
        }
        return seen ? 1 : 0;
    }
    function remember(row, data, count) {
        const key = chatKey(row, data.name);
        if (!key) return;
        const entry = history.get(key) || { texts: [], updatedAt: 0 };
        const text = wa ? data.text : String(data.text || '').slice(0, MAX_TEXT);
        // Huge snippets remain visible directly from the live row. Do not retain a
        // truncated copy that could later look like a separate message.
        if (text.length > MAX_TEXT) { if(history.delete(key))saveHistory(); return; }
        const oldCount=entry.count;
        if (wa && count < oldCount) entry.texts=entry.texts.slice(-count);
        entry.count=count;
        entry.updatedAt = Date.now();
        history.set(key, entry);
        if (!text || (entry.texts.at(-1)?.text === text && !(wa && oldCount > 0 && count > oldCount))) {
            if (wa && oldCount !== count) saveHistory();
            return;
        }
        // Only one new occurrence was observed, even if the badge jumped by several.
        history.delete(key);history.set(key,entry);
        if(history.size>128) history.delete(history.keys().next().value);
        entry.texts.push({ text, at: entry.updatedAt });
        if (entry.texts.length > MAX_SNIPPETS) entry.texts.splice(0, entry.texts.length - MAX_SNIPPETS);
        saveHistory();
    }
    function messagesFor(row, data) {
        const unread = unreadCount(row), entry = history.get(chatKey(row, data.name));
        // No unread badge: this is a read chat, so preview only its latest
        // message instead of replaying stale unread history.
        if (!unread) return { texts: [data.text], unread: 0, missing: 0 };
        let texts = entry ? entry.texts.map(item => item.text) : [];
        if (!texts.length || texts.at(-1) !== data.text) texts.push(data.text);
        texts = texts.slice(-Math.min(unread, MAX_MESSAGES));
        return { texts: texts.filter(Boolean), unread, missing: unread > texts.length ? unread - texts.length : 0 };
    }
    let observedList, listObserver, rootObserver, scanTimer;
    function collect(row) {
        const data=read(row);if(!data)return;
        const unread=unreadCount(row);
        if(unread>0)remember(row,data,unread);
        else if(history.delete(chatKey(row,data.name)))saveHistory();
    }
    if(wa && document.documentElement){
        // Process each DOM delivery before the next message replaces its snippet.
        // Only walk added subtrees; a translation or a change in the open chat
        // must not trigger a scan of every conversation.
        const processChanges=records=>{
            const changed=new Set();
            const add=el=>{const r=rowAt(el);if(r?.isConnected)changed.add(r)};
            for(const rec of records){
                const el=rec.target.nodeType===1?rec.target:rec.target.parentElement;
                const row=rowAt(el);if(row?.isConnected){changed.add(row);continue}
                if(el?.closest?.('#main,#haituo-whatsapp-chat-preview,[data-testid="conversation-panel-wrapper"]'))continue;
                for(const n of rec.addedNodes||[]){
                    if(n.nodeType!==1||!n.isConnected||n.id==='haituo-whatsapp-chat-preview')continue;
                    add(n);for(const r of n.querySelectorAll(rows))add(r);
                }
            }
            for(const r of changed)collect(r);
        };
        rootObserver=new window.MutationObserver(processChanges);
        rootObserver.observe(document.documentElement,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:['aria-label','title','data-id','data-testid','data-chat-id','data-peer-id']});
        for(const r of new Set([...document.querySelectorAll(rows)].map(rowAt).filter(Boolean)))collect(r);
    } else {
    function scanList() {
        const list = document.querySelector(isTelegram() ? '.chatlist,#LeftColumn' : '#pane-side,[data-testid="chat-list"],[aria-label="Chat list"],[aria-label="聊天列表"]');
        if (!list) return;
        for (const row of list.querySelectorAll(rows)) {
            const data = read(row);
            if (!data) continue;
            const unread = unreadCount(row);
            if (unread > 0) remember(row, data, unread);
            else history.delete(chatKey(row, data.name));
        }
    }
    const scheduleScan = () => { if (!scanTimer) scanTimer = setTimeout(() => { scanTimer = undefined; scanList(); }, 150); };
    if (document.documentElement) {
        rootObserver = new window.MutationObserver(() => {
            const list = document.querySelector(isTelegram() ? '.chatlist,#LeftColumn' : '#pane-side,[data-testid="chat-list"],[aria-label="Chat list"],[aria-label="聊天列表"]');
            if (list && list !== observedList) {
                listObserver?.disconnect();
                listObserver = new window.MutationObserver(scheduleScan);
                listObserver.observe(list, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label'] });
                observedList = list;
            }
            if (list) scheduleScan();
        });
        rootObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label'] });
        scheduleScan();
    }

    }

    function position() {
        if (!popup || !active) return;
        const box = active.getBoundingClientRect(), width = Math.min(420, window.innerWidth - 24);
        popup.style.width = width + 'px';
        const left = box.right + width + 12 <= window.innerWidth ? box.right + 8 : Math.max(12, window.innerWidth - width - 12);
        popup.style.left = left + 'px';
        popup.style.top = Math.max(12, Math.min(box.top, window.innerHeight - popup.getBoundingClientRect().height - 12)) + 'px';
    }
    function hide() {
        sequence++; clearTimeout(timer); timer = undefined;
        observer?.disconnect(); observer = undefined;
        for (const [node, held] of nativeTitles) if (node.isConnected && !node.hasAttribute('title') && String(node.innerText || node.textContent || '') === held.visible) node.setAttribute('title',held.title);
        nativeTitles.clear();
        active = undefined; snapshot = undefined;
        popup?.remove(); popup = undefined;
    }
    function create(data, messages) {
        // Replace only the native preview title while our bilingual tooltip is visible.
        // No clicks, focus, navigation, or read receipts are issued.
        const title = data.node?.getAttribute('title');
        if (title) { nativeTitles.set(data.node,{title,visible:String(data.node.innerText || data.node.textContent || '')}); data.node.removeAttribute('title'); }
        if (popup) popup.remove();
        popup = document.createElement('section'); popup.id = 'haituo-whatsapp-chat-preview';
        popup.setAttribute('role', 'tooltip'); popup.setAttribute('aria-label', '未读消息双语预览');
        Object.assign(popup.style, { position:'fixed', zIndex:'2147483647', boxSizing:'border-box', padding:'12px', borderRadius:'10px', border:'1px solid #52616b', background:'#202c33', color:'#e9edef', boxShadow:'0 6px 24px #0006', font:'14px/1.5 system-ui,sans-serif', maxHeight:'min(70vh,560px)', overflow:'auto', textAlign:'left' });
        const header = document.createElement('div');
        header.textContent = data.name || '未读消息';
        Object.assign(header.style, { fontWeight:'700', marginBottom:'8px', display:'flex', alignItems:'center', gap:'8px', flexWrap:'wrap' });
        if (messages.unread > 0) {
            const badge = document.createElement('span'); badge.textContent = messages.unread + ' 条未读';
            Object.assign(badge.style, { color:'#0b141a', background:'#25d366', borderRadius:'999px', padding:'1px 7px', fontSize:'12px', fontWeight:'600' });
            header.append(badge);
        }
        popup.append(header);
        const boxes = [];
        messages.texts.forEach((text, index) => {
            const item = document.createElement('div');
            Object.assign(item.style, { marginBottom:'8px', paddingBottom:'8px', borderBottom:'1px solid #2f3b43' });
            if (messages.texts.length > 1) {
                const number = document.createElement('span');
                number.textContent = String(index + 1) + '.';
                Object.assign(number.style, { color:'#55d6b0', fontSize:'12px', fontWeight:'700', marginRight:'5px' });
                item.append(number);
            }
            const source = document.createElement('div'); source.className = 'haituo-chat-preview-source'; source.textContent = text;
            Object.assign(source.style, { color:'#8696a0', whiteSpace:'pre-wrap', overflowWrap:'anywhere', maxHeight:'12vh', overflowY:'auto', fontSize:'12px' });
            const target = document.createElement('div'); target.className = 'haituo-chat-preview-translation'; target.textContent = '正在翻译…';
            Object.assign(target.style, { whiteSpace:'pre-wrap', overflowWrap:'anywhere', maxHeight:'22vh', overflowY:'auto', userSelect:'text', marginTop:'2px' });
            item.append(source, target);
            popup.append(item);
            boxes.push(target);
        });
        if (messages.missing > 0) {
            // Be explicit rather than pretending: older unread messages exist
            // only inside the conversation, which cannot be opened without
            // sending a read receipt.
            const note = document.createElement('div');
            note.textContent = '还有 ' + messages.missing + ' 条更早的未读消息只能打开会话查看；海拓不会自动打开会话，以免发送已读回执。';
            Object.assign(note.style, { color:'#f0b866', fontSize:'12px', lineHeight:'1.4', marginTop:'2px' });
            popup.append(note);
        }
        popup.addEventListener('pointerleave', e => { if (!active?.contains(e.relatedTarget)) hide(); });
        // Preview interactions never bubble into WhatsApp's chat-row navigation.
        popup.addEventListener('click', e => e.stopPropagation());
        (document.body || document.documentElement).append(popup); position();
        return boxes;
    }
    async function load(row, data, id) {
        if (!valid(row,data,id)) return;
        const messages = messagesFor(row, data);
        const boxes = create(data, messages);
        if (isTelegram() && settings.telegramTranslationEnabled !== true) {
            for (const box of boxes) box.textContent='未开启 Telegram 翻译';
            position();return;
        }
        for (let i = 0; i < messages.texts.length; i += 1) {
            const text = messages.texts[i];
            if (cache.has(text)) { boxes[i].textContent = cache.get(text); position(); continue; }
            try {
                // One outstanding preview request per account; fast hovering must not fill the API queue.
                if (pending.size) await Promise.allSettled([...pending.values()]);
                if (!valid(row,data,id)) return;
                if (!pending.has(text)) {
                    const task = Promise.resolve().then(() => translate(text)).then(result => {
                        const translated=String(typeof result === 'string' ? result : result?.text || '').trim();
                        if (!translated) throw Error('empty preview');
                        cache.set(text,translated); if(cache.size>128)cache.delete(cache.keys().next().value); return translated;
                    }).finally(() => pending.delete(text));
                    pending.set(text,task);
                }
                const translated=await pending.get(text);
                if (!valid(row,data,id)) return;
                boxes[i].textContent=translated;
                position();
            } catch {
                if (!valid(row,data,id)) return;
                boxes[i].textContent='暂时无法翻译，请移开鼠标后再次悬停重试';
                position();
            }
        }
    }
    function start(row) {
        const data=read(row); if(!data){hide();return;}
        const count=wa?unreadCount(row):0;
        if(active===row && snapshot?.key===data.key && snapshot.count===count)return;
        hide();active=row;snapshot={...data,count};const id=sequence;
        observer=new window.MutationObserver(() => {
            if(!row.isConnected){hide();return;}
            if(read(row)?.key!==snapshot?.key || (wa && unreadCount(row)!==snapshot?.count))start(row);
        });
        observer.observe(row,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['title','aria-label','data-id','data-chat-id','data-peer-id']});
        timer=setTimeout(() => load(row,data,id),delayMs);
    }
    const over=e=>{const row=rowAt(e.target);if(row)start(row);};
    const out=e=>{if(active && !active.contains(e.relatedTarget) && !popup?.contains(e.relatedTarget))hide();};
    const close=e=>{if(!popup?.contains(e.target))hide();};
    const key=e=>{if(e.key==='Escape')hide();};
    const visible=()=>{if(document.hidden)hide();};
    document.addEventListener('pointerover',over,true);document.addEventListener('pointerout',out,true);
    document.addEventListener('pointerdown',close,true);document.addEventListener('wheel',close,true);document.addEventListener('scroll',close,true);
    document.addEventListener('keydown',key,true);document.addEventListener('visibilitychange',visible);
    window.addEventListener('blur',hide);window.addEventListener('resize',hide);
    return { hide, destroy(){hide();rootObserver?.disconnect();listObserver?.disconnect();if(scanTimer){clearTimeout(scanTimer);scanTimer=undefined}document.removeEventListener('pointerover',over,true);document.removeEventListener('pointerout',out,true);document.removeEventListener('pointerdown',close,true);document.removeEventListener('wheel',close,true);document.removeEventListener('scroll',close,true);document.removeEventListener('keydown',key,true);document.removeEventListener('visibilitychange',visible);window.removeEventListener('blur',hide);window.removeEventListener('resize',hide);} };
}
// HAITUO_CHAT_PREVIEW_END

// A genuine right click in a chat uses that guest's native menu, even when
// WhatsApp handles contextmenu itself. The page cannot access Electron IPC.
function haituoMessageContext(event) {
    if (!event.isTrusted || !isWhatsApp() || event.defaultPrevented) return;
    const target=event.target, where=target?.closest?.('#main,[data-testid="conversation-panel-wrapper"],[data-testid="media-viewer"],[data-testid="media-viewer-modal"],[role="dialog"]');
    if(!where || target.closest('input,textarea,[contenteditable]:not([contenteditable="false"]),[role="menu"],[role="menuitem"]'))return;
    const bubble=target.closest('[data-id],.message-in,.message-out');
    const protectedMedia='[data-testid*="view-once" i],[data-icon*="view-once" i],[data-testid*="viewonce" i],[data-icon*="viewonce" i]';
    if(target.closest(protectedMedia)||(bubble||where).querySelector(protectedMedia))return;
    const before=haituoRightPress;haituoRightPress=null;
    // Chromium can collapse a partial selection during its native right-button handling.
    // Only reuse this physical press in the same bubble and at the same point.
    const held=before && before.bubble===bubble && before.area===where && before.doc===target.ownerDocument &&
        performance.now()-before.at<1800 && Math.abs(before.x-event.clientX)<=3 && Math.abs(before.y-event.clientY)<=3;
    const selected=haituoSelectionAt(event)||(held?before.text:'');
    const img=target.closest('img'),photo=!selected&&img && img.naturalWidth>32 && (bubble || where.matches('[data-testid*="media-viewer"]') || where.querySelector('[data-testid*="media-viewer"]')) && !img.closest('[data-testid*="avatar"],[data-testid*="sticker"],[data-testid*="emoji"]');
    const selector='[data-testid="msg-text"],[data-testid="selectable-text"],.copyable-text .selectable-text,.selectable-text';
    const source=bubble?.querySelector(selector);
    const more=bubble?.querySelector('[data-testid="msg-menu"],[data-icon="down-context"],[data-icon="down-context-filled"]')?.closest('button,[role="button"]');
    if(!selected&&!photo&&(!source||!source.contains(target)||target.closest('a,[role="link"],button,[role="button"]')))return;
    let text=selected;
    if(!selected&&!photo){const clean=source.cloneNode(true);for(const n of clean.querySelectorAll('time,[data-testid="msg-meta"],[aria-hidden="true"],[data-haituo-translation],.haituo-wa-message-translation,.haituo-message-translation'))n.remove();
      // innerText preserves the line breaks, including <br>. Never copy sender/timestamp siblings.
      if(clean.childElementCount){for(const br of clean.querySelectorAll('br'))br.replaceWith('\n')}
      text=clean.textContent||'';}
    if(!photo&&(!text.trim()||text.length>200000))return;
    const x=Math.round(event.clientX),y=Math.round(event.clientY);
    event.preventDefault();event.stopPropagation();
    const kind=photo?'image':selected?'selection':'message';
    ipcRenderer.invoke('haituo:wa-copy-menu',{kind,text:photo?'':text,x,y,more:!!more}).then(action=>{
      if(action==='more'&&more?.isConnected&&bubble?.contains(more))more.click();
      // Recheck the exact image after the asynchronous menu. React may have
      // recycled the bubble or the user may have scrolled while the menu was open.
      if(action==='image'&&img.isConnected&&document.elementFromPoint(x,y)===img)
        ipcRenderer.send('haituo:wa-copy-image',{x,y});
    }).catch(()=>{});
}
let haituoRightPress=null;
function haituoSelectionAt(e){
    const s=window.getSelection();if(!s||s.isCollapsed||!s.rangeCount)return '';
    for(let i=0;i<s.rangeCount;i++){
        const r=s.getRangeAt(i);
        if(!r.intersectsNode(e.target))continue;
        for(const rect of r.getClientRects())
            if(e.clientX>=rect.left && e.clientX<rect.right && e.clientY>=rect.top && e.clientY<rect.bottom)
                return s.toString();
    }
    return '';
}
window.addEventListener('pointerdown',e=>{
    haituoRightPress=null;
    if(!e.isTrusted||e.button!==2||!isWhatsApp())return;
    const area=e.target.closest?.('#main,[data-testid="conversation-panel-wrapper"],[data-testid="media-viewer"],[data-testid="media-viewer-modal"],[role="dialog"]');
    if(!area)return;
    const text=haituoSelectionAt(e);
    if(text && text.length<=200000)haituoRightPress={text,area,bubble:e.target.closest('[data-id],.message-in,.message-out'),doc:e.target.ownerDocument,x:e.clientX,y:e.clientY,at:performance.now()};
},true);
window.addEventListener('blur',()=>{haituoRightPress=null});
window.addEventListener('contextmenu',haituoMessageContext,true);

function haituoChatPreviewWanted() {
    return location.hostname === 'web.whatsapp.com' || isTelegram();
}

function haituoSyncChatPreview() {
    if (haituoChatPreviewWanted()) {
        if (!window.__haituoChatPreview) window.__haituoChatPreview = haituoInstallChatHoverPreview({ document, window,
            translate: text => ipcRenderer.invoke('caisheng:translate', { text, targetLanguage:haituoMessageTarget(), provider:settings.chatTranslationProvider || 'google-free', purpose:'chat' })
        });
    } else if (window.__haituoChatPreview) {
        window.__haituoChatPreview.destroy();
        window.__haituoChatPreview = null;
    }
}
haituoSyncChatPreview();
