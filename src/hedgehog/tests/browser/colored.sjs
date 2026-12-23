/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

function handleRequest(request, response) {
  if (request.queryString === "download") {
    response.setHeader("Content-Type", "application/octet-stream", false);
    response.setHeader(
      "Content-Disposition",
      'attachment; filename="mini-download.bin"',
      false
    );
    response.write("download fixture");
    return;
  }
  if (request.queryString === "paint-image") {
    response.setHeader("Content-Type", "image/svg+xml", false);
    response.write(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="red"/></svg>'
    );
    return;
  }
  response.setHeader("Content-Type", "text/html; charset=utf-8", false);
  response.setHeader("Cache-Control", "no-store", false);
  const color = request.queryString === "red" ? "240,30,40" : "15,85,180";
  response.write(
    `<!doctype html><title>History color ${color}</title><body style="margin:0;background:rgb(${color});min-height:2500px">History transition fixture${request.queryString === "paint" ? '<img src="colored.sjs?paint-image">' : ""}</body>`
  );
}
