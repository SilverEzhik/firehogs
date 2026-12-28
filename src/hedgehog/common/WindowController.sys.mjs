/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  SharedTabs,
  SharedTabService,
  isOpen,
} from "resource:///modules/hedgehog/SharedTabs.sys.mjs";
import { PinnedHome } from "resource:///modules/hedgehog/PinnedHome.sys.mjs";
import { MiniWindows } from "resource:///modules/hedgehog/MiniWindows.sys.mjs";
import { addCloseOtherWindowsItem } from "resource:///modules/hedgehog/WindowCommands.sys.mjs";
import {
  installForceClick,
  registerForceClickActor,
} from "resource:///modules/hedgehog/ForceClick.sys.mjs";
import { registerLiveText } from "resource:///modules/hedgehog/LiveText.sys.mjs";
import { runInitialSetup } from "resource:///modules/hedgehog/InitialSetup.sys.mjs";
import { GlobalShortcuts } from "resource:///modules/hedgehog/GlobalShortcuts.sys.mjs";
import { PanelLayout } from "resource:///modules/hedgehog/PanelLayout.sys.mjs";
import {
  MillerColumns,
  registerColumnsActor,
} from "resource:///modules/hedgehog/MillerColumns.sys.mjs";
import {
  PeekData,
  registerPeekActor,
} from "resource:///modules/hedgehog/PeekData.sys.mjs";
import { PinnedPeek } from "resource:///modules/hedgehog/PinnedPeek.sys.mjs";
import {
  DownloadShelf,
  showDownloadsPage,
} from "resource:///modules/hedgehog/DownloadShelf.sys.mjs";
import {
  Snapshots,
  registerPaintActor,
} from "resource:///modules/hedgehog/Snapshots.sys.mjs";
import { BrowserWindowTracker } from "resource:///modules/BrowserWindowTracker.sys.mjs";
import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";

const LAYOUT_PREFS = [
  "browser.hedgehog.columnWidth",
  "browser.hedgehog.hideSingleTab",
];
const TRANSIENT_TAB_ATTRIBUTES = new Set(["busy", "progress", "soundplaying"]);
const TAB_EVENTS = [
  "TabOpen",
  "TabClose",
  "TabSelect",
  "TabPinned",
  "TabUnpinned",
  "TabAttrModified",
  "TabMove",
  "TabSplitViewActivate",
  "SplitViewCreated",
  "SplitViewRemoved",
  "SplitViewTabChange",
];
let registered = false;

/**
 * A mini window, Firehogs's or Firefox's own, shows temporary pages outside the
 * shared tab set. Back on its first entry closes it, and Firefox's own tab and
 * window closing applies unchanged. Every Firehogs window has what a mini has.
 */
class MiniWindowController {
  constructor(win) {
    this.win = win;
    installForceClick(win);
    if (!win.document.documentElement.hasAttribute("hedgehog-mini")) {
      win.windowUtils.loadSheetUsingURIString(
        "resource:///modules/hedgehog/Window.css",
        win.windowUtils.AUTHOR_SHEET
      );
    }
    win.addEventListener("activate", this);
    win.addEventListener("focus", this, { capture: true });
    win.addEventListener("unload", this, { once: true });
    if (new.target === MiniWindowController) {
      win.gBrowser.tabContainer.addEventListener("TabOpen", this);
    }
    win.gBrowser.addTabsProgressListener(this);
    this.ready = win.delayedStartupPromise
      .then(() => this.start())
      .catch(error => console.error("Firehogs startup failed:", error));
  }

  isMini = true;

  start() {
    GlobalShortcuts.start(this.win);
    this.downloadShelf = new DownloadShelf(this);
    this.started = true;
  }

  handleEvent(event) {
    if (event.type === "unload") {
      this.onUnload();
    } else if (event.type === "TabOpen") {
      this.evictExtraTab(event.target);
    } else {
      this.onActivate();
    }
  }

  evictExtraTab(tab) {
    Services.tm.dispatchToMainThread(() => {
      if (
        this.win.closed ||
        !tab?.parentNode ||
        tab.closing ||
        this.win.gBrowser.tabs.filter(candidate => !candidate.closing)
          .length <= 1
      ) {
        return;
      }
      const targetWin = BrowserWindowTracker.getTopWindow({
        private: PrivateBrowsingUtils.isWindowPrivate(this.win),
      });
      if (targetWin && !targetWin.closed) {
        targetWin.gBrowser.adoptTab(tab, { selectTab: true });
        targetWin.focus();
      } else {
        this.win.gBrowser.replaceTabWithWindow(tab);
      }
    });
  }

