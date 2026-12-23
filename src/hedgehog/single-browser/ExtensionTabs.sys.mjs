/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Every regular window has a <tab> for each shared tab, but only one of them,
// the owner, holds the live page. Extensions see only owners: a shared tab has
// one tab ID, and moving its page to another window looks like a tab move.

function service(tab) {
  return tab?.documentGlobal?.Hedgehog?.shared ?? null;
}

export const ExtensionTabs = {
  // The shared tab's identity, or null for a tab outside the shared set.
  key(tab) {
    const shared = service(tab);
    const id = shared?.id(tab);
    return id ? { shared, id } : null;
  },

  // The <tab> extensions should use for a shared tab, or null once it closed.
  owner({ shared, id }) {
    const owner = shared.owner(id);
    return owner?.isConnected ? owner : null;
  },

  // False for a shared tab's copies in windows that do not hold its page.
  visible(tab) {
    const key = this.key(tab);
    return !key || this.owner(key) === tab;
  },

  // A shared tab's <tab> keeps its panel, for its screenshot, after its page
  // is unloaded.
  discarded(tab) {
    return !tab.linkedPanel || (!!this.key(tab) && tab.hasAttribute("pending"));
  },

  ownerChanged(tab, previous) {
    if (
      previous?.isConnected &&
      previous.documentGlobal !== tab.documentGlobal
    ) {
      Services.obs.notifyObservers(
        { wrappedJSObject: { tab, previous } },
        "hedgehog-tab-owner-changed"
      );
    }
  },
};
