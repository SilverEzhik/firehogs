/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  NotificationHistory,
  webURL,
} from "resource:///modules/hedgehog/NotificationHistory.sys.mjs";
import { PinnedHome } from "resource:///modules/hedgehog/PinnedHome.sys.mjs";
import { feedLinks } from "resource:///modules/hedgehog/PeekChild.sys.mjs";
import {
  pageActor,
  registerPageActor,
} from "resource:///modules/hedgehog/PageActors.sys.mjs";

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { NetUtil } from "resource://gre/modules/NetUtil.sys.mjs";
import { JSONFile } from "resource://gre/modules/JSONFile.sys.mjs";

const CLICK_TIMEOUT_MS = 10_000;
const homeOf = tab => PinnedHome.home(tab) ?? tab.linkedBrowser.currentURI.spec;

const notificationsAllowed = principal =>
  Services.perms.testPermissionFromPrincipal(
    principal,
    "desktop-notification"
  ) === Ci.nsIPermissionManager.ALLOW_ACTION;

// Only notifications of ordinary web pages are recorded.
const recordable = alert =>
  alert.principal?.isContentPrincipal &&
  !alert.principal.originAttributes.privateBrowsingId &&
  !alert.inPrivateBrowsing;

/**
 * Pinned pages' notification history and feed activity, shared by every window.
 */
class PeekDataService {
  history = new NotificationHistory();
  ready = null;
  cache = new Map();
  canPersist = true;
  purged = false;
  cacheEpoch = 0;
  activity = new Map();
  clickTarget = null;

  start() {
    if (this.ready) {
      return this.ready;
    }
    this.store = new JSONFile({
      path: PathUtils.join(PathUtils.profileDir, "hedgehog-notifications.json"),
      beforeSave: () => {
        this.store.data = this.history.serialize();
      },
    });
    this.ready = this.store
      .load()
      .then(() => {
        const data = this.store.data;
        if (data.notifications && !this.purged) {
          const live = [...this.history.items.values()];
          this.history.restore(data);
          for (const item of live) {
            this.history.add(item);
          }
        }
      })
      .catch(error => {
        this.canPersist = false;
        console.error("Could not read pinned-tab notification history:", error);
      });
    Services.obs.addObserver(this, "web-notification-shown");
    Services.obs.addObserver(this, "hedgehog-notification-created");
    Services.obs.addObserver(this, "web-notification-closed");
    Services.obs.addObserver(this, "browser:purge-session-history");
    Services.obs.addObserver(this, "last-pb-context-exited");
    return this.ready;
  }

  observe(subject, topic) {
    if (topic === "hedgehog-notification-created") {
      const bag = subject.QueryInterface(Ci.nsIPropertyBag2);
      const alert = bag.getPropertyAsInterface(
        "alert",
        Ci.nsIAlertNotification
      );
      const principal = alert.principal;
      if (!recordable(alert)) {
        return;
      }
      const key = `${principal.origin}\0${alert.name}`;
      let url = null;
      try {
        const raw = bag.getPropertyAsACString("url");
        url = raw.length <= 8192 ? webURL(raw) : null;
      } catch {}
      this.activity.set(key, {
        url,
        callbacks: bag.getPropertyAsInterface(
          "callbacks",
          Ci.nsIAlertCallbacks
        ),
      });
      while (this.activity.size > this.history.total) {
        this.activity.delete(this.activity.keys().next().value);
      }
      return;
    } else if (topic === "web-notification-closed") {
      const alert = subject.QueryInterface(Ci.nsIAlertNotification);
      if (alert.principal) {
        this.activity.delete(`${alert.principal.origin}\0${alert.name}`);
      }
      return;
    } else if (topic === "last-pb-context-exited") {
      this.cacheEpoch++;
      this.cache.clear();
      return;
    } else if (topic === "browser:purge-session-history") {
      this.cacheEpoch++;
      this.purged = true;
      this.history.clear();
      this.cache.clear();
      this.activity.clear();
      this.endNotificationClick();
    } else if (topic === "web-notification-shown") {
      const alert = subject.QueryInterface(Ci.nsIAlertNotification);
      const principal = alert.principal;
      if (!recordable(alert)) {
        return;
      }
      const id = alert.name || Services.uuid.generateUUID().toString();
      const activity = this.activity.get(`${principal.origin}\0${id}`);
      this.history.add({
        id,
        origin: principal.origin,
        url: activity?.url,
        title: alert.title,
        text: alert.text,
      });
    }
    this.persist().catch(error => console.error(error));
  }

  async persist() {
    await this.ready;
    if (this.canPersist) {
      this.store.saveSoon();
    }
  }

  principal(tab) {
    const url = homeOf(tab);
    const attributes = tab.linkedBrowser.contentPrincipal.originAttributes;
    return Services.scriptSecurityManager.createContentPrincipal(
      Services.io.newURI(url),
      attributes
    );
  }

