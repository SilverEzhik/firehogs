/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PanelMultiView } from "moz-src:///browser/components/customizableui/PanelMultiView.sys.mjs";

const run = action => Promise.try(action).catch(console.error);

// An app menu entry below New private window, after earlier Firehogs entries.
export function addAppMenuItem(win, id, label, action) {
  const doc = win.document;
  const item = doc.createXULElement("toolbarbutton");
  item.id = id;
  item.className = "subviewbutton";
  item.setAttribute("label", label);
  item.addEventListener("command", () => {
    win.PanelUI.hide();
    run(action);
  });
  let anchor = PanelMultiView.getViewNode(
    doc,
    "appMenu-mainView"
  ).querySelector("#appMenu-new-private-window-button2");
  while (anchor.nextElementSibling?.id.startsWith("appMenu-hedgehog-")) {
    anchor = anchor.nextElementSibling;
  }
  anchor.after(item);
  return item;
}

// A tab context menu entry. `action` and `showing` get the right-clicked tab.
export function addTabContextItem(win, id, label, action, showing) {
  const doc = win.document;
  const menu = doc.getElementById("tabContextMenu");
  if (!doc.getElementById("context-hedgehog-separator")) {
    const separator = doc.createXULElement("menuseparator");
    separator.id = "context-hedgehog-separator";
    menu.appendChild(separator);
  }
  const contextTab = () => {
    const tab = win.TabContextMenu.contextTab;
    return tab?.isConnected ? tab : win.gBrowser.selectedTab;
  };
  const item = doc.createXULElement("menuitem");
  item.id = id;
  item.setAttribute("label", label);
  item.addEventListener("command", () => {
    const tab = contextTab();
    run(() => action(tab));
  });
  menu.appendChild(item);
  menu.addEventListener("popupshowing", event => {
    if (event.target === menu) {
      showing(item, contextTab());
    }
  });
  return item;
}
