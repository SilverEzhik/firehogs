/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerPageActor } from "resource:///modules/hedgehog/PageActors.sys.mjs";
import { MiniWindows } from "resource:///modules/hedgehog/MiniWindows.sys.mjs";

export function registerForceClickActor() {
  registerPageActor("HedgehogForceClick", { child: "ForceClickChild.sys.mjs" });
}

export function installForceClick(win) {
  const handler = async event => {
    if (!event.isTrusted) {
      return;
    }
    const browser =
      event.target.closest?.("browser[type='content']") ||
      win.gBrowser.selectedBrowser;
    const bounds = browser.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX >= bounds.right ||
      event.clientY < bounds.top ||
      event.clientY >= bounds.bottom
    ) {
      return;
    }
    const global = browser.browsingContext?.currentWindowGlobal;
    if (!global) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    // Without a link at the press, macOS Look Up gets it as usual.
    const { clientX, clientY } = event;
    const lookUp = () => {
      if (!Services.hedgehogNative.forceClickLooksUp) {
        return;
      }
      const params = Cu.createCommandParams();
      params.setLongValue("x", Math.round(clientX * win.devicePixelRatio));
      params.setLongValue("y", Math.round(clientY * win.devicePixelRatio));
      global
        .getActor("Controllers")
        .doCommandWithParams("cmd_lookUpDictionary", params);
    };
    try {
      let context = browser.browsingContext;
      let point = {
        x: (event.clientX - bounds.left) / browser.fullZoom,
        y: (event.clientY - bounds.top) / browser.fullZoom,
      };
      for (let depth = 0; depth < 16; depth++) {
        const frame = context.currentWindowGlobal;
        if (!frame) {
          return;
        }
        const target = await frame
          .getActor("HedgehogForceClick")
          .sendQuery("LinkAtPoint", point);
        if (
          context.currentWindowGlobal !== frame ||
          browser.browsingContext.currentWindowGlobal !== global
        ) {
          return;
        }
        if (target?.url) {
          MiniWindows.open(target.url, {
            callerWindow: win,
            principal: frame.documentPrincipal,
            userContextId: browser.getAttribute("usercontextid") || 0,
          });
          return;
        }
        const child =
          target?.frameId &&
          context.children.find(candidate => candidate.id === target.frameId);
        if (
          !child ||
          !Number.isFinite(target.x) ||
          !Number.isFinite(target.y)
        ) {
          lookUp();
          return;
        }
        context = child;
        point = { x: target.x, y: target.y };
      }
    } catch (error) {
      console.error("Force-click target unavailable:", error);
    }
  };
  win.addEventListener("MozPressTapGesture", handler, { capture: true });
}
