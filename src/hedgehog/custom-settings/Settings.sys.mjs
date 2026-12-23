/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Adds the "Tabs and windows" pane to Settings through Firefox's config-based
// panes; SettingsPane.mjs holds its settings.
export const ForkSettings = {
  register(win) {
    const doc = win.document;
    doc.l10n.addResourceIds([
      "browser/hedgehogSettings.ftl",
      "browser/customkeys.ftl",
    ]);
    const category = doc.createElement("moz-page-nav-button");
    category.id = "category-hedgehog";
    category.setAttribute("view", "paneHedgehog");
    category.setAttribute(
      "iconsrc",
      "resource:///modules/hedgehog/Hedgehog.svg"
    );
    category.setAttribute("data-l10n-id", "hedgehog-category");
    doc
      .getElementById("categories")
      .insertBefore(category, doc.getElementById("nav-separator"));
    win.SettingPaneManager.registerPane("hedgehog", {
      l10nId: "hedgehog-pane",
      iconSrc: "resource:///modules/hedgehog/Hedgehog.svg",
      groupIds: [
        "hedgehogLayout",
        "hedgehogShortcuts",
      ],
      module: "resource:///modules/hedgehog/SettingsPane.mjs",
    });
  },
};
