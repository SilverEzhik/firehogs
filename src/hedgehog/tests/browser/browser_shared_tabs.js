/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Most tasks open and close real windows, which takes longer outside headless.
requestLongerTimeout(2);

add_task(async function shared_tab_moves_without_reloading_or_losing_input() {
  Assert.ok(window.Hedgehog.started, "Fork startup succeeded");
  const url = TEST_ROOT + "page.html";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await SimpleTest.promiseFocus(window);
  gBrowser.selectedTab = tab;
  const id = SharedTabs.id(tab);
  const tabCount = gBrowser.visibleTabs.length;
  const identity = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.getElementById("draft").value = "unsaved draft";
    content.scrollTo(0, 640);
    return content.fixtureIdentity;
  });
  const second = await openForkWindow();
  registerCleanupFunction(async () => {
    if (!second.closed) {
      await BrowserTestUtils.closeWindow(second);
    }
    await SharedTabs.closeNow(id);
  });
  await second.Hedgehog.ready;
  Assert.ok(second.Hedgehog.started, "Fork startup succeeded");
  const mirror = SharedTabs.localTab(second, id);
  ok(mirror, "The second window has the same logical tab");
  is(
    second.gBrowser.visibleTabs.length,
    tabCount,
    "The second window shows the same tabs"
  );
  is(gBrowser.visibleTabs.length, tabCount, "No window gained extra tabs");
  await SimpleTest.promiseFocus(second);
  second.gBrowser.selectedTab = mirror;
  await TestUtils.waitForCondition(
    () => SharedTabs.owner(id)?.documentGlobal === second,
    "Ownership moved to the focused window"
  );
  const moved = SharedTabs.owner(id);
  await SpecialPowers.spawn(moved.linkedBrowser, [identity], expected => {
    Assert.equal(
      content.fixtureIdentity,
      expected,
      "The document did not reload"
    );
    Assert.equal(content.scrollY, 640, "The scroll position survived");
    Assert.equal(
      content.document.getElementById("draft").value,
      "unsaved draft",
      "Unsaved input survived"
    );
  });
  await BrowserTestUtils.closeWindow(second);
  await TestUtils.waitForCondition(
    () => SharedTabs.owner(id)?.documentGlobal === window,
    "Closing a window returned the live document to a remaining window"
  );
  ok(tab.isConnected, "Closing a window did not close the tab");
});

add_task(
  async function new_window_command_keeps_the_source_selection_and_document() {
    const service = window.Hedgehog.shared;
    const url = TEST_ROOT + "page.html?new-window-selection";
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
    const id = service.id(tab);
    const globalId =
      tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      content.document.getElementById("draft").value =
        "new window retains this draft";
      content.scrollTo(0, 450);
    });
    await SimpleTest.promiseFocus(window);
    const count = gBrowser.visibleTabs.length;
    let other;
    registerCleanupFunction(async () => {
      if (other && !other.closed) {
        await BrowserTestUtils.closeWindow(other);
      }
      await service.closeNow(id);
    });
    const opened = BrowserTestUtils.domWindowOpenedAndLoaded();
    EventUtils.synthesizeKey("n", { accelKey: true }, window);
    other = await opened;
    await other.Hedgehog.ready;
    await SimpleTest.promiseFocus(other);
    await TestUtils.waitForCondition(
      () =>
        service.localTab(other, id) &&
        other.gBrowser.selectedTab === service.localTab(other, id),
      "Cmd-N selects the source window's tab"
    );
    const mirror = service.localTab(other, id);
    is(gBrowser.selectedTab, tab, "The source window keeps its selection");
    is(gBrowser.visibleTabs.length, count, "Cmd-N does not create another tab");
    is(
      other.gBrowser.visibleTabs.length,
      count,
      "The new window shows the same tabs"
    );
    await TestUtils.waitForCondition(
      () => service.owner(id) === mirror,
      "The new window owns the selected page"
    );
    is(
      mirror.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId,
      globalId,
      "Cmd-N retains the live document"
    );
    await SpecialPowers.spawn(mirror.linkedBrowser, [], () => {
      Assert.equal(
        content.document.getElementById("draft").value,
        "new window retains this draft",
        "Cmd-N retains unsaved input"
      );
      Assert.equal(
        content.scrollY,
        450,
        "Cmd-N retains the page's scroll position"
      );
    });
  }
);

