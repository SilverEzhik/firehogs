/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Firehogs: the scripts folder row in Options. Choosing another folder reloads
// the scripts in background.js.
class FolderOptions {

  static {
    this.path = document.getElementById('scriptsFolder');
    document.getElementById('chooseScriptsFolder').addEventListener('click', () => this.choose());
    document.getElementById('showScriptsFolder').addEventListener('click', () => browser.userscriptsFolder.reveal());
    this.show();
  }

  static async show() {
    this.path.textContent = await browser.userscriptsFolder.getPath();
  }

  static async choose() {
    await browser.userscriptsFolder.choose();
    this.show();
  }
}
