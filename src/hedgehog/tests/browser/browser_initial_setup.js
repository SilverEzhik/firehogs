/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const { AddonTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/AddonTestUtils.sys.mjs"
);
const { runInitialSetup } = ChromeUtils.importESModule(
  "resource:///modules/hedgehog/InitialSetup.sys.mjs"
);
const { SearchService } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/search/SearchService.sys.mjs"
);

// What a new profile should get: no online suggestions, the full results URL,
// and no sponsored content.
const SETTINGS = {
  "browser.urlbar.suggest.searches": false,
  "browser.urlbar.suggest.trending": false,
  "browser.urlbar.suggest.quicksuggest.all": false,
  "browser.urlbar.quicksuggest.online.enabled": false,
  "browser.urlbar.showSearchTerms.enabled": false,
  "browser.urlbar.suggest.quicksuggest.sponsored": false,
  "browser.newtabpage.activity-stream.showSponsored": false,
  "browser.newtabpage.activity-stream.showSponsoredTopSites": false,
};

function readPref(name, value) {
  return typeof value === "boolean"
    ? Services.prefs.getBoolPref(name)
    : Services.prefs.getStringPref(name);
}

add_task(async function a_new_profile_gets_the_firehogs_settings() {
  const saved = Object.keys(SETTINGS)
    .filter(name => Services.prefs.prefHasUserValue(name))
    .map(name => [name, readPref(name, SETTINGS[name])]);
  const engine = await SearchService.getDefault();
  registerCleanupFunction(async () => {
    for (const name of Object.keys(SETTINGS)) {
      Services.prefs.clearUserPref(name);
    }
    for (const [name, value] of saved) {
      if (typeof value === "boolean") {
        Services.prefs.setBoolPref(name, value);
      } else {
        Services.prefs.setStringPref(name, value);
      }
    }
    Services.prefs.setBoolPref("browser.hedgehog.initialSetup.done", true);
    await SearchService.setDefault(engine, SearchService.CHANGE_REASON.UNKNOWN);
  });

  for (const name of Object.keys(SETTINGS)) {
    Services.prefs.clearUserPref(name);
  }
  // A profile value differs from both the Firefox default and Firehogs's
  // choice only when the default is changed, as a remote default might.
  const defaults = Services.prefs.getDefaultBranch("");
  defaults.setBoolPref("browser.urlbar.suggest.trending", false);
  Services.prefs.setBoolPref("browser.urlbar.suggest.trending", true);
  Services.prefs.clearUserPref("browser.hedgehog.initialSetup.done");
  await runInitialSetup();
  for (const [name, value] of Object.entries(SETTINGS)) {
    if (name === "browser.urlbar.suggest.trending") {
      continue;
    }
    is(readPref(name, value), value, `${name} is set`);
    ok(
      Services.prefs.prefHasUserValue(name),
      `${name} is a user choice, as Settings stores it`
    );
  }
  ok(
    Services.prefs.getBoolPref("browser.urlbar.suggest.trending"),
    "A value already in the profile is kept"
  );
  defaults.setBoolPref("browser.urlbar.suggest.trending", true);
  is(
    (await SearchService.getDefault()).name,
    "DuckDuckGo",
    "DuckDuckGo is the default search engine"
  );
  is(
    (await SearchService.getDefaultPrivate()).name,
    "DuckDuckGo",
    "Private windows also use DuckDuckGo"
  );

  Services.prefs.clearUserPref("browser.urlbar.suggest.searches");
  await runInitialSetup();
  ok(
    !Services.prefs.prefHasUserValue("browser.urlbar.suggest.searches"),
    "A preference reset after initial setup stays reset"
  );
  is(
    Services.prefs.getStringPref("browser.startup.homepage"),
    "chrome://browser/content/blanktab.html",
    "New windows open a blank page by default"
  );
  ok(
    !Services.prefs.getBoolPref("browser.newtabpage.enabled"),
    "New tabs are blank by default"
  );
});

add_task(async function the_bundled_ublock_is_allowed_in_private_windows() {
  const id = "uBlock0@raymondhill.net";
  const { AddonManager } = ChromeUtils.importESModule(
    "resource://gre/modules/AddonManager.sys.mjs"
  );
  const { ExtensionPermissions } = ChromeUtils.importESModule(
    "resource://gre/modules/ExtensionPermissions.sys.mjs"
  );
  const PRIVATE = {
    permissions: ["internal:privateBrowsingAllowed"],
    origins: [],
  };
  let addon = await AddonManager.getAddonByID(id);
  if (!addon) {
    // Test profiles skip distribution add-ons; install the one Firehogs ships.
    const xpi = Services.dirsvc.get("XREAppDist", Ci.nsIFile);
    xpi.append("extensions");
    xpi.append(id + ".xpi");
    const install = await AddonManager.getInstallForFile(xpi);
    const started = AddonTestUtils.promiseWebExtensionStartup(id);
    await install.install();
    await started;
    addon = await AddonManager.getAddonByID(id);
    registerCleanupFunction(() => addon.uninstall());
  }
  await ExtensionPermissions.remove(
    id,
    PRIVATE,
    WebExtensionPolicy.getByID(id)?.extension
  );
  await addon.reload();
  ok(
    !WebExtensionPolicy.getByID(id).privateBrowsingAllowed,
    "uBlock starts without private window access"
  );
  const engine = await SearchService.getDefault();
  registerCleanupFunction(async () => {
    Services.prefs.setBoolPref("browser.hedgehog.initialSetup.done", true);
    await SearchService.setDefault(engine, SearchService.CHANGE_REASON.UNKNOWN);
  });
  Services.prefs.clearUserPref("browser.hedgehog.initialSetup.done");
  await runInitialSetup();
  await TestUtils.waitForCondition(
    () => WebExtensionPolicy.getByID(id)?.privateBrowsingAllowed,
    "The running add-on was reloaded with private window access"
  );
  ok(
    (await ExtensionPermissions.get(id)).permissions.includes(
      "internal:privateBrowsingAllowed"
    ),
    "The access is stored the way about:addons stores it"
  );
});