add_task(
  async function open_link_in_new_window_creates_and_selects_one_shared_tab() {
    const service = window.Hedgehog.shared;
    const url = TEST_ROOT + "page.html";
    const parent = await BrowserTestUtils.openNewForegroundTab(
      gBrowser,
      url + "?new-window-link"
    );
    const parentId = service.id(parent);
    let other;
    let childId;
    registerCleanupFunction(async () => {
      if (other && !other.closed) {
        await BrowserTestUtils.closeWindow(other);
      }
      await service.closeNow(childId);
      if (parent.isConnected) {
        window.Hedgehog.columns.disable(parent);
      }
      await service.closeNow(parentId);
    });
    await SimpleTest.promiseFocus(window);
    await window.Hedgehog.columns.enable(parent);
    const point = await SpecialPowers.spawn(
      parent.linkedBrowser,
      [],
      async () => {
        const link = content.document.getElementById("child");
        link.scrollIntoView({ block: "center", inline: "center" });
        await new Promise(resolve =>
          content.requestAnimationFrame(() =>
            content.requestAnimationFrame(resolve)
          )
        );
        const rect = link.getClientRects()[0];
        const bounds = link.getBoundingClientRect();
        Assert.equal(
          content.document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2
          ),
          link,
          "The context-menu click targets the link, including when its text wraps"
        );
        return {
          x: rect.x + rect.width / 2 - bounds.x,
          y: rect.y + rect.height / 2 - bounds.y,
        };
      }
    );
    const count = gBrowser.visibleTabs.length;
    const popup = document.getElementById("contentAreaContextMenu");
    const shown = BrowserTestUtils.waitForEvent(popup, "popupshown");
    await BrowserTestUtils.synthesizeMouse(
      "#child",
      point.x,
      point.y,
      { type: "contextmenu", button: 2 },
      parent.linkedBrowser
    );
    await shown;
    const opened = BrowserTestUtils.domWindowOpenedAndLoaded();
    popup.activateItem(document.getElementById("context-openlink"));
    other = await opened;
    await other.Hedgehog.ready;
    await SimpleTest.promiseFocus(other);
    await service.queue;
    const child = other.gBrowser.selectedTab;
    childId = service.id(child);
    await TestUtils.waitForCondition(
      () =>
        child.linkedBrowser.currentURI.spec === url + "?child" &&
        !child.hasAttribute("busy"),
      "The new window loads the context-menu link"
    );
    is(
      gBrowser.visibleTabs.length,
      count + 1,
      "Open in New Window adds exactly one tab to the source window"
    );
    is(
      other.gBrowser.visibleTabs.length,
      count + 1,
      "The new window shows the same tabs"
    );
    is(
      gBrowser.selectedTab,
      parent,
      "Opening the link keeps the source window on its original page"
    );
    ok(
      service.localTab(window, childId),
      "The requested link also exists in the source's shared tab set"
    );
    ok(
      !other.Hedgehog.columns.metadata(child),
      "The explicit new-window command stays outside Miller columns"
    );
    const closed = BrowserTestUtils.waitForTabClosing(child);
    other.gBrowser.goBack();
    await closed;
    is(
      service.id(other.gBrowser.selectedTab),
      parentId,
      "Back from the link's first page returns to its parent"
    );
  }
);

add_task(async function private_link_windows_do_not_join_the_shared_tab_set() {
  const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
    "resource://gre/modules/PrivateBrowsingUtils.sys.mjs"
  );
  const url = TEST_ROOT + "page.html?private-link-window";
  const windows = [];
  registerCleanupFunction(async () => {
    for (const win of windows) {
      if (!win.closed) {
        await BrowserTestUtils.closeWindow(win);
      }
    }
  });
  for (const fromPrivate of [false, true]) {
    const source = fromPrivate
      ? await openForkWindow({ private: true })
      : window;
    if (fromPrivate) {
      windows.push(source);
    }
    await SimpleTest.promiseFocus(source);
    const before = gBrowser.visibleTabs.length;
    const browser = await new Promise(resolve =>
      source.openTrustedLinkIn(url, "window", {
        ...(fromPrivate ? {} : { private: true }),
        resolveOnContentBrowserCreated: resolve,
      })
    );
    const other = browser.documentGlobal;
    windows.push(other);
    await other.Hedgehog.ready;
    await TestUtils.waitForCondition(
      () =>
        browser.currentURI.spec === url &&
        !other.gBrowser.selectedTab.hasAttribute("busy"),
      "The private window loads its requested link"
    );
    ok(
      PrivateBrowsingUtils.isWindowPrivate(other),
      "The requested link window remains private"
    );
    is(
      gBrowser.visibleTabs.length,
      before,
      "The private window link leaves the normal window's tabs unchanged"
    );
  }
});

