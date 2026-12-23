/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const PAGE = TEST_ROOT + "live-text.html";

function imageRect(browser, id) {
  return SpecialPowers.spawn(browser, [id], imageId => {
    const rect = content.document
      .getElementById(imageId)
      .getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  });
}

function overlayLines(browser, id) {
  return SpecialPowers.spawn(browser, [id], imageId => {
    const root =
      content.document.getElementById(imageId).openOrClosedShadowRoot;
    const lines = root?.querySelectorAll(".line");
    if (!lines?.length) {
      return null;
    }
    return [...lines].map(line => {
      const rect = line.getBoundingClientRect();
      return {
        text: line.textContent,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      };
    });
  });
}

async function analyze(browser, id) {
  await SpecialPowers.spawn(browser, [id], async imageId => {
    const image = content.document.getElementById(imageId);
    await image.decode();
    image.scrollIntoView({ block: "center" });
  });
  const rect = await imageRect(browser, id);
  const x = rect.left + rect.width / 2,
    y = rect.top + rect.height / 2;
  await BrowserTestUtils.synthesizeMouseAtPoint(
    x,
    y,
    { type: "mousemove" },
    browser
  );
  await BrowserTestUtils.synthesizeMouseAtPoint(
    x + 1,
    y,
    { type: "mousemove" },
    browser
  );
  let lines;
  await TestUtils.waitForCondition(
    async () => (lines = await overlayLines(browser, id)),
    `Hovering analyzes #${id}`,
    200,
    100
  );
  return lines;
}

const center = line => ({
  x: (line.left + line.right) / 2,
  y: (line.top + line.bottom) / 2,
});

add_task(
  async function hovering_an_image_makes_its_text_selectable_and_copyable() {
    await BrowserTestUtils.withNewTab(PAGE, async browser => {
      const lines = await analyze(browser, "notes");
      info(JSON.stringify(lines.map(line => line.text)));
      const rescue = lines.find(line => line.text.includes("rescue line"));
      ok(rescue, "The recognized lines include the rescue line");
      const image = await imageRect(browser, "notes");
      ok(
        rescue.left >= image.left &&
          rescue.right <= image.right &&
          rescue.top >= image.top &&
          rescue.bottom <= image.bottom,
        "The line is laid over the image"
      );
      // The fixture draws this line with its baseline at y 210 of 420.
      const middle = center(rescue).y - image.top;
      Assert.less(
        Math.abs(middle - 200),
        20,
        `The line sits on the drawn text (${middle})`
      );

      const { y } = center(rescue);
      await BrowserTestUtils.synthesizeMouseAtPoint(
        rescue.left + 2,
        y,
        { type: "mousedown" },
        browser
      );
      await BrowserTestUtils.synthesizeMouseAtPoint(
        center(rescue).x,
        y,
        { type: "mousemove" },
        browser
      );
      await BrowserTestUtils.synthesizeMouseAtPoint(
        rescue.right - 2,
        y,
        { type: "mousemove" },
        browser
      );
      await BrowserTestUtils.synthesizeMouseAtPoint(
        rescue.right - 2,
        y,
        { type: "mouseup" },
        browser
      );
      const selected = await SpecialPowers.spawn(browser, [], () =>
        content.getSelection().toString()
      );
      ok(
        selected.includes("rescue line"),
        `Dragging selects the line's text: ${selected}`
      );

      browser.focus();
      await SimpleTest.promiseClipboardChange(
        text => text.includes("rescue line"),
        () => {
          EventUtils.synthesizeKey("c", { accelKey: true });
        }
      );
      ok(true, "Copying puts the selected image text on the clipboard");

      await SpecialPowers.spawn(browser, [], () => {
        content.getSelection().removeAllRanges();
        content.scrollBy(0, 60);
      });
      await promiseFrames();
      const scrolled = await dragAcross(browser, {
        ...rescue,
        top: rescue.top - 60,
        bottom: rescue.bottom - 60,
      });
      ok(
        scrolled.includes("rescue line"),
        `The text scrolls with the image: ${scrolled}`
      );

      const hidden = await SpecialPowers.spawn(
        browser,
        [],
        () =>
          content.wrappedJSObject.document.getElementById("notes")
            .shadowRoot === null
      );
      ok(hidden, "The page cannot reach the recognized text");
    });
  }
);

add_task(async function page_content_above_the_image_stays_on_top() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const lines = await analyze(browser, "notes");
    const cover = await imageRect(browser, "cover");
    const under = lines.find(
      line =>
        line.top < cover.bottom &&
        line.bottom > cover.top &&
        line.left < cover.right
    );
    ok(under, "A line runs under the covering element");
    const hit = await SpecialPowers.spawn(
      browser,
      [
        cover.left + 10,
        (Math.max(under.top, cover.top) +
          Math.min(under.bottom, cover.bottom)) /
          2,
      ],
      (x, y) => content.document.elementFromPoint(x, y).id
    );
    is(hit, "cover", "The covering element, not the image text, is hit");
  });
});

async function dragAcross(browser, line) {
  const { y } = center(line);
  await BrowserTestUtils.synthesizeMouseAtPoint(
    line.left + 2,
    y,
    { type: "mousedown" },
    browser
  );
  await BrowserTestUtils.synthesizeMouseAtPoint(
    center(line).x,
    y,
    { type: "mousemove" },
    browser
  );
  await BrowserTestUtils.synthesizeMouseAtPoint(
    line.right - 2,
    y,
    { type: "mousemove" },
    browser
  );
  await BrowserTestUtils.synthesizeMouseAtPoint(
    line.right - 2,
    y,
    { type: "mouseup" },
    browser
  );
  return SpecialPowers.spawn(browser, [], () =>
    content.getSelection().toString()
  );
}

