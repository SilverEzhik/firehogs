/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

async function snapshotPixel(snapshot) {
  const image = document.createElementNS("http://www.w3.org/1999/xhtml", "img");
  image.src = snapshot.url;
  await image.decode();
  const canvas = document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas"
  );
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");
  context.drawImage(
    image,
    10 * devicePixelRatio,
    10 * devicePixelRatio,
    1,
    1,
    0,
    0,
    1,
    1
  );
  return [...context.getImageData(0, 0, 1, 1).data];
}

// One device pixel of a displayed image.
function imagePixel(image, x, y) {
  const canvas = document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas"
  );
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");
  context.drawImage(image, x, y, 1, 1, 0, 0, 1, 1);
  return [...context.getImageData(0, 0, 1, 1).data];
}

add_task(
  async function fresh_capture_uses_the_resized_viewport_after_an_older_capture() {
    const { Snapshots: cache } = ChromeUtils.importESModule(
      "resource:///modules/hedgehog/Snapshots.sys.mjs"
    );
    const win = await openForkWindow({ private: true });
    registerCleanupFunction(() => cache.forget("viewport"));
    const url = TEST_ROOT + "colored.sjs?red";
    const tab = BrowserTestUtils.addTab(win.gBrowser, url);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    win.gBrowser.selectedTab = tab;
    await SimpleTest.promiseFocus(win);
    // The first capture measures the full-width viewport before the resize.
    const pending = cache.capture("viewport", tab.linkedBrowser);
    tab.linkedBrowser.style.maxWidth = "360px";
    const next = cache.capture("viewport", tab.linkedBrowser, { fresh: true });
    const earlier = await pending;
    const image = await next;
    // Pictures are in device pixels.
    const scale = win.devicePixelRatio;
    Assert.greater(
      earlier.width,
      360 * scale,
      "The earlier capture used the full viewport"
    );
    is(
      image.width,
      360 * scale,
      "A fresh capture flushes the narrowed viewport instead of reusing earlier pixels"
    );
    Assert.deepEqual(
      await snapshotPixel(image),
      [240, 30, 40, 255],
      "The fresh image still contains the source document"
    );
    for (const width of [480, 300]) {
      tab.linkedBrowser.style.maxWidth = width + "px";
      const resized = await cache.capture("viewport", tab.linkedBrowser, {
        fresh: true,
      });
      is(
        resized.width,
        width * scale,
        "Successive captures acknowledge each remote viewport resize"
      );
    }
  }
);

add_task(
  async function paint_readiness_waits_for_page_resources_and_the_content_paint() {
    await SpecialPowers.pushPrefEnv({
      set: [["dom.send_after_paint_to_content", false]],
    });
    const win = await openForkWindow({ private: true });
    const base = TEST_ROOT + "colored.sjs";
    let held;
    const gate = subject => {
      const channel = subject.QueryInterface(Ci.nsIChannel);
      if (channel.URI.spec === base + "?paint-image") {
        held = channel;
        channel.suspend();
      }
    };
    Services.obs.addObserver(gate, "http-on-modify-request");
    registerCleanupFunction(async () => {
      Services.obs.removeObserver(gate, "http-on-modify-request");
      held?.resume();
      if (!win.closed) {
        await BrowserTestUtils.closeWindow(win);
      }
    });
    const tab = BrowserTestUtils.addTab(win.gBrowser, base + "?paint");
    win.gBrowser.selectedTab = tab;
    await SimpleTest.promiseFocus(win);
    await TestUtils.waitForCondition(
      () => held,
      "A visible page resource is deliberately held"
    );
    await BrowserTestUtils.waitForPaintingUnsuppressed(
      tab.linkedBrowser.browsingContext
    );
    is(
      await SpecialPowers.spawn(
        tab.linkedBrowser,
        [],
        () => content.document.readyState
      ),
      "interactive",
      "The document can paint before its image finishes loading"
    );
    let ready = false;
    const painted = tab.linkedBrowser.browsingContext.currentWindowGlobal
      .getActor("HedgehogPaint")
      .sendQuery("PaintReady")
      .then(() => {
        ready = true;
      });
    await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
      for (let frame = 0; frame < 4; frame++) {
        await new Promise(resolve => content.requestAnimationFrame(resolve));
      }
    });
    ok(!ready, "A pair of animation frames cannot reveal an incomplete page");
    held.resume();
    held = null;
    await painted;
    const state = await SpecialPowers.spawn(tab.linkedBrowser, [], () => ({
      ready: content.document.readyState,
      pending: content.windowUtils.isMozAfterPaintPending,
      image: content.document.querySelector("img").naturalWidth,
    }));
    is(
      state.ready,
      "complete",
      "The page's resources have finished loading before reveal"
    );
    is(state.image, 100, "The destination image has loaded");
    ok(!state.pending, "The content paint has been acknowledged before reveal");
  }
);

