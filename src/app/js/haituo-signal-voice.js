'use strict';
/* 语音转文字并翻译 on a Signal page — the 1.6.9 feature, ported to the injection layer.

Why this is a separate string: js/haituo-renderer.js builds the translation layer and js/haituo-settings-panel.js
the panel, and haituo-boot.js concatenates whatever a page needs (see its inject()). A voice note needs none of
the panel's ctx, so this file only has to produce page code, and keeping it apart means a fake-DOM test can run
exactly this string.

What 1.6.9 did, at old-preload.js:21922-22017 (`HaituoInstallSignalVoiceTranscription`, installed on
DOMContentLoaded at 22017): scan for `.module-message__audio-attachment`, and for each one mount a
`语音转文字并翻译` button. Clicking it muted the page, asked the main process to click the play control while
watching the network for an audio response, and fell back to the `<audio>` element (its src, or a MediaRecorder
re-play) when that produced nothing; then transcribed, translated, and replaced the button with a
`.haituo-signal-voice-result` card holding 原文：/译文： plus two copy buttons. A failure left the button saying
`失败，点击重试` with the reason in its title. The three failure sentences this file must keep are the literals at
old-preload.js:21937 (`未能自动获取语音媒体，请等待语音下载完成后重试`), :21952 (`语音媒体读取失败`) and :21992
(`语音识别或翻译失败`) — the audit row 语音失败提示 in scripts/PARITY.md is about exactly those three, because the
main process had already carried its own half (js/haituo-voice-routes.js).

Three differences from the splice, all forced by the layer rather than chosen:
  * the door. 1.6.9 ran inside bundles/preload/main.js and called `window.SignalContext.caishengCaptureVoiceMedia`
    / `caishengTranscribeAudio`. The injected world has no SignalContext (that is the same two-worlds fact
    scripts/inprocess-native-check.cjs now measures), so everything goes through `window.Haituo.call`, which is
    the route names haituo-voice-routes.js:317-319 registers (`capture-voice-media`, `transcribe-audio`).
  * the payload. `bytes` travelled as a typed array over ipcRenderer.invoke. Here the same call may land on the
    protocol fallback, which is JSON (js/haituo-bridge.js:139), so the audio crosses as base64 — the shape the
    WhatsApp side of this product already uses (caisheng-webview-preload.js:1559 reads `result.dataUrl`).
    haituo-voice-routes.js accepts both.
  * the language. 1.6.9 called its own `Ove(text)` to pick the target; this uses the renderer's
    `window.Haituo.incomingTarget`, so a voice note translates to the language the bubbles do. Absent that
    helper the field is simply left out and the route decides, exactly as a payload without it already does.

Class names are measured, not remembered: `.module-message__audio-attachment` occurs in the bundle we ship
(src/app/bundles/preload/main.js), and scripts/signal-voice-layer.test.cjs asserts the string is still there,
so a Signal release that renames it fails a test instead of quietly dropping the button.

One sentence is added rather than ported: `页面没有到主程序的通道，请重新载入海拓` (NO_DOOR). The three literals above
describe media or route failures, and a page whose bridge never came up would otherwise be told to wait for a voice
note that is already downloaded. That state cannot happen inside a spliced preload, which is why 1.6.9 has no match.
*/

const BUTTON_CLASS = 'haituo-signal-voice-transcribe';
const RESULT_CLASS = 'haituo-signal-voice-result';
const AUDIO_SELECTOR = '.module-message__audio-attachment';
const NO_MEDIA = '未能自动获取语音媒体，请等待语音下载完成后重试';
const READ_FAILED = '语音媒体读取失败';
const ANY_FAILED = '语音识别或翻译失败';
// Not a 1.6.9 literal — 1.6.9 had no way to lack the channel. Kept short because it lands in a button title.
const NO_DOOR = '页面没有到主程序的通道，请重新载入海拓';

