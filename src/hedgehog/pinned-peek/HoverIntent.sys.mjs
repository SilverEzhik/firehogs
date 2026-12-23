/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export function containsPoint(rect, point) {
  return (
    point &&
    point.x >= rect.left &&
    point.x <= rect.right &&
    point.y >= rect.top &&
    point.y <= rect.bottom
  );
}

function distance(rect, point) {
  return Math.hypot(
    Math.max(rect.left - point.x, 0, point.x - rect.right),
    Math.max(rect.top - point.y, 0, point.y - rect.bottom)
  );
}

// Preserve a menu while the pointer advances through the triangle from its
// anchor toward the popup's facing edge, including diagonals over other rows.
// Screen coordinates also handle popups moved to another edge by the OS.
export function aimsAtPanel(origin, previous, point, rect, padding = 8) {
  if (
    !origin ||
    !previous ||
    !point ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    containsPoint(rect, origin)
  ) {
    return false;
  }
  if (containsPoint(rect, point)) {
    return true;
  }
  // screenX/Y round to CSS pixels. A shallow diagonal often has successive
  // samples on the same row; require overall progress and reject backtracking.
  if (
    distance(rect, point) >= distance(rect, origin) - 0.5 ||
    distance(rect, point) > distance(rect, previous) + 0.75
  ) {
    return false;
  }
  // Intersect the ray through the pointer with the popup. This is the usual
  // intent triangle for a facing edge, and also covers both visible edges when
  // screen clamping puts the anchor diagonally outside a popup corner.
  let enter = 0,
    exit = Infinity;
  for (const [axis, low, high] of [
    ["x", rect.left - padding, rect.right + padding],
    ["y", rect.top - padding, rect.bottom + padding],
  ]) {
    const delta = point[axis] - origin[axis];
    if (Math.abs(delta) < 0.001) {
      if (origin[axis] < low || origin[axis] > high) {
        return false;
      }
      continue;
    }
    const first = (low - origin[axis]) / delta,
      second = (high - origin[axis]) / delta;
    enter = Math.max(enter, Math.min(first, second));
    exit = Math.min(exit, Math.max(first, second));
  }
  return exit >= Math.max(enter, 1);
}
