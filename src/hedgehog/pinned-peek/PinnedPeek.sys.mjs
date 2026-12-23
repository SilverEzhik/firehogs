/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PeekData } from "resource:///modules/hedgehog/PeekData.sys.mjs";
import {
  aimsAtPanel,
  containsPoint,
} from "resource:///modules/hedgehog/HoverIntent.sys.mjs";
import {
  addAppMenuItem,
  addTabContextItem,
} from "resource:///modules/hedgehog/Menus.sys.mjs";

// How long the pointer may head from a pin toward its open Peek, crossing
// other tabs, before their hovers apply.
const AIM_TIME = 600;
// A lookup slower than this shows Firefox's thumbnail instead.
const SLOW_LOOKUP = 1000;

/**
 * A pin's recent activity, shown in place of Firefox's hover thumbnail. It is
 * one of the panels in Firefox's TabHoverPanelSet, which opens and closes it
 * with the same delays and rules as its own previews.
 */
export class PinnedPeek {
  constructor(controller) {
    this.controller = controller;
    this.win = controller.win;
    this.panelSet = null;
    // The pin Peek is showing or looking up, and a pin whose hover went to
    // Firefox's thumbnail because it has no activity.
    this.tab = null;
    this.fallback = null;
    this.token = 0;
    this.pointer = null;
    this.aim = null;
    this.deferred = null;
    this.panel = this.win.document.createXULElement("panel");
    this.panel.id = "hedgehog-pinned-peek";
    this.panel.setAttribute("type", "arrow");
    this.panel.setAttribute("noautofocus", "true");
    // Let the click that closes Peek reach the tab strip, so clicking the pin
    // selects it. "false" would still swallow clicks on the anchor, the pin.
    this.panel.setAttribute("consumeoutsideclicks", "never");
    this.panel.setAttribute("role", "dialog");
    this.panel.setAttribute("aria-label", "Pinned page activity");
    this.panel.addEventListener("popuphidden", () => this.reset());
    this.panel.addEventListener("mouseout", event => {
      if (!this.panel.contains(event.relatedTarget)) {
        this.deactivate();
      }
    });
    this.win.document.getElementById("mainPopupSet").appendChild(this.panel);
    const move = event => this.trackPointer(event);
    const tabInvalidated = event => {
      if (event.target === this.tab) {
        this.hide();
      }
    };
    const tabs = this.win.gBrowser.tabContainer;
    // mouseover runs before the tab strip's hover events, so a crossed tab
    // already sees whether the pointer is heading for Peek.
    this.win.addEventListener("mouseover", move, true);
    this.win.addEventListener("mousemove", move, true);
    tabs.addEventListener("mousedown", () => this.hide(), true);
    tabs.addEventListener("TabUnpinned", tabInvalidated);
    tabs.addEventListener("TabClose", tabInvalidated);
    PeekData.start();

    // Peek also opens from the app menu, for a sole pin whose tab strip is
    // hidden, and from a pin's context menu.
    const menuItem = addAppMenuItem(
      this.win,
      "appMenu-hedgehog-peek",
      "Peek at Pinned Tab",
      () => this.showFromAppMenu()
    );
    this.win.PanelUI.panel.addEventListener("popupshowing", event => {
      if (event.target === this.win.PanelUI.panel) {
        menuItem.hidden =
          controller.isMini || !this.pinFor(this.win.gBrowser.selectedTab);
      }
    });
    addTabContextItem(
      this.win,
      "context-hedgehog-peek",
      "Peek at Pinned Tab",
      tab => {
        const pin = this.pinFor(tab);
        return pin && this.show(pin);
      },
      (item, tab) => (item.hidden = !this.pinFor(tab))
    );
  }

  // The pin a tab belongs to, through its history columns.
  pinFor(tab) {
    const root = this.controller.columns.rootTab(tab);
    return root?.pinned ? root : null;
  }

  // The app menu is still closing; a second popup must wait for it.
  async showFromAppMenu() {
    const pin = this.pinFor(this.win.gBrowser.selectedTab);
    if (!pin) {
      return;
    }
    const panel = this.win.PanelUI.panel;
    if (panel.state !== "closed") {
      await new Promise(resolve => {
        const hidden = event => {
          if (event.target === panel) {
            panel.removeEventListener("popuphidden", hidden);
            resolve();
          }
        };
        panel.addEventListener("popuphidden", hidden);
      });
    }
    await this.show(pin);
  }

