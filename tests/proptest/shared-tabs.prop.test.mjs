/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createRng, smallCheck, swarmCheck, product } from "./engine.mjs";
import {
  ID_KEY,
  OWNER_KEY,
  SharedSession,
} from "../../src/hedgehog/single-browser/SharedSession.sys.mjs";
import { SharedTabService } from "../../src/hedgehog/single-browser/SharedTabs.sys.mjs";

const URLS = [
  "https://a.test/",
  "https://b.test/page",
  "https://c.test/item?x=1",
  "https://d.test/home",
];

// --- Simulated multi-window Firefox harness for real SharedTabService ---

function createSharedTabsHarness({ saved = null } = {}) {
  const counters = {
    getTabState: 0,
    setTabState: 0,
    tabsGetterCalls: 0,
    tabsRemoved: 0,
    tabsCreated: 0,
  };
  SharedSession.restore(saved && { windows: [], hedgehogTabs: saved });
  const tabStates = new WeakMap();
  const customValues = new WeakMap();

  const SessionStore = {
    promiseAllWindowsRestored: Promise.resolve(),
    isTabRestoring: () => false,
    getCustomTabValue(tab, key) {
      return customValues.get(tab)?.get(key) ?? "";
    },
    setCustomTabValue(tab, key, value) {
      let map = customValues.get(tab);
      if (!map) {
        map = new Map();
        customValues.set(tab, map);
      }
      map.set(key, String(value));
    },
    deleteCustomTabValue(tab, key) {
      customValues.get(tab)?.delete(key);
    },
    getTabState(tab) {
      counters.getTabState++;
      const base = tabStates.get(tab) ?? {
        entries: [{ url: tab.linkedBrowser.currentURI.spec, title: tab.label }],
        index: 1,
        pinned: tab.pinned,
      };
      const extData = Object.fromEntries(customValues.get(tab) ?? []);
      return JSON.stringify({ ...base, pinned: tab.pinned, extData });
    },
    setTabState(tab, state) {
      counters.setTabState++;
      const cloned = structuredClone(state);
      tabStates.set(tab, cloned);
      const entry = cloned.entries?.[(cloned.index ?? cloned.entries.length) - 1];
      if (entry?.url) {
        tab.linkedBrowser.currentURI = { spec: entry.url };
      }
      if (entry?.title) {
        tab.label = entry.title;
      }
      tab.pinned = !!cloned.pinned;
      customValues.set(tab, new Map(Object.entries(cloned.extData ?? {})));
    },
  };

  let nextKey = 1;
  function makeTab(win, url = "about:blank") {
    const attrs = new Map();
    const browser = {
      currentURI: { spec: url },
      isRemoteBrowser: true,
      remoteType: "web",
      permanentKey: { k: nextKey++ },
      browsingContext: { group: { id: 1 }, currentWindowGlobal: null },
      docShellIsActive: true,
      hasLayers: true,
      preserveLayers() {},
      parentNode: {
        querySelector() {
          return null;
        },
        appendChild() {},
      },
    };
    const tab = {
      documentGlobal: win,
      ownerDocument: win.document,
      linkedBrowser: browser,
      linkedPanel: `panel-${nextKey}`,
      label: url,
      pinned: false,
      closing: false,
      isConnected: true,
      splitview: null,
      get selected() {
        return win.gBrowser.selectedTab === this;
      },
      get index() {
        return win.gBrowser._tabs.indexOf(this);
      },
      hasAttribute: k => attrs.has(k),
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: k => attrs.delete(k),
      getAttribute: k => attrs.get(k) ?? null,
    };
    return tab;
  }

  function makeWindow(initialUrls = ["https://a.test/"], { focused = false } = {}) {
    const win = {
      closed: false,
      docShell: {},
      document: {
        hasFocus: () => focused,
        documentElement: { hasAttribute: () => false },
        createElementNS: () => ({
          classList: { add() {}, toggle() {} },
          style: {},
          addEventListener() {},
          getAttribute: () => null,
          setAttribute() {},
          decode: async () => {},
        }),
      },
      gBrowserInit: { hedgehogDefaultStartup: false },
      isBlankPageURL: u => u === "about:blank" || u === "about:newtab",
      setTimeout: fn => setTimeout(fn, 0),
      addEventListener() {},
      removeEventListener() {},
      focus() {
        focused = true;
      },
      windowUtils: { updateLayerTree() {}, syncFlushCompositor() {} },
      Hedgehog: {
        refreshViews() {},
        visibleTabs() {
          return [win.gBrowser.selectedTab].filter(Boolean);
        },
      },
    };
    const tabs = [];
    win.gBrowser = {
      _tabs: tabs,
      get tabs() {
        counters.tabsGetterCalls++;
        return tabs;
      },
      selectedTab: null,
      splitViews: [],
      addTrustedTab(url) {
        counters.tabsCreated++;
        const t = makeTab(win, url);
        tabs.push(t);
        if (!this.selectedTab) this.selectedTab = t;
        return t;
      },
      removeTab(tab) {
        counters.tabsRemoved++;
        const i = tabs.indexOf(tab);
        if (i >= 0) tabs.splice(i, 1);
        tab.isConnected = false;
        tab.closing = true;
        if (this.selectedTab === tab) {
          this.selectedTab = tabs[0] ?? null;
        }
      },
      moveTabTo(tab, { tabIndex }) {
        const i = tabs.indexOf(tab);
        if (i >= 0) {
          tabs.splice(i, 1);
          tabs.splice(tabIndex, 0, tab);
        }
      },
      pinTab(tab) {
        tab.pinned = true;
      },
      unpinTab(tab) {
        tab.pinned = false;
      },
      setIcon() {},
      getIcon: () => null,
      setTabTitle() {},
      updateCurrentBrowser() {},
      updateBrowserRemoteness(b, { remoteType }) {
        b.remoteType = remoteType;
      },
      swapBrowsers(a, b) {
        const tmp = a.linkedBrowser;
        a.linkedBrowser = b.linkedBrowser;
        b.linkedBrowser = tmp;
      },
      async runBeforeUnloadForTabs() {
        return false;
      },
      addTabSplitView() {},
    };
    for (const u of initialUrls) {
      const t = makeTab(win, u);
      tabs.push(t);
    }
    win.gBrowser.selectedTab = tabs[0] ?? null;
    win.setFocused = val => {
      focused = val;
    };
    return win;
  }

  globalThis.PathUtils = { join: (...p) => p.join("/"), profileDir: "/tmp/fh-prop" };
  globalThis.Services = {
    startup: { attemptingQuit: false },
    obs: { addObserver() {}, notifyObservers() {} },
    appShell: { hiddenDOMWindow: { URL: { createObjectURL: () => "blob:0", revokeObjectURL() {} } } },
  };
  globalThis.__geckoHarness = {
    modules: {
      "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs": { SessionStore },
      "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs": {
        TabStateFlusher: { flush: async () => {} },
      },
      "resource://gre/modules/AsyncShutdown.sys.mjs": {
        AsyncShutdown: { profileBeforeChange: { addBlocker() {} } },
      },
      "resource://gre/modules/PageThumbs.sys.mjs": {
        PageThumbs: { addExpirationFilter() {}, getThumbnailPath: k => k },
        PageThumbsStorage: { writeData: async () => {} },
      },
    },
  };

  // A window SessionStore restored from `winData`.
  function restoreWindow(winData, options) {
    const win = makeWindow(
      winData.tabs.map(tab => tab.entries[tab.index - 1].url),
      options
    );
    win.gBrowser._tabs.forEach((tab, i) => SessionStore.setTabState(tab, winData.tabs[i]));
    return win;
  }

  return { counters, makeWindow, restoreWindow, SessionStore };
}

