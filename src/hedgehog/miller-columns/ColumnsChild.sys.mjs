/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A page's part in Miller columns: a click or Enter may take the page to
 * another history entry, so its column is captured before the page reacts.
 */
export class HedgehogColumnsChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type === "pointerdown" || event.key === "Enter") {
      this.sendAsyncMessage("Leaving");
    }
  }
}
