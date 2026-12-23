/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from "node:test";
import assert from "node:assert/strict";
import { aimsAtPanel } from "../src/hedgehog/pinned-peek/HoverIntent.sys.mjs";

const rect = (left, top, width = 300, height = 400) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

test("diagonal movement can cross neighboring vertical rows toward either sidebar edge", () => {
  assert.ok(
    aimsAtPanel(
      { x: 20, y: 30 },
      { x: 24, y: 45 },
      { x: 30, y: 90 },
      rect(50, 20)
    )
  );
  assert.ok(
    aimsAtPanel(
      { x: 400, y: 30 },
      { x: 395, y: 45 },
      { x: 390, y: 90 },
      rect(60, 20)
    )
  );
});

test("horizontal tab diagonals can approach popups below or above the tab bar", () => {
  assert.ok(
    aimsAtPanel(
      { x: 20, y: 20 },
      { x: 40, y: 23 },
      { x: 70, y: 28 },
      rect(0, 50)
    )
  );
  assert.ok(
    aimsAtPanel(
      { x: 20, y: 460 },
      { x: 40, y: 456 },
      { x: 70, y: 450 },
      rect(0, 20)
    )
  );
});

test("moving along the strip, away from the panel, or outside its corridor switches normally", () => {
  assert.equal(
    aimsAtPanel(
      { x: 20, y: 30 },
      { x: 20, y: 30 },
      { x: 20, y: 90 },
      rect(50, 20)
    ),
    false
  );
  assert.equal(
    aimsAtPanel(
      { x: 20, y: 30 },
      { x: 35, y: 60 },
      { x: 30, y: 80 },
      rect(50, 20)
    ),
    false
  );
  assert.equal(
    aimsAtPanel(
      { x: 20, y: 30 },
      { x: 25, y: 30 },
      { x: 30, y: 500 },
      rect(50, 20)
    ),
    false
  );
});

test("entering the panel succeeds but a missing anchor or hidden popup grants no grace", () => {
  assert.ok(
    aimsAtPanel(
      { x: 20, y: 30 },
      { x: 30, y: 60 },
      { x: 70, y: 100 },
      rect(50, 20)
    )
  );
  assert.equal(
    aimsAtPanel(null, { x: 30, y: 60 }, { x: 40, y: 70 }, rect(50, 20)),
    false
  );
  assert.equal(
    aimsAtPanel(
      { x: 20, y: 30 },
      { x: 30, y: 60 },
      { x: 40, y: 70 },
      rect(50, 20, 0, 0)
    ),
    false
  );
});

test("a screen-clamped popup accepts approaches to either visible edge of its corner", () => {
  assert.ok(
    aimsAtPanel({ x: 0, y: 0 }, { x: 5, y: 8 }, { x: 25, y: 40 }, rect(50, 50))
  );
  assert.ok(
    aimsAtPanel({ x: 0, y: 0 }, { x: 8, y: 5 }, { x: 40, y: 25 }, rect(50, 50))
  );
});

test("rounded samples in a shallow diagonal retain intent after making progress", () => {
  assert.ok(
    aimsAtPanel(
      { x: 20, y: 20 },
      { x: 40, y: 24 },
      { x: 50, y: 24 },
      rect(0, 50)
    )
  );
  assert.equal(
    aimsAtPanel(
      { x: 20, y: 20 },
      { x: 50, y: 24 },
      { x: 55, y: 22 },
      rect(0, 50)
    ),
    false
  );
});
