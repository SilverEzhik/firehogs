/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The bundled FireMonkey loads scripts from the scripts folder and follows
// edits and deletions there.
const FOLDER_PREF = "browser.hedgehog.userscripts.folder";

function script(value) {
  return `// ==UserScript==
// @name        Firehogs folder test
// @match       https://example.com/*
// @run-at      document-start
// ==/UserScript==
document.documentElement.dataset.folderScript = "${value}";
`;
}

async function marker(browser) {
  BrowserTestUtils.startLoadingURIString(
    browser,
    TEST_ROOT + "page.html?userscripts"
  );
  await BrowserTestUtils.browserLoaded(browser);
  return SpecialPowers.spawn(
    browser,
    [],
    () => content.document.documentElement.dataset.folderScript ?? null
  );
}

async function waitForMarker(browser, expected) {
  let value;
  await TestUtils.waitForCondition(
    async () => (value = await marker(browser)) === expected,
    `the page should show ${expected}`,
    250,
    80
  );
  is(value, expected, `the page shows ${expected}`);
}

// Built-in add-ons are left out of the extensions menu, so the button has to
// be on the toolbar.
add_task(async function button_is_on_the_toolbar() {
  const placement = CustomizableUI.getPlacementOfWidget(
    "firemonkey_eros_man-browser-action"
  );
  is(
    placement?.area,
    CustomizableUI.AREA_NAVBAR,
    "FireMonkey's button is on the toolbar"
  );
});

add_task(async function scripts_follow_the_folder() {
  const folder = PathUtils.join(
    PathUtils.tempDir,
    `firehogs-userscripts-${Date.now()}`
  );
  const file = PathUtils.join(folder, "test.user.js");
  await IOUtils.makeDirectory(folder);
  registerCleanupFunction(async () => {
    Services.prefs.clearUserPref(FOLDER_PREF);
    await IOUtils.remove(folder, { recursive: true });
  });

  await IOUtils.writeUTF8(file, script("1"));
  Services.prefs.setStringPref(FOLDER_PREF, folder);

  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    await waitForMarker(browser, "1");

    // Edits reach the page through the folder watcher, not the pref change.
    await IOUtils.writeUTF8(file, script("2"));
    await waitForMarker(browser, "2");

    // Most editors save by renaming a new file over the old one.
    const saved = PathUtils.join(folder, ".test.user.js.tmp");
    await IOUtils.writeUTF8(saved, script("3"));
    await IOUtils.move(saved, file);
    await waitForMarker(browser, "3");

    await IOUtils.remove(file);
    await waitForMarker(browser, null);
  });
});