add_task(async function native_tab_adoption_selects_an_existing_mirror() {
  const url = TEST_ROOT + "page.html?adopt";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  gBrowser.selectedTab = tab;
  await SimpleTest.promiseFocus(window);
  const id = SharedTabs.id(tab);
  const globalId =
    tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
  const second = await openForkWindow();
  registerCleanupFunction(async () => {
    if (!second.closed) {
      await BrowserTestUtils.closeWindow(second);
    }
    await SharedTabs.closeNow(id);
  });
  await second.Hedgehog.ready;
  const mirror = SharedTabs.localTab(second, id);
  await SimpleTest.promiseFocus(second);
  second.gBrowser.adoptTab(tab, {
    tabIndex: 0,
    selectTab: true,
  });
  await TestUtils.waitForCondition(
    () =>
      second.gBrowser.selectedTab === mirror && SharedTabs.owner(id) === mirror,
    "Native dragging selects the destination's existing tab and moves the page"
  );
  is(
    mirror.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId,
    globalId,
    "Adoption retained the live document"
  );
  ok(
    tab.isConnected && tab.documentGlobal === window,
    "The source window retained its tab"
  );
  is(
    [...second.gBrowser.tabs].filter(
      candidate => SharedTabs.id(candidate) === id
    ).length,
    1,
    "The destination has only one representation"
  );
});

add_task(
  async function tearing_off_a_shared_tab_keeps_the_source_and_default_home_does_not_duplicate() {
    const url = TEST_ROOT + "page.html?tear-off";
    const tab = BrowserTestUtils.addTab(gBrowser, url);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    gBrowser.selectedTab = tab;
    await SimpleTest.promiseFocus(window);
    const id = SharedTabs.id(tab);
    const globalId =
      tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
    let detached;
    let homeWindow;
    registerCleanupFunction(async () => {
      for (const win of [detached, homeWindow]) {
        if (win && !win.closed) {
          await BrowserTestUtils.closeWindow(win);
        }
      }
      await SharedTabs.closeNow(id);
    });
    const opened = BrowserTestUtils.domWindowOpenedAndLoaded();
    detached = gBrowser.replaceTabWithWindow(tab);
    info("Native detach returned a window: " + !!detached);
    await opened;
    info("The detached window loaded");
    await detached.Hedgehog.ready;
    info("The detached window attached its shared tab set");
    await SimpleTest.promiseFocus(detached);
    await TestUtils.waitForCondition(
      () => SharedTabs.owner(id)?.documentGlobal === detached,
      "The detached window claimed the original tab"
    );
    info("The detached window owns its requested tab");
    is(
      SharedTabs.id(detached.gBrowser.selectedTab),
      id,
      "Tearing off selected the requested logical tab"
    );
    is(
      SharedTabs.owner(id).linkedBrowser.browsingContext.currentWindowGlobal
        .innerWindowId,
      globalId,
      "Tearing off preserved the live document"
    );
    is(
      SharedTabs.localTab(window, id),
      tab,
      "Tearing off left the source mirror in place"
    );
    ok(
      BrowserTestUtils.isVisible(tab) && tab.getBoundingClientRect().width > 1,
      "The source tab remains visible after the detach animation"
    );
    await SpecialPowers.pushPrefEnv({
      set: [
        ["browser.startup.homepage", url + "-home"],
        ["browser.startup.page", 1],
      ],
    });
    const before = gBrowser.visibleTabs.length;
    info("Opening another window with a custom default homepage");
    // The canonical tab set replaces this window's disposable homepage browser.
    // Wait for window startup, rather than a load event on that removed browser.
    const { BrowserWindowTracker } = ChromeUtils.importESModule(
      "resource:///modules/BrowserWindowTracker.sys.mjs"
    );
    const started = TestUtils.topicObserved(
      "browser-delayed-startup-finished",
      win => win === homeWindow
    );
    homeWindow = BrowserWindowTracker.openWindow();
    await started;
    info("The homepage window opened");
    await homeWindow.Hedgehog.ready;
    is(
      gBrowser.visibleTabs.length,
      before,
      "A custom default homepage did not add a tab to another window"
    );
    is(
      homeWindow.gBrowser.visibleTabs.length,
      before,
      "The homepage window shows the same tabs"
    );
    await SpecialPowers.popPrefEnv();
  }
);

