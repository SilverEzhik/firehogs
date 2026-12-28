/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { MiniWindows } from "../../src/hedgehog/mini-window/MiniWindows.sys.mjs";
import { MiniWindow } from "moz-src:///browser/components/miniwindow/MiniWindow.sys.mjs";
import { attachWindow } from "../../src/hedgehog/common/WindowController.sys.mjs";

function createMiniHarness({ avoidPosition = null } = {}) {
  const observers = new Map();
  const openedWindows = [];
  const nativeCalls = [];
  const mainThreadQueue = [];
  const prefObservers = [];

  const addObs = (obs, topic) => {
    let set = observers.get(topic);
    if (!set) {
      set = new Set();
      observers.set(topic, set);
    }
    set.add(obs);
  };
  const removeObs = (obs, topic) => {
    observers.get(topic)?.delete(obs);
  };
  const notifyObs = (subject, topic, data = null) => {
    for (const obs of [...(observers.get(topic) ?? [])]) {
      if (typeof obs === "function") obs(subject, topic, data);
      else obs.observe(subject, topic, data);
    }
  };

  function makeElement(tag = "box") {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: tag,
      id: "",
      className: "",
      hidden: false,
      style: { setProperty() {}, removeProperty() {} },
      children,
      parentNode: null,
      hasAttribute: k => attrs.has(k),
      getAttribute: k => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: k => attrs.delete(k),
      toggleAttribute: (k, force) => {
        const next = force === undefined ? !attrs.has(k) : !!force;
        next ? attrs.set(k, "") : attrs.delete(k);
        return next;
      },
      addEventListener(type, fn, opts) {
        let list = listeners.get(type);
        if (!list) {
          list = [];
          listeners.set(type, list);
        }
        list.push({ fn, opts });
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (list) {
          const i = list.findIndex(x => x.fn === fn);
          if (i >= 0) list.splice(i, 1);
        }
      },
      dispatch(type, event = {}) {
        for (const entry of [...(listeners.get(type) ?? [])]) {
          if (typeof entry.fn === "function") entry.fn(event);
          else entry.fn.handleEvent?.(event);
        }
      },
      appendChild(child) {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      append(...nodes) {
        nodes.forEach(n => this.appendChild(n));
      },
      after() {},
      remove() {
        if (this.parentNode) {
          const i = this.parentNode.children.indexOf(this);
          if (i >= 0) this.parentNode.children.splice(i, 1);
        }
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      matches: () => false,
      _listeners: listeners,
    };
    return el;
  }

  function makeBrowserWindow({
    isMini = false,
    isPrivate = false,
    opener = null,
    urls = ["https://a.test/"],
    left = 200,
    top = 150,
  } = {}) {
    const root = makeElement("window");
    if (isMini) {
      root.setAttribute("mini-window", "true");
      root.setAttribute("hedgehog-mini", "true");
    }
    const elementsById = new Map();
    const mainPopupSet = makeElement("popupset");
    mainPopupSet.id = "mainPopupSet";
    elementsById.set("mainPopupSet", mainPopupSet);
    const browserBox = makeElement("hbox");
    browserBox.id = "browser";
    elementsById.set("browser", browserBox);
    const tabContextMenu = makeElement("menupopup");
    tabContextMenu.id = "tabContextMenu";
    elementsById.set("tabContextMenu", tabContextMenu);
    const shelf = makeElement("div");
    shelf.id = "hedgehog-download-shelf";
    elementsById.set("hedgehog-download-shelf", shelf);
    const dlItems = makeElement("div");
    dlItems.id = "hedgehog-download-items";
    elementsById.set("hedgehog-download-items", dlItems);
    const dlShowAll = makeElement("moz-button");
    dlShowAll.id = "hedgehog-download-show-all";
    elementsById.set("hedgehog-download-show-all", dlShowAll);
    const dlClose = makeElement("moz-button");
    dlClose.id = "hedgehog-download-close";
    elementsById.set("hedgehog-download-close", dlClose);
    const appMenuNewPrivate = makeElement("toolbarbutton");
    appMenuNewPrivate.id = "appMenu-new-private-window-button2";
    const appMenuMain = makeElement("panelview");
    appMenuMain.querySelector = sel =>
      sel === "#appMenu-new-private-window-button2" ? appMenuNewPrivate : null;

    const winListeners = new Map();
    const doc = {
      documentElement: root,
      readyState: "complete",
      hasFocus: () => false,
      createElement: tag => makeElement(tag),
      createXULElement: tag => makeElement(tag),
      getElementById: id => elementsById.get(id) ?? null,
      importNode: node => node,
    };

    const tabs = [];
    const tabContainer = makeElement("tabs");
    const tabpanels = makeElement("tabpanels");

    const win = {
      document: doc,
      opener,
      closed: false,
      screenX: left,
      screenY: top,
      outerWidth: 520,
      outerHeight: 720,
      _moves: [],
      _winListeners: winListeners,
      _isPrivate: isPrivate,
      docShell: {},
      delayedStartupPromise: Promise.resolve(),
      PanelUI: { panel: makeElement("panel"), hide() {} },
      TabContextMenu: { contextTab: null, contextTabs: [] },
      TabBarVisibility: { update() {} },
      UpdateBackForwardCommands() {},
      MozXULElement: {
        insertFTLIfNeeded() {},
        parseXULToFragment: () => ({ firstChild: makeElement("div") }),
      },
      windowUtils: {
        loadSheetUsingURIString() {},
        isParentWindowMainWidgetVisible: true,
      },
      gNavToolbox: makeElement("toolbox"),
      focus() {},
      getAttention() {},
      moveTo(x, y) {
        this.screenX = x;
        this.screenY = y;
        this._moves.push({ x, y });
      },
      close() {
        if (this.closed) return;
        this.closed = true;
        this.dispatch("unload", { target: this });
      },
      addEventListener(type, fn, opts) {
        let list = winListeners.get(type);
        if (!list) {
          list = [];
          winListeners.set(type, list);
        }
        list.push({ fn, opts });
      },
      removeEventListener(type, fn) {
        const list = winListeners.get(type);
        if (list) {
          const i = list.findIndex(x => x.fn === fn);
          if (i >= 0) list.splice(i, 1);
        }
      },
      dispatch(type, event = {}) {
        for (const entry of [...(winListeners.get(type) ?? [])]) {
          if (typeof entry.fn === "function") entry.fn(event);
          else entry.fn.handleEvent?.(event);
        }
      },
    };

    const makeTab = url => ({
      documentGlobal: win,
      ownerDocument: doc,
      pinned: false,
      isConnected: true,
      closing: false,
      _url: url,
      linkedBrowser: {
        currentURI: { spec: url },
        canGoBack: false,
        browsingContext: { currentWindowGlobal: null },
        getAttribute: () => null,
      },
      get selected() {
        return win.gBrowser.selectedTab === this;
      },
      hasAttribute: () => false,
      setAttribute() {},
      removeAttribute() {},
    });

    win.gBrowser = {
      tabs,
      tabContainer,
      tabpanels,
      selectedTab: null,
      get selectedBrowser() {
        return this.selectedTab?.linkedBrowser;
      },
      activeSplitView: null,
      addTab(url) {
        const t = makeTab(url);
        t.parentNode = tabContainer;
        tabs.push(t);
        tabContainer.dispatch("TabOpen", { type: "TabOpen", target: t });
        return t;
      },
      fixupAndLoadURIString(url) {
        if (this.selectedTab) {
          this.selectedTab._url = url;
          this.selectedTab.linkedBrowser.currentURI = { spec: url };
        }
      },
      adoptTab(sourceTab, { tabIndex, selectTab } = {}) {
        const srcTabs = sourceTab.documentGlobal.gBrowser.tabs;
        const idx = srcTabs.indexOf(sourceTab);
        if (idx >= 0) srcTabs.splice(idx, 1);
        const adopted = makeTab(sourceTab._url);
        tabs.splice(tabIndex ?? tabs.length, 0, adopted);
        if (selectTab) this.selectedTab = adopted;
        return adopted;
      },
      removeTab(tab) {
        const idx = tabs.indexOf(tab);
        if (idx >= 0) tabs.splice(idx, 1);
        if (!tabs.length) win.close();
      },
      addTabsProgressListener() {},
      removeTabsProgressListener() {},
      getTabForBrowser: b => tabs.find(t => t.linkedBrowser === b) ?? null,
    };
    for (const u of urls) {
      tabs.push(makeTab(u));
    }
    win.gBrowser.selectedTab = tabs[0] ?? null;

    openedWindows.push(win);
    return { win, mainPopupSet, tabContainer, appMenuMain };
  }

  globalThis.Glean = {
    miniWindow: {
      closed: { record() {} },
      openDuration: {
        full_tab: { accumulateSingleSample() {} },
        fragment: { accumulateSingleSample() {} },
      },
    },
  };
  globalThis.console.createInstance = () => ({ debug() {}, warn() {}, error() {} });

  globalThis.PathUtils = { join: (...p) => p.join("/"), profileDir: "/tmp/fh-mini" };
  globalThis.Services = {
    appinfo: { OS: "Darwin" },
    startup: {
      attemptingQuit: false,
      getStartupInfo: () => ({ process: new Date(0) }),
    },
    obs: {
      addObserver: addObs,
      removeObserver: removeObs,
      notifyObservers: notifyObs,
    },
    tm: {
      dispatchToMainThread(fn) {
        mainThreadQueue.push(fn);
      },
    },
    prefs: {
      getBoolPref: (name, def = false) =>
        name === "browser.hedgehog.initialSetup.done" ? true : def,
      getIntPref: () => 430,
      getStringPref: () => "",
      setStringPref() {},
      addObserver: (n, o) => prefObservers.push([n, o]),
      removeObserver() {},
    },
    wm: {
      getEnumerator: () => openedWindows.filter(w => !w.closed),
      getMostRecentWindow: () => openedWindows.find(w => !w.closed) ?? null,
    },
    scriptSecurityManager: { getSystemPrincipal: () => ({ isSystemPrincipal: true }) },
    hedgehogNative: {
      prepareMini: (w, ext) => nativeCalls.push(["prepareMini", w, ext]),
      revealMini: (w, bg = false) => nativeCalls.push(["revealMini", w, bg]),
      attachWindow: (m, c) => nativeCalls.push(["attachWindow", m, c]),
      attachExternalWindow: m => nativeCalls.push(["attachExternalWindow", m]),
      linkMini: () => null,
      bindLinkCaller: m => nativeCalls.push(["bindLinkCaller", m]),
      detachWindow: m => nativeCalls.push(["detachWindow", m]),
      configureShortcuts() {},
    },
  };

  globalThis.__geckoHarness = {
    modules: {
      "resource://gre/modules/BrowserUtils.sys.mjs": {
        BrowserUtils: {
          promiseObserved(topic, pred = () => true) {
            return new Promise(resolve => {
              const obs = {
                observe(subject, t, data) {
                  if (t === topic && pred(subject, data)) {
                    removeObs(obs, topic);
                    resolve({ subject, data });
                  }
                },
              };
              addObs(obs, topic);
            });
          },
        },
      },
      "resource://gre/modules/XPCOMUtils.sys.mjs": {
        XPCOMUtils: {
          defineLazyPreferenceGetter(target, name, _pref, def) {
            target[name] = def;
          },
          defineLazyServiceGetter() {},
        },
      },
      "resource://gre/modules/PrivateBrowsingUtils.sys.mjs": {
        PrivateBrowsingUtils: {
          permanentPrivateBrowsing: false,
          isWindowPrivate: w => !!w?._isPrivate,
        },
      },
      "resource:///modules/BrowserWindowTracker.sys.mjs": {
        BrowserWindowTracker: {
          get orderedWindows() {
            return openedWindows.filter(w => !w.closed);
          },
          getTopWindow: ({ private: priv = false } = {}) =>
            openedWindows.find(
              w => !w.closed && !!w._isPrivate === !!priv && !w.document.documentElement.hasAttribute("mini-window")
            ) ?? null,
        },
      },
      "moz-src:///browser/components/miniwindow/MiniWindowManager.sys.mjs": {
        MiniWindowManager: {
          windowsToAvoid: () => (avoidPosition ? [{}] : []),
          _unregister() {},
        },
      },
      "moz-src:///browser/components/miniwindow/MiniWindowUtils.sys.mjs": {
        MiniWindowUtils: {
          repositionToAvoid: () => avoidPosition,
        },
      },
      "resource:///modules/URILoadingHelper.sys.mjs": {
        URILoadingHelper: {
          openInWindow(url, params, caller) {
            const { win } = makeBrowserWindow({
              isMini: !!params.hedgehogMini,
              isPrivate: !!params.private,
              opener: caller,
              urls: [url],
            });
            MiniWindows.prepare(win, { getPropertyAsBool: k => !!params[k] });
            return win;
          },
        },
      },
      "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs": {
        SessionStore: {
          promiseAllWindowsRestored: Promise.resolve(),
          getCustomTabValue: () => "",
          setCustomTabValue() {},
        },
      },
      "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs": {
        TabStateFlusher: { flush: async () => {} },
      },
      "resource://gre/modules/AsyncShutdown.sys.mjs": {
        AsyncShutdown: { profileBeforeChange: { addBlocker() {} } },
      },
      "resource://gre/modules/JSONFile.sys.mjs": { JSONFile: class {} },
      "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs": {
        CustomizableUI: {
          PROVIDER_API: "api",
          AREA_NAVBAR: "nav-bar",
          getWidget: () => null,
          createWidget() {},
        },
      },
      "moz-src:///browser/components/customizableui/PanelMultiView.sys.mjs": {
        PanelMultiView: {
          getViewNode: () => ({
            querySelector: () => ({ nextElementSibling: null, after() {} }),
          }),
        },
      },
      "moz-src:///browser/components/downloads/DownloadsViewUI.sys.mjs": {
        DownloadsViewUI: { DownloadElementShell: class {} },
      },
      "resource://gre/modules/Downloads.sys.mjs": {
        Downloads: {
          PUBLIC: "public",
          PRIVATE: "private",
          ALL: "all",
          getList: async () => ({ addView: async () => {} }),
        },
      },
      "resource://gre/modules/Timer.sys.mjs": { setTimeout, clearTimeout },
      "resource://gre/modules/NetUtil.sys.mjs": { NetUtil: {} },
      "resource://gre/modules/PageThumbs.sys.mjs": {
        PageThumbs: { addExpirationFilter() {} },
        PageThumbsStorage: {},
      },
    },
  };

  return { makeBrowserWindow, observers, notifyObs, nativeCalls, mainThreadQueue, prefObservers };
}

test("mini_windows_external_scheme_gating_and_per_caller_reuse", async () => {
  const { makeBrowserWindow, mainThreadQueue } = createMiniHarness();
  const { win: caller } = makeBrowserWindow({ urls: ["https://caller.test/"] });

  // External link gating: http/https/file with OPEN_DEFAULTWINDOW or
  // OPEN_NEWTAB_BACKGROUND and non-private.
  const schemes = ["http", "https", "file", "mailto", "about"];
  const locations = [
    Ci.nsIBrowserDOMWindow.OPEN_DEFAULTWINDOW,
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND,
    Ci.nsIBrowserDOMWindow.OPEN_NEWWINDOW,
  ];
  for (const scheme of schemes) {
    for (const location of locations) {
      for (const forcePrivate of [false, true]) {
        const uri = { spec: `${scheme}://example.test/`, schemeIs: s => s === scheme };
        const opened = MiniWindows.openExternal(
          uri,
          location,
          forcePrivate,
          Services.scriptSecurityManager.getSystemPrincipal()
        );
        const expected =
          !forcePrivate &&
          (scheme === "http" || scheme === "https" || scheme === "file") &&
          (location === Ci.nsIBrowserDOMWindow.OPEN_DEFAULTWINDOW ||
            location === Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND);
        assert.equal(opened, expected);
      }
    }
  }

  // Opening 3 links from the same internal caller reuses 1 single-tab mini
  // and navigates it in place.
  const m1 = MiniWindows.open("https://one.test/", { callerWindow: caller });
  while (mainThreadQueue.length) mainThreadQueue.shift()();
  await new Promise(r => setTimeout(r, 0));
  const m2 = MiniWindows.open("https://two.test/", { callerWindow: caller });
  const m3 = MiniWindows.open("https://three.test/", { callerWindow: caller });
  const m4 = MiniWindows.open("https://four.test/", { callerWindow: m1 });
  assert.equal(m1, m2);
  assert.equal(m2, m3);
  assert.equal(m3, m4);
  assert.deepEqual(
    m1.gBrowser.tabs.map(t => t._url),
    ["https://four.test/"]
  );
});

test("single_tab_mini_move_to_firehogs_detaches_and_conserves_tab", async () => {
  const { makeBrowserWindow, nativeCalls } = createMiniHarness();
  const { win: origin } = makeBrowserWindow({ urls: ["https://origin.test/"] });
  const { win: miniWin } = makeBrowserWindow({
    isMini: true,
    opener: origin,
    urls: ["https://mini-page.test/"],
  });

  const controller = new MiniWindow(
    globalThis.__geckoHarness.modules[
      "moz-src:///browser/components/miniwindow/MiniWindowManager.sys.mjs"
    ].MiniWindowManager,
    null,
    null,
    null,
    miniWin
  );
  await controller.returnToOriginWin(true);

  assert.ok(
    nativeCalls.some(([op, target]) => op === "detachWindow" && target === miniWin),
    "Promoting a mini detaches native caller tracking before closing"
  );
  assert.deepEqual(
    origin.gBrowser.tabs.map(t => t._url),
    ["https://origin.test/", "https://mini-page.test/"]
  );
});

test("attached_mini_is_never_shoved_by_firefox_avoidOtherWindows", async () => {
  // When another MiniWindow/PiP overlaps the caller-centered position, Firefox's
  // MiniWindow.#avoidOtherWindows() must NOT move a hedgehog-mini away from its caller.
  const { makeBrowserWindow, notifyObs, mainThreadQueue } = createMiniHarness({
    avoidPosition: { left: 999, top: 888 },
  });
  const { win: caller } = makeBrowserWindow({ urls: ["https://caller.test/"] });
  const { win: miniWin } = makeBrowserWindow({
    isMini: true,
    opener: caller,
    urls: ["https://link.test/"],
    left: 300,
    top: 200,
  });

  MiniWindows.prepare(miniWin, { getPropertyAsBool: () => false });
  miniWin.dispatch("load");
  while (mainThreadQueue.length) mainThreadQueue.shift()();

  // Now delayed startup finishes (which runs MiniWindow.wrap() -> #avoidOtherWindows()).
  notifyObs(miniWin, "browser-delayed-startup-finished");
  await new Promise(r => setTimeout(r, 0));

  assert.equal(
    miniWin._moves.length,
    0,
    `MiniWindow.#avoidOtherWindows shoved attached mini to ${JSON.stringify(miniWin._moves)}`
  );
});

test("fast_closing_mini_leaks_zero_delayed_startup_observers", async () => {
  const { makeBrowserWindow, observers } = createMiniHarness();
  for (let i = 0; i < 5; i++) {
    const { win: miniWin } = makeBrowserWindow({ isMini: true, urls: ["about:blank"] });
    MiniWindows.prepare(miniWin, { getPropertyAsBool: () => true });
    // Mini closes immediately (e.g. download link or fast Cmd-W) before delayed startup fires.
    miniWin.close();
  }
  const leaked = observers.get("browser-delayed-startup-finished")?.size ?? 0;
  assert.equal(
    leaked,
    0,
    `fast-closing minis leaked ${leaked} browser-delayed-startup-finished observers`
  );
});

test("mini_window_controller_does_not_mount_miller_columns_or_pinned_peek", async () => {
  const { makeBrowserWindow, prefObservers } = createMiniHarness();
  const { win: miniWin, mainPopupSet, tabContainer } = makeBrowserWindow({
    isMini: true,
    urls: ["https://link.test/"],
  });

  const controller = attachWindow(miniWin);
  await controller.ready;

  // Check observable DOM, event-listener, and pref-observer side effects rather
  // than internal controller property names.
  assert.equal(
    mainPopupSet.children.some(el => el.id === "hedgehog-pinned-peek"),
    false,
    "Mini window mounted #hedgehog-pinned-peek popup"
  );
  assert.equal(
    miniWin._winListeners.has("mouseover") || miniWin._winListeners.has("mousemove"),
    false,
    "Mini window attached PinnedPeek global pointer listeners"
  );
  assert.equal(
    tabContainer._listeners.has("SplitViewCreated") || tabContainer._listeners.has("TabMove"),
    false,
    "Mini window attached full-browser shared-tab/split-view tabContainer listeners"
  );
  assert.equal(
    prefObservers.length,
    0,
    `Mini window registered ${prefObservers.length} layout pref observers`
  );
});

test("pending_link_during_startup_survives_delayed_startup_initial_load", async () => {
  const { makeBrowserWindow, mainThreadQueue } = createMiniHarness();
  let resolveDelayedStartup;
  globalThis.__geckoHarness.modules[
    "resource:///modules/URILoadingHelper.sys.mjs"
  ].URILoadingHelper.openInWindow = (url, params, caller) => {
    const { win } = makeBrowserWindow({
      isMini: !!params.hedgehogMini,
      isPrivate: !!params.private,
      opener: caller,
      urls: ["about:blank"],
    });
    win.document.readyState = "loading";
    win.delayedStartupPromise = new Promise(resolve => {
      resolveDelayedStartup = () => {
        // Simulate browser-init.js _delayedStartup() -> _handleURIToLoad()
        // running after load, right before delayedStartupPromise resolves.
        win.gBrowser.fixupAndLoadURIString(url);
        resolve();
      };
    });
    MiniWindows.prepare(win, { getPropertyAsBool: k => !!params[k] });
    return win;
  };

  const { win: caller } = makeBrowserWindow({ urls: ["https://caller.test/"] });
  const m1 = MiniWindows.open("https://first.test/", { callerWindow: caller });
  const m2 = MiniWindows.open("https://second.test/", { callerWindow: caller });
  assert.equal(m1, m2);
  assert.equal(
    m1.document.documentElement.getAttribute("mini-window-toolbar-pinned"),
    "true",
    "Toolbar pinned attribute is set immediately in prepare()"
  );

  m1.document.readyState = "complete";
  m1.dispatch("load");
  while (mainThreadQueue.length) mainThreadQueue.shift()();

  resolveDelayedStartup();
  await m1.delayedStartupPromise;
  await new Promise(r => setTimeout(r, 0));

  assert.equal(
    m1.gBrowser.selectedTab._url,
    "https://second.test/",
    "Second link queued during startup must win over _delayedStartup initial load"
  );
});

test("mini_window_evicts_stray_extra_tabs_to_normal_window", async () => {
  const { makeBrowserWindow, mainThreadQueue } = createMiniHarness();
  const { win: normalWin } = makeBrowserWindow({ urls: ["https://home.test/"] });
  const { win: miniWin } = makeBrowserWindow({
    isMini: true,
    urls: ["https://mini.test/"],
  });
  MiniWindows.prepare(miniWin, { getPropertyAsBool: () => false });
  attachWindow(miniWin);

  miniWin.gBrowser.addTab("https://restored-or-home.test/");
  while (mainThreadQueue.length) mainThreadQueue.shift()();
  assert.equal(miniWin.gBrowser.tabs.length, 1, "Mini stayed single-tab");
  assert.deepEqual(
    normalWin.gBrowser.tabs.map(t => t._url),
    ["https://home.test/", "https://restored-or-home.test/"]
  );
});
