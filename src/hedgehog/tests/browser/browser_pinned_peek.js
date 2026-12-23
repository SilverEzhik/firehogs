/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

add_task(async function pinned_peek_shows_the_original_pinned_pages_feed() {
  Assert.ok(window.Hedgehog.started, "Fork startup succeeded");
  const service = window.Hedgehog.shared;
  const peek = window.Hedgehog.peek;
  const url = TEST_ROOT + "page.html?original-feed";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  gBrowser.pinTab(tab);
  const id = service.id(tab);
  registerCleanupFunction(async () => {
    peek.hide();
    if (tab.isConnected) {
      gBrowser.unpinTab(tab);
    }
    await service.closeNow(id);
  });
  BrowserTestUtils.startLoadingURIString(
    tab.linkedBrowser,
    "https://example.org/"
  );
  await BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    "https://example.org/"
  );
  const shown = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
  await peek.show(tab);
  await shown;
  const cards = [...peek.panel.querySelectorAll(".hedgehog-peek-item")];
  is(
    cards[0]?.getAttribute("href"),
    "https://example.com/post",
    "Navigating away still shows the original pinned page's feed"
  );
  is(
    cards[0].querySelector("strong").textContent,
    "First & latest",
    "RSS entities decode correctly"
  );
  is(
    cards[0].querySelector("p").textContent,
    "Post content",
    "Feed markup becomes inert text"
  );
  is(
    cards[1].querySelector("p").textContent,
    "Back & Forward > Home",
    "Nested HTML entities decode and script content stays out of feed summaries"
  );
  const hidden = BrowserTestUtils.waitForEvent(peek.panel, "popuphidden");
  peek.hide();
  await hidden;
});

async function checkRealNotificationPeek(systemBackend) {
  const service = window.Hedgehog.shared;
  await SpecialPowers.pushPrefEnv({
    set: [
      ["alerts.useSystemBackend", systemBackend],
      ["browser.alerts.capture.enabled", true],
    ],
  });
  const url = TEST_ROOT + "page.html?notification";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  gBrowser.selectedTab = tab;
  await SimpleTest.promiseFocus(window);
  gBrowser.pinTab(tab);
  const id = service.id(tab);
  const principal = PeekData.principal(tab);
  await SpecialPowers.pushPermissions([
    {
      type: "desktop-notification",
      allow: true,
      context: {
        url: principal.URI.spec,
        originAttributes: principal.originAttributes,
      },
    },
  ]);
  const title = systemBackend
    ? "Firefox fork macOS notification fixture"
    : "Firefox fork notification fixture";
  const otherTitle = title + " from another site";
  const otherURL =
    getRootDirectory(gTestPath).replace(
      "chrome://mochitests/content",
      "https://example.org"
    ) + "page.html?other-notification";
  const otherTab = BrowserTestUtils.addTab(gBrowser, otherURL);
  await BrowserTestUtils.browserLoaded(otherTab.linkedBrowser, false, otherURL);
  const otherId = service.id(otherTab);
  const otherPrincipal = otherTab.linkedBrowser.contentPrincipal;
  await SpecialPowers.pushPermissions([
    {
      type: "desktop-notification",
      allow: true,
      context: {
        url: otherPrincipal.URI.spec,
        originAttributes: otherPrincipal.originAttributes,
      },
    },
  ]);
  let name;
  let otherName;
  registerCleanupFunction(async () => {
    window.Hedgehog.peek.panel.hidePopup();
    for (const alertName of [name, otherName]) {
      if (alertName) {
        Cc["@mozilla.org/alerts-service;1"]
          .getService(Ci.nsIAlertsService)
          .closeAlert(alertName);
      }
    }
    await service.closeNow(otherId);
    await clearPeek();
    for (const alertWindow of Services.wm.getEnumerator("alert:alert")) {
      alertWindow.close();
    }
    if (tab.isConnected) {
      gBrowser.unpinTab(tab);
    }
    await service.closeNow(id);
    await clearPeek();
  });
  const notify = async (browser, notificationTitle) => {
    const shown = TestUtils.topicObserved(
      "web-notification-shown",
      subject =>
        subject.QueryInterface(Ci.nsIAlertNotification).title ===
        notificationTitle
    );
    await SpecialPowers.spawn(browser, [notificationTitle], async text => {
      const notification = new content.Notification(text, {
        body: "Delivered through Firefox's native alert service",
      });
      content.wrappedJSObject.forkNotification = notification;
      await new Promise((resolve, reject) => {
        notification.onshow = resolve;
        notification.onerror = () =>
          reject(new Error("Firefox could not show the notification"));
      });
    });
    const [subject] = await shown;
    return subject.QueryInterface(Ci.nsIAlertNotification).name;
  };
  otherName = await notify(otherTab.linkedBrowser, otherTitle);
  name = await notify(tab.linkedBrowser, title);
  const peek = window.Hedgehog.peek;
  const popup = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
  await peek.show(tab);
  await popup;
  ok(
    peek.panel
      .querySelector(".hedgehog-peek-item")
      ?.textContent.includes(title),
    "The peek panel renders the delivered notification"
  );
  ok(
    !peek.panel.textContent.includes(otherTitle),
    "Another site's notifications stay out"
  );
  ok(
    !peek.panel.textContent.includes("First & latest"),
    "Allowed notifications take precedence over the page's feed"
  );
  is(
    peek.panel.querySelectorAll("button").length,
    0,
    "Activity has no extra control buttons"
  );
  ok(
    !peek.panel.textContent.includes("example.com"),
    "Activity omits URL chrome"
  );
  await clearPeek();
  const hidden = BrowserTestUtils.waitForEvent(peek.panel, "popuphidden");
  await peek.show(tab);
  await hidden;
  peek.panel.hidePopup();
  const closed = TestUtils.topicObserved(
    "web-notification-closed",
    alert => alert.QueryInterface(Ci.nsIAlertNotification).name === name
  );
  await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    content.wrappedJSObject.forkNotification.close()
  );
  await closed;
  name = null;
  await SpecialPowers.spawn(otherTab.linkedBrowser, [], () =>
    content.wrappedJSObject.forkNotification.close()
  );
  otherName = null;
}

