/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Chrome's download shelf, as it was until Chrome 115: a bar along the bottom
// of the window holding the downloads started from that window. It follows
// Chromium's DownloadShelfView: newest item first, opening on each new
// download, closing by itself once every item has been opened and the mouse
// leaves it, and dropping finished items whenever it closes.

import { DownloadsViewUI } from "moz-src:///browser/components/downloads/DownloadsViewUI.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  DownloadsCommon:
    "moz-src:///browser/components/downloads/DownloadsCommon.sys.mjs",
  FileUtils: "resource://gre/modules/FileUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});
ChromeUtils.defineLazyGetter(
  lazy,
  "l10n",
  () => new Localization(["browser/downloads.ftl"], true)
);

// Chromium's kMaxDownloadViews.
const MAX_ITEMS = 15;

let watching;
const itemsByDownload = new WeakMap();
// New downloads with no ordinary window to show them yet.
const unshown = new Set();

function isPrivate(win) {
  return lazy.PrivateBrowsingUtils.isWindowPrivate(win);
}

function shelfForDownload(download) {
  const browser = BrowsingContext.get(download.source.browsingContextId)?.top
    ?.embedderElement;
  const origin = browser?.documentGlobal;
  const privateDownload = !!download.source.isPrivate;
  const shelf = win =>
    win && !win.closed && isPrivate(win) === privateDownload
      ? win.Hedgehog?.downloadShelf
      : null;
  // A mini opened by a link that is the download closes without showing a page.
  const closing =
    origin?.Hedgehog?.isMini && browser.currentURI.spec === "about:blank";
  return (
    (!closing && shelf(origin)) ||
    shelf(lazy.BrowserWindowTracker.getTopWindow({ private: privateDownload }))
  );
}

async function watch() {
  const list = await lazy.Downloads.getList(lazy.Downloads.ALL);
  const launched = Services.startup.getStartupInfo().process;
  await list.addView({
    // Downloads from earlier sessions are in the list too; only this
    // session's are shown.
    onDownloadAdded(download) {
      if (download.startTime && download.startTime < launched) {
        return;
      }
      const shelf = shelfForDownload(download);
      if (shelf) {
        shelf.add(download);
      } else {
        unshown.add(download);
      }
    },
    onDownloadChanged(download) {
      itemsByDownload.get(download)?.onChanged();
    },
    onDownloadRemoved(download) {
      unshown.delete(download);
      const item = itemsByDownload.get(download);
      item?.shelf.removeItem(item);
    },
  });
}

// Chrome's ⌘⇧J and "Show All": the downloads page in a tab, closing the shelf.
export function showDownloadsPage(win) {
  const target =
    (win.Hedgehog?.isMini &&
      lazy.BrowserWindowTracker.getTopWindow({ private: isPrivate(win) })) ||
    win;
  target.Hedgehog?.downloadShelf?.close();
  target.switchToTabHavingURI("about:downloads", true);
}

/**
 * One download's item on the shelf, drawn by Firefox's download view logic.
 */
