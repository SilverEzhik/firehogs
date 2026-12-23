/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Snapshots } from "../src/hedgehog/common/Snapshots.sys.mjs";

const SnapshotCache = Snapshots.constructor;

function fixture() {
  globalThis.Cr = { NS_ERROR_LOSS_OF_SIGNIFICANT_DATA: 0x80460003 };
  const revoked = [];
  const created = [];
  globalThis.Services = {
    tm: { dispatchToMainThread: callback => queueMicrotask(callback) },
    appShell: {
      hiddenDOMWindow: {
        document: { createElementNS: () => ({}) },
        OffscreenCanvas: class {
          constructor(width, height) {
            Object.assign(this, { width, height });
          }
          getContext() {
            return { drawImage() {} };
          }
          async convertToBlob() {
            return new Blob(["lossless fixture bytes"], { type: "image/png" });
          }
        },
        URL: {
          createObjectURL: () => {
            const url = `blob:${created.length}`;
            created.push(url);
            return url;
          },
          revokeObjectURL: url => revoked.push(url),
        },
      },
    },
  };
  const global = {
    documentURI: { spec: "about:blank" },
    drawSnapshot: async () => ({ width: 1600, height: 1200, close() {} }),
  };
  const browser = {
    clientWidth: 0,
    clientHeight: 0,
    browsingContext: { currentWindowGlobal: global },
    documentGlobal: { devicePixelRatio: 2 },
  };
  return { browser, global, revoked, created };
}

test("failed or navigated captures cannot replace the last valid screenshot", async () => {
  const { browser, global } = fixture();
  const cache = new SnapshotCache();
  const good = await cache.capture("tab", browser);
  global.drawSnapshot = async () => {
    throw new Error("Renderer unavailable");
  };
  await assert.rejects(cache.capture("tab", browser), /Renderer unavailable/);
  assert.equal(cache.get("tab"), good);
  global.drawSnapshot = async () => {
    browser.browsingContext.currentWindowGlobal = {
      documentURI: { spec: "about:blank" },
    };
    return { width: 100, height: 100, close() {} };
  };
  await assert.rejects(cache.capture("tab", browser));
  assert.equal(cache.get("tab"), good);
});

test("history can capture a departing document", async () => {
  const { browser, global } = fixture();
  global.drawSnapshot = async () => {
    browser.browsingContext.currentWindowGlobal = {
      documentURI: { spec: "about:blank" },
    };
    return { width: 100, height: 100, close() {} };
  };
  const cache = new SnapshotCache();
  assert.ok(
    await cache.capture("history-entry", browser, { allowNavigation: true })
  );
});

test("coalesced captures are cancelled by forgetting a tab before the renderer finishes", async () => {
  const { browser, global, revoked } = fixture();
  let finish;
  global.drawSnapshot = () =>
    new Promise(resolve => {
      finish = resolve;
    });
  const cache = new SnapshotCache();
  const first = cache.capture("tab", browser);
  cache.forget("tab");
  finish({ width: 100, height: 100, close() {} });
  assert.equal(await first, null);
  assert.equal(cache.get("tab"), null);
  assert.equal(revoked.length, 1);
});

test("closing a logical tab releases its history images and cancels pending captures", async () => {
  const { browser, global, revoked } = fixture();
  const cache = new SnapshotCache();
  await cache.capture("history:closed:1", browser);
  const other = await cache.capture("history:remaining:1", browser);
  let finish;
  global.drawSnapshot = () =>
    new Promise(resolve => {
      finish = resolve;
    });
  const pending = cache.capture("history:closed:2", browser);
  cache.forgetPrefix("history:closed:");
  finish({ width: 100, height: 100, close() {} });
  assert.equal(await pending, null);
  assert.equal(cache.get("history:closed:1"), null);
  assert.equal(cache.get("history:remaining:1"), other);
  assert.equal(revoked.length, 2);
});

test("a transient lost renderer fragment retries against the same live document", async () => {
  const { browser, global } = fixture();
  const draw = global.drawSnapshot;
  let attempts = 0;
  global.drawSnapshot = (...args) => {
    if (++attempts === 1)
      throw Object.assign(new Error("Lost fragment"), {
        result: Cr.NS_ERROR_LOSS_OF_SIGNIFICANT_DATA,
      });
    return draw(...args);
  };
  assert.ok(await new SnapshotCache().capture("tab", browser));
});

test("a renderer retry never captures a replacement document under the old history key", async () => {
  const { browser, global } = fixture();
  const draw = global.drawSnapshot;
  let replaced = false;
  global.drawSnapshot = (...args) => {
    if (replaced) {
      return draw(...args);
    }
    replaced = true;
    browser.browsingContext.currentWindowGlobal = {
      documentURI: { spec: "about:blank" },
    };
    throw Object.assign(new Error("Lost fragment"), {
      result: Cr.NS_ERROR_LOSS_OF_SIGNIFICANT_DATA,
    });
  };
  const cache = new SnapshotCache();
  await assert.rejects(
    cache.capture("history:old", browser, { allowNavigation: true }),
    /Lost fragment/
  );
  assert.equal(cache.get("history:old"), null);
});

test("repeated renderer failures preserve the last valid image", async () => {
  const { browser, global } = fixture();
  const cache = new SnapshotCache();
  const previous = await cache.capture("tab", browser);
  global.drawSnapshot = () => {
    throw Object.assign(new Error("Lost fragment"), {
      result: Cr.NS_ERROR_LOSS_OF_SIGNIFICANT_DATA,
    });
  };
  await assert.rejects(cache.capture("tab", browser), /Lost fragment/);
  assert.equal(cache.get("tab"), previous);
});
