/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


const openedMinis = new Set();

// Opens a mini and waits for its page. Earlier minis close first, since a
// window's next link would otherwise open in its mini, unless `reuse` is set.
async function openMini(
  url,
  options = { callerWindow: window },
  { reuse = false } = {}
) {
  for (const earlier of reuse ? [] : openedMinis) {
    if (!earlier.closed) {
      await closeTemporaryBrowser(earlier);
    }
  }
  const mini = MiniWindows.open(url, options);
  if (!openedMinis.has(mini)) {
    openedMinis.add(mini);
    registerCleanupFunction(async () => {
      if (!mini.closed) {
        await closeTemporaryBrowser(mini);
      }
    });
  }
  await TestUtils.waitForCondition(() => mini.Hedgehog, "The mini started");
  await mini.Hedgehog.ready;
  const browser = mini.gBrowser.selectedBrowser;
  await TestUtils.waitForCondition(
    () =>
      browser.currentURI.spec === url && !browser.webProgress.isLoadingDocument,
    "The mini loaded"
  );
  return mini;
}

add_task(
  async function native_attached_minis_fit_follow_and_detach_from_their_caller() {
    if (Services.appinfo.OS !== "Darwin" || Services.env.get("MOZ_HEADLESS")) {
      return;
    }
    const caller = await openForkWindow({
      private: true,
      features: "width=720,height=560",
    });
    registerCleanupFunction(async () => {
      if (!caller.closed) {
        await BrowserTestUtils.closeWindow(caller);
      }
      // Native events warp the real pointer. Do not leave it underneath a later
      // test's popup while that test is moving only Gecko's synthetic pointer.
      await EventUtils.promiseNativeMouseEvent({
        type: "mousemove",
        screenX: 0,
        screenY: 0,
        win: window,
      });
    });
    caller.restore();
    caller.resizeTo(720, 560);
    const url = TEST_ROOT + "page.html?modal-sizing";
    const mini = await openMini(url, { callerWindow: caller });
    const fits = () =>
      mini.outerWidth <= caller.outerWidth - 32 &&
      mini.outerHeight <= caller.outerHeight - 48 &&
      mini.screenX >= caller.screenX + 8 &&
      mini.screenY >= caller.screenY + 16 &&
      mini.screenX + mini.outerWidth <=
        caller.screenX + caller.outerWidth - 8 &&
      mini.screenY + mini.outerHeight <=
        caller.screenY + caller.outerHeight - 8;
    await TestUtils.waitForCondition(
      fits,
      "The mini fits inside its caller like a modal"
    );
    const previous = { width: mini.outerWidth, height: mini.outerHeight };
    // A window with the vertical tabs sidebar cannot get narrower than about
    // 600px, while the mini caps its width below that, so only its height has
    // to shrink here; fits() still checks every edge.
    caller.resizeTo(560, 480);
    await TestUtils.waitForCondition(
      () =>
        fits() &&
        mini.outerWidth <= previous.width &&
        mini.outerHeight < previous.height,
      "Resizing the caller resizes its attached mini"
    );
    const before = { x: mini.screenX, y: mini.screenY };
    caller.moveBy(30, 24);
    await TestUtils.waitForCondition(
      () => mini.screenX !== before.x && mini.screenY !== before.y && fits(),
      "The attached mini follows native caller movement"
    );
    await BrowserTestUtils.ensureWindowActivated(caller);
    const nativeMouse = (type, x, y) =>
      EventUtils.promiseNativeMouseEvent({
        type,
        screenX: x,
        screenY: y,
        win: mini,
      });
    // A point in the toolbar between the address bar and the buttons.
    const handle = () => {
      const address = mini.document
        .getElementById("urlbar-container")
        .getBoundingClientRect();
      const buttons = mini.document
        .getElementById("mini-window-restore-button")
        .getBoundingClientRect();
      return {
        x: mini.mozInnerScreenX + (address.right + buttons.left) / 2,
        y: mini.mozInnerScreenY + (address.top + address.bottom) / 2,
      };
    };
    await TestUtils.waitForCondition(
      () => mini.document.getElementById("urlbar-container").checkVisibility(),
      "The mini's toolbar is shown"
    );
    let anchor = { x: mini.screenX, y: mini.screenY };
    let { x: titleX, y: titleY } = handle();
    await nativeMouse("mousedown", titleX, titleY);
    await TestUtils.waitForCondition(
      () => mini.document.hasFocus(),
      "A toolbar press activates the attached mini without clicking its page"
    );
    is(Services.focus.activeWindow, mini, "The mini is the active window");
    await nativeMouse("mouseup", titleX + 20, titleY + 10);
    await TestUtils.waitForCondition(
      () =>
        Math.abs(mini.screenX - anchor.x) <= 1 &&
        Math.abs(mini.screenY - anchor.y) <= 1,
      "A short toolbar drag springs back to the modal anchor"
    );
    caller.moveBy(10, 10);
    await TestUtils.waitForCondition(
      () => mini.screenX !== anchor.x && mini.screenY !== anchor.y && fits(),
      "After a short toolbar gesture the mini still follows its caller"
    );
    anchor = { x: mini.screenX, y: mini.screenY };
    ({ x: titleX, y: titleY } = handle());
    await nativeMouse("mousedown", titleX, titleY);
    // Gecko's native synthesis maps Move to NSEventTypeMouseMoved even while
    // down; it cannot exercise AppKit's held-button drag loop. Cover the release
    // boundary here and validate the continuous handoff with a real CUA drag.
    await nativeMouse("mouseup", titleX + 165, titleY + 120);
    await TestUtils.waitForCondition(
      () =>
        Math.abs(mini.screenX - anchor.x - 165) <= 2 &&
        Math.abs(mini.screenY - anchor.y - 120) <= 2,
      "A long toolbar drag detaches and settles at the pointer destination"
    );
    const detached = { x: mini.screenX, y: mini.screenY };
    caller.moveBy(-30, -24);
    await caller.promiseDocumentFlushed(() => {});
    is(
      mini.screenX,
      detached.x,
      "A detached mini no longer follows horizontal caller movement"
    );
    is(
      mini.screenY,
      detached.y,
      "A detached mini no longer follows vertical caller movement"
    );
  }
);

