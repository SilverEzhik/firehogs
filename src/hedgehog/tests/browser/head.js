/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

ChromeUtils.defineESModuleGetters(this, {
  GlobalShortcuts: "resource:///modules/hedgehog/GlobalShortcuts.sys.mjs",
  MiniWindows: "resource:///modules/hedgehog/MiniWindows.sys.mjs",
  PeekData: "resource:///modules/hedgehog/PeekData.sys.mjs",
  PinnedHome: "resource:///modules/hedgehog/PinnedHome.sys.mjs",
  SharedTabs: "resource:///modules/hedgehog/SharedTabs.sys.mjs",
  Snapshots: "resource:///modules/hedgehog/Snapshots.sys.mjs",
});

add_setup(async function settle_previous_shared_tab_cleanup() {
  await window.Hedgehog.ready;
  // The harness removes leftover physical tabs between files. Canonical close
  // also flushes the live owner's state and completes through its service queue.
  // Start assertions only once that earlier file's closures have completed.
  await window.Hedgehog.shared.queue;
});

// The test directory served over HTTPS from example.com.
const TEST_ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com"
);

// Forgets every recorded notification.
async function clearPeek() {
  await PeekData.start();
  PeekData.history.clear();
  PeekData.activity.clear();
}

// Resolves after the window has painted twice, so layout has settled.
function promiseFrames(win = window) {
  return new Promise(resolve =>
    win.requestAnimationFrame(() => win.requestAnimationFrame(resolve))
  );
}

// Temporary windows are deliberately absent from SessionStore. Waiting for a
// sessionstore shutdown flush here would wait for an event they never emit.
// Resolves once the native window is gone, so focusing another window
// afterwards is not undone by this one's teardown.
function closeTemporaryBrowser(win) {
  const destroyed = TestUtils.topicObserved("xul-window-destroyed");
  win.close();
  return destroyed;
}

async function openForkWindow(options = {}) {
  const { BrowserWindowTracker } = ChromeUtils.importESModule(
    "resource:///modules/BrowserWindowTracker.sys.mjs"
  );
  const win = await BrowserWindowTracker.promiseOpenWindow({
    openerWindow: window,
    ...options,
  });
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  await win.Hedgehog.ready;
  if (!win.Hedgehog.started) {
    throw new Error("Firehogs startup failed");
  }
  // A shared window adopts an existing document; it need not emit a new page
  // load. BrowserTestUtils.openNewBrowserWindow waits for such a load and can
  // hang when the disposable homepage is replaced before it finishes loading.
  await BrowserTestUtils.ensureWindowActivated(win);
  return win;
}

// Checks that Firefox declines to start a history swipe over the tab, which
// leaves the gesture to scrolling.
async function assertSwipeBackIgnored(win, tab, message) {
  await win.gBrowserInit.idleTasksFinished.promise;
  const rect = tab.linkedBrowser.getBoundingClientRect();
  const mayStart = BrowserTestUtils.waitForEvent(
    win,
    "MozSwipeGestureMayStart"
  );
  win.windowUtils.sendSimpleGestureEvent(
    "MozSwipeGestureMayStart",
    rect.x + 80,
    rect.y + 80,
    win.SimpleGestureEvent.DIRECTION_LEFT,
    0,
    0
  );
  ok(!(await mayStart).defaultPrevented, message);
}

// Clicks the page's target=_blank link, after pointing it at `url`, and
// resolves with the tab it opens. Aims at the link's first line, since a
// narrow column can wrap it.
async function openFromPage(parent, url, event = {}) {
  const opened = BrowserTestUtils.waitForNewTab(
    parent.documentGlobal.gBrowser,
    url,
    true
  );
  await BrowserTestUtils.waitForPaintingUnsuppressed(
    parent.linkedBrowser.browsingContext
  );
  const point = await SpecialPowers.spawn(
    parent.linkedBrowser,
    [url],
    async href => {
      const link = content.document.getElementById("child");
      link.href = href;
      link.scrollIntoView({ block: "center", inline: "center" });
      await new Promise(resolve =>
        content.requestAnimationFrame(() =>
          content.requestAnimationFrame(resolve)
        )
      );
      const line = link.getClientRects()[0];
      const bounds = link.getBoundingClientRect();
      return {
        x: line.x + line.width / 2 - bounds.x,
        y: line.y + line.height / 2 - bounds.y,
      };
    }
  );
  await BrowserTestUtils.synthesizeMouse(
    "#child",
    point.x,
    point.y,
    event,
    parent.linkedBrowser
  );
  const tab = await opened;
  // A new tab stays hidden until Firefox starts its opening animation.
  await TestUtils.waitForCondition(
    () => tab.hasAttribute("fadein"),
    "The new tab has started opening"
  );
  return tab;
}

// The row's columns, left to right: live panels and history screenshots.
function rowColumns(win) {
  return [...win.gBrowser.tabpanels.children]
    .filter(node =>
      node.matches(".split-view-panel-active, .hedgehog-column-static")
    )
    .sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x);
}