function source() {
  return "(" + function (config) {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    if (window.__haituoSignalVoiceInstalled) return;
    window.__haituoSignalVoiceInstalled = true;

    const haituo = window.Haituo || {};
    const call = (name, payload) => Promise.resolve(haituo.call ? haituo.call(name, payload) : { ok: false, error: config.noDoor });
    const pickTarget = text => typeof haituo.incomingTarget === "function" ? haituo.incomingTarget(text) : undefined;

    // Two ways a page turns audio into base64: it already holds a Blob, or it holds bytes the main process
    // pulled off the network. Both end up as the same string, and neither is allowed to say nothing on failure.
    const blobToBase64 = blob => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
      reader.onerror = () => reject(Error(READ_FAILED));
      reader.readAsDataURL(blob);
    });
    const bytesToBase64 = bytes => {
      const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      let text = "";
      // One String.fromCharCode over 8 MB of audio would blow the argument limit; 8 KiB at a time never does.
      for (let offset = 0; offset < view.length; offset += 8192) {
        text += String.fromCharCode.apply(null, view.subarray(offset, offset + 8192));
      }
      return window.btoa(text);
    };

    /* The main process click is the fast path: it watches the network and returns the bytes it saw. Signal only
     * fetches a voice note once the play control is used, so 1.6.9 retried the click inside a 60 x 150 ms loop
     * (old-preload.js:21926-21937) and that is what this is.
     */
    const findAudio = async (host, trigger) => {
      let audio = host.querySelector("audio");
      if (audio && (audio.currentSrc || audio.src)) return audio;
      if (trigger && typeof trigger.click === "function") trigger.click();
      for (let attempt = 0; attempt < 60; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 150));
        const all = Array.prototype.slice.call(document.querySelectorAll("audio"));
        audio = host.querySelector("audio")
          || all.filter(item => !item.paused && (item.currentSrc || item.src))[0]
          || all.slice().reverse().filter(item => item.currentSrc || item.src)[0];
        if (audio && (audio.currentSrc || audio.src)) return audio;
        if (attempt === 20 && trigger && typeof trigger.click === "function") trigger.click();
      }
      throw Error(config.noMedia);
    };

    // fetch() first — Signal serves a voice note from a blob: or attachment: URL the page may read. Only if that
    // fails does 1.6.9 replay the element into a MediaRecorder, capped at duration + 1.5 s (old-preload.js:21940-21952).
    const readAudio = async audio => {
      const source = audio.currentSrc || audio.src || (audio.querySelector && audio.querySelector("source") ? audio.querySelector("source").src : "");
      if (source) {
        try {
          const response = await fetch(source, { credentials: "include" });
          if (response.ok) return await response.blob();
        } catch { /* fall through to the recorder, as 1.6.9 did */ }
      }
      if (typeof audio.captureStream === "function" && typeof window.MediaRecorder === "function") {
        const stream = audio.captureStream();
        const chunks = [];
        const recorder = new window.MediaRecorder(stream);
        const done = new Promise((resolve, reject) => {
          recorder.ondataavailable = event => { if (event.data && event.data.size) chunks.push(event.data); };
          recorder.onerror = () => reject(Error(config.readFailed));
          recorder.onstop = () => resolve(new window.Blob(chunks, { type: recorder.mimeType || "audio/webm" }));
        });
        recorder.start(250);
        audio.currentTime = 0;
        await audio.play();
        await Promise.race([
          new Promise(resolve => audio.addEventListener("ended", resolve, { once: true })),
          new Promise(resolve => setTimeout(resolve, Math.min(120000, Math.max(5000, 1000 * (Number(audio.duration) || 60) + 1500)))),
        ]);
        if (recorder.state !== "inactive") recorder.stop();
        const blob = await done;
        if (blob && blob.size) return blob;
      }
      throw Error(config.readFailed);
    };

    const copyButton = (icon, title, text) => {
      const copy = document.createElement("button");
      copy.setAttribute("type", "button");
      copy.textContent = icon;
      copy.title = title;
      copy.setAttribute("aria-label", title);
      Object.assign(copy.style, { border: "0", background: "transparent", color: "inherit", textDecoration: "underline", cursor: "pointer", padding: "2px 4px" });
      copy.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        const clipboard = window.navigator && window.navigator.clipboard;
        if (clipboard && typeof clipboard.writeText === "function") clipboard.writeText(text).catch(() => {});
      });
      return copy;
    };

    const run = async (button, mount, trigger) => {
      button.disabled = true;
      button.textContent = "识别中…";
      const mute = payload => call("capture-voice-media", payload);
      await mute({ muteOnly: true }).catch(() => {});
      try {
        // A missing door is a different failure from media that has not downloaded, and it is one 1.6.9 could not
        // have: its layer was inside the preload, so the channel was always there. Saying 未能自动获取语音媒体 here
        // would send a user waiting for a voice note that is already on disk, so this branch names its own cause.
        if (typeof haituo.call !== "function") throw Error(config.noDoor);
        const control = (trigger.closest && trigger.closest("button,[role=\"button\"]"))
          || mount.querySelector("button[aria-label*=\"play\" i],button[aria-label*=\"audio\" i],button[aria-label*=\"voice\" i],[role=\"button\"][aria-label*=\"play\" i]")
          || trigger;
        const rect = control.getBoundingClientRect ? control.getBoundingClientRect() : {};
        let base64 = "";
        let mimeType = "audio/ogg";
        const captured = await call("capture-voice-media", { x: (rect.left || 0) + (rect.width || 0) / 2, y: (rect.top || 0) + (rect.height || 0) / 2 }).catch(() => null);
        if (captured && captured.ok && captured.bytes && captured.bytes.length) {
          base64 = bytesToBase64(captured.bytes);
          mimeType = captured.mimeType || "audio/ogg";
        } else {
          const audio = await findAudio(mount, trigger);
          const blob = await readAudio(audio);
          mimeType = blob.type || "audio/ogg";
          base64 = await blobToBase64(blob);
        }
        if (!base64) throw Error(config.readFailed);
        const transcript = await call("transcribe-audio", { base64, mimeType, fileName: /webm/iu.test(mimeType) ? "voice.webm" : "voice.ogg" });
        if (!transcript || transcript.ok === false || !transcript.text) {
          throw Error(String((transcript && transcript.error) || "") || config.anyFailed);
        }
        button.textContent = "翻译中…";
        const translated = await call("translate", { text: transcript.text, source: "signal", purpose: "chat", targetLanguage: pickTarget(transcript.text) });
        const answer = translated && translated.ok !== false && translated.text ? translated.text : "";
        if (!answer) throw Error(String((translated && translated.error) || "") || config.anyFailed);
        const output = document.createElement("div");
        output.className = config.resultClass;
        const original = document.createElement("div");
        const translation = document.createElement("div");
        const actions = document.createElement("span");
        Object.assign(output.style, { display: "grid", gap: "5px", width: "100%", maxWidth: "420px", boxSizing: "border-box", marginTop: "7px", padding: "9px 11px", borderRadius: "10px", background: "rgba(255,255,255,.16)", border: "1px solid rgba(127,127,127,.22)", userSelect: "text", cursor: "text", whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: "1.45" });
        original.textContent = "原文：" + transcript.text;
        translation.textContent = "译文：" + answer;
        Object.assign(actions.style, { display: "inline-flex", alignItems: "center", gap: "6px", whiteSpace: "nowrap" });
        actions.append(copyButton("📄", "复制语音转写原文", transcript.text), copyButton("🌐", "复制语音译文", answer));
        output.append(original, translation, actions);
        button.replaceWith ? button.replaceWith(output) : (output.textContent = "", button.parentNode && button.parentNode.replaceChild(output, button));
        mount.appendChild(output);
      } catch (error) {
        // The sentence goes on the button the user can click again, which is the whole point of this branch:
        // 1.6.9 said why in `title`, and the three literals above are what a report quotes back.
        button.disabled = false;
        button.textContent = "失败，点击重试";
        button.title = error instanceof Error ? error.message : String(error || config.anyFailed);
      } finally {
        await mute({ muteOnly: false }).catch(() => {});
      }
    };

    const processed = typeof WeakSet === "function" ? new WeakSet() : null;
    const seen = [];
    const scan = () => {
      const nodes = Array.prototype.slice.call(document.querySelectorAll(config.audioSelector));
      for (const mount of nodes) {
        if (processed ? processed.has(mount) : seen.indexOf(mount) >= 0) continue;
        if (mount.querySelector("." + config.buttonClass + ",." + config.resultClass)) continue;
        processed ? processed.add(mount) : seen.push(mount);
        const trigger = mount.querySelector("button,[role=\"button\"]") || mount;
        const button = document.createElement("button");
        button.setAttribute("type", "button");
        button.className = config.buttonClass;
        button.textContent = "语音转文字并翻译";
        Object.assign(button.style, { display: "block", marginTop: "6px", border: "0", background: "transparent", color: "inherit", textDecoration: "underline", cursor: "pointer" });
        button.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          run(button, mount, trigger);
        });
        mount.appendChild(button);
      }
    };
    let scanTimer = null;
    const schedule = () => { clearTimeout(scanTimer); scanTimer = setTimeout(scan, 650); };
    if (typeof window.MutationObserver === "function") {
      new window.MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
    }
    scan();
    // Published so a regression check can say whether the layer is there at all, rather than inferring it from
    // the button it hopes to find.
    (window.Haituo || (window.Haituo = {})).voice = { installed: true, scan, schedule, strings: { noMedia: config.noMedia, readFailed: config.readFailed, anyFailed: config.anyFailed, noDoor: config.noDoor } };
  } + ")(" + JSON.stringify({ audioSelector: AUDIO_SELECTOR, buttonClass: BUTTON_CLASS, resultClass: RESULT_CLASS, noMedia: NO_MEDIA, readFailed: READ_FAILED, anyFailed: ANY_FAILED, noDoor: NO_DOOR }) + ");";
}

module.exports = { source, BUTTON_CLASS, RESULT_CLASS, AUDIO_SELECTOR, NO_MEDIA, READ_FAILED, ANY_FAILED, NO_DOOR };
