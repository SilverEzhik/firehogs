/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { NotificationHistory } from "../src/hedgehog/pinned-peek/NotificationHistory.sys.mjs";

const item = (id, origin, timestamp = 0) => ({
  id,
  origin,
  title: "Title",
  text: "Notification text",
  timestamp,
});

test("notification history keeps website origins and container identities separate", () => {
  const history = new NotificationHistory();
  history.add(item("a", "https://example.com"));
  history.add(item("b", "https://example.com^userContextId=2"));
  history.add(item("c", "https://other.example.com"));
  assert.equal(history.forOrigin("https://example.com").length, 1);
  assert.equal(
    history.forOrigin("https://example.com^userContextId=2")[0].id,
    "b"
  );
  assert.equal(history.forOrigin("https://example.org").length, 0);
});

test("private notifications cannot enter the persistent buffer or restored history", () => {
  const history = new NotificationHistory();
  assert.throws(() =>
    history.add(item("private", "https://example.com^privateBrowsingId=1"))
  );
  assert.throws(() =>
    history.restore({
      notifications: [
        item("private", "https://example.com^privateBrowsingId=1"),
      ],
    })
  );
  assert.equal(
    history.forOrigin("https://example.com^privateBrowsingId=1").length,
    0
  );
});

test("same-name replacements are scoped to an origin; each origin is bounded and newest first", () => {
  const history = new NotificationHistory({ perOrigin: 2, total: 3 });
  history.add(item("a", "https://one.test", 1));
  history.add(item("b", "https://one.test", 2));
  history.add(item("c", "https://one.test", 3));
  history.add(item("a", "https://two.test", 4));
  history.add({ ...item("a", "https://two.test", 5), text: "Updated" });
  assert.deepEqual(
    history.forOrigin("https://one.test").map(item => item.id),
    ["c", "b"]
  );
  assert.equal(history.forOrigin("https://two.test").length, 1);
  assert.equal(history.forOrigin("https://two.test")[0].text, "Updated");
  const restored = new NotificationHistory({ perOrigin: 2, total: 3 });
  restored.restore(history.serialize());
  assert.deepEqual(restored.serialize(), history.serialize());
});

test("history across origins is bounded and keeps the newest notifications", () => {
  const history = new NotificationHistory({ perOrigin: 2, total: 3 });
  history.add(item("a", "https://one.test", 1));
  history.add(item("b", "https://two.test", 2));
  history.add(item("c", "https://three.test", 3));
  history.add(item("d", "https://four.test", 4));
  assert.equal(history.forOrigin("https://one.test").length, 0);
  for (const origin of [
    "https://two.test",
    "https://three.test",
    "https://four.test",
  ]) {
    assert.equal(history.forOrigin(origin).length, 1);
  }
});

test("notification destinations survive checkpoints and old records remain readable", () => {
  const history = new NotificationHistory();
  const url = "https://example.com/inbox/item?q=one%26two#thread";
  history.add({ ...item("action", "https://example.com", 1), url });
  const restored = new NotificationHistory();
  restored.restore(history.serialize());
  assert.equal(restored.forOrigin("https://example.com")[0].url, url);
  restored.restore({
    notifications: [item("legacy", "https://example.com")],
  });
  assert.equal(restored.forOrigin("https://example.com")[0].url, null);
});

test("persisted notification destinations reject executable and oversized URLs", () => {
  const history = new NotificationHistory();
  for (const url of [
    "javascript:alert(1)",
    "file:///tmp/page",
    "https://example.com/" + "x".repeat(8192),
  ]) {
    assert.throws(() =>
      history.add({ ...item("bad", "https://example.com"), url })
    );
  }
  assert.equal(history.forOrigin("https://example.com").length, 0);
});

test("a restore that fails leaves the history as it was", () => {
  const history = new NotificationHistory();
  history.add(item("kept", "https://example.com"));
  const before = history.serialize();
  assert.throws(() => history.restore({ notifications: null }));
  assert.throws(() =>
    history.restore({ notifications: [item("", "https://example.com")] })
  );
  assert.deepEqual(history.serialize(), before);
});
