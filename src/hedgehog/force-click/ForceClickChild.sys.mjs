/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserUtils: "resource://gre/modules/BrowserUtils.sys.mjs",
});

/**
 * Finds the link under a point, through shadow roots and into frames.
 */
export class HedgehogForceClickChild extends JSWindowActorChild {
  receiveMessage(message) {
    switch (message.name) {
      case "LinkAtPoint": {
        const { x, y } = message.data;
        // The innermost node at the point, inside shadow roots.
        const [target] = this.contentWindow.windowUtils.nodesFromRect(
          x,
          y,
          0,
          0,
          0,
          0,
          false,
          true,
          false
        );
        const [href] =
          lazy.BrowserUtils.hrefAndLinkNodeForClickEvent({
            view: this.contentWindow,
            composedTarget: target,
          }) ?? [];
        if (href) {
          return /^https?:/.test(href) ? { url: href } : null;
        }
        if (target?.localName === "iframe" || target?.localName === "frame") {
          const rect = target.getBoundingClientRect();
          if (!rect.width || !rect.height || !target.browsingContext) {
            return null;
          }
          const style = this.contentWindow.getComputedStyle(target);
          return {
            frameId: target.browsingContext.id,
            x:
              ((x - rect.left) * target.offsetWidth) / rect.width -
              target.clientLeft -
              parseFloat(style.paddingLeft),
            y:
              ((y - rect.top) * target.offsetHeight) / rect.height -
              target.clientTop -
              parseFloat(style.paddingTop),
          };
        }
        return null;
      }
    }
    return null;
  }
}