  redirectMiniNewTab(uri, params, flags, skipLoad) {
    const parent = params.openWindowInfo?.parent;
    if (
      !this.isMini ||
      this.win.document.documentElement.hasAttribute("cropped-mini-window") ||
      !uri ||
      (skipLoad &&
        (uri.spec === "about:blank" ||
          uri.schemeIs("javascript") ||
          (parent && parent !== parent.top && parent.sandboxFlags & 0x4)))
    ) {
      return false;
    }
    this.win.gBrowser.fixupAndLoadURIString(uri.spec, {
      triggeringPrincipal: params.triggeringPrincipal,
      policyContainer: params.policyContainer,
      loadFlags:
        flags & Ci.nsIBrowserDOMWindow.OPEN_FORCE_ALLOW_DATA_URI
          ? Ci.nsIWebNavigation.LOAD_FLAGS_FORCE_ALLOW_DATA_URI
          : Ci.nsIWebNavigation.LOAD_FLAGS_NONE,
      referrerInfo: params.referrerInfo,
    });
    if (skipLoad) {
      throw Components.Exception("Mini navigates in place", Cr.NS_ERROR_ABORT);
    }
    return true;
  }

  onActivate() {
    GlobalShortcuts.remember(this.win);
  }

  onUnload() {
    this.downloadShelf?.destroy();
  }

  // A link that turns out to be a download leaves nothing to show.
  onStateChange(browser, progress, _request, flags, status) {
    const { STATE_STOP, STATE_IS_NETWORK } = Ci.nsIWebProgressListener;
    if (
      !this.firstLoadStopped &&
      progress?.isTopLevel &&
      (flags & (STATE_STOP | STATE_IS_NETWORK)) ===
        (STATE_STOP | STATE_IS_NETWORK)
    ) {
      this.firstLoadStopped = true;
      MiniWindows.firstLoadStopped(this.win, browser, status);
    }
  }

  onLocationChange(browser, progress) {
    if (!progress?.isTopLevel) {
      return;
    }
    if (this.win.gBrowser.getTabForBrowser(browser)?.selected) {
      GlobalShortcuts.remember(this.win);
    }
    this.updateBack();
  }

  // Back past a tab's first entry closes it. A mini window's caller is its
  // parent: closing the mini returns focus there.
  canBack(tab = this.win.gBrowser.selectedTab) {
    return !tab.linkedBrowser.canGoBack;
  }

  back(tab = this.win.gBrowser.selectedTab) {
    if (!this.canBack(tab)) {
      return false;
    }
    this.win.gBrowser.removeTab(tab, {
      animate: true,
      closeWindowWithLastTab: true,
    });
    return true;
  }

  updateBack() {
    if (this.win.gBrowser?.selectedBrowser) {
      this.win.UpdateBackForwardCommands(this.win.gBrowser.selectedBrowser);
    }
  }

  canForward() {
    return false;
  }

  forward() {
    return false;
  }

  showDownloads() {
    showDownloadsPage(this.win);
    return true;
  }

  // An unused new tab is a starting point, not a page to go back to.
  loadFlagsFor(browser, uri) {
    const tab = this.win.gBrowser.getTabForBrowser(browser);
    return tab?.isEmptyIgnoringLoad && !uri?.schemeIs("javascript")
      ? Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY
      : Ci.nsIWebNavigation.LOAD_FLAGS_NONE;
  }

  // Firefox handles the rest as it does for any window.
  hoverPanels() {
    return [];
  }

  previewBrowser() {
    return null;
  }

  adoptSharedTab() {
    return undefined;
  }

  openLinkInNewWindow() {
    return false;
  }

  openedWindow() {}

  beforeMoveToMini() {}

  beforeRemoveTab() {
    return false;
  }

  beforeRemoveTabs() {
    return false;
  }

  pinnedCloseCommand() {
    return false;
  }

  prepareClose() {
    return true;
  }
}

/**
 * Connects one browser window to the shared tab set and Firehogs' features.
 */
class WindowController extends MiniWindowController {
  constructor(win) {
    super(win);
    this.shared = PrivateBrowsingUtils.isWindowPrivate(win)
      ? new SharedTabService({ privateWindow: true })
      : SharedTabs;
    this.layout = new PanelLayout(this);
    this.columns = new MillerColumns(this);
    this.internalMutation = 0;
    for (const name of TAB_EVENTS) {
      win.gBrowser.tabContainer.addEventListener(name, this);
    }
    win.addEventListener("deactivate", this);
    win.addEventListener("DOMWindowClose", this, { capture: true });
  }