const pageClicks = browser =>
  SpecialPowers.spawn(browser, [], () => ({
    window: content.document.body.dataset.clicks || "0",
    image: content.document.getElementById("clicky").dataset.clicked || "",
    hash: content.location.hash,
  }));

add_task(async function selecting_does_not_click_but_clicking_does() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const line = (await analyze(browser, "clicky")).find(candidate =>
      candidate.text.includes("rescue line")
    );
    const selected = await dragAcross(browser, line);
    ok(selected.includes("rescue"), `Dragging selects text: ${selected}`);
    Assert.deepEqual(
      await pageClicks(browser),
      { window: "0", image: "", hash: "" },
      "Ending a selection drag does not click the image"
    );

    await BrowserTestUtils.synthesizeMouseAtPoint(
      center(line).x,
      center(line).y,
      {},
      browser
    );
    Assert.deepEqual(
      await pageClicks(browser),
      { window: "1", image: "clicky", hash: "" },
      "A plain click on the text reaches the page's handlers"
    );
  });
});

add_task(async function linked_images_select_on_drag_and_follow_on_click() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const line = (await analyze(browser, "linked")).find(candidate =>
      candidate.text.includes("rescue line")
    );
    const selected = await dragAcross(browser, line);
    ok(
      selected.includes("rescue"),
      `Dragging selects text in a linked image: ${selected}`
    );
    is(
      (await pageClicks(browser)).hash,
      "",
      "Selecting does not follow the link"
    );

    await BrowserTestUtils.synthesizeMouseAtPoint(
      center(line).x,
      center(line).y,
      {},
      browser
    );
    await TestUtils.waitForCondition(
      async () => (await pageClicks(browser)).hash === "#linked",
      "A plain click on the text follows the link"
    );
  });
});

add_task(async function object_fit_places_text_on_the_painted_image() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const lines = await analyze(browser, "fitted");
    const image = await imageRect(browser, "fitted");
    // contain scales 900x420 into 450x450: 450x210 painted from y 120.
    const title = lines.find(line => line.text.includes("Field Notes"));
    const top = title.top - image.top;
    ok(
      top > 120 && top < 120 + 50,
      `The title sits inside the letterboxed image (${top})`
    );
  });
});

add_task(async function words_fit_their_own_boxes_and_copy_keeps_paragraphs() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const lines = await analyze(browser, "notes");
    const words = await SpecialPowers.spawn(browser, [], () =>
      [
        ...content.document
          .getElementById("notes")
          .openOrClosedShadowRoot.querySelectorAll(".line"),
      ].map(line => line.querySelectorAll(".word").length)
    );
    ok(
      words.some(count => count > 3),
      `Each recognized word has its own box: ${words}`
    );

    const title = lines.find(line => line.text.includes("Field Notes"));
    const rescue = lines.find(line => line.text.includes("rescue line"));
    await BrowserTestUtils.synthesizeMouseAtPoint(
      title.left + 2,
      center(title).y,
      { type: "mousedown" },
      browser
    );
    await BrowserTestUtils.synthesizeMouseAtPoint(
      center(rescue).x,
      center(rescue).y,
      { type: "mousemove" },
      browser
    );
    await BrowserTestUtils.synthesizeMouseAtPoint(
      rescue.right - 2,
      center(rescue).y,
      { type: "mouseup" },
      browser
    );
    browser.focus();
    let copied;
    await SimpleTest.promiseClipboardChange(
      text => (copied = text).includes("rescue"),
      () => EventUtils.synthesizeKey("c", { accelKey: true })
    );
    ok(
      /Notes\nHedgehogs/.test(copied),
      `A heading and the text under it stay separate lines: ${copied}`
    );
    ok(
      /threatened\. Call/.test(copied),
      `Lines of one paragraph join with a space: ${copied}`
    );
    ok(
      !copied.includes("Feeding"),
      `The selection ends where the pointer stops: ${copied}`
    );
  });
});

add_task(async function a_web_address_in_an_image_opens_on_click() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    await analyze(browser, "weblink");
    const detected = await SpecialPowers.spawn(browser, [], async () => {
      const root =
        content.document.getElementById("weblink").openOrClosedShadowRoot;
      let element;
      await ContentTaskUtils.waitForCondition(
        () => (element = root.querySelector(".detected")),
        "The address is detected"
      );
      const rect = element.getBoundingClientRect();
      return {
        url: element.dataset.detected,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      };
    });
    is(
      URL.parse(detected.url)?.host,
      "example.com",
      `The address becomes a link: ${detected.url}`
    );
    // Like the DevTools element picker, a listener ahead of the image can
    // take the click for itself.
    await SpecialPowers.spawn(browser, [], () => {
      content.addEventListener(
        "click",
        event => {
          event.preventDefault();
          event.stopPropagation();
        },
        { capture: true, once: true }
      );
    });
    const tabs = gBrowser.tabs.length;
    await BrowserTestUtils.synthesizeMouseAtPoint(
      detected.x,
      detected.y,
      {},
      browser
    );
    const opened = BrowserTestUtils.waitForNewTab(
      gBrowser,
      url => URL.parse(url)?.host === "example.com",
      true
    );
    await BrowserTestUtils.synthesizeMouseAtPoint(
      detected.x,
      detected.y,
      {},
      browser
    );
    const tab = await opened;
    is(
      gBrowser.tabs.length,
      tabs + 1,
      "Only the click nothing else took opens the address"
    );
    BrowserTestUtils.removeTab(tab);
  });
});
