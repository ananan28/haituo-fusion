'use strict';
/*
Proof for src/app/js/haituo-page-appearance.js — the bubble layer that has to run inside the page.

1.6.9 painted Signal bubbles from two places. The main process injected CSS (ported here as
`applyNativeAppearance`, js/haituo-child-routes.js:526) and the spliced preload also kept a
`<style id="haituo-signal-incoming-appearance">` plus an inline-property pass,
`haituoApplySignalIncomingAppearance` at offset 930995 of the 1.6.9 bundles/preload/main.js. This build freezes
bundles/ byte-for-byte (scripts/check-signal-frozen.py), so the second one had no file to live in and the port
dropped it. That is the whole of "signal 气泡也没好": the saved colour reaches the settings panel and nowhere else
that the class rule cannot already be beaten.

Measured against his own live DOM, and it is the reason the pass is not just CSS (bubblecheck/iso2.txt):

  :root only  -> {"inBg":"rgb(255, 0, 170)","outBg":"rgb(18, 52, 86)","outInlineVar":"#123456"}

A custom property set at :root moved the incoming bubble and did nothing to the outgoing one, because that bubble
carries the value inline. `style.setProperty(name, value, "important")` on the element is what wins there, and the
selector pair `.module-message--outgoing .module-message__container` is what wins on 8.36 messages whose direction
class sits on the wrapper (stylesheets/manifest.css: `.module-message--incoming.module-message--collapsed-above
.module-message__container{border-start-start-radius:4px}`).

Everything below loads the real module against a document it can count, so each assertion is a behaviour: the rule
text, the number of bubbles touched, a clear that un-paints, and the pull/push pair that gets the saved settings
onto a page that is already showing messages.
*/
const test = require('node:test').test;
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname, '..');
const js = name => path.join(root, 'src', 'app', 'js', name);
const appearance = require(js('haituo-page-appearance.js'));

test('the file ships and is the one the owned preload starts', () => {
  assert.ok(fs.existsSync(js('haituo-page-appearance.js')), 'without it only the main-process half of the bubble layer exists');
  const preload = fs.readFileSync(js('haituo-page-preload.js'), 'utf8');
  assert.match(preload, /require\("\.\/haituo-page-appearance\.js"\)\.install\(\{on: rawOn, invoke: rawInvoke\}\)/u, 'it is started with the raw ipc bindings, so an in-process account hears main instead of its own relay');
  assert.ok(preload.indexOf('haituo-page-appearance') < preload.indexOf('PUBLISHER_PRELOAD)'), 'and before Signal preload runs, which is where the page starts rendering');
});

function fakeBubble() {
  const props = {};
  return {
    props,
    dataset: {},
    style: {
      setProperty: (name, value, priority) => {
        props[name] = {value, priority: priority || ''};
      },
      removeProperty: name => {
        delete props[name];
      },
    },
  };
}

function fakeDocument({incoming = 0, outgoing = 0, ready = true} = {}) {
  const incomingNodes = Array.from({length: incoming}, fakeBubble);
  const outgoingNodes = Array.from({length: outgoing}, fakeBubble);
  const styles = [];
  const listeners = [];
  return {
    incomingNodes,
    outgoingNodes,
    styles,
    documentElement: ready ? {append: node => styles.push(node)} : null,
    addEventListener: (name, fn) => listeners.push({name, fn}),
    listeners,
    createElement: tag => ({tagName: tag, id: '', textContent: ''}),
    getElementById: id => styles.find(style => style.id === id) || null,
    querySelectorAll: selector => (selector.includes('--incoming') ? incomingNodes : outgoingNodes),
  };
}

const quiet = {info: () => {}, warn: () => {}};

function withPage(page, fn) {
  const previousDocument = 'document' in globalThis ? {value: globalThis.document} : null;
  const previousWindow = 'window' in globalThis ? {value: globalThis.window} : null;
  globalThis.document = page.document;
  globalThis.window = page.window;
  try {
    return fn();
  } finally {
    if (previousDocument) globalThis.document = previousDocument.value;
    else delete globalThis.document;
    if (previousWindow) globalThis.window = previousWindow.value;
    else delete globalThis.window;
    page.window?.__haituoIncomingColorTimer?.close?.();
  }
}

