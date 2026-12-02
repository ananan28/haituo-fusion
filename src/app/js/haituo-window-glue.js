/* Haituo 1.6.9 window gluing, ported out of the splice.
 *
 * 1.6.9 kept an account window welded to the shell with three mechanisms, all of them in
 * bundles/main.js (local copy: tmpsyn/old-main.js). 1.7.6 replaced them with an in-process
 * WebContentsView, which cannot detach because it is not a window — but on macOS that path
 * is what he reports as "signal 全分离 / 子窗口分离 / 白屏", so the top-level-window path has
 * to be a working path again, not a half-ported one.
 *
 *   1. geometry frame  old-main.js:28380 $g        — parent builds a caisheng-window payload
 *   2. native gluing   old-main.js:28494..28545    — HaituoWindowHelper.exe follow/owner (win32)
 *   3. Z-order         old-main.js:28470/28558/28633 moveAbove(parentSourceId) (darwin)
 *   4. child applier   old-main.js:28546 n_        — child positions its own window from Qg
 *   5. tick + drag     old-main.js:28481 e_/t_ + 29118 will-move/moved + setInterval(e_,250)
 *
 * Logic is carried verbatim; only the ways of reaching a window, a child pipe, or the
 * appearance config are the host's, and those arrive through attach()/install().
 */
"use strict";

const PARENT_SOURCE_SHAPE = /^\d{1,20}$/u;

function handleOf(win) {
  /* old-main.js:28404 — a native handle is a 4- or 8-byte buffer, little endian. */
  try {
    const buf = win?.getNativeWindowHandle();
    if (!buf) return "";
    return (buf.length >= 8 ? buf.readBigUInt64LE() : BigInt(buf.readUInt32LE())).toString();
  } catch {
    return "";
  }
}

function roundBounds(win) {
  try {
    const b = win?.getBounds();
    return b ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) } : undefined;
  } catch {
    return undefined;
  }
}

function roundContent(content) {
  return content ? {
    x: Math.round(content.x), y: Math.round(content.y),
    width: Math.round(content.width), height: Math.round(content.height),
  } : undefined;
}

/* ============================================================ parent side */

