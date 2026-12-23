/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Columns showing a live page rather than a screenshot.
function liveColumns(win) {
  return rowColumns(win).filter(column => column.querySelector("browser"));
}

add_task(
  async function explicit_new_tabs_are_independent_and_do_not_add_an_empty_history_entry() {
    const url = TEST_ROOT + "page.html?explicit-new-tab";
    for (const privateWindow of [false, true]) {
      const win = await openForkWindow({ private: privateWindow });
      const service = win.Hedgehog.shared;
      const root = BrowserTestUtils.addTab(win.gBrowser, url);
      await BrowserTestUtils.browserLoaded(root.linkedBrowser, false, url);
      await BrowserTestUtils.switchTab(win.gBrowser, root);
      await win.Hedgehog.columns.enable(root);
      await SimpleTest.promiseFocus(win);
      // Firefox may reuse a preloaded New Tab document without emitting a load.
      const opened = BrowserTestUtils.waitForEvent(
        win.gBrowser.tabContainer,
        "TabOpen"
      );
      EventUtils.synthesizeKey("t", { accelKey: true }, win);
      const fresh = (await opened).target;
      await TestUtils.waitForCondition(
        () => win.gBrowser.selectedTab === fresh && !fresh.hasAttribute("busy"),
        "The explicit New Tab surface is selected and ready"
      );
      await TestUtils.waitForCondition(
        () => BrowserTestUtils.isVisible(fresh),
        "An explicit New Tab command opens outside the column row"
      );
      const destination = url + (privateWindow ? "-private" : "-normal");
      const loaded = BrowserTestUtils.browserLoaded(
        fresh.linkedBrowser,
        false,
        destination
      );
      win.gURLBar.value = destination;
      win.gURLBar.handleCommand();
      await loaded;
      is(
        fresh.linkedBrowser.browsingContext.sessionHistory.count,
        1,
        "The first address-bar navigation replaces the New Tab surface in native history"
      );
      ok(
        !fresh.linkedBrowser.canGoBack && !win.Hedgehog.canBack(),
        "Back neither opens an empty New Tab page nor returns to the previous tab"
      );
      ok(
        BrowserTestUtils.isVisible(fresh),
        "Navigating the new tab does not join the previous column row"
      );
      const next = BrowserTestUtils.browserLoaded(
        fresh.linkedBrowser,
        false,
        destination + "-next"
      );
      win.gURLBar.value = destination + "-next";
      win.gURLBar.handleCommand();
      await next;
      is(
        fresh.linkedBrowser.browsingContext.sessionHistory.count,
        2,
        "Later address-bar navigation retains ordinary page history"
      );
      is(
        fresh.linkedBrowser.browsingContext.sessionHistory.getEntryAtIndex(0)
          .URI.spec,
        destination,
        "The previous destination is the first real page, not New Tab"
      );
      if (!privateWindow) {
        await service.closeNow(service.id(fresh));
        await service.closeNow(
          ...root.splitview.tabs.map(tab => service.id(tab))
        );
      }
      await BrowserTestUtils.closeWindow(win);
    }
  }
);

