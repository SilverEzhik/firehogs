/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { smallCheck, swarmCheck, product } from "./engine.mjs";
import { PinnedHome } from "../../src/hedgehog/pinned-home/PinnedHome.sys.mjs";

const SYSTEM_PRINCIPAL = { isSystemPrincipal: true, origin: "[System Principal]" };

function createPinnedHarness() {
  const customValues = new WeakMap();
  const loads = [];

  const SessionStore = {
    getCustomTabValue(tab, key) {
      return customValues.get(tab)?.get(key) ?? "";
    },
    setCustomTabValue(tab, key, value) {
      let map = customValues.get(tab);
      if (!map) {
        map = new Map();
        customValues.set(tab, map);
      }
      map.set(key, String(value));
    },
    deleteCustomTabValue(tab, key) {
      customValues.get(tab)?.delete(key);
    },
    getTabState(tab) {
      const extData = Object.fromEntries(customValues.get(tab) ?? []);
      return JSON.stringify({
        entries: structuredClone(tab._state.entries),
        index: tab._state.index,
        scroll: structuredClone(tab._state.scroll),
        storage: structuredClone(tab._state.storage),
        image: tab._state.image,
        pinned: tab.pinned,
        extData,
      });
    },
    setTabState(tab, state) {
      const next = structuredClone(state);
      tab._state.entries = next.entries ?? [];
      tab._state.index = next.index ?? tab._state.entries.length;
      tab._state.scroll = next.scroll;
      tab._state.storage = next.storage;
      tab._state.image = next.image;
      const cur = tab._state.entries[Math.max(0, (tab._state.index || 1) - 1)];
      if (cur?.url) {
        tab.linkedBrowser.currentURI = { spec: cur.url };
      }
      if (next.extData) {
        customValues.set(tab, new Map(Object.entries(next.extData)));
      }
    },
  };

  globalThis.Services = {
    io: {
      newURI(spec) {
        const parsed = new URL(spec);
        return { spec: parsed.href, scheme: parsed.protocol.slice(0, -1) };
      },
    },
    scriptSecurityManager: {
      getSystemPrincipal: () => SYSTEM_PRINCIPAL,
      createContentPrincipal: (uri, attrs = {}) => ({
        isSystemPrincipal: false,
        isContentPrincipal: true,
        origin: new URL(uri.spec).origin,
        attrs,
      }),
      createNullPrincipal: () => ({ isSystemPrincipal: false, isNullPrincipal: true }),
      principalToJSON: principal => JSON.stringify(principal),
    },
  };
  globalThis.__geckoHarness = {
    modules: {
      "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs": { SessionStore },
    },
  };

  function makeTab(url, { pinned = true, userTypedValue = null } = {}) {
    const tab = {
      pinned,
      _state: {
        entries: [{ url, title: "Home" }],
        index: 1,
        scroll: undefined,
        storage: undefined,
        image: "data:image/png;base64,HOMEICON",
      },
      documentGlobal: {
        isBlankPageURL: u => u === "about:blank" || u === "about:newtab",
      },
      linkedBrowser: {
        currentURI: { spec: url },
        userTypedValue,
        loadURI(uri, options = {}) {
          loads.push({ uri: uri.spec, principal: options.triggeringPrincipal });
          // Real Gecko loadURI appends a new session-history entry and keeps scroll/storage.
          tab._state.entries.push({ url: uri.spec, title: "Loaded" });
          tab._state.index = tab._state.entries.length;
          tab.linkedBrowser.currentURI = { spec: uri.spec };
        },
      },
    };
    return tab;
  }

  return { makeTab, loads, SessionStore };
}

