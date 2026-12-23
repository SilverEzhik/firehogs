/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { createRng, smallCheck, swarmCheck } from "./engine.mjs";

import { Snapshots } from "../../src/hedgehog/common/Snapshots.sys.mjs";
import { aimsAtPanel, containsPoint } from "../../src/hedgehog/pinned-peek/HoverIntent.sys.mjs";
import { UserscriptsFolder } from "../../src/hedgehog/userscripts/UserscriptsFolder.sys.mjs";

// --- 3. HoverIntent: geometric laws over arbitrary rects & pointer paths ---

test("hover_intent_geometric_laws_containment_backtrack_and_degenerate_rects", async () => {
  const rng = createRng(0x99887766);
  for (let i = 0; i < 500; i++) {
    const rect = {
      left: rng.int(0, 500),
      top: rng.int(0, 500),
      width: rng.int(10, 320),
      height: rng.int(10, 300),
    };
    rect.right = rect.left + rect.width;
    rect.bottom = rect.top + rect.height;

    const origin = { x: rng.int(0, 900), y: rng.int(0, 900) };
    const inside = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };

    // Law 1: origin inside rect never grants corridor grace.
    assert.equal(aimsAtPanel(inside, inside, origin, rect), false);

    // Law 2: degenerate rect never grants grace.
    assert.equal(aimsAtPanel(origin, origin, inside, { ...rect, width: 0, right: rect.left }), false);

    if (!containsPoint(rect, origin)) {
      // Law 3: landing inside the rect from outside always succeeds.
      assert.equal(aimsAtPanel(origin, origin, inside, rect), true);

      // Law 4: moving strictly along the ray toward rect center (halfway) succeeds.
      const mid = {
        x: (origin.x + inside.x) / 2,
        y: (origin.y + inside.y) / 2,
      };
      if (!containsPoint(rect, mid)) {
        assert.equal(aimsAtPanel(origin, origin, mid, rect), true);
        // Law 5: reversing back to origin from mid is rejected (no backtracking).
        assert.equal(aimsAtPanel(origin, mid, origin, rect), false);
      }
    }
  }
});

// --- 4. Snapshots: LRU + retain/revoke refcount safety + PLAN §4 double-capture ---

test("snapshots_retain_revoke_refcount_and_lru_invariants_under_swarm", async () => {
  const SnapshotCache = Snapshots.constructor;
  const KEYS = ["t0", "t1", "t0:h0", "t0:h1", "t1:h0"];

  await swarmCheck({
    name: "snapshots_refcount_lru",
    ops: ["capture", "retain", "release", "get", "forget", "forgetPrefix"],
    trials: 60,
    minSteps: 6,
    maxSteps: 30,
    genOp(kind, rng) {
      return {
        kind,
        key: rng.pick(KEYS),
        prefix: rng.pick(["t0:", "t1:"]),
        slot: rng.int(0, 4),
        sizeBytes: rng.pick([1024, 24 * 1024 * 1024]),
      };
    },
    async run(trace) {
      const revoked = new Set();
      let urlSeq = 0;
      globalThis.Services = {
        tm: { dispatchToMainThread: cb => queueMicrotask(cb) },
        appShell: {
          hiddenDOMWindow: {
            OffscreenCanvas: class {
              constructor(w, h) {
                this.width = w;
                this.height = h;
              }
              getContext() {
                return { drawImage() {} };
              }
              async convertToBlob() {
                return { size: currentSize, async arrayBuffer() { return new ArrayBuffer(8); } };
              }
            },
            URL: {
              createObjectURL: () => `blob:${++urlSeq}`,
              revokeObjectURL: url => revoked.add(url),
            },
          },
        },
      };

      let currentSize = 1024;
      const cache = new SnapshotCache();
      const held = []; // [{ url, release }]

      const makeBrowser = () => {
        const global = {
          documentURI: { spec: "https://a.test/" },
          drawSnapshot: async () => ({ width: 800, height: 600, close() {} }),
        };
        return {
          clientWidth: 0,
          clientHeight: 0,
          browsingContext: { currentWindowGlobal: global },
          documentGlobal: { devicePixelRatio: 2, closed: false },
        };
      };

      for (const op of trace) {
        if (op.kind === "capture") {
          currentSize = op.sizeBytes;
          await cache.capture(op.key, makeBrowser());
        } else if (op.kind === "get") {
          const img = cache.get(op.key);
          if (img) {
            assert.equal(revoked.has(img.url), false, `live cache entry ${op.key} has revoked URL`);
          }
        } else if (op.kind === "retain") {
          const img = cache.get(op.key);
          if (img) {
            const release = img.retain();
            held.push({ url: img.url, release });
          }
        } else if (op.kind === "release" && held.length) {
          const idx = op.slot % held.length;
          const [entry] = held.splice(idx, 1);
          entry.release();
        } else if (op.kind === "forget") {
          cache.forget(op.key);
        } else if (op.kind === "forgetPrefix") {
          cache.forgetPrefix(op.prefix);
        }

        // RepInv: NO currently retained URL may ever be revoked, even after LRU eviction or forget.
        for (const entry of held) {
          assert.equal(
            revoked.has(entry.url),
            false,
            `URL ${entry.url} was revoked while still retained by a consumer`
          );
        }
        // RepInv: cache stays within 64 MiB (unless holding 1 oversized entry).
        let bytes = 0;
        for (const img of cache.images.values()) bytes += img.blob.size;
        assert.ok(bytes <= 64 * 1024 * 1024 || cache.images.size <= 1, `LRU budget exceeded: ${bytes}`);
      }
      for (const entry of held) entry.release();
    },
  });
});


test("userscripts_folder_list_skips_directories_and_unreadable_entries", async () => {
  // Reified FsMap test (proptest-praxis §4) over a fresh temp dir per trial.
  await smallCheck(
    "userscripts_fs_fault_tolerance",
    [
      { files: { "a.js": "// a", "b.css": "body{}", "notes.txt": "ignore" }, dirs: ["sneaky.js"] },
      { files: { "good.js": "// ok", "locked.js": "// nope" }, dirs: [], unreadable: ["locked.js"] },
    ],
    async spec => {
      const dir = mkdtempSync(join(tmpdir(), "firehogs-userscripts-"));
      try {
        for (const [name, content] of Object.entries(spec.files)) {
          writeFileSync(join(dir, name), content);
        }
        for (const d of spec.dirs) {
          mkdirSync(join(dir, d));
        }
        for (const name of spec.unreadable ?? []) {
          chmodSync(join(dir, name), 0o000);
        }

        globalThis.Services = {
          prefs: { getStringPref: () => dir },
        };
        globalThis.PathUtils = { filename: p => basename(p) };
        globalThis.IOUtils = {
          makeDirectory: async () => {},
          getChildren: async folder => readdirSync(folder).map(f => join(folder, f)),
          stat: async path => ({ type: statSync(path).isFile() ? "regular" : "directory" }),
          readUTF8: async path => readFileSync(path, "utf8"),
        };

        const listed = await UserscriptsFolder.list();
        const unreadable = new Set(spec.unreadable ?? []);
        const expectedFiles = Object.keys(spec.files)
          .filter(f => /\.(js|css)$/i.test(f) && !unreadable.has(f))
          .sort();
        assert.deepEqual(
          listed.map(x => x.file),
          expectedFiles
        );
      } finally {
        for (const name of spec.unreadable ?? []) {
          try {
            chmodSync(join(dir, name), 0o644);
          } catch {}
        }
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );
});
