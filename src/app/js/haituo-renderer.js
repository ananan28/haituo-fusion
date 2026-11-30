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
      const badge = document.createElement("button");
      badge.id = "haituo-boot-badge";
      badge.textContent = "海拓 " + info.profile + " · Signal 8.36 · Electron " + info.electron;
      badge.addEventListener("click", () => {
        badge.dataset.collapsed = badge.dataset.collapsed === "1" ? "0" : "1";
        badge.textContent = badge.dataset.collapsed === "1"
          ? "海拓"
          : "海拓 " + info.profile + " · Signal 8.36 · Electron " + info.electron;
      });
      (document.body || document.documentElement).appendChild(badge);
      window.Haituo.boot = info;
    }).catch(() => {});
  } + ")(" + JSON.stringify(String(profile || "signal-main")) + ", " + JSON.stringify(BRIDGE) + ");";
}

module.exports = { source, BRIDGE };