function attachParent(ctx) {
  const {
    electron, spawn, execFile, join, platform = process.platform,
    shellWindow, selectedAccount, children, isReady, settings, log = console,
  } = ctx;

  /* old-main.js:28378 caishengLastWindowPayload — the frame is sent when it changes; between
   * changes the tick degrades to a heartbeat, which is also what keeps the child's orphan timer
   * (old-main.js:28655, 20 s) from firing. */
  const lastPayload = new Map();
  let dragTimer = null;
  let pollTimer = null;
  let nativeOwner = "";
  let nativeFollower;
  let nativeFollowerSignature = "";

  function stopNativeFollower() {
    // old-main.js:28494
    const follower = nativeFollower;
    nativeFollower = undefined;
    nativeFollowerSignature = "";
    if (!follower || follower.killed) return;
    try { follower.kill(); } catch {}
  }

  function startNativeFollower(parentHandle, bounds, parentContentBounds) {
    // old-main.js:28502 caishengStartNativeFollower
    if (platform !== "win32" || typeof parentHandle !== "string" || !PARENT_SOURCE_SHAPE.test(parentHandle)
      || !bounds || !parentContentBounds) return false;
    const Z = shellWindow();
    if (!Z || Z.isDestroyed()) return false;
    const numbers = [bounds.x, bounds.y, bounds.width, bounds.height,
      parentContentBounds.x, parentContentBounds.y, parentContentBounds.width, parentContentBounds.height].map(Number);
    if (!numbers.every(Number.isFinite)) return false;
    try {
      const childHandle = handleOf(Z);
      const displayScale = (() => {
        try {
          const d = electron.screen.getDisplayMatching(parentContentBounds);
          return d && Number.isFinite(d.scaleFactor) && d.scaleFactor > 0 ? d.scaleFactor : 1;
        } catch { return 1; }
      })();
      const left = Math.round((bounds.x - parentContentBounds.x) * displayScale);
      const top = Math.round((bounds.y - parentContentBounds.y) * displayScale);
      const right = Math.round((parentContentBounds.x + parentContentBounds.width - (bounds.x + bounds.width)) * displayScale);
      const bottom = Math.round((parentContentBounds.y + parentContentBounds.height - (bounds.y + bounds.height)) * displayScale);
      const signature = `${parentHandle}:${childHandle}:${left}:${top}:${right}:${bottom}`;
      if (!PARENT_SOURCE_SHAPE.test(childHandle)) return false;
      if (signature === nativeFollowerSignature && nativeFollower && !nativeFollower.killed) return true;
      stopNativeFollower();
      nativeFollowerSignature = signature;
      const follower = spawn(join(process.resourcesPath, "app.asar.unpacked", "native", "HaituoWindowHelper.exe"),
        ["follow", childHandle, parentHandle, String(left), String(top), String(right), String(bottom)],
        { windowsHide: true, stdio: "ignore" });
      nativeFollower = follower;
      follower.on("error", error => {
        log.warn(`Haituo native window follower unavailable: ${error?.message ?? error}`);
        if (nativeFollower === follower) { nativeFollower = undefined; nativeFollowerSignature = ""; }
      });
      follower.unref();
      follower.once("exit", () => {
        if (nativeFollower === follower) { nativeFollower = undefined; nativeFollowerSignature = ""; }
      });
      return true;
    } catch {
      stopNativeFollower();
      return false;
    }
  }

  function attachNativeOwner(parentHandle) {
    // old-main.js:28525 caishengAttachNativeOwner — one SetWindowLongPtr(GWLP_HWNDPARENT) per parent.
    const Z = shellWindow();
    if (platform !== "win32" || !Z || typeof parentHandle !== "string" || !PARENT_SOURCE_SHAPE.test(parentHandle)
      || nativeOwner === parentHandle) return;
    try {
      const childHandle = handleOf(Z);
      if (!PARENT_SOURCE_SHAPE.test(childHandle)) return;
      execFile(join(process.resourcesPath, "app.asar.unpacked", "native", "HaituoWindowHelper.exe"),
        ["owner", childHandle, parentHandle], { windowsHide: true }, error => {
          // old-main.js:28533 — only a clean exit makes the binding sticky, so a failed one is retried.
          if (!error) nativeOwner = parentHandle;
        });
    } catch {}
  }

  function sendWindow(id, child, contentBounds) {
    /* old-main.js:28380 $g. `visible` is true only while the rail shows this account AND the shell
     * can actually hand it a rectangle — a zero-size selection means the shell has not laid out the
     * pane area yet, and 1.6.9 hid the window rather than painting it at a stale geometry. */
    const Z = shellWindow();
    if (!Z || Z.isDestroyed()) return;
    contentBounds = contentBounds ?? (() => { try { return Z.getContentBounds(); } catch { return undefined; } })();
    const sel = selectedAccount();
    const cfg = settings() || {};
    const shown = !!(child && child.connected && isReady(id) && sel && sel.id === id && sel.width > 0 && sel.height > 0);
    const rightGap = shown && contentBounds && sel
      ? Math.max(0, Number.isFinite(sel.rightGap) ? sel.rightGap : contentBounds.width - sel.x - sel.width) : 0;
    const bottomGap = shown && contentBounds && sel
      ? Math.max(0, Number.isFinite(sel.bottomGap) ? sel.bottomGap : contentBounds.height - sel.y - sel.height) : 0;
    const payload = {
      type: "caisheng-window",
      visible: shown,
      parentSourceId: (() => { try { return Z.getMediaSourceId(); } catch { return undefined; } })(),
      chatTextColor: cfg.chatTextColor ?? "",
      outgoingBubbleColor: cfg.outgoingBubbleColor ?? "",
      incomingBubbleColor: cfg.incomingBubbleColor ?? "",
      incomingBubbleLinked: cfg.incomingBubbleLinked !== false,
      chatTextGradientIndex: cfg.chatTextGradientIndex ?? 0,
      outgoingBubbleGradientIndex: cfg.outgoingBubbleGradientIndex ?? 0,
      chatFontSize: cfg.chatFontSize ?? 15,
      nativeTheme: cfg.nativeTheme,
      darkTheme: cfg.nativeTheme !== "light",
      parentHandle: handleOf(Z),
      parentBounds: roundBounds(Z),
      parentContentBounds: roundContent(contentBounds),
      ...(shown && sel && contentBounds ? {
        bounds: {
          x: Math.round(contentBounds.x + sel.x),
          y: Math.round(contentBounds.y + sel.y),
          width: Math.max(1, Math.round(contentBounds.width - sel.x - rightGap)),
          height: Math.max(1, Math.round(contentBounds.height - sel.y - bottomGap)),
        },
      } : {}),
    };
    const signature = JSON.stringify(payload);
    if (lastPayload.get(id) === signature) {
      ctx.sendToChild(child, { type: "caisheng-heartbeat", visible: shown }, log);
      return;
    }
    lastPayload.set(id, signature);
    if (platform === "win32" && shown) attachNativeOwner(payload.parentHandle);
    ctx.sendToChild(child, payload, log);
  }

  /* old-main.js:28476 e_ — the frame every account gets. A shell that is gone, minimized or
   * hidden must put every child away explicitly; the child cannot infer it, and a child left on
   * screen over another app is exactly the "分离" he sees. */
  function tick() {
    const Z = shellWindow();
    const shellGone = !Z || Z.isDestroyed() || Z.isMinimized() || !Z.isVisible();
    for (const [id, child] of children()) {
      if (shellGone) {
        lastPayload.delete(id);
        child.connected && ctx.sendToChild(child, { type: "caisheng-window", visible: false }, log);
      } else {
        sendWindow(id, child);
      }
    }
  }

  /* old-main.js:29125 haituoBeginDragSync — darwin sends no move events while a window is being
   * dragged, so 1.6.9 polled at 16 ms for the whole drag and stopped on `moved`. */
  function beginDrag() {
    if (platform !== "darwin" || dragTimer) return;
    const Z = shellWindow();
    if (!Z || Z.isDestroyed()) return;
    dragTimer = setInterval(tick, 16);
  }

  function endDrag() {
    if (dragTimer) { clearInterval(dragTimer); dragTimer = null; }
    tick();
  }

  function installShellListeners() {
    // old-main.js:29127, the exact event set.
    const Z = shellWindow();
    if (!Z || Z.isDestroyed() || Z.__haituoGlue) return false;
    Z.__haituoGlue = true;
    Z.on("resize", tick);
    Z.on("move", tick);
    Z.on("maximize", tick);
    Z.on("unmaximize", tick);
    if (platform === "darwin") {
      Z.on("resizing", tick);
      Z.on("will-move", beginDrag);
      Z.on("moved", endDrag);
      Z.on("minimize", tick);
      Z.on("restore", tick);
      Z.on("hide", tick);
      Z.on("show", tick);
      Z.on("closed", () => { if (dragTimer) { clearInterval(dragTimer); dragTimer = null; } tick(); });
    }
    // old-main.js:28486 setInterval(e_, 250) — the backstop for anything that moved without an event.
    if (pollTimer == null) pollTimer = setInterval(tick, 250);
    if (pollTimer.unref) pollTimer.unref();
    tick();
    return true;
  }

  function stop() {
    dragTimer && (clearInterval(dragTimer), dragTimer = null);
    pollTimer && (clearInterval(pollTimer), pollTimer = null);
    stopNativeFollower();
  }

  return { tick, sendWindow, beginDrag, endDrag, installShellListeners, stopNativeFollower, stop, lastPayload };
}

