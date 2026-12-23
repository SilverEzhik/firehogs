/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Firehogs: scripts in the scripts folder replace their stored copies. The
// folder owns the code; FireMonkey keeps whether each script is on, its user
// settings and its GM values. Nothing is written back to the folder.
import {App} from './app.js';
import {Meta} from './meta.js';

export class Folder {

  // cant runtime.sendMessage to the same context
  // callback is set in background.js
  static callback = () => {};

  static init(pref) {
    browser.userscriptsFolder.onChanged.addListener(() => this.load());
    return this.load(pref);
  }

  static #lastLoad = Promise.resolve();
  static #queued = false;

  static load(pref) {
    if (!this.#queued) {
      this.#queued = true;
      const run = () => {
        this.#queued = false;
        return this.#sync(pref);
      };
      this.#lastLoad = this.#lastLoad.then(run, run);
    }
    return this.#lastLoad;
  }

  static async #sync(pref) {
    pref ||= await browser.storage.local.get();
    const files = await browser.userscriptsFolder.list();
    const found = new Set();
    const changed = {};

    files.forEach(({file, text}) => {
      const data = Meta.get(text, pref);
      if (!data?.name) {
        App.log(file, 'Meta Data error', 'error');
        return;
      }

      const id = `_${data.name}`;
      if (found.has(id)) {
        App.log(file, `Another file is already named ${data.name}`, 'error');
        return;
      }
      found.add(id);

      const old = pref[id];
      if (old?.file === file && old.js === data.js && old.css === data.css) { return; }

      data.file = file;
      // the file is the only source of updates
      data.autoUpdate = false;
      pref[id] = changed[id] = data;
    });

    // removed files, or files whose script was renamed
    const removed = App.getIds(pref).filter(id => pref[id].file && !found.has(id));
    removed.forEach(id => delete pref[id]);

    removed[0] && await browser.storage.local.remove(removed);
    const ids = Object.keys(changed);
    ids[0] && await browser.storage.local.set(changed);

    // register message to background.js
    (ids[0] || removed[0]) && this.callback({update: 'script', pref, ids: [...ids, ...removed]});
  }
}
