/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  ID_KEY,
  OWNER_KEY,
  SharedSession,
} from "resource:///modules/hedgehog/SharedSession.sys.mjs";
import {
  Snapshots,
  displaySnapshot,
  presentSnapshots,
} from "resource:///modules/hedgehog/Snapshots.sys.mjs";
import { ExtensionTabs } from "resource:///modules/hedgehog/ExtensionTabs.sys.mjs";
import { pageActor } from "resource:///modules/hedgehog/PageActors.sys.mjs";
import {
  PinnedHome,
  setTabValue,
} from "resource:///modules/hedgehog/PinnedHome.sys.mjs";

import { SessionStore } from "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs";
import { TabStateFlusher } from "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs";
import { AsyncShutdown } from "resource://gre/modules/AsyncShutdown.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
// The shared tab a new window starts on.
const tabsToSelect = new WeakMap();
// How long a window may take to picture a page before giving it up.
const CAPTURE_LIMIT_MS = 1000;

// Removes a tab without prompts, animation or closing its window. Only a tab
// whose page should reach session history (the closed-tabs list) keeps it.
// Tabs closed together are restored together by one Undo Close Tab.
function removeQuietly(tab, { keepHistory = false, together = false } = {}) {
  tab.documentGlobal.gBrowser.removeTab(tab, {
    skipPermitUnload: true,
    skipSessionStore: !keepHistory,
    inMultiselection: together,
    closeWindowWithLastTab: false,
    animate: false,
  });
}

// Whether a window is still open and can hold a page.
export function isOpen(win) {
  return !win.closed && !!win.docShell;
}

// A split view's footer listens to its page's browsing context, which a handoff
// moves to the other window. Remove footers before the swap; Firefox makes new
// ones for the active split view's panes when they are shown again.
function removeSplitFooters(tabs) {
  for (const tab of tabs) {
    browserStack(tab)?.querySelector("address-footer")?.remove();
  }
}

function browserStack(tab) {
  return tab.linkedPanel ? tab.linkedBrowser.parentNode : null;
}

function showSplitFooters(tabs) {
  for (const tab of tabs) {
    const gBrowser = tab.documentGlobal.gBrowser;
    if (tab.splitview && gBrowser.activeSplitView === tab.splitview) {
      gBrowser.showSplitViewPanels(tab.splitview.tabs);
    }
  }
}

// Drops a logical tab's images: its own and those keyed `${id}:…`.
function forgetImages(id) {
  Snapshots.forget(id);
  Snapshots.forgetPrefix(`${id}:`);
}

// Empties a copy of a shared tab whose page another window holds.
function blank(tab) {
  SessionStore.setTabState(tab, {
    entries: [{ url: "about:blank" }],
    index: 1,
    pinned: tab.pinned,
    userContextId: tab.userContextId ?? 0,
  });
}

/**
 * One tab set shared by every regular window. Each private window has its own.
 */
export class SharedTabService {
  constructor({ privateWindow = false } = {}) {
    this.isPrivate = privateWindow;
    // Shared tabs in order: { id, parentId, splitViewId, columns }.
    this.records = new Map();
    this.windows = new Map();
    this.owners = new Map();
    this.identities = new WeakMap();
    this.mutating = 0;
    this.queue = Promise.resolve();
    this.started = false;
    this.closing = new WeakSet();
    this.splitChanges = new WeakSet();
    this.paintListeners = new WeakMap();
    // Tabs covered by a picture until their document paints and `ready` holds.
    this.covers = new WeakMap();
    // A private window's service ends with its window.
    this.ended = false;
  }

  get shuttingDown() {
    return this.ended || Services.startup.attemptingQuit;
  }

  id(tab) {
    return this.identities.get(tab) ?? null;
  }

  owner(id) {
    return this.owners.get(id) ?? null;
  }

  // The tab holding this tab's live document, or the tab itself.
  liveTab(tab) {
    return this.owner(this.id(tab)) || tab;
  }

  isOwner(tab) {
    const id = this.id(tab);
    return !!id && this.owner(id) === tab;
  }

  // Whether `tab` is in an open window that can still hold a page.
  isLive(tab) {
    return !!tab?.isConnected && isOpen(tab.documentGlobal);
  }

