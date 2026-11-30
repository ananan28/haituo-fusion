/*
Renderer layer: the source we hand to webContents.executeJavaScript.

The 1.6.x line patched bundles/preload/main.js at 489 lines, of which 220 sit inside Signal's own React
closures — those are the lines that cannot be re-anchored onto a new build (7 of 77 such sites survived into
8.36.0). Everything here finds the UI from the outside instead: query the rendered DOM, mount our own nodes,
and reach the main process with it. The door is js/haituo-page-preload.js (window.haituoPageBridge.call, over the
caisheng:bridge ipc channel) because the page's own CSP refuses a fetch to haituo-bridge://; the protocol route is
kept as a fallback for a page that has no preload. Nothing here depends on the bundle's internals, so it keeps
working across Signal releases.

source() returns a string because the injected world has no require(). Keeping the generator in a plain module
means the same code can be unit tested in node and asserted for the markers the regression suite looks for.
*/

const BRIDGE = "haituo-bridge:///";

function source(profile) {
  return "(" + function (bootProfile, bridge) {
    const haituo = {
      profile: bootProfile,
      /* Which door the last call used: "ipc" is js/haituo-page-preload.js handing the request to the main process
       * over the caisheng:bridge channel, "protocol" is the haituo-bridge:/// fetch. The second one is what the
       * packaged app tried before this file existed and Signal's own policy refused it — src/app/background.html:19
       * declares connect-src 'self' https: wss: attachment: bundles: blob:, and that file is byte-frozen, so the
       * preload is the only way the page can reach the main process. The field is printed in the failure badge, so
       * "no translation" and "the page has no door" are never the same report again.
       */
      transport: "none",
      call(name, payload) {
        const door = window.haituoPageBridge;
        if (door && typeof door.call === "function") {
          haituo.transport = "ipc";
          // A rejected invoke is a route that threw in the main process. Every caller already reads
          // {ok:false,error}, so say it in that shape instead of leaving an unhandled rejection behind.
          return Promise.resolve(door.call(name, payload === undefined ? null : payload)).then(
            value => value,
            error => ({ok: false, error: "主程序拒绝了 " + name + "：" + String((error && error.message) || error)})
          );
        }
        haituo.transport = "protocol";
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

    /* ------------------------------------------------- the per-message controls 1.6.9 drew inside every row
     * scripts/PARITY.md's audit row for this release: 「逐条消息「翻译本条消息 / 重试翻译 / 更新常驻译文」 —
     * the 1.6.9 preload had it three times over (old-preload.js:962410 and the two page-code copies), and the
     * injection layer had none of it: schedule() translated the whole screen and a row the user could not get
     * translated had no button, no retry and no reason. Ive (scripts/signal-message-component-161.txt) is the
     * reference bytes; this is that component restated as DOM, because the injected world has no React.
     *
     * Two nodes per row, and that split is deliberate. The text surface stays .haituo-signal-translation — the
     * class haituo-layout.css lays out and every mount/visibility assertion in scripts/back-translation.test.cjs
     * reads — and the controls go in a sibling .CaishengMessageTranslation, which keeps 1.6.9's own class name
     * and its data-haituo-message-id so the row, the record and the DOM suites all speak one message id.
     * Merging them would put buttons inside the node whose textContent is the translation.
     *
     * The request is 1.6.9's request, and this is what makes 常驻译文 actually resident: with messageId and
     * purpose "chat" the route hands the job to haituoTranslateAttached (engine:608) and the answer is
     * committed to the protected message store, instead of living only as long as this paint.
     */
    const STRIP_CLASS = "CaishengMessageTranslation";
    const statuses = new WeakMap();

    // HaituoIncomingTarget, taken verbatim from old-preload.js:21459. A row written in Chinese asks for
    // English, anything else asks for Chinese, and links do not count as evidence of a language.
    function incomingTarget(text) {
      const content = String(text || "").replace(/https?:\/\/\S+|www\.\S+/giu, " ");
      const han = (content.match(/\p{Script=Han}/gu) || []).length;
      const latin = (content.match(/[a-z]+(?:['’][a-z]+)?/giu) || []).length;
      return han > latin ? "en" : "zh-CN";
    }

    // HaituoFormatMessageParagraphs (old-preload.js:22004): keep a multi-paragraph message in paragraphs,
    // because a provider that flattens \n\n into one wall of text makes a long message unreadable. It has no
    // Signal dependency, so it ports as written.
    function formatParagraphs(text, translation) {
      const paragraphs = String(text || "").replace(/\r\n/gu, "\n").split(/\n\s*\n+/u).map(part => part.trim()).filter(Boolean);
      const output = String(translation || "").trim();
      if (paragraphs.length < 2 || !output) return output;
      const existing = output.split(/\n\s*\n+/u).map(part => part.trim()).filter(Boolean);
      if (existing.length === paragraphs.length) return existing.join("\n\n");
      const lines = output.split(/\n+/u).map(part => part.trim()).filter(Boolean);
      if (lines.length === paragraphs.length) return lines.join("\n\n");
      const flat = output.replace(/\s*\n\s*/gu, " ").trim();
      const candidates = [...flat.matchAll(/[。！？；;!?]|\.(?=\s|$)/gu)].map(match => match.index + match[0].length);
      if (candidates.length < paragraphs.length - 1) candidates.push(...[...flat.matchAll(/\s+/gu)].map(match => match.index));
      const sorted = [...new Set(candidates)].sort((a, b) => a - b);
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

    /* Which message is this row? 1.6.9 read the id out of React props, which the injected world never sees. The
     * 8.36.0 renderer emits it as an attribute on the row wrapper, measured in the shipped bytes at
     * bundles/preload/main.js:5986786 — jsx(`div`,{"data-message-id":e.id,role:`listitem`,…}) — and the same
     * core queries `[data-message-id]` inside a row at 6133631, so both shapes are read here.
     */
    function messageIdOf(block) {
      const row = block.closest("[data-message-id]") || block.querySelector("[data-message-id]");
      return String((row && row.getAttribute("data-message-id")) || "");
    }

    // The last ten bodies, cut to 6000 characters, exactly as Ive built its context (old-preload.js:960332).
    function contextOf() {
      const found = document.querySelectorAll(TEXT_SELECTORS[0]);
      const list = [];
      for (let at = Math.max(0, found.length - 10); at < found.length; at += 1) list.push((found[at].textContent || "") + "");
      return list.join("\n").slice(-6000);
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

    function makeButton(className, onClick) {
      const button = document.createElement("button");
      button.setAttribute("type", "button");
      button.className = className;
      button.addEventListener("click", onClick);
      return button;
    }

    // Build the control row once per message element. Every label, title and disabled state is written by
    // paintStrip, so one function owns what the user reads.
    function ensureStrip(block, record) {
      const status = statuses.get(block);
      if (status && status.node && document.contains(status.node)) return status;
      const strip = document.createElement("span");
      strip.className = STRIP_CLASS;
      strip.setAttribute("data-haituo-message-id", record.messageId || "");
      strip.setAttribute("dir", "auto");
      const bar = document.createElement("span");
      bar.className = STRIP_CLASS + "__bar";
      const error = document.createElement("span");
      error.className = STRIP_CLASS + "__error";
      error.setAttribute("role", "status");
      const parts = {
        bar, error,
        action: makeButton(STRIP_CLASS + "__action", () => {
          const current = remembered.get(block);
          // 1.6.9's onClick was run(!!visible.translation): the same button that translates an untouched row
          // re-translates a row that already has a line, and forces the durable record to be rewritten.
          if (current) return void ask(block, current, !!current.forward);
          // forget() drops every row verdict the moment a switch moves, but the row and its strip stay on
          // screen. Returning here would make the button dead at exactly the moment he changed a setting, so the
          // row is read again — and if the row really is gone, the status line says so instead of saying nothing.
          translate(block);
          const rebuilt = remembered.get(block);
          if (rebuilt) return void ask(block, rebuilt, !!rebuilt.forward);
          const missing = statuses.get(block);
          if (missing) {
            missing.note = "这条消息已经不在屏幕上，请滚到它的位置再点";
            paintStrip(block, true);
          }
        }),
        source: makeButton(STRIP_CLASS + "__copy", () => copyOut(block, "source")),
        result: makeButton(STRIP_CLASS + "__copy", () => copyOut(block, "result")),
      };
      parts.source.setAttribute("aria-label", "复制原文");
      parts.source.textContent = "📄";
      parts.result.setAttribute("aria-label", "复制译文");
      parts.result.textContent = "🌐";
      bar.appendChild(parts.action);
      strip.appendChild(bar);
      strip.appendChild(error);
      // Keep the text line first: mount() inserts it straight after the row, so the strip sits behind it.
      const after = block.nextElementSibling;
      const anchor = after && after.classList && after.classList.contains("haituo-signal-translation") ? after : block;
      anchor.insertAdjacentElement("afterend", strip);
      const next = { node: strip, parts, busy: false, error: "", note: "", copyMounted: false, paint: "" };
      statuses.set(block, next);
      paintStrip(block);
      return next;
    }

    // navigator is not guaranteed in every world this string runs (the child views and the node harness), and a
    // copy that silently does nothing is the failure mode this release keeps being told to avoid.
    function copyOut(block, which) {
      const record = remembered.get(block);
      const status = statuses.get(block);
      if (!record || !status) return;
      const value = which === "source" ? record.text : record.forward;
      const label = which === "source" ? "原文" : "译文";
      const say = message => { status.error = ""; status.note = message; paintStrip(block, true); };
      const clipboard = window.navigator && window.navigator.clipboard;
      if (!value) return say("这条消息还没有" + label);
      if (!clipboard || typeof clipboard.writeText !== "function") return say(label + "复制失败：本机没有剪贴板接口");
      let written;
      try {
        written = clipboard.writeText(value);
      } catch (error) {
        return say(label + "复制失败：" + String((error && error.message) || error));
      }
      Promise.resolve(written).then(() => say(label + "已复制"), error => say(label + "复制失败：" + String((error && error.message) || error)));
    }

    function paintStrip(block, force) {
      const status = statuses.get(block);
      if (!status || !status.node || !document.contains(status.node)) return;
      const record = remembered.get(block) || {};
      const shown = !!record.forward;
      // Ive's own label ladder: 翻译中… while a request is out, 重新翻译 once the row has a line, 重试翻译 after a
      // failure, 翻译 otherwise — and the title says what the click does to the 常驻 record.
      const label = status.busy ? "翻译中…" : shown ? "重新翻译" : status.error ? "重试翻译" : "翻译";
      const title = shown ? "重新翻译并更新本条常驻译文" : "翻译本条消息";
      const message = status.error || status.note || "";
      const signature = [label, title, status.busy ? 1 : 0, shown ? 1 : 0, message].join("\0");
      if (!force && signature === status.paint) return;
      status.paint = signature;
      const parts = status.parts;
      parts.action.textContent = label;
      parts.action.setAttribute("title", title);
      parts.action.disabled = !!status.busy;
      if (shown && !status.copyMounted) {
        parts.bar.appendChild(parts.source);
        parts.bar.appendChild(parts.result);
        status.copyMounted = true;
      } else if (!shown && status.copyMounted) {
        parts.source.remove();
        parts.result.remove();
        status.copyMounted = false;
      }
      parts.error.textContent = message;
    }

    /* One function for the automatic pass and the button, because 1.6.9 had one: Ive's effect called run(false)
     * when the row appeared and run(true) when the user clicked. `force` is what turns a cache read into a new
     * provider call that overwrites the stored 常驻译文 (store:54 `if (stored && !request.forceRefresh) return
     * stored`), and it is the reason 「重新翻译」 can disagree with a stale record.
     */
    function ask(block, record, force) {
      const status = ensureStrip(block, record);
      const ownGeneration = generation;
      const epoch = policy.epoch;
      const token = (status.token || 0) + 1;
      status.token = token;
      status.busy = true;
      status.error = "";
      status.note = "";
      const request = {
        text: record.text, source: "signal", group: record.isGroup, policyEpoch: epoch,
        messageId: record.messageId, targetLanguage: incomingTarget(record.text), purpose: "chat",
        context: contextOf(), forceRefresh: !!force, attachmentOnly: false, localMessageRecord: false,
      };
      // 1.6.9 named a provider on every call; here the non-forced call leaves it out so
      // haituo-translate-routes.js:227 resolves stored.chatTranslationProvider from the settings the page
      // cannot read in full (the page's copy of the config is redacted). A forced call names the smart
      // retranslate service, which is a literal, not a key.
      if (force) request.provider = "smart-retranslate";
      paintStrip(block, true);
      haituo.call("translate", request).then(result => {
        if (status.token !== token || ownGeneration !== generation || policy.isStale(epoch)) return;
        // Three ways to be stale, all of them real: the row was virtualised away, its text changed, or it
        // re-decided (new record object) while the request was out — a bubble that only now shows its author
        // line must not have an answer made under the private verdict written back onto it.
        const now = remembered.get(block);
        if (now !== record || !document.contains(block)) return;
        // A result answers {text, provider, cached, attached}; a route that threw answers {ok:false, error}
        // (haituo-bridge.js:150 hands the route's value through untouched, it never adds ok:true). Reading
        // result.ok here is what made every packaged row look untranslated.
        if (!result || result.ok === false || !result.text) {
          status.busy = false;
          // Every failure has to leave a sentence on screen. A route that threw answers {ok:false,error} with
          // the message, but a bridge that resolved to null or to an empty answer carries none — and a row that
          // goes back to looking untouched after a click is the one outcome he reports as「点了没反应」.
          status.error = String((result && result.error) || "") || "翻译失败，点击重试";
          paintStrip(block, true);
          return;
        }
        const shown = formatParagraphs(record.text, result.text);
        record.forward = shown;
        now.forward = shown;
        status.busy = false;
        status.error = "";
        mount(block, shown, ownGeneration);
        paintStrip(block, true);
        // Only ever after a successful mount: the 回译 line replaces the translation line in the same node, so
        // asking before the first answer is on screen would leave a bare 回译： where no translation is.
        if (!record.isOutgoing) backTranslate(block, record.text, shown, record.isGroup, ownGeneration, epoch);
      }).catch(error => {
        if (status.token !== token) return;
        status.busy = false;
        // The message the provider gave is what 1.6.9 printed; a network-layer failure with no message still
        // has to say something a user can act on.
        status.error = String((error && error.message) || "") || "翻译失败，点击重试";
        paintStrip(block, true);
      });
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
        && known.isGroup === isGroup && known.isOutgoing === isOutgoing) {
        // Nothing to re-decide, but the row's own button still has to describe what is on screen: a manual
        // pass changes the line without moving a switch or the generation.
        paintStrip(block);
        return;
      }
      const record = { generation: ownGeneration, text, epoch, isGroup, isOutgoing, messageId: messageIdOf(block), forward: "" };
      remembered.set(block, record);
      // The button is drawn whether or not a switch auto-translates this row. 1.6.9 mounted Ive for every
      // non-quoted message and let its own click override the switches, and a row the switches hide is exactly
      // the row he wants one entry point for.
      ensureStrip(block, record);
      if (!policy.allows(isOutgoing ? "outgoing" : "incoming", isGroup)) {
        // 1.6.9 re-read allowed() on every render and set style.display from it, so a bubble whose group marker
        // only now appeared lost its line on the spot. policy.epoch only moves when a switch moves, so the
        // late-marker case has to take the node back down here or the row keeps a line the switches forbid.
        unmount(block);
        return;
      }
      // A sent bubble is 1.6.9's 发送回译 surface: one request over its own text, mounted plainly. Chaining the
      // second request here would put a provider call on words the user typed himself, which is a request
      // 1.6.9 never made for a row — ask() keeps that split through record.isOutgoing.
      ask(block, record, false);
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
    /* Published for js/haituo-signal-voice.js, which translates the words of a voice note and must pick the same
     * target language a bubble gets. 1.6.9 had both flows in one splice file calling the same Ove(); split in
     * two strings, the rule would otherwise be free to drift.
     */
    haituo.incomingTarget = incomingTarget;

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

    /* The badge is the visible proof the layer is alive, in both directions.
     *
     * Success reads 海拓 1.7.5 · Signal 8.36.0 · Electron 44.1.0 and opens the settings panel; top-left on
     * purpose, because a floating entry anchored to the right edge of a wide window ends up off his screen.
     *
     * Failure used to read nothing at all: run 46386410508 reported badge:false / bootInfo:null and every
     * explanation after that (scheme not privileged, CORS preflight, a handler registered after ready, a throw
     * inside the badge code) was unfalsifiable from the outside. So the page now says which one it hit, in the
     * same spot, and the sentence is re-runnable — clicking it retries the bridge instead of leaving a dead
     * label, which is the difference between a status and a button.
     */
    const announce = () => {
      if (document.getElementById("haituo-boot-badge")) return;
      /* The attempt is recorded before the fetch, because the two ways a bridge fails looked identical from
       * outside: run 46386410508 reported badge:false / bootInfo:null, and that is equally a page that never
       * asked, a request nobody answered, and an answered request the page threw away. bootState separates them.
       */
      haituo.bootState = "asking";
      /* A handler that was never attached has no reason to answer quickly, and a page that waits forever shows a
       * dead product instead of a sentence. Eight seconds, then the badge says which half is missing — and the
       * click below retries, so the message is re-runnable rather than a tombstone.
       */
      const asked = new Promise(resolve => {
        let settled = false;
        const once = value => { if (!settled) { settled = true; resolve(value); } };
        setTimeout(() => once({ ok: false, error: "主程序在 8 秒内没有回应 boot-info（通道：" + haituo.transport + "）" }), 8000);
        Promise.resolve().then(() => haituo.call("boot-info")).then(value => once(value), error => once({ ok: false, error: (error && error.message) || String(error) }));
      });
      asked.then(info => {
        if (!info || !info.ok) throw Error((info && info.error) || "boot-info 没有返回内容");
        haituo.bootState = "ok";
        if (document.getElementById("haituo-boot-badge")) return;
        const pending = info.pendingFeatures || [];
        const label = () => "海拓 " + (info.release || info.profile) + " · Signal " + (info.signalProtocolVersion || "?")
          + " · Electron " + info.electron + (pending.length ? " · 待补 " + pending.length : "");
        const badge = document.createElement("button");
        badge.setAttribute("id", "haituo-boot-badge");
        badge.dataset.bridge = "ok";
        badge.textContent = label();
        badge.title = pending.length ? "尚未接上的功能：" + pending.join("、") : "海拓注入层已生效";
        badge.addEventListener("click", () => {
          // Clicking the badge opens the settings panel; the badge itself collapses to two characters so it
          // never covers the conversation list.
          if (window.Haituo.settings && window.Haituo.settings.toggle()) return;
          badge.dataset.collapsed = badge.dataset.collapsed === "1" ? "0" : "1";
          badge.textContent = badge.dataset.collapsed === "1" ? "海拓" : label();
        });
        (document.body || document.documentElement).appendChild(badge);
        window.Haituo.boot = info;
      }).catch(error => {
        haituo.bootState = "failed";
        if (document.getElementById("haituo-boot-badge")) return;
        const message = String((error && error.message) || error).slice(0, 180);
        const badge = document.createElement("button");
        badge.setAttribute("id", "haituo-boot-badge");
        badge.dataset.bridge = "failed";
        badge.textContent = "海拓注入层未连上主程序（通道：" + haituo.transport + "）：" + message;
        badge.title = "点击重试连接主程序";
        badge.addEventListener("click", () => {
          badge.remove();
          announce();
        });
        (document.body || document.documentElement).appendChild(badge);
        window.Haituo.bridgeError = message;
      });
    };
    announce();
  } + ")(" + JSON.stringify(String(profile || "signal-main")) + ", " + JSON.stringify(BRIDGE) + ");";
}

module.exports = { source, BRIDGE };
