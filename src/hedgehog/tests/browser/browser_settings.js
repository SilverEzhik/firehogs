/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

async function checkSettings(redesign) {
  const names = ["columnWidth", "hideSingleTab"];
  const previousShortcuts = ["focus", "copy"].map(name =>
    Services.prefs.getStringPref("browser.hedgehog.shortcut." + name, "")
  );
  if (GlobalShortcuts.native) {
    registerCleanupFunction(() =>
      GlobalShortcuts.configure(...previousShortcuts)
    );
  }
  const initialValues = {
    hideSingleTab: true,
    columnWidth: 430,
  };
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.settings-redesign.enabled", redesign],
      ["browser.settings-redesign.tabsBrowsing.enabled", false],
      ...names.map(name => ["browser.hedgehog." + name, initialValues[name]]),
    ],
  });
  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "about:preferences#hedgehog"
  );
  registerCleanupFunction(async () => {
    const service = window.Hedgehog.shared;
    const id = service.id(tab);
    await service.closeNow(id);
  });
  await SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    async () => {
      const doc = content.document;
      const control = id => doc.getElementById("setting-control-hedgehog" + id);
      await ContentTaskUtils.waitForCondition(
        () => control("ColumnWidth")?.controlEl,
        "The fork's settings loaded"
      );
      const pane = doc.querySelector(
        'setting-pane[data-category="paneHedgehog"]'
      );
      Assert.ok(
        !pane.hidden && pane.getBoundingClientRect().width > 0,
        "The settings pane is visible"
      );
      const category = doc.getElementById("category-hedgehog");
      await ContentTaskUtils.waitForCondition(
        () => category.textContent === "Tabs and windows",
        "The category is labelled"
      );
      Assert.ok(
        category.getAttribute("iconsrc").endsWith("/Hedgehog.svg"),
        "The category uses the hedgehog icon"
      );
      Assert.equal(
        doc.location.hash,
        "#hedgehog",
        "The custom pane has a stable deep link"
      );
      await content.wrappedJSObject.gotoPref("panePrivacy");
      Assert.ok(
        pane.hidden,
        "The custom settings do not remain on another category"
      );
      // The host is not itself a button; activate the same shadow button as a user.
      category.shadowRoot.querySelector("button").click();
      await ContentTaskUtils.waitForCondition(
        () => !pane.hidden,
        "Sidebar navigation reopens the custom pane"
      );
      const change = async (id, value) => {
        const element = control(id).controlEl;
        if (typeof value === "boolean") {
          if (element.checked !== value) {
            element.click();
          }
        } else {
          element.value = String(value);
          element.dispatchEvent(new content.Event("change", { bubbles: true }));
        }
        await control(id).updateComplete;
      };
      await change("ColumnWidth", 510);
      await change("HideSingleTab", false);
      Assert.equal(
        Services.prefs.getIntPref("browser.hedgehog.columnWidth"),
        510,
        "The column width applies"
      );
      Assert.equal(
        Services.prefs.getBoolPref("browser.hedgehog.hideSingleTab"),
        false,
        "The tab-bar choice applies"
      );
      await change("ColumnWidth", 2000);
      Assert.equal(
        Services.prefs.getIntPref("browser.hedgehog.columnWidth"),
        510,
        "An out-of-range width is refused"
      );
    }
  );
  if (GlobalShortcuts.native) {
    await checkShortcutRecorder(tab.linkedBrowser);
  }
  await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    const search = content.document.getElementById("searchInput");
    search.value = "Miller column width";
    search.dispatchEvent(new content.Event("input", { bubbles: true }));
    await ContentTaskUtils.waitForCondition(
      () => content.document.location.hash === "#searchResults",
      "Firefox Settings search entered its normal results category"
    );
    const width = content.document.getElementById(
      "setting-control-hedgehogColumnWidth"
    );
    await ContentTaskUtils.waitForCondition(
      () => width.getBoundingClientRect().width > 0,
      "The matching custom setting is visible in Settings search results"
    );
  });
  await window.Hedgehog.shared.closeNow(window.Hedgehog.shared.id(tab));
  await SpecialPowers.popPrefEnv();
  if (GlobalShortcuts.native) {
    GlobalShortcuts.configure(...previousShortcuts);
  }
}