add_task(
  async function renderer_images_match_the_scrolled_viewport_and_survive_handoff() {
    const url = TEST_ROOT + "page.html?pixels";
    const tab = BrowserTestUtils.addTab(gBrowser, url);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    gBrowser.selectedTab = tab;
    await SimpleTest.promiseFocus(window);
    const id = SharedTabs.id(tab);
    const key = `pixel-test:${id}`;
    let other;
    registerCleanupFunction(async () => {
      if (other && !other.closed) {
        await BrowserTestUtils.closeWindow(other);
      }
      await SharedTabs.closeNow(id);
      Snapshots.forget(key);
    });
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const doc = content.document;
      doc.body.replaceChildren();
      doc.body.style.cssText = "margin:0;background:rgb(15,85,180)";
      const top = doc.createElement("div");
      top.style.cssText = "height:500px;background:rgb(240,30,40)";
      const below = doc.createElement("div");
      below.style.cssText = "height:2500px;background:rgb(15,85,180)";
      doc.body.append(top, below);
      content.scrollTo(0, 0);
    });
    const top = await Snapshots.capture(key, tab.linkedBrowser);
    Assert.deepEqual(
      await snapshotPixel(top),
      [240, 30, 40, 255],
      "The image contains the page's actual top pixels"
    );
    await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
      content.scrollTo(0, 700)
    );
    const scrolled = await Snapshots.capture(key, tab.linkedBrowser);
    Assert.deepEqual(
      await snapshotPixel(scrolled),
      [15, 85, 180, 255],
      "The screenshot starts at the scrolled viewport, not the document origin"
    );
    other = await openForkWindow();
    await other.Hedgehog.ready;
    await SimpleTest.promiseFocus(other);
    const moved = SharedTabs.localTab(other, id);
    other.gBrowser.selectedTab = moved;
    await TestUtils.waitForCondition(
      () =>
        moved.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI
          ?.spec === url,
      "The live page moved to the other window"
    );
    const mirrorImage = document
      .getElementById(tab.linkedPanel)
      ?.querySelector(".hedgehog-snapshot");
    ok(mirrorImage, "The old window displays a renderer image");
    await mirrorImage.decode();
    ok(
      !mirrorImage.hidden && mirrorImage.naturalWidth > 0,
      "A mirror is decoded before its live document leaves"
    );
    isnot(
      getComputedStyle(mirrorImage).filter,
      "none",
      "The shared-window placeholder has a subtle visual distinction"
    );
    Assert.deepEqual(
      imagePixel(
        mirrorImage,
        10 * window.devicePixelRatio,
        10 * window.devicePixelRatio
      ),
      [15, 85, 180, 255],
      "The mirror retains the exact scrolled page pixels"
    );
    await BrowserTestUtils.closeWindow(other);
    await SimpleTest.promiseFocus(window);
    await TestUtils.waitForCondition(
      () =>
        !document
          .getElementById(tab.linkedPanel)
          ?.querySelector(".hedgehog-snapshot"),
      "The image gives way to the live document after it paints"
    );
  }
);

