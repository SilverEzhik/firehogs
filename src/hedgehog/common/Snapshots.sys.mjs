/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  pageActor,
  registerPageActor,
} from "resource:///modules/hedgehog/PageActors.sys.mjs";
import { renderedViewport } from "resource:///modules/hedgehog/PaintChild.sys.mjs";

export function registerPaintActor() {
  registerPageActor("HedgehogPaint", { child: "PaintChild.sys.mjs" });
}

const paintActor = global => pageActor(global, "HedgehogPaint");

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PageThumbs: "resource://gre/modules/PageThumbs.sys.mjs",
  PageThumbsStorage: "resource://gre/modules/PageThumbs.sys.mjs",
});

const MAX_BYTES = 64 * 1024 * 1024;
const fileURL = key => `firehogs-snapshot:${key}`;

/**
 * Capture the document renderer, never a screenshot of the OS window. This
 * works when another application covers Firefox and never captures that app.
 * In particular, an invalid/zero-size capture cannot replace the last good one.
 */
class SnapshotCache {
  constructor() {
    this.images = new Map();
    this.pending = new Map();
    this.restoring = new Map();
    this.cacheable = new WeakSet();
    this.writes = new Set();
    this.keep = null;
  }

  get(key) {
    const image = this.images.get(key);
    if (image) {
      this.images.delete(key);
      this.images.set(key, image);
    }
    return image ?? null;
  }

  // Saves the images whose keys `keep` accepts in Firefox's thumbnail store,
  // whose hourly expiration deletes every file that `keys` no longer lists.
  configurePersistence(keep, keys) {
    this.keep = keep;
    lazy.PageThumbs.addExpirationFilter(done =>
      done([...keys(), ...this.images.keys()].map(fileURL))
    );
    for (const [key, image] of this.images) {
      this.persist(key, image);
    }
  }

  persist(key, image) {
    if (this.keep?.(key)) {
      const write = image.blob
        .arrayBuffer()
        .then(data => lazy.PageThumbsStorage.writeData(fileURL(key), data))
        .catch(error => console.warn("Firehogs screenshot not saved:", error))
        .finally(() => this.writes.delete(write));
      this.writes.add(write);
    }
  }

  remember(key, image) {
    this.images.get(key)?.revoke();
    this.images.delete(key);
    this.images.set(key, image);
    let bytes = 0;
    for (const value of this.images.values()) {
      bytes += value.blob.size;
    }
    for (const [oldKey, old] of this.images) {
      if (bytes <= MAX_BYTES || this.images.size === 1) {
        break;
      }
      old.revoke();
      this.images.delete(oldKey);
      bytes -= old.blob.size;
    }
  }

  restore(key) {
    const image = this.get(key);
    if (image) {
      return Promise.resolve(image);
    }
    if (this.pending.has(key)) {
      return this.pending.get(key);
    }
    if (!this.keep?.(key)) {
      return Promise.resolve(null);
    }
    if (this.restoring.has(key)) {
      return this.restoring.get(key);
    }
    const task = Promise.all(this.writes)
      .then(() => IOUtils.read(lazy.PageThumbs.getThumbnailPath(fileURL(key))))
      .then(
        bytes => {
          if (!this.cacheable.has(task)) {
            return null;
          }
          const existing = this.get(key);
          if (existing) {
            return existing;
          }
          // A PNG stores its pixel size, big-endian, at bytes 16 to 23.
          const header = new DataView(bytes.buffer, bytes.byteOffset);
          const restored = this.fromBlob(
            new Blob([bytes], { type: "image/png" }),
            { width: header.getUint32(16), height: header.getUint32(20) }
          );
          this.remember(key, restored);
          return restored;
        },
        () => null
      )
      .finally(() => this.restoring.delete(key));
    this.cacheable.add(task);
    this.restoring.set(key, task);
    return task;
  }