add_task(async function real_web_notifications_reach_the_pinned_peek_panel() {
  await checkRealNotificationPeek(false);
});

add_task(async function macos_web_notifications_reach_the_pinned_peek_panel() {
  if (Services.appinfo.OS !== "Darwin" || Services.env.get("MOZ_HEADLESS")) {
    return;
  }
  await checkRealNotificationPeek(true);
});

add_task(
  async function a_late_private_feed_cannot_repopulate_activity_after_private_windows_close() {
    const feed =
      getRootDirectory(gTestPath).replace(
        "chrome://mochitests/content",
        "https://example.org"
      ) + "slow-feed.sjs?";
    await fetch(feed + "reset-private");
    const url = feed + "page-private";
    const windows = [];
    registerCleanupFunction(async () => {
      await fetch(feed + "release-private");
      for (const win of windows) {
        if (!win.closed) {
          await BrowserTestUtils.closeWindow(win);
        }
      }
    });
    const openPin = async () => {
      const win = await openForkWindow({ private: true });
      windows.push(win);
      const tab = BrowserTestUtils.addTab(win.gBrowser, url);
      await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
      win.gBrowser.pinTab(tab);
      return { win, tab };
    };
    const first = await openPin();
    const pending = PeekData.get(first.tab, window);
    await TestUtils.waitForCondition(
      async () =>
        (await (await fetch(feed + "started-private")).text()) === "1",
      "The private feed request started"
    );
    const exited = TestUtils.topicObserved("last-pb-context-exited");
    await BrowserTestUtils.closeWindow(first.win);
    await exited;
    await fetch(feed + "release-private");
    await pending;
    const second = await openPin();
    const peek = second.win.Hedgehog.peek;
    const shown = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
    await peek.show(second.tab);
    await shown;
    ok(
      peek.panel.textContent.includes("Fresh post") &&
        !peek.panel.textContent.includes("Late post"),
      "The late result did not recreate private activity after the last private context exited"
    );
    peek.hide();
    await BrowserTestUtils.closeWindow(second.win);
  }
);

add_task(
  async function peek_feed_items_navigate_their_original_pin_even_when_another_tab_is_selected() {
    const service = window.Hedgehog.shared;
    const url = TEST_ROOT + "page.html?peek-parent";
    const post = "https://example.com/post";
    const pin = BrowserTestUtils.addTab(gBrowser, url, { userContextId: 3 });
    await BrowserTestUtils.browserLoaded(pin.linkedBrowser, false, url);
    gBrowser.pinTab(pin);
    const id = service.id(pin);
    registerCleanupFunction(async () => {
      window.Hedgehog.peek.hide();
      if (pin.isConnected) {
        gBrowser.unpinTab(pin);
      }
      await service.closeNow(id);
    });
    const principal = PeekData.principal(pin);
    await SpecialPowers.pushPermissions([
      {
        type: "desktop-notification",
        allow: false,
        context: {
          url: principal.URI.spec,
          originAttributes: principal.originAttributes,
        },
      },
    ]);
    gBrowser.selectedTab = [...gBrowser.tabs].find(
      tab => tab !== pin && !tab.pinned
    );
    const peek = window.Hedgehog.peek;
    peek.hide();
    await TestUtils.waitForCondition(
      () => peek.panel.state === "closed",
      "Any earlier Peek has closed"
    );
    const popup = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
    await peek.show(pin);
    await popup;
    const count = gBrowser.tabs.length;
    const loaded = BrowserTestUtils.browserLoaded(
      pin.linkedBrowser,
      false,
      post
    );
    EventUtils.synthesizeMouseAtCenter(
      peek.panel.querySelector(".hedgehog-peek-item"),
      {},
      window
    );
    await loaded;
    is(gBrowser.selectedTab, pin, "The item selects the originating pin");
    is(
      pin.linkedBrowser.currentURI.spec,
      post,
      "The feed item opens inside the pin"
    );
    is(gBrowser.tabs.length, count, "The item creates no extra tab");
    ok(pin.pinned, "Opening the item keeps the tab pinned");
    is(pin.userContextId, 3, "The item remains in the pin's container");
    const home = BrowserTestUtils.browserLoaded(pin.linkedBrowser, false, url);
    gBrowser.removeTab(pin);
    await home;
    ok(
      pin.isConnected && pin.pinned,
      "Closing the pin after opening an item resets it to its original home"
    );
  }
);