test("shared_tabs_multiwindow_invariants_hold_under_swarm_ops", async () => {
  await swarmCheck({
    name: "shared_tabs_repinv",
    ops: ["openTab", "closeTab", "reorder", "pinToggle", "openWindow", "closeWindow"],
    trials: 35,
    minSteps: 5,
    maxSteps: 18,
    genOp(kind, rng) {
      return {
        kind,
        winSlot: rng.int(0, 2),
        tabSlot: rng.int(0, 4),
        url: rng.pick(URLS),
      };
    },
    async run(trace) {
      const { makeWindow } = createSharedTabsHarness();
      const service = new SharedTabService();
      const openWins = [];

      const attachNew = async urls => {
        const win = makeWindow(urls, { focused: false });
        const ctrl = { win, refreshViews() {}, visibleTabs: () => [win.gBrowser.selectedTab].filter(Boolean) };
        win.Hedgehog = { shared: service, ...ctrl };
        await service.attach(ctrl);
        openWins.push(win);
        return win;
      };

      await attachNew(["https://a.test/"]);

      for (const op of trace) {
        if (!openWins.length) {
          await attachNew(["about:blank"]);
        }
        const win = openWins[op.winSlot % openWins.length];
        const tabs = win.gBrowser._tabs;

        if (op.kind === "openTab") {
          const parent = tabs.length ? tabs[op.tabSlot % tabs.length] : null;
          const tab = win.gBrowser.addTrustedTab(op.url);
          service.opened(tab, parent);
        } else if (op.kind === "closeTab" && tabs.length > 1) {
          const tab = tabs[op.tabSlot % tabs.length];
          const id = service.id(tab);
          if (id) {
            await service.enqueue(() => service.closeNow(id));
          }
        } else if (op.kind === "reorder" && tabs.length > 1) {
          const tab = tabs[op.tabSlot % tabs.length];
          const dest = (op.tabSlot + 1) % tabs.length;
          win.gBrowser.moveTabTo(tab, { tabIndex: dest });
          service.reordered(win);
          await Promise.resolve();
        } else if (op.kind === "pinToggle" && tabs.length) {
          const tab = tabs[op.tabSlot % tabs.length];
          const owner = service.liveTab(tab);
          owner.pinned = !owner.pinned;
          service.changed(owner);
        } else if (op.kind === "openWindow" && openWins.length < 3) {
          await attachNew(["about:blank"]);
        } else if (op.kind === "closeWindow" && openWins.length > 1) {
          await service.closeWindow(win);
          win.closed = true;
          service.detach(win);
          openWins.splice(openWins.indexOf(win), 1);
        }

        // RepInv: every open regular window has the exact same logical IDs in order,
        // and every record has one connected live owner in some open window.
        const expectedOrder = [...service.records.keys()];
        for (const w of openWins) {
          const ids = w.gBrowser._tabs.map(t => service.id(t));
          assert.deepEqual(ids, expectedOrder, "window tab strip diverged from shared model");
        }
        for (const id of expectedOrder) {
          const owner = service.owner(id);
          assert.ok(owner && owner.isConnected, `record ${id} has no live owner`);
          assert.ok(openWins.includes(owner.documentGlobal), `owner of ${id} in closed window`);
          const { parentId } = service.records.get(id);
          if (parentId) {
            assert.ok(service.records.has(parentId), `dangling parentId ${parentId} on ${id}`);
          }
        }
      }
    },
  });
});