test('the rule text carries the wrapper shape 8.36 emits, not only the modifier on the container', () => {
  const css = appearance.styleText(appearance.normalize({incomingBubbleColor: '#ff00aa', outgoingBubbleColor: '#00cc88', chatFontSize: 15}));
  assert.match(css, /html body \.module-message__container--incoming,html body \.module-message--incoming \.module-message__container\{background:#ff00aa!important/u);
  assert.match(css, /html body \.module-message__container--outgoing,html body \.module-message--outgoing \.module-message__container\{background:#00cc88!important/u);
  assert.match(css, /\.module-message__text,html body \.MessageText,html body \.module-message-body__text\{line-height:1\.34!important;height:auto!important/u);
  assert.ok(!css.includes('min-width'), 'the splice widened bubbles only above 18px; 15px must not grow them');
});

test('colours the panel cannot produce fall back to the splice defaults', () => {
  assert.deepEqual(appearance.normalize({}), {color: '', outgoingColor: '#2c6bed', fontSize: 15}, 'an unset incoming colour is left to the core, an unset outgoing one is Signal blue');
  assert.deepEqual(
    appearance.normalize({incomingBubbleColor: 'red', outgoingBubbleColor: '#1234567', chatFontSize: 999}),
    {color: '', outgoingColor: '#2c6bed', fontSize: 24},
    'nothing that is not a #rrggbb literal can become a declaration, and the size stays clamped',
  );
  assert.match(appearance.styleText(appearance.normalize({chatFontSize: 20})), /min-width:196px!important/u, '160 + (20 - 18) * 18, the splice arithmetic kept as is');
});

test('applying writes one style element and paints inline important onto the bubbles on screen', () => {
  const doc = fakeDocument({incoming: 2, outgoing: 3});
  const world = {};
  withPage({document: doc, window: world}, () => {
    const first = appearance.apply({incomingBubbleColor: '#ff00aa', outgoingBubbleColor: '#00cc88', chatFontSize: 16}, quiet);
    assert.equal(first.ok, true);
    assert.equal(doc.styles.length, 1);
    assert.equal(doc.styles[0].id, appearance.STYLE_ID, 'under the id the splice used, so a page-world read still finds it');
    assert.equal(first.bubbles, 5, 'two incoming and three outgoing touched, which is the number a regression compares against');
    assert.deepEqual(doc.incomingNodes[0].props.background, {value: '#ff00aa', priority: 'important'});
    assert.deepEqual(doc.outgoingNodes[0].props.background, {value: '#00cc88', priority: 'important'}, 'the inline pass is what beats the value the page put on itself');
    assert.deepEqual(doc.outgoingNodes[0].props['background-image'], {value: 'none', priority: 'important'}, 'and a gradient has to be killed the same way the class rule kills it');
    assert.equal(doc.incomingNodes[0].dataset.haituoIncomingCustom, '1', 'the marker that lets a later clear undo the paint');
    assert.equal(typeof world.__haituoApplyBubbleColors, 'function', 'the splice left this callable from the page, and so does this');

    appearance.apply({incomingBubbleColor: '', outgoingBubbleColor: '#00cc88'}, quiet);
    assert.deepEqual(doc.incomingNodes[0].props, {}, 'a cleared colour falls back to the core instead of staying pinned inline');
    assert.equal(doc.incomingNodes[0].dataset.haituoIncomingCustom, undefined);

    appearance.apply({incomingBubbleColor: '#ff00aa'}, quiet);
    assert.equal(doc.styles.length, 1, 'pushes reuse the element rather than stacking one per change');
  });
});

test('the layer pulls the saved appearance once and repaints on every push', async () => {
  const doc = fakeDocument({incoming: 1, outgoing: 2});
  const world = {};
  const calls = [];
  const handlers = [];
  // Held across the awaits on purpose: the pull answer arrives as a microtask, and a document that has been
  // restored by then is one where the paint silently does nothing.
  const previousDocument = 'document' in globalThis ? {value: globalThis.document} : null;
  const previousWindow = 'window' in globalThis ? {value: globalThis.window} : null;
  globalThis.document = doc;
  globalThis.window = world;
  let layer;
  try {
    layer = appearance.install({
      on: (channel, fn) => {
        calls.push({kind: 'on', channel});
        handlers.push({channel, fn});
      },
      invoke: channel => {
        calls.push({kind: 'invoke', channel});
        return Promise.resolve({outgoingBubbleColor: '#112233'});
      },
      log: quiet,
    });
    assert.deepEqual(
      calls,
      [
        {kind: 'on', channel: appearance.CONFIG_PUSH},
        {kind: 'invoke', channel: appearance.CONFIG_PULL},
      ],
      'it subscribes on the channel settings.broadcast() writes and pulls once, because a change-only broadcast never delivers the value already on disk',
    );
    await new Promise(resolve => setImmediate(resolve));
    assert.match(doc.styles[0].textContent, /background:#112233!important/u, 'the saved colour is painted without waiting for the user to change anything');
    handlers[0].fn(null, {incomingBubbleColor: '#445566'});
    assert.match(doc.styles[0].textContent, /background:#445566!important/u, 'a push repaints the same element');
    handlers[0].fn(null, 'not an object');
    assert.equal(layer.state().pushes, 1, 'a payload that is not a config is not a push, and it must not be counted as one');
    assert.equal(layer.state().applied, 2, 'one pull and one push, which is what actually painted');
    assert.equal(layer.state().bubbles, 3, 'the count is the live bubbles on the page, not a constant');
    assert.match(doc.styles[0].textContent, /background:#445566!important/u, 'and it left the painted rules alone');
    assert.equal(doc.styles.length, 1);
  } finally {
    world.__haituoIncomingColorTimer?.close?.();
    if (previousDocument) globalThis.document = previousDocument.value;
    else delete globalThis.document;
    if (previousWindow) globalThis.window = previousWindow.value;
    else delete globalThis.window;
  }
});

test('a document with no <html> yet defers one retry instead of throwing, because a preload runs at document-start', () => {
  const doc = fakeDocument({incoming: 1, ready: false});
  const world = {};
  withPage({document: doc, window: world}, () => {
    const result = appearance.apply({incomingBubbleColor: '#ff00aa'}, quiet);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'no-document-element');
    assert.equal(doc.listeners.length, 1);
    assert.equal(doc.listeners[0].name, 'DOMContentLoaded');
    doc.documentElement = {append: node => doc.styles.push(node)};
    doc.listeners[0].fn();
    assert.equal(doc.styles.length, 1, 'and the deferred paint really lands');
  });
});

test('no document at all is reported, not thrown, and a page with no bubbles still writes the rules', () => {
  withPage({document: undefined, window: {}}, () => {
    assert.deepEqual(appearance.apply({incomingBubbleColor: '#ff00aa'}, quiet), {ok: false, reason: 'no-document', bubbles: 0});
  });
  const doc = fakeDocument();
  withPage({document: doc, window: {}}, () => {
    const result = appearance.apply({incomingBubbleColor: '#ff00aa'}, quiet);
    assert.equal(result.ok, true);
    assert.equal(result.bubbles, 0, 'a conversation with nothing rendered still gets the stylesheet, which is what the next message reads');
  });
});
