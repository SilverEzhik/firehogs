/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Module loader for property tests: resolves Firehogs' resource:///modules/hedgehog/
// modules to src/hedgehog/**, resolves selected real Firefox modules in engine/,
// and routes platform-only Gecko modules through globalThis.__geckoHarness so
// every property trial can reset state cleanly (referential transparency).

import { globSync } from "node:fs";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const repoRoot = new URL("../../", import.meta.url);
const hedgehogRoot = new URL("../../src/hedgehog/", import.meta.url);
const engineRoot = new URL("../../engine/", import.meta.url);

// Real Firefox modules from engine/ that run directly in Node for property tests.
const REAL_ENGINE_MODULES = new Map([
  [
    "moz-src:///browser/components/miniwindow/MiniWindow.sys.mjs",
    "browser/components/miniwindow/MiniWindow.sys.mjs",
  ],
]);

// Controllable Gecko module shims backed by globalThis.__geckoHarness.
const SHIM_EXPORTS = {
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs": ["SessionStore"],
  "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs": ["TabStateFlusher"],
  "moz-src:///browser/components/downloads/DownloadsViewUI.sys.mjs": ["DownloadsViewUI"],
  "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs": ["CustomizableUI"],
  "moz-src:///browser/components/customizableui/PanelMultiView.sys.mjs": ["PanelMultiView"],
  "moz-src:///browser/components/miniwindow/MiniWindowManager.sys.mjs": ["MiniWindowManager"],
  "resource:///modules/URILoadingHelper.sys.mjs": ["URILoadingHelper"],
  "resource:///modules/BrowserWindowTracker.sys.mjs": ["BrowserWindowTracker"],
  "resource://gre/modules/AsyncShutdown.sys.mjs": ["AsyncShutdown"],
  "resource://gre/modules/JSONFile.sys.mjs": ["JSONFile"],
  "resource://gre/modules/PrivateBrowsingUtils.sys.mjs": ["PrivateBrowsingUtils"],
  "resource://gre/modules/BrowserUtils.sys.mjs": ["BrowserUtils"],
  "resource://gre/modules/XPCOMUtils.sys.mjs": ["XPCOMUtils"],
  "resource://gre/modules/FileUtils.sys.mjs": ["FileUtils"],
  "resource://gre/modules/Timer.sys.mjs": ["setTimeout", "clearTimeout"],
  "resource://gre/modules/NetUtil.sys.mjs": ["NetUtil"],
};