add_task(async function only_site_created_tabs_join_columns() {
  const url = TEST_ROOT + "page.html?tab-intent";
  for (const privateWindow of [false, true]) {
    const win = await openForkWindow({ private: privateWindow });
    info(
      "Checking link intent in a " +
        (privateWindow ? "private" : "regular") +
        " window"
    );
    const service = win.Hedgehog.shared;
    const parent = BrowserTestUtils.addTab(win.gBrowser, url);
    await BrowserTestUtils.browserLoaded(parent.linkedBrowser, false, url);
    if (win.gBrowser.selectedTab !== parent) {
      await BrowserTestUtils.switchTab(win.gBrowser, parent);
    }
    await SimpleTest.promiseFocus(win);
    info("The parent loaded and is selected");
    await BrowserTestUtils.waitForPaintingUnsuppressed(
      parent.linkedBrowser.browsingContext
    );
    await win.Hedgehog.columns.enable(parent);
    info("The parent is in column mode");
    const modifiers =
      Services.appinfo.OS === "Darwin" ? { metaKey: true } : { ctrlKey: true };
    for (const event of [
      { button: 1 },
      { button: 0, ...modifiers },
      { button: 0, shiftKey: true, ...modifiers },
    ]) {
      if (win.gBrowser.selectedTab !== parent) {
        await BrowserTestUtils.switchTab(win.gBrowser, parent);
      }
      info("Opening a link with " + JSON.stringify(event));
      const tab = await openFromPage(
        parent,
        url.split("?")[0] + "?child",
        event
      );
      ok(
        BrowserTestUtils.isVisible(tab),
        "An explicit link open creates a separate tab in the strip: " +
          JSON.stringify(event)
      );
      if (win.gBrowser.selectedTab !== tab) {
        await BrowserTestUtils.switchTab(win.gBrowser, tab);
      }
      win.document.getElementById("Browser:Back").doCommand();
      await TestUtils.waitForCondition(
        () => win.gBrowser.selectedTab === parent,
        "Explicit link tabs retain Back-to-parent ancestry"
      );
      is(
        rowColumns(win).length,
        1,
        "Explicit link opens do not change the column stack"
      );
      if (privateWindow) {
        win.gBrowser.removeTab(tab, { animate: false });
      } else {
        await service.closeNow(service.id(tab));
      }
    }
    if (win.gBrowser.selectedTab !== parent) {
      await BrowserTestUtils.switchTab(win.gBrowser, parent);
    }
    const destination = url + "-menu";
    const menuOpened = BrowserTestUtils.waitForNewTab(
      win.gBrowser,
      destination,
      true
    );
    win.openLinkIn(destination, "tab", {
      openerBrowser: parent.linkedBrowser,
      triggeringPrincipal: parent.linkedBrowser.contentPrincipal,
      relatedToCurrent: true,
    });
    const menuTab = await menuOpened;
    await TestUtils.waitForCondition(
      () => menuTab.hasAttribute("fadein"),
      "The menu tab has started opening"
    );
    ok(
      BrowserTestUtils.isVisible(menuTab),
      "The browser's explicit open-in-tab API stays outside columns"
    );
    if (privateWindow) {
      win.gBrowser.removeTab(menuTab, { animate: false });
    } else {
      await service.closeNow(service.id(menuTab));
    }
    if (win.gBrowser.selectedTab !== parent) {
      await BrowserTestUtils.switchTab(win.gBrowser, parent);
    }
    const siteTab = await openFromPage(parent, url.split("?")[0] + "?child");
    await TestUtils.waitForCondition(
      () =>
        rowColumns(win).length === 2 &&
        parent.linkedBrowser.docShellIsActive &&
        siteTab.linkedBrowser.docShellIsActive,
      "A site's link joins the row, and both documents stay interactive"
    );
    await BrowserTestUtils.waitForPaintingUnsuppressed(
      siteTab.linkedBrowser.browsingContext
    );
    const scriptURL = url + "-script";
    await SpecialPowers.spawn(
      siteTab.linkedBrowser,
      [scriptURL],
      scriptDestination => {
        content.document.getElementById("child").onclick = event => {
          event.preventDefault();
          content.open(scriptDestination, "_blank");
        };
      }
    );
    for (const explicit of [true, false]) {
      if (win.gBrowser.selectedTab !== siteTab) {
        await BrowserTestUtils.switchTab(win.gBrowser, siteTab);
      }
      const tab = await openFromPage(
        siteTab,
        scriptURL,
        explicit ? modifiers : {}
      );
      if (explicit) {
        ok(
          BrowserTestUtils.isVisible(tab),
          "Modifier-click stays independent even when the site calls window.open"
        );
        is(
          rowColumns(win).length,
          2,
          "Explicit script-assisted opens preserve the column row"
        );
        if (privateWindow) {
          win.gBrowser.removeTab(tab, { animate: false });
        } else {
          await service.closeNow(service.id(tab));
        }
      } else {
        await TestUtils.waitForCondition(
          () => rowColumns(win).length === 3,
          "The site's ordinary window.open extends the row"
        );
        ok(
          tab.splitview?.columns && tab.splitview === parent.splitview,
          "Site-driven script opens join the parent's column row"
        );
      }
    }
    if (!privateWindow) {
      await service.closeNow(
        ...parent.splitview.tabs.map(tab => service.id(tab))
      );
    }
    await BrowserTestUtils.closeWindow(win);
  }
});