add_task(async function mini_window_is_ephemeral_and_back_closes_it() {
  Assert.ok(window.Hedgehog.started, "Fork startup succeeded");
  const before = [...SharedTabs.records.keys()];
  const url = TEST_ROOT + "page.html";
  const callerURL = gBrowser.selectedBrowser.currentURI.spec;
  const mini = await openMini(url);
  Assert.ok(mini.Hedgehog.started, "Fork startup succeeded");
  is(
    gBrowser.selectedBrowser.currentURI.spec,
    callerURL,
    "Opening the mini did not navigate the caller"
  );
  ok(
    mini.document.documentElement.hasAttribute("mini-window"),
    "The mini uses Firefox's Mini Window chrome"
  );
  await TestUtils.waitForCondition(
    () => mini.gNavToolbox.checkVisibility(),
    "The mini's toolbar stays shown"
  );
  Assert.greaterOrEqual(
    mini.document.getElementById("browser").getBoundingClientRect().top,
    mini.gNavToolbox.getBoundingClientRect().bottom,
    "The page begins below the mini's toolbar"
  );
  for (const id of ["urlbar-container", "mini-window-restore-button"]) {
    ok(
      mini.document.getElementById(id).checkVisibility(),
      `Firefox's mini toolbar shows ${id}`
    );
  }
  if (Services.appinfo.OS === "Darwin" && !Services.env.get("MOZ_HEADLESS")) {
    ok(
      mini.document
        .querySelector("#nav-bar > .titlebar-buttonbox-container")
        .checkVisibility(),
      "The mini shows native macOS window controls on the left"
    );
    ok(
      !mini.document
        .getElementById("mini-window-close-button")
        .checkVisibility(),
      "The right-hand close button is hidden on macOS"
    );
  }
  const saved = dimension =>
    Services.xulStore.getValue(
      AppConstants.BROWSER_CHROME_URL,
      "main-window",
      dimension
    );
  const savedSize = [saved("width"), saved("height")];
  mini.resizeTo(mini.outerWidth + 40, mini.outerHeight + 40);
  await mini.promiseDocumentFlushed(() => {});
  await BrowserTestUtils.ensureWindowActivated(mini);
  GlobalShortcuts.run("focus");
  ok(
    mini.gURLBar.focused && !mini.gURLBar.readOnly,
    "The global focus command focuses the mini's editable address bar"
  );
  Assert.deepEqual(
    [...SharedTabs.records.keys()],
    before,
    "Mini window did not add permanent tabs"
  );
  const closed = BrowserTestUtils.domWindowClosed(mini);
  mini.gBrowser.goBack();
  await closed;
  Assert.deepEqual(
    [...SharedTabs.records.keys()],
    before,
    "Back discarded the mini instead of changing the tab set"
  );
  Assert.deepEqual(
    [saved("width"), saved("height")],
    savedSize,
    "Temporary window geometry does not replace saved normal-window geometry"
  );
});

