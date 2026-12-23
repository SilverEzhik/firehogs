/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerPageActor } from "resource:///modules/hedgehog/PageActors.sys.mjs";

export function registerLiveText() {
  if (Services.appinfo.OS !== "Darwin") {
    return;
  }
  registerPageActor("HedgehogLiveText", {
    child: "LiveTextChild.sys.mjs",
    parent: "LiveTextParent.sys.mjs",
    events: {
      mousemove: { capture: true, mozSystemGroup: true },
      mousedown: { capture: true },
      click: { capture: true },
      copy: { capture: true, mozSystemGroup: true },
      dragstart: { capture: true },
      pagehide: {},
    },
  });
}