/* ============================================================ child side */

function installChildGlue(ctx) {
  const {
    electron, platform = process.platform, ownWindow, applyAppearance,
    broadcastConfig, log = console,
  } = ctx;

  /* old-main.js:28489 Qg — the last frame the shell sent. `visible` and `bounds` together are the
   * whole contract; everything else in it is appearance. */
  let frame;
  let appearanceSignature;
  let nativeFollower;
  let nativeFollowerSignature = "";
  let nativeOwner = "";

  function stopNativeFollower() {
    const follower = nativeFollower;
    nativeFollower = undefined;
    nativeFollowerSignature = "";
    if (!follower || follower.killed) return;
    try { follower.kill(); } catch {}
  }

  function startNativeFollower(parentHandle, bounds, parentContentBounds) {
    // old-main.js:28502, same helper, run in the child so the child owns its own follower.
    const Z = ownWindow();
    if (platform !== "win32" || !Z || typeof parentHandle !== "string" || !PARENT_SOURCE_SHAPE.test(parentHandle)
      || !bounds || !parentContentBounds) return false;
    const numbers = [bounds.x, bounds.y, bounds.width, bounds.height,
      parentContentBounds.x, parentContentBounds.y, parentContentBounds.width, parentContentBounds.height].map(Number);
    if (!numbers.every(Number.isFinite)) return false;
    try {
      const childHandle = handleOf(Z);
      const displayScale = (() => {
        try {
          const d = electron.screen.getDisplayMatching(parentContentBounds);
          return d && Number.isFinite(d.scaleFactor) && d.scaleFactor > 0 ? d.scaleFactor : 1;
        } catch { return 1; }
      })();
      const left = Math.round((bounds.x - parentContentBounds.x) * displayScale);
      const top = Math.round((bounds.y - parentContentBounds.y) * displayScale);
      const right = Math.round((parentContentBounds.x + parentContentBounds.width - (bounds.x + bounds.width)) * displayScale);
      const bottom = Math.round((parentContentBounds.y + parentContentBounds.height - (bounds.y + bounds.height)) * displayScale);
      const signature = `${parentHandle}:${childHandle}:${left}:${top}:${right}:${bottom}`;
      if (!PARENT_SOURCE_SHAPE.test(childHandle)) return false;
      if (signature === nativeFollowerSignature && nativeFollower && !nativeFollower.killed) return true;
      stopNativeFollower();
      nativeFollowerSignature = signature;
      const helper = require("node:path").join(process.resourcesPath, "app.asar.unpacked", "native", "HaituoWindowHelper.exe");
      const follower = require("node:child_process").spawn(helper,
        ["follow", childHandle, parentHandle, String(left), String(top), String(right), String(bottom)],
        { windowsHide: true, stdio: "ignore" });
      nativeFollower = follower;
      follower.on("error", error => {
        log.warn(`Haituo native window follower unavailable: ${error?.message ?? error}`);
        if (nativeFollower === follower) { nativeFollower = undefined; nativeFollowerSignature = ""; }
      });
      follower.unref();
      follower.once("exit", () => { if (nativeFollower === follower) { nativeFollower = undefined; nativeFollowerSignature = ""; } });
      return true;
    } catch {
      stopNativeFollower();
      return false;
    }
  }

  function attachNativeOwner(parentHandle) {
    // old-main.js:28525
    const Z = ownWindow();
    if (platform !== "win32" || !Z || typeof parentHandle !== "string" || !PARENT_SOURCE_SHAPE.test(parentHandle)
      || nativeOwner === parentHandle) return;
    try {
      const childHandle = handleOf(Z);
      if (!PARENT_SOURCE_SHAPE.test(childHandle)) return;
      const helper = require("node:path").join(process.resourcesPath, "app.asar.unpacked", "native", "HaituoWindowHelper.exe");
      require("node:child_process").execFile(helper, ["owner", childHandle, parentHandle], { windowsHide: true }, error => {
        if (!error) nativeOwner = parentHandle;
      });
    } catch {}
  }

  /* old-main.js:28546 n_ — this is the whole "不分离" applied from the inside. */
  function apply() {
    const Z = ownWindow();
    if (!Z || Z.isDestroyed() || !frame) return;
    const nativeMode = frame.nativeTheme === "light" ? "light" : "dark";
    const appearance = `${nativeMode}|${frame.chatTextColor}|${frame.outgoingBubbleColor}|${frame.incomingBubbleColor}|${frame.chatFontSize}`;
    if (appearanceSignature !== appearance) {
      appearanceSignature = appearance;
      try { applyAppearance && applyAppearance(Z, frame); } catch {}
    }
    if (!frame.visible || !frame.bounds) {
      // Off the rail: throttle, unbind, hide. setIgnoreMouseEvents stays false here only because the
      // window is hidden; a follower-less visible window would strand clicks.
      Z.webContents.setBackgroundThrottling(true);
      stopNativeFollower();
      Z.setAlwaysOnTop(false);
      Z.setIgnoreMouseEvents(true);
      if (Z.isVisible()) Z.hide();
      return;
    }
    Z.webContents.setBackgroundThrottling(false);
    if (Z.isFullScreen()) Z.setFullScreen(false);
    if (Z.isMaximized()) Z.unmaximize();
    if (Z.isMinimized()) Z.restore();
    const current = Z.getBounds();
    const desired = frame.bounds;
    const changed = Math.abs(current.x - desired.x) > 1 || Math.abs(current.y - desired.y) > 1
      || Math.abs(current.width - desired.width) > 1 || Math.abs(current.height - desired.height) > 1;
    if (changed) Z.setBounds(desired, false);
    const followerActive = startNativeFollower(frame.parentHandle, frame.bounds, frame.parentContentBounds);
    followerActive || !changed || Z.setBounds(desired, false);
    Z.setMovable(false);
    Z.setResizable(false);
    Z.setMaximizable(false);
    Z.setFullScreenable(false);
    Z.setIgnoreMouseEvents(false);
    if (Z.isAlwaysOnTop()) Z.setAlwaysOnTop(false);
    if (!Z.isVisible()) Z.showInactive();
    if (platform === "win32") attachNativeOwner(frame.parentHandle);
    // old-main.js:28558 — darwin has no owner binding, so Z-order is the glue there.
    if (frame.parentSourceId) { try { Z.moveAbove(frame.parentSourceId); } catch {} }
  }

  /* old-main.js:28591 process.on('message') — the window half of it. Returns true when the frame
   * belonged to this module so the host dispatcher does not count it as an unknown channel. */
  function onMessage(value) {
    if (!value || typeof value !== "object") return false;
    switch (value.type) {
      case "caisheng-window":
        frame = { ...frame, ...value, bounds: value.bounds || frame?.bounds };
        apply();
        try { broadcastConfig && broadcastConfig(value); } catch {}
        return true;
      case "caisheng-heartbeat": {
        if (frame && typeof value.visible === "boolean") {
          const changed = frame.visible !== value.visible;
          frame = { ...frame, visible: value.visible };
          if (changed || (value.visible && (() => { const Z = ownWindow(); return Z && !Z.isVisible(); })())) apply();
        }
        return true;
      }
      case "caisheng-focus-account":
        // old-main.js:28483 haituoMacActivateAccountWindow
        if (platform !== "darwin") return true;
        const Z = ownWindow();
        if (!Z || Z.isDestroyed() || !frame?.visible || !frame?.bounds) return true;
        apply();
        Z.showInactive();
        if (frame.parentSourceId) { try { Z.moveAbove(frame.parentSourceId); } catch {} }
        return true;
      case "haituo-order-account":
        if (platform !== "darwin" || !frame?.visible) return true;
        apply();
        try { ownWindow()?.moveAbove(value.parentSourceId); } catch (error) {
          log.warn(`Account ordering failed: ${error?.message}`);
        }
        return true;
      default:
        return false;
    }
  }

  return {
    onMessage,
    apply,
    frame: () => frame,
    stopNativeFollower,
    /* old-main.js:28646 disconnect → orphan exit: an account window whose shell died must not
     * stay on the desktop. The host owns the timer; this only releases the native binding. */
    dispose() { stopNativeFollower(); },
  };
}

module.exports = { attachParent, installChildGlue, handleOf, PARENT_SOURCE_SHAPE };
