/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

"use strict";

/* global ExtensionAPI, ExtensionCommon, Services */

const { UserscriptsFolder } = ChromeUtils.importESModule(
  "resource:///modules/hedgehog/UserscriptsFolder.sys.mjs"
);

this.userscriptsFolder = class extends ExtensionAPI {
  getAPI(context) {
    return {
      userscriptsFolder: {
        getPath: () => UserscriptsFolder.path,
        list: () => UserscriptsFolder.list(),
        choose: () => UserscriptsFolder.choose(Services.wm.getMostRecentBrowserWindow()),
        reveal: () => UserscriptsFolder.reveal(),
        onChanged: new ExtensionCommon.EventManager({
          context,
          name: "userscriptsFolder.onChanged",
          register: fire => UserscriptsFolder.watch(() => fire.async()),
        }).api(),
      },
    };
  }
};
