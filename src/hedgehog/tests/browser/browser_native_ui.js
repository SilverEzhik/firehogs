/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

add_task(
  async function standard_menu_and_column_button_are_the_primary_controls() {
    is(
      Services.prefs.getDefaultBranch("").getBoolPref("sidebar.verticalTabs"),
      false,
      "Horizontal tabs stay Firefox's default"
    );
    const navBar = CustomizableUI.getWidgetIdsInArea("nav-bar");
    const order = [
      "sidebar-button",
      "back-button",
      "forward-button",
      "stop-reload-button",
      "urlbar-container",
    ].map(id => navBar.indexOf(id));
    ok(
      order.every((index, i) => index >= 0 && (!i || index > order[i - 1])),
      "A new profile gets Firefox's toolbar layout: " + navBar.join(", ")
    );
    const win = await openForkWindow({ private: true });
    const menuShown = BrowserTestUtils.waitForEvent(
      win.PanelUI.panel,
      "popupshown"
    );
    win.PanelUI.show();
    await menuShown;
    const closeOthers = win.document.getElementById(
      "appMenu-hedgehog-close-other-windows"
    );
    ok(
      BrowserTestUtils.isVisible(closeOthers),
      "Close other windows is visible in the standard hamburger menu"
    );
    const menuHidden = BrowserTestUtils.waitForEvent(
      win.PanelUI.panel,
      "popuphidden"
    );
    win.PanelUI.hide();
    await menuHidden;
    const url = TEST_ROOT + "page.html?toolbar-columns";
    const tab = BrowserTestUtils.addTab(win.gBrowser, url);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    win.gBrowser.selectedTab = tab;
    await SimpleTest.promiseFocus(win);
    const button = win.document.getElementById("hedgehog-columns-button");
    ok(
      BrowserTestUtils.isVisible(button) &&
        button.getBoundingClientRect().width > 0,
      "The current-tab column toggle is a visible toolbar button"
    );
    isnot(
      win.getComputedStyle(button).listStyleImage,
      "none",
      "The toolbar toggle has an icon"
    );
    EventUtils.synthesizeMouseAtCenter(button, {}, win);
    await TestUtils.waitForCondition(
      () => button.hasAttribute("checked"),
      "The actual toolbar command enabled column mode and reflected its state"
    );
    ok(
      win.gBrowser.tabpanels.hasAttribute("hedgehog-columns"),
      "The button renders the current tab as columns"
    );
    EventUtils.synthesizeMouseAtCenter(button, {}, win);
    await TestUtils.waitForCondition(
      () => !button.hasAttribute("checked"),
      "The same button returns the current tab to ordinary browsing"
    );
    is(
      win.gBrowser.selectedTab,
      tab,
      "Toggling the layout retains the current tab"
    );
    const background = BrowserTestUtils.addTab(
      win.gBrowser,
      url + "-background"
    );
    await BrowserTestUtils.browserLoaded(
      background.linkedBrowser,
      false,
      url + "-background"
    );
    const popup = win.document.getElementById("tabContextMenu");
    await BrowserTestUtils.ensureWindowActivated(win);
    await TestUtils.waitForCondition(() => {
      const rect = background.getBoundingClientRect();
      return (
        win.document
          .elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
          ?.closest(".tabbrowser-tab") === background
      );
    }, "The background tab is painted and receives the context click");
    const shown = BrowserTestUtils.waitForEvent(popup, "popupshown");
    if (Services.appinfo.OS === "Darwin" && !Services.env.get("MOZ_HEADLESS")) {
      // Cocoa menus need a native click, rather than a standalone DOM contextmenu.
      EventUtils.synthesizeNativeMouseEvent({
        type: "click",
        button: 2,
        target: background,
        atCenter: true,
        win,
      });
    } else {
      EventUtils.synthesizeMouseAtCenter(
        background,
        { type: "contextmenu", button: 2 },
        win
      );
    }
    await shown;
    const contextToggle = win.document.getElementById(
      "context-hedgehog-columns"
    );
    ok(
      BrowserTestUtils.isVisible(contextToggle),
      "The tab context menu also exposes the column command"
    );
    popup.activateItem(contextToggle);
    await TestUtils.waitForCondition(
      () =>
        win.gBrowser.selectedTab === background &&
        button.hasAttribute("checked"),
      "The context command selects its target and shows it as columns"
    );
    await BrowserTestUtils.switchTab(win.gBrowser, tab);
    ok(
      !button.hasAttribute("checked"),
      "The command did not change the previously selected tab after popup cleanup"
    );
  }
);

