/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


// A page going full screen, as a video does, and leaving it again.
async function pageFullScreen(win, enter) {
  await SpecialPowers.spawn(win.gBrowser.selectedBrowser, [enter], async on => {
    if (on) {
      content.document.notifyUserGestureActivation();
      await content.document.body.requestFullscreen();
    } else {
      await content.document.exitFullscreen();
    }
  });
  await TestUtils.waitForCondition(
    () =>
      win.fullScreen === enter &&
      (win.outerWidth >= win.screen.width) === enter,
    `The window ${enter ? "fills the screen" : "is windowed again"}`,
    100,
    100
  );
}

function fits(mini, caller) {
  return (
    mini.screenX >= caller.screenX &&
    mini.screenY >= caller.screenY &&
    mini.screenX + mini.outerWidth <= caller.screenX + caller.outerWidth &&
    mini.screenY + mini.outerHeight <= caller.screenY + caller.outerHeight
  );
}

async function assertAttached(mini, caller) {
  await TestUtils.waitForCondition(
    () => fits(mini, caller),
    "The mini sits on its caller"
  );
  const x = mini.screenX;
  caller.moveBy(40, 0);
  await TestUtils.waitForCondition(
    () => mini.screenX === x + 40,
    "The mini follows its caller"
  );
  ok(fits(mini, caller), "The mini is attached to its caller");
}

async function openAttached() {
  const caller = await openForkWindow({
    private: true,
    features: "width=900,height=700",
  });
  caller.restore();
  caller.resizeTo(900, 700);
  caller.moveTo(80, 80);
  const url = TEST_ROOT + "page.html?fullscreen";
  const mini = MiniWindows.open(url, { callerWindow: caller });
  registerCleanupFunction(async () => {
    for (const win of [mini, caller]) {
      if (!win.closed) {
        await BrowserTestUtils.closeWindow(win);
      }
    }
  });
  await TestUtils.waitForCondition(() => mini.Hedgehog, "The mini started");
  await mini.Hedgehog.ready;
  const browser = mini.gBrowser.selectedBrowser;
  await TestUtils.waitForCondition(
    () =>
      browser.currentURI.spec === url && !browser.webProgress.isLoadingDocument,
    "The mini loaded"
  );
  await assertAttached(mini, caller);
  return { mini, caller };
}

add_task(async function a_page_in_an_attached_mini_goes_full_screen_and_back() {
  const { mini, caller } = await openAttached();
  const size = [mini.outerWidth, mini.outerHeight];
  await pageFullScreen(mini, true);
  await pageFullScreen(mini, false);
  await assertAttached(mini, caller);
  await TestUtils.waitForCondition(
    () => mini.outerWidth === size[0] && mini.outerHeight === size[1],
    "The mini has its size back"
  );
});

add_task(async function a_caller_goes_full_screen_and_back_with_its_mini() {
  const { mini, caller } = await openAttached();
  const page = caller.gBrowser.selectedBrowser;
  BrowserTestUtils.startLoadingURIString(page, TEST_ROOT + "page.html");
  await BrowserTestUtils.browserLoaded(page);
  await SimpleTest.promiseFocus(caller);
  page.focus();
  await pageFullScreen(caller, true);
  await pageFullScreen(caller, false);
  await assertAttached(mini, caller);
});
