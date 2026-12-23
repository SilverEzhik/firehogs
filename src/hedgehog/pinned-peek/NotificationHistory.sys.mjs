/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The http or https URL that `spec` names, or null.
export function webURL(spec, base) {
  const url = URL.parse(spec, base);
  return ["https:", "http:"].includes(url?.protocol) ? url.href : null;
}

/**
 * Recent web notifications, capped per origin and in total.
 */
export class NotificationHistory {
  constructor({ perOrigin = 20, total = 200 } = {}) {
    this.perOrigin = perOrigin;
    this.total = total;
    this.items = new Map();
  }

  add({
    id,
    origin,
    title,
    text,
    url = null,
    timestamp = Date.now(),
  }) {
    if (
      ![id, origin, title, text].every(value => typeof value === "string") ||
      !origin ||
      !id ||
      !Number.isFinite(timestamp) ||
      origin.includes("privateBrowsingId=")
    ) {
      throw new TypeError("Invalid notification record");
    }
    if (url !== null) {
      url = typeof url === "string" && url.length <= 8192 && webURL(url);
      if (!url) {
        throw new TypeError("Invalid notification destination");
      }
    }
    this.items.set(`${origin}\0${id}`, {
      id,
      origin,
      title: title.slice(0, 512),
      text: text.slice(0, 4096),
      url,
      timestamp,
    });
    const counts = new Map();
    const ordered = [...this.items.entries()].sort(
      (a, b) => b[1].timestamp - a[1].timestamp
    );
    this.items = new Map(
      ordered
        .filter(([, item]) => {
          const count = (counts.get(item.origin) || 0) + 1;
          counts.set(item.origin, count);
          return count <= this.perOrigin;
        })
        .slice(0, this.total)
    );
  }

  forOrigin(origin) {
    // origin includes container attributes. Never combine originNoSuffix values.
    return [...this.items.values()]
      .filter(item => item.origin === origin)
      .map(item => ({ ...item }));
  }

  clear() {
    this.items = new Map();
  }

  serialize() {
    return {
      notifications: [...this.items.values()].map(item => ({ ...item })),
    };
  }

  restore(data) {
    if (!Array.isArray(data.notifications)) {
      throw new Error("Invalid notification history");
    }
    const fresh = new NotificationHistory({
      perOrigin: this.perOrigin,
      total: this.total,
    });
    for (const item of data.notifications) {
      fresh.add(item);
    }
    this.items = fresh.items;
  }
}