function makeProxyModule(specifier, names) {
  const lines = names.map(
    name =>
      `export const ${name} = new Proxy(function () {}, {
        get(_t, prop) {
          const target = globalThis.__geckoHarness?.modules?.[${JSON.stringify(specifier)}]?.[${JSON.stringify(name)}];
          if (!target) throw new Error("Unconfigured Gecko shim: ${specifier}#${name}." + String(prop));
          const val = Reflect.get(target, prop, target);
          return typeof val === "function" && !/^[A-Z]/.test(String(prop))
            ? val.bind(target)
            : val;
        },
        set(_t, prop, value) {
          const target = globalThis.__geckoHarness?.modules?.[${JSON.stringify(specifier)}]?.[${JSON.stringify(name)}];
          if (!target) throw new Error("Unconfigured Gecko shim: ${specifier}#${name}");
          return Reflect.set(target, prop, value, target);
        },
        apply(_t, thisArg, args) {
          const target = globalThis.__geckoHarness?.modules?.[${JSON.stringify(specifier)}]?.[${JSON.stringify(name)}];
          if (!target) throw new Error("Unconfigured Gecko shim call: ${specifier}#${name}");
          return Reflect.apply(target, thisArg, args);
        },
        construct(_t, args, newTarget) {
          const target = globalThis.__geckoHarness?.modules?.[${JSON.stringify(specifier)}]?.[${JSON.stringify(name)}];
          if (!target) throw new Error("Unconfigured Gecko shim ctor: ${specifier}#${name}");
          return Reflect.construct(target, args);
        },
      });`
  );
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(lines.join("\n"))}`;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const hedgehogName = /^resource:\/\/\/modules\/hedgehog\/(.+)$/.exec(specifier)?.[1];
    if (hedgehogName) {
      const [file] = globSync(`**/${hedgehogName}`, { cwd: hedgehogRoot });
      if (file) {
        return {
          url: pathToFileURL(new URL(file, hedgehogRoot).pathname).href,
          shortCircuit: true,
        };
      }
    }
    if (REAL_ENGINE_MODULES.has(specifier)) {
      return {
        url: pathToFileURL(new URL(REAL_ENGINE_MODULES.get(specifier), engineRoot).pathname)
          .href,
        shortCircuit: true,
      };
    }
    if (Object.hasOwn(SHIM_EXPORTS, specifier)) {
      return {
        url: makeProxyModule(specifier, SHIM_EXPORTS[specifier]),
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

// Minimal Gecko globals wired to globalThis.__geckoHarness so each trial can
// inject fresh isolated state.
globalThis.ChromeUtils = {
  defineESModuleGetters(target, map) {
    for (const [name, specifier] of Object.entries(map)) {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: true,
        get() {
          const mod = globalThis.__geckoHarness?.modules?.[specifier];
          if (!mod || !(name in mod)) {
            throw new Error(`Unconfigured lazy getter ${name} from ${specifier}`);
          }
          return mod[name];
        },
      });
    }
  },
  defineLazyGetter(target, name, fn) {
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: true,
      get() {
        return fn();
      },
    });
  },
  registerWindowActor() {},
  now: () => performance.now(),
};

globalThis.JSWindowActorChild = class {};
globalThis.JSWindowActorParent = class {};
globalThis.Cr = {
  NS_ERROR_LOSS_OF_SIGNIFICANT_DATA: 0x80460003,
  NS_ERROR_ABORT: 0x80004004,
};
globalThis.Ci = {
  nsIWebNavigation: {
    LOAD_FLAGS_NONE: 0,
    LOAD_FLAGS_REPLACE_HISTORY: 0x100,
  },
  nsIWebProgressListener: {
    STATE_START: 1,
    STATE_STOP: 16,
    STATE_IS_DOCUMENT: 0x20000,
    STATE_IS_WINDOW: 0x80000,
    STATE_IS_NETWORK: 0x40000,
    LOCATION_CHANGE_SAME_DOCUMENT: 1,
  },
  nsIBrowserDOMWindow: {
    OPEN_DEFAULTWINDOW: 0,
    OPEN_CURRENTWINDOW: 1,
    OPEN_NEWWINDOW: 2,
    OPEN_NEWTAB: 3,
    OPEN_NEWTAB_BACKGROUND: 5,
  },
  nsIBaseWindow: {},
  nsIScriptSecurityManager: { STANDARD: 0 },
};

// Keep repoRoot exported via global for tests that compile native code.
globalThis.__firehogsRepoRoot = repoRoot.pathname;

// Default module stubs needed at top-level import time (e.g. class extends,
// XPCOMUtils.defineLazyServiceGetter). Individual tests override modules per trial.
class DefaultDownloadElementShell {
  _updateState() {}
  _updateStateInner() {}
  isCommandEnabled() {
    return false;
  }
}
globalThis.__geckoHarness = {
  modules: {
    "resource://gre/modules/XPCOMUtils.sys.mjs": {
      XPCOMUtils: {
        defineLazyServiceGetter() {},
        defineLazyPreferenceGetter(target, name, _pref, def) {
          target[name] = def;
        },
      },
    },
    "moz-src:///browser/components/downloads/DownloadsViewUI.sys.mjs": {
      DownloadsViewUI: { DownloadElementShell: DefaultDownloadElementShell },
    },
  },
};