add_task(
  async function a_history_column_keeps_its_own_pixels_visible_until_the_document_returns() {
    await SpecialPowers.pushPrefEnv({
      set: [["browser.sessionhistory.max_total_viewers", 0]],
    });
    const win = await openForkWindow({ private: true });
    const base = TEST_ROOT + "colored.sjs";
    const tab = BrowserTestUtils.addTab(win.gBrowser, base + "?red");
    await BrowserTestUtils.browserLoaded(
      tab.linkedBrowser,
      false,
      base + "?red"
    );
    win.gBrowser.selectedTab = tab;
    await SimpleTest.promiseFocus(win);
    await win.Hedgehog.columns.enable(tab);
    BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, base + "?blue");
    await BrowserTestUtils.browserLoaded(
      tab.linkedBrowser,
      false,
      base + "?blue"
    );
    const redView = () => {
      const first = rowColumns(win)[0];
      return first && !first.querySelector("browser") ? first : null;
    };
    await TestUtils.waitForCondition(() => {
      const image = redView()?.querySelector("img");
      return (
        image?.isConnected &&
        image.complete &&
        image.naturalWidth > 0 &&
        !image.hidden
      );
    }, "The current history column has decoded its image after navigation layout settles");
    const staticColumn = redView();
    const staticImage = staticColumn.querySelector("img");
    // The picture sits where the page does, inside the panel's border.
    const targetRect = staticImage.getBoundingClientRect();
    const initialViewport = tab.linkedBrowser.getBoundingClientRect();
    is(
      staticImage.getBoundingClientRect().width,
      initialViewport.width,
      "The screenshot matches the live viewport width"
    );
    Assert.greaterOrEqual(
      staticImage.getBoundingClientRect().height,
      Math.max(initialViewport.height, win.screen.availHeight) - 1,
      "The screenshot reaches below the viewport, so a taller window still has pixels to show"
    );
    is(
      targetRect.y,
      initialViewport.y,
      "Screenshot and live page share the same top edge"
    );
    for (let i = 0; i < 4; i++) {
      win.Hedgehog.columns.render(tab);
    }
    is(
      redView(),
      staticColumn,
      "Repeated layout preserves the existing history element"
    );
    is(
      redView().querySelector("img"),
      staticImage,
      "Repeated layout preserves its decoded image"
    );
    ok(
      !staticImage.hidden && staticImage.complete,
      "Refreshing a row never blanks a decoded preview"
    );
    isnot(
      win.getComputedStyle(staticImage).filter,
      "none",
      "History uses the same placeholder treatment as window mirrors"
    );
    const liveContainer = win.document
      .getElementById(tab.linkedPanel)
      .querySelector(".browserContainer");
    is(
      win.getComputedStyle(liveContainer).borderTopLeftRadius,
      win.getComputedStyle(staticColumn).borderTopLeftRadius,
      "The live column matches its history edges"
    );
    let held;
    let listening = true;
    const gate = subject => {
      const channel = subject.QueryInterface(Ci.nsIChannel);
      if (!held && channel.URI.spec === base + "?red") {
        held = channel;
        channel.suspend();
      }
    };
    Services.obs.addObserver(gate, "http-on-modify-request");
    registerCleanupFunction(async () => {
      if (listening) {
        Services.obs.removeObserver(gate, "http-on-modify-request");
      }
      held?.resume();
      held = null;
      if (!win.closed) {
        await BrowserTestUtils.closeWindow(win);
      }
    });
    const service = win.Hedgehog.shared;
    let resumeClaims;
    const claimsHeld = new Promise(resolve => {
      resumeClaims = resolve;
    });
    registerCleanupFunction(() => resumeClaims());
    const claimBarrier = service.enqueue(() => claimsHeld);
    staticColumn.click();
    await TestUtils.waitForCondition(() => {
      const cover = win.document
        .getElementById(tab.linkedPanel)
        ?.querySelector(".hedgehog-snapshot");
      return cover && !cover.hidden;
    }, "The destination image is ready while shared-tab work is held");
    await promiseFrames(win);
    const committedCover = win.document
      .getElementById(tab.linkedPanel)
      .querySelector(".hedgehog-snapshot");
    is(
      committedCover.getBoundingClientRect().x,
      targetRect.x,
      "Target pixels never paint in the outgoing column while a claim waits"
    );
    const outgoingImage = rowColumns(win)
      .find(
        column => column !== staticColumn && !column.querySelector("browser")
      )
      ?.querySelector("img");
    ok(
      outgoingImage &&
        !outgoingImage.hidden &&
        outgoingImage.complete &&
        outgoingImage.naturalWidth > 0,
      "The outgoing column already has decoded pixels when the row switches"
    );
    is(
      tab.linkedBrowser.getBoundingClientRect().height,
      initialViewport.height,
      "The live viewport keeps its height through the switch"
    );
    resumeClaims();
    await claimBarrier;
    await TestUtils.waitForCondition(
      () => held,
      "The returning page is deliberately waiting for its response"
    );
    const image = win.document
      .getElementById(tab.linkedPanel)
      ?.querySelector(".hedgehog-snapshot");
    ok(
      image,
      "The selected history image covers the outgoing document while loading"
    );
    await image.decode();
    ok(!image.hidden, "The selected image is decoded before traversal");
    is(
      win.getComputedStyle(image).filter,
      "none",
      "The paint cover preserves the live target's colors"
    );
    const canvas = document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas"
    );
    canvas.width = canvas.height = 1;
    canvas.getContext("2d").drawImage(image, 100, 100, 1, 1, 0, 0, 1, 1);
    Assert.deepEqual(
      [...canvas.getContext("2d").getImageData(0, 0, 1, 1).data],
      [240, 30, 40, 255],
      "The cover has the target page's pixels rather than the outgoing blue page"
    );
    Services.obs.removeObserver(gate, "http-on-modify-request");
    listening = false;
    held.resume();
    held = null;
    await TestUtils.waitForCondition(
      () =>
        tab.linkedBrowser.currentURI.spec === base + "?red" &&
        !tab.hasAttribute("busy"),
      "The target page finished loading"
    );
    await TestUtils.waitForCondition(
      () =>
        !win.document
          .getElementById(tab.linkedPanel)
          ?.querySelector(".hedgehog-snapshot"),
      "The image remains only until the live target paints"
    );
  }
);

