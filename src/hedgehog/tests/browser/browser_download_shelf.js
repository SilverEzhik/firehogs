/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const shelf = () => window.Hedgehog.downloadShelf;
const shelfElement = () => document.getElementById("hedgehog-download-shelf");
const itemButtons = () => [
  ...shelfElement().querySelectorAll(".hedgehog-download-main"),
];
const label = (button, part) =>
  button.querySelector(`.hedgehog-download-${part}`).getAttribute("value");
const names = () => itemButtons().map(button => label(button, "name"));
const itemButton = name =>
  itemButtons().find(button => label(button, "name") === name);

async function addDownload(name, { start = true } = {}) {
  const folder = await IOUtils.createUniqueDirectory(
    PathUtils.tempDir,
    "hedgehog-shelf"
  );
  const download = await Downloads.createDownload({
    source: TEST_ROOT + "page.html",
    target: PathUtils.join(folder, name),
  });
  download.launch = async () => {
    download.launched = true;
  };
  const list = await Downloads.getList(Downloads.PUBLIC);
  await list.add(download);
  registerCleanupFunction(async () => {
    await list.remove(download);
    await download.finalize(true);
    await IOUtils.remove(folder, { recursive: true });
  });
  if (start) {
    await download.start();
  }
  return download;
}

async function opened() {
  await TestUtils.waitForCondition(async () => {
    if (!shelf().isOpen || shelfElement().hidden) {
      return false;
    }
    const height = shelfElement().getBoundingClientRect().height;
    await promiseFrames();
    return (
      height > 0 && height === shelfElement().getBoundingClientRect().height
    );
  }, "The shelf finishes opening");
}

async function closed() {
  await TestUtils.waitForCondition(
    () => shelfElement().hidden,
    "The shelf finishes closing"
  );
}

add_task(async function new_downloads_appear_newest_first_without_the_panel() {
  ok(shelfElement().hidden, "The shelf starts hidden");
  await addDownload("first.txt");
  await TestUtils.waitForCondition(
    () => shelf().isOpen && names().length === 1,
    "A new download opens the shelf"
  );
  await addDownload("second.txt");
  await TestUtils.waitForCondition(
    () => names().length === 2,
    "The second download joins the shelf"
  );
  Assert.deepEqual(
    names(),
    ["second.txt", "first.txt"],
    "The newest download is leftmost"
  );
  ok(!DownloadsPanel.isPanelShowing, "The downloads panel does not open");
  is(
    label(itemButton("second.txt"), "status"),
    "",
    "A complete item shows only its name"
  );
  await opened();
  Assert.greaterOrEqual(
    shelfElement().getBoundingClientRect().top,
    document.getElementById("browser").getBoundingClientRect().bottom,
    "The shelf sits under the page"
  );
});

add_task(
  async function opening_every_item_closes_the_shelf_when_the_mouse_leaves() {
    const shown = names();
    const downloads = (
      await (await Downloads.getList(Downloads.PUBLIC)).getAll()
    ).filter(download =>
      shown.includes(PathUtils.filename(download.target.path))
    );
    for (const button of itemButtons()) {
      EventUtils.synthesizeMouseAtCenter(button, {});
    }
    ok(
      downloads.length === shown.length &&
        downloads.every(download => download.launched),
      "Clicking a complete item opens its file"
    );
    EventUtils.synthesizeMouseAtCenter(
      document.getElementById("hedgehog-download-items"),
      { type: "mousemove" }
    );
    ok(shelf().isOpen, "Moving within the shelf keeps it open");
    EventUtils.synthesizeMouseAtCenter(document.getElementById("urlbar"), {
      type: "mousemove",
    });
    await closed();
    is(names().length, 0, "Closing drops finished downloads");
  }
);

add_task(async function closing_keeps_unfinished_downloads() {
  await addDownload("done.txt");
  const pending = await addDownload("pending.txt", { start: false });
  await TestUtils.waitForCondition(
    () => names().length === 2,
    "Both downloads are on the shelf"
  );
  await opened();
  EventUtils.synthesizeMouseAtCenter(
    document.getElementById("hedgehog-download-close"),
    {}
  );
  await closed();
  Assert.deepEqual(
    names(),
    ["pending.txt"],
    "The unfinished download stays for the next opening"
  );
  await addDownload("next.txt");
  await TestUtils.waitForCondition(
    () => shelf().isOpen && names().length === 2,
    "The next download reopens the shelf"
  );
  await opened();
  EventUtils.synthesizeMouseAtCenter(itemButton("pending.txt"), {});
  ok(
    pending.launchWhenSucceeded,
    "Clicking an unfinished item sets Open When Done"
  );
  is(
    label(itemButton("pending.txt"), "status"),
    "Starting…",
    "The status uses Firefox's wording"
  );
});

add_task(
  async function show_all_opens_the_downloads_page_and_closes_the_shelf() {
    await opened();
    // Show All reuses an empty tab, so start from a page.
    const page = await BrowserTestUtils.openNewForegroundTab(
      gBrowser,
      TEST_ROOT + "page.html?shelf"
    );
    EventUtils.synthesizeMouseAtCenter(
      document.getElementById("hedgehog-download-show-all"),
      {}
    );
    await TestUtils.waitForCondition(
      () => gBrowser.selectedBrowser.currentURI.spec === "about:downloads",
      "Show All selects the downloads page"
    );
    const tab = gBrowser.selectedTab;
    await closed();
    is(
      gBrowser.selectedTab,
      tab,
      "The downloads page stays selected after the shelf closes"
    );
    BrowserCommands.downloadsUI();
    is(
      gBrowser.tabs.filter(
        other => other.linkedBrowser.currentURI.spec === "about:downloads"
      ).length,
      1,
      "The downloads command reuses the open downloads page"
    );
    const service = window.Hedgehog.shared;
    for (const member of [tab, page]) {
      await service.enqueue(() => service.closeNow(service.id(member)));
    }
  }
);