add_task(
  async function back_traverses_mini_history_and_closes_it_on_the_first_entry() {
    const url = TEST_ROOT + "page.html?mini-swipe";
    const mini = await openMini(url);
    const browser = mini.gBrowser.selectedBrowser;
    const back = mini.document.getElementById("back-button");
    const forward = mini.document.getElementById("forward-button");
    ok(
      !back.disabled && forward.disabled,
      "On a mini's first page Back closes it and Forward has nowhere to go"
    );
    BrowserTestUtils.startLoadingURIString(browser, url + "-next");
    await BrowserTestUtils.browserLoaded(browser, false, url + "-next");
    await TestUtils.waitForCondition(
      () => browser.canGoBack,
      "The mini has history behind"
    );
    ok(forward.disabled, "Forward stays disabled with nothing ahead");
    back.doCommand();
    await TestUtils.waitForCondition(
      () => browser.currentURI.spec === url,
      "The Back button goes back"
    );
    await TestUtils.waitForCondition(
      () => !browser.canGoBack && !forward.disabled,
      "On the first page Forward is enabled"
    );
    ok(!mini.closed, "The Back button goes back without closing the mini");
    forward.doCommand();
    await TestUtils.waitForCondition(
      () => browser.currentURI.spec === url + "-next" && forward.disabled,
      "Forward goes forward to the newest page"
    );
    // Firefox installs its gesture listeners in per-window idle startup.
    await mini.gBrowserInit.idleTasksFinished.promise;
    await BrowserTestUtils.ensureWindowActivated(mini);
    await BrowserTestUtils.waitForPaintingUnsuppressed(browser.browsingContext);
    const rect = browser.getBoundingClientRect();
    const swipeBack = () =>
      mini.windowUtils.sendSimpleGestureEvent(
        "MozSwipeGesture",
        rect.x + 80,
        rect.y + 80,
        mini.SimpleGestureEvent.DIRECTION_LEFT,
        0,
        0
      );
    swipeBack();
    await TestUtils.waitForCondition(
      () => browser.currentURI.spec === url && !browser.canGoBack,
      "The Back gesture returns to the mini's first page"
    );
    ok(!mini.closed, "Back with history keeps the mini open");
    const closed = BrowserTestUtils.domWindowClosed(mini);
    swipeBack();
    await closed;
    ok(mini.closed, "Back on the first entry closes the mini");
  }
);

add_task(
  async function native_address_focus_reveals_a_hidden_mini_without_reloading_it() {
    if (Services.appinfo.OS !== "Darwin" || Services.env.get("MOZ_HEADLESS")) {
      return;
    }
    const url = TEST_ROOT + "page.html?hidden-address";
    const mini = await openMini(url);
    const globalId =
      mini.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal
        .innerWindowId;
    // The external-caller follower orders its mini out when the caller is
    // minimized or offscreen. Exercise native hidden state without its real
    // external application. Detach the internal association first: Gecko's
    // visibility setter removes the NSWindow parent and its follower would
    // otherwise interpret that as a closed caller and close this test mini.
    Services.hedgehogNative.detachWindow(mini);
    mini.docShell.treeOwner.QueryInterface(Ci.nsIBaseWindow).visibility = false;
    await TestUtils.waitForCondition(
      () => !mini.windowUtils.isParentWindowMainWidgetVisible,
      "The mini is natively hidden"
    );
    GlobalShortcuts.lastFocused = new WeakRef(mini);
    GlobalShortcuts.run("focus");
    await TestUtils.waitForCondition(
      () =>
        !mini.closed &&
        mini.windowUtils.isParentWindowMainWidgetVisible &&
        mini.gURLBar.focused,
      "The address-focus command reveals and focuses the hidden mini",
      100,
      30
    );
    is(
      mini.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal
        .innerWindowId,
      globalId,
      "Revealing the address bar retains the mini's original live document"
    );
  }
);

