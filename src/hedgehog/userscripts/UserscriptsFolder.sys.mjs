/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The folder of user scripts and styles that the bundled FireMonkey loads.
// Files are edited in another app; Firehogs only reads them.

import { FileUtils } from "resource://gre/modules/FileUtils.sys.mjs";

const PREF = "browser.hedgehog.userscripts.folder";

export const UserscriptsFolder = {
  get path() {
    return (
      Services.prefs.getStringPref(PREF, "") ||
      PathUtils.join(
        Services.dirsvc.get("UAppData", Ci.nsIFile).path,
        "Userscripts"
      )
    );
  },

  // Top-level .js and .css files, by name.
  async list() {
    const folder = this.path;
    await IOUtils.makeDirectory(folder, { ignoreExisting: true });
    const paths = (await IOUtils.getChildren(folder))
      .filter(path => /\.(js|css)$/i.test(path))
      .sort();
    // Skips what cannot be read, such as a folder named like a script.
    const reads = await Promise.allSettled(
      paths.map(async path => ({
        file: PathUtils.filename(path),
        text: await IOUtils.readUTF8(path),
      }))
    );
    return reads
      .filter(read => read.status === "fulfilled")
      .map(read => read.value);
  },

  choose(window) {
    const picker = Cc["@mozilla.org/filepicker;1"].createInstance(
      Ci.nsIFilePicker
    );
    picker.init(window.browsingContext, "", Ci.nsIFilePicker.modeGetFolder);
    picker.displayDirectory = new FileUtils.File(this.path);
    return new Promise(resolve =>
      picker.open(result => {
        if (result === Ci.nsIFilePicker.returnOK) {
          Services.prefs.setStringPref(PREF, picker.file.path);
        }
        resolve();
      })
    );
  },

  async reveal() {
    await IOUtils.makeDirectory(this.path, { ignoreExisting: true });
    new FileUtils.File(this.path).launch();
  },

  // Calls `callback` when a file in the folder changes or another folder is
  // chosen. Returns a function that stops watching.
  watch(callback) {
    const native = Services.hedgehogNative;
    const observer = {
      observe: (_subject, topic) => {
        if (topic === "nsPref:changed") {
          native?.watchFolder(this.path);
        }
        callback();
      },
    };
    Services.obs.addObserver(observer, "hedgehog-userscripts-changed");
    Services.prefs.addObserver(PREF, observer);
    native?.watchFolder(this.path);
    return () => {
      Services.obs.removeObserver(observer, "hedgehog-userscripts-changed");
      Services.prefs.removeObserver(PREF, observer);
      native?.watchFolder("");
    };
  },
};
