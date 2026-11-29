// Runs the sign-in probe that zoom-shell-native-check.cjs injects into the Zoom guest, against a stub
// DOM, so the gate is tested before it costs a CI cycle. This exists because the first version of the
// gate looked for input[type=email] and matched nothing on either operating system - Zoom's account
// field is a plain text input - while a genuinely blank pane (the macOS screenshot of 46308849155)
// passed the old "text longer than 80 characters" rule. Both of those cases are pinned here.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, 'zoom-shell-native-check.cjs'), 'utf8');
const match = source.match(/expression:`([\s\S]*?)`,returnByValue:true/);
assert(match, 'the injected sign-in probe must still be a single template literal in the check script');
const expression = match[1];
assert(!/querySelector\('input\[type/.test(expression), 'the probe must enumerate inputs instead of guessing one selector');

function world(fields, options) {
  const opts = options || {};
  const elements = fields.map((field) => ({
    tagName: 'INPUT',
    type: field.type === undefined ? 'text' : field.type,
    name: field.name || '',
    id: field.id || '',
    placeholder: field.placeholder || '',
    disabled: !!field.disabled,
    readOnly: !!field.readOnly,
    getAttribute: (name) => (name === 'aria-label' ? field.aria || '' : null),
    closest: () => null,
    getBoundingClientRect: () => ({ width: field.w === undefined ? 220 : field.w, height: field.h === undefined ? 38 : field.h, top: field.top === undefined ? 246 : field.top, left: field.left === undefined ? 520 : field.left }),
  }));
  const style = (index) => {
    const hidden = opts.hidden && opts.hidden.indexOf(index) >= 0;
    const blocked = opts.blocked && opts.blocked.indexOf(index) >= 0;
    return { visibility: hidden ? 'hidden' : 'visible', display: hidden ? 'none' : 'block', opacity: hidden ? '0' : '1', pointerEvents: blocked ? 'none' : 'auto' };
  };
  const document = {
    readyState: 'complete',
    title: 'Sign In | Zoom',
    body: { innerText: opts.text === undefined ? 'Sign in\nEnter email, Zoom Mail or phone number\nNext' : opts.text, children: { length: 50 } },
    querySelectorAll: (selector) => (selector === 'input' ? elements : selector === 'iframe' ? [] : elements),
  };
  return new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'location', 'navigator', 'return (' + expression + ')')(
    document,
    (element) => style(elements.indexOf(element)),
    1024,
    603,
    { href: 'https://zoom.us/signin#/login' },
    { userAgent: 'Mozilla/5.0' }
  );
}

test('a plain text account field with no email-ish name is accepted', () => {
  const page = world([{ type: 'text' }]);
  assert(page.probe.form, 'Zoom renders the field as <input type="text">, so the gate must not require a name');
  assert.strictEqual(page.probe.total, 1);
  assert.strictEqual(page.probe.namedForm, null);
});

test('a field that names email or phone is recorded as the sign-in field', () => {
  const page = world([{ type: 'text', placeholder: 'Enter email, Zoom Mail or phone number' }]);
  assert(page.probe.namedForm, 'the label evidence must be kept so a future failure says which field it chose');
});

test('a pane that only painted the header and our own bar fails the gate', () => {
  const page = world([], { text: 'Accessibility Overview\nNew to Zoom?\nSign Up Free\nSupport\nEnglish\n海拓 · Zoom 自动翻译\n等待可识别的聊天消息\n用Chrome登录\n展开' });
  assert.strictEqual(page.probe.form, null);
  assert(page.text.length > 80, 'and this is exactly the state the old 80-character rule let through');
});

test('a field that is off screen, zero sized, disabled or hidden fails the gate', () => {
  assert.strictEqual(world([{ top: 700 }]).probe.form, null, 'below the fold is not clickable');
  assert.strictEqual(world([{ w: 0, h: 0 }]).probe.form, null, 'a zero-size field is not clickable');
  assert.strictEqual(world([{ disabled: true }]).probe.form, null, 'a disabled field is not usable');
  assert.strictEqual(world([{ type: 'hidden' }]).probe.form, null, 'a hidden input type is not the account field');
  assert.strictEqual(world([{}], { hidden: [0] }).probe.form, null, 'visibility hidden is not shown');
  assert.strictEqual(world([{}], { blocked: [0] }).probe.form, null, 'pointer-events none cannot be clicked');
});

test('the reported field carries the geometry the user would actually click', () => {
  const page = world([{ placeholder: 'Enter email' }]);
  assert.deepStrictEqual(page.probe.form, { type: 'text', name: '', id: '', placeholder: 'Enter email', aria: '', label: '', visible: true, enabled: true, width: 220, height: 38, top: 246, left: 520 });
  assert.deepStrictEqual(page.viewport, { width: 1024, height: 603 });
});
