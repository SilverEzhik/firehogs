/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// ?page-KEY links ?feed-KEY. The first feed request for a KEY waits for
// ?release-KEY and returns "Late post"; later ones return "Fresh post" at once.
// ?started-KEY reports whether the first request arrived; ?reset-KEY forgets it.

function rss(title) {
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Slow feed</title><item><title>${title}</title><link>https://example.com/post</link></item></channel></rss>`;
}

function handleRequest(request, response) {
  const [action, key] = request.queryString.split("-");
  response.setHeader("Cache-Control", "no-store", false);
  if (action === "page") {
    response.setHeader("Content-Type", "text/html; charset=utf-8", false);
    response.write(
      `<!doctype html><meta charset="utf-8"><link rel="alternate" type="application/rss+xml" href="slow-feed.sjs?feed-${key}"><title>Slow feed ${key}</title>`
    );
  } else if (action === "feed") {
    response.setHeader("Content-Type", "application/rss+xml", false);
    if (getState("started-" + key)) {
      response.write(rss("Fresh post"));
      return;
    }
    setState("started-" + key, "1");
    response.processAsync();
    setObjectState("held-" + key, response);
  } else if (action === "started") {
    response.write(getState("started-" + key) ? "1" : "");
  } else if (action === "release") {
    getObjectState("held-" + key, held => {
      if (held) {
        held.write(rss("Late post"));
        held.finish();
      }
    });
    setObjectState("held-" + key, null);
    response.write("released");
  } else if (action === "reset") {
    setState("started-" + key, "");
    response.write("reset");
  }
}
