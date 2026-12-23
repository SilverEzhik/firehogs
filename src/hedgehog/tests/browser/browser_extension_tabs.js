/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/* global browser */

// A shared tab appears in every window, but extensions must see it once, with
// one ID that follows its page from window to window.
add_task(async function extensions_see_one_tab_per_shared_tab() {
  const service = window.Hedgehog.shared;
  const url = TEST_ROOT + "page.html?extension";
  const extension = ExtensionTestUtils.loadExtension({
    manifest: { permissions: ["tabs"] },
    background() {
      const events = [];
      const record =
        name =>
        (...args) =>
          events.push([name, ...args]);
      browser.tabs.onCreated.addListener(tab =>
        events.push(["created", tab.id, tab.url])
      );
      browser.tabs.onRemoved.addListener(record("removed"));
      browser.tabs.onDetached.addListener(record("detached"));
      browser.tabs.onAttached.addListener(record("attached"));
      browser.tabs.onActivated.addListener(info =>
        events.push(["activated", info.tabId, info.windowId])
      );
      browser.test.onMessage.addListener(async (message, arg) => {
        if (message === "events") {
          browser.test.sendMessage("events", events.splice(0));
        } else if (message === "query") {
          const tabs = await browser.tabs.query({ url: arg });
          browser.test.sendMessage(
            "query",
            tabs.map(({ id, windowId, url: tabUrl }) => ({
              id,
              windowId,
              url: tabUrl,
            }))
          );
        } else if (message === "get") {
          const { id, windowId, url: tabUrl } = await browser.tabs.get(arg);
          browser.test.sendMessage("get", { id, windowId, url: tabUrl });
        } else if (message === "windows") {
          const windows = await browser.windows.getAll({ populate: true });
          browser.test.sendMessage(
            "windows",
            windows.map(win => win.tabs.map(tab => tab.id))
          );
        }
      });
      browser.test.sendMessage("ready");
    },
  });
  await extension.startup();
  await extension.awaitMessage("ready");
  const ask = async (message, arg) => {
    extension.sendMessage(message, arg);
    return extension.awaitMessage(message);
  };
  const query = () => ask("query", url);

  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  gBrowser.selectedTab = tab;
  const id = service.id(tab);
  registerCleanupFunction(async () => {
    await service.closeNow(id);
  });
  let [seen] = await query();
  ok(seen, "The extension sees the new tab");
  const tabId = seen.id;

  const other = await openForkWindow();
  ok(service.localTab(other, id), "The new window shows the shared tab too");
  Assert.deepEqual(
    await query(),
    [seen],
    "The second window's copy is not another extension tab"
  );
  const firstEvents = await ask("events");
  is(
    firstEvents.filter(
      ([name, eventId]) => name === "created" && eventId === tabId
    ).length,
    1,
    "Only the real tab was announced as created"
  );
  const listed = (await ask("windows")).flat();
  is(
    listed.filter(listedId => listedId === tabId).length,
    1,
    "windows.getAll lists the tab once"
  );

  other.gBrowser.selectedTab = service.localTab(other, id);
  await SimpleTest.promiseFocus(other);
  await TestUtils.waitForCondition(
    () => service.owner(id)?.documentGlobal === other,
    "The page moved to the second window"
  );
  [seen] = await query();
  is(seen.id, tabId, "The tab keeps its ID after its page moves");
  is(seen.url, url, "The extension reads the live page, not a blank copy");
  const moved = await ask("get", tabId);
  is(moved.windowId, seen.windowId, "tabs.get finds the tab in its new window");
  const events = await ask("events");
  const names = events.map(([name]) => name);
  ok(
    names.includes("detached") && names.includes("attached"),
    "The move looks like a tab moving between windows"
  );
  ok(
    events.every(
      ([name, eventId]) =>
        !["created", "removed"].includes(name) || eventId !== tabId
    ),
    "The move did not create or remove the tab"
  );
  ok(
    events.some(([name, eventId]) => name === "activated" && eventId === tabId),
    "The tab is active in its new window"
  );

  await BrowserTestUtils.closeWindow(other);
  await SimpleTest.promiseFocus(window);
  await TestUtils.waitForCondition(
    () => service.owner(id)?.documentGlobal === window,
    "Closing the window brought the page back"
  );
  [seen] = await query();
  is(seen.id, tabId, "The tab keeps its ID when its window closes");

  gBrowser.removeTab(tab);
  await TestUtils.waitForCondition(
    async () => !(await query()).length,
    "The closed tab is gone"
  );
  const closing = await ask("events");
  is(
    closing.filter(([name, eventId]) => name === "removed" && eventId === tabId)
      .length,
    1,
    "Closing the tab removes it once"
  );
  await extension.unload();
});

