/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Firehogs modules import each other by resource:///modules/hedgehog/ URLs.
// Resolve those to the files under src/hedgehog, as the build packages them.
import { globSync } from "node:fs";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const root = new URL("../src/hedgehog/", import.meta.url);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const name = /^resource:\/\/\/modules\/hedgehog\/(.+)$/.exec(
      specifier
    )?.[1];
    if (!name) {
      return nextResolve(specifier, context);
    }
    const [file] = globSync(`**/${name}`, { cwd: root });
    return {
      url: pathToFileURL(new URL(file, root).pathname).href,
      shortCircuit: true,
    };
  },
});

// Firefox's own modules and actors stay out of these tests.
globalThis.ChromeUtils = { defineESModuleGetters() {} };
globalThis.JSWindowActorChild = class {};