  // TabHoverPanelSet interface.

  get panelElement() {
    return this.panel;
  }

  get hoverTargets() {
    return [this.panel, this.tab].filter(Boolean);
  }

  // A pin with activity, or whose activity is not known yet, opens Peek
  // instead of the thumbnail, so the thumbnail does not flash first.
  wantsHover(tab) {
    if (!this.eligible(tab) || tab === this.fallback) {
      return false;
    }
    try {
      return (
        PeekData.activityState(this.controller.shared.liveTab(tab)) !== "none"
      );
    } catch {
      return false;
    }
  }

  // While the pointer heads for the open panel, other tabs' hovers wait.
  holdsHover(target) {
    if (target === this.tab || !this.aim?.aiming) {
      return false;
    }
    this.deferred = target;
    return true;
  }

  activate(tab) {
    if (tab) {
      this.open(tab, { hover: true });
    }
  }

  deactivate(leavingTab = null, { force = false } = {}) {
    if (leavingTab) {
      if (leavingTab === this.fallback) {
        this.fallback = null;
      }
      if (leavingTab !== this.tab) {
        return;
      }
    }
    // Leaving the pin waits for the pointer's first move off it, which shows
    // whether it is heading for the panel.
    if (!force && this.aim && (this.aim.aiming || !this.aim.deadline)) {
      this.aim.leaving = true;
      return;
    }
    this.panelSet?.requestDeactivate(this, { force });
  }

  onBeforeHide() {
    this.reset();
  }

  // Peek itself.

  eligible(tab) {
    return (
      !this.win.closed &&
      tab?.isConnected &&
      tab.pinned &&
      !tab.closing &&
      tab.ownerDocument === this.win.document
    );
  }

  // Opens Peek for `tab` from a command rather than a hover. Resolves to
  // whether the pin had activity to show.
  show(tab) {
    this.win.gBrowser.tabContainer.ensureTabPreviewPanelLoaded();
    return this.open(tab);
  }

  hide() {
    this.panelSet?.requestDeactivate(this, { force: true });
    this.reset();
  }

  reset() {
    this.endAim(false);
    this.tab = null;
    this.token++;
  }

  trackPointer(event) {
    const point = { x: event.screenX, y: event.screenY };
    const previous = this.pointer;
    this.pointer = point;
    if (!this.tab || this.panel.state === "closed") {
      return;
    }
    if (this.tab.contains(event.target)) {
      // The path toward the panel starts where the pointer reached the pin, so
      // a shallow diagonal has made progress by the time it leaves.
      if (!this.aim || this.aim.deadline) {
        this.endAim(false);
        this.aim = { origin: point, deadline: 0, aiming: false };
      }
      return;
    }
    if (this.panel.contains(event.target)) {
      this.endAim(false);
      return;
    }
    const aim = this.aim;
    if (!aim || (previous?.x === point.x && previous?.y === point.y)) {
      return;
    }
    if (!aim.deadline) {
      aim.deadline = this.win.performance.now() + AIM_TIME;
      aim.timer = this.win.setTimeout(() => this.endAim(true), AIM_TIME);
    }
    aim.aiming =
      this.win.performance.now() < aim.deadline &&
      aimsAtPanel(aim.origin, previous, point, this.panel.getOuterScreenRect());
    if (!aim.aiming) {
      this.endAim(true);
    }
  }

  // Ends a pointer's path toward the panel. Unless the pointer reached the
  // panel, the hovers it crossed apply now.
  endAim(replay) {
    const aim = this.aim;
    const deferred = this.deferred;
    this.aim = null;
    this.deferred = null;
    if (!aim) {
      return;
    }
    this.win.clearTimeout(aim.timer);
    if (!replay || this.panel.matches(":hover")) {
      return;
    }
    if (deferred?.isConnected && deferred.matches(":hover")) {
      this.panelSet?.activate(deferred);
    } else if (aim.leaving) {
      this.deactivate();
    }
  }