  // What Firefox's saved state of a tab needs to bring back its place.
  tabData(tab) {
    const record = this.records.get(this.id(tab));
    return record && { hedgehog: { ...record } };
  }

  // Drops a record from the set.
  forget(id) {
    const { splitViewId, columns } = this.records.get(id);
    this.records.delete(id);
    // A split of two is gone with either tab; a column row keeps the rest.
    for (const record of this.records.values()) {
      if (record.parentId === id) {
        record.parentId = null;
      }
      if (!columns && splitViewId && record.splitViewId === splitViewId) {
        record.splitViewId = null;
      }
    }
    this.owners.delete(id);
    forgetImages(id);
  }

  // Firefox replaces a window's last closed tab with a New Tab. With no shared
  // tabs left, the first one is shared like any other, and replaces the rest.
  shareNewTab() {
    if (this.records.size) {
      return;
    }
    const newTabs = [...this.windows.keys()]
      .filter(win => !win.closed && !this.closing.has(win))
      .flatMap(win =>
        [...win.gBrowser.tabs].filter(
          tab => !this.id(tab) && !tab.hasAttribute("hedgehog-transient-ui")
        )
      );
    if (newTabs.length) {
      this.register(newTabs[0]);
      // Copies first, so the other New Tabs are never a window's last tab.
      this.syncAll();
      this.transaction(() => newTabs.slice(1).forEach(tab => removeQuietly(tab)));
    }
  }

  transaction(callback) {
    this.mutating++;
    try {
      return callback();
    } finally {
      this.mutating--;
    }
  }

  enqueue(operation) {
    const result = this.queue.then(operation);
    this.queue = result.catch(error =>
      console.error("Firehogs shared tabs:", error)
    );
    return result;
  }

  // Screenshots of the saved tabs' pages outlive the session.
  start() {
    if (this.started || this.isPrivate) {
      return;
    }
    this.started = true;
    Snapshots.configurePersistence(
      key => this.records.has(key.split(":")[0]),
      () =>
        (SharedSession.tabs ?? []).flatMap(({ entries, extData }) => [
          extData[ID_KEY],
          ...entries.map(entry => `${extData[ID_KEY]}:${entry.navigationKey}`),
        ])
    );
    AsyncShutdown.profileBeforeChange.addBlocker(
      "Firehogs screenshot cache",
      () => Snapshots.flush()
    );
  }

  async attach(controller) {
    const win = controller.win;
    this.start();
    await SessionStore.promiseAllWindowsRestored;
    if (win.closed) {
      return;
    }
    await this.enqueue(async () => {
      const first = !this.windows.size;
      this.windows.set(win, controller);
      // The first window starts from the saved tabs, or from its own when
      // nothing was saved.
      const saved = first && !this.isPrivate ? SharedSession.tabs : null;
      if (saved) {
        this.records = new Map(
          saved.map(({ extData, hedgehog }) => [
            extData[ID_KEY],
            { ...hedgehog, id: extData[ID_KEY] },
          ])
        );
      }
      const fresh = first && !saved && !this.records.size;
      this.transaction(() => {
        // SessionStore restored this window's copies of the saved tabs.
        const local = new Map();
        const unknown = [];
        for (const tab of win.gBrowser.tabs) {
          const id = SessionStore.getCustomTabValue(tab, ID_KEY);
          if (tab.hasAttribute("hedgehog-transient-ui")) {
            continue;
          } else if (!this.records.has(id) || local.has(id)) {
            unknown.push(tab);
            continue;
          }
          local.set(id, tab);
          if (!SessionStore.getCustomTabValue(tab, OWNER_KEY)) {
            this.bind(tab, id);
          } else if (!this.owner(id)) {
            this.setOwner(id, tab);
          } else {
            // Another window already holds this page.
            blank(tab);
            this.bind(tab, id);
          }
        }
        // A window SessionStore did not restore takes the pages nothing holds.
        for (const id of this.records.keys()) {
          if (local.has(id)) {
            continue;
          }
          const state = this.owner(id) ? null : SharedSession.state(id);
          const tab = this.createMirror(win, id, state?.userContextId);
          if (state) {
            SessionStore.setTabState(tab, structuredClone(state));
            this.setOwner(id, tab);
          }
        }
        // Keep Firefox's own tabs when nothing was saved, and URL arguments.
        for (const tab of unknown) {
          const url = tab.linkedBrowser.currentURI?.spec;
          if (
            fresh ||
            (!SessionStore.getCustomTabValue(tab, ID_KEY) &&
              !win.isBlankPageURL(url) &&
              url !== "about:welcome" &&
              !win.gBrowserInit.hedgehogDefaultStartup)
          ) {
            this.register(tab);
          } else if (this.records.size) {
            removeQuietly(tab);
          }
        }
      });
      this.shareNewTab();
      this.syncAll();
      const detached = this.localTab(win, tabsToSelect.get(win));
      tabsToSelect.delete(win);
      if (detached) {
        win.gBrowser.selectedTab = detached;
      }
      if (win.document.hasFocus()) {
        await this.claimNow(win.gBrowser.selectedTab);
      }
    });
  }

