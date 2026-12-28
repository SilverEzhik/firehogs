/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { URILoadingHelper } from "resource:///modules/URILoadingHelper.sys.mjs";
import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";
import { MiniWindow } from "moz-src:///browser/components/miniwindow/MiniWindow.sys.mjs";
import { MiniWindowManager } from "moz-src:///browser/components/miniwindow/MiniWindowManager.sys.mjs";

const minis = new Map();

// The Firehogs window a mini opened from, until the mini is dragged off it.
function callerOf(win) {
  const caller = win.opener;
  return caller && !caller.closed ? caller : null;
}

function findMini(callerWindow, targetContextId) {
  if (!callerWindow || callerWindow.closed) {
    return null;
  }
  const callerContextId = Number(
    minis.get(callerWindow)?.userContextId ??
      callerWindow.gBrowser?.selectedBrowser?.browsingContext?.originAttributes
        ?.userContextId ??
      0
  );
  if (
    (minis.has(callerWindow) || callerWindow.Hedgehog?.isMini) &&
    !callerWindow.document.documentElement.hasAttribute(
      "cropped-mini-window"
    ) &&
    callerContextId === targetContextId
  ) {
    return callerWindow;
  }
  for (const [candidate, info] of minis) {
    if (candidate.closed) {
      minis.delete(candidate);
    } else if (
      !info.external &&
      callerOf(candidate) === callerWindow &&
      info.userContextId === targetContextId
    ) {
      return candidate;
    }
  }
  return null;
}

export const MiniWindows = {
  prepare(win, options) {
    let state = minis.get(win);
    if (!state) {
      let background = false;
      try {
        background = options.getPropertyAsBool("inBackground");
      } catch {}
      state = {
        external: options.getPropertyAsBool("fromExternal"),
        background,
        userContextId: 0,
        loading: Boolean(win.delayedStartupPromise),
      };
      minis.set(win, state);
    }
    const root = win.document.documentElement;
    root.setAttribute("mini-window", "true");
    root.setAttribute("mini-window-toolbar-pinned", "true");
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
    Services.hedgehogNative?.prepareMini(win, state.external);
    new MiniWindow(MiniWindowManager, null, null, null, win).wrap();
    this.watch(win);
    // Do not wait for delayed startup to place and reveal: it can itself wait
    // for the first paint. Run just after chrome load's SizeShell, while the
    // native surface is clear.
    win.addEventListener(
      "load",
      () =>
        Services.tm.dispatchToMainThread(() => {
          if (win.closed) {
            return;
          }
          const inBackground = state.background;
          state.background = false;
          this.place(win);
          this.reveal(win, inBackground);
        }),
      { once: true }
    );
    win.delayedStartupPromise?.then(() => {
      if (win.closed) {
        return;
      }
      state.loading = false;
      if (state.pending) {
        const { url, principal, background } = state.pending;
        state.pending = null;
        win.gBrowser.fixupAndLoadURIString(url, {
          triggeringPrincipal: principal,
        });
        this.reveal(win, background);
      }
    });
  },
  reveal(win, background = false) {
    Services.hedgehogNative?.revealMini(win, background);
  },
  place(win) {
    const caller = callerOf(win);
    try {
      if (caller) {
        Services.hedgehogNative?.attachWindow(win, caller);
      } else if (minis.get(win)?.external) {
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
  // A web or local file link from another app opens in a mini.
  openExternal(uri, location, forcePrivate, principal) {
    if (
      (location !== Ci.nsIBrowserDOMWindow.OPEN_DEFAULTWINDOW &&
        location !== Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND) ||
      forcePrivate ||
      !(uri.schemeIs("http") || uri.schemeIs("https") || uri.schemeIs("file"))
    ) {
      return false;
    }
    this.open(uri.spec, {
      principal,
      external: true,
      background: location === Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND,
    });
    return true;
  },
  // Each window reuses a single-tab mini; another link from it navigates in place.
  open(
    url,
    {
      callerWindow = null,
      principal = Services.scriptSecurityManager.getSystemPrincipal(),
      userContextId = 0,
      external = false,
      background = false,
    } = {}
  ) {
    const targetContextId = Number(userContextId);
    const mini = external
      ? Services.hedgehogNative?.linkMini()
      : findMini(callerWindow, targetContextId);
    if (mini) {
      const state = minis.get(mini);
      if (state?.loading || !mini.gBrowser?.selectedBrowser) {
        if (state) {
          state.pending = { url, principal, background };
          state.background &&= background;
        }
        return mini;
      }
      mini.gBrowser.fixupAndLoadURIString(url, {
        triggeringPrincipal: principal,
      });
      this.reveal(mini, background);
      return mini;
    }
    const win = URILoadingHelper.openInWindow(
      url,
      {
        hedgehogMini: true,
        fromExternal: external,
        inBackground: background,
        private: callerWindow
          ? PrivateBrowsingUtils.isWindowPrivate(callerWindow)
          : PrivateBrowsingUtils.permanentPrivateBrowsing,
        triggeringPrincipal: principal,
        userContextId: targetContextId,
      },
      callerWindow
    );
    const state = minis.get(win) ?? {
      external,
      background,
      loading: true,
    };
    state.userContextId = targetContextId;
    minis.set(win, state);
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
    const resume = () =>
      Services.tm.dispatchToMainThread(() => {
        if (state.suspended && !win.closed && !win.fullScreen) {
          state.suspended = false;
          this.place(win);
          this.reveal(win);
        }
      });
    const observer = subject => {
      const appWin = win.docShell?.treeOwner
        ?.QueryInterface(Ci.nsIInterfaceRequestor)
        .getInterface(Ci.nsIAppWindow);
      if (appWin && subject === appWin) {
        resume();
      }
    };
    Services.obs.addObserver(
      observer,
      "macos-native-fullscreen-transition-end"
    );
    // A page going full screen takes the mini off its caller until it is
    // windowed again.
    win.addEventListener("willenterfullscreen", () => {
      state.suspended ||= Boolean(Services.hedgehogNative?.suspendMini(win));
    });
    win.addEventListener(
      "MozDOMFullscreen:Exited",
      () => {
        if (
          !Services.prefs.getBoolPref(
            "full-screen-api.macos-native-full-screen",
            true
          ) ||
          Services.prefs.getBoolPref("full-screen-api.ignore-widgets", false)
        ) {
          resume();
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
      () => {
        minis.delete(win);
        Services.obs.removeObserver(
          observer,
          "macos-native-fullscreen-transition-end"
        );
        if (state.focused) {
          callerOf(win)?.focus();
        }
      },
      { once: true }
    );
  },
};