add_task(async function unpinning_or_closing_cancels_pending_and_open_peeks() {
  const service = window.Hedgehog.shared;
  const peek = window.Hedgehog.peek;
  peek.hide();
  await TestUtils.waitForCondition(
    () => peek.panel.state === "closed",
    "The lifecycle fixture starts with a closed panel"
  );
  const feed = TEST_ROOT + "slow-feed.sjs?";
  const actions = ["unpin", "close"];
  const tabs = [];
  const ids = new WeakMap();
  registerCleanupFunction(async () => {
    for (const action of actions) {
      await fetch(feed + "release-" + action);
    }
    peek.hide();
    for (const tab of tabs) {
      if (tab.isConnected) {
        gBrowser.unpinTab(tab);
      }
      const id = ids.get(tab);
      if (id && service.records.has(id)) {
        await service.closeNow(id);
      }
    }
  });
  for (const action of actions) {
    await fetch(feed + "reset-" + action);
    const url = feed + "page-" + action;
    const tab = BrowserTestUtils.addTab(gBrowser, url);
    tabs.push(tab);
    ids.set(tab, service.id(tab));
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    gBrowser.pinTab(tab);
    const showing = peek.show(tab);
    await TestUtils.waitForCondition(
      async () =>
        (await (await fetch(feed + "started-" + action)).text()) === "1",
      "The feed lookup is pending"
    );
    is(peek.panel.state, "closed", "Pending discovery adds no loading UI");
    if (action === "unpin") {
      gBrowser.unpinTab(tab);
    } else {
      await service.closeNow(ids.get(tab));
    }
    await fetch(feed + "release-" + action);
    await showing;
    is(
      peek.panel.state,
      "closed",
      `${action} cancels discovery and a late result cannot open activity`
    );
    await peek.show(tab);
    is(
      peek.panel.state,
      "closed",
      `An explicit late show cannot open a ${action === "unpin" ? "non-pinned" : "closed"} tab`
    );
  }
});

add_task(
  async function a_sole_pin_can_open_peek_from_the_standard_menu_with_its_tab_bar_hidden() {
    await SpecialPowers.pushPrefEnv({
      set: [
        ["sidebar.verticalTabs", false],
        ["browser.hedgehog.hideSingleTab", true],
      ],
    });
    const win = await openForkWindow({ private: true });
    registerCleanupFunction(async () => {
      win.Hedgehog?.peek.hide();
      if (!win.closed) {
        await BrowserTestUtils.closeWindow(win);
      }
    });
    const tab = win.gBrowser.selectedTab;
    const url = TEST_ROOT + "page.html?sole-pin-peek";
    const loaded = BrowserTestUtils.browserLoaded(
      tab.linkedBrowser,
      false,
      url
    );
    BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, url);
    await loaded;
    win.gBrowser.pinTab(tab);
    const principal = PeekData.principal(tab);
    await SpecialPowers.pushPermissions([
      {
        type: "desktop-notification",
        allow: false,
        context: {
          url: principal.URI.spec,
          originAttributes: principal.originAttributes,
        },
      },
    ]);
    await TestUtils.waitForCondition(
      () =>
        !BrowserTestUtils.isVisible(win.document.getElementById("TabsToolbar")),
      "The sole pin still hides its horizontal tab bar"
    );
    const menuShown = BrowserTestUtils.waitForEvent(
      win.PanelUI.panel,
      "popupshown"
    );
    win.PanelUI.show();
    await menuShown;
    const command = win.document.getElementById("appMenu-hedgehog-peek");
    ok(
      BrowserTestUtils.isVisible(command),
      "A sole pin has an accessible Peek command in the standard hamburger menu"
    );
    const peek = win.Hedgehog.peek;
    const peekShown = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
    const menuHidden = BrowserTestUtils.waitForEvent(
      win.PanelUI.panel,
      "popuphidden"
    );
    EventUtils.synthesizeMouseAtCenter(command, {}, win);
    await menuHidden;
    await peekShown;
    is(
      peek.panel.anchorNode,
      win.document.getElementById("urlbar"),
      "A hidden tab strip uses the visible address bar as Peek's anchor"
    );
    await TestUtils.waitForCondition(
      () => peek.panel.querySelector(".hedgehog-peek-item"),
      "The sole pin's RSS activity loads"
    );
    ok(
      peek.panel.textContent.includes("First & latest"),
      "The standard menu opens the actual pinned activity panel"
    );
    const hidden = BrowserTestUtils.waitForEvent(peek.panel, "popuphidden");
    peek.hide();
    await hidden;
    win.gBrowser.unpinTab(tab);
    const reopened = BrowserTestUtils.waitForEvent(
      win.PanelUI.panel,
      "popupshown"
    );
    win.PanelUI.show();
    await reopened;
    await TestUtils.waitForCondition(
      () => !BrowserTestUtils.isVisible(command),
      "Ordinary tabs do not expose a pinned Peek command"
    );
    const closedMenu = BrowserTestUtils.waitForEvent(
      win.PanelUI.panel,
      "popuphidden"
    );
    win.PanelUI.hide();
    await closedMenu;
  }
);