add_task(
  async function column_focus_frame_follows_selection_without_resizing_pages() {
    const win = await openForkWindow({ private: true });
    win.resizeTo(1280, 900);
    const url = TEST_ROOT + "page.html?focus-outline";
    const parent = await BrowserTestUtils.openNewForegroundTab(
      win.gBrowser,
      url
    );
    await win.Hedgehog.columns.enable(parent);
    await SimpleTest.promiseFocus(win);
    const child = await openFromPage(parent, url + "-child");
    if (win.gBrowser.selectedTab !== child) {
      await BrowserTestUtils.switchTab(win.gBrowser, child);
    }
    await TestUtils.waitForCondition(
      () =>
        liveColumns(win).length === 2 &&
        parent.linkedBrowser.docShellIsActive &&
        child.linkedBrowser.docShellIsActive,
      "Both columns are live"
    );
    ok(
      parent.splitview.columns && parent.splitview.hasActiveTab,
      "The row shows as active while a child column is selected"
    );
    const container = tab =>
      win.document
        .getElementById(tab.linkedPanel)
        .querySelector(".browserContainer");
    const parentWidth = container(parent).getBoundingClientRect().width;
    const childWidth = container(child).getBoundingClientRect().width;
    // Firefox's split view outlines the selected panel in its focus color.
    const probe = win.document.createElement("div");
    probe.style.color = "var(--focus-outline-color)";
    container(parent).append(probe);
    const focus = win.getComputedStyle(probe).color;
    probe.remove();
    const focused = tab =>
      win.getComputedStyle(
        win.document.getElementById(tab.linkedPanel),
        "::after"
      ).outlineColor;
    is(focused(child), focus, "The selected column has the focus outline");
    isnot(focused(parent), focus, "The other live column does not");
    EventUtils.synthesizeMouseAtCenter(parent.linkedBrowser, {}, win);
    await TestUtils.waitForCondition(
      () => win.gBrowser.selectedTab === parent,
      "Clicking the other live column changes the selection"
    );
    is(focused(parent), focus, "The outline follows the selected column");
    isnot(focused(child), focus, "The previous column loses it");
    is(
      container(parent).getBoundingClientRect().width,
      parentWidth,
      "Focusing the parent does not resize its viewport"
    );
    is(
      container(child).getBoundingClientRect().width,
      childWidth,
      "Focusing the parent does not resize the child's viewport"
    );
  }
);

