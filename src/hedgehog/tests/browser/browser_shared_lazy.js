/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

add_task(async function unloaded_tab_moves_without_restoring_the_source() {
  Assert.ok(window.Hedgehog.started, "Fork startup succeeded");
  const url = TEST_ROOT + "page.html?lazy";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  const id = SharedTabs.id(tab);
  await gBrowser.prepareDiscardBrowser(tab);
  ok(gBrowser.discardBrowser(tab), "The background page was unloaded");
  ok(tab.hasAttribute("pending"), "The source is a lazy tab");
  const second = await openForkWindow();
  registerCleanupFunction(async () => {
    if (!second.closed) {
      await BrowserTestUtils.closeWindow(second);
    }
    await SharedTabs.closeNow(id);
  });
  await second.Hedgehog.ready;
  Assert.ok(second.Hedgehog.started, "Fork startup succeeded");
  await SimpleTest.promiseFocus(second);
  const mirror = SharedTabs.localTab(second, id);
  second.gBrowser.selectedTab = mirror;
  await TestUtils.waitForCondition(
    () =>
      mirror.linkedBrowser.currentURI.spec === url &&
      !mirror.hasAttribute("pending"),
    "Selecting the destination restored the cached page"
  );
  ok(
    tab.hasAttribute("pending"),
    "The source was never reinserted or reloaded"
  );
  ok(tab.isConnected, "The source window keeps the tab");
  await BrowserTestUtils.closeWindow(second);
});