add_task(
  async function pinned_activity_owns_hover_and_remains_clickable_in_both_tab_layouts() {
    if (Services.appinfo.OS === "Darwin" && !Services.env.get("MOZ_HEADLESS")) {
      await EventUtils.promiseNativeMouseEvent({
        type: "mousemove",
        screenX: 0,
        screenY: 0,
        win: window,
      });
    }
    await SpecialPowers.pushPrefEnv({
      set: [
        ["browser.tabs.hoverPreview.enabled", true],
        ["browser.hedgehog.hideSingleTab", false],
        ["ui.tooltip.delay_ms", 0],
      ],
    });
    for (const vertical of [false, true]) {
      await SpecialPowers.pushPrefEnv({
        set: [["sidebar.verticalTabs", vertical]],
      });
      const win = await openForkWindow({ private: true });
      const pin = win.gBrowser.selectedTab;
      const url = TEST_ROOT + "page.html?hover-layout=" + vertical;
      const loaded = BrowserTestUtils.browserLoaded(
        pin.linkedBrowser,
        false,
        url
      );
      BrowserTestUtils.startLoadingURIString(pin.linkedBrowser, url);
      await loaded;
      win.gBrowser.pinTab(pin);
      const ordinary = win.gBrowser.addTrustedTab("about:blank");
      win.gBrowser.selectedTab = ordinary;
      await SimpleTest.promiseFocus(win);
      await promiseFrames(win);
      const peek = win.Hedgehog.peek;
      const thumbnail = win.document.getElementById("tab-preview-panel");
      let thumbnailFlashed = false;
      const noteFlash = () => {
        thumbnailFlashed = true;
      };
      thumbnail.addEventListener("popupshowing", noteFlash);
      const shown = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
      EventUtils.synthesizeMouseAtCenter(pin, { type: "mousemove" }, win);
      await shown;
      await TestUtils.waitForCondition(
        () => peek.panel.querySelector(".hedgehog-peek-item"),
        "The hovered pin loaded its feed"
      );
      thumbnail.removeEventListener("popupshowing", noteFlash);
      ok(
        !thumbnailFlashed,
        `The thumbnail did not show while the feed was looked up (${vertical ? "vertical" : "horizontal"})`
      );
      is(
        thumbnail.state,
        "closed",
        `Pinned activity excludes Firefox's thumbnail (${vertical ? "vertical" : "horizontal"})`
      );
      const directPreview = BrowserTestUtils.waitForEvent(
        thumbnail,
        "popupshown"
      );
      EventUtils.synthesizeMouseAtCenter(ordinary, { type: "mousemove" }, win);
      await directPreview;
      is(
        peek.panel.state,
        "closed",
        "Moving directly from a pin to an ordinary tab dismisses activity"
      );
      win.gBrowser.tabContainer.previewPanel.deactivate(null, { force: true });
      const returnToPin = BrowserTestUtils.waitForEvent(
        peek.panel,
        "popupshown"
      );
      EventUtils.synthesizeMouseAtCenter(pin, { type: "mousemove" }, win);
      await returnToPin;
      await TestUtils.waitForCondition(
        () => peek.panel.querySelector(".hedgehog-peek-item"),
        "Returning to the pin restores its activity"
      );
      const item = peek.panel.querySelector(".hedgehog-peek-item");
      EventUtils.synthesizeMouseAtCenter(item, { type: "mousemove" }, win);
      await TestUtils.waitForCondition(
        () => peek.panel.matches(":hover"),
        "The pointer entered the activity panel"
      );
      SimpleTest.requestFlakyTimeout(
        "Wait past the anchor's close deadline to verify panel pointer retention"
      );
      await new Promise(resolve => win.setTimeout(resolve, 550));
      is(
        peek.panel.state,
        "open",
        "Leaving the pin for an activity card keeps the panel open"
      );
      const loadedItem = BrowserTestUtils.browserLoaded(
        pin.linkedBrowser,
        false,
        "https://example.com/post"
      );
      EventUtils.synthesizeMouseAtCenter(item, {}, win);
      await loadedItem;
      is(
        pin.linkedBrowser.currentURI.spec,
        "https://example.com/post",
        "A real pointer click opens the feed item in its pin"
      );
      is(
        win.gBrowser.tabs.length,
        2,
        "Opening a card leaves the existing tab count unchanged"
      );
      await TestUtils.waitForCondition(
        () => peek.panel.state === "closed",
        "Clicking an item closes activity"
      );
      const previewShown = BrowserTestUtils.waitForEvent(
        thumbnail,
        "popupshown"
      );
      EventUtils.synthesizeMouseAtCenter(ordinary, { type: "mousemove" }, win);
      await previewShown;
      is(
        thumbnail.state,
        "open",
        "Ordinary tabs retain Firefox's native hover thumbnail"
      );
      win.gBrowser.tabContainer.previewPanel.deactivate(null, { force: true });
      await BrowserTestUtils.closeWindow(win);
      await SpecialPowers.popPrefEnv();
    }
  }
);