  register(tab, parent = null) {
    if (this.id(tab)) {
      return;
    }
    PinnedHome.home(tab);
    const id = crypto.randomUUID();
    const parentId = this.id(parent);
    this.records.set(id, { id, parentId, splitViewId: null, columns: null });
    this.setOwner(id, tab);
    // Keep the tab where Firefox opened it, such as an undone close's old place.
    this.reordered(tab.documentGlobal);
  }

  bind(tab, id) {
    this.identities.set(tab, id);
    setTabValue(tab, ID_KEY, id);
  }

  localTab(win, id) {
    return [...win.gBrowser.tabs].find(tab => this.id(tab) === id) ?? null;
  }

  createMirror(win, id, userContextId) {
    const owner = this.owner(id);
    const tab = win.gBrowser.addTrustedTab("about:blank", {
      skipLoad: true,
      skipAnimation: true,
      inBackground: true,
      userContextId: userContextId ?? owner?.userContextId ?? 0,
      forceNotRemote: owner ? !owner.linkedBrowser.isRemoteBrowser : false,
      preferredRemoteType: owner?.linkedBrowser.remoteType,
      initialBrowsingContextGroupId:
        owner && !owner.hasAttribute("pending")
          ? owner.linkedBrowser.browsingContext?.group.id
          : undefined,
    });
    this.bind(tab, id);
    return tab;
  }

  // A copy shows its owner's label, icon and pin, and a picture of its page.
  decorate(tab, owner = this.owner(this.id(tab))) {
    if (!owner || owner === tab) {
      return;
    }
    const win = tab.documentGlobal;
    tab.label = owner.label;
    const icon = owner.documentGlobal.gBrowser.getIcon(owner);
    win.gBrowser.setIcon(tab, icon || "");
    if (owner.pinned !== tab.pinned) {
      owner.pinned ? win.gBrowser.pinTab(tab) : win.gBrowser.unpinTab(tab);
    }
    const home = owner.pinned && PinnedHome.get(owner);
    if (home) {
      PinnedHome.set(tab, home);
    }
    if (tab.selected || win.Hedgehog?.visibleTabs().includes(tab)) {
      const id = this.id(tab);
      Snapshots.restore(id)
        .then(image => {
          if (image && tab.isConnected && !this.isOwner(tab)) {
            this.showSnapshot(tab, image);
          }
        })
        .catch(error => console.error("Mirror image unavailable:", error));
    }
  }

  syncAll() {
    this.transaction(() => {
      for (const win of this.windows.keys()) {
        if (win.closed || this.closing.has(win)) {
          continue;
        }
        const local = new Map(
          [...win.gBrowser.tabs].map(tab => [this.id(tab), tab])
        );
        for (const id of this.records.keys()) {
          if (!local.has(id)) {
            local.set(id, this.createMirror(win, id));
          }
          this.decorate(local.get(id));
        }
        [...this.records.keys()].forEach((id, tabIndex) => {
          const tab = local.get(id);
          if (tab.index !== tabIndex) {
            win.gBrowser.moveTabTo(tab, { tabIndex });
          }
        });
        this.syncSplits(win, local);
      }
    });
    for (const controller of this.windows.values()) {
      controller.refreshViews();
    }
  }

