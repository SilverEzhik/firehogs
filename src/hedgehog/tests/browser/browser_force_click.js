/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

add_task(
  async function trusted_force_click_opens_links_including_cross_origin_frames() {
    Assert.ok(window.Hedgehog.started, "Fork startup succeeded");
    const originalSize = {
      width: window.outerWidth,
      height: window.outerHeight,
    };
    window.resizeTo(1100, 760);
    await TestUtils.waitForCondition(
      () => window.innerWidth >= 900,
      "The native viewport can contain the shadow-link fixtures"
    );
    await promiseFrames();
    const url = TEST_ROOT + "page.html";
    const frameURL = url.replace("example.com", "example.org") + "?frame";
    const tab = BrowserTestUtils.addTab(gBrowser, url, { userContextId: 3 });
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    gBrowser.selectedTab = tab;
    await SimpleTest.promiseFocus(window);
    let mini;
    registerCleanupFunction(async () => {
      if (mini && !mini.closed) {
        await closeTemporaryBrowser(mini);
      }
      if (SharedTabs.records.has(SharedTabs.id(tab))) {
        await SharedTabs.closeNow(SharedTabs.id(tab));
      }
      window.resizeTo(originalSize.width, originalSize.height);
    });
    const openAt = async (point, expected) => {
      const before = gBrowser.tabs.length;
      const originalURL = tab.linkedBrowser.currentURI.spec;
      const originalDocument =
        tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
      const opened = BrowserTestUtils.domWindowOpenedAndLoaded();
      const bounds = tab.linkedBrowser.getBoundingClientRect();
      window.windowUtils.sendSimpleGestureEvent(
        "MozPressTapGesture",
        bounds.left + point.x * tab.linkedBrowser.fullZoom,
        bounds.top + point.y * tab.linkedBrowser.fullZoom,
        0,
        0,
        0
      );
      mini = await opened;
      info("The gesture opened a mini window");
      await mini.Hedgehog.ready;
      Assert.ok(mini.Hedgehog.started, "Mini startup succeeded");
      ok(
        mini.document.documentElement.hasAttribute("mini-window"),
        "A trusted force-click opens a temporary browser"
      );
      await TestUtils.waitForCondition(
        () =>
          mini.gBrowser.selectedBrowser.currentURI.spec === expected &&
          !mini.gBrowser.selectedBrowser.webProgress.isLoadingDocument,
        "The link destination opened in the mini"
      );
      is(
        mini.gBrowser.selectedBrowser.contentPrincipal.originAttributes
          .userContextId,
        3,
        "The loaded mini document actually uses the inherited container principal"
      );
      is(
        gBrowser.tabs.length,
        before,
        "The gesture did not add a permanent tab"
      );
      is(
        tab.linkedBrowser.currentURI.spec,
        originalURL,
        "The force-click does not open the link in the original tab"
      );
      is(
        tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId,
        originalDocument,
        "The original document stays alive"
      );
      info("The mini loaded its destination; closing it");
      await closeTemporaryBrowser(mini);
      info("The mini closed; restoring caller focus");
      mini = null;
      await SimpleTest.promiseFocus(window);
      info("The caller has focus again");
    };
    const point = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const rect = content.document.getElementById("child").getClientRects()[0];
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await openAt(point, url + "?child");
    const shadowPoint = await SpecialPowers.spawn(
      tab.linkedBrowser,
      [url + "?shadow-link"],
      destination => {
        const link = content.document.createElement("a");
        link.href = destination;
        link.style.cssText =
          "position:fixed;left:600px;top:40px;display:block;width:220px;height:80px";
        const host = content.document.createElement("span");
        host.style.cssText = "display:block;width:100%;height:100%";
        const root = host.attachShadow({ mode: "closed" });
        const inner = content.document.createElement("span");
        inner.style.cssText = "display:block;width:100%;height:100%";
        inner.textContent = "A component inside a link";
        root.append(inner);
        link.append(host);
        content.document.body.append(link);
        const rect = inner.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      }
    );
    await openAt(shadowPoint, url + "?shadow-link");
    const slotPoint = await SpecialPowers.spawn(
      tab.linkedBrowser,
      [url + "?slot-link"],
      destination => {
        const host = content.document.createElement("span");
        host.style.cssText =
          "position:fixed;left:600px;top:160px;display:block;width:220px;height:80px";
        const root = host.attachShadow({ mode: "closed" });
        const link = content.document.createElement("a");
        link.href = destination;
        link.style.cssText = "display:block;width:100%;height:100%";
        link.append(content.document.createElement("slot"));
        root.append(link);
        const slotted = content.document.createElement("span");
        slotted.textContent = "Light content inside a shadow link";
        slotted.style.cssText = "display:block;width:100%;height:100%";
        host.append(slotted);
        content.document.body.append(host);
        const rect = slotted.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      }
    );
    await openAt(slotPoint, url + "?slot-link");
    info("Loading the cross-origin frame");
    await SpecialPowers.spawn(tab.linkedBrowser, [frameURL], async src => {
      const frame = content.document.createElement("iframe");
      frame.id = "force-frame";
      frame.style.cssText =
        "position:fixed;left:20px;top:20px;width:450px;height:450px;border:4px solid blue";
      const loaded = new Promise(resolve =>
        frame.addEventListener("load", resolve, { once: true })
      );
      frame.src = src;
      content.document.body.appendChild(frame);
      await loaded;
    });
    info("The cross-origin frame loaded");
    const child = tab.linkedBrowser.browsingContext.children[0];
    const inside = await SpecialPowers.spawn(child, [], () => {
      const rect = content.document.getElementById("child").getClientRects()[0];
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    const framePoint = await SpecialPowers.spawn(
      tab.linkedBrowser,
      [inside],
      innerPoint => {
        const frame = content.document.getElementById("force-frame");
        const rect = frame.getBoundingClientRect();
        return {
          x: rect.left + frame.clientLeft + innerPoint.x,
          y: rect.top + frame.clientTop + innerPoint.y,
        };
      }
    );
    await openAt(framePoint, frameURL.replace("?frame", "?child"));
    await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
      content.document.getElementById("force-frame").remove()
    );
    const normalLoad = BrowserTestUtils.browserLoaded(
      tab.linkedBrowser,
      false,
      url + "?next"
    );
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "#next",
      {},
      tab.linkedBrowser
    );
    await normalLoad;
    is(
      tab.linkedBrowser.currentURI.spec,
      url + "?next",
      "A fresh ordinary click still navigates normally after force-click"
    );
  }
);
