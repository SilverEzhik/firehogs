/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MiniWindows } from "resource:///modules/hedgehog/MiniWindows.sys.mjs";

import { BrowserWindowTracker } from "resource:///modules/BrowserWindowTracker.sys.mjs";
import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = {};
XPCOMUtils.defineLazyServiceGetter(
  lazy,
  "clipboard",
  "@mozilla.org/widget/clipboardhelper;1",
  Ci.nsIClipboardHelper
);

const selectedURL = win => {
  const tab = win.gBrowser.selectedTab;
  return (win.Hedgehog?.shared?.liveTab(tab) ?? tab).linkedBrowser.currentURI
    .spec;
};

// A shortcut is saved as Carbon modifier bits, the key's DOM `code` and the
// label Firefox shows for it: "6400 KeyK ⌃⌥⌘K".
const parse = text => {
  const [modifiers, code = ""] = text.split(" ");
  // Command, Option or Control.
  if (code && !(modifiers & 6400)) {
    throw new Error("A global shortcut needs Command, Option, or Control");
  }
  return { code, modifiers: code ? Number(modifiers) : 0 };
};

export const GlobalShortcuts = {
  started: false,
  lastFocused: null,
  lastURL: null,

  get native() {
    return Services.hedgehogNative ?? null;
  },

  // Called when `win` may have become the window in use.
  remember(win) {
    if (!win.document.hasFocus()) {
      return;
    }
    this.lastFocused = new WeakRef(win);
    try {
      this.lastURL = selectedURL(win);
    } catch {}
  },

  configure(focus, copy) {
    const first = parse(focus);
    const second = parse(copy);
    if (
      first.modifiers &&
      first.code === second.code &&
      first.modifiers === second.modifiers
    ) {
      throw new Error("Choose different global shortcuts for focus and copy");
    }
    const native = this.native;
    if (!native) {
      throw new Error("Global shortcuts currently require macOS");
    }
    // On failure the native side keeps the previous shortcuts registered.
    try {
      native.configureShortcuts(
        first.code,
        first.modifiers,
        second.code,
        second.modifiers
      );
    } catch (error) {
      throw new Error(
        "That shortcut is already in use or could not be registered",
        { cause: error }
      );
    }
    this.registrationError = null;
    Services.prefs.setStringPref("browser.hedgehog.shortcut.focus", focus);
    Services.prefs.setStringPref("browser.hedgehog.shortcut.copy", copy);
  },

  start(win) {
    this.remember(win);
    if (this.started || !this.native) {
      return;
    }
    this.started = true;
    try {
      this.configure(
        Services.prefs.getStringPref("browser.hedgehog.shortcut.focus"),
        Services.prefs.getStringPref("browser.hedgehog.shortcut.copy")
      );
    } catch (error) {
      // A conflicting OS shortcut must not prevent tab restoration or startup.
      this.registrationError = error.message;
      console.warn("Firehogs global shortcuts unavailable:", error);
    }
    Services.obs.addObserver(
      (_subject, _topic, action) => this.run(action),
      "hedgehog-global-shortcut"
    );
  },

  run(action) {
    let win = this.lastFocused?.deref();
    if (!win || win.closed) {
      win = Services.wm.getMostRecentWindow("navigator:browser");
    }
    if (!win) {
      if (action === "copy" && this.lastURL) {
        lazy.clipboard.copyString(this.lastURL);
      } else if (action === "focus") {
        BrowserWindowTracker.promiseOpenWindow().then(async opened => {
          await opened.Hedgehog.ready;
          opened.focus();
          opened.gURLBar.select();
        });
      }
      return;
    }
    if (action === "focus") {
      MiniWindows.revealForAddressFocus(win);
      win.focus();
      win.gURLBar.select();
    } else if (action === "copy") {
      lazy.clipboard.copyString(selectedURL(win));
    }
  },
};