add_task(async function a_zoomed_page_is_captured_at_its_exact_pixel_size() {
  const url = TEST_ROOT + "page.html?zoomed";
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  const key = "zoomed-" + Services.uuid.generateUUID();
  registerCleanupFunction(() => {
    Snapshots.forget(key);
    FullZoom.reset(tab.linkedBrowser);
    BrowserTestUtils.removeTab(tab);
  });
  await SpecialPowers.pushPrefEnv({
    set: [["layout.css.devPixelsPerPx", "2"]],
  });
  // On a Retina display, zoom gives a page a fractional number of CSS pixels
  // per device pixel; the image must still cover exactly the viewport's.
  for (const zoom of [0.9, 1.1, 1.2, 1.33, 1.5, 1.7]) {
    await FullZoom.setZoom(zoom, tab.linkedBrowser);
    const image = await Snapshots.capture(key, tab.linkedBrowser);
    is(
      image.width,
      Math.round(
        tab.linkedBrowser.getBoundingClientRect().width * devicePixelRatio
      ),
      `At ${Math.round(zoom * 100)}% the image is as wide as the viewport, so it is shown without resampling`
    );
  }
});

add_task(
  async function screenshots_of_saved_tabs_persist_losslessly_and_expire_with_them() {
    const { PageThumbs, PageThumbsExpiration } = ChromeUtils.importESModule(
      "resource://gre/modules/PageThumbs.sys.mjs"
    );
    const file = key => PageThumbs.getThumbnailPath(`firehogs-snapshot:${key}`);
    const expire = async () => {
      const lists = await Promise.all(
        PageThumbsExpiration._filters.map(
          filter =>
            new Promise(resolve =>
              typeof filter == "function"
                ? filter(resolve)
                : filter.filterForThumbnailExpiration(resolve)
            )
        )
      );
      await PageThumbsExpiration.expireThumbnails(lists.flat());
    };
    const service = window.Hedgehog.shared;
    const url = TEST_ROOT + "page.html?disk-cache";
    const tab = BrowserTestUtils.addTab(gBrowser, url);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    const id = service.id(tab);
    const unsaved = "unsaved-" + Services.uuid.generateUUID();
    registerCleanupFunction(async () => {
      Snapshots.forget(unsaved);
      await service.closeNow(id);
    });
    const saved = await Snapshots.capture(id, tab.linkedBrowser);
    await Snapshots.capture(unsaved, tab.linkedBrowser);
    await Snapshots.flush();
    ok(await IOUtils.exists(file(id)), "A saved tab's image is written");
    ok(
      !(await IOUtils.exists(file(unsaved))),
      "An image of no saved tab, such as a private one, is never written"
    );

    Snapshots.forget(id);
    const loaded = await Snapshots.restore(id);
    Assert.deepEqual(
      new Uint8Array(await loaded.blob.arrayBuffer()),
      new Uint8Array(await saved.blob.arrayBuffer()),
      "Persisted screenshots are byte-for-byte lossless"
    );
    is(loaded.width, saved.width, "Dimensions survive a restore");

    await expire();
    ok(await IOUtils.exists(file(id)), "Expiration keeps an open tab's image");
    await service.closeNow(id);
    await expire();
    ok(!(await IOUtils.exists(file(id))), "Expiration drops a closed tab's");
  }
);