  openInPin(url, tab) {
    const principal = this.principal(tab);
    if (!webURL(url)) {
      throw new Error("Unsupported activity destination");
    }
    const uri = Services.io.newURI(url);
    Services.scriptSecurityManager.checkLoadURIWithPrincipal(
      principal,
      uri,
      Ci.nsIScriptSecurityManager.STANDARD
    );
    const owner = tab.documentGlobal.Hedgehog?.shared.liveTab(tab) ?? tab;
    owner.linkedBrowser.loadURI(uri, { triggeringPrincipal: principal });
  }

  monitorNotificationInput(target, enabled) {
    const tab = target.service.deref()?.owner(target.id);
    const root = tab?.linkedBrowser?.browsingContext;
    const click = enabled
      ? { token: target.token, expires: target.expires }
      : { token: 0, expires: 0 };
    for (const context of root?.getAllBrowsingContextsInSubtree() ?? []) {
      pageActor(context.currentWindowGlobal, "HedgehogPeek")?.sendAsyncMessage(
        "NotificationClickPending",
        click
      );
    }
  }

  userInput(browser, token) {
    const target = this.clickTarget;
    if (!target || target.token !== token || !browser) {
      return;
    }
    const tab = browser.documentGlobal?.gBrowser?.getTabForBrowser(browser);
    if (tab && target.service.deref()?.id(tab) === target.id) {
      this.endNotificationClick();
    }
  }

  endNotificationClick() {
    const target = this.clickTarget;
    if (target) {
      this.clickTarget = null;
      clearTimeout(target.token);
      this.monitorNotificationInput(target, false);
    }
  }

  didNavigate(browser) {
    const target = this.clickTarget;
    if (!target) {
      return;
    }
    const service = target.service.deref();
    const tab = browser.documentGlobal?.gBrowser?.getTabForBrowser(browser);
    if (
      tab &&
      service?.owner(target.id) === tab &&
      service.id(tab) === target.id
    ) {
      this.endNotificationClick();
    }
  }

  async activateNotification(item, tab) {
    const principal = this.principal(tab);
    if (item.origin !== principal.origin || !notificationsAllowed(principal)) {
      throw new Error(
        "This pinned site's notification permission is no longer enabled."
      );
    }
    if (item.url) {
      this.openInPin(item.url, tab);
      return;
    }
    this.endNotificationClick();
    const service = tab.documentGlobal.Hedgehog.shared;
    this.clickTarget = {
      service: new WeakRef(service),
      id: service.id(tab),
      origin: principal.origin,
      contextId: tab.linkedBrowser.browsingContext.id,
      expires: Date.now() + CLICK_TIMEOUT_MS,
      token: setTimeout(() => this.endNotificationClick(), CLICK_TIMEOUT_MS),
    };
    this.monitorNotificationInput(this.clickTarget, true);
    const activity = this.activity.get(`${principal.origin}\0${item.id}`);
    if (activity?.callbacks) {
      activity.callbacks.onAlertClick();
    } else {
      // The regular notification handler restores persistent service-worker
      // notifications after a restart and uses Firefox's own expired-item fallback.
      await Cc["@mozilla.org/notification-handler;1"]
        .getService(Ci.nsINotificationHandler)
        .respondOnClick(principal, item.id, "", false);
    }
  }

  redirectNotificationNavigation(uri, principal, parent, creating) {
    const target = this.clickTarget;
    if (!target || Date.now() > target.expires) {
      return false;
    }
    if (!webURL(uri?.spec)) {
      return false;
    }
    const service = target.service.deref();
    const tab = service?.owner(target.id);
    const source = parent?.currentWindowGlobal?.documentPrincipal || principal;
    if (
      source?.origin !== target.origin ||
      (parent &&
        ![target.contextId, tab?.linkedBrowser?.browsingContext?.id].includes(
          parent.top.id
        ))
    ) {
      return false;
    }
    // The identity survives handoff or closing a window. Explicitly removing or
    // unpinning the logical pin cancels the pending notification navigation.
    if (
      service?.records.has(target.id) &&
      !service.shuttingDown &&
      service.isLive(tab) &&
      !tab.closing &&
      tab.pinned &&
      this.principal(tab).origin === target.origin
    ) {
      this.openInPin(uri.spec, tab);
    }
    if (creating) {
      throw Components.Exception(
        "Notification opened in its pinned tab",
        Cr.NS_ERROR_ABORT
      );
    }
    return true;
  }

  // What is known about the pin's activity without waiting for a network
  // fetch: "activity", "none", or "unknown" until its feed has been fetched.
  activityState(tab) {
    const home = homeOf(tab);
    const principal = this.principal(tab);
    if (notificationsAllowed(principal)) {
      return this.history.forOrigin(principal.origin).length
        ? "activity"
        : "none";
    }
    if (!webURL(home)) {
      return "none";
    }
    const cached = this.cache.get(`${principal.origin}\0${home}`);
    if (!cached || Date.now() - cached.timestamp >= 10 * 60_000) {
      return "unknown";
    }
    return cached.data.items.length ? "activity" : "none";
  }

