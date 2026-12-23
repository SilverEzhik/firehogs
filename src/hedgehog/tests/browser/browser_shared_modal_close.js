/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

add_task(
  async function closing_a_selected_shared_tab_waits_for_a_window_modal_dialog() {
    const service = window.Hedgehog.shared;
    const url = TEST_ROOT + "page.html?modal-close";
    await BrowserTestUtils.ensureWindowActivated(window);
    info("The modal-close fixture window is active");
    const keep = await BrowserTestUtils.openNewForegroundTab(
      gBrowser,
      url + "-keep"
    );
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
    const ids = [service.id(keep), service.id(tab)];
    const keepGlobal =
      keep.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
    const originalFlush = service.flushOwners;
    const flushed = Promise.withResolvers();
    const releaseFlush = Promise.withResolvers();
    const promptFinished = Promise.withResolvers();
    let dialog;
    let closing;
    registerCleanupFunction(async () => {
      service.flushOwners = originalFlush;
      releaseFlush.resolve();
      try {
        dialog?.document?.querySelector("dialog")?.cancelDialog();
      } catch {}
      if (closing) {
        await closing;
      }
      for (const id of ids) {
        await service.closeNow(id);
      }
    });
    await BrowserTestUtils.ensureWindowActivated(window);
    info("The modal-close fixture pages are ready");
    // Complete the real flush, but hold its reply until the prompt opens. This
    // reproduces an already-started close overlapping Quit. Starting a remote
    // permitUnload query after the prompt opens would instead wait for the
    // modal's nested loop and never reach the problematic removal boundary.
    service.flushOwners = async function (members) {
      const result = await originalFlush.call(this, members);
      if (members.includes(ids[1])) {
        flushed.resolve();
        await releaseFlush.promise;
      }
      return result;
    };
    gBrowser.removeTab(tab);
    closing = service.queue;
    info("The explicit close has started");
    await flushed.promise;
    info("The native flush completed; opening the overlapping prompt");
    const opened = BrowserTestUtils.promiseAlertDialogOpen();
    executeSoon(() => {
      try {
        Services.prompt.confirmEx(
          window,
          "Firefox window-close regression",
          "Keep this prompt open while a tab closes.",
          Services.prompt.STD_OK_CANCEL_BUTTONS,
          null,
          null,
          null,
          null,
          {}
        );
        promptFinished.resolve();
      } catch (error) {
        promptFinished.reject(error);
      }
    });
    dialog = await opened;
    ok(
      document.documentElement.hasAttribute("window-modal-open"),
      "A real window-modal prompt is open"
    );
    releaseFlush.resolve();
    await TestUtils.waitForTick();
    ok(
      tab.isConnected && !tab.closing,
      "The flushed selected tab remains intact until the prompt closes"
    );
    is(
      gBrowser.selectedTab,
      tab,
      "The modal still has a connected selected tab"
    );
    dialog.document.querySelector("dialog").cancelDialog();
    await promptFinished.promise;
    dialog = null;
    await closing;
    service.flushOwners = originalFlush;
    ok(!tab.isConnected, "The close completes after prompt cancellation");
    ok(
      gBrowser.selectedTab.isConnected &&
        !gBrowser.selectedTab.closing &&
        !!gBrowser.selectedTab.linkedBrowser,
      "Firefox selects a surviving connected browser instead of the destroyed tab"
    );
    gBrowser.selectedTab = keep;
    await TestUtils.waitForCondition(
      () =>
        gBrowser.selectedTab === keep &&
        gBrowser.selectedBrowser === keep.linkedBrowser,
      "The surviving page can still be selected"
    );
    is(
      keep.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId,
      keepGlobal,
      "The surviving page keeps its original live document"
    );
  }
);