  // Firefox's split view wrappers belong to one window. The shared model keeps
  // each one's tabs and options; each window shows them as wrappers.
  syncSplits(win, local) {
    // That window's own split change is read before the model is applied to it.
    if (this.splitChanges.has(win)) {
      return;
    }
    // Records are in tab order, so each row's tabs are too.
    const rows = Map.groupBy(
      [...this.records.values()].filter(record => record.splitViewId),
      record => record.splitViewId
    );
    const signature = (id, columns, tabs) =>
      `${id}:${columns}:${tabs.map(tab => this.id(tab))}`;
    const wanted = new Map();
    for (const [id, records] of rows) {
      const columns = !!records[0].columns;
      const tabs = records.map(record => local.get(record.id));
      if (tabs.every(Boolean) && (columns || tabs.length === 2)) {
        wanted.set(signature(id, columns, tabs), { id, columns, tabs });
      }
    }
    for (const wrapper of win.gBrowser.splitViews) {
      const { splitViewId, columns, tabs } = wrapper;
      if (!wanted.delete(signature(splitViewId, columns, tabs))) {
        wrapper.unsplitTabs();
      }
    }
    for (const { id, columns, tabs } of wanted.values()) {
      win.gBrowser.addTabSplitView(tabs, {
        id,
        insertBefore: tabs[0],
        columns,
      });
    }
  }

  // A split made or undone in a window becomes the shared pairing. Moving a
  // split view briefly disconnects it, so read the window once that settles.
  splitsChanged(win) {
    if (this.mutating || !this.windows.has(win) || this.splitChanges.has(win)) {
      return;
    }
    this.splitChanges.add(win);
    Promise.resolve().then(() => {
      this.splitChanges.delete(win);
      if (this.shuttingDown || win.closed || !this.windows.has(win)) {
        return;
      }
      const splits = new Map();
      for (const wrapper of win.gBrowser.splitViews) {
        const ids = wrapper.tabs.map(tab => this.id(tab));
        if (ids.every(Boolean)) {
          ids.forEach(id => splits.set(id, wrapper));
        }
      }
      let changed = false;
      for (const record of this.records.values()) {
        const wrapper = splits.get(record.id);
        const splitViewId = wrapper?.splitViewId ?? null;
        // A tab keeps its row data only while it is in a row.
        const columns = wrapper?.columns ? (record.columns ?? {}) : null;
        if (
          record.splitViewId !== splitViewId ||
          !!record.columns !== !!columns
        ) {
          Object.assign(record, { splitViewId, columns });
          changed = true;
        }
      }
      if (changed) {
        this.syncAll();
      }
    });
  }

  opened(tab, parent) {
    if (this.mutating || !this.windows.has(tab.documentGlobal)) {
      return;
    }
    this.register(tab, parent);
    this.syncAll();
  }

  closed(tab) {
    if (!this.isPrivate || this.mutating) {
      return;
    }
    const id = this.id(tab);
    if (!this.records.has(id)) {
      return;
    }
    this.forget(id);
    tab.documentGlobal.Hedgehog?.refreshViews();
  }

  // A shared tab moved to a new window is shown there by its copy in that
  // window, unless it moves into a mini window and leaves the set.
  tabToAdopt(win, tab) {
    const id = this.id(tab);
    if (!id || tab.hasAttribute("mini-window")) {
      return tab;
    }
    this.selectInNewWindow(win, tab);
    // Firefox fades out the moved tab's source; this keeps it visible.
    tab.setAttribute("fadein", "true");
    return null;
  }

  selectInNewWindow(win, tab) {
    const id = this.id(tab);
    if (id) {
      tabsToSelect.set(win, id);
    }
  }

  // A tab moved into Firefox's mini window takes its page out of the set.
  left(tab) {
    const id = this.id(tab);
    if (!this.records.has(id)) {
      return;
    }
    this.transaction(() => {
      for (const win of this.windows.keys()) {
        const local = this.localTab(win, id);
        if (local && local !== tab && !local.closing) {
          removeQuietly(local);
        }
      }
      this.forget(id);
    });
    tab.documentGlobal.Hedgehog?.refreshViews();
  }

  selected(tab) {
    if (
      this.mutating ||
      !this.windows.has(tab.documentGlobal) ||
      !tab.documentGlobal.document.hasFocus()
    ) {
      return;
    }
    const id = this.id(tab);
    if (id) {
      this.claim(tab).catch(error => console.error(error));
    }
  }