add_task(
  async function native_occluded_and_minimized_owners_keep_their_document_pixels() {
    if (Services.appinfo.OS !== "Darwin" || Services.env.get("MOZ_HEADLESS")) {
      return;
    }
    const source = await openForkWindow({ features: "width=720,height=560" });
    let cover, target, id;
    const key = "native-occlusion:" + Services.uuid.generateUUID();
    registerCleanupFunction(async () => {
      if (id && SharedTabs.records.has(id)) {
        await SharedTabs.closeNow(id);
      }
      source.restore();
      // These disposable windows can contain lazy shared mirrors. The generic
      // SessionStore flush waiter eagerly inserts them while window shutdown is
      // moving docshells. Wait for actual closure and the shared service queue.
      for (const win of [cover, target, source]) {
        if (!win || win.closed) {
          continue;
        }
        const closed = BrowserTestUtils.domWindowClosed(win);
        win.close();
        await closed;
      }
      await SharedTabs.queue;
      Snapshots.forget(key);
    });
    source.restore();
    source.resizeTo(720, 560);
    source.moveTo(150, 100);
    const url = TEST_ROOT + "page.html?native-occlusion";
    const tab = BrowserTestUtils.addTab(source.gBrowser, url);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    await BrowserTestUtils.switchTab(source.gBrowser, tab);
    await SimpleTest.promiseFocus(source);
    await BrowserTestUtils.waitForPaintingUnsuppressed(
      tab.linkedBrowser.browsingContext
    );
    id = SharedTabs.id(tab);
    const globalId =
      tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      content.document.body.replaceChildren();
      content.document.body.style.cssText =
        "margin:0;height:3000px;background:rgb(15,85,180)";
      content.scrollTo(0, 700);
      return new Promise(resolve =>
        content.requestAnimationFrame(() =>
          content.requestAnimationFrame(resolve)
        )
      );
    });
    const initial = await Snapshots.capture(key, tab.linkedBrowser);
    Assert.deepEqual(
      await snapshotPixel(initial),
      [15, 85, 180, 255],
      "The visible owner has the expected document pixels"
    );
    cover = await openForkWindow({
      private: true,
      features: "width=800,height=640",
    });
    const coverURL = url + "&cover";
    const coveredPage = BrowserTestUtils.browserLoaded(
      cover.gBrowser.selectedBrowser,
      false,
      coverURL
    );
    BrowserTestUtils.startLoadingURIString(
      cover.gBrowser.selectedBrowser,
      coverURL
    );
    await coveredPage;
    cover.resizeTo(source.outerWidth + 80, source.outerHeight + 80);
    cover.moveTo(source.screenX - 40, source.screenY - 40);
    await SimpleTest.promiseFocus(cover);
    await SpecialPowers.spawn(cover.gBrowser.selectedBrowser, [], () => {
      content.document.body.style.background = "rgb(20,200,60)";
    });
    await TestUtils.waitForCondition(
      () =>
        cover.document.hasFocus() &&
        !source.document.hasFocus() &&
        cover.screenX <= source.screenX &&
        cover.screenY <= source.screenY &&
        cover.screenX + cover.outerWidth >=
          source.screenX + source.outerWidth &&
        cover.screenY + cover.outerHeight >=
          source.screenY + source.outerHeight,
      "The focused native cover window contains every edge of the source window"
    );
    // AppKit's occlusion report can lag, and Mozilla deliberately ignores some
    // main-window occlusion reports. Exercise the real covering geometry anyway.
    info(
      "Covered native source: " +
        JSON.stringify({
          occluded: source.windowUtils.isWindowFullyOccluded,
          compositorPaused: source.windowUtils.isCompositorPaused,
        })
    );
    const obscured = await Snapshots.capture(key, tab.linkedBrowser);
    Assert.deepEqual(
      await snapshotPixel(obscured),
      [15, 85, 180, 255],
      "An occluded owner yields its own renderer pixels, without the covering window"
    );
    source.minimize();
    await TestUtils.waitForCondition(
      () => source.windowState === source.STATE_MINIMIZED,
      "The source is genuinely minimized"
    );
    const minimized = await Snapshots.capture(key, tab.linkedBrowser);
    Assert.deepEqual(
      await snapshotPixel(minimized),
      [15, 85, 180, 255],
      "A minimized owner still yields a high fidelity renderer image"
    );
    ok(
      minimized.width > 0 && minimized.height > 0,
      "The minimized capture retains viewport dimensions"
    );
    target = await openForkWindow();
    const owner = SharedTabs.localTab(target, id);
    target.gBrowser.selectedTab = owner;
    await SimpleTest.promiseFocus(target);
    await TestUtils.waitForCondition(
      () =>
        owner.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI
          ?.spec === url,
      "The live page transfers out of its minimized owner"
    );
    is(
      owner.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId,
      globalId,
      "Handoff from a minimized window preserves the original live document"
    );
    const sourceCover = source.document
      .getElementById(tab.linkedPanel)
      ?.querySelector(".hedgehog-snapshot");
    ok(sourceCover, "The minimized source displays a mirror image");
    await sourceCover.decode();
    Assert.deepEqual(
      imagePixel(
        sourceCover,
        10 * source.devicePixelRatio,
        10 * source.devicePixelRatio
      ),
      [15, 85, 180, 255],
      "The minimized source keeps the correct mirror image after handoff"
    );
    await SpecialPowers.spawn(owner.linkedBrowser, [], () => {
      Assert.equal(
        content.scrollY,
        700,
        "The live page keeps its scroll position after the minimized handoff"
      );
    });
  }
);

