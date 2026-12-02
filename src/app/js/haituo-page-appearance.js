'use strict';
/*
The bubble layer that lives inside the page, not in the main process.

Why a second one is needed — 1.6.9 styled Signal bubbles from two places, and only one of them survived the
upgrade:

  * `bundles/main.js` (`haituoApplyNativeSignalAppearance`) injected CSS from outside the page. That half is
    ported: js/haituo-child-routes.js:526 `applyNativeAppearance()`.
  * `bundles/preload/main.js` (`haituoApplySignalIncomingAppearance`, offset 930995 in the 1.6.9 bundle) ran
    *inside* the account page. In this build `bundles/` is byte-frozen to official 8.36.0 —
    scripts/check-signal-frozen.py hashes it — so that function had no home, and the port dropped it. What he
    sees is the settings panel colour never reaching the bubbles ("signal 气泡也没好").

What the page-side half does that the main-side half cannot:

  1. It also covers `.module-message--incoming .module-message__container` / `--outgoing`. 8.36 emits that
     shape — stylesheets/manifest.css has rules like
     `.module-message--incoming.module-message--collapsed-above .module-message__container{border-start-start-radius:4px}`
     — and on those messages the direction modifier sits on the wrapper, so a rule naming only
     `.module-message__container--incoming` matches nothing.
  2. It writes `style.setProperty('background', color, 'important')` onto the element itself. An author-level
     `!important` class rule loses to an inline `!important`, which is what the iso probes measured on his live
     DOM (bubblecheck/iso2.txt: `:root only` moved the incoming bubble and left `outBg:"rgb(18, 52, 86)"`).
  3. It re-runs every 800 ms, so a bubble Signal renders after the last config push still gets painted.

The CSS text, the selector list, the `#2c6bed` default for an unset outgoing colour, the `>18px` min-width rule
and the 800 ms timer are carried verbatim from that splice. Only the way the config arrives is this host's:
1.6.9 pulled it through `SignalContext.caishengGetTranslationConfig` and pushed through
`caishengOnTranslationConfig`, neither of which exists over a frozen core. Here they are the two channels main
already writes — `caisheng:get-translation-config`, and the `caisheng:translation-config-changed` broadcast at
js/haituo-settings.js:215 that reaches every webContents including each pane.

Both are reached through the *raw* ipcRenderer handed in by js/haituo-page-preload.js: an in-process account
wraps `ipcRenderer.on`, so a bare subscription would listen on the relayed name and never hear the parent.
*/

const CONFIG_PULL = "caisheng:get-translation-config";
const CONFIG_PUSH = "caisheng:translation-config-changed";
const STYLE_ID = "haituo-signal-incoming-appearance";
const HEX = /^#[0-9a-f]{6}$/iu;
const REAPPLY_MS = 800;

function normalize(config) {
  const color = HEX.test(config?.incomingBubbleColor || "") ? config.incomingBubbleColor : "";
  const outgoingColor = HEX.test(config?.outgoingBubbleColor || "") ? config.outgoingBubbleColor : "#2c6bed";
  const fontSize = Math.max(12, Math.min(24, Number(config?.chatFontSize) || 15));
  return { color, outgoingColor, fontSize };
}

function styleText({ color, outgoingColor, fontSize }) {
  return `${color ? `html body .module-message__container--incoming,html body .module-message--incoming .module-message__container{background:${color}!important;background-image:none!important}` : ``}html body .module-message__container--outgoing,html body .module-message--outgoing .module-message__container{background:${outgoingColor}!important;background-image:none!important}html body .module-message__text,html body .MessageText,html body .module-message-body__text{line-height:1.34!important;height:auto!important}${fontSize > 18 ? `html body .module-message__container--incoming:has(.module-message__text),html body .module-message__container--outgoing:has(.module-message__text){min-width:${Math.min(300, 160 + (fontSize - 18) * 18)}px!important;box-sizing:border-box!important}` : ``}`;
}

const BUBBLE_SETS = [
  [`.module-message__container--incoming,.module-message--incoming .module-message__container`, "__haituoIncomingColor"],
  [`.module-message__container--outgoing,.module-message--outgoing .module-message__container`, "__haituoOutgoingColor"],
];