add_task(
  async function promoting_a_mini_preserves_its_document_input_and_scroll() {
    const url = TEST_ROOT + "page.html?promote";
    const before = SharedTabs.records.size;
    let id;
    registerCleanupFunction(async () => {
      if (id && SharedTabs.records.has(id)) {
        await SharedTabs.closeNow(id);
      }
    });
    const mini = await openMini(url);
    const browser = mini.gBrowser.selectedBrowser;
    await SpecialPowers.spawn(browser, [], () => {
      content.document.getElementById("draft").value = "mini draft";
      content.scrollTo(0, 600);
    });
    const globalId = browser.browsingContext.currentWindowGlobal.innerWindowId;
    const closed = BrowserTestUtils.domWindowClosed(mini);
    mini.document.getElementById("mini-window-restore-button").doCommand();
    await closed;
    const tab = gBrowser.selectedTab;
    id = SharedTabs.id(tab);
    ok(id, "Promotion created a permanent logical tab");
    is(
      SharedTabs.records.size,
      before + 1,
      "Promotion added exactly one logical tab"
    );
    is(
      tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId,
      globalId,
      "Promotion adopted the original document"
    );
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      Assert.equal(
        content.document.getElementById("draft").value,
        "mini draft",
        "Input survived promotion"
      );
      Assert.equal(content.scrollY, 600, "Scroll survived promotion");
    });
  }
);

add_task(async function each_external_link_gets_its_own_mini() {
  const url = TEST_ROOT + "page.html";
  const minis = [];
  for (const query of ["?external-first", "?external-second"]) {
    minis.push(
      await openMini(url + query, { external: true }, { reuse: true })
    );
  }
  isnot(minis[0], minis[1], "Another external link opens another mini");
  ok(!minis[0].closed, "The first mini stays open");
  is(
    minis[0].gBrowser.selectedBrowser.currentURI.spec,
    url + "?external-first",
    "The first mini keeps its page"
  );
});

add_task(
  async function a_window_keeps_one_single_tab_mini_and_navigates_in_place() {
    const url = TEST_ROOT + "page.html";
    const first = await openMini(url + "?one-mini-first");
    const second = await openMini(
      url + "?one-mini-second",
      { callerWindow: window },
      { reuse: true }
    );
    is(second, first, "The window's second link reuses its mini");
    Assert.deepEqual(
      first.gBrowser.tabs.map(tab => tab.linkedBrowser.currentURI.spec),
      [url + "?one-mini-second"],
      "The second link navigates the mini's single tab in place"
    );
    ok(
      first.gNavToolbox.hasAttribute("tabs-hidden"),
      "The mini's tab strip stays hidden"
    );
    first.gBrowser.goBack();
    await TestUtils.waitForCondition(
      () =>
        first.gBrowser.selectedBrowser.currentURI.spec ===
        url + "?one-mini-first",
      "Back returns to the first link in the mini"
    );
    await closeTemporaryBrowser(first);

    // Two back-to-back links while the mini is still starting must land on the
    // latest link rather than letting delayed startup overwrite it.
    const fast1 = MiniWindows.open(url + "?fast-first", {
      callerWindow: window,
    });
    openedMinis.add(fast1);
    const fast2 = MiniWindows.open(url + "?fast-second", {
      callerWindow: window,
    });
    openedMinis.add(fast2);
    is(fast2, fast1, "Synchronous second link reuses the opening mini");
    await TestUtils.waitForCondition(() => fast1.Hedgehog, "Fast mini started");
    await fast1.Hedgehog.ready;
    await TestUtils.waitForCondition(
      () =>
        fast1.gBrowser.selectedBrowser.currentURI.spec ===
          url + "?fast-second" &&
        !fast1.gBrowser.selectedBrowser.webProgress.isLoadingDocument,
      "Opening mini finished on the second link"
    );
  }
);

