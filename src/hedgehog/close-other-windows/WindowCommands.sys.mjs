/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { addAppMenuItem } from "resource:///modules/hedgehog/Menus.sys.mjs";

export function addCloseOtherWindowsItem(win) {
  addAppMenuItem(
    win,
    "appMenu-hedgehog-close-other-windows",
    "Close All Windows Except This One",
    () => closeOtherWindows(win)
  );
}

function closeOtherWindows(current) {
  current.focus();
  // Take a stable list: closing a window mutates the mediator enumeration.
  const others = [...Services.wm.getEnumerator("navigator:browser")].filter(
    win => win !== current && !win.closed
  );
  for (const win of others) {
    // Go through Firefox's close path so beforeunload and download prompts work.
    win.BrowserCommands.tryToCloseWindow();
  }
}