add_task(async function columns_follow_history_and_keep_child_documents_live() {
  Assert.ok(window.Hedgehog.started, "Fork startup succeeded");
  const url = TEST_ROOT + "page.html";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  gBrowser.selectedTab = tab;
  await SimpleTest.promiseFocus(window);
  const ids = [SharedTabs.id(tab)];
  let other;
  registerCleanupFunction(async () => {
    if (other && !other.closed) {
      await BrowserTestUtils.closeWindow(other);
    }
    if (tab.isConnected) {
      window.Hedgehog.columns.disable(tab);
    }
    for (const id of ids) {
      await SharedTabs.closeNow(id);
    }
  });
  await window.Hedgehog.columns.enable(tab);
  is(rowColumns(window).length, 1, "The first history entry has one column");
  for (const suffix of ["?a", "?b", "?c"]) {
    BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, url + suffix);
    await BrowserTestUtils.browserLoaded(
      tab.linkedBrowser,
      false,
      url + suffix
    );
  }
  await TestUtils.waitForCondition(
    () => rowColumns(window).length === 4,
    "Four native history entries produce four columns"
  );
  await TestUtils.waitForCondition(() => {
    const image = rowColumns(window)[0].querySelector("img");
    return image?.complete && image.naturalWidth > 0;
  }, "The first history column shows the page's own image");
  rowColumns(window)[0].scrollIntoView({ inline: "start" });
  const first = rowColumns(window)[0].getBoundingClientRect();
  ok(
    rowColumns(window)[0].contains(
      document.elementFromPoint(
        first.x + first.width / 2,
        first.y + first.height / 2
      )
    ),
    "The history column is on screen, not hidden behind the tab panels"
  );
  const row = gBrowser.tabpanels;
  row.scrollLeft = 1;
  const position = row.scrollLeft;
  await window.Hedgehog.columns.capture(tab);
  is(row.scrollLeft, position, "Refreshing a screenshot does not jump the row");
  await assertSwipeBackIgnored(window, tab, "Columns disable Back swipes");
  rowColumns(window)[1].click();
  await TestUtils.waitForCondition(
    () => tab.linkedBrowser.currentURI.spec === url + "?a",
    "Clicking a column selected its history entry"
  );
  await TestUtils.waitForCondition(() => {
    const columns = rowColumns(window);
    return (
      columns.length === 4 &&
      columns.slice(2).every(column => !column.querySelector("browser"))
    );
  }, "Forward history retains its columns as placeholders");
  const child = await openFromPage(tab, url + "?child");
  ids.push(SharedTabs.id(child));
  gBrowser.selectedTab = child;
  await TestUtils.waitForCondition(
    () =>
      rowColumns(window).length === 3 &&
      liveColumns(window).length === 2 &&
      tab.linkedBrowser.docShellIsActive &&
      child.linkedBrowser.docShellIsActive,
    "The child replaced the parent's forward branch, and both stay interactive"
  );
  is(
    tab.linkedBrowser.browsingContext.sessionHistory.count,
    2,
    "The parent's stale forward history is gone"
  );
  other = await openForkWindow();
  other.gBrowser.selectedTab = SharedTabs.localTab(other, ids[0]);
  await SimpleTest.promiseFocus(other);
  await TestUtils.waitForCondition(
    () => rowColumns(other).length === 3 && liveColumns(other).length === 2,
    "Another window rebuilds the truncated parent branch and both live documents"
  );
  await BrowserTestUtils.closeWindow(other);
  await SimpleTest.promiseFocus(window);
  await TestUtils.waitForCondition(
    () =>
      tab.linkedBrowser.docShellIsActive &&
      child.linkedBrowser.docShellIsActive &&
      liveColumns(window).length === 2,
    "The original window shows both live documents again"
  );
  rowColumns(window)[0].click();
  await TestUtils.waitForCondition(
    () =>
      tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"),
    "The parent returned before the child's opening entry"
  );
  ok(
    rowColumns(window).at(-1).querySelector("browser"),
    "Going back in the parent leaves the child live"
  );
  const childGlobal =
    child.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
  // A narrow window leaves the child's column mostly off screen.
  rowColumns(window).at(-1).scrollIntoView({ inline: "end" });
  EventUtils.synthesizeMouseAtCenter(child.linkedBrowser, {}, window);
  await TestUtils.waitForCondition(
    () => gBrowser.selectedTab === child,
    "Clicking the child selects it"
  );
  is(
    tab.linkedBrowser.currentURI.spec,
    url,
    "Selecting the child leaves the parent where it is"
  );
  is(
    child.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId,
    childGlobal,
    "The child's live document was not reloaded"
  );
  is(liveColumns(window).length, 2, "Both tabs stay live");
  window.Hedgehog.columns.disable(tab);
  ok(
    BrowserTestUtils.isVisible(child),
    "The child shows as an ordinary tab again"
  );
});

add_task(async function same_document_routes_get_their_own_pictures() {
  const win = await openForkWindow({ private: true });
  const url = TEST_ROOT + "page.html?spa";
  const tab = BrowserTestUtils.addTab(win.gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  win.gBrowser.selectedTab = tab;
  await SimpleTest.promiseFocus(win);
  await win.Hedgehog.columns.enable(tab);
  for (let index = 1; index <= 3; index++) {
    // Sites change routes after a click; Firefox's history skips others.
    await BrowserTestUtils.synthesizeMouse(
      "body",
      0,
      0,
      {},
      tab.linkedBrowser,
      true
    );
    await SpecialPowers.spawn(tab.linkedBrowser, [index], route => {
      content.history.pushState({ route }, "", "?spa-" + route);
      content.document.body.textContent = "Single-page route " + route;
      content.document.body.style.background = `rgb(${route * 50},80,130)`;
    });
    await TestUtils.waitForCondition(
      () => rowColumns(win).length === index + 1,
      "The native same-document entry joined the columns"
    );
    const history = win.Hedgehog.columns.history(tab);
    const key = history.entries[history.index].key;
    await TestUtils.waitForCondition(
      () => Snapshots.get(key)?.blob.size > 0,
      "The new route got its picture when it arrived"
    );
  }
  is(
    rowColumns(win).length,
    4,
    "Four SPA history entries remain four separate columns"
  );
  const images = () =>
    rowColumns(win)
      .slice(0, -1)
      .map(column => column.querySelector("img"));
  await TestUtils.waitForCondition(
    () => images().every(image => image?.complete && image.naturalWidth > 0),
    "Each previous route shows a decoded image"
  );
  for (const route of [1, 2]) {
    const image = images()[route];
    const canvas = document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas"
    );
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    context.drawImage(
      image,
      image.naturalWidth - 20,
      image.naturalHeight / 2,
      1,
      1,
      0,
      0,
      1,
      1
    );
    Assert.deepEqual(
      [...context.getImageData(0, 0, 1, 1).data],
      [route * 50, 80, 130, 255],
      "Route " + route + " retains its own renderer image"
    );
  }
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.history.pushState({}, "", "?spa-unclicked");
    content.history.pushState({}, "", "?spa-last");
  });
  await TestUtils.waitForCondition(
    () => tab.linkedBrowser.currentURI.spec.endsWith("?spa-last"),
    "The page added two routes on its own"
  );
  win.Hedgehog.columns.render(tab);
  is(
    rowColumns(win).length,
    4,
    "Like Firefox's Back, columns skip routes added without user input"
  );
});

