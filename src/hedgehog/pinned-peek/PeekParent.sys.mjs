/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PeekData } from "resource:///modules/hedgehog/PeekData.sys.mjs";

/**
 * Passes the first input after a notification click on to Peek.
 */
export class HedgehogPeekParent extends JSWindowActorParent {
  receiveMessage(message) {
    PeekData.userInput(
      this.browsingContext.top.embedderElement,
      message.data.token
    );
  }
}
