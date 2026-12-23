/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// RSS and Atom feeds a page advertises, resolved against `base`.
export function feedLinks(document, base = document.baseURI) {
  return [...document.querySelectorAll("link[rel~='alternate'][href]")]
    .filter(link =>
      /^(application\/(rss\+xml|atom\+xml)|text\/xml)$/i.test(link.type)
    )
    .map(link => ({ url: new URL(link.getAttribute("href"), base).href }));
}

/**
 * A page's part in Peek: the feeds it advertises, and the first input after a
 * notification click, which lets that click's destination open.
 */
export class HedgehogPeekChild extends JSWindowActorChild {
  handleEvent(event) {
    if (
      event.isTrusted &&
      (event.type === "pointerdown" || event.type === "keydown") &&
      this.notificationClick?.expires > Date.now()
    ) {
      const token = this.notificationClick.token;
      this.notificationClick = null;
      this.sendAsyncMessage("NotificationUserInput", { token });
    }
  }

  receiveMessage(message) {
    if (message.name === "NotificationClickPending") {
      this.notificationClick = message.data.token ? message.data : null;
    } else if (message.name === "Feeds") {
      return feedLinks(this.document);
    }
    return null;
  }
}