  parentFor(tab) {
    const record = this.records.get(this.id(tab));
    if (!record?.parentId) {
      return null;
    }
    return (
      this.localTab(tab.documentGlobal, record.parentId) ||
      this.owner(record.parentId)
    );
  }

  // Records `tab` as the owner of `id`, and the previous owner as a mirror.
  setOwner(id, tab, previous = null) {
    this.owners.set(id, tab);
    this.bind(tab, id);
    setTabValue(tab, OWNER_KEY, "true");
    if (previous) {
      this.bind(previous, id);
      SessionStore.deleteCustomTabValue(previous, OWNER_KEY);
      this.decorate(previous, tab);
    }
  }

  claim(tab) {
    return this.enqueue(() => this.claimNow(tab));
  }

  async claimNow(tab, { allowBackground = false } = {}) {
    const id = this.id(tab);
    if (
      this.shuttingDown ||
      !id ||
      !this.isLive(tab) ||
      this.closing.has(tab.documentGlobal)
    ) {
      return;
    }
    const wanted = () =>
      !this.shuttingDown &&
      (allowBackground ||
        (tab.documentGlobal.document.hasFocus() &&
          (tab.selected ||
            tab.documentGlobal.Hedgehog?.visibleTabs().includes(tab))));
    if (!wanted()) {
      return;
    }
    const old = this.owner(id);
    if (old === tab) {
      if (!this.covers.has(tab)) {
        this.hideSnapshot(tab);
      }
      return;
    }
    // SessionStore restores a blank copy when it is shown. Let it finish, or
    // it could replace the page moved here.
    if (SessionStore.isTabRestoring(tab)) {
      await new Promise(resolve => {
        tab.addEventListener("SSTabRestored", resolve, { once: true });
        tab.addEventListener("TabClose", resolve, { once: true });
        tab.documentGlobal.addEventListener("unload", resolve, { once: true });
      });
      if (!wanted() || this.owner(id) !== old) {
        return;
      }
    }
    const oldOpen = this.isLive(old);
    // A copy SessionStore has yet to restore takes the page's saved state.
    if (!oldOpen || old.hasAttribute("pending") || tab.hasAttribute("pending")) {
      await this.claimFromState(tab, id, old, oldOpen, wanted);
      return;
    }
    await this.claimLiveDocument(tab, id, old, wanted);
  }

  async claimFromState(tab, id, old, oldOpen, wanted) {
    // No live document to move, or no restored copy to move it into: the
    // owner or this copy is unloaded, or a forced window destruction removed
    // the owner. Load the saved state here instead; inserting an unloaded
    // source browser would reload it there. Without an owner, the last save
    // is authoritative.
    if (oldOpen && !old.hasAttribute("pending")) {
      await TabStateFlusher.flush(old.linkedBrowser);
    }
    const state = oldOpen
      ? JSON.parse(SessionStore.getTabState(old))
      : SharedSession.state(id);
    if (!state) {
      return;
    }
    const image = await Snapshots.restore(id);
    const current = () =>
      tab.isConnected && (!oldOpen || old.isConnected) && wanted();
    if (!current()) {
      return;
    }
    const previousGlobal =
      tab.linkedBrowser.browsingContext?.currentWindowGlobal?.innerWindowId;
    const destinationImage = this.covers.get(tab)?.image || image;
    if (destinationImage) {
      await this.showSnapshot(tab, destinationImage, { placeholder: false });
    }
    if (!current()) {
      return;
    }
    if (destinationImage) {
      this.covers.getOrInsert(tab, {
        image: destinationImage,
        ready: browser =>
          !tab.hasAttribute("busy") &&
          browser.browsingContext?.currentWindowGlobal?.innerWindowId !==
            previousGlobal,
      });
    }
    this.transaction(() => {
      if (oldOpen) {
        blank(old);
      }
      SessionStore.setTabState(tab, structuredClone(state));
      this.setOwner(id, tab, oldOpen ? old : null);
    });
    if (oldOpen) {
      ExtensionTabs.ownerChanged(tab, old);
      if (image) {
        this.showSnapshot(old, image);
      }
    }
    if (destinationImage) {
      this.waitForPaint(tab);
    }
  }