add_task(
  async function diagonal_pointer_paths_preserve_peek_across_neighboring_tabs() {
    if (Services.appinfo.OS === "Darwin" && !Services.env.get("MOZ_HEADLESS")) {
      await EventUtils.promiseNativeMouseEvent({
        type: "mousemove",
        screenX: 0,
        screenY: 0,
        win: window,
      });
    }
    await SpecialPowers.pushPrefEnv({
      set: [
        ["browser.tabs.hoverPreview.enabled", true],
        ["browser.hedgehog.hideSingleTab", false],
        ["ui.tooltip.delay_ms", 0],
      ],
    });
    for (const vertical of [false, true]) {
      await SpecialPowers.pushPrefEnv({
        set: [["sidebar.verticalTabs", vertical]],
      });
      const win = await openForkWindow({
        private: true,
        features: "width=900,height=760",
      });
      registerCleanupFunction(async () => {
        if (!win.closed) {
          await BrowserTestUtils.closeWindow(win);
        }
      });
      win.moveTo(80, 60);
      const pin = win.gBrowser.selectedTab;
      const url = TEST_ROOT + "page.html?diagonal-peek";
      const loaded = BrowserTestUtils.browserLoaded(
        pin.linkedBrowser,
        false,
        url
      );
      BrowserTestUtils.startLoadingURIString(pin.linkedBrowser, url);
      await loaded;
      win.gBrowser.pinTab(pin);
      const neighbor = win.gBrowser.addTrustedTab(url + "-neighbor");
      await BrowserTestUtils.browserLoaded(
        neighbor.linkedBrowser,
        false,
        url + "-neighbor"
      );
      win.gBrowser.pinTab(neighbor);
      const ordinary = win.gBrowser.addTrustedTab("about:blank");
      win.gBrowser.selectedTab = ordinary;
      await SimpleTest.promiseFocus(win);
      await promiseFrames(win);
      const peek = win.Hedgehog.peek;
      const shown = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
      EventUtils.synthesizeMouseAtCenter(pin, { type: "mousemove" }, win);
      await shown;
      await TestUtils.waitForCondition(
        () => peek.panel.querySelector(".hedgehog-peek-item"),
        "Diagonal test activity loaded"
      );
      await promiseFrames(win);
      const screenRect = node => {
        const r = node.getBoundingClientRect();
        return {
          left: r.left + win.mozInnerScreenX,
          right: r.right + win.mozInnerScreenX,
          top: r.top + win.mozInnerScreenY,
          bottom: r.bottom + win.mozInnerScreenY,
        };
      };
      const anchor = screenRect(pin);
      const origin = {
        x: (anchor.left + anchor.right) / 2,
        y: (anchor.top + anchor.bottom) / 2,
      };
      const popup = peek.panel.getOuterScreenRect();
      if (vertical) {
        const strip = screenRect(win.gBrowser.tabContainer);
        ok(
          popup.left >= strip.right - 1 || popup.right <= strip.left + 1,
          "Vertical Peek leaves every column of pinned tabs uncovered"
        );
      }
      const target = vertical
        ? {
            x: popup.left > origin.x ? popup.left + 8 : popup.right - 8,
            y: popup.bottom - 16,
          }
        : {
            x: popup.right - 16,
            y: popup.top > origin.y ? popup.top + 8 : popup.bottom - 8,
          };
      const pointAt = t => ({
        x: origin.x + (target.x - origin.x) * t,
        y: origin.y + (target.y - origin.y) * t,
      });
      const other = screenRect(ordinary);
      let crossing;
      for (let t = 0.01; t < 1; t += 0.01) {
        const p = pointAt(t);
        if (
          p.x > other.left + 3 &&
          p.x < other.right - 3 &&
          p.y > other.top + 3 &&
          p.y < other.bottom - 3
        ) {
          crossing = t;
          break;
        }
      }
      ok(
        crossing,
        `A real diagonal to activity crosses a neighboring tab (${vertical ? "vertical" : "horizontal"})`
      );
      if (!crossing) {
        throw new Error(
          "No diagonal intersection: " +
            JSON.stringify({ anchor, popup: popup.toJSON(), other, target })
        );
      }
      const move = p =>
        EventUtils.synthesizeMouseAtPoint(
          p.x - win.mozInnerScreenX,
          p.y - win.mozInnerScreenY,
          { type: "mousemove" },
          win
        );
      const crossNeighbors = () => {
        info(
          "Intent route " +
            JSON.stringify({
              vertical,
              origin,
              popup: popup.toJSON(),
              other,
              target,
              crossing,
            })
        );
        for (let t = 0.01; t <= crossing + 0.001; t += 0.01) {
          move(pointAt(t));
        }
      };
      crossNeighbors();
      SimpleTest.requestFlakyTimeout(
        "Wait beyond neighboring-pin activation while the pointer is inside the intent corridor"
      );
      await new Promise(resolve => win.setTimeout(resolve, 350));
      is(
        peek.panel.anchorNode,
        pin,
        "Crossing neighboring rows retains the original pin's activity"
      );
      is(peek.panel.state, "open", "A diagonal crossing keeps activity open");
      const thumbnail = win.document.getElementById("tab-preview-panel");
      is(
        thumbnail.state,
        "closed",
        "A crossed ordinary tab cannot replace activity with its thumbnail"
      );
      EventUtils.synthesizeMouseAtCenter(
        peek.panel.querySelector(".hedgehog-peek-item"),
        { type: "mousemove" },
        win
      );
      await TestUtils.waitForCondition(
        () => peek.panel.matches(":hover"),
        "The diagonal path reaches the actual activity card"
      );
      await new Promise(resolve => win.setTimeout(resolve, 650));
      is(
        peek.panel.state,
        "open",
        "Entering the card cancels deferred neighboring hover even after its deadline"
      );
      move(origin);
      crossNeighbors();
      const normalPreview = BrowserTestUtils.waitForEvent(
        thumbnail,
        "popupshown"
      );
      await normalPreview;
      is(
        peek.panel.state,
        "closed",
        "Pausing over the neighbor eventually ends diagonal protection"
      );
      win.gBrowser.tabContainer.previewPanel.deactivate(null, { force: true });
      const reopened = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
      move(origin);
      await reopened;
      let hiddenCount = 0;
      const countHidden = () => hiddenCount++;
      peek.panel.addEventListener("popuphidden", countHidden);
      EventUtils.synthesizeMouseAtCenter(neighbor, { type: "mousemove" }, win);
      await TestUtils.waitForCondition(
        () => peek.panel.anchorNode === neighbor,
        "A settled hover reanchors the existing panel to another pin"
      );
      is(peek.panel.state, "open", "The switched panel remains open");
      is(
        hiddenCount,
        0,
        "Pin-to-pin activity switches without hiding and reopening its panel"
      );
      peek.panel.removeEventListener("popuphidden", countHidden);
      await BrowserTestUtils.closeWindow(win);
      await SpecialPowers.popPrefEnv();
    }
  }
);