add_task(async function moving_a_mini_moves_its_tab_and_history() {
  const url = TEST_ROOT + "page.html";
  const urls = ["?move-first", "?move-second"].map(query => url + query);
  const mini = await openMini(urls[0]);
  await openMini(urls[1], { callerWindow: window }, { reuse: true });
  const closed = BrowserTestUtils.domWindowClosed(mini);
  mini.document.getElementById("mini-window-restore-button").doCommand();
  await closed;
  const moved = gBrowser.tabs.find(tab =>
    tab.linkedBrowser.currentURI.spec.startsWith(url + "?move-")
  );
  ok(moved, "The mini's tab moved into the browser window");
  is(
    moved.linkedBrowser.currentURI.spec,
    urls[1],
    "The mini's current page is kept"
  );
  is(gBrowser.selectedTab, moved, "The moved tab is selected");
  const { SessionStore } = ChromeUtils.importESModule(
    "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs"
  );
  const { TabStateFlusher } = ChromeUtils.importESModule(
    "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs"
  );
  await TabStateFlusher.flushWindow(window);
  Assert.deepEqual(
    JSON.parse(SessionStore.getTabState(moved)).entries.map(e => e.url),
    urls,
    "The moved tab keeps its in-place session history"
  );
  gBrowser.removeTab(moved, { animate: false });
});

add_task(async function new_tab_links_navigate_the_mini_in_place() {
  const url = TEST_ROOT + "page.html";
  const mini = await openMini(url + "?opener");
  const browser = mini.gBrowser.selectedBrowser;
  const toolboxHeight = mini.gNavToolbox.getBoundingClientRect().height;
  const tabs = gBrowser.tabs.length;

  const steps = [
    {
      label: "target=_blank",
      target: url + "?child",
      act: () => BrowserTestUtils.synthesizeMouseAtCenter("#child", {}, browser),
    },
    {
      label: "Middle-click",
      target: url + "?next",
      act: () =>
        BrowserTestUtils.synthesizeMouseAtCenter(
          "#next",
          { button: 1 },
          browser
        ),
    },
    {
      label: "Cmd-click",
      target: url + "?child",
      act: () =>
        BrowserTestUtils.synthesizeMouseAtCenter(
          "#child",
          { accelKey: true },
          browser
        ),
    },
    {
      label: "window.open",
      target: url + "?winopen",
      act: async () => {
        await SpecialPowers.spawn(browser, [url + "?winopen"], targetURL => {
          const btn = content.document.createElement("button");
          btn.id = "winopen-btn";
          btn.onclick = () => content.open(targetURL, "_blank");
          content.document.body.prepend(btn);
        });
        await BrowserTestUtils.synthesizeMouseAtCenter(
          "#winopen-btn",
          {},
          browser
        );
      },
    },
  ];
  for (const step of steps) {
    const loaded = BrowserTestUtils.browserLoaded(browser, false, step.target);
    await step.act();
    await loaded;
    is(mini.gBrowser.tabs.length, 1, `${step.label} keeps a single tab`);
    is(browser.currentURI.spec, step.target, `${step.label} navigates in place`);
  }
  is(
    mini.gNavToolbox.getBoundingClientRect().height,
    toolboxHeight,
    "In-place link navigation keeps the mini's toolbar height constant"
  );
  is(gBrowser.tabs.length, tabs, "The browser window gets no tab");

  const trustedOpened = BrowserTestUtils.waitForNewTab(
    gBrowser,
    url + "?trusted-ui"
  );
  mini.openTrustedLinkIn(url + "?trusted-ui", "tab");
  const trustedTab = await trustedOpened;
  is(
    browser.currentURI.spec,
    url + "?winopen",
    "Trusted chrome UI tab load does not overwrite the mini's page"
  );
  is(mini.gBrowser.tabs.length, 1, "Mini still has a single tab");
  gBrowser.removeTab(trustedTab, { animate: false });

  mini.gBrowser.goBack();
  await TestUtils.waitForCondition(
    () => browser.currentURI.spec === url + "?child",
    "Back returns through in-place history"
  );
  ok(!mini.closed, "Back with history keeps the mini open");
});