add_task(
  async function vertical_tabs_keep_shared_documents_splits_columns_and_private_isolation() {
    await SpecialPowers.pushPrefEnv({
      set: [
        ["sidebar.revamp", true],
        ["sidebar.verticalTabs", true],
        ["sidebar.animation.enabled", false],
      ],
    });
    await TestUtils.waitForCondition(
      () => gBrowser.tabContainer.verticalMode,
      "The normal tab strip moved into the vertical sidebar"
    );
    const service = window.Hedgehog.shared;
    const url = TEST_ROOT + "page.html";
    const ids = [];
    const windows = [];
    registerCleanupFunction(async () => {
      for (const win of windows) {
        if (!win.closed) {
          await BrowserTestUtils.closeWindow(win);
        }
      }
      for (const id of ids) {
        const owner = service.owner(id);
        if (owner?.pinned) {
          owner.documentGlobal.gBrowser.unpinTab(owner);
        }
        await service.closeNow(id);
      }
    });
    const tabs = [];
    for (const query of ["?vertical-first", "?vertical-second"]) {
      const tab = BrowserTestUtils.addTab(gBrowser, url + query);
      await BrowserTestUtils.browserLoaded(
        tab.linkedBrowser,
        false,
        url + query
      );
      tabs.push(tab);
      ids.push(service.id(tab));
    }
    gBrowser.selectedTab = tabs[0];
    await SimpleTest.promiseFocus(window);
    gBrowser.addTabSplitView(tabs);
    await TestUtils.waitForCondition(
      () => tabs[0].splitview && tabs[0].splitview === tabs[1].splitview,
      "Split pages work with the vertical strip"
    );
    ok(
      tabs.every(tab => tab.linkedBrowser.docShellIsActive),
      "Both split documents stay active"
    );
    const globalIds = tabs.map(
      tab => tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId
    );
    const other = await openForkWindow();
    windows.push(other);
    await TestUtils.waitForCondition(
      () => other.gBrowser.tabContainer.verticalMode,
      "New windows inherit the chosen vertical layout"
    );
    const documents = () =>
      ids.map(
        id =>
          service.localTab(other, id)?.linkedBrowser.browsingContext
            ?.currentWindowGlobal?.innerWindowId
      );
    other.gBrowser.selectedTab = service.localTab(other, ids[0]);
    await SimpleTest.promiseFocus(other);
    await TestUtils.waitForCondition(
      () => documents().every((id, i) => id === globalIds[i]),
      "Selecting the vertical mirror moved both original split documents"
    );
    const root = service.localTab(other, ids[0]);
    const button = other.document.getElementById("hedgehog-columns-button");
    button.doCommand();
    await TestUtils.waitForCondition(
      () => button.hasAttribute("checked"),
      "The toolbar button put the tab in column mode"
    );
    ok(
      other.gBrowser.tabpanels.hasAttribute("hedgehog-columns"),
      "Column mode works alongside vertical tabs"
    );
    await TestUtils.waitForCondition(
      () => root.splitview?.columns,
      "Changing layout turned the split pair into a column row"
    );
    const child = await openFromPage(root, url + "?child");
    ids.push(service.id(child));
    await TestUtils.waitForCondition(
      () => child.splitview === root.splitview,
      "The child joins the row"
    );
    ok(
      root.linkedBrowser.docShellIsActive &&
        child.linkedBrowser.docShellIsActive,
      "Parent and child stay interactive in the row"
    );
    const privateWindow = await openForkWindow({ private: true });
    windows.push(privateWindow);
    await TestUtils.waitForCondition(
      () => privateWindow.gBrowser.tabContainer.verticalMode,
      "Private windows also support vertical tabs"
    );
    ok(
      privateWindow.gBrowser.tabs.every(
        tab => !tab.linkedBrowser.currentURI.spec.startsWith(url)
      ),
      "Vertical private tabs remain separate from the persistent normal set"
    );
  }
);
