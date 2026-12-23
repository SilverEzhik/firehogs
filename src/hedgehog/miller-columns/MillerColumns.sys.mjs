/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  Snapshots,
  prepareSnapshot,
} from "resource:///modules/hedgehog/Snapshots.sys.mjs";
import { addTabContextItem } from "resource:///modules/hedgehog/Menus.sys.mjs";
import { registerPageActor } from "resource:///modules/hedgehog/PageActors.sys.mjs";

import { BrowserUtils } from "resource://gre/modules/BrowserUtils.sys.mjs";
import { CustomizableUI } from "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs";
import { SessionStore } from "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs";

const SPLIT_VIEW_ITEMS = [
  "context_separateSplitView",
  "context_reverseSplitView",
  "context_moveSplitViewToNewGroup",
  "context_ungroupSplitView",
];

export function registerColumnsActor() {
  registerPageActor("HedgehogColumns", {
    child: "ColumnsChild.sys.mjs",
    parent: "ColumnsParent.sys.mjs",
    events: {
      pointerdown: { capture: true },
      keydown: { capture: true },
    },
  });
}

/**
 * A window's Miller columns: a tab's history entries shown side by side.
 */
export class MillerColumns {
  constructor(controller) {
    this.controller = controller;
    this.win = controller.win;
    this.updating = false;
  }

  // The toolbar button and tab context menu item that toggle columns.
  addControls() {
    const widget = CustomizableUI.getWidget("hedgehog-columns-button");
    if (widget?.provider !== CustomizableUI.PROVIDER_API) {
      CustomizableUI.createWidget({
        id: "hedgehog-columns-button",
        defaultArea: CustomizableUI.AREA_NAVBAR,
        label: "Miller Columns",
        tooltiptext: "Toggle Miller column browsing for this tab",
        onCreated: button => {
          button.setAttribute("type", "checkbox");
          button.setAttribute("autocheck", "false");
        },
        onCommand: event => {
          const win = event.target.documentGlobal;
          win.Hedgehog?.columns
            .toggle(win.gBrowser.selectedTab)
            .catch(error => console.error(error));
        },
      });
    }
    const item = addTabContextItem(
      this.win,
      "context-hedgehog-columns",
      "Miller Columns",
      tab => this.toggle(tab),
      (menuItem, tab) => {
        menuItem.toggleAttribute("checked", !!this.metadata(tab));
        // A row is not a split view to the user.
        const row = this.win.TabContextMenu.contextTabs.some(
          member => member.splitview?.columns
        );
        for (const id of SPLIT_VIEW_ITEMS) {
          this.win.document.getElementById(id).hidden ||= row;
        }
      }
    );
    item.setAttribute("type", "checkbox");
    item.setAttribute("autocheck", "false");
    this.updateButton();
  }

  async toggle(tab) {
    try {
      this.win.gBrowser.selectedTab = tab;
      await this.controller.shared.queue;
      await this.enable(tab);
    } finally {
      this.updateButton();
    }
  }

  updateButton() {
    const button = this.win.document.getElementById("hedgehog-columns-button");
    if (button) {
      button.checked = !!this.metadata(this.win.gBrowser.selectedTab);
    }
  }

  id(tab) {
    return this.controller.shared.id(tab);
  }

  // A column tab's record: its row's split view id, and `columns`, holding
  // `from`, the previous tab's history entry it was opened from; without one,
  // that tab's last entry.
  metadata(tab) {
    return tab?.isConnected
      ? (this.controller.shared.records.get(this.id(tab))?.columns ?? null)
      : null;
  }

  setRow(tab, splitViewId, columns) {
    Object.assign(this.controller.shared.records.get(this.id(tab)), {
      splitViewId,
      columns,
    });
  }

  // A column row is a Firefox split view wrapper; its tabs are the row, in order.
  row(tab) {
    return tab?.splitview?.columns ? tab.splitview.tabs : null;
  }

  // The tab that stands for `tab`'s row, such as its pin.
  rootTab(tab) {
    return this.row(tab)?.[0] ?? tab;
  }

