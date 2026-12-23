/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

pref("startup.homepage_override_url", "");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");

// Number of usages of the web console.
// If this is less than 5, then pasting code into the web console is disabled
pref("devtools.selfxss.count", 5);

// Firefox behavior Firehogs changes.
pref("browser.startup.homepage", "chrome://browser/content/blanktab.html");
pref("browser.newtabpage.enabled", false);
pref("browser.warnOnQuitShortcut", false);
pref("browser.urlbar.trimURLs", false);
pref("browser.aboutwelcome.enabled", false);
pref("browser.discovery.enabled", false);
// Like Zen, Firehogs brings back its windows and shared tabs, and a crash
// never asks first. With another startup page, one window gets the tabs.
pref("browser.startup.page", 3);
pref("browser.sessionstore.max_resumed_crashes", -1);
pref("app.shield.optoutstudies.enabled", false);
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("datareporting.healthreport.uploadEnabled", false);
pref("datareporting.usage.uploadEnabled", false);

// Firehogs features.
pref("browser.hedgehog.columnWidth", 430);
pref("browser.hedgehog.hideSingleTab", true);
pref("browser.hedgehog.shortcut.focus", "");
pref("browser.hedgehog.shortcut.copy", "");