class ShelfItem extends DownloadsViewUI.DownloadElementShell {
  constructor(shelf, download) {
    super();
    this.shelf = shelf;
    this.download = download;
    this.opened = false;
    this.element = shelf.doc.importNode(
      shelf.win.MozXULElement.parseXULToFragment(`
        <html:div class="hedgehog-download">
          <html:button class="hedgehog-download-main" draggable="true">
            <html:span class="hedgehog-download-icon"><html:img alt=""/></html:span>
            <html:span class="hedgehog-download-text">
              <label class="hedgehog-download-name" crop="center"/>
              <label class="hedgehog-download-status" crop="end"/>
            </html:span>
          </html:button>
          <html:span class="hedgehog-download-warning">
            <html:moz-button class="hedgehog-download-keep" size="small"
                             data-l10n-id="downloads-unblock-button-unblock"/>
            <html:moz-button class="hedgehog-download-discard" size="small"
                             data-l10n-id="downloads-unblock-button-confirm-block"/>
          </html:span>
          <html:moz-button class="hedgehog-download-menu" type="icon ghost"
                           iconsrc="chrome://global/skin/icons/arrow-down.svg"
                           data-l10n-id="moz-button-more-options"/>
        </html:div>`),
      true
    ).firstChild;
    const $ = selector => this.element.querySelector(selector);
    this.main = $(".hedgehog-download-main");
    this._downloadTypeIcon = $("img");
    this._downloadTarget = $(".hedgehog-download-name");
    this._downloadDetailsNormal = this._downloadDetailsHover = $(
      ".hedgehog-download-status"
    );
    this.keep = $(".hedgehog-download-keep");
    this.menuButton = $(".hedgehog-download-menu");

    this.main.addEventListener("click", () => this.activate());
    this.main.addEventListener("dragstart", event => this.dragStart(event));
    this.keep.addEventListener("click", () =>
      this.unblockAndSave().catch(console.error)
    );
    $(".hedgehog-download-discard").addEventListener("click", () =>
      this.discardDownload()
    );
    this.menuButton.addEventListener("mousedown", event => {
      if (event.button === 0) {
        shelf.showMenu(this, this.menuButton);
      }
    });
    this.menuButton.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        shelf.showMenu(this, this.menuButton);
      }
    });
    this.element.addEventListener("contextmenu", event => {
      event.preventDefault();
      shelf.showMenu(this, null, event);
    });
    this._downloadState = lazy.DownloadsCommon.stateOfDownload(download);
    this._updateState();
  }

  // Chrome's in-progress items: transferring, paused, or not started yet.
  get inProgress() {
    const common = lazy.DownloadsCommon;
    return [
      common.DOWNLOAD_NOTSTARTED,
      common.DOWNLOAD_DOWNLOADING,
      common.DOWNLOAD_PAUSED,
    ].includes(common.stateOfDownload(this.download));
  }

  get transferDone() {
    return !this.inProgress && !this.download.hasBlockedData;
  }

  get image() {
    return this.download.hasBlockedData
      ? "chrome://global/skin/icons/warning.svg"
      : super.image;
  }

  onChanged() {
    const state = lazy.DownloadsCommon.stateOfDownload(this.download);
    if (state === this._downloadState) {
      this._updateStateInner();
      return;
    }
    this._downloadState = state;
    this._updateState();
    if (state === lazy.DownloadsCommon.DOWNLOAD_FINISHED) {
      this.element.classList.remove("hedgehog-download-completed");
      // Restart Chrome's completion glow.
      void this.element.offsetWidth;
      this.element.classList.add("hedgehog-download-completed");
      if (this.download.launchWhenSucceeded) {
        this.opened = true;
        this.shelf.openedDownload();
      }
    }
  }

  _updateState() {
    super._updateState();
    this.keep.hidden = !this.isCommandEnabled("downloadsCmd_unblock");
  }

  // The shelf has no action button, hover status, or source and date details.
  showButton() {}

  hideButton() {}

  showStatus(status) {
    super.showStatus(status);
  }

  // Like Chrome's, a finished item shows only its name.
  showStatusWithDetails(label) {
    this.showStatus(this.download.target.exists ? "" : label);
  }

  showProgress(mode, value) {
    const known = mode == "normal";
    this.element.style.setProperty(
      "--hedgehog-download-progress",
      known ? value : 0
    );
    this.element.toggleAttribute("indeterminate", !known);
  }

  activate() {
    if (this.download.succeeded) {
      this.open();
    } else if (this.inProgress) {
      this.download.launchWhenSucceeded = !this.download.launchWhenSucceeded;
      this._updateStateInner();
    }
  }

  open() {
    this.downloadsCmd_open();
    this.opened = true;
    this.shelf.openedDownload();
  }

  discardDownload() {
    this.downloadsCmd_confirmBlock();
    this.shelf.removeItem(this);
  }

  dragStart(event) {
    const file =
      this.download.succeeded &&
      new lazy.FileUtils.File(this.download.target.path);
    if (!file || !file.exists()) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.mozSetDataAt("application/x-moz-file", file, 0);
    event.dataTransfer.effectAllowed = "copyMove";
    event.dataTransfer.setData(
      "text/uri-list",
      Services.io.newFileURI(file).spec
    );
    event.dataTransfer.addElement(this.element);
  }

  // Chromium's DownloadCommands, in Firefox's words.
  menuItems() {
    const download = this.download;
    const mimeInfo = lazy.DownloadsCommon.getMimeInfo(download);
    const alwaysOpen = {
      l10n: "downloads-cmd-always-open-similar-files",
      checkbox: true,
      checked:
        !!mimeInfo && mimeInfo.preferredAction === mimeInfo.useSystemDefault,
      disabled: !mimeInfo?.type || mimeInfo.type === "application/octet-stream",
      command: () => {
        if (download.succeeded) {
          this.downloadsCmd_alwaysOpenSimilarFiles();
          return;
        }
        const checked = mimeInfo.preferredAction !== mimeInfo.useSystemDefault;
        mimeInfo.preferredAction = checked
          ? mimeInfo.useSystemDefault
          : mimeInfo.saveToDisk;
        Cc["@mozilla.org/uriloader/handler-service;1"]
          .getService(Ci.nsIHandlerService)
          .store(mimeInfo);
        download.launchWhenSucceeded = checked;
        this._updateStateInner();
      },
    };
    const show = {
      l10n: "downloads-cmd-show-menuitem-2",
      disabled: !this.isCommandEnabled("downloadsCmd_show"),
      command: () => this.downloadsCmd_show(),
    };
    if (download.hasBlockedData) {
      return [
        ...(this.keep.hidden
          ? []
          : [
              {
                l10n: "downloads-cmd-unblock",
                command: () => this.unblockAndSave().catch(console.error),
              },
            ]),
        {
          l10n: "downloads-cmd-remove-file",
          command: () => this.discardDownload(),
        },
      ];
    }
    if (this.inProgress) {
      return [
        {
          l10n: "downloading-file-click-to-open",
          checkbox: true,
          checked: download.launchWhenSucceeded,
          command: () => this.activate(),
        },
        alwaysOpen,
        null,
        {
          l10n: download.stopped
            ? "downloads-cmd-resume"
            : "downloads-cmd-pause",
          disabled: !this.isCommandEnabled("downloadsCmd_pauseResume"),
          command: () => this.downloadsCmd_pauseResume(),
        },
        show,
        null,
        {
          l10n: "downloads-cmd-cancel",
          command: () => this.downloadsCmd_cancel(),
        },
      ];
    }
    if (download.succeeded) {
      return [
        {
          l10n: "downloads-open-file",
          disabled: !download.target.exists,
          command: () => this.open(),
        },
        alwaysOpen,
        null,
        show,
      ];
    }
    return [
      { l10n: "downloads-cmd-retry", command: () => this.downloadsCmd_retry() },
      null,
      show,
    ];
  }
}