test("zen_sessionstore_attach_adopts_restored_tabs_without_nuking_and_recreating", async () => {
  // Restoring injects the saved tabs into every window before Firefox creates
  // them; attach() then adopts each copy exactly once.
  const saved = ["https://a.test/", "https://b.test/", "https://c.test/"].map((url, i) => ({
    entries: [{ url: "https://start.test/" }, { url, title: `Tab ${i}` }],
    index: 2,
    extData: { [ID_KEY]: `r${i}` },
    hedgehog: { parentId: i ? "r0" : null, splitViewId: null, columns: null },
  }));
  // Windows may attach in either order.
  for (const reverse of [false, true]) {
    const { counters, restoreWindow } = createSharedTabsHarness();
    const state = SharedSession.restore({
      windows: [{ tabs: [] }, { tabs: [] }],
      hedgehogTabs: saved,
    });
    const [w1, w2] = state.windows.map(winData => restoreWindow(winData));
    const service = new SharedTabService();

    counters.tabsCreated = 0;
    counters.tabsRemoved = 0;
    counters.setTabState = 0;
    for (const win of reverse ? [w2, w1] : [w1, w2]) {
      await service.attach({ win, refreshViews() {}, visibleTabs: () => [win.gBrowser.selectedTab] });
    }

    assert.equal(counters.tabsRemoved, 0, "attach() removed restored tabs");
    assert.equal(counters.tabsCreated, 0, "attach() created tabs SessionStore had restored");
    assert.equal(counters.setTabState, 0, "attach() replaced restored history");
    assert.deepEqual([...service.records.keys()], ["r0", "r1", "r2"]);
    for (const [i, tab] of w1.gBrowser._tabs.entries()) {
      assert.equal(service.owner(`r${i}`), tab, "the first window holds the pages");
      assert.equal(tab.linkedBrowser.currentURI.spec, saved[i].entries[1].url);
      assert.equal(service.id(w2.gBrowser._tabs[i]), `r${i}`, "the other window shows copies");
    }
    assert.equal(service.parentFor(w2.gBrowser._tabs[2]), w2.gBrowser._tabs[0]);
  }
  SharedSession.restore(null);
});