  async claimLiveDocument(tab, id, old, wanted) {
    const current = () => tab.isConnected && old.isConnected && wanted();
    // Picture the page before moving it, for the window it leaves. A window
    // that cannot paint (hidden, on another Space, stalled) must not keep the
    // page from the focused one: past the limit, or on failure, its last
    // picture or none stands in.
    const image =
      (await Promise.race([
        Snapshots.capture(id, old.linkedBrowser, { fresh: true }),
        new Promise(resolve =>
          tab.documentGlobal.setTimeout(resolve, CAPTURE_LIMIT_MS)
        ),
      ]).catch(() => null)) ?? Snapshots.get(id);
    if (!current()) {
      return;
    }
    await TabStateFlusher.flush(old.linkedBrowser);
    if (!current()) {
      return;
    }
    await this.showSnapshot(old, image, { placeholder: true });
    await this.showSnapshot(tab, this.covers.get(tab)?.image || image, {
      placeholder: false,
    });
    if (!current()) {
      return;
    }
    presentSnapshots(old.documentGlobal, tab.documentGlobal);
    this.covers.getOrInsert(tab, { image, ready: () => true });
    this.transaction(() => {
      const browser = tab.linkedBrowser;
      if (browser.remoteType !== old.linkedBrowser.remoteType) {
        tab.documentGlobal.gBrowser.updateBrowserRemoteness(browser, {
          remoteType: old.linkedBrowser.remoteType,
        });
      }
      removeSplitFooters([tab, old]);
      tab.documentGlobal.gBrowser.swapBrowsers(tab, old);
      this.setOwner(id, tab, old);
      tab.documentGlobal.gBrowser.setTabTitle(tab);
      tab.documentGlobal.gBrowser.updateCurrentBrowser(true);
    });
    showSplitFooters([tab, old]);
    ExtensionTabs.ownerChanged(tab, old);
    // Showing the page can activate its split view, whose other side then
    // needs its page here too.
    tab.documentGlobal.Hedgehog?.refreshViews();
    // Keep the snapshot until the moved document actually paints. A timer would
    // create blank flashes when the destination window was previously occluded.
    const browser = tab.linkedBrowser;
    this.waitForPaint(tab);
    browser.docShellIsActive = true;
    browser.preserveLayers(true);
    this.showMirrors(id, image);
  }

  // Covers `tab` with `image` until its document paints and `ready(browser)`
  // holds. A claim meanwhile keeps the cover.
  cover(tab, image, { prepared, ready }) {
    this.covers.set(tab, { image, ready });
    this.waitForPaint(tab);
    return this.showSnapshot(tab, image, { placeholder: false, prepared });
  }

  uncover(tab) {
    this.covers.delete(tab);
    if (this.isOwner(tab)) {
      this.hideSnapshot(tab);
    }
  }

  waitForPaint(tab) {
    const win = tab.documentGlobal;
    const previous = this.paintListeners.get(tab);
    if (previous) {
      win.removeEventListener("MozAfterPaint", previous);
    }
    let verifying = false;
    const painted = async () => {
      if (verifying) {
        return;
      }
      const browser = tab.linkedBrowser;
      if (!tab.isConnected) {
        // A closed tab never paints again; stop listening to the window.
        if (this.paintListeners.get(tab) === painted) {
          this.paintListeners.delete(tab);
        }
        win.removeEventListener("MozAfterPaint", painted);
        return;
      }
      const cover = this.covers.get(tab);
      const ready = () =>
        this.paintListeners.get(tab) === painted &&
        this.covers.get(tab) === cover &&
        this.isOwner(tab) &&
        browser.isConnected &&
        !tab.hasAttribute("pending") &&
        cover.ready(browser);
      if (!cover || !ready() || !browser.hasLayers) {
        return;
      }
      const global = browser.browsingContext?.currentWindowGlobal;
      verifying = true;
      try {
        // Document readiness must come from the content process. Retain the
        // decoded cover through its first destination composite as well.
        await pageActor(global, "HedgehogPaint")?.sendQuery("PaintReady");
        if (!isOpen(win)) {
          return;
        }
        await new Promise(resolve =>
          win.requestAnimationFrame(() => win.requestAnimationFrame(resolve))
        );
        if (!isOpen(win)) {
          return;
        }
        // A moved document can have painted in its previous window. Flush
        // the destination's scene build and presentation before uncovering it.
        presentSnapshots(win);
      } catch {
        return;
      } finally {
        verifying = false;
      }
      if (
        !ready() ||
        browser.browsingContext?.currentWindowGlobal !== global ||
        !browser.hasLayers ||
        (browser.isRemoteBrowser &&
          !browser.frameLoader?.remoteTab?.hasPresented) ||
        tab.hasAttribute("busy")
      ) {
        return;
      }
      this.covers.delete(tab);
      this.hideSnapshot(tab);
      this.paintListeners.delete(tab);
      win.removeEventListener("MozAfterPaint", painted);
    };
    this.paintListeners.set(tab, painted);
    win.addEventListener("MozAfterPaint", painted);
  }