  // Each tab's history, in row order, without the entries Firefox's back menu
  // skips: ones a page added without user interaction.
  columns(row, target) {
    return row.flatMap(tab => {
      const { entries, index: now } = this.history(tab);
      const index = tab === target?.tab ? target.index : now;
      return entries.flatMap(({ key, entry }, i) =>
        BrowserUtils.navigationRequireUserInteraction &&
        !entry.hasUserInteraction &&
        i !== index &&
        i !== entries.length - 1
          ? []
          : [{ key, entry, tab, index: i, live: i === index }]
      );
    });
  }

  // Firefox's session history entries of the tab's live document, each with
  // its key across windows. While a traversal is under way, its target counts
  // as current.
  history(tab) {
    const id = this.id(tab);
    const owner = this.controller.shared.owner(id) || tab;
    // Reading an unloaded tab's lazy browser would load it.
    const history =
      !owner.hasAttribute("pending") &&
      owner.linkedBrowser.browsingContext?.sessionHistory;
    if (!history) {
      return { entries: [], index: -1 };
    }
    const entries = [];
    for (let index = 0; index < history.count; index++) {
      const entry = history.getEntryAtIndex(index);
      entries.push({ key: `${id}:${entry.navigationKey.toString()}`, entry });
    }
    const { requestedIndex, index } = history;
    return { entries, index: requestedIndex >= 0 ? requestedIndex : index };
  }

  async enable(tab = this.win.gBrowser.selectedTab) {
    if (this.row(tab)) {
      this.disable(tab);
      return;
    }
    tab.splitview?.unsplitTabs();
    this.setRow(tab, SessionStore.getNextSplitViewId(), {});
    this.controller.shared.syncAll();
    this.render(tab);
    await this.capture(tab, { fresh: true });
  }

  disable(tab) {
    for (const member of this.row(tab) ?? [tab]) {
      if (this.metadata(member)) {
        this.setRow(member, null, null);
      }
    }
    this.controller.shared.syncAll();
  }

  async capture(tab, { fresh = false } = {}) {
    // Traversal changes the history index before its document is presented.
    // Do not overwrite that entry's saved pixels with an intermediate frame.
    if (
      this.controller.shared.shuttingDown ||
      this.controller.shared.covers.has(tab)
    ) {
      return null;
    }
    const history = this.history(tab);
    const current = history.entries[history.index];
    if (
      !current ||
      !tab.linkedPanel ||
      (this.controller.shared.id(tab) && !this.controller.shared.isOwner(tab))
    ) {
      return null;
    }
    const browser = tab.linkedBrowser;
    const documentURI =
      browser.browsingContext?.currentWindowGlobal?.documentURI?.spec;
    // A history traversal can update the index before replacing its outgoing
    // document. Never file those pixels under the incoming entry's identity.
    if (
      documentURI !== current.entry.URI.spec &&
      browser.webProgress.isLoadingDocument
    ) {
      return null;
    }
    try {
      const image = await Snapshots.capture(current.key, tab.linkedBrowser, {
        allowNavigation: true,
        fresh,
        // A same-document route change keeps the document but not the entry.
        current: () => {
          const now = this.history(tab);
          return now.entries[now.index]?.key === current.key;
        },
      });
      if (image) {
        this.controller.layout.updateImage(current.key, image);
      }
      return image;
    } catch {
      return null;
    }
  }

  // Gecko waits for this before a live column's page moves to another
  // process, so its picture is taken first; a hung page holds it a second.
  async leaving(tab) {
    if (this.controller.layout.activeTabs.has(tab)) {
      await Promise.race([
        this.capture(tab),
        new Promise(resolve => this.win.setTimeout(resolve, 1000)),
      ]);
    }
  }

