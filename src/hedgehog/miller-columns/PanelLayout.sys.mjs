/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Lay out existing browser panels in place. Reparenting a <browser> would tear
// down its docshell; this renderer only changes the original panels' layout.
import {
  Snapshots,
  displaySnapshot,
  snapshotImage,
} from "resource:///modules/hedgehog/Snapshots.sys.mjs";

// A history column is built from the same boxes as a Firefox tab panel, so
// Firefox's split view CSS shapes and shows it.
function columnView(doc) {
  const view = doc.createXULElement("hbox");
  view.className =
    "browserSidebarContainer split-view-panel split-view-panel-active hedgehog-column-static";
  const container = doc.createXULElement("box");
  const stack = doc.createXULElement("stack");
  container.className = "browserContainer";
  stack.className = "browserStack";
  container.append(stack);
  view.append(container);
  return view;
}

// The image of a history column.
function columnImage(view, prepared = null) {
  const image =
    view.querySelector("img") || prepared || snapshotImage(view.ownerDocument);
  const stack = view.querySelector(".browserStack");
  if (image.parentNode !== stack) {
    stack.append(image);
  }
  return image;
}

/**
 * Lays out a window's tab panels side by side, for Miller columns.
 */
export class PanelLayout {
  constructor(controller) {
    this.controller = controller;
    this.win = controller.win;
    this.activeTabs = new Set();
    this.staticViews = [];
  }

  clear() {
    for (const view of this.staticViews) {
      view.remove();
    }
    this.staticViews = [];
    this.activeTabs.clear();
    this.win.gBrowser.tabpanels.removeAttribute("hedgehog-columns");
  }

  // Shows `columns`, the history entries of a row; live ones are tab panels.
  show(columns, preparedImages, onSelect) {
    // Reconcile in place. Clearing a row discards decoded images, deactivates
    // live layers, and exposes the canvas while identical previews decode.
    const oldViews = new Map(
      this.staticViews.map(view => [view.dataset.historyKey, view])
    );
    this.activeTabs = new Set();
    this.staticViews = [];
    const doc = this.win.document;
    const container = this.win.gBrowser.tabpanels;
    // A row starts scrolled to its start; Gecko keeps the offset on reflow.
    if (!container.hasAttribute("hedgehog-columns")) {
      container.scrollLeft = 0;
    }
    container.setAttribute("hedgehog-columns", "true");
    container.style.setProperty(
      "--hedgehog-column-width",
      `${Services.prefs.getIntPref("browser.hedgehog.columnWidth")}px`
    );
    columns.forEach((column, order) => {
      const snapshot = Snapshots.get(column.key);
      if (column.live) {
        this.win.gBrowser
          .getPanel(column.tab.linkedBrowser)
          .style.setProperty("--hedgehog-order", String(order));
        this.activeTabs.add(column.tab);
        column.tab.linkedBrowser.prepareToChangeRemoteness = () =>
          this.controller.columns.leaving(column.tab);
        return;
      }
      let view = oldViews.get(column.key);
      oldViews.delete(column.key);
      if (!view) {
        view = columnView(doc);
        view.dataset.historyKey = column.key;
        container.appendChild(view);
      }
      view.onclick = () => onSelect(column);
      view.style.setProperty("--hedgehog-order", String(order));
      view.title = column.entry.title || column.entry.URI.spec;
      // Without a picture, the image shows the column's title instead.
      const image = columnImage(view, preparedImages.get(column.key));
      image.alt = view.title;
      if (snapshot) {
        displaySnapshot(image, snapshot);
      } else {
        Snapshots.restore(column.key).then(loaded => {
          if (loaded && view.isConnected && !image.getAttribute("src")) {
            displaySnapshot(image, loaded);
          }
        }, console.error);
      }
      this.staticViews.push(view);
    });
    for (const view of oldViews.values()) {
      view.remove();
    }
    for (const tab of this.activeTabs) {
      this.controller.shared.claim(tab).catch(error => console.error(error));
    }
  }

  updateImage(key, snapshot) {
    for (const view of this.staticViews) {
      if (view.dataset.historyKey === key) {
        displaySnapshot(columnImage(view), snapshot);
      }
    }
  }
}
