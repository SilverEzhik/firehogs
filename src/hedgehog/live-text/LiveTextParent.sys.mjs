/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Finds links, phone numbers and addresses in recognized text with macOS's
 * data detectors, which content processes cannot reach, and opens them.
 */
export class HedgehogLiveTextParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    if (typeof data !== "string") {
      return null;
    }
    if (name === "DetectData") {
      return JSON.parse(Services.hedgehogNative.detectData(data));
    }
    if (name === "OpenDetected") {
      this.open(data);
    }
    return null;
  }

  open(url) {
    const uri = URL.parse(url)?.URI;
    if (!["http", "https", "mailto", "tel"].includes(uri?.scheme)) {
      return;
    }
    this.browsingContext.topChromeWindow?.openWebLinkIn(uri.spec, "tab", {
      triggeringPrincipal: this.manager.documentPrincipal,
    });
  }
}
