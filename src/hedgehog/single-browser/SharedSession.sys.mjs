/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Like Zen's session file, one list of the shared tabs is the source of every
// regular window's tabs. It lives in Firefox's own session file, so Firefox's
// backups and crash recovery keep it with the windows it belongs to:
// SessionSaver adds it before each write, and SessionStartup gives it to every
// regular window before Firefox creates any tab.

export const ID_KEY = "hedgehog-logical-id";
// Marks the copy holding the page; the others are blank.
export const OWNER_KEY = "hedgehog-owner";

// The saved tabs: null when nothing was saved. An empty list is a real state.
let saved = null;

function regular(win) {
  return !win.isPrivate && !win.isMiniWindow && !win.isPopup;
}

function isBlank({ entries = [] }) {
  return (
    entries.length < 2 &&
    [undefined, "about:blank", "about:newtab", "about:home"].includes(
      entries[0]?.url
    )
  );
}

// A copy with history beats a blank one; then the owner's copy wins.
function better(copy, kept) {
  return isBlank(copy) === isBlank(kept)
    ? !!copy.extData[OWNER_KEY]
    : !isBlank(copy);
}

// A window's copy of a tab that another window holds the page of.
function mirror({ entries, index, pinned, image, userContextId, extData }) {
  const title = entries[(index || entries.length) - 1]?.title;
  const values = { ...extData };
  delete values[OWNER_KEY];
  return {
    entries: [{ url: "about:blank", title }],
    index: 1,
    pinned,
    image,
    userContextId,
    extData: values,
  };
}

export const SharedSession = {
  get tabs() {
    return saved;
  },

  // The saved state of one shared tab.
  state(id) {
    return saved?.find(tab => tab.extData[ID_KEY] === id) ?? null;
  },

  // Called before Firefox drops blank tabs from a state it is about to write,
  // and with the last regular window as it closes. Windows without shared
  // tabs have not joined the set yet, so they keep the last list.
  collect(state) {
    const kept = new Map();
    for (const tab of state.windows.filter(regular).flatMap(win => win.tabs)) {
      const id = tab.extData?.[ID_KEY];
      // Firefox drops a copy that never loaded, and then its window.
      if (id && !tab.entries.length) {
        tab.entries = [{ url: "about:blank" }];
      }
      if (id && (!kept.has(id) || better(tab, kept.get(id)))) {
        kept.set(id, tab);
      }
    }
    if (kept.size) {
      saved = [...kept.values()];
    }
    if (saved) {
      state.hedgehogTabs = saved;
    }
  },

  // Called when Firefox has read its session file. The first regular window
  // holds the pages; the others hold blank copies.
  restore(state) {
    saved = state?.hedgehogTabs ?? null;
    if (saved) {
      const windows = state.windows.filter(regular);
      if (!windows.length) {
        state.windows.push((windows[0] = {}));
      }
      for (const win of windows) {
        win.tabs = saved.map(tab =>
          win === windows[0]
            ? { ...tab, extData: { ...tab.extData, [OWNER_KEY]: "true" } }
            : mirror(tab)
        );
      }
    }
    return state;
  },
};