add_task(
  async function private_column_rows_close_without_leaving_hidden_children() {
    const win = await openForkWindow({ private: true });
    const url = TEST_ROOT + "page.html?private-columns";
    const root = BrowserTestUtils.addTab(win.gBrowser, url);
    await BrowserTestUtils.browserLoaded(root.linkedBrowser, false, url);
    win.gBrowser.selectedTab = root;
    await SimpleTest.promiseFocus(win);
    await win.Hedgehog.columns.enable(root);
    const child = await openFromPage(root, url + "-child");
    await TestUtils.waitForCondition(
      () => rowColumns(win).length === 2,
      "The private child joined its row"
    );
    win.gBrowser.selectedTab = child;
    win.gBrowser.removeTab(child);
    await TestUtils.waitForCondition(
      () => !root.isConnected && !child.isConnected,
      "Closing the projected private row leaves no orphaned physical child"
    );
  }
);

add_task(
  async function closing_a_column_row_closes_its_members_in_every_window() {
    const url = TEST_ROOT + "page.html";
    const root = BrowserTestUtils.addTab(gBrowser, url + "?row");
    await BrowserTestUtils.browserLoaded(
      root.linkedBrowser,
      false,
      url + "?row"
    );
    gBrowser.selectedTab = root;
    await SimpleTest.promiseFocus(window);
    await window.Hedgehog.columns.enable(root);
    const child = await openFromPage(root, url + "?row-child");
    await TestUtils.waitForCondition(
      () => rowColumns(window).length === 2,
      "The child joined the row"
    );
    const ids = [root, child].map(tab => SharedTabs.id(tab));
    const second = await openForkWindow();
    registerCleanupFunction(async () => {
      if (!second.closed) {
        await BrowserTestUtils.closeWindow(second);
      }
      for (const id of ids) {
        await SharedTabs.closeNow(id);
      }
    });
    await second.Hedgehog.ready;
    await SimpleTest.promiseFocus(second);
    const mirroredRoot = SharedTabs.localTab(second, ids[0]);
    second.gBrowser.selectedTab = mirroredRoot;
    const urls = [url + "?row", url + "?row-child"];
    await TestUtils.waitForCondition(
      () =>
        ids.every((id, i) => {
          const browser = SharedTabs.localTab(second, id)?.linkedBrowser;
          return (
            browser?.docShellIsActive &&
            browser.browsingContext?.currentWindowGlobal?.documentURI?.spec ===
              urls[i]
          );
        }),
      "Both live column documents moved to the new window"
    );
    is(
      liveColumns(second).length,
      2,
      "A different window restores both interactive columns"
    );
    second.gBrowser.removeTab(mirroredRoot);
    await TestUtils.waitForCondition(
      () =>
        ids.every(
          id =>
            !SharedTabs.localTab(window, id) && !SharedTabs.localTab(second, id)
        ),
      "Closing one outer tab closed the entire row in every window"
    );
    ok(
      !second.document
        .getElementById("hedgehog-columns-button")
        .hasAttribute("checked"),
      "The closed row leaves no column layout behind"
    );
  }
);