// What a tab discarding or auto-closing extension does, across two windows.
add_task(async function discard_and_close_extensions_act_on_the_shared_tab() {
  const service = window.Hedgehog.shared;
  const url = TEST_ROOT + "page.html?discard";
  const extension = ExtensionTestUtils.loadExtension({
    manifest: { permissions: ["tabs"] },
    background() {
      const removed = [];
      browser.tabs.onRemoved.addListener(tabId => removed.push(tabId));
      const updates = [];
      browser.tabs.onUpdated.addListener(
        (tabId, { discarded }) => updates.push([tabId, discarded]),
        { properties: ["discarded"] }
      );
      const plain = tab =>
        tab && {
          id: tab.id,
          windowId: tab.windowId,
          active: tab.active,
          discarded: tab.discarded,
          lastAccessed: tab.lastAccessed,
        };
      browser.test.onMessage.addListener(async (method, args) => {
        if (method === "removed") {
          browser.test.sendMessage(method, removed);
          return;
        }
        if (method === "updates") {
          browser.test.sendMessage(method, updates.splice(0));
          return;
        }
        try {
          const result = await browser.tabs[method](...args);
          browser.test.sendMessage(
            method,
            Array.isArray(result) ? result.map(plain) : (plain(result) ?? null)
          );
        } catch (error) {
          browser.test.sendMessage(method, { error: String(error) });
        }
      });
      browser.test.sendMessage("ready");
    },
  });
  await extension.startup();
  await extension.awaitMessage("ready");
  const call = async (method, ...args) => {
    extension.sendMessage(method, args);
    return extension.awaitMessage(method);
  };
  const find = async () => call("query", { url });

  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  const id = service.id(tab);
  const other = await openForkWindow();
  registerCleanupFunction(async () => {
    if (!other.closed) {
      await BrowserTestUtils.closeWindow(other);
    }
    await service.closeNow(id);
  });
  await SimpleTest.promiseFocus(window);
  let [seen] = await find();
  ok(seen && !seen.discarded, "The background tab starts loaded");

  await call("discard", seen.id);
  await TestUtils.waitForCondition(
    () => service.owner(id)?.hasAttribute("pending"),
    "tabs.discard unloads the page"
  );
  ok(service.localTab(other, id), "The other window keeps its tab");
  Assert.deepEqual(
    (await find()).map(({ id: tabId, discarded }) => [tabId, discarded]),
    [[seen.id, true]],
    "The extension sees one discarded tab"
  );

  const before = Date.now();
  other.gBrowser.selectedTab = service.localTab(other, id);
  await SimpleTest.promiseFocus(other);
  await TestUtils.waitForCondition(
    () =>
      service.owner(id)?.documentGlobal === other &&
      !service.owner(id).hasAttribute("pending"),
    "Viewing the tab in the other window reloads it there"
  );
  [seen] = await find();
  ok(seen.active && !seen.discarded, "The tab is active and loaded again");
  Assert.deepEqual(
    (await call("updates")).filter(([tabId]) => tabId === seen.id).at(-1),
    [seen.id, false],
    "The extension is told the tab is loaded again"
  );

  // Move the focused page back and forth. The copy it leaves behind in each
  // window must never make it look discarded.
  for (const win of [window, other, window]) {
    win.gBrowser.selectedTab = service.localTab(win, id);
    await SimpleTest.promiseFocus(win);
    await TestUtils.waitForCondition(
      () =>
        service.owner(id)?.documentGlobal === win &&
        !service.owner(id).hasAttribute("pending"),
      "The page moves to the focused window"
    );
    [seen] = await find();
    ok(seen.active && !seen.discarded, "The focused tab reads as loaded");
  }
  Assert.deepEqual(
    (await call("updates")).filter(
      ([tabId, discarded]) => tabId === seen.id && discarded
    ),
    [],
    "Moving the page never reported it discarded"
  );
  Assert.greaterOrEqual(
    seen.lastAccessed,
    before,
    "Viewing the tab in any window counts as accessing it"
  );

  await SimpleTest.promiseFocus(window);
  await call("discard", seen.id);
  ok(
    !service.owner(id).hasAttribute("pending"),
    "A page shown in another window stays loaded, as a selected tab does"
  );

  await call("remove", seen.id);
  await TestUtils.waitForCondition(
    () => !service.records.has(id),
    "tabs.remove closes the shared tab"
  );
  ok(
    !service.localTab(window, id) && !service.localTab(other, id),
    "No window keeps a copy"
  );
  Assert.deepEqual(await find(), [], "The extension no longer sees it");
  const removed = await call("removed");
  is(
    removed.filter(tabId => tabId === seen.id).length,
    1,
    "The closed tab was reported removed once"
  );
  todo_is(
    removed.length,
    1,
    "Opening a window announces no phantom starting tab"
  );
  await extension.unload();
});