  showSnapshot(
    tab,
    image = Snapshots.get(this.id(tab)),
    { placeholder = !this.isOwner(tab), prepared = null } = {}
  ) {
    const stack = browserStack(tab);
    if (!image || !stack) {
      return undefined;
    }
    const previous = stack.querySelector(":scope > .hedgehog-snapshot");
    let view = prepared || previous;
    if (!view || view !== previous) {
      view ||= tab.ownerDocument.createElementNS(HTML, "img");
      view.classList.add("hedgehog-snapshot");
      view.alt = "Page active in another window";
      view.draggable = false;
      previous ? previous.replaceWith(view) : stack.appendChild(view);
      view.addEventListener("click", () => {
        tab.documentGlobal.focus();
        this.claim(tab).catch(error => console.error(error));
      });
    }
    view.style.aspectRatio = `${image.width} / ${image.height}`;
    return displaySnapshot(view, image, { placeholder });
  }

  hideSnapshot(tab) {
    browserStack(tab)?.querySelector(".hedgehog-snapshot")?.remove();
  }

  // Closes `tabs` together everywhere.
  interceptClose(tabs) {
    const ids = tabs.map(tab => this.id(tab));
    if (this.mutating || !ids.every(Boolean)) {
      return false;
    }
    this.enqueue(() => this.closeNow(...ids)).catch(error =>
      console.error(error)
    );
    return true;
  }

  async waitForWindowDialogs(ids) {
    let waited = false;
    for (;;) {
      const blocked = [...this.windows.keys()].filter(
        win =>
          !win.closed &&
          win.document.documentElement.hasAttribute("window-modal-open") &&
          ids.some(
            id =>
              this.localTab(win, id) || this.owner(id)?.documentGlobal === win
          )
      );
      if (!blocked.length) {
        return waited;
      }
      waited = true;
      await Promise.all(
        blocked.map(
          win =>
            new Promise(resolve => {
              const root = win.document.documentElement;
              const finish = () => {
                observer.disconnect();
                win.removeEventListener("unload", finish);
                resolve();
              };
              const check = () => {
                if (win.closed || !root.hasAttribute("window-modal-open")) {
                  finish();
                }
              };
              const observer = new win.MutationObserver(check);
              observer.observe(root, {
                attributes: true,
                attributeFilter: ["window-modal-open"],
              });
              win.addEventListener("unload", finish, { once: true });
              check();
            })
        )
      );
    }
  }

  flushOwners(ids) {
    return Promise.all(
      ids.map(member => {
        const tab = this.owner(member);
        return this.isLive(tab) && !tab.hasAttribute("pending")
          ? TabStateFlusher.flush(tab.linkedBrowser)
          : undefined;
      })
    );
  }