add_task(async function a_page_moving_to_another_process_keeps_its_last_look() {
  const url = TEST_ROOT + "page.html?process-switch";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  gBrowser.selectedTab = tab;
  await window.Hedgehog.columns.enable(tab);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.querySelector("header").style.background =
      "rgb(200, 40, 90)";
  });
  const other = TEST_ROOT.replace("example.com", "example.org") + "page.html";
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, other);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, other);
  let image;
  await TestUtils.waitForCondition(() => {
    image = rowColumns(window)[0]?.querySelector("img");
    return image?.complete && image.naturalWidth > 0;
  }, "The page left behind shows its picture");
  const canvas = document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas"
  );
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");
  context.drawImage(image, image.naturalWidth - 20, 20, 1, 1, 0, 0, 1, 1);
  Assert.deepEqual(
    [...context.getImageData(0, 0, 1, 1).data],
    [200, 40, 90, 255],
    "The picture shows the page as it was when it was left"
  );
  window.Hedgehog.columns.disable(tab);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_parent_process_page_fills_its_history_column() {
  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "about:preferences"
  );
  const id = window.Hedgehog.shared.id(tab);
  registerCleanupFunction(async () => {
    if (tab.isConnected) {
      window.Hedgehog.columns.disable(tab);
    }
    await window.Hedgehog.shared.closeNow(id);
  });
  ok(
    !tab.linkedBrowser.isRemoteBrowser,
    "Settings renders in the parent process"
  );
  await window.Hedgehog.columns.enable(tab);
  await TestUtils.waitForCondition(
    () => tab.linkedBrowser.clientWidth < 600,
    "Settings has its column width"
  );
  const width = tab.linkedBrowser.clientWidth;
  const next = TEST_ROOT + "page.html?after-settings";
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, next);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, next);
  await TestUtils.waitForCondition(() => {
    const image = rowColumns(window)[0]?.querySelector("img");
    return (
      rowColumns(window).length === 2 &&
      image?.complete &&
      image.naturalWidth > 0
    );
  }, "Settings became a history column with its image");
  const image = rowColumns(window)[0].querySelector("img");
  Assert.lessOrEqual(
    Math.abs(image.naturalWidth / window.devicePixelRatio - width),
    1,
    "The snapshot is the page's own viewport, not an area of the whole window"
  );
  window.Hedgehog.columns.disable(tab);
});

add_task(async function a_row_is_not_a_split_view_in_menus_and_pins_whole() {
  const url = TEST_ROOT + "page.html";
  const other = BrowserTestUtils.addTab(gBrowser, url + "?before-row");
  const root = BrowserTestUtils.addTab(gBrowser, url + "?pinned-row");
  await BrowserTestUtils.browserLoaded(root.linkedBrowser);
  gBrowser.selectedTab = root;
  await SimpleTest.promiseFocus(window);
  await window.Hedgehog.columns.enable(root);
  const child = await openFromPage(root, url + "?pinned-row-child");
  await TestUtils.waitForCondition(() => root.splitview?.tabs.length === 2);
  const menu = document.getElementById("tabContextMenu");
  const shown = BrowserTestUtils.waitForPopupEvent(menu, "shown");
  EventUtils.synthesizeMouseAtCenter(root, { type: "contextmenu" });
  await shown;
  for (const id of [
    "context_separateSplitView",
    "context_reverseSplitView",
    "context_moveSplitViewToNewGroup",
  ]) {
    ok(document.getElementById(id).hidden, `${id} is hidden for a row`);
  }
  const hidden = BrowserTestUtils.waitForPopupEvent(menu, "hidden");
  menu.hidePopup();
  await hidden;
  gBrowser.pinTab(root);
  await TestUtils.waitForCondition(
    () => gBrowser.tabs.indexOf(other) > gBrowser.tabs.indexOf(child),
    "The row's order was recorded"
  );
  is(
    root.splitview?.parentNode,
    gBrowser.pinnedTabsContainer,
    "The row moved to the pinned tabs"
  );
  Assert.deepEqual(root.splitview?.tabs, [root, child], "The row stayed whole");
  const order = [...window.Hedgehog.shared.records.keys()];
  const at = tab => order.indexOf(window.Hedgehog.shared.id(tab));
  is(at(child), at(root) + 1, "The shared order keeps the row together");
  gBrowser.unpinTab(root);
  window.Hedgehog.columns.disable(root);
  for (const tab of [child, root, other]) {
    BrowserTestUtils.removeTab(tab);
  }
});

