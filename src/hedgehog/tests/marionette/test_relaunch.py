# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

import http.server
import threading
from pathlib import Path

from marionette_driver import Wait, errors
from marionette_driver.by import By
from marionette_harness import MarionetteTestCase

PAGE = (
    b"<!doctype html><title>Relaunch</title>"
    b"<style>body{min-height:3000px}</style>"
    b'<input id="draft" value="original">'
    # Fixed, so clicking it does not scroll the page to reach it.
    b'<a id="child" href="/two" target="_blank"'
    b' style="position:fixed;bottom:20px">Open listing</a>'
)


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *args):
        pass


# Runs a chrome script that may await; Marionette reports its value or error.
ASYNC = (
    "const done = arguments[arguments.length - 1];"
    " (async () => {{ {} }})().then(value => done({{ value }}),"
    " error => done({{ error: String(error) }}));"
)


class TestRelaunch(MarionetteTestCase):
    """Real quits and relaunches keep the shared tab set and its pages' state."""

    def setUp(self):
        super().setUp()
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"
        self.marionette.timeout.script = 30
        self.ready()

    def tearDown(self):
        self.server.shutdown()
        self.marionette.restart(in_app=False, clean=True)
        super().tearDown()

    def chrome(self, script, *args):
        self.marionette.set_context("chrome")
        return self.marionette.execute_script(script, script_args=list(args))

    def chrome_async(self, script, *args):
        self.marionette.set_context("chrome")
        result = self.marionette.execute_async_script(
            ASYNC.format(script), script_args=list(args)
        )
        if "error" in result:
            raise AssertionError(result["error"])
        return result.get("value")

    def content(self, script, *args):
        self.marionette.set_context("content")
        return self.marionette.execute_script(script, script_args=list(args))

    def ready(self):
        self.chrome_async("await window.Hedgehog.ready; return true;")

    def relaunch(self):
        self.marionette.quit()
        self.marionette.start_session()
        self.ready()

    def wait(self, test, message, timeout=15):
        Wait(self.marionette, timeout=timeout).until(
            lambda _: test(), message=message
        )

    def state(self):
        return self.chrome(
            "return [...window.Hedgehog.shared.records.values()];"
        )

    # The shared tabs as last saved or restored.
    def saved(self):
        return self.chrome(
            "return ChromeUtils.importESModule("
            ' "resource:///modules/hedgehog/SharedSession.sys.mjs"'
            ").SharedSession.tabs;"
        )

    def navigate(self, path):
        self.marionette.set_context("content")
        self.marionette.navigate(self.base + path)

    def edit(self, draft, scroll):
        self.marionette.set_context("content")
        field = self.marionette.find_element(By.CSS_SELECTOR, "#draft")
        field.clear()
        field.send_keys(draft)
        # Scroll once typing has rendered, and wait until the scroll has too.
        scrolled = self.marionette.execute_async_script(
            "const [y, done] = arguments;"
            " requestAnimationFrame(() => requestAnimationFrame(() => {"
            "  document.activeElement.blur(); scrollTo(0, y);"
            "  requestAnimationFrame(() => done(scrollY)); }));",
            script_args=[scroll],
        )
        self.assertEqual(scrolled, scroll)

    # Makes `id` the selected tab and the target of content scripts.
    def select(self, id):
        handle = self.chrome(
            "const { NavigableManager } = ChromeUtils.importESModule("
            ' "chrome://remote/content/shared/NavigableManager.sys.mjs");'
            " const tab = window.Hedgehog.shared.localTab(window, arguments[0]);"
            " window.gBrowser.selectedTab = tab;"
            " return NavigableManager.getIdForBrowser(tab.linkedBrowser);",
            id,
        )
        self.marionette.set_context("content")
        self.marionette.switch_to_window(handle)

    # Opens a window and makes it the one scripts run in.
    def open_window(self, private=False):
        handle = self.chrome_async(
            "const { BrowserWindowTracker } = ChromeUtils.importESModule("
            ' "resource:///modules/BrowserWindowTracker.sys.mjs");'
            " const { NavigableManager } = ChromeUtils.importESModule("
            ' "chrome://remote/content/shared/NavigableManager.sys.mjs");'
            " const win = BrowserWindowTracker.openWindow({ private: arguments[0] });"
            " await new Promise(r => win.addEventListener('load', r, { once: true }));"
            " await win.delayedStartupPromise; await win.Hedgehog.ready;"
            " return NavigableManager.getIdForBrowser(win.gBrowser.selectedBrowser);",
            private,
        )
        self.marionette.set_context("content")
        self.marionette.switch_to_window(handle)

    def close_windows(self, private):
        self.chrome_async(
            "const { PrivateBrowsingUtils } = ChromeUtils.importESModule("
            ' "resource://gre/modules/PrivateBrowsingUtils.sys.mjs");'
            " const wins = [...Services.wm.getEnumerator('navigator:browser')].filter("
            "  win => PrivateBrowsingUtils.isWindowPrivate(win) === arguments[0]);"
            " await Promise.all(wins.map(win => new Promise(r => {"
            "  win.addEventListener('unload', r, { once: true });"
            "  win.BrowserCommands.tryToCloseWindow(); })));"
            " return true;",
            private,
        )

    # Two tabs: an edited, scrolled page, and a pinned second page. With
    # `columns`, the first page also has a column of history before it.
    def prepare(self, columns=False, child=False):
        past = None
        if columns:
            self.navigate("/before")
            past = self.chrome_async(
                "const c = window.Hedgehog.columns; await c.enable();"
                " return c.history(window.gBrowser.selectedTab).entries[0].key;"
            )
        self.navigate("/one")
        self.edit("retained draft", 700)
        if columns:
            self.chrome_async(
                "await window.Hedgehog.columns.capture(window.gBrowser.selectedTab);"
            )
        first = self.chrome("return window.Hedgehog.shared.id(window.gBrowser.selectedTab);")
        if child:
            self.marionette.set_context("content")
            handles = self.marionette.window_handles
            self.marionette.find_element(By.CSS_SELECTOR, "#child").click()
            self.wait(
                lambda: len(self.marionette.window_handles) > len(handles),
                "The child tab opened",
            )
            self.wait(
                lambda: self.chrome(
                    "const tab = window.gBrowser.selectedTab;"
                    " return window.Hedgehog.columns.row(tab)?.length === 2"
                    "  && !tab.hasAttribute('busy');"
                ),
                "The child loaded in its parent's column row",
            )
            self.chrome(
                "window.gBrowser.pinTab(window.Hedgehog.shared.localTab(window, arguments[0]));",
                first,
            )
        else:
            self.marionette.switch_to_window(self.marionette.open(type="tab")["handle"])
            self.navigate("/two")
            self.chrome("window.gBrowser.pinTab(window.gBrowser.selectedTab);")
        self.assertEqual(len(self.state()), 2)
        return first, past

    def assert_restored(self, ids, first, draft="retained draft", scroll=700):
        self.assertEqual(sorted(record["id"] for record in self.state()), ids)
        self.select(first)
        expected = [self.base + "/one", draft, scroll]
        page = []

        def restored():
            page[:] = (
                self.content(
                    "return [location.href, document.getElementById('draft')?.value,"
                    " Math.round(scrollY)];"
                )
                or []
            )
            return page == expected

        try:
            self.wait(restored, "The page came back")
        except errors.TimeoutException:
            self.fail(f"The page came back as {page}, not {expected}")

    def ids(self):
        return sorted(record["id"] for record in self.state())

    def test_a_link_at_launch_opens_a_mini_and_keeps_the_session_for_later(self):
        self.marionette.enforce_gecko_prefs({"browser.startup.page": 3})
        self.ready()
        self.prepare()
        ids = self.ids()
        self.marionette.quit()
        self.marionette.instance.app_args = ["-url", self.base + "/linked"]
        try:
            self.marionette.start_session()
        finally:
            self.marionette.instance.app_args = []
        windows = (
            "return [...Services.wm.getEnumerator('navigator:browser')].map(win =>"
            " [win.document.documentElement.hasAttribute('mini-window'),"
            "  win.gBrowser.tabs.map(tab => tab.linkedBrowser.currentURI.spec)]);"
        )
        self.wait(
            lambda: self.chrome(windows) == [[True, [self.base + "/linked"]]],
            "The link opened alone in a mini",
        )
        # The first ordinary window brings the session back.
        self.chrome_async(
            "const { BrowserWindowTracker } = ChromeUtils.importESModule("
            ' "resource:///modules/BrowserWindowTracker.sys.mjs");'
            " const win = BrowserWindowTracker.openWindow();"
            " await new Promise(r => win.addEventListener('load', r, { once: true }));"
            " await win.delayedStartupPromise; await win.Hedgehog.ready;"
        )
        self.wait(
            lambda: sorted(
                self.chrome(
                    "const { SharedTabs } = ChromeUtils.importESModule("
                    ' "resource:///modules/hedgehog/SharedTabs.sys.mjs");'
                    " const win = [...Services.wm.getEnumerator('navigator:browser')]"
                    "  .find(w => !w.document.documentElement.hasAttribute('mini-window'));"
                    " return win.gBrowser.tabs.map(tab => SharedTabs.id(tab));"
                )
            )
            == ids,
            "The session came back in an ordinary window",
        )

    def test_tabs_survive_quit_and_closing_them_all_leaves_a_new_tab(self):
        first, _ = self.prepare()
        ids = self.ids()
        self.relaunch()
        self.assert_restored(ids, first)
        homes = [tab["extData"].get("hedgehog-pinned-home") for tab in self.saved()]
        self.assertIn(self.base + "/two", homes)

        self.chrome_async(
            "const s = window.Hedgehog.shared;"
            " for (const tab of window.gBrowser.tabs) window.gBrowser.unpinTab(tab);"
            " window.gBrowser.removeTabs([...window.gBrowser.tabs], { animate: false });"
            " await s.queue;"
        )
        self.relaunch()
        [tab] = self.ids()
        self.assertTrue(
            self.chrome(
                "window.TabBarVisibility.update(true);"
                " return document.getElementById('TabsToolbar').collapsed;"
            ),
            "One New Tab hides the tab bar",
        )
        self.select(tab)
        self.navigate("/three")
        self.wait(
            lambda: self.chrome(
                "const [tab] = window.Hedgehog.shared.owners.values();"
                " return tab?.linkedBrowser.currentURI.spec === arguments[0]"
                "  && !tab.linkedBrowser.webProgress.isLoadingDocument;",
                self.base + "/three",
            ),
            "The New Tab's page finished loading",
        )
        self.relaunch()
        [tab] = self.saved()
        self.assertIn(self.base + "/three", [entry["url"] for entry in tab["entries"]])

    def test_column_history_and_its_screenshot_survive(self):
        first, past = self.prepare(columns=True)
        ids = self.ids()
        self.chrome_async(
            "await ChromeUtils.importESModule("
            " 'resource:///modules/hedgehog/Snapshots.sys.mjs'"
            ").Snapshots.flush();"
        )
        image = Path(
            self.chrome(
                "return ChromeUtils.importESModule("
                " 'resource://gre/modules/PageThumbs.sys.mjs'"
                ").PageThumbs.getThumbnailPath("
                " 'firehogs-snapshot:' + arguments[0]);",
                past,
            )
        )
        pixels = image.read_bytes()
        self.relaunch()
        self.assert_restored(ids, first)
        self.wait(
            lambda: self.chrome(
                "const c = window.Hedgehog.columns;"
                " const row = c.row(window.gBrowser.selectedTab);"
                " return row && c.columns(row)[0].key === arguments[0]"
                "  && c.controller.layout.staticViews.some("
                "   view => view.querySelector('img')?.naturalWidth > 0);",
                past,
            ),
            "The past column shows its saved screenshot",
        )
        self.assertEqual(image.read_bytes(), pixels)

    def test_a_child_column_row_survives(self):
        first, _ = self.prepare(columns=True, child=True)
        ids = self.ids()
        self.relaunch()
        self.assert_restored(ids, first)
        self.wait(
            lambda: self.chrome(
                "const c = window.Hedgehog.columns;"
                " return c.row(window.gBrowser.selectedTab)?.length === 2"
                "  && c.controller.layout.activeTabs.size === 2"
                "  && [...c.controller.layout.activeTabs].every("
                "   tab => !tab.hasAttribute('pending'));"
            ),
            "The restored row shows both live pages",
        )

    def test_a_split_pair_survives(self):
        first, _ = self.prepare()
        self.chrome_async(
            "const s = window.Hedgehog.shared;"
            " const second = window.gBrowser.selectedTab;"
            " window.gBrowser.unpinTab(second);"
            " window.gBrowser.addTabSplitView([s.localTab(window, arguments[0]), second]);"
            " await new Promise(r => window.setTimeout(r)); await s.queue;",
            first,
        )
        ids = self.ids()
        self.relaunch()
        self.assert_restored(ids, first)
        split = {record["splitViewId"] for record in self.state()}
        self.assertEqual(len(split), 1)
        self.assertIsNotNone(next(iter(split)))
        self.wait(
            lambda: self.chrome("return window.gBrowser.activeSplitView?.tabs.length === 2;"),
            "The pair shows as a split view",
        )

    def test_edits_after_moving_a_page_to_another_window_survive(self):
        first, _ = self.prepare()
        self.open_window()
        self.select(first)
        self.chrome_async(
            "const s = window.Hedgehog.shared;"
            " await s.claim(s.localTab(window, arguments[0]));",
            first,
        )
        # The handoff swaps browsers, so select again to address the moved page.
        self.select(first)
        self.edit("edited after handoff", 900)
        ids = self.ids()
        self.relaunch()
        self.assert_restored(ids, first, "edited after handoff", 900)

    def test_tabs_survive_closing_every_normal_window(self):
        first, _ = self.prepare()
        ids = self.ids()
        self.open_window(private=True)
        self.close_windows(private=False)
        self.assertEqual(
            self.chrome(
                "const { SharedTabs } = ChromeUtils.importESModule("
                ' "resource:///modules/hedgehog/SharedTabs.sys.mjs");'
                " return [SharedTabs.windows.size, SharedTabs.records.size];"
            ),
            [0, 2],
        )
        self.open_window()
        self.close_windows(private=True)
        self.assert_restored(ids, first)

    def test_an_autosave_survives_a_crash(self):
        first, _ = self.prepare()
        ids = self.ids()
        # Wait for an ordinary autosave to hold the edit and scroll position,
        # then kill the app so that no quit-time save runs.
        self.wait(
            lambda: self.chrome_async(
                "const file = PathUtils.join("
                " PathUtils.profileDir, 'sessionstore-backups', 'recovery.jsonlz4');"
                " const saved = JSON.stringify((await IOUtils.readJSON(file,"
                " { decompress: true }).catch(() => null))?.hedgehogTabs);"
                " return !!saved?.includes('retained draft') && saved.includes('0,700');"
            ),
            "An autosave holds the edit",
            timeout=30,
        )
        self.marionette.quit(in_app=False)
        self.marionette.start_session()
        self.ready()
        self.assert_restored(ids, first)

    def test_several_windows_restore_each_tab_once_with_its_history(self):
        # Resume the session, as Firehogs does by default.
        self.marionette.enforce_gecko_prefs({"browser.startup.page": 3})
        self.ready()
        first, _ = self.prepare()
        second = self.chrome("return window.Hedgehog.shared.id(window.gBrowser.selectedTab);")
        self.navigate("/three")
        self.open_window()
        ids = self.ids()
        self.relaunch()
        windows = self.chrome(
            "const { SharedTabs } = ChromeUtils.importESModule("
            ' "resource:///modules/hedgehog/SharedTabs.sys.mjs");'
            " return [...Services.wm.getEnumerator('navigator:browser')].map(win =>"
            "  win.gBrowser.tabs.map(tab => [SharedTabs.id(tab),"
            "   tab.selected || tab.hasAttribute('pending')]));"
        )
        self.assertEqual(len(windows), 2, "Both windows came back")
        for tabs in windows:
            self.assertEqual(sorted(id for id, _ in tabs), ids)
            # SessionStore created every copy; attach() made none of its own.
            self.assertTrue(all(restored for _, restored in tabs), tabs)
        history = self.chrome(
            "const { SessionStore } = ChromeUtils.importESModule("
            ' "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");'
            " const tab = window.Hedgehog.shared.owner(arguments[0]);"
            " return JSON.parse(SessionStore.getTabState(tab)).entries.map(e => e.url);",
            second,
        )
        self.assertEqual(history[-2:], [self.base + "/two", self.base + "/three"])
        # Closing the window that holds a page moves it to the other window.
        self.chrome_async(
            "const holder = window.Hedgehog.shared.owner(arguments[0]).documentGlobal;"
            " await new Promise(r => { holder.addEventListener('unload', r, { once: true });"
            "  holder.BrowserCommands.tryToCloseWindow(); });",
            first,
        )
        self.marionette.set_context("chrome")
        self.marionette.switch_to_window(self.marionette.chrome_window_handles[0])
        self.assert_restored(ids, first)