  async closeNow(...ids) {
    const known = () => ids.every(id => this.records.has(id));
    if (!known()) {
      return;
    }
    // Firefox runs permitUnload on the one live document. A cancellation never
    // erases the canonical record or the other windows' mirrors.
    const owners = ids.map(id => this.owner(id));
    if (!owners.every(tab => tab?.isConnected)) {
      return;
    }
    for (const [gBrowser, tabs] of Map.groupBy(
      owners,
      tab => tab.documentGlobal.gBrowser
    )) {
      if (await gBrowser.runBeforeUnloadForTabs(tabs)) {
        return;
      }
    }
    // Only the live owner enters Firefox's native closed-tab history. Flush its
    // latest input/scroll first; empty mirrors must never create undo entries.
    await this.flushOwners(ids);
    // The async checks above let a Quit or other window dialog open. Firefox
    // refuses tab selection during that dialog: removing its selected tab
    // would strand both the tabbrowser and async switcher on a destroyed
    // browser. Wait without mutating the tab set, then flush again because
    // the page may have changed while the user considered the prompt.
    while (await this.waitForWindowDialogs(ids)) {
      await this.flushOwners(ids);
    }
    if (!known()) {
      return;
    }
    this.transaction(() => {
      for (const member of ids) {
        const owner = this.owner(member);
        for (const win of this.windows.keys()) {
          const local = this.localTab(win, member);
          if (local) {
            removeQuietly(local, {
              keepHistory: local === owner,
              together: ids.length > 1,
            });
          }
        }
        this.forget(member);
      }
    });
    this.shareNewTab();
    this.syncAll();
  }

  // A page's label, icon or pin changed: show it in its other windows.
  changed(tab) {
    if (this.mutating || !this.isOwner(tab)) {
      return;
    }
    PinnedHome.home(tab);
    this.transaction(() => {
      for (const win of this.windows.keys()) {
        const mirror =
          win !== tab.documentGlobal &&
          !win.closed &&
          this.localTab(win, this.id(tab));
        if (mirror) {
          this.decorate(mirror, tab);
        }
      }
    });
  }

  reordered(win) {
    if (this.mutating || !this.windows.has(win)) {
      return;
    }
    const ids = [...win.gBrowser.tabs].map(tab => this.id(tab)).filter(Boolean);
    if (ids.length === this.records.size) {
      // Moving one tab of a split or row, as pinning does, moves them all.
      const rows = Map.groupBy(
        this.records.values(),
        record => record.splitViewId ?? record.id
      );
      this.records = new Map(
        ids.flatMap(id => {
          const record = this.records.get(id);
          const row = rows.get(record.splitViewId ?? record.id);
          return row.splice(0).map(member => [member.id, member]);
        })
      );
      // Native pin/unpin moves the tab before dispatching TabPinned/Unpinned.
      // Decorating during that intermediate TabMove would restore the old pin
      // state and undo an explicit unpin before its status event can run.
      Promise.resolve().then(() => {
        if (!this.shuttingDown && this.windows.has(win) && !win.closed) {
          this.syncAll();
        }
      });
    }
  }

  // Other windows show a live tab as one picture, taken when its window
  // loses focus or the tab moves.
  captureForMirrors(tab) {
    const id = this.id(tab);
    if (!this.shuttingDown && id && this.isOwner(tab) && this.isLive(tab)) {
      Snapshots.capture(id, tab.linkedBrowser)
        .then(image => this.showMirrors(id, image))
        .catch(() => {});
    }
  }

  showMirrors(id, image) {
    for (const win of this.windows.keys()) {
      const mirror = this.localTab(win, id);
      if (mirror && mirror !== this.owner(id)) {
        this.showSnapshot(mirror, image);
      }
    }
  }

  // Before a window closes, its pages move to another window.
  async closeWindow(win) {
    await this.enqueue(async () => {
      this.closing.add(win);
      const other = [...this.windows.keys()].find(
        candidate =>
          candidate !== win && !candidate.closed && !this.closing.has(candidate)
      );
      if (other) {
        for (const [id, tab] of [...this.owners]) {
          if (tab.documentGlobal === win) {
            const target = this.localTab(other, id);
            // claimNow refuses destinations that are closing, but the source
            // may be closing: transferring it is exactly why this path exists.
            await this.claimNow(target, { allowBackground: true });
            if (this.owner(id) !== target) {
              this.closing.delete(win);
              throw new Error(
                "Could not transfer a live tab before closing its window"
              );
            }
          }
        }
      }
    });
  }

  detach(win) {
    this.windows.delete(win);
    for (const [id, tab] of this.owners) {
      if (tab.documentGlobal === win) {
        this.owners.delete(id);
      }
    }
    if (this.isPrivate) {
      this.ended = true;
      for (const id of this.records.keys()) {
        forgetImages(id);
      }
      this.records.clear();
    }
    // Closing a window never closes its tabs: the last regular window's tabs
    // stay saved for the next one.
  }
}

export const SharedTabs = new SharedTabService();