add_task(
  async function pins_without_activity_use_the_unmodified_firefox_thumbnail() {
    await SpecialPowers.pushPrefEnv({
      set: [
        ["browser.tabs.hoverPreview.enabled", true],
        ["browser.hedgehog.hideSingleTab", false],
        ["ui.tooltip.delay_ms", 0],
      ],
    });
    for (const vertical of [false, true]) {
      await SpecialPowers.pushPrefEnv({
        set: [["sidebar.verticalTabs", vertical]],
      });
      const win = await openForkWindow({ private: true });
      const pin = win.gBrowser.selectedTab;
      win.gBrowser.pinTab(pin);
      const ordinary = win.gBrowser.addTrustedTab("about:blank");
      await BrowserTestUtils.switchTab(win.gBrowser, ordinary);
      await SimpleTest.promiseFocus(win);
      await promiseFrames(win);
      const thumbnail = win.document.getElementById("tab-preview-panel");
      const shown = BrowserTestUtils.waitForEvent(thumbnail, "popupshown");
      EventUtils.synthesizeMouseAtCenter(pin, { type: "mousemove" }, win);
      await shown;
      is(
        win.Hedgehog.peek.panel.state,
        "closed",
        "No extra empty-state panel appears"
      );
      is(
        thumbnail.state,
        "open",
        "Firefox's own thumbnail is shown for a pin without activity"
      );
      win.gBrowser.tabContainer.previewPanel.deactivate(null, { force: true });
      await BrowserTestUtils.closeWindow(win);
      await SpecialPowers.popPrefEnv();
    }
  }
);