add_task(async function bulk_close_removes_logical_records_and_every_mirror() {
  const service = window.Hedgehog.shared;
  const url = TEST_ROOT + "page.html?bulk";
  const tabs = [];
  for (let index = 0; index < 2; index++) {
    const tab = BrowserTestUtils.addTab(gBrowser, url + index);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url + index);
    tabs.push(tab);
  }
  const ids = tabs.map(tab => service.id(tab));
  const other = await openForkWindow();
  await other.Hedgehog.ready;
  registerCleanupFunction(async () => {
    if (!other.closed) {
      await BrowserTestUtils.closeWindow(other);
    }
    for (const id of ids) {
      await service.closeNow(id);
    }
  });
  const otherCount = other.gBrowser.visibleTabs.length;
  gBrowser.removeTabs(tabs, { animate: false });
  await TestUtils.waitForCondition(
    () => tabs.every(tab => !tab.isConnected),
    "Bulk close removed both tabs"
  );
  await TestUtils.waitForCondition(
    () => other.gBrowser.visibleTabs.length === otherCount - 2,
    "Bulk close removed both tabs from the other window"
  );
});

add_task(
  async function undo_closed_shared_tab_restores_one_document_and_its_latest_state() {
    const { SessionStore } = ChromeUtils.importESModule(
      "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs"
    );
    const { SessionWindowUI } = ChromeUtils.importESModule(
      "moz-src:///browser/components/sessionstore/SessionWindowUI.sys.mjs"
    );
    const service = window.Hedgehog.shared;
    const url = TEST_ROOT + "page.html?undo-shared";
    const keep = BrowserTestUtils.addTab(gBrowser, url + "-keep");
    await BrowserTestUtils.browserLoaded(
      keep.linkedBrowser,
      false,
      url + "-keep"
    );
    const tab = BrowserTestUtils.addTab(gBrowser, url);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    const oldId = service.id(tab);
    const keepId = service.id(keep);
    const other = await openForkWindow();
    let restored;
    registerCleanupFunction(async () => {
      if (!other.closed) {
        await BrowserTestUtils.closeWindow(other);
      }
      for (const id of [oldId, keepId, service.id(restored)]) {
        if (id && service.records.has(id)) {
          await service.closeNow(id);
        }
      }
    });
    const owner = service.localTab(other, oldId);
    other.gBrowser.selectedTab = owner;
    await SimpleTest.promiseFocus(other);
    await TestUtils.waitForCondition(
      () => service.owner(oldId) === owner,
      "The other window owns the page"
    );
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "#draft",
      {},
      owner.linkedBrowser
    );
    await SpecialPowers.spawn(owner.linkedBrowser, [], () => {
      const input = content.document.getElementById("draft");
      input.focus();
      input.select();
    });
    for (const character of "last draft before close") {
      await BrowserTestUtils.sendChar(character, owner.linkedBrowser);
    }
    await TestUtils.waitForCondition(
      async () =>
        SpecialPowers.spawn(
          owner.linkedBrowser,
          [],
          () =>
            content.document.getElementById("draft").value ===
            "last draft before close"
        ),
      "Real input reached the owning page"
    );
    await SpecialPowers.spawn(owner.linkedBrowser, [], async () => {
      await new Promise(resolve =>
        content.requestAnimationFrame(() =>
          content.requestAnimationFrame(resolve)
        )
      );
      content.document.activeElement.blur();
      content.scrollTo(0, 450);
      await new Promise(resolve => content.requestAnimationFrame(resolve));
    });
    gBrowser.selectedTab = keep;
    const { TabStateFlusher } = ChromeUtils.importESModule(
      "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs"
    );
    await TabStateFlusher.flush(service.owner(oldId).linkedBrowser);
    // Close the mirror while its real owner is in another window.
    const finalUpdate = BrowserTestUtils.waitForSessionStoreUpdate(owner);
    gBrowser.removeTab(tab);
    await finalUpdate;
    await TestUtils.waitForCondition(
      () => !service.records.has(oldId),
      "Closing the mirror removed the logical tab"
    );
    const closed = SessionStore.getClosedTabData({
      private: false,
      closedTabsFromAllWindows: true,
    }).filter(entry => entry.state.entries.some(item => item.url === url));
    is(
      closed.length,
      1,
      "Only the real page entered native Undo history, without duplicate mirrors"
    );
    is(
      closed[0].state.formdata.id.draft,
      "last draft before close",
      "Undo captured the latest unsaved form state"
    );
    const before = gBrowser.visibleTabs.length;
    const otherBefore = other.gBrowser.visibleTabs.length;
    await SimpleTest.promiseFocus(window);
    SessionWindowUI.restoreLastClosedTabOrWindowOrSession(window);
    restored = gBrowser.selectedTab;
    await TestUtils.waitForCondition(
      () =>
        restored.linkedBrowser.currentURI.spec === url &&
        !restored.hasAttribute("pending") &&
        !restored.hasAttribute("busy"),
      "The native keyboard Undo command restored the page"
    );
    await TestUtils.waitForCondition(
      async () =>
        SpecialPowers.spawn(
          restored.linkedBrowser,
          [],
          () =>
            content.document.getElementById("draft")?.value ===
              "last draft before close" && Math.abs(content.scrollY - 450) < 2
        ),
      "Undo restored input and scroll"
    );
    is(
      gBrowser.visibleTabs.length,
      before + 1,
      "Undo restored exactly one tab"
    );
    is(
      other.gBrowser.visibleTabs.length,
      otherBefore + 1,
      "The other window shows the restored tab once"
    );
  }
);