add_task(
  async function replacing_a_preview_keeps_the_previous_pixels_until_decode_succeeds() {
    const { Snapshots, displaySnapshot } = ChromeUtils.importESModule(
      "resource:///modules/hedgehog/Snapshots.sys.mjs"
    );
    const canvas = document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas"
    );
    canvas.width = canvas.height = 16;
    const context = canvas.getContext("2d");
    context.fillStyle = "rgb(240,30,40)";
    context.fillRect(0, 0, 16, 16);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const valid = Snapshots.fromBlob(blob, { width: 16, height: 16 });
    const invalid = Snapshots.fromBlob(
      new Blob(["Not an image"], { type: "image/png" }),
      { width: 16, height: 16 }
    );
    const image = document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "img"
    );
    registerCleanupFunction(() => {
      valid.revoke();
      invalid.revoke();
    });
    const red = [240, 30, 40, 255];
    ok(await displaySnapshot(image, valid), "The initial real PNG decodes");
    const replacing = displaySnapshot(image, invalid);
    Assert.deepEqual(
      imagePixel(image, 8, 8),
      red,
      "An undecoded replacement leaves the previous pixels in place"
    );
    ok(!(await replacing), "An invalid replacement is rejected");
    Assert.deepEqual(
      imagePixel(image, 8, 8),
      red,
      "A failed decode retains the previous valid preview"
    );
    ok(
      !image.hidden && image.naturalWidth === 16,
      "The preview remains visible after decode failure"
    );
    const racingImage = document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "img"
    );
    const superseded = displaySnapshot(racingImage, invalid);
    const current = displaySnapshot(racingImage, valid);
    ok(
      await superseded,
      "A superseded decode waits for the valid replacement instead of triggering a failure fallback"
    );
    ok(await current, "The current replacement decodes successfully");
    Assert.deepEqual(
      imagePixel(racingImage, 8, 8),
      red,
      "The newest valid pixels win the decode race"
    );
    ok(
      !racingImage.hidden && racingImage.naturalWidth === 16,
      "The winning image stays decoded and visible"
    );
  }
);