async function checkShortcutRecorder(browser) {
  const edit = name =>
    SpecialPowers.spawn(browser, [name], async shortcut => {
      const row = content.document.getElementById(
        "hedgehogShortcut-" + shortcut
      ).shadowRoot;
      row.querySelector(".change").click();
      Assert.notEqual(
        content.getComputedStyle(row.querySelector(".newKey")).display,
        "none",
        "Edit shows the new key field"
      );
      await ContentTaskUtils.waitForCondition(
        () => row.activeElement === row.querySelector(".newKey"),
        "The new key field has focus"
      );
    });
  const state = name =>
    SpecialPowers.spawn(browser, [name], async shortcut => {
      const row = content.document.getElementById(
        "hedgehogShortcut-" + shortcut
      ).shadowRoot;
      await row.querySelector(".currentShortcut").updateComplete;
      return {
        editing:
          content.getComputedStyle(row.querySelector(".newKey")).display !==
          "none",
        current: row.querySelector(".currentShortcut").value,
        pressed: row.querySelector(".newKey").value,
        message: row.querySelector(".text-deemphasized").textContent,
        pref: Services.prefs.getStringPref(
          "browser.hedgehog.shortcut." + shortcut,
          ""
        ),
      };
    });
  const initialCopy = (await state("copy")).pref;
  const held = { ctrlKey: true, altKey: true, shiftKey: true };
  const press = (key, modifiers = {}) =>
    EventUtils.synthesizeKey(key, modifiers, browser.contentWindow);

  await edit("focus");
  press("k", held);
  let focus = await state("focus");
  ok(!focus.editing, "Pressing the keys finishes recording");
  is(
    focus.pref,
    "6656 KeyK ⌃⌥⇧K",
    "The recorded shortcut applies immediately"
  );
  is(focus.current, "⌃⌥⇧K", "The row shows the shortcut with Mac symbols");

  await edit("copy");
  press("KEY_Escape");
  let copy = await state("copy");
  ok(!copy.editing, "Escape ends recording");
  is(copy.pref, initialCopy, "Escape leaves the shortcut unchanged");

  await edit("copy");
  press("k", held);
  copy = await state("copy");
  is(copy.pref, initialCopy, "A shortcut already used for focus is refused");
  ok(copy.message.length, `The row explains why: ${copy.message}`);

  await edit("copy");
  press("j", held);
  copy = await state("copy");
  is(
    copy.pref,
    "6656 KeyJ ⌃⌥⇧J",
    "The copy shortcut also applies when recorded"
  );
  is(copy.message, "", "A successful change clears the earlier message");

  await SpecialPowers.spawn(browser, [], () => {
    content.document
      .getElementById("hedgehogShortcut-copy")
      .shadowRoot.querySelector(".clear")
      .click();
  });
  copy = await state("copy");
  is(copy.pref, "", "Clear removes the shortcut");
  is(copy.current, "", "A cleared shortcut shows the empty field");

  await edit("focus");
  press("KEY_Tab", { shiftKey: true });
  ok(!(await state("focus")).editing, "Shift-Tab ends recording");

  await edit("focus");
  await SpecialPowers.spawn(browser, [], async () => {
    await content.wrappedJSObject.gotoPref("panePrivacy");
    await ContentTaskUtils.waitForCondition(
      () =>
        content.getComputedStyle(
          content.document
            .getElementById("hedgehogShortcut-focus")
            .shadowRoot.querySelector(".newKey")
        ).display === "none",
      "Leaving the custom pane ends keyboard capture"
    );
    await content.wrappedJSObject.gotoPref("paneHedgehog");
  });
}

add_task(
  async function redesigned_preferences_expose_and_validate_tab_settings() {
    await checkSettings(true);
  }
);

add_task(async function classic_preferences_expose_and_validate_tab_settings() {
  await checkSettings(false);
});

add_task(
  async function one_private_tab_hides_the_toolbar_and_a_second_restores_it() {
    // One-tab mode hides the horizontal tab strip; vertical tabs have none.
    await SpecialPowers.pushPrefEnv({ set: [["sidebar.verticalTabs", false]] });
    const win = await openForkWindow({ private: true });
    await SpecialPowers.pushPrefEnv({
      set: [["browser.hedgehog.hideSingleTab", true]],
    });
    const toolbar = win.document.getElementById("TabsToolbar");
    await TestUtils.waitForCondition(
      () => BrowserTestUtils.isHidden(toolbar),
      "One private tab hides the tab bar"
    );
    const second = win.gBrowser.addTrustedTab("about:blank");
    await TestUtils.waitForCondition(
      () => BrowserTestUtils.isVisible(toolbar),
      "Two private tabs show the tab bar"
    );
    win.gBrowser.removeTab(second, { animate: false });
    const only = win.gBrowser.selectedTab;
    win.gBrowser.pinTab(only);
    await TestUtils.waitForCondition(
      () => BrowserTestUtils.isHidden(toolbar),
      "A sole pinned tab also hides the tab bar"
    );
    win.gBrowser.unpinTab(only);
  }
);

add_task(async function fork_defaults_keep_the_full_address() {
  const defaults = Services.prefs.getDefaultBranch("");
  ok(
    !defaults.getBoolPref("browser.urlbar.trimURLs"),
    "Firefox displays the complete URL by default"
  );
  ok(
    !defaults.getBoolPref("browser.warnOnQuitShortcut"),
    "Command-Q has no shortcut confirmation by default"
  );
  ok(
    !defaults.getBoolPref("browser.urlbar.trimHttps"),
    "HTTPS is not separately trimmed"
  );
});