add_task(
  async function firefox_view_helpers_stay_local_without_extra_visible_tabs() {
    const service = window.Hedgehog.shared;
    const original = gBrowser.selectedTab;
    let other;
    const views = [];
    registerCleanupFunction(async () => {
      for (const [win, view] of views) {
        if (!win.closed && view.isConnected) {
          win.gBrowser.removeTab(view, { animate: false });
          await TestUtils.waitForCondition(
            () => !view.isConnected,
            "The local Firefox View helper closed"
          );
        }
      }
      if (other && !other.closed) {
        await BrowserTestUtils.closeWindow(other);
      }
      if (original.isConnected) {
        gBrowser.selectedTab = original;
      }
    });
    window.FirefoxViewHandler.openTab();
    const firstView = window.FirefoxViewHandler.tab;
    views.push([window, firstView]);
    await TestUtils.waitForCondition(
      () =>
        firstView.linkedBrowser.currentURI.spec === "about:firefoxview" &&
        !firstView.hasAttribute("busy"),
      "The real Firefox View page loaded"
    );
    const tabCount = gBrowser.tabs.length;
    other = await openForkWindow();
    Assert.deepEqual(
      [...other.gBrowser.visibleTabs].map(tab => service.id(tab)).sort(),
      [...gBrowser.visibleTabs].map(tab => service.id(tab)).sort(),
      "Another window has the same visible browsing tabs, without a Firefox View mirror"
    );
    ok(
      ![...other.gBrowser.tabs].some(tab => tab.label === firstView.label),
      "A new normal window has no copy of the helper"
    );
    const otherCount = other.gBrowser.tabs.length;
    other.FirefoxViewHandler.openTab();
    const secondView = other.FirefoxViewHandler.tab;
    views.push([other, secondView]);
    await TestUtils.waitForCondition(
      () =>
        secondView.linkedBrowser.currentURI.spec === "about:firefoxview" &&
        !secondView.hasAttribute("busy"),
      "The second window's own Firefox View loaded"
    );
    is(
      gBrowser.tabs.length,
      tabCount,
      "The second window's Firefox View adds no tab to the first window"
    );
    other.gBrowser.removeTab(secondView, { animate: false });
    await TestUtils.waitForCondition(
      () => !secondView.isConnected,
      "The second Firefox View closed locally"
    );
    ok(
      firstView.isConnected,
      "Closing one Firefox View did not close the other window's helper"
    );
    is(
      other.gBrowser.tabs.length,
      otherCount,
      "Closing the helper did not remove ordinary tabs"
    );
    is(
      gBrowser.tabs.length,
      tabCount,
      "Closing the helper left the first window's tabs alone"
    );
  }
);

add_task(
  async function dragging_a_tab_out_opens_a_window_with_every_tab_and_that_tab_selected() {
    for (const vertical of [false, true]) {
      await SpecialPowers.pushPrefEnv({
        set: [["sidebar.verticalTabs", vertical]],
      });
      await checkDraggingOut(vertical);
      await SpecialPowers.popPrefEnv();
    }
  }
);

