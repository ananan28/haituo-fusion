'use strict';
/* What this file is for
 *
 * An embedded account is a WebContentsView added to the shell's content view
 * (src/app/js/haituo-child-routes.js:1270), so its bounds are content-relative and are recomputed from
 * `mainWindow().getContentBounds()` inside `bridge.syncVisibility` (same file, line 1029). Before this module
 * existed, the only callers were a selection change and the pane's own `did-finish-load`: nothing in the main
 * process reacted to the window changing size. A user who maximized, restored, or dragged the corner of the
 * window left the account pane sitting at its old rectangle until the rail happened to re-publish its geometry,
 * which reads on screen as a white gutter or a pane that runs under the window edge.
 *
 * This is 1.6.9's own answer, ported rather than reinvented. In the splice it is the listener block at
 * tmpsyn/old-main.js:29132 (`$u === 'signal-main' && (Z.on('resize', t_), Z.on('resizing', t_), Z.on('move', t_),
 * Z.on('moved', haituoEndDragSync), Z.on('will-move', haituoBeginDragSync), Z.on('minimize', e_), Z.on('restore', t_),
 * Z.on('hide', e_), Z.on('show', t_), …)`), whose two helpers are three lines apart at old-main.js:28473/28482 and
 * both resolve to `caishengBridge.syncVisibility(Zg?.id)` plus a per-child visibility frame; the drag interval is
 * `haituoDragSyncTimer` (old-main.js:29124, `setInterval(t_, 16)` started on `will-move`, cleared on `moved` at
 * 29130). Those are the anchors scripts/window-layout-sync.test.cjs greps for, so the port is checked against the
 * bytes it came from and not against a description of them.
 *
 * Two differences, both measured rather than assumed:
 *
 * 1. The 250 ms poll at old-main.js:28487 (`$u === 'signal-main' && setInterval(e_, 250)`) is deliberately not
 *    carried. It existed because 1.6.9's accounts were separate top-level BrowserWindows that could drift away
 *    from the shell between events; a child view cannot drift from the view it is attached to. A permanent 4 Hz
 *    main-process timer for the rest of the app's life would be a cost with nothing left to fix.
 * 2. `move`/`moved` on Windows and macOS do not change content bounds, so a plain move needs no recompute. What
 *    macOS does need is the repaint: during a live titlebar drag AppKit moves the window without giving the
 *    child view a fresh layer, and calling `setBounds` again — even with identical numbers — is what made the
 *    pane follow the window instead of trailing it. That is why the interval is darwin-only in 1.6.9
 *    (`process.platform !== 'darwin'` returns at old-main.js:29126) and stays darwin-only here.
 */

/* focus and blur are here for a second reason than layout, and run 46465009368 is what found it.
 * syncVisibility() is the only caller of viewSecurity.publishFocus(), which is the only thing that tells an
 * embedded pane whether it is on screen — js/haituo-inprocess-view-security.js:12 sends the page Signal's own
 * `set-window-focus` channel, and the frozen preload's ActiveWindowService keeps a boolean from it
 * (src/app/bundles/preload/main.js:31764: `isActive(){return this.#t?Date.now()<this.#i+15e3:…}`, `#t` set by
 * `t.on('set-window-focus',(e,t)=>{this.#l(!!t)})`). Before this line, that boolean was only ever written when a
 * tab changed, so a pane left holding `true` after the user Alt+Tabbed out of 海拓 — and Signal suppresses
 * notifications while a window is active (NotificationService: `if(o){this.#n=null;return}`), so the account went
 * quiet in the background. 1.6.9 could not have this bug: its accounts were real top-level windows, so Signal's own
 * main process pushed their focus state on their own focus/blur events.
 */
const SYNC_EVENTS = Object.freeze([ 'resize', 'maximize', 'unmaximize', 'restore', 'show', 'focus', 'blur', 'enter-full-screen', 'leave-full-screen' ]);
const DRAG_INTERVAL_MS = 16;

function attach(options) {
  const given = options || {};
  const target = given.window;
  const sync = typeof given.sync === 'function' ? given.sync : null;
  const log = given.log || { warn() {} };
  const platform = given.platform || process.platform;
  if (!target || typeof target.on !== 'function' || !sync) return { attached: false, dispose() {}, state: () => ({ attached: false, reason: 'no window or no sync function' }) };
  // One attachment per window. A pane is created once per account and a user can open several, so without this
  // every launch added another full set of listeners until Electron warned about the window it was leaking.
  if (target.__haituoLayoutSync) return target.__haituoLayoutSync;

  const listeners = [];
  const handle = {
    attached: true,
    platform,
    syncs: 0,
    lastReason: '',
    dragSyncs: 0,
    dragTimer: null,
    startedAt: Date.now(),
    dispose() {
      if (handle.dragTimer) { clearInterval(handle.dragTimer); handle.dragTimer = null; }
      for (const [ name, listener ] of listeners) { try { target.removeListener(name, listener) } catch {} }
      listeners.length = 0;
      if (target.__haituoLayoutSync === handle) target.__haituoLayoutSync = null;
    },
    state() {
      return { attached: true, platform: handle.platform, syncs: handle.syncs, dragSyncs: handle.dragSyncs, dragging: !!handle.dragTimer, lastReason: handle.lastReason };
    },
  };
  const run = reason => {
    handle.syncs += 1;
    handle.lastReason = reason;
    try {
      if (typeof target.isDestroyed === 'function' && target.isDestroyed()) { handle.dispose(); return; }
      sync(reason);
    } catch (error) {
      // Losing a layout frame must not take the child-process message handler down with it, but it has to be
      // visible: a pane that stops following the window is otherwise indistinguishable from a pane that was
      // never registered.
      log.warn(`window layout sync failed (${reason}): ${error && error.message || error}`);
    }
  };
  const on = (name, listener) => { target.on(name, listener); listeners.push([ name, listener ]); };
  for (const name of SYNC_EVENTS) on(name, () => run(name));
  if (platform === 'darwin') {
    on('will-move', () => {
      if (handle.dragTimer || typeof target.isDestroyed === 'function' && target.isDestroyed()) return;
      handle.dragTimer = setInterval(() => { handle.dragSyncs += 1; run('drag') }, DRAG_INTERVAL_MS);
      handle.dragTimer.unref?.();
    });
    on('moved', () => {
      if (handle.dragTimer) { clearInterval(handle.dragTimer); handle.dragTimer = null; }
      run('moved');
    });
    // A minimize or hide on macOS also needs the child view told, because the window is about to disappear with
    // the pane still painted over it.
    on('minimize', () => run('minimize'));
    on('hide', () => run('hide'));
  }
  on('closed', () => handle.dispose());
  target.__haituoLayoutSync = handle;
  return handle;
}

module.exports = { attach, SYNC_EVENTS, DRAG_INTERVAL_MS };
