/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The viewport in device pixels, as rendered, and its scroll position.
export function renderedViewport(win) {
  const width = {},
    height = {};
  win.windowUtils.getDocumentViewerSize(width, height);
  return {
    width: width.value,
    height: height.value,
    scrollX: win.scrollX,
    scrollY: win.scrollY,
    devicePixelRatio: win.devicePixelRatio,
  };
}

/**
 * Lets the parent wait until a page has rendered at its current size, and
 * until it has painted, so screenshots and covers match the screen.
 */
export class HedgehogPaintChild extends JSWindowActorChild {
  #lifetime = new AbortController();
  #waiters = 0;

  didDestroy() {
    this.#lifetime.abort();
  }

  #waitForEvent(target, types, matches, read) {
    const done = new AbortController();
    const signal = AbortSignal.any([this.#lifetime.signal, done.signal]);
    this.#waiters++;
    return new Promise(resolve => {
      const listener = event => {
        if (matches(event)) {
          done.abort();
          resolve(Promise.try(read));
        }
      };
      for (const type of types) {
        target.addEventListener(type, listener, { signal });
      }
    }).finally(() => {
      done.abort();
      this.#waiters--;
      if (!this.#waiters && !this.#lifetime.signal.aborted) {
        // Gecko's source signal owns its dependent signals.
        this.#lifetime = new AbortController();
      }
    });
  }

  async receiveMessage(message) {
    const win = this.contentWindow;
    const utils = win.windowUtils;
    switch (message.name) {
      case "FlushRendering": {
        const viewport = message.data?.viewport;
        const flush = () => {
          utils.updateLayerTree();
          return renderedViewport(win);
        };
        const resized = size =>
          !viewport ||
          (Math.abs(size.width - viewport.width) <= 1 &&
            Math.abs(size.height - viewport.height) <= 1);
        const size = flush();
        if (resized(size) || this.document.hidden) {
          return size;
        }
        // The parent sends the size before this query, but the size message
        // has input priority and may run after it. The viewer applies it when
        // it runs, and the next refresh tick fires resize. A resize to some
        // other size means the parent has since sent a newer one; answer with
        // that and let the parent judge it. A hidden page does not tick.
        return this.#waitForEvent(
          win,
          ["resize", "visibilitychange"],
          event => event.type === "resize" || this.document.hidden,
          flush
        );
      }
      case "PaintReady": {
        // A chrome-window paint says nothing about the incoming remote
        // document. Wait for its unsuppressed frame and pending content paint.
        let frames = 0;
        while (frames < 2) {
          await new Promise(resolve => win.requestAnimationFrame(resolve));
          this.#lifetime.signal.throwIfAborted();
          if (
            this.document.readyState === "complete" &&
            !win.document.hidden &&
            !utils.paintingSuppressed
          ) {
            frames++;
          } else {
            frames = 0;
          }
        }
        utils.updateLayerTree();
        if (!utils.isMozAfterPaintPending) {
          return utils.currentInnerWindowID;
        }
        const transaction = utils.lastTransactionId;
        // Normal builds dispatch this chrome-only event to the docshell handler.
        return this.#waitForEvent(
          this.docShell.chromeEventHandler,
          ["MozAfterPaint"],
          event => event.target === win && event.transactionId >= transaction,
          () => utils.currentInnerWindowID
        );
      }
    }
    return null;
  }
}
