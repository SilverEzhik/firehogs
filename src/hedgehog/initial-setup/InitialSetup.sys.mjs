/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Applies Firehogs's starting choices once per profile, through the same
// preference, search service and add-on permission calls that Settings and
// about:addons use, so each choice shows there and can be changed there. A
// remote or regional default cannot override a value chosen this way, and a
// value already set in the profile is kept.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  ExtensionPermissions: "resource://gre/modules/ExtensionPermissions.sys.mjs",
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
});

const SETUP_PREF = "browser.hedgehog.initialSetup.done";
const SEARCH_ENGINE = "DuckDuckGo";
// Bundled add-ons that also run in private windows.
const PRIVATE_WINDOW_ADDONS = ["uBlock0@raymondhill.net"];

const SETTINGS = {
  // Search: no online suggestions in the address bar.
  "browser.urlbar.suggest.searches": false,
  "browser.urlbar.suggest.trending": false,
  "browser.urlbar.suggest.quicksuggest.all": false,
  "browser.urlbar.quicksuggest.online.enabled": false,
  // Show the full URL of a results page, not the search terms.
  "browser.urlbar.showSearchTerms.enabled": false,
  // Sponsored content.
  "browser.urlbar.suggest.quicksuggest.sponsored": false,
  "browser.newtabpage.activity-stream.showSponsored": false,
  "browser.newtabpage.activity-stream.showSponsoredTopSites": false,
};

export function runInitialSetup() {
  return applyInitialSetup().catch(error =>
    console.error("Firehogs initial setup failed", error)
  );
}

async function applyInitialSetup() {
  if (Services.prefs.getBoolPref(SETUP_PREF, false)) {
    return;
  }
  for (const [name, value] of Object.entries(SETTINGS)) {
    if (!Services.prefs.prefHasUserValue(name)) {
      Services.prefs.setBoolPref(name, value);
    }
  }
  await lazy.SearchService.init();
  const engine = lazy.SearchService.getEngineByName(SEARCH_ENGINE);
  if (engine) {
    await lazy.SearchService.setDefault(
      engine,
      lazy.SearchService.CHANGE_REASON.USER
    );
  } else {
    console.warn(`Firehogs initial setup: no ${SEARCH_ENGINE} search engine`);
  }
  for (const id of PRIVATE_WINDOW_ADDONS) {
    await allowInPrivateWindows(id);
  }
  Services.prefs.setBoolPref(SETUP_PREF, true);
}

// Does what about:addons's "Run in Private Windows" toggle does.
async function allowInPrivateWindows(id) {
  const addon = await lazy.AddonManager.getAddonByID(id);
  if (!addon) {
    return;
  }
  const extension = WebExtensionPolicy.getByID(id)?.extension;
  await lazy.ExtensionPermissions.add(
    id,
    { permissions: ["internal:privateBrowsingAllowed"], origins: [] },
    extension
  );
  if (addon.isActive) {
    await addon.reload();
  }
}