add_task(
  async function native_hover_thumbnails_read_the_live_shared_owner_without_claiming_it() {
    await SpecialPowers.pushPrefEnv({
      set: [
        ["browser.tabs.hoverPreview.enabled", true],
        ["browser.tabs.hoverPreview.showThumbnails", true],
        ["browser.hedgehog.hideSingleTab", false],
        ["sidebar.verticalTabs", false],
        ["ui.tooltip.delay_ms", 0],
      ],
    });
    const service = window.Hedgehog.shared;
    const url = TEST_ROOT + "colored.sjs?red";
    const pin = BrowserTestUtils.addTab(gBrowser, url);
    await BrowserTestUtils.browserLoaded(pin.linkedBrowser, false, url);
    await BrowserTestUtils.switchTab(gBrowser, pin);
    await BrowserTestUtils.waitForPaintingUnsuppressed(
      pin.linkedBrowser.browsingContext
    );
    gBrowser.pinTab(pin);
    const id = service.id(pin);
    const other = await openForkWindow();
    registerCleanupFunction(async () => {
      if (!other.closed) {
        await BrowserTestUtils.closeWindow(other);
      }
      if (pin.isConnected) {
        gBrowser.unpinTab(pin);
      }
      await service.closeNow(id);
    });
    const ordinary = other.gBrowser.addTrustedTab("about:blank");
    const ordinaryId = service.id(ordinary);
    registerCleanupFunction(async () => {
      await service.closeNow(ordinaryId);
    });
    await BrowserTestUtils.switchTab(other.gBrowser, ordinary);
    await SimpleTest.promiseFocus(window);
    await BrowserTestUtils.switchTab(
      gBrowser,
      gBrowser.tabs.find(tab => tab !== pin && !tab.hidden)
    );
    await BrowserTestUtils.switchTab(gBrowser, pin);
    await TestUtils.waitForCondition(
      () => service.owner(id) === pin,
      "Selecting the pin in its focused window brings its live page there"
    );
    const pinGlobal =
      pin.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
    await SimpleTest.promiseFocus(other);
    const mirror = service.localTab(other, id);
    is(
      mirror.linkedBrowser.currentURI.spec,
      "about:blank",
      "The local shared mirror has no live page"
    );
    const panel = other.document.getElementById("tab-preview-panel");
    const shown = BrowserTestUtils.waitForEvent(panel, "popupshown");
    const updated = BrowserTestUtils.waitForEvent(
      panel,
      "TabPreviewThumbnailUpdated",
      false,
      event => !!event.detail.thumbnail
    );
    EventUtils.synthesizeMouseAtCenter(mirror, { type: "mousemove" }, other);
    await shown;
    const event = await updated;
    const canvas = event.detail.thumbnail;
    const [red, green, blue] = canvas
      .getContext("2d")
      .getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;
    ok(
      red > 200 && green < 80 && blue < 90,
      "The standard thumbnail contains the live owner's red page pixels"
    );
    is(
      pin.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId,
      pinGlobal,
      "Previewing a shared pin does not move its live page"
    );
    is(
      Services.focus.activeWindow,
      other,
      "Previewing a shared pin does not focus its owning window"
    );
    ok(
      panel.textContent.includes("example.com"),
      "The standard thumbnail uses the live page's domain"
    );
    is(
      other.Hedgehog.peek.panel.state,
      "closed",
      "A plain page adds no custom activity UI"
    );
    other.gBrowser.tabContainer.previewPanel.deactivate(null, { force: true });
  }
);