/**
 * A window's Chrome-style download shelf under the page.
 */
export class DownloadShelf {
  constructor(controller) {
    this.win = controller.win;
    this.doc = this.win.document;
    this.items = [];
    this.watchingMouse = false;
    this.win.MozXULElement.insertFTLIfNeeded("browser/downloads.ftl");
    this.win.MozXULElement.insertFTLIfNeeded("toolkit/global/notification.ftl");
    this.doc.getElementById("browser").after(
      this.win.MozXULElement.parseXULToFragment(`
        <html:div id="hedgehog-download-shelf" class="browser-toolbar"
                  role="region" data-l10n-id="downloads-panel" hidden="">
          <html:div id="hedgehog-download-items"/>
          <html:moz-button id="hedgehog-download-show-all"
                           data-l10n-id="downloads-history"/>
          <html:moz-button id="hedgehog-download-close" type="icon ghost"
                           iconsrc="chrome://global/skin/icons/close.svg"
                           data-l10n-id="notification-close-button"/>
        </html:div>`)
    );
    this.element = this.doc.getElementById("hedgehog-download-shelf");
    this.list = this.doc.getElementById("hedgehog-download-items");
    this.menu = this.doc
      .getElementById("mainPopupSet")
      .appendChild(this.doc.createXULElement("menupopup"));

    this.doc
      .getElementById("hedgehog-download-show-all")
      .addEventListener("click", () => showDownloadsPage(this.win));
    this.doc
      .getElementById("hedgehog-download-close")
      .addEventListener("click", () => this.close());
    this.element.addEventListener("transitionend", event => {
      if (
        event.target === this.element &&
        event.propertyName === "height" &&
        !this.isOpen
      ) {
        this.finishClose();
      }
    });
    this.mouseMoved = event => {
      if (!this.element.contains(event.target)) {
        this.close();
      }
    };
    watching ??= watch().catch(console.error);
    if (controller.isMini) {
      return;
    }
    for (const download of unshown) {
      if (!!download.source.isPrivate !== isPrivate(this.win)) {
        continue;
      }
      unshown.delete(download);
      this.add(download);
    }
  }