// Closing the window that holds a discarded tab must not reload it, close it,
// or give it a new ID.
add_task(async function a_discarded_tab_survives_closing_its_window() {
  const service = window.Hedgehog.shared;
  const url = TEST_ROOT + "page.html?discard-window";
  const extension = ExtensionTestUtils.loadExtension({
    manifest: { permissions: ["tabs"] },
    background() {
      const events = [];
      for (const name of ["onCreated", "onRemoved"]) {
        browser.tabs[name].addListener(tab =>
          events.push([name, tab.id ?? tab])
        );
      }
      browser.test.onMessage.addListener(async (method, args) => {
        if (method === "events") {
          browser.test.sendMessage(method, events.splice(0));
          return;
        }
        const result = await browser.tabs[method](...args);
        browser.test.sendMessage(
          method,
          Array.isArray(result)
            ? result.map(({ id, windowId, discarded }) => ({
                id,
                windowId,
                discarded,
              }))
            : null
        );
      });
      browser.test.sendMessage("ready");
    },
  });
  await extension.startup();
  await extension.awaitMessage("ready");
  const call = async (method, ...args) => {
    extension.sendMessage(method, args);
    return extension.awaitMessage(method);
  };

  const first = await openForkWindow();
  const tab = BrowserTestUtils.addTab(first.gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  const id = service.id(tab);
  registerCleanupFunction(async () => {
    await service.closeNow(id);
  });
  is(service.owner(id), tab, "The first window holds the page");
  const [seen] = await call("query", { url });
  await call("discard", seen.id);
  await TestUtils.waitForCondition(
    () => service.owner(id)?.hasAttribute("pending"),
    "The page is discarded"
  );
  await call("events");

  await BrowserTestUtils.closeWindow(first);
  await SimpleTest.promiseFocus(window);
  const owner = service.owner(id);
  is(owner?.documentGlobal, window, "The remaining window holds the tab");
  ok(owner.hasAttribute("pending"), "The tab is still discarded");
  const [after] = await call("query", { url });
  Assert.deepEqual(
    [after.id, after.discarded],
    [seen.id, true],
    "The extension sees the same tab, still discarded"
  );
  Assert.deepEqual(
    (await call("events")).filter(([, tabId]) => tabId === seen.id),
    [],
    "The tab was neither removed nor recreated"
  );
  await extension.unload();
});