  // Firefox's thumbnail replaces Peek for a pin without activity.
  fallBack(tab) {
    this.fallback = tab;
    this.hide();
    if (tab.matches(":hover")) {
      this.panelSet?.activate(tab);
    }
  }

  async open(tab, { hover = false } = {}) {
    if (!this.eligible(tab)) {
      if (this.tab === tab) {
        this.hide();
      }
      return false;
    }
    const token = ++this.token;
    this.tab = tab;
    this.fallback = null;
    if (
      !this.aim &&
      containsPoint(
        this.win.windowUtils.getElementBoundingScreenRect(tab),
        this.pointer
      )
    ) {
      this.aim = { origin: this.pointer, deadline: 0, aiming: false };
    }
    const shared = this.controller.shared;
    const slowLookup =
      hover &&
      this.win.setTimeout(() => {
        if (token === this.token && this.eligible(tab)) {
          this.fallBack(tab);
        }
      }, SLOW_LOOKUP);
    let data;
    try {
      data = await PeekData.get(shared.liveTab(tab), this.win);
    } catch (error) {
      console.error("Pinned activity unavailable:", error);
    } finally {
      this.win.clearTimeout(slowLookup);
    }
    if (token !== this.token || !this.eligible(tab)) {
      return false;
    }
    if (!data?.items.length) {
      if (hover) {
        this.fallBack(tab);
      } else {
        this.hide();
      }
      return false;
    }
    if (!hover) {
      this.panelSet.activatePanel(this, null);
    }
    this.tab = tab;
    this.render(tab, data);
    const { anchor, position, offset } = this.anchorFor(tab);
    if (this.panel.state === "open" || this.panel.state === "showing") {
      this.panel.moveToAnchor(anchor, position, offset, 0, false);
    } else if (hover) {
      this.panelSet.panelOpener.execute(() => {
        if (token === this.token && this.panelSet.shouldActivate()) {
          this.panel.openPopup(anchor, position, offset, 0, false, false);
        }
      }, this);
    } else {
      this.panel.openPopup(anchor, position, offset, 0, false, false);
    }
    return true;
  }

  render(tab, data) {
    this.panel.replaceChildren();
    const element = (tag, parent, properties) =>
      parent.appendChild(
        Object.assign(this.win.document.createElement(tag), properties)
      );
    const content = element("div", this.panel, {
      className: "hedgehog-peek-content",
    });
    const body = element("div", content, { className: "hedgehog-peek-items" });
    const shared = this.controller.shared;
    for (const item of data.items.slice(0, 5)) {
      const card = element("a", body, {
        className: "hedgehog-peek-item",
        href: item.url || "#",
      });
      element("strong", card, { textContent: item.title });
      if (item.text) {
        element("p", card, { textContent: item.text });
      }
      card.addEventListener("click", async event => {
        event.preventDefault();
        if (!this.eligible(tab)) {
          return;
        }
        try {
          this.win.gBrowser.selectedTab = tab;
          await shared.claim(tab);
          if (!this.eligible(tab)) {
            return;
          }
          if (data.type === "notifications") {
            await PeekData.activateNotification(item, tab);
          } else {
            PeekData.openInPin(item.url, tab);
          }
          this.hide();
        } catch (error) {
          console.error("Pinned activity action unavailable:", error);
        }
      });
    }
  }

  anchorFor(tab) {
    const bounds = tab.getBoundingClientRect();
    // Collapsed XUL tabs can retain a small width while their height is zero.
    // A popup anchored there closes immediately instead of becoming usable.
    const anchor =
      bounds.width > 0 && bounds.height > 0
        ? tab
        : this.win.document.getElementById("urlbar");
    const vertical =
      anchor === tab && this.win.gBrowser.tabContainer.verticalMode;
    const start = this.win.SidebarController._positionStart;
    if (!vertical) {
      return { anchor, position: "after_start", offset: 0 };
    }
    // Pins can form several columns in an expanded sidebar. Anchoring only
    // to one pin's edge would cover the next column and intercept its hover.
    const strip = this.win.gBrowser.tabContainer.getBoundingClientRect();
    return {
      anchor,
      position: start ? "end_before" : "start_before",
      offset: start
        ? Math.ceil(strip.right - bounds.right)
        : Math.floor(strip.left - bounds.left),
    };
  }
}
