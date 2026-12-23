/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Registers a feature's actor in web pages and local files. `child` and
// `parent` are module file names; an actor without a parent module still
// answers queries from the default parent.
export function registerPageActor(name, { child, parent, events }) {
  const module = file => ({
    esModuleURI: `resource:///modules/hedgehog/${file}`,
  });
  ChromeUtils.registerWindowActor(name, {
    allFrames: true,
    safeForUntrustedWebProcess: true,
    matches: ["http://*/*", "https://*/*", "file:///*"],
    child: { ...module(child), events },
    ...(parent && { parent: module(parent) }),
  });
}

// A page's actor called `name`, or null where it does not run.
export function pageActor(global, name) {
  try {
    return global?.getActor(name) ?? null;
  } catch {
    return null;
  }
}