test("zen_session_deduplication_contract_properties", () => {
  // SessionSaver keeps one copy of each shared tab across the regular windows:
  // a copy with history beats a blank one, then the owner's copy wins. Order
  // is the windows' tab order; private and mini windows never contribute.
  const rng = createRng(0xcafe1234);
  const blank = { url: "about:blank" };
  for (let trial = 0; trial < 300; trial++) {
    SharedSession.restore(null);
    const ids = Array.from({ length: rng.int(0, 4) }, (_, i) => `t${i}`);
    const numWins = rng.int(1, 3);
    // Each tab's owner window, or none (closed by force), and whether the
    // page is blank in its owner too.
    const owner = new Map(ids.map(id => [id, rng.int(0, numWins)]));
    const empty = new Map(ids.map(id => [id, rng.bool(0.2)]));
    const windows = Array.from({ length: numWins }, (_, w) => ({
      tabs: ids.map(id => {
        const isOwner = owner.get(id) === w;
        const stale = !isOwner && rng.bool(0.3);
        const url = empty.get(id) ? blank.url : `https://${id}.test/${isOwner ? "live" : "stale"}`;
        return {
          entries: isOwner || stale ? [{ url }] : [blank],
          index: 1,
          extData: { [ID_KEY]: id, ...(isOwner && { [OWNER_KEY]: "true" }) },
        };
      }),
    }));
    windows.push({
      isPrivate: true,
      tabs: [{ entries: [{ url: "https://secret.test/" }], index: 1, extData: { [ID_KEY]: "priv", [OWNER_KEY]: "true" } }],
    });
    windows.push({
      isMiniWindow: true,
      tabs: [{ entries: [{ url: "https://mini.test/" }], index: 1, extData: { [ID_KEY]: "mini", [OWNER_KEY]: "true" } }],
    });
    // A window that has not joined the set yet.
    windows.push({ tabs: [{ entries: [{ url: "https://cli.test/" }], index: 1 }] });
    rng.next() < 0.5 && windows.reverse();

    const state = { windows };
    SharedSession.collect(state);
    assert.equal(state.hedgehogTabs, SharedSession.tabs ?? undefined);
    const out = state.hedgehogTabs ?? [];
    assert.deepEqual(out.map(tab => tab.extData[ID_KEY]), ids, "logical tab order not conserved");
    for (const tab of out) {
      const id = tab.extData[ID_KEY];
      const copies = windows.filter(w => !w.isPrivate && !w.isMiniWindow).flatMap(w => w.tabs).filter(t => t.extData?.[ID_KEY] === id);
      const real = copies.filter(t => t.entries[0].url !== "about:blank");
      if (real.length) {
        assert.notEqual(tab.entries[0].url, "about:blank", `a blank copy beat history for ${id}`);
      }
      if (real.some(t => t.extData[OWNER_KEY]) || (!real.length && owner.get(id) < numWins)) {
        assert.ok(tab.extData[OWNER_KEY], `a mirror beat the owner of ${id}`);
      }
    }

    // A window of copies that never loaded keeps them, so Firefox keeps it.
    const unloaded = { tabs: [{ entries: [], extData: { [ID_KEY]: "unloaded" } }] };
    SharedSession.collect({ windows: [unloaded] });
    assert.equal(unloaded.tabs[0].entries.length, 1, "an unloaded copy would drop its window");

    // Windows without shared tabs keep the last list, even an empty one.
    const before = SharedSession.tabs;
    SharedSession.collect({ windows: [{ tabs: [{ entries: [blank], index: 1 }] }] });
    assert.equal(SharedSession.tabs, before);
  }

  // Nothing saved leaves Firefox's own tabs; an empty saved set is real state.
  const firefoxTabs = [{ entries: [{ url: "https://kept.test/" }], index: 1 }];
  const restored = SharedSession.restore({ windows: [{ tabs: firefoxTabs }] });
  assert.equal(restored.windows[0].tabs, firefoxTabs);
  assert.equal(SharedSession.tabs, null);
  const empty = SharedSession.restore({ windows: [{ tabs: firefoxTabs }], hedgehogTabs: [] });
  assert.deepEqual(empty.windows[0].tabs, []);
  assert.deepEqual(SharedSession.tabs, []);
  // With no regular window left, one is made to hold the tabs.
  const page = { entries: [{ url: "https://p.test/" }], index: 1, extData: { [ID_KEY]: "p" } };
  const reopened = SharedSession.restore({ windows: [{ isPrivate: true, tabs: [] }], hedgehogTabs: [page] });
  assert.equal(reopened.windows.length, 2);
  assert.equal(reopened.windows[1].tabs[0].extData[OWNER_KEY], "true");
  SharedSession.restore(null);
});