  isMini = false;

  onStateChange(browser, progress, _request, flags) {
    if (this.shared.mutating || this.shared.shuttingDown) {
      return;
    }
    const tab = this.win.gBrowser.getTabForBrowser(browser);
    if (!tab || !progress?.isTopLevel) {
      return;
    }
    if (
      flags & Ci.nsIWebProgressListener.STATE_START &&
      flags & Ci.nsIWebProgressListener.STATE_IS_DOCUMENT
    ) {
      this.columns.capture(tab);
    }
    if (
      flags & Ci.nsIWebProgressListener.STATE_STOP &&
      flags & Ci.nsIWebProgressListener.STATE_IS_WINDOW
    ) {
      this.columns.capture(tab);
      this.columns.navigated(tab).catch(error => console.error(error));
    }
  }

  onLocationChange(browser, progress, _request, _location, flags) {
    if (
      !progress?.isTopLevel ||
      this.shared.mutating ||
      this.shared.shuttingDown
    ) {
      return;
    }
    PeekData.didNavigate(browser);
    const tab = this.win.gBrowser.getTabForBrowser(browser);
    if (tab) {
      this.shared.changed(tab);
      // A new same-document entry has no load to wait for.
      if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) {
        this.columns.capture(tab);
      }
      this.columns.navigated(tab).catch(error => console.error(error));
    }
    super.onLocationChange(browser, progress);
  }

  async start() {
    GlobalShortcuts.start(this.win);
    this.columns.addControls();
    addCloseOtherWindowsItem(this.win);
    this.peek = new PinnedPeek(this);
    this.downloadShelf = new DownloadShelf(this);
    for (const tab of this.win.gBrowser.tabs) {
      if (tab.pinned) {
        PinnedHome.remember(tab);
      }
    }
    await this.shared.attach(this);
    this.started = true;
    for (const name of LAYOUT_PREFS) {
      Services.prefs.addObserver(name, this);
    }
    this.refreshViews();
  }

  // Layout prefs apply as soon as Settings changes them.
  observe(_subject, _topic, name) {
    if (name === "browser.hedgehog.hideSingleTab") {
      this.win.TabBarVisibility.update(true);
    } else {
      this.refreshViews();
    }
  }

  // Panels that join Firefox's tab hover previews when they load.
  hoverPanels(panelSet) {
    if (!this.peek) {
      return [];
    }
    this.peek.panelSet = panelSet;
    return [this.peek];
  }

  // The browser whose page a tab's hover preview shows.
  previewBrowser(tab) {
    return tab && this.shared.liveTab(tab).linkedBrowser;
  }

  refreshViews() {
    if (!this.started || this.shared.mutating || !isOpen(this.win)) {
      return;
    }
    const tab = this.win.gBrowser.selectedTab;
    if (!tab) {
      return;
    }
    if (!this.columns.render(tab)) {
      this.layout.clear();
      // Firefox's split view shows both pages, so both need their live documents here.
      if (this.win.document.hasFocus()) {
        for (const member of this.visibleTabs()) {
          this.shared.claim(member).catch(error => console.error(error));
        }
      }
    }
    this.updateBack();
    this.columns.updateButton();
  }

  adoptSharedTab(source, { elementIndex, tabIndex, selectTab }) {
    if (this.shared.isPrivate) {
      return undefined;
    }
    const id = this.shared.id(source);
    if (!id || !this.shared.windows.has(this.win)) {
      return undefined;
    }
    const tab = this.shared.localTab(this.win, id);
    if (!tab) {
      return undefined;
    }
    if (Number.isInteger(elementIndex) || Number.isInteger(tabIndex)) {
      this.win.gBrowser.moveTabTo(tab, { elementIndex, tabIndex });
    }
    if (selectTab) {
      this.win.gBrowser.selectedTab = tab;
      this.shared.selected(tab);
    }
    return tab;
  }

  openLinkInNewWindow(url, params) {
    if (
      this.shared.isPrivate ||
      params.private ||
      params.chromeless ||
      !this.shared.windows.has(this.win)
    ) {
      return false;
    }
    let tab;
    this.win.openLinkIn(url, "tab", {
      ...params,
      inBackground: true,
      forceForeground: false,
      relatedToCurrent: true,
      resolveOnNewTabCreated: browser => {
        tab = this.win.gBrowser.getTabForBrowser(browser);
        params.resolveOnNewTabCreated?.(browser);
      },
      resolveOnContentBrowserCreated: null,
    });
    const win = this.win.gBrowser.replaceTabWithWindow(tab);
    if (params.resolveOnContentBrowserCreated) {
      win.delayedStartupPromise
        .then(() => win.Hedgehog.ready)
        .then(() =>
          params.resolveOnContentBrowserCreated(win.gBrowser.selectedBrowser)
        )
        .catch(error => console.error(error));
    }
    return true;
  }

  // A new window starts on this window's selected tab.
  openedWindow(win, options) {
    if (!options.private && !options.args && !this.shared.isPrivate) {
      this.shared.selectInNewWindow(win, this.win.gBrowser.selectedTab);
    }
  }

  // Firefox moves a tab's own browser, so first bring its live page here.
  beforeMoveToMini(tab) {
    return this.shared.enqueue(() =>
      this.shared.claimNow(tab, { allowBackground: true })
    );
  }

  handleEvent(event) {
    const tab = event.target;
    switch (event.type) {
      case "TabOpen":
        this.onTabOpen(event, tab);
        break;
      case "TabClose":
        if (
          event.detail?.adoptedBy?.documentGlobal.document.documentElement.hasAttribute(
            "mini-window"
          )
        ) {
          this.shared.left(tab);
        } else {
          this.shared.closed(tab);
        }
        break;
      case "TabSelect":
        this.shared.selected(tab);
        this.refreshViews();
        break;
      case "TabPinned":
      case "TabUnpinned":
        if (!this.shared.mutating) {
          PinnedHome[event.type === "TabPinned" ? "remember" : "forget"](tab);
          // Pinning moves the tab, and its split view or row, everywhere.
          this.shared.syncAll();
        }
        break;
      case "TabAttrModified":
        this.onTabAttrModified(event, tab);
        break;
      case "TabMove":
        this.shared.reordered(this.win);
        break;
      case "TabSplitViewActivate":
        this.refreshViews();
        break;
      case "SplitViewCreated":
      case "SplitViewRemoved":
      case "SplitViewTabChange":
        this.shared.splitsChanged(this.win);
        break;
      case "deactivate":
        this.onDeactivate();
        break;
      case "DOMWindowClose":
        // Privileged window.close() bypasses Firefox's WindowIsClosing helper.
        // It still dispatches this cancelable event before destroying owners.
        if (event.target === this.win && !this.prepareClose()) {
          event.preventDefault();
        }
        break;
      default:
        super.handleEvent(event);
    }
  }

  onTabOpen(event, tab) {
    if (event.detail?.hedgehogTransientUI) {
      tab.setAttribute("hedgehog-transient-ui", "true");
      return;
    }
    // The new-tab command opens an unrelated tab even when Firefox
    // records the selected tab as its opener.
    const parent = event.detail?.hedgehogExplicitNewTab ? null : tab.openerTab;
    this.shared.opened(tab, parent);
    if (parent) {
      this.updateBack();
    }
    if (event.detail?.hedgehogSiteCreatedTab) {
      this.columns.opened(tab, parent).catch(error => console.error(error));
    }
  }

  onTabAttrModified(event, tab) {
    // Loading and sound indicators are not part of a tab's shared state,
    // and change several times on every page load.
    const names = event.detail?.changed;
    if (
      !names?.length ||
      !names.every(name => TRANSIENT_TAB_ATTRIBUTES.has(name))
    ) {
      this.shared.changed(tab);
    }
  }

  onActivate() {
    super.onActivate();
    if (this.win.document.hasFocus()) {
      this.shared.selected(this.win.gBrowser.selectedTab);
      this.refreshViews();
    }
  }

  // One picture of each page serves its Back column and its other windows.
  onDeactivate() {
    for (const tab of this.visibleTabs()) {
      this.columns
        .capture(tab)
        .then(image => {
          const id = this.shared.id(tab);
          if (image && id) {
            this.shared.showMirrors(id, Snapshots.share(id, image));
          } else {
            this.shared.captureForMirrors(tab);
          }
        })
        .catch(error => console.error(error));
    }
  }

  onUnload() {
    if (this.started) {
      for (const name of LAYOUT_PREFS) {
        Services.prefs.removeObserver(name, this);
      }
    }
    super.onUnload();
    this.shared.detach(this.win);
  }

  // Back past a tab's first entry returns to the tab that opened it.
  canBack(tab = this.win.gBrowser.selectedTab) {
    return super.canBack(tab) && !!this.shared.parentFor(tab);
  }

  visibleTabs() {
    return (
      this.win.gBrowser.activeSplitView?.tabs ?? [this.win.gBrowser.selectedTab]
    );
  }

  back() {
    if (this.columns.move(-1)) {
      return true;
    }
    const tab = this.win.gBrowser.selectedTab;
    const parent = this.canBack(tab) && this.shared.parentFor(tab);
    if (parent) {
      parent.documentGlobal.gBrowser.selectedTab = parent;
      parent.documentGlobal.focus();
    }
    return super.back(tab);
  }

  canForward() {
    return !!this.columns.step(1);
  }

  forward() {
    return this.columns.move(1);
  }

  beforeRemoveTab(tab) {
    if (this.internalMutation || this.shared.mutating) {
      return false;
    }
    if (this.resetPinned(tab)) {
      return true;
    }
    if (this.shared.isPrivate && !this.columns.metadata(tab)) {
      return false;
    }
    return this.shared.interceptClose(this.columns.row(tab) ?? [tab]);
  }

  resetPinned(tab) {
    const projected = this.columns.rootTab(tab);
    const owner = this.shared.liveTab(projected);
    if (projected.pinned && tab.selected && tab !== projected) {
      this.win.gBrowser.selectedTab = projected;
      this.refreshViews();
    }
    return projected.pinned && PinnedHome.reset(owner);
  }

  pinnedCloseCommand() {
    if (this.internalMutation || this.shared.mutating) {
      return false;
    }
    const browser = this.win.gBrowser;
    if (browser.multiSelectedTabsCount) {
      const hasPin = browser.selectedTabs.some(
        tab => this.columns.rootTab(tab).pinned
      );
      if (!hasPin) {
        return false;
      }
      browser.removeMultiSelectedTabs({ excludePinnedTabs: false });
      return true;
    }
    return this.resetPinned(browser.selectedTab);
  }

  beforeRemoveTabs(tabs, options) {
    if (this.internalMutation || this.shared.mutating) {
      return false;
    }
    const remaining = [];
    const handled = new Set();
    let intercepted = false;
    for (const tab of tabs) {
      const root = this.columns.rootTab(tab);
      if (handled.has(root)) {
        continue;
      }
      handled.add(root);
      if (this.beforeRemoveTab(tab)) {
        intercepted = true;
      } else {
        remaining.push(tab);
      }
    }
    if (!intercepted) {
      return false;
    }
    if (remaining.length) {
      this.internalMutation++;
      try {
        this.win.gBrowser.removeTabs(remaining, options);
      } finally {
        this.internalMutation--;
      }
    }
    return true;
  }

  prepareClose() {
    if (
      this.shared.isPrivate ||
      this.shared.shuttingDown ||
      !isOpen(this.win) ||
      !this.shared.windows.has(this.win) ||
      this.closeReady
    ) {
      return true;
    }
    if (!this.closePending) {
      GlobalShortcuts.remember(this.win);
      this.closePending = this.shared
        .closeWindow(this.win)
        .then(() => {
          if (this.shared.shuttingDown || !isOpen(this.win)) {
            return;
          }
          this.closeReady = true;
          this.win.BrowserCommands.tryToCloseWindow();
          // If beforeunload or another Firefox prompt cancelled the actual close,
          // the still-open window must participate normally again.
          if (!this.win.closed) {
            this.closeReady = false;
            this.shared.closing.delete(this.win);
            this.shared.selected(this.win.gBrowser.selectedTab);
          }
        })
        .catch(error => {
          console.error("Could not save shared tabs before closing:", error);
          if (!this.shared.shuttingDown && isOpen(this.win)) {
            Services.prompt.alert(
              this.win,
              "Firehogs could not save your tabs",
              String(error)
            );
          }
        })
        .finally(() => {
          this.closePending = null;
        });
    }
    return false;
  }
}

export function attachWindow(win) {
  if (!registered) {
    registerPaintActor();
    registerColumnsActor();
    registerPeekActor();
    registerForceClickActor();
    registerLiveText();
    runInitialSetup();
    registered = true;
  }
  return win.document.documentElement.hasAttribute("mini-window")
    ? new MiniWindowController(win)
    : new WindowController(win);
}