  capture(key, browser, options = {}) {
    if (this.pending.has(key)) {
      if (options.fresh) {
        return this.pending
          .get(key)
          .catch(() => {})
          .then(() => this.capture(key, browser, { ...options, fresh: false }));
      }
      return this.pending.get(key);
    }
    this.cacheable.delete(this.restoring.get(key));
    const task = this._capture(browser, options)
      .then(image => {
        if (!this.cacheable.has(task) || options.current?.() === false) {
          image.revoke();
          return this.images.get(key) ?? null;
        }
        this.remember(key, image);
        this.persist(key, image);
        return image;
      })
      .finally(() => this.pending.delete(key));
    this.cacheable.add(task);
    this.pending.set(key, task);
    return task;
  }

  async _capture(browser, { allowNavigation = false } = {}) {
    const win = browser.documentGlobal;
    const global = browser.browsingContext?.currentWindowGlobal;
    if (!global) {
      throw new Error("Document has no renderable viewport");
    }
    // Navigation can create a full-width remote viewer before column layout
    // resizes it. Every capture must acknowledge that viewport, not just fresh
    // handoff requests. Hidden owners still use their last renderable viewport.
    const actor = paintActor(global);
    // A parent-process page such as Settings is read directly. Without a rect
    // its snapshot covers an area unrelated to the browser's own size.
    const rendered = actor
      ? await this._flushViewport(browser, actor)
      : !browser.isRemoteBrowser &&
        browser.contentWindow &&
        renderedViewport(browser.contentWindow);
    const scale = win.devicePixelRatio;
    // A null rect requests the scrolled viewport, including fixed elements.
    // A (0,0,w,h) document rect would silently jump to the top of the page.
    // Pages also capture what lies below the viewport, down to the screen's
    // height, so a window made taller later still has pixels to show.
    let rect = null;
    let renderScale = scale;
    let size = null;
    if (rendered?.height) {
      renderScale = rendered.devicePixelRatio;
      size = [
        rendered.width,
        Math.round(Math.max(rendered.height, win.screen.availHeight * scale)),
      ];
      rect = new win.DOMRect(
        rendered.scrollX,
        rendered.scrollY,
        size[0] / renderScale,
        size[1] / renderScale
      );
    }
    const bitmap = await this._drawBitmap(browser, global, rect, renderScale);
    // Encode in the hidden window: a blob belongs to its canvas's global, and
    // reading one owned by a torn-down browser window never settles, which
    // would stall the shutdown screenshot flush. The renderer rounds a zoomed
    // page's rect out to more pixels than the viewport has; the canvas crops
    // them, so the image is never resampled to fit.
    const encodeWindow = Services.appShell.hiddenDOMWindow || win;
    const canvas = new encodeWindow.OffscreenCanvas(
      ...(size ?? [bitmap.width, bitmap.height])
    );
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type: "image/png" });
    if (
      !allowNavigation &&
      browser.browsingContext?.currentWindowGlobal !== global
    ) {
      throw new Error("Document navigated during snapshot capture");
    }
    return this.fromBlob(blob, canvas);
  }

  async _flushViewport(browser, actor) {
    const win = browser.documentGlobal;
    win.windowUtils.updateLayerTree();
    // Chrome layout alone does not tell the remote document its size; the
    // refresh driver sends that on its next tick, which can be long after
    // this query. Send the size now so it precedes the query: the document
    // then either has this viewport already or is about to receive it.
    win.document.synchronouslyUpdateRemoteBrowserDimensions();
    const viewport =
      browser.docShellIsActive && browser.clientWidth && browser.clientHeight
        ? {
            width: Math.round(browser.clientWidth * win.devicePixelRatio),
            height: Math.round(browser.clientHeight * win.devicePixelRatio),
          }
        : null;
    const rendered = await actor.sendQuery("FlushRendering", { viewport });
    // A document that has since moved on to a newer size cannot provide the
    // requested pixels; the caller keeps its last good image.
    if (
      viewport &&
      (Math.abs(rendered.width - viewport.width) > 1 ||
        Math.abs(rendered.height - viewport.height) > 1)
    ) {
      throw new Error("Document viewport is still resizing");
    }
    return rendered;
  }

  async _drawBitmap(browser, global, rect, renderScale) {
    const win = browser.documentGlobal;
    const draw = () =>
      global.drawSnapshot(rect, renderScale, "rgb(255,255,255)");
    const current = () =>
      !win.closed && browser.browsingContext?.currentWindowGlobal === global;
    try {
      return await draw();
    } catch (error) {
      // CrossProcessPaint reports a lost renderer fragment during native
      // surface changes. Retry once without requiring a visible OS window.
      if (error.result !== Cr.NS_ERROR_LOSS_OF_SIGNIFICANT_DATA || !current()) {
        throw error;
      }
      const actor = paintActor(global);
      await (actor
        ? actor.sendQuery("FlushRendering")
        : new Promise(resolve => Services.tm.dispatchToMainThread(resolve)));
      if (!current()) {
        throw error;
      }
      return draw();
    }
  }

  fromBlob(blob, { width, height }) {
    const urls = Services.appShell.hiddenDOMWindow.URL;
    let url = urls.createObjectURL(blob);
    const owners = new Set([this]);
    const release = owner => {
      if (owners.delete(owner) && !owners.size) {
        urls.revokeObjectURL(url);
      }
    };
    return {
      get url() {
        return url;
      },
      width,
      height,
      blob,
      revoke: () => release(this),
      retain: () => {
        if (!owners.size) {
          url = urls.createObjectURL(blob);
        }
        const owner = {};
        owners.add(owner);
        return () => release(owner);
      },
    };
  }

  // Files an image under another key too, sharing its pixels.
  share(key, image) {
    const copy = this.fromBlob(image.blob, image);
    this.remember(key, copy);
    this.persist(key, copy);
    return copy;
  }

  // Drops images from memory; Firefox's thumbnail expiration deletes files.
  forget(key) {
    this.cacheable.delete(this.pending.get(key));
    this.cacheable.delete(this.restoring.get(key));
    this.images.get(key)?.revoke();
    this.images.delete(key);
  }

  forgetPrefix(prefix) {
    for (const key of new Set([
      ...this.images.keys(),
      ...this.pending.keys(),
      ...this.restoring.keys(),
    ])) {
      if (key.startsWith(prefix)) {
        this.forget(key);
      }
    }
  }

  flush() {
    return Promise.all(this.writes);
  }
}