  reveal(tab) {
    this.win.document
      .getElementById(tab.linkedPanel)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // A tab the page opened from a column joins the row after it, replacing
  // the columns that followed.
  async opened(tab, parent) {
    const row = this.row(parent);
    if (!row || this.updating) {
      return;
    }
    const { entries, index } = this.history(parent);
    // The parent's forward history would lead somewhere other than the child.
    this.controller.shared
      .liveTab(parent)
      .linkedBrowser.browsingContext?.sessionHistory?.truncateForward();
    await this.removeColumns(row.slice(row.indexOf(parent) + 1));
    this.setRow(tab, parent.splitview.splitViewId, {
      from: entries[index]?.key,
    });
    this.controller.shared.syncAll();
    await this.capture(parent);
    this.reveal(tab);
  }

  async removeColumns(tabs) {
    this.updating = true;
    try {
      for (const tab of tabs) {
        await this.controller.shared.enqueue(() =>
          this.controller.shared.closeNow(this.id(tab))
        );
        if (tab.isConnected) {
          this.setRow(tab, null, null);
        }
      }
    } finally {
      this.updating = false;
    }
  }

  // A new destination in a column cuts off the columns after it.
  async navigated(tab) {
    const row = this.row(tab);
    if (!row || this.updating) {
      return;
    }
    const { entries, index } = this.history(tab);
    const next = row[row.indexOf(tab) + 1];
    const from = next && this.metadata(next)?.from;
    const anchor = from
      ? entries.findIndex(entry => entry.key === from)
      : entries.length - 1;
    if (next && (anchor < 0 || index > anchor)) {
      await this.removeColumns(row.slice(row.indexOf(tab) + 1));
      this.controller.shared.syncAll();
    }
    this.render(this.win.gBrowser.selectedTab);
    if (this.controller.layout.activeTabs.has(tab)) {
      this.reveal(tab);
    }
  }

  // `target` shows a traversal that hasn't started yet as already done.
  render(tab, preparedImages = new Map(), target = null) {
    const row = this.row(tab);
    const changed = this.renderedRow !== row?.[0];
    this.renderedRow = row?.[0];
    if (!row) {
      return false;
    }
    this.controller.layout.show(
      this.columns(row, target),
      preparedImages,
      column => this.select(column.tab, column.index)
    );
    this.win.TabBarVisibility.update(true);
    if (changed) {
      this.reveal(tab);
    }
    return true;
  }

  // Shows `tab`'s history entry `index`.
  async select(tab, index) {
    const key = this.row(tab) && this.history(tab).entries[index]?.key;
    if (!key) {
      return;
    }
    const token = (this.selectionToken = {});
    const service = this.controller.shared;
    const releases = [];
    const decode = async (image, options) => {
      releases.push(image.retain?.());
      const prepared = await prepareSnapshot(this.win.document, image, options);
      if (!prepared) {
        throw new Error("Could not decode a history image");
      }
      return prepared;
    };
    try {
      const outgoing = new Set([...this.controller.layout.activeTabs, tab]);
      await Promise.all([...outgoing].map(member => this.capture(member)));
      // Decode the pictures of the live columns that are about to turn static.
      const preparedImages = new Map();
      for (const member of outgoing) {
        const { entries, index: now } = this.history(member);
        const image = Snapshots.get(entries[now]?.key);
        if (image) {
          preparedImages.set(entries[now].key, await decode(image));
        }
      }
      const image = await Snapshots.restore(key);
      const cover = image && (await decode(image, { placeholder: false }));
      if (
        this.selectionToken !== token ||
        !tab.isConnected ||
        this.history(tab).entries[index]?.key !== key
      ) {
        return;
      }
      if (image) {
        service.cover(tab, image, {
          prepared: cover,
          ready: browser =>
            !tab.hasAttribute("busy") &&
            !browser.webProgress.isLoadingDocument &&
            browser.browsingContext?.sessionHistory?.index === index,
        });
      }
      this.win.focus();
      this.win.gBrowser.selectedTab = tab;
      // Publish decoded covers and the new row in one turn, before a claim or
      // native traversal can yield a frame with target pixels in the old slot.
      this.render(tab, preparedImages, { tab, index });
      this.reveal(tab);
      await service.claim(tab);
      if (this.selectionToken !== token) {
        return;
      }
      if (this.history(tab).index !== index) {
        tab.linkedBrowser.gotoIndex(index);
      }
    } catch (error) {
      if (this.selectionToken === token) {
        service.uncover(tab);
      }
      throw error;
    } finally {
      for (const release of releases) {
        release?.();
      }
    }
  }

  // Back and Forward move through the selected row's columns.
  step(direction) {
    const tab = this.win.gBrowser.selectedTab;
    const row = this.row(tab);
    if (!row) {
      return null;
    }
    const columns = this.columns(row);
    const current = columns.findIndex(c => c.tab === tab && c.live);
    return columns[current + direction] ?? null;
  }

  // Back or Forward through the selected row's columns.
  move(direction) {
    const target = this.step(direction);
    target && this.select(target.tab, target.index).catch(console.error);
    return !!target;
  }
}