/* The DOM pass. Returns how many bubbles it touched so a packaged regression can tell "no message on screen"
 * apart from "this code never ran" — from a colour sample those two look identical. */
function paintBubbles(doc, colors) {
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;
  let touched = 0;
  for (const [selectors, colorKey] of BUBBLE_SETS) {
    const selected = colors?.[colorKey] || "";
    let nodes = [];
    try {
      nodes = doc.querySelectorAll(selectors);
    } catch {
      continue;
    }
    for (const bubble of nodes) {
      touched += 1;
      try {
        if (selected) {
          bubble.style.setProperty("background", selected, "important");
          bubble.style.setProperty("background-image", "none", "important");
          bubble.dataset.haituoIncomingCustom = "1";
        } else if (bubble.dataset.haituoIncomingCustom) {
          bubble.style.removeProperty("background");
          bubble.style.removeProperty("background-image");
          delete bubble.dataset.haituoIncomingCustom;
        }
      } catch {}
    }
  }
  return touched;
}

function apply(config, log = console) {
  const doc = typeof document === "undefined" ? null : document;
  if (!doc) return { ok: false, reason: "no-document", bubbles: 0 };
  // A preload runs at document-start, when <html> can still be missing. One retry on the event that creates it,
  // because the paint below has nowhere to go without it; the main-process insertCSS covers the same settings
  // in the meantime.
  if (!doc.documentElement) {
    try {
      doc.addEventListener?.("DOMContentLoaded", () => apply(config, log), { once: true });
    } catch {}
    return { ok: false, reason: "no-document-element", bubbles: 0 };
  }
  const normalized = normalize(config);
  let style = doc.getElementById ? doc.getElementById(STYLE_ID) : null;
  if (!style) {
    style = doc.createElement("style");
    style.id = STYLE_ID;
    doc.documentElement.append(style);
  }
  const css = styleText(normalized);
  if (style.textContent !== css) style.textContent = css;
  const chosen = { __haituoIncomingColor: normalized.color, __haituoOutgoingColor: normalized.outgoingColor };
  const repaint = () => paintBubbles(doc, chosen);
  const bubbles = repaint();
  // Splice's own names, so anything in the page world that reads them still can.
  try {
    const world = typeof window === "undefined" ? null : window;
    if (world) {
      world.__haituoIncomingColor = chosen.__haituoIncomingColor;
      world.__haituoOutgoingColor = chosen.__haituoOutgoingColor;
      world.__haituoApplyBubbleColors = repaint;
      if (!world.__haituoIncomingColorTimer) {
        world.__haituoIncomingColorTimer = setInterval(repaint, REAPPLY_MS);
        world.__haituoIncomingColorTimer.unref?.();
      }
    }
  } catch {}
  log.info?.(`Haituo bubble layer applied in the page: incoming=${normalized.color || "(core)"} outgoing=${normalized.outgoingColor} font=${normalized.fontSize}px bubbles=${bubbles}`);
  return { ok: true, reason: "applied", bubbles, css };
}

function install({ on, invoke, log = console }) {
  const seen = { pushes: 0, pulls: 0, applied: 0, bubbles: 0 };
  const record = result => {
    if (!result?.ok) return;
    seen.applied += 1;
    seen.bubbles = result.bubbles;
  };
  try {
    on?.(CONFIG_PUSH, (event, next) => {
      if (!next || typeof next !== "object") return;
      seen.pushes += 1;
      record(apply(next, log));
    });
  } catch (error) {
    log.warn(`Haituo bubble listener is not installed: ${error?.message ?? error}`);
  }
  // The broadcast only fires on a change, so the settings already on disk have to be pulled once.
  const first = invoke?.(CONFIG_PULL);
  if (first) {
    seen.pulls = 1;
    Promise.resolve(first)
      .then(config => {
        if (!config || typeof config !== "object") return;
        record(apply(config, log));
      })
      .catch(error => log.warn(`Haituo could not read the saved appearance: ${error?.message ?? error}`));
  }
  return { state: () => ({ ...seen }) };
}

module.exports = { install, apply, normalize, styleText, paintBubbles, STYLE_ID, CONFIG_PULL, CONFIG_PUSH, REAPPLY_MS };