export const Snapshots = new SnapshotCache();

// Decode completion alone does not put a cover on screen. In particular, a
// docshell swap must not remove its live layers before both windows present it.
export function presentSnapshots(...windows) {
  for (const win of new Set(windows)) {
    if (win.closed || !win.docShell) {
      continue;
    }
    win.windowUtils.updateLayerTree();
    win.windowUtils.syncFlushCompositor();
  }
}

// Both history columns and shared-window mirrors use this decoder. Keep the
// old image visible while its replacement decodes and retain each blob URL
// through decoding, even when the cache evicts it during a handoff.
const displayedSnapshots = new WeakMap();
export function snapshotImage(doc) {
  const image = doc.createElementNS("http://www.w3.org/1999/xhtml", "img");
  image.alt = "";
  image.draggable = false;
  return image;
}

export async function prepareSnapshot(doc, snapshot, options) {
  const image = snapshotImage(doc);
  return (await displaySnapshot(image, snapshot, options)) ? image : null;
}

export function displaySnapshot(
  element,
  snapshot,
  { placeholder = true } = {}
) {
  element.classList.toggle("hedgehog-placeholder", placeholder);
  const previous = displayedSnapshots.get(element);
  if (previous?.url === snapshot.url) {
    return previous.ready;
  }
  const release = snapshot.retain();
  const request = { url: snapshot.url };
  const hadImage = !!element.getAttribute("src");
  const decoder = hadImage ? snapshotImage(element.ownerDocument) : element;
  if (!hadImage) {
    element.hidden = true;
  }
  decoder.src = request.url;
  // Superseded callers must await the new request, rather than reporting a
  // decode failure that could remove a still-loading replacement from a column.
  const finish = decoded => {
    release();
    const latest = displayedSnapshots.get(element);
    if (latest !== request) {
      return latest.ready;
    }
    element.hidden = false;
    return decoded;
  };
  request.ready = decoder
    .decode()
    .then(async () => {
      if (hadImage && displayedSnapshots.get(element) === request) {
        element.src = request.url;
        await element.decode();
      }
    })
    .then(
      () => finish(true),
      () => finish(false)
    );
  displayedSnapshots.set(element, request);
  return request.ready;
}