add_task(
  async function a_pin_with_notifications_opens_peek_without_flashing_the_thumbnail() {
    await SpecialPowers.pushPrefEnv({
      set: [
        ["browser.tabs.hoverPreview.enabled", true],
        ["browser.hedgehog.hideSingleTab", false],
        ["ui.tooltip.delay_ms", 0],
        ["alerts.useSystemBackend", false],
        ["browser.alerts.capture.enabled", true],
      ],
    });
    const win = await openForkWindow();
    let name;
    registerCleanupFunction(async () => {
      if (name) {
        Cc["@mozilla.org/alerts-service;1"]
          .getService(Ci.nsIAlertsService)
          .closeAlert(name);
      }
      if (!win.closed) {
        await BrowserTestUtils.closeWindow(win);
      }
    });
    const url = TEST_ROOT + "page.html?notifications";
    const pin = win.gBrowser.addTrustedTab(url);
    await BrowserTestUtils.browserLoaded(pin.linkedBrowser, false, url);
    win.gBrowser.pinTab(pin);
    const principal = PeekData.principal(pin);
    await SpecialPowers.pushPermissions([
      {
        type: "desktop-notification",
        allow: true,
        context: {
          url: principal.URI.spec,
          originAttributes: principal.originAttributes,
        },
      },
    ]);
    registerCleanupFunction(() => clearPeek());
    const delivered = TestUtils.topicObserved(
      "web-notification-shown",
      subject =>
        subject.QueryInterface(Ci.nsIAlertNotification).title === "New message"
    );
    await SpecialPowers.spawn(pin.linkedBrowser, [], async () => {
      const notification = new content.Notification("New message", {
        body: "Hello",
      });
      content.wrappedJSObject.forkNotification = notification;
      await new Promise((resolve, reject) => {
        notification.onshow = resolve;
        notification.onerror = () =>
          reject(new Error("Firefox could not show the notification"));
      });
    });
    const [alert] = await delivered;
    name = alert.QueryInterface(Ci.nsIAlertNotification).name;
    const ordinary = win.gBrowser.addTrustedTab("about:blank");
    const ids = [pin, ordinary].map(tab => SharedTabs.id(tab)).filter(Boolean);
    registerCleanupFunction(async () => {
      for (const id of ids) {
        await SharedTabs.closeNow(id);
      }
    });
    await BrowserTestUtils.switchTab(win.gBrowser, ordinary);
    await SimpleTest.promiseFocus(win);
    await promiseFrames(win);

    const peek = win.Hedgehog.peek;
    const thumbnail = win.document.getElementById("tab-preview-panel");
    let thumbnailFlashed = false;
    const noteFlash = () => {
      thumbnailFlashed = true;
    };
    thumbnail.addEventListener("popupshowing", noteFlash);
    const shown = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
    EventUtils.synthesizeMouseAtCenter(pin, { type: "mousemove" }, win);
    await shown;
    thumbnail.removeEventListener("popupshowing", noteFlash);
    ok(
      peek.panel.textContent.includes("New message"),
      "Peek shows the pin's notifications"
    );
    ok(
      !thumbnailFlashed,
      "Firefox's thumbnail never showed before the notifications"
    );
    peek.hide();
    await SpecialPowers.spawn(pin.linkedBrowser, [], () =>
      content.wrappedJSObject.forkNotification.close()
    );
    name = null;
    win.gBrowser.unpinTab(pin);
    for (const id of ids) {
      await SharedTabs.closeNow(id);
    }
    await BrowserTestUtils.closeWindow(win);
    await SpecialPowers.popPrefEnv();
  }
);

add_task(async function clicking_the_pin_while_peek_is_open_selects_it() {
  if (Services.env.get("MOZ_HEADLESS")) {
    // An open popup consumes outside clicks in the native widget layer, which
    // headless runs and synthesized events do not exercise.
    ok(true, "Needs native mouse events; covered by the non-headless run");
    return;
  }
  await EventUtils.promiseNativeMouseEvent({
    type: "mousemove",
    screenX: 0,
    screenY: 0,
    win: window,
  });
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.tabs.hoverPreview.enabled", true],
      ["browser.hedgehog.hideSingleTab", false],
      ["ui.tooltip.delay_ms", 0],
    ],
  });
  const win = await openForkWindow({ private: true });
  const pin = win.gBrowser.selectedTab;
  const url = TEST_ROOT + "page.html?click-pin";
  const loaded = BrowserTestUtils.browserLoaded(pin.linkedBrowser, false, url);
  BrowserTestUtils.startLoadingURIString(pin.linkedBrowser, url);
  await loaded;
  win.gBrowser.pinTab(pin);
  const ordinary = win.gBrowser.addTrustedTab("about:blank");
  await BrowserTestUtils.switchTab(win.gBrowser, ordinary);
  await SimpleTest.promiseFocus(win);
  await promiseFrames(win);

  const peek = win.Hedgehog.peek;
  const shown = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
  EventUtils.synthesizeMouseAtCenter(pin, { type: "mousemove" }, win);
  await shown;
  const selected = BrowserTestUtils.waitForEvent(pin, "TabSelect");
  await EventUtils.promiseNativeMouseEvent({
    type: "click",
    target: pin,
    atCenter: true,
    win,
  });
  await selected;
  is(
    win.gBrowser.selectedTab,
    pin,
    "One click on the pin selects it while Peek is open"
  );
  await TestUtils.waitForCondition(
    () => peek.panel.state === "closed",
    "The click also closes Peek"
  );
  await EventUtils.promiseNativeMouseEvent({
    type: "mousemove",
    screenX: 0,
    screenY: 0,
    win: window,
  });
  await BrowserTestUtils.closeWindow(win);
  await SpecialPowers.popPrefEnv();
});
