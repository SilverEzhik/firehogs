/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { SessionStore } from "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs";

const KEY = "hedgehog-pinned-home";

// Each SessionStore write schedules a session save, so skip unchanged values.
export function setTabValue(tab, key, value) {
  if (SessionStore.getCustomTabValue(tab, key) !== value) {
    SessionStore.setCustomTabValue(tab, key, value);
  }
}

export const PinnedHome = {
  get(tab) {
    return SessionStore.getCustomTabValue(tab, KEY) || null;
  },

  // The home of a pinned tab, recorded on first use; null for other tabs.
  home(tab) {
    if (!tab.pinned) {
      return null;
    }
    this.remember(tab);
    return this.get(tab);
  },

  set(tab, url) {
    setTabValue(tab, KEY, url);
  },

  remember(tab) {
    if (!this.get(tab)) {
      const browser = tab.linkedBrowser;
      let url = browser.currentURI.spec;
      // A just-opened link can be pinned before its first document commits.
      // Firefox already records the requested destination while it is busy.
      if (tab.documentGlobal.isBlankPageURL(url) && browser.userTypedValue) {
        try {
          const requested = Services.io.newURI(browser.userTypedValue);
          if (["https", "http", "file"].includes(requested.scheme)) {
            url = requested.spec;
          }
        } catch {}
      }
      SessionStore.setCustomTabValue(tab, KEY, url);
    }
  },

  forget(tab) {
    SessionStore.deleteCustomTabValue(tab, KEY);
  },

  // Like Zen's pinned reset: restore the home as the tab's only history entry,
  // so Back cannot undo it, without the scroll or sessionStorage that would
  // bring a client-routed page back to where it had got to.
  reset(tab) {
    if (!tab.pinned) {
      return false;
    }
    const url = this.home(tab);
    const state = JSON.parse(SessionStore.getTabState(tab));
    const principal = Services.scriptSecurityManager.createContentPrincipal(
      Services.io.newURI(url),
      tab.linkedBrowser.contentPrincipal?.originAttributes ?? {}
    );
    state.entries = [
      {
        url,
        triggeringPrincipal_base64:
          Services.scriptSecurityManager.principalToJSON(principal),
      },
    ];
    state.index = 1;
    // A pending typed URL would load instead of the restored entry.
    delete state.userTypedValue;
    delete state.userTypedClear;
    delete state.scroll;
    delete state.storage;
    if (tab.linkedBrowser.currentURI.spec !== url) {
      delete state.image;
    }
    SessionStore.setTabState(tab, state);
    return true;
  },
};
