/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event =>
  event.waitUntil(self.clients.claim())
);
self.addEventListener("notificationclick", event => {
  event.notification.close();
  // The browser deliberately handles this open in the existing pin. Its
  // cancelled new-window request is an allowed outcome of clients.openWindow.
  event.waitUntil(
    self.clients.openWindow(event.notification.data.destination).catch(() => {})
  );
});
