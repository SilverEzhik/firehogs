/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Captures a live column whose page may be about to leave its entry.
 */
export class HedgehogColumnsParent extends JSWindowActorParent {
  receiveMessage() {
    const browser = this.browsingContext.top.embedderElement;
    const hedgehog = browser?.documentGlobal.Hedgehog;
    const tab = browser?.documentGlobal?.gBrowser?.getTabForBrowser(browser);
    if (hedgehog?.layout?.activeTabs.has(tab)) {
      hedgehog.columns.capture(tab);
    }
  }
}