// Resolves with the next download, removing it and its file after the test.
async function nextDownload() {
  await SpecialPowers.pushPrefEnv({
    set: [["browser.download.always_ask_before_handling_new_types", false]],
  });
  const list = await Downloads.getList(Downloads.PUBLIC);
  // Adding a view replays the downloads already in the list.
  const earlier = new Set(await list.getAll());
  return new Promise(resolve => {
    const view = {
      onDownloadAdded(download) {
        if (earlier.has(download)) {
          return;
        }
        list.removeView(view);
        registerCleanupFunction(async () => {
          await list.remove(download);
          await download.finalize(true);
          if (download.target.path) {
            await IOUtils.remove(download.target.path, { ignoreAbsent: true });
          }
        });
        resolve(download);
      },
    };
    list.addView(view);
  });
}

const onShelf = (win, download) =>
  win.Hedgehog.downloadShelf.items.some(item => item.download === download);

add_task(
  async function a_mini_for_a_download_closes_and_leaves_it_on_the_window_shelf() {
    const added = nextDownload();
    const mini = MiniWindows.open(TEST_ROOT + "colored.sjs?download", {
      external: true,
    });
    const download = await added;
    await TestUtils.waitForCondition(
      () => mini.closed,
      "The mini opened for the download closes"
    );
    ok(!window.closed, "The browser window stays open");
    ok(onShelf(window, download), "The browser window's shelf shows it");
  }
);

add_task(async function a_download_from_a_mini_page_shows_on_its_shelf() {
  const mini = await openMini(TEST_ROOT + "page.html?shelf");
  const added = nextDownload();
  BrowserTestUtils.startLoadingURIString(
    mini.gBrowser.selectedBrowser,
    TEST_ROOT + "colored.sjs?download"
  );
  const download = await added;
  await TestUtils.waitForCondition(
    () => mini.Hedgehog.downloadShelf.isOpen && onShelf(mini, download),
    "The mini's shelf opens with the download"
  );
  ok(!onShelf(window, download), "The browser window's shelf doesn't show it");
});

add_task(
  async function firefox_mini_windows_take_a_tab_out_of_the_shared_set_and_back() {
    const url = TEST_ROOT + "page.html?firefox-mini";
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
    await SharedTabs.queue;
    const before = SharedTabs.records.size;
    const tabs = gBrowser.tabs.length;
    const document = () =>
      gBrowser.selectedBrowser.browsingContext.currentWindowGlobal
        .innerWindowId;
    const original = document();
    const { MiniWindowManager } = ChromeUtils.importESModule(
      "moz-src:///browser/components/miniwindow/MiniWindowManager.sys.mjs"
    );
    const moveToMiniWindow = async target => {
      const opened = BrowserTestUtils.domWindowOpenedAndLoaded(null);
      MiniWindowManager.popTabs([target], "tab_context_menu");
      const miniWin = await opened;
      await TestUtils.waitForCondition(
        () => miniWin.Hedgehog,
        "The mini initialized"
      );
      await miniWin.Hedgehog.ready;
      await SharedTabs.queue;
      return miniWin;
    };

    const mini = await moveToMiniWindow(tab);
    is(mini.gBrowser.tabs.length, 1, "The mini holds only its tab");
    is(
      mini.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal
        .innerWindowId,
      original,
      "The live page moved into the mini"
    );
    is(SharedTabs.records.size, before - 1, "The tab left the shared set");
    is(gBrowser.tabs.length, tabs - 1, "The tab left its window");

    const opened = BrowserTestUtils.waitForEvent(
      gBrowser.tabContainer,
      "TabOpen"
    );
    mini.document.getElementById("mini-window-restore-button").doCommand();
    await opened;
    await SharedTabs.queue;
    is(SharedTabs.records.size, before, "Put back adds the tab to the set");
    is(document(), original, "Put back keeps the live page");

    const again = await moveToMiniWindow(gBrowser.selectedTab);
    const closed = BrowserTestUtils.domWindowClosed(again);
    const closeEvent = new again.CustomEvent("close", { cancelable: true });
    if (again.dispatchEvent(closeEvent)) {
      again.close();
    }
    await closed;
    await TestUtils.waitForCondition(
      () => SharedTabs.records.size === before - 1,
      "Closing the mini closes its page"
    );
    is(gBrowser.tabs.length, tabs - 1, "No stray tab is left behind");
  }
);
