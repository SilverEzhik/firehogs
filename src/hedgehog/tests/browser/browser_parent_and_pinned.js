/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

add_task(async function back_at_child_history_root_returns_to_parent() {
  Assert.ok(window.Hedgehog.started, "Fork startup succeeded");
  const url = TEST_ROOT + "page.html";
  const parent = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(parent.linkedBrowser, false, url);
  gBrowser.selectedTab = parent;
  await SimpleTest.promiseFocus(window);
  const child = gBrowser.addTrustedTab(url + "?child", {
    relatedToCurrent: true,
  });
  await BrowserTestUtils.browserLoaded(
    child.linkedBrowser,
    false,
    url + "?child"
  );
  gBrowser.selectedTab = child;
  await TestUtils.waitForCondition(
    () => !document.getElementById("Browser:Back").hasAttribute("disabled"),
    "A parent enables Back even at the native history root"
  );
  const closed = BrowserTestUtils.waitForTabClosing(child);
  gBrowser.goBack();
  await closed;
  is(gBrowser.selectedTab, parent, "Back selected the parent");
  await SharedTabs.closeNow(SharedTabs.id(parent));
});

add_task(
  async function addons_opened_from_settings_returns_to_settings_with_back() {
    const service = window.Hedgehog.shared;
    const parent = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const parentId = service.id(parent);
    let child;
    registerCleanupFunction(async () => {
      for (const id of [service.id(child), parentId]) {
        await service.closeNow(id);
      }
    });
    await BrowserTestUtils.switchTab(gBrowser, parent);
    const initialized = BrowserTestUtils.waitForContentEvent(
      parent.linkedBrowser,
      "Initialized"
    );
    BrowserTestUtils.startLoadingURIString(
      parent.linkedBrowser,
      "about:preferences"
    );
    await initialized;
    await SimpleTest.promiseFocus(window);
    const settingsURL = parent.linkedBrowser.currentURI.spec;
    await SpecialPowers.spawn(parent.linkedBrowser, [], () =>
      content.document.getElementById("addonsButton").scrollIntoView()
    );
    const opened = BrowserTestUtils.waitForNewTab(
      gBrowser,
      "about:addons",
      true
    );
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "#addonsButton",
      {},
      parent.linkedBrowser
    );
    child = await opened;
    ok(
      !document.getElementById("Browser:Back").hasAttribute("disabled"),
      "Add-ons enables Back at its history root"
    );
    const closed = BrowserTestUtils.waitForTabClosing(child);
    gBrowser.goBack();
    await closed;
    await TestUtils.waitForCondition(
      () => !child.isConnected,
      "Back closed the Add-ons tab"
    );
    is(
      gBrowser.selectedTab,
      parent,
      "Back returns to the original Settings tab"
    );
    is(
      parent.linkedBrowser.currentURI.spec,
      settingsURL,
      "The Settings page is retained"
    );
  }
);

add_task(async function closing_pinned_tab_resets_original_url() {
  const url = TEST_ROOT + "page.html";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  // Pin while the first load is in flight; the requested URL is the home.
  gBrowser.pinTab(tab);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  const id = SharedTabs.id(tab);
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, url + "?away");
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url + "?away");
  const home = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  gBrowser.removeTab(tab);
  await home;
  ok(tab.isConnected && tab.pinned, "Close retained the pinned tab");
  is(
    tab.linkedBrowser.currentURI.spec,
    url,
    "Close reset the original pinned URL"
  );
  await TestUtils.waitForCondition(
    () => !tab.linkedBrowser.canGoBack,
    "Back cannot undo the reset"
  );
  gBrowser.selectedTab = tab;
  BrowserTestUtils.startLoadingURIString(
    tab.linkedBrowser,
    url + "?keyboard-away"
  );
  await BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    url + "?keyboard-away"
  );
  const keyboardHome = BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    url
  );
  EventUtils.synthesizeKey("w", { accelKey: true });
  await keyboardHome;
  ok(
    tab.pinned && gBrowser.selectedTab === tab,
    "Cmd-W resets the pin instead of selecting an unrelated tab"
  );
  is(
    tab.linkedBrowser.currentURI.spec,
    url,
    "The keyboard close command returned to the pinned home"
  );
  gBrowser.unpinTab(tab);
  ok(!tab.pinned, "An explicit unpin leaves the tab ordinary");
  await SharedTabs.closeNow(id);
});

add_task(
  async function middle_click_in_a_private_window_keeps_ancestry_local() {
    const tabURLs = () =>
      gBrowser.tabs.map(tab => tab.linkedBrowser.currentURI.spec);
    const normalURLs = tabURLs();
    const win = await openForkWindow({ private: true });
    const url = TEST_ROOT + "page.html";
    const parent = BrowserTestUtils.addTab(win.gBrowser, url);
    await BrowserTestUtils.browserLoaded(parent.linkedBrowser, false, url);
    // Wait for the async tab switcher before dispatching a real content click.
    // A loaded background browser can still be covered by the previous tab.
    await BrowserTestUtils.switchTab(win.gBrowser, parent);
    await SimpleTest.promiseFocus(win);
    await BrowserTestUtils.waitForPaintingUnsuppressed(
      parent.linkedBrowser.browsingContext
    );
    const clickPoint = await SpecialPowers.spawn(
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
        // A wrapped inline link's bounding-box center can fall between its lines.
        const rect = link.getClientRects()[0];
        const bounds = link.getBoundingClientRect();
        Assert.equal(
          content.document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2
          ),
          link,
          "The middle-click link is visible and receives input after earlier small-window tests"
        );
        return {
          x: rect.x + rect.width / 2 - bounds.x,
          y: rect.y + rect.height / 2 - bounds.y,
        };
      }
    );
    const opened = BrowserTestUtils.waitForNewTab(
      win.gBrowser,
      url + "?child",
      true
    );
    await BrowserTestUtils.synthesizeMouse(
      "#child",
      clickPoint.x,
      clickPoint.y,
      { button: 1 },
      parent.linkedBrowser
    );
    const child = await opened;
    win.gBrowser.selectedTab = child;
    await TestUtils.waitForCondition(
      () =>
        !win.document.getElementById("Browser:Back").hasAttribute("disabled"),
      "Back is enabled at the private child's history root"
    );
    const closed = BrowserTestUtils.waitForTabClosing(child);
    win.gBrowser.goBack();
    await closed;
    await TestUtils.waitForCondition(
      () => !child.isConnected,
      "The native private-tab close animation finished"
    );
    is(
      win.gBrowser.selectedTab,
      parent,
      "Private Back closes the child and returns to its parent"
    );
    ok(
      parent.isConnected && !child.isConnected,
      "The private parent survives the child closure"
    );
    Assert.deepEqual(
      tabURLs(),
      normalURLs,
      "Private ancestry and closure never changed normal tabs"
    );
  }
);