  get isOpen() {
    return this.element.hasAttribute("open");
  }

  add(download) {
    if (itemsByDownload.has(download)) {
      return;
    }
    const item = new ShelfItem(this, download);
    itemsByDownload.set(download, item);
    this.items.unshift(item);
    this.list.prepend(item.element);
    while (this.items.length > MAX_ITEMS) {
      this.removeItem(this.items.at(-1), { keepOpen: true });
    }
    this.open();
  }

  removeItem(item, { keepOpen = false } = {}) {
    itemsByDownload.delete(item.download);
    this.items.splice(this.items.indexOf(item), 1);
    item.element.remove();
    if (!this.items.length && !keepOpen) {
      this.close();
    }
  }

  open() {
    this.stopWatchingMouse();
    this.element.hidden = false;
    // Start the slide from a laid-out zero height.
    void this.element.offsetHeight;
    this.element.setAttribute("open", "true");
  }

  close() {
    if (!this.isOpen) {
      return;
    }
    this.stopWatchingMouse();
    this.element.removeAttribute("open");
    // Without a running slide (reduced motion, or still at zero height) no
    // transitionend will arrive.
    void this.element.offsetHeight;
    if (
      !this.element
        .getAnimations()
        .some(animation => animation.transitionProperty === "height")
    ) {
      this.finishClose();
    }
  }

  finishClose() {
    if (this.isOpen || this.element.hidden) {
      return;
    }
    this.element.hidden = true;
    for (const item of [...this.items]) {
      // Chromium keeps unfinished and dangerous downloads, treating them as
      // opened so they do not stop the next auto-close.
      if (item.transferDone) {
        this.removeItem(item, { keepOpen: true });
      } else {
        item.opened = true;
      }
    }
  }

  // Chromium's OpenedDownload: once every item has been opened, the shelf
  // closes when the mouse moves outside it.
  openedDownload() {
    if (
      !this.isOpen ||
      !this.items.every(item => item.opened) ||
      this.watchingMouse
    ) {
      return;
    }
    this.watchingMouse = true;
    this.win.addEventListener("mousemove", this.mouseMoved, true);
  }

  stopWatchingMouse() {
    if (!this.watchingMouse) {
      return;
    }
    this.watchingMouse = false;
    this.win.removeEventListener("mousemove", this.mouseMoved, true);
  }

  showMenu(item, anchor, event) {
    this.menu.replaceChildren();
    for (const entry of item.menuItems()) {
      if (!entry) {
        this.menu.appendChild(this.doc.createXULElement("menuseparator"));
        continue;
      }
      const menuitem = this.doc.createXULElement("menuitem");
      // Firefox words some of these commands as tooltips or descriptions.
      const [{ attributes }] = lazy.l10n.formatMessagesSync([entry.l10n]);
      menuitem.setAttribute("label", attributes[0].value);
      if (entry.checkbox) {
        menuitem.setAttribute("type", "checkbox");
        if (entry.checked) {
          menuitem.setAttribute("checked", "true");
        }
      }
      menuitem.disabled = !!entry.disabled;
      menuitem.addEventListener("command", () => entry.command());
      this.menu.appendChild(menuitem);
    }
    if (anchor) {
      this.menu.openPopup(anchor, "before_end");
    } else {
      this.menu.openPopupAtScreen(event.screenX, event.screenY, true, event);
    }
  }

  destroy() {
    this.stopWatchingMouse();
    for (const item of this.items) {
      itemsByDownload.delete(item.download);
    }
    this.element.remove();
    this.menu.remove();
  }
}