add_task(async function reopening_a_closed_row_reopens_all_of_it() {
  const { SessionWindowUI } = ChromeUtils.importESModule(
    "moz-src:///browser/components/sessionstore/SessionWindowUI.sys.mjs"
  );
  const url = TEST_ROOT + "page.html";
  const root = BrowserTestUtils.addTab(gBrowser, url + "?reopen-row");
  await BrowserTestUtils.browserLoaded(root.linkedBrowser);
  gBrowser.selectedTab = root;
  await SimpleTest.promiseFocus(window);
  await window.Hedgehog.columns.enable(root);
  const child = await openFromPage(root, url + "?reopen-row-child");
  await TestUtils.waitForCondition(() => root.splitview?.tabs.length === 2);
  const after = BrowserTestUtils.addTab(gBrowser, url + "?after-row");
  await TestUtils.waitForCondition(() => window.Hedgehog.shared.id(after));
  gBrowser.removeTab(child);
  await TestUtils.waitForCondition(
    () => !root.isConnected && !child.isConnected,
    "Closing a column closed its row"
  );
  SessionWindowUI.restoreLastClosedTabOrWindowOrSession(window);
  let row;
  await TestUtils.waitForCondition(() => {
    row =
      gBrowser.selectedTab.splitview?.columns &&
      gBrowser.selectedTab.splitview.tabs;
    return row?.length === 2;
  }, "One Undo reopened the whole row");
  await TestUtils.waitForCondition(
    () =>
      row.map(tab => tab.linkedBrowser.currentURI.spec).join() ===
      [url + "?reopen-row", url + "?reopen-row-child"].join(),
    "The row's pages are back in order and live"
  );
  Assert.less(
    gBrowser.tabs.indexOf(row[1]),
    gBrowser.tabs.indexOf(after),
    "The row is back in its old place, before the tab that followed it"
  );
  window.Hedgehog.columns.disable(row[0]);
  for (const tab of [...row, after]) {
    BrowserTestUtils.removeTab(tab);
  }
});

add_task(async function going_back_never_returns_the_page_to_its_old_column() {
  const win = await openForkWindow();
  const first = TEST_ROOT + "page.html?back-first";
  const second = TEST_ROOT + "page.html?back-second";
  const tab = BrowserTestUtils.addTab(win.gBrowser, first);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, first);
  const service = win.Hedgehog.shared;
  const id = service.id(tab);
  registerCleanupFunction(
    () => service.records.has(id) && service.closeNow(id)
  );
  win.gBrowser.selectedTab = tab;
  await SimpleTest.promiseFocus(win);
  await win.Hedgehog.columns.enable(tab);
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, second);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, second);
  await TestUtils.waitForCondition(
    () => rowColumns(win)[0]?.querySelector("img")?.naturalWidth > 0,
    "The first page's column has its picture"
  );
  // Firefox can commit a traversal's history index a frame after the request,
  // so record every column the page is given, not just the painted ones.
  const panel = win.document.getElementById(tab.linkedPanel);
  const order = () => panel.style.getPropertyValue("--hedgehog-order");
  const orders = [];
  const observer = new win.MutationObserver(records => {
    orders.push(...records.map(record => record.oldValue), panel.style.cssText);
  });
  observer.observe(panel, {
    attributeFilter: ["style"],
    attributeOldValue: true,
  });
  const before = order();
  rowColumns(win)[0].click();
  await TestUtils.waitForCondition(
    () =>
      tab.linkedBrowser.currentURI.spec === first &&
      !panel.querySelector(".hedgehog-snapshot"),
    "The first page is live again and uncovered"
  );
  observer.disconnect();
  const columns = orders
    .map(style => /--hedgehog-order: *(\d+)/.exec(style ?? "")?.[1])
    .filter((value, index, all) => value !== all[index - 1]);
  isnot(order(), before, "The page moved to the first column");
  Assert.deepEqual(
    columns.slice(columns.indexOf(order())),
    [order()],
    "Once moved, the page never returns to its old column"
  );
});