  async get(tab, win) {
    await this.start();
    const home = homeOf(tab);
    const principal = this.principal(tab);
    const cacheEpoch = this.cacheEpoch;
    if (notificationsAllowed(principal)) {
      return {
        type: "notifications",
        items: this.history.forOrigin(principal.origin),
      };
    }
    if (!webURL(home)) {
      return { items: [] };
    }
    const key = `${principal.origin}\0${home}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.timestamp < 10 * 60_000) {
      return cached.data;
    }
    let feeds = [];
    if (tab.linkedBrowser.currentURI.spec === home) {
      try {
        feeds = await tab.linkedBrowser.browsingContext.currentWindowGlobal
          .getActor("HedgehogPeek")
          .sendQuery("Feeds");
      } catch {}
    }
    // Discovery always uses the original pinned URL, even after the tab has
    // navigated into an unrelated page or another origin.
    if (!feeds.length) {
      const page = await this.request(home, principal);
      const document = new win.DOMParser().parseFromString(page, "text/html");
      feeds = feedLinks(document, home);
    }
    let data = { items: [] };
    for (const feed of feeds.slice(0, 3)) {
      try {
        const xml = await this.request(feed.url, principal);
        const doc = new win.DOMParser().parseFromString(xml, "application/xml");
        if (doc.querySelector("parsererror")) {
          continue;
        }
        const entries = [
          ...doc.getElementsByTagName("item"),
          ...doc.getElementsByTagNameNS("http://www.w3.org/2005/Atom", "entry"),
        ];
        const text = (element, name) =>
          [...element.children]
            .find(child => child.localName === name)
            ?.textContent?.trim() || "";
        // RSS descriptions and Atom HTML summaries contain a second layer of
        // markup/entities after XML parsing. Gecko's inert HTML-to-text parser
        // decodes it without creating live DOM or loading feed resources.
        const parser = Cc["@mozilla.org/parserutils;1"].getService(
          Ci.nsIParserUtils
        );
        const items = entries
          .slice(0, 20)
          .map(entry => {
            const link = [...entry.children].find(
              child =>
                child.localName === "link" &&
                (!child.getAttribute("rel") ||
                  child.getAttribute("rel") === "alternate")
            );
            const url = webURL(
              link?.getAttribute("href") || link?.textContent?.trim(),
              feed.url
            );
            if (!url) {
              return null;
            }
            return {
              title: text(entry, "title"),
              text: parser
                .convertToPlainText(
                  text(entry, "description") || text(entry, "summary"),
                  0,
                  0
                )
                .trim()
                .slice(0, 1000),
              url,
            };
          })
          .filter(Boolean);
        if (items.length) {
          data = { items };
          break;
        }
      } catch {}
    }
    // A fetch begun in a private window must not recreate its cached activity
    // after the last private context closes (or after a history purge).
    if (cacheEpoch === this.cacheEpoch) {
      this.cache.set(key, { timestamp: Date.now(), data });
    }
    // Keep the cache bounded when many different pages have been pinned.
    if (this.cache.size > 64) {
      this.cache.delete(this.cache.keys().next().value);
    }
    return data;
  }

  request(url, principal) {
    if (!webURL(url)) {
      throw new Error("Unsupported feed URL");
    }
    const uri = Services.io.newURI(url);
    Services.scriptSecurityManager.checkLoadURIWithPrincipal(
      principal,
      uri,
      Ci.nsIScriptSecurityManager.STANDARD
    );
    const channel = NetUtil.newChannel({
      uri,
      loadingPrincipal: principal,
      securityFlags: Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
      contentPolicyType: Ci.nsIContentPolicy.TYPE_OTHER,
    });
    channel.loadFlags |= Ci.nsIRequest.LOAD_BACKGROUND;
    const timeout = setTimeout(
      () => channel.cancel(Cr.NS_ERROR_NET_TIMEOUT),
      10_000
    );
    return new Promise((resolve, reject) => {
      NetUtil.asyncFetch(channel, (stream, status, request) => {
        clearTimeout(timeout);
        try {
          const response = request.QueryInterface(Ci.nsIHttpChannel);
          if (
            !Components.isSuccessCode(status) ||
            !response.requestSucceeded ||
            stream.available() > 2 * 1024 * 1024
          ) {
            throw new Error(`Feed request failed: ${status}`);
          }
          resolve(
            NetUtil.readInputStreamToString(stream, stream.available(), {
              charset: response.contentCharset || "UTF-8",
              replacement: 0xfffd,
            })
          );
        } catch (error) {
          reject(error);
        }
      });
    });
  }
}

export const PeekData = new PeekDataService();

export function registerPeekActor() {
  registerPageActor("HedgehogPeek", {
    child: "PeekChild.sys.mjs",
    parent: "PeekParent.sys.mjs",
    events: { pointerdown: { capture: true }, keydown: { capture: true } },
  });
}
