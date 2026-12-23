/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { URILoadingHelper } from "resource:///modules/URILoadingHelper.sys.mjs";
import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";
import { MiniWindow } from "moz-src:///browser/components/miniwindow/MiniWindow.sys.mjs";
import { MiniWindowManager } from "moz-src:///browser/components/miniwindow/MiniWindowManager.sys.mjs";

const minis = new WeakMap();

// The Firehogs window a mini opened from, until the mini is dragged off it.
function callerOf(win) {
  const caller = win.opener;
  return caller && !caller.closed ? caller : null;
}

export const MiniWindows = {
  prepare(win, options) {
    minis.set(win, { external: options.getPropertyAsBool("fromExternal") });
    const root = win.document.documentElement;
    root.setAttribute("mini-window", "true");
    root.setAttribute("hedgehog-mini", "true");
    // Like the picture-in-picture player: it can join a caller's full-screen
    // Space, and still has a Space of its own when a page in it goes full
    // screen.
    root.setAttribute("macfloatsoverfullscreen", "true");
    // Temporary geometry must never overwrite the main browser's saved size.
    root.removeAttribute("persist");
    win.windowUtils.loadSheetUsingURIString(
      "resource:///modules/hedgehog/Window.css",
      win.windowUtils.AUTHOR_SHEET
    );
    Services.hedgehogNative?.prepareMini(win, minis.get(win).external);
    new MiniWindow(MiniWindowManager, null, null, null, win).wrap();
    this.watch(win);
    // Do not wait for delayed startup: it can itself wait for the first paint.
    // Run just after chrome load's SizeShell, while the native surface is clear.
    win.addEventListener(
      "load",
      () =>
        Services.tm.dispatchToMainThread(() => {
          if (win.closed) {
            return;
          }
          this.place(win);
          this.reveal(win);
        }),
      { once: true }
    );
  },
  reveal(win) {
    Services.hedgehogNative?.revealMini(win);
  },
  place(win) {
    const caller = callerOf(win);
    try {
      if (caller) {
        Services.hedgehogNative?.attachWindow(win, caller);
      } else if (minis.get(win).external) {
        Services.hedgehogNative?.attachExternalWindow(win);
      }
    } catch (error) {
      console.error("Mini attachment unavailable:", error);
    }
  },
  revealForAddressFocus(win) {
    if (
      !win.Hedgehog?.isMini ||
      win.windowUtils.isParentWindowMainWidgetVisible
    ) {
      return;
    }
    // A caller may have minimized or hidden its attached mini. Explicitly
    // focusing this browser should reveal it, and the follow timer must not
    // hide it again while the caller is still offscreen.
    Services.hedgehogNative?.detachWindow(win);
    win.opener = null;
    win.docShell.treeOwner.QueryInterface(Ci.nsIBaseWindow).visibility = true;
    win.restore();
  },
  // A web link from another app opens in a mini.
  openExternal(uri, location, forcePrivate, principal) {
    if (
      location !== Ci.nsIBrowserDOMWindow.OPEN_DEFAULTWINDOW ||
      forcePrivate ||
      !(uri.schemeIs("http") || uri.schemeIs("https"))
    ) {
      return false;
    }
    this.open(uri.spec, { principal, external: true });
    return true;
  },
  // Each window gets one mini; another link from it opens as a tab there.
  open(
    url,
    {
      callerWindow = null,
      principal = Services.scriptSecurityManager.getSystemPrincipal(),
      userContextId = 0,
      external = false,
    } = {}
  ) {
    const mini = external
      ? Services.hedgehogNative?.linkMini()
      : callerWindow &&
        [...Services.wm.getEnumerator("navigator:browser")].find(
          win =>
            minis.has(win) &&
            !minis.get(win).external &&
            !win.closed &&
            callerOf(win) === callerWindow
        );
    if (mini) {
      mini.gBrowser.selectedTab = mini.gBrowser.addTab(url, {
        triggeringPrincipal: principal,
        userContextId: Number(userContextId),
      });
      this.reveal(mini);
      return mini;
    }
    const win = URILoadingHelper.openInWindow(
      url,
      {
        hedgehogMini: true,
        fromExternal: external,
        private: callerWindow
          ? PrivateBrowsingUtils.isWindowPrivate(callerWindow)
          : PrivateBrowsingUtils.permanentPrivateBrowsing,
        triggeringPrincipal: principal,
        userContextId: Number(userContextId),
      },
      callerWindow
    );
    if (external) {
      Services.hedgehogNative?.bindLinkCaller(win);
    }
    return win;
  },

  // A link that turns out to be a download leaves nothing to show.
  firstLoadStopped(win, browser, status) {
    if (
      minis.has(win) &&
      Components.isSuccessCode(status) &&
      browser.currentURI.spec === "about:blank"
    ) {
      win.close();
    }
  },

  watch(win) {
    const state = minis.get(win);
    // A page going full screen takes the mini off its caller until it is
    // windowed again.
    win.addEventListener("willenterfullscreen", () => {
      state.suspended = Services.hedgehogNative?.suspendMini(win);
    });
    win.addEventListener(
      "MozDOMFullscreen:Exited",
      () => {
        if (state.suspended && !win.closed) {
          state.suspended = false;
          this.place(win);
          this.reveal(win);
        }
      },
      true
    );
    // Closing hides the mini before unload, so track whether it was in use.
    win.addEventListener("activate", () => (state.focused = true));
    win.addEventListener("deactivate", () => {
      if (!win.closed) {
        state.focused = false;
      }
    });
    win.addEventListener(
      "unload",
      () => state.focused && callerOf(win)?.focus(),
      { once: true }
    );
  },
};
