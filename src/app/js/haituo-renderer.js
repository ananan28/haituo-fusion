/*
Renderer layer: the source we hand to webContents.executeJavaScript.

The 1.6.x line patched bundles/preload/main.js at 489 lines, of which 220 sit inside Signal's own React
closures — those are the lines that cannot be re-anchored onto a new build (7 of 77 such sites survived into
8.36.0). Everything here finds the UI from the outside instead: query the rendered DOM, mount our own nodes,
and reach the main process through the haituo-bridge protocol. That gives up some of the polish a
compile-time splice can reach, and buys the upgrade path.

source() returns a string because the injected world has no require(). Keeping the generator in a plain module
means the same code can be unit tested in node and asserted for the markers the regression suite looks for.
*/

const BRIDGE = "haituo-bridge:///";

function source(profile) {
  return "(" + function (bootProfile, bridge) {
    const haituo = {
      profile: bootProfile,
      call(name, payload) {
        return fetch(bridge + encodeURIComponent(name), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload || null),
        }).then(response => response.json());
      },
    };
    window.Haituo = haituo;

    /* ------------------------------------------------------- the 1.6.9 translation switches, enforced here
     * 1.6.x read autoTranslateIncoming / backTranslationEnabled / groupBackTranslationEnabled from inside
     * Signal's own message component, where the real messageId and the conversation model were in scope. The
     * injected world sees only the rendered DOM, so the same three guarantees are rebuilt from the outside:
     *   - a policy key that detects a switch change,
     *   - an epoch that invalidates everything decided under the previous key (request in flight, result
     *     arriving late, and text already on screen),
     *   - a per-message allow() that gates asking, rendering and re-rendering, read from the same two probes
     *     1.6.9 used: whether the bubble is a group one and whether it was sent rather than received.
     * A translation is never paired by guessed line counts and never borrowed from a neighbouring message:
     * each node is anchored to the exact .module-message element it came from.
     */
    const MESSAGE_SELECTOR = ".module-message";
    // 8.36.0 renders a message body into .module-message__text and nothing else: scripts/back-translation.test.cjs
    // measures every shipped bundle byte, where .module-message-body__text comes back -1 in all of them. It stays as
    // a last resort, but as a separate lookup rather than the tail of one list: querySelector resolves a selector
    // list in document order, not in the order the alternatives are written, so the old single list let a quote
    // block that uses the retired class win the lookup and we translated the quoted words instead of the message.
    const TEXT_SELECTORS = [ ".module-message__text, .MessageText, [data-testid=\"message-text\"]", ".module-message-body__text" ];
    const OWN_SELECTOR = ".haituo-signal-translation";
    function textNodeOf(block) {
      for (const selector of TEXT_SELECTORS) {
        const found = block.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
    let remembered = new WeakMap();
    let generation = 0;

    const policy = {
      key: null,
      epoch: 0,
      config: null,
      refresh(next) {
        const cfg = next && typeof next === "object" ? next : {};
        const key = JSON.stringify([
          cfg.autoTranslateIncoming !== false,
          cfg.backTranslationEnabled !== false,
          cfg.groupBackTranslationEnabled !== false,
        ]);
        const previous = policy.key;
        policy.config = cfg;
        policy.key = key;
        if (previous !== null && previous !== key) {
          policy.epoch += 1;
          forget();
          schedule();
        }
        if (previous === null) start();
        return policy.epoch;
      },
      allows(direction, isGroup) {
        const cfg = policy.config || {};
        if (direction === "back") {
          return cfg.backTranslationEnabled !== false
            && (!isGroup || cfg.groupBackTranslationEnabled !== false);
        }
        // 1.6.9 answered a row from three switches and two probes, in this order (old-preload.js:960340):
        //   outgoing ? backTranslationEnabled !== false && (!group || groupBackTranslationEnabled !== false)
        //            : group ? groupBackTranslationEnabled !== false : autoTranslateIncoming !== false;
        // The switch names read backwards at first, so here is 1.6.9's own settings HTML (old-main.js:1095805):
        // autoTranslateIncoming is 接收回译, backTranslationEnabled is 发送回译, groupBackTranslationEnabled is
        // 群组回译. Turning 群组回译 off therefore hid the line under every group bubble, incoming or sent —
        // not merely the second request. The previous port collapsed all three rows onto autoTranslateIncoming,
        // which is scripts/PARITY.md gap 2.
        if (direction === "outgoing") {
          return policy.allows("back", isGroup);
        }
        if (direction === "incoming") {
          return isGroup ? cfg.groupBackTranslationEnabled !== false : cfg.autoTranslateIncoming !== false;
        }
        return cfg.autoTranslateIncoming !== false;
      },
      isStale(epoch) {
        return epoch !== policy.epoch;
      },
    };
    window.Haituo.policy = policy;

    function forget() {
      // A WeakMap cannot be cleared, and iterating the DOM to unmount is the part that matters: bumping the
      // generation makes every node and every in-flight decision from the old switches unreachable.
      generation += 1;
      remembered = new WeakMap();
      document.querySelectorAll(OWN_SELECTOR).forEach(node => node.remove());
    }

    // 1.6.9 probed three class names; every one of them is -1 in the bytes we now ship (see the preflight of
    // scripts/back-translation.test.cjs), so on this core a group message was indistinguishable from a private
    // one and groupBackTranslationEnabled could never be enforced. 8.36.0 marks a group message two ways, both
    // rendered only under conversationType === 'group' && direction === 'incoming': the author avatar container
    // and the author line. The old probes stay as harmless fallbacks because the same scanner runs over WhatsApp
    // and the child surfaces, which still use them.
    function isGroupMessage(block) {
      return !!block.querySelector(".module-message__author-avatar-container")
        || !!block.querySelector(".module-message__author")
        || !!block.querySelector(".module-message__authorDisplayName, .module-message__modules__author-name")
        || !!block.closest(".module-message__container--group");
    }

    // The other half of 1.6.9's allowed(): which side of the conversation the bubble is on. It probed
    // host.matches('.module-message--outgoing') plus host.querySelector('.module-message__container--outgoing')
    // (old-preload.js:960350), and both class names are literals of the bytes we ship — measured at 2071109 and
    // 2068104 by scripts/back-translation.test.cjs — so the same probe transfers here. `block` is already the
    // .module-message element, which is why the modifier class is read off its own class list.
    function isOutgoingMessage(block) {
      return !!(block.classList && block.classList.contains("module-message--outgoing"))
        || !!block.querySelector(".module-message__container--outgoing");
    }

    function unmount(block) {
      const existing = block.nextElementSibling;
      if (existing && existing.classList && existing.classList.contains("haituo-signal-translation")) existing.remove();
    }

    function mount(block, text, ownGeneration) {
      if (ownGeneration !== generation) return;
      const previous = block.nextElementSibling;
      if (previous && previous.classList && previous.classList.contains("haituo-signal-translation")) {
        previous.textContent = text;
        return;
      }
      const node = document.createElement("div");
      node.className = "haituo-signal-translation";
      node.setAttribute("dir", "auto");
      node.textContent = text;
      block.insertAdjacentElement("afterend", node);
    }

    // 回译: at old-preload.js:9341494 (and again in the WhatsApp page code at 7326170) 1.6.9 took the text it had
    // just produced and asked for it a second time with targetLanguage zh-CN, then wrote the answer back through
    // the same status writer under a 回译： prefix — a failed request said 回译暂时不可用 rather than going quiet, and
    // both branches re-checked the switches plus window.__haituoBackPolicyEpoch before rendering. policy.epoch is
    // that epoch here, so a late answer belongs to the previous key and disappears.
    function backTranslate(block, sourceText, translated, isGroup, ownGeneration, epoch) {
      if (!policy.allows("back", isGroup)) return;
      haituo.call("translate", {
        text: translated, source: "signal", group: isGroup, policyEpoch: epoch,
        targetLanguage: "zh-CN", purpose: "chat", backTranslation: true,
      }).then(result => {
        if (policy.isStale(epoch) || ownGeneration !== generation) return;
        if (!policy.allows("back", isGroup)) return;
        const now = remembered.get(block);
        if (!now || now.text !== sourceText || !document.contains(block)) return;
        // An empty answer is the one case 1.6.9 left alone: `回译：` with nothing after it is worse than silence.
        const text = result && typeof result.text === "string" ? result.text.trim() : "";
        if (!text) return;
        mount(block, "回译：" + text, ownGeneration);
      }).catch(() => {
        if (policy.isStale(epoch) || ownGeneration !== generation) return;
        if (!policy.allows("back", isGroup)) return;
        const now = remembered.get(block);
        if (!now || now.text !== sourceText || !document.contains(block)) return;
        mount(block, "回译暂时不可用", ownGeneration);
      });
    }

    function translate(block) {
      if (block.closest(OWN_SELECTOR)) return;
      const textNode = textNodeOf(block);
      if (!textNode) return;
      const text = (textNode.textContent || "").trim();
      if (!text) return;
      const isGroup = isGroupMessage(block);
      const isOutgoing = isOutgoingMessage(block);
      const ownGeneration = generation;
      const epoch = policy.epoch;
      const known = remembered.get(block);
      // A row whose text, direction, group status or policy epoch all match was already decided this pass.
      // Without isGroup here, a bubble that only now shows its author line would reuse the old record and never
      // ask again — which is how a group message slips past groupBackTranslationEnabled.
      if (known && known.generation === ownGeneration && known.text === text && known.epoch === epoch
        && known.isGroup === isGroup && known.isOutgoing === isOutgoing) return;
      remembered.set(block, { generation: ownGeneration, text, epoch, isGroup, isOutgoing });
      if (!policy.allows(isOutgoing ? "outgoing" : "incoming", isGroup)) {
        // 1.6.9 re-read allowed() on every render and set style.display from it, so a bubble whose group marker
        // only now appeared lost its line on the spot. policy.epoch only moves when a switch moves, so the
        // late-marker case has to take the node back down here or the row keeps a line the switches forbid.
        unmount(block);
        return;
      }
      // A sent bubble is 1.6.9's 发送回译 surface: one request over its own text, mounted plainly (Ive's effect
      // calls run() once and run() calls records.translate once). Chaining the second request here would put a
      // provider call on words the user typed himself, which is a request 1.6.9 never made for a row.
      if (isOutgoing) {
        haituo.call("translate", { text, source: "signal", group: isGroup, policyEpoch: epoch }).then(result => {
          if (policy.isStale(epoch) || ownGeneration !== generation) return;
          const now = remembered.get(block);
          if (!now || now.text !== text || !document.contains(block)) return;
          if (!policy.allows("outgoing", isGroup)) return;
          if (!result || !result.ok || !result.text) return;
          mount(block, result.text, ownGeneration);
        }).catch(() => {});
        return;
      }
      haituo.call("translate", { text, source: "signal", group: isGroup, policyEpoch: epoch }).then(result => {
        // Three separate ways to be stale: the switches moved, the list virtualised this message away, or the
        // text under this node changed while the request was out.
        if (policy.isStale(epoch) || ownGeneration !== generation) return;
        const now = remembered.get(block);
        if (!now || now.text !== text || !document.contains(block)) return;
        if (!result || !result.ok || !result.text) return;
        mount(block, result.text, ownGeneration);
        // Only ever after a successful mount: the 回译 line replaces the translation line in the same node, so
        // asking before the first answer is on screen would leave a bare 回译： where no translation is.
        backTranslate(block, text, result.text, isGroup, ownGeneration, epoch);
      }).catch(() => {});
    }

    let queued = false;
    function schedule() {
      if (queued) return;
      queued = true;
      setTimeout(() => {
        queued = false;
        document.querySelectorAll(MESSAGE_SELECTOR).forEach(translate);
      }, 120);
    }

    let watching = false;
    function start() {
      if (watching) return;
      watching = true;
      new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
      schedule();
    }

    haituo.scan = schedule;

    // Pull the switches once so a window that opens between two saves still knows the policy; the main process
    // pushes every later change straight into policy.refresh (see js/haituo-boot.js).
    haituo.call("get-translation-config").then(info => {
      policy.refresh(info && info.config ? info.config : info);
    }).catch(() => {});

    const mark = () => {
      if (!document.documentElement) return false;
      document.documentElement.setAttribute("data-haituo-boot", haituo.profile);
      return true;
    };
    if (!mark()) document.addEventListener("DOMContentLoaded", mark);

    /* ------------------------------------------------------------------ the settings panel
     * The 1.6.9 panel was built inside Signal's React tree by the preload splice; on the injection layer it is a
     * DOM surface owned by js/haituo-settings-panel.js, which installs window.Haituo.settings and reaches the
     * main process through the same routes as everything above. Its generator lives in the main process and
     * needs ctx, so it is NOT appended from here: this string runs in the injected world, which has no module
     * loader. haituo-boot.js concatenates panelSource(ctx) onto the same executeJavaScript payload — asserting
     * it in this file once meant a catch that swallowed a ReferenceError on every page and shipped no panel at
     * all. The badge below still degrades honestly: with no panel installed it only collapses itself, and
     * boot-info reports haituo-settings-panel as a pending feature.
     */

    // The boot badge is the visible proof the layer is alive: top-left on purpose, because a floating entry
    // anchored to the right edge of a wide window ends up off his screen.
    haituo.call("boot-info").then(info => {
      if (!info || !info.ok || document.getElementById("haituo-boot-badge")) return;
      const label = () => "海拓 " + (info.release || info.profile) + " · Signal " + (info.signalProtocolVersion || "?")
        + " · Electron " + info.electron + (info.pendingFeatures.length ? " · 待补 " + info.pendingFeatures.length : "");
      const badge = document.createElement("button");
      badge.id = "haituo-boot-badge";
      badge.textContent = label();
      badge.title = info.pendingFeatures.length ? "尚未接上的功能：" + info.pendingFeatures.join("、") : "海拓注入层已生效";
      badge.addEventListener("click", () => {
        // Clicking the badge opens the settings panel, which is why the entry point has to be on screen; the
        // badge itself collapses to two characters so it never covers the conversation list.
        if (window.Haituo.settings && window.Haituo.settings.toggle()) return;
        badge.dataset.collapsed = badge.dataset.collapsed === "1" ? "0" : "1";
        badge.textContent = badge.dataset.collapsed === "1" ? "海拓" : label();
      });
      (document.body || document.documentElement).appendChild(badge);
      window.Haituo.boot = info;
    }).catch(() => {});
  } + ")(" + JSON.stringify(String(profile || "signal-main")) + ", " + JSON.stringify(BRIDGE) + ");";
}

module.exports = { source, BRIDGE };
