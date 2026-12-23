/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

add_task(
  async function the_menu_closes_other_windows_and_preserves_live_tabs() {
    const url = TEST_ROOT + "page.html?close-others";
    const tab = BrowserTestUtils.addTab(gBrowser, url);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    gBrowser.selectedTab = tab;
    await SimpleTest.promiseFocus(window);
    const id = SharedTabs.id(tab);
    const globalId =
      tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
    const others = [];
    registerCleanupFunction(async () => {
      for (const win of others) {
        if (!win.closed) {
          await BrowserTestUtils.closeWindow(win);
        }
      }
      await SharedTabs.closeNow(id);
    });
    for (let i = 0; i < 2; i++) {
      const win = await openForkWindow();
      await win.Hedgehog.ready;
      others.push(win);
    }
    const last = others.at(-1);
    last.gBrowser.selectedTab = SharedTabs.localTab(last, id);
    await SimpleTest.promiseFocus(last);
    await TestUtils.waitForCondition(
      () =>
        SharedTabs.localTab(last, id).linkedBrowser.browsingContext
          ?.currentWindowGlobal?.innerWindowId === globalId,
      "The live page moved to a window that will close"
    );
    const closed = Promise.all(
      others.map(win => BrowserTestUtils.domWindowClosed(win))
    );
    await SimpleTest.promiseFocus(window);
    const menuShown = BrowserTestUtils.waitForEvent(
      window.PanelUI.panel,
      "popupshown"
    );
    window.PanelUI.show();
    await menuShown;
    const command = document.getElementById(
      "appMenu-hedgehog-close-other-windows"
    );
    ok(
      command,
      "The command is integrated into Firefox's standard application menu"
    );
    EventUtils.synthesizeMouseAtCenter(command, {}, window);
    await closed;
    ok(
      !window.closed && others.every(win => win.closed),
      "The command kept only its own window"
    );
    is(
      tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId,
      globalId,
      "Closing other windows did not reload the page"
    );
  }
);

add_task(
  async function bulk_closing_a_mini_respects_cancellation_and_preserves_back() {
    const closeOtherWindows = () =>
      document
        .getElementById("appMenu-hedgehog-close-other-windows")
        .doCommand();
    let mini;
    registerCleanupFunction(async () => {
      if (mini && !mini.closed) {
        await SpecialPowers.spawn(mini.gBrowser.selectedBrowser, [], () => {
          content.onbeforeunload = null;
        });
        const closed = BrowserTestUtils.domWindowClosed(mini);
        mini.close();
        await closed;
      }
    });
    await SpecialPowers.pushPrefEnv({
      set: [["dom.require_user_interaction_for_beforeunload", false]],
    });
    const url = TEST_ROOT + "page.html?bulk-mini";
    async function openMini() {
      mini = MiniWindows.open(url, { external: true });
      await TestUtils.waitForCondition(
        () => mini.Hedgehog,
        "The external mini initialized"
      );
      await mini.Hedgehog.ready;
      await TestUtils.waitForCondition(
        () =>
          mini.gBrowser.selectedBrowser.currentURI.spec === url &&
          !mini.gBrowser.selectedBrowser.webProgress.isLoadingDocument,
        "The mini page loaded"
      );
    }
    await openMini();
    await SpecialPowers.spawn(mini.gBrowser.selectedBrowser, [], () => {
      content.onbeforeunload = event => event.preventDefault();
    });
    // beforeunload uses a tab dialog, not the window-modal dialog awaited by
    // promiseAlertDialog's close helper. The synchronous close check has already
    // processed cancellation when tryToCloseWindow returns.
    const cancelled = BrowserTestUtils.promiseAlertDialogOpen("cancel");
    closeOtherWindows();
    await cancelled;
    ok(
      !mini.closed,
      "The bulk command respects the mini's actual unload cancellation"
    );
    await SpecialPowers.spawn(mini.gBrowser.selectedBrowser, [], () => {
      content.onbeforeunload = null;
    });
    let closed = BrowserTestUtils.domWindowClosed(mini);
    let unloaded = BrowserTestUtils.waitForEvent(mini, "unload");
    mini.gBrowser.goBack();
    await Promise.all([closed, unloaded]);
    ok(mini.closed, "Back still closes the mini after a cancelled bulk close");
    await openMini();
    closed = BrowserTestUtils.domWindowClosed(mini);
    unloaded = BrowserTestUtils.waitForEvent(mini, "unload");
    closeOtherWindows();
    await Promise.all([closed, unloaded]);
    ok(mini.closed, "The bulk command closes the mini");
    ok(!window.closed, "The requested Firefox window remains open");
    await SpecialPowers.popPrefEnv();
  }
);
