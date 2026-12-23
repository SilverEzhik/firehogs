/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

async function checkNotificationAction(
  mode,
  { mirrored = false, systemBackend = false } = {}
) {
  const service = window.Hedgehog.shared;
  await SpecialPowers.pushPrefEnv({
    set: [
      ["alerts.useSystemBackend", systemBackend],
      ["dom.webnotifications.navigate.enabled", true],
      ["sidebar.verticalTabs.dragToPinPromo.dismissed", true],
    ],
  });
  const base = TEST_ROOT;
  const home = base + "page.html?notification-action=" + mode;
  const destination = base + "page.html?notification-item=" + mode;
  const worker = mode.startsWith("worker");
  const pin = BrowserTestUtils.addTab(gBrowser, home, { userContextId: 6 });
  await BrowserTestUtils.browserLoaded(pin.linkedBrowser, false, home);
  gBrowser.selectedTab = pin;
  await SimpleTest.promiseFocus(window);
  gBrowser.pinTab(pin);
  const id = service.id(pin);
  const principal = PeekData.principal(pin);
  await clearPeek();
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
  let permissionPushed = true;
  let alertName;
  let ordinaryChild;
  const originalWindows = new Set(
    Services.wm.getEnumerator("navigator:browser")
  );
  const unregisterWorkers = () =>
    SpecialPowers.spawn(pin.linkedBrowser, [], async () => {
      for (const registration of await content.navigator.serviceWorker.getRegistrations()) {
        await registration.unregister();
      }
    });
  registerCleanupFunction(async () => {
    window.Hedgehog.peek.hide();
    PeekData.endNotificationClick();
    if (worker && pin.isConnected) {
      await unregisterWorkers();
    }
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (!originalWindows.has(win)) {
        await BrowserTestUtils.closeWindow(win);
      }
    }
    if (alertName) {
      Cc["@mozilla.org/alerts-service;1"]
        .getService(Ci.nsIAlertsService)
        .closeAlert(alertName);
    }
    for (const alertWindow of Services.wm.getEnumerator("alert:alert")) {
      alertWindow.close();
    }
    if (ordinaryChild?.isConnected) {
      await service.closeNow(service.id(ordinaryChild));
    }
    if (pin.isConnected) {
      gBrowser.unpinTab(pin);
    }
    await service.closeNow(id);
    await clearPeek();
    if (permissionPushed) {
      await SpecialPowers.popPermissions();
    }
  });
  const title = "Pinned notification action " + mode;
  const shown = TestUtils.topicObserved(
    "web-notification-shown",
    subject => subject.QueryInterface(Ci.nsIAlertNotification).title === title
  );
  await SpecialPowers.spawn(
    pin.linkedBrowser,
    [mode, title, destination, TEST_ROOT],
    async (actionMode, notificationTitle, url, workerBase) => {
      if (actionMode.startsWith("worker")) {
        const registration = await content.navigator.serviceWorker.register(
          workerBase + "notification-worker.js"
        );
        await content.navigator.serviceWorker.ready;
        await registration.showNotification(notificationTitle, {
          body: "A real worker click should reuse the pin",
          tag: notificationTitle,
          data: { destination: url },
        });
        const notifications = await registration.getNotifications();
        Assert.ok(
          notifications.some(
            notification => notification.title === notificationTitle
          ),
          "The worker notification is in Firefox's notification storage"
        );
        return;
      }
      const options = {
        body: "Open this exact notification item in its pin",
        tag: "pinned-action-" + actionMode,
      };
      if (actionMode === "navigate") {
        options.navigate = url;
      }
      const notification = new content.Notification(notificationTitle, options);
      content.wrappedJSObject.forkNotification = notification;
      if (actionMode === "self") {
        notification.onclick = () => {
          content.location.href = url;
        };
      }
      if (actionMode === "open") {
        notification.onclick = () => {
          content.open(url, "_blank");
        };
      }
      if (actionMode.startsWith("noop")) {
        notification.onclick = () => {
          content.document.body.dataset.notificationHandled = "true";
        };
      }
      await new Promise((resolve, reject) => {
        notification.onshow = resolve;
        notification.onerror = () =>
          reject(
            new Error("The action fixture could not show its notification")
          );
      });
    }
  );
  const [alert] = await shown;
  alertName = alert.QueryInterface(Ci.nsIAlertNotification).name;
  if (mode === "worker-stored") {
    // Model a restart: only the stored notification remains, with no live
    // alert callbacks.
    PeekData.activity.delete(`${principal.origin}\0${alertName}`);
  }
  let other;
  let mirror;
  if (mirrored) {
    const live =
      pin.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
    other = await openForkWindow();
    mirror = service.localTab(other, id);
    other.gBrowser.selectedTab = mirror;
    await SimpleTest.promiseFocus(other);
    await TestUtils.waitForCondition(
      () =>
        mirror.linkedBrowser.browsingContext?.currentWindowGlobal
          ?.innerWindowId === live,
      "The live notification document starts in another window"
    );
    await SimpleTest.promiseFocus(window);
  }
  const peek = window.Hedgehog.peek;
  const popup = BrowserTestUtils.waitForEvent(peek.panel, "popupshown");
  await peek.show(pin);
  await popup;
  const count = service.records.size;
  const createdWindows = [];
  const watcher = (win, topic) => {
    if (topic === "domwindowopened") {
      createdWindows.push(win);
    }
  };
  Services.ww.registerNotification(watcher);
  let watching = true;
  registerCleanupFunction(() => {
    if (watching) {
      Services.ww.unregisterNotification(watcher);
    }
  });
  const navigates = !mode.startsWith("noop");
  const loaded = navigates
    ? BrowserTestUtils.browserLoaded(pin.linkedBrowser, false, destination)
    : SpecialPowers.spawn(pin.linkedBrowser, [], async () => {
        await ContentTaskUtils.waitForCondition(
          () => content.document.body.dataset.notificationHandled === "true",
          "The website handled its notification without navigating"
        );
      });
  const card = [...peek.panel.querySelectorAll(".hedgehog-peek-item")].find(
    node => node.textContent.includes(title)
  );
  ok(card, "The real notification reached pinned activity");
  EventUtils.synthesizeMouseAtCenter(card, {}, window);
  await loaded;
  await service.queue;
  is(
    pin.linkedBrowser.currentURI.spec,
    navigates ? destination : home,
    `${mode} opens the actual notification item in its pin`
  );
  is(gBrowser.selectedTab, pin, "The originating pin stays selected");
  if (mirrored) {
    is(
      service.owner(id),
      pin,
      "Clicking activity claims the same logical pin into this window"
    );
    ok(!service.isOwner(mirror), "The old owner becomes its screenshot mirror");
  }
  is(
    service.records.size,
    count,
    "The notification action creates no duplicate tab"
  );
  is(
    createdWindows.length,
    0,
    "The action created no hidden or still-loading window"
  );
  watching = false;
  Services.ww.unregisterNotification(watcher);
  is(PinnedHome.get(pin), home, "The pin retains its original home URL");
  is(
    pin.userContextId,
    6,
    "The notification item remains in its original container"
  );
  const childURL = base + "page.html?child";
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, childURL);
  if (mode === "noop-keyboard") {
    await SpecialPowers.spawn(pin.linkedBrowser, [], () =>
      content.document.getElementById("child").focus()
    );
    await BrowserTestUtils.synthesizeKey("KEY_Enter", {}, pin.linkedBrowser);
  } else {
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "#child",
      {},
      pin.linkedBrowser
    );
  }
  ordinaryChild = await opened;
  Assert.notStrictEqual(
    ordinaryChild,
    pin,
    "A later ordinary link still opens its requested new tab"
  );
  await service.closeNow(service.id(ordinaryChild));
  ordinaryChild = null;
  if (other && !other.closed) {
    await BrowserTestUtils.closeWindow(other);
  }
  if (worker) {
    await unregisterWorkers();
  }
  window.Hedgehog.peek.hide();
  if (alertName) {
    Cc["@mozilla.org/alerts-service;1"]
      .getService(Ci.nsIAlertsService)
      .closeAlert(alertName);
  }
  for (const alertWindow of Services.wm.getEnumerator("alert:alert")) {
    alertWindow.close();
  }
  gBrowser.unpinTab(pin);
  await service.closeNow(id);
  await clearPeek();
  permissionPushed = false;
  await SpecialPowers.popPermissions();
  await SpecialPowers.popPrefEnv();
}

add_task(async function notification_actions_open_their_items_in_the_pin() {
  for (const mode of [
    "navigate",
    "self",
    "open",
    "noop",
    "noop-keyboard",
    "worker",
    "worker-stored",
  ]) {
    await checkNotificationAction(mode);
  }
  await checkNotificationAction("open", { mirrored: true });
  if (Services.appinfo.OS === "Darwin" && !Services.env.get("MOZ_HEADLESS")) {
    await checkNotificationAction("open", { systemBackend: true });
  }
});