test("pinned_home_remember_captures_in_flight_web_urls_and_rejects_executable_schemes", async () => {
  const candidates = [
    ["https://example.com/inbox", true],
    ["http://localhost:8080/app", true],
    ["file:///tmp/index.html", true],
    ["javascript:alert(1)", false],
    ["data:text/html,hi", false],
    ["not a url", false],
  ];
  await smallCheck("pin_while_loading", candidates, ([typed, shouldCapture]) => {
    const { makeTab } = createPinnedHarness();
    const tab = makeTab("about:blank", { pinned: true, userTypedValue: typed });
    PinnedHome.remember(tab);
    const saved = PinnedHome.get(tab);
    if (shouldCapture) {
      assert.equal(saved, new URL(typed).href);
    } else {
      assert.equal(saved, "about:blank");
    }
  });
});

test("pinned_reset_preserves_container_principal_and_never_uses_system_principal", async () => {
  const homes = [
    ["https://mail.example.test/", { userContextId: 0 }],
    ["https://calendar.example.test/week", { userContextId: 2 }],
    ["http://intranet.test/board", { privateBrowsingId: 1 }],
  ];
  await smallCheck("pinned_reset_principal", homes, ([home, originAttributes]) => {
    const { makeTab, loads } = createPinnedHarness();
    const tab = makeTab(home, { pinned: true });
    tab.linkedBrowser.contentPrincipal = { originAttributes };
    PinnedHome.remember(tab);
    // Navigate away, then reset.
    tab._state.entries.push({ url: `${home}thread/42`, title: "Thread" });
    tab._state.index = 2;
    tab._state.image = "data:image/png;base64,OTHERICON";
    tab.linkedBrowser.currentURI = { spec: `${home}thread/42` };

    assert.equal(PinnedHome.reset(tab), true);
    for (const load of loads) {
      assert.notEqual(
        load.principal?.isSystemPrincipal,
        true,
        `PinnedHome.reset loaded ${load.uri} with SystemPrincipal`
      );
    }
    for (const entry of tab._state.entries) {
      const principal = JSON.parse(entry.triggeringPrincipal_base64 ?? "null");
      assert.equal(principal?.isContentPrincipal, true, `${entry.url} lacks a content principal`);
      assert.equal(principal.origin, new URL(home).origin);
      assert.deepEqual(principal.attrs, originAttributes, "reset dropped container/private originAttributes");
    }
    assert.equal(tab._state.image, undefined, "reset kept navigated-away site's stale favicon");
  });
});

test("zen_pinned_reset_clears_back_history_scroll_and_session_storage", async () => {
  await swarmCheck({
    name: "pinned_reset_clean_state",
    ops: ["navigate", "scroll", "setStorage", "reset"],
    trials: 40,
    minSteps: 3,
    maxSteps: 12,
    genOp(kind, rng, step) {
      return {
        kind,
        path: `/p/${rng.int(0, 3)}/${step}`,
        scrollY: rng.int(100, 5000),
      };
    },
    run(trace) {
      const home = "https://app.example.test/home";
      const { makeTab } = createPinnedHarness();
      const tab = makeTab(home, { pinned: true });
      PinnedHome.remember(tab);

      for (const op of trace) {
        if (op.kind === "navigate") {
          const next = `https://app.example.test${op.path}`;
          tab._state.entries.push({ url: next, title: next });
          tab._state.index = tab._state.entries.length;
          tab.linkedBrowser.currentURI = { spec: next };
        } else if (op.kind === "scroll") {
          tab._state.scroll = { scroll: `0,${op.scrollY}` };
        } else if (op.kind === "setStorage") {
          tab._state.storage = { "https://app.example.test": { route: op.path } };
        } else if (op.kind === "reset") {
          PinnedHome.reset(tab);
          assert.equal(tab.linkedBrowser.currentURI.spec, home);
          assert.equal(
            tab._state.entries.length,
            1,
            `reset left ${tab._state.entries.length} history entries (Back would undo reset)`
          );
          assert.equal(tab._state.scroll, undefined, "reset kept stale scroll position");
          assert.equal(tab._state.storage, undefined, "reset kept stale sessionStorage");
          assert.equal(PinnedHome.get(tab), home, "reset lost pinned home URL");
        }
      }
    },
  });
});
