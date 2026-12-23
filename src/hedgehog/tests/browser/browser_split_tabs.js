/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

add_task(async function native_split_view_is_shared_by_every_window() {
  const service = window.Hedgehog.shared;
  Assert.ok(window.Hedgehog.started, "Fork startup succeeded");
  const url = TEST_ROOT + "page.html";
  const urls = [url + "?left", url + "?right"];
  const tabs = [];
  for (const pageURL of urls) {
    const tab = BrowserTestUtils.addTab(gBrowser, pageURL);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, pageURL);
    tabs.push(tab);
  }
  const ids = tabs.map(tab => service.id(tab));
  registerCleanupFunction(async () => {
    for (const id of ids) {
      await service.closeNow(id);
    }
  });
  await SimpleTest.promiseFocus(window);
  gBrowser.selectedTab = tabs[0];
  gBrowser.addTabSplitView(tabs);
  await TestUtils.waitForCondition(
    () => tabs[0].splitview && tabs[0].splitview === tabs[1].splitview,
    "Firefox's split view pairs the tabs"
  );
  for (const tab of tabs) {
    ok(tab.linkedBrowser.docShellIsActive, "Both sides stay active");
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      Assert.equal(
        content.document.visibilityState,
        "visible",
        "The page itself is active, including the unselected side"
      );
    });
  }
  const globals = tabs.map(
    tab => tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId
  );

  const other = await openForkWindow();
  const mirrors = ids.map(id => service.localTab(other, id));
  ok(
    mirrors[0].splitview && mirrors[0].splitview === mirrors[1].splitview,
    "A new window shows the pair as its own split view"
  );
  other.gBrowser.selectedTab = mirrors[0];
  await SimpleTest.promiseFocus(other);
  const documentIn = tab =>
    tab.linkedBrowser.browsingContext?.currentWindowGlobal;
  await TestUtils.waitForCondition(
    () =>
      mirrors.every(
        (mirror, i) => documentIn(mirror)?.documentURI?.spec === urls[i]
      ),
    "Both split documents moved to the focused window"
  );
  Assert.deepEqual(
    mirrors.map(mirror => documentIn(mirror).innerWindowId),
    globals,
    "Moving the pair did not reload either document"
  );
  const footers = mirrors
    .map(mirror =>
      other.document
        .getElementById(mirror.linkedPanel)
        ?.querySelector(".address-footer-uri")
    )
    .filter(Boolean)
    .map(footer => footer.textContent);
  ok(
    footers.length && footers.every(text => text === "example.com"),
    "Split footers show the moved pages, not blank copies"
  );

  mirrors[0].splitview.unsplitTabs();
  await TestUtils.waitForCondition(
    () => !tabs[0].splitview && !tabs[1].splitview,
    "Separating the split in one window separates it everywhere"
  );
  await BrowserTestUtils.closeWindow(other);
  await SimpleTest.promiseFocus(window);

  gBrowser.addTabSplitView(tabs);
  await TestUtils.waitForCondition(
    () => tabs[0].splitview && tabs[0].splitview === tabs[1].splitview,
    "The tabs split again"
  );
  gBrowser.selectedTab = tabs[0];
  const columnsButton = document.getElementById("hedgehog-columns-button");
  columnsButton.doCommand();
  await TestUtils.waitForCondition(
    () => tabs[0].splitview?.columns && columnsButton.hasAttribute("checked"),
    "Entering columns turns the split into a column row"
  );
});