async function checkDraggingOut(vertical) {
  const layout = vertical ? "vertical" : "horizontal";
  const base = TEST_ROOT + `page.html?drag-out-${layout}-`;
  const tabs = [];
  for (const name of ["first", "dragged", "last"]) {
    const tab = BrowserTestUtils.addTab(gBrowser, base + name);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, base + name);
    tabs.push(tab);
  }
  const dragged = tabs[1];
  gBrowser.selectedTab = dragged;
  await SimpleTest.promiseFocus(window);
  await promiseFrames();
  const ids = tabs.map(tab => SharedTabs.id(tab));
  const draggedId = ids[1];
  const globalId =
    dragged.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
  const logicalTabs = win =>
    win.gBrowser.tabs.map(tab => SharedTabs.id(tab)).filter(Boolean);
  const sourceTabs = logicalTabs(window);
  let detached;
  const cleanup = async () => {
    if (detached && !detached.closed) {
      await BrowserTestUtils.closeWindow(detached);
    }
    for (const id of ids) {
      await SharedTabs.closeNow(id);
    }
  };
  registerCleanupFunction(cleanup);

  const opened = BrowserTestUtils.waitForNewWindow();
  // Dropping a tab outside any drop target is how a tab is dragged out of the
  // tab strip; this goes through tabbrowser's own drag-end handling. Leave a
  // horizontal strip downwards and a vertical list sideways.
  await EventUtils.synthesizePlainDragAndDrop({
    srcElement: dragged,
    destElement: null,
    stepX: vertical ? 300 : 0,
    stepY: vertical ? 0 : 100,
  });
  detached = await opened;
  await detached.Hedgehog.ready;
  await SimpleTest.promiseFocus(detached);
  await TestUtils.waitForCondition(
    () => SharedTabs.owner(draggedId)?.documentGlobal === detached,
    `The new window took the dragged tab's live page (${layout})`
  );

  Assert.deepEqual(
    logicalTabs(detached),
    sourceTabs,
    `The new window has every tab, in the same order (${layout})`
  );
  is(
    SharedTabs.id(detached.gBrowser.selectedTab),
    draggedId,
    `The dragged tab is the selected tab in the new window (${layout})`
  );
  is(
    SharedTabs.owner(draggedId).linkedBrowser.browsingContext
      .currentWindowGlobal.innerWindowId,
    globalId,
    `The dragged tab kept its live page instead of reloading (${layout})`
  );
  Assert.deepEqual(
    logicalTabs(window),
    sourceTabs,
    `The source window still has every tab, without duplicates (${layout})`
  );
  await cleanup();
}

add_task(async function a_window_that_cannot_picture_a_page_still_gives_it_up() {
  const url = TEST_ROOT + "page.html?stalled";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await SimpleTest.promiseFocus(window);
  gBrowser.selectedTab = tab;
  const id = SharedTabs.id(tab);
  const identity = await SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => content.fixtureIdentity
  );
  const second = await openForkWindow();
  const { capture } = Snapshots;
  // A window hidden on another Space never finishes a picture.
  Snapshots.capture = () => new Promise(() => {});
  registerCleanupFunction(async () => {
    Snapshots.capture = capture;
    if (!second.closed) {
      await BrowserTestUtils.closeWindow(second);
    }
    await SharedTabs.closeNow(id);
  });
  await second.Hedgehog.ready;
  await SimpleTest.promiseFocus(second);
  second.gBrowser.selectedTab = SharedTabs.localTab(second, id);
  await TestUtils.waitForCondition(
    () => SharedTabs.owner(id)?.documentGlobal === second,
    "The focused window takes the page anyway"
  );
  await SimpleTest.promiseFocus(window);
  gBrowser.selectedTab = tab;
  await TestUtils.waitForCondition(
    () => SharedTabs.owner(id)?.documentGlobal === window,
    "A stuck picture does not hold up the next handoff"
  );
  await SpecialPowers.spawn(
    SharedTabs.owner(id).linkedBrowser,
    [identity],
    expected =>
      Assert.equal(content.fixtureIdentity, expected, "The page did not reload")
  );
  Snapshots.capture = capture;
});

add_task(async function closing_every_tab_leaves_one_shared_new_tab() {
  const second = await openForkWindow();
  registerCleanupFunction(async () => {
    if (!second.closed) {
      await BrowserTestUtils.closeWindow(second);
    }
  });
  await second.Hedgehog.ready;
  await SharedTabs.closeNow(...SharedTabs.records.keys());
  is(SharedTabs.records.size, 1, "One shared tab is left");
  const [id] = SharedTabs.records.keys();
  for (const win of [window, second]) {
    Assert.deepEqual(
      win.gBrowser.visibleTabs.map(tab => SharedTabs.id(tab)),
      [id],
      "Each window shows just that New Tab"
    );
  }
});
