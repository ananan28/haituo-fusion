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
     *   - a per-message allow() that gates asking, rendering and re-rendering.
     * A translation is never paired by guessed line counts and never borrowed from a neighbouring message:
     * each node is anchored to the exact .module-message element it came from.
     */
    const MESSAGE_SELECTOR = ".module-message";
    const TEXT_SELECTOR = ".module-message__text, .module-message-body__text";
    const OWN_SELECTOR = ".haituo-signal-translation";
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

    function isGroupMessage(block) {
      return !!block.querySelector(".module-message__authorDisplayName, .module-message__modules__author-name")
        || !!block.closest(".module-message__container--group");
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

    function translate(block) {
      if (block.closest(OWN_SELECTOR)) return;
      const textNode = block.querySelector(TEXT_SELECTOR);
      if (!textNode) return;
      const text = (textNode.textContent || "").trim();
      if (!text) return;
      const isGroup = isGroupMessage(block);
      const ownGeneration = generation;
      const epoch = policy.epoch;
      const known = remembered.get(block);
      if (known && known.generation === ownGeneration && known.text === text && known.epoch === epoch) return;
      remembered.set(block, { generation: ownGeneration, text, epoch, isGroup });
      if (!policy.allows("incoming", isGroup)) return;
      haituo.call("translate", { text, source: "signal", group: isGroup, policyEpoch: epoch }).then(result => {
        // Three separate ways to be stale: the switches moved, the list virtualised this message away, or the
        // text under this node changed while the request was out.
        if (policy.isStale(epoch) || ownGeneration !== generation) return;
        const now = remembered.get(block);
        if (!now || now.text !== text || !document.contains(block)) return;
        if (!result || !result.ok || !result.text) return;
        mount(block, result.text, ownGeneration);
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
        badge.dataset.collapsed = badge.dataset.collapsed === "1" ? "0" : "1";
        badge.textContent = badge.dataset.collapsed === "1" ? "海拓" : label();
      });
      (document.body || document.documentElement).appendChild(badge);
      window.Haituo.boot = info;
    }).catch(() => {});
  } + ")(" + JSON.stringify(String(profile || "signal-main")) + ", " + JSON.stringify(BRIDGE) + ");";
}

module.exports = { source, BRIDGE };
