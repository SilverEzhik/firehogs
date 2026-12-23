/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The settings in Settings > Tabs and windows. Settings loads this into its
// own window when the pane first opens.

import { MozLitElement } from "chrome://global/content/lit-utils.mjs";
import {
  classMap,
  html,
  ifDefined,
} from "chrome://global/content/vendor/lit.all.mjs";
import { Preferences } from "chrome://global/content/preferences/Preferences.mjs";
import { SettingGroupManager } from "chrome://browser/content/preferences/config/SettingGroupManager.mjs";

const { GlobalShortcuts } = ChromeUtils.importESModule(
  "resource:///modules/hedgehog/GlobalShortcuts.sys.mjs"
);
// Firefox's keyboard shortcuts page reads and names pressed keys with these.
const { handleEvent: readKey, prettifyShortcut } = ChromeUtils.importESModule(
  "moz-src:///browser/components/customkeys/CustomKeysParent.sys.mjs"
).CustomKeysParent.prototype;

const pref = key => `browser.hedgehog.${key}`;

Preferences.addAll([
  { id: pref("columnWidth"), type: "int" },
  { id: pref("hideSingleTab"), type: "bool" },
  { id: pref("shortcut.focus"), type: "string" },
  { id: pref("shortcut.copy"), type: "string" },
]);

// Saves a whole number that `valid` accepts; otherwise keeps the saved value
// and shows it again.
const wholeNumber = valid => (value, _deps, setting) => {
  const number = Number(value);
  if (Number.isSafeInteger(number) && valid(number)) {
    return number;
  }
  document.getElementById(`setting-control-${setting.id}`)?.requestUpdate();
  return setting.pref.value;
};
const saved = key => Preferences.get(pref(key)).value;

Preferences.addSetting({
  id: "hedgehogColumnWidth",
  pref: pref("columnWidth"),
  set: wholeNumber(width => width >= 280 && width <= 1200),
});
Preferences.addSetting({
  id: "hedgehogHideSingleTab",
  pref: pref("hideSingleTab"),
});
Preferences.addSetting({ id: "hedgehogShortcutRows" });
const native = Services.hedgehogNative;
for (const shortcut of ["focus", "copy"]) {
  Preferences.addSetting({
    id: `hedgehogShortcut-${shortcut}`,
    pref: pref(`shortcut.${shortcut}`),
  });
}

/** One global shortcut row, laid out like Firefox's keyboard shortcuts page. */
class HedgehogShortcut extends MozLitElement {
  static properties = { value: {}, message: { state: true } };
  static queries = {
    row: "moz-box-item",
    newKey: ".newKey",
    change: ".change",
  };

  get shortcut() {
    return this.getAttribute("name");
  }

  get keyLabel() {
    return document.l10n.formatValue(`hedgehog-shortcut-${this.shortcut}`);
  }

  async firstUpdated() {
    this.style.display = "block";
    this.message = GlobalShortcuts.registrationError;
    this.renderRoot.querySelector(".currentShortcut").ariaLabel =
      await document.l10n.formatValue("customkeys-shortcut-input", {
        keyLabel: await this.keyLabel,
      });
  }

  render() {
    const display = (this.value || "").split(" ").slice(2).join(" ");
    return html`
      <link
        rel="stylesheet"
        href="chrome://browser/content/customkeys/customkeys.css"
      />
      <link
        rel="stylesheet"
        href="chrome://global/skin/design-system/text-and-typography.css"
      />
      <moz-box-item
        class=${classMap({ assigned: !!display })}
        role="group"
        aria-labelledby="label message"
      >
        <div class="key-content">
          <div class="key-label-container">
            <span
              id="label"
              class="key-label"
              data-l10n-id="hedgehog-shortcut-${this.shortcut}"
            ></span>
            <span id="message" class="text-deemphasized" aria-live="polite"
              >${this.message}</span
            >
          </div>
          <div class="key-actions">
            <moz-input-text
              class="currentShortcut"
              readonly
              .value=${display}
              data-l10n-id=${ifDefined(
                display ? undefined : "customkeys-shortcut-unassigned"
              )}
            ></moz-input-text>
            <moz-button
              class="change"
              type="icon ghost"
              iconsrc="chrome://global/skin/icons/edit-outline.svg"
              data-l10n-id="customkeys-key-edit"
              @click=${this.start}
            ></moz-button>
            <moz-input-text
              class="newKey"
              inputlayout="inline-end"
              data-l10n-id="customkeys-key-new"
              @blur=${this.stop}
              @keydown=${this.key}
            ></moz-input-text>
            <moz-button
              class="clear"
              type="icon ghost"
              iconsrc="chrome://global/skin/icons/close.svg"
              data-l10n-id="customkeys-key-clear"
              @click=${() => this.apply("")}
            ></moz-button>
          </div>
        </div>
      </moz-box-item>
    `;
  }

  start() {
    // A registered shortcut would otherwise run instead of reaching the field.
    native.configureShortcuts("", 0, "", 0);
    this.message = "";
    this.row.classList.add("editing");
    this.newKey.value = "";
    this.newKey.focus();
  }

  stop() {
    if (this.row.classList.contains("editing")) {
      this.apply(this.value);
    }
  }

  key(event) {
    const { key, metaKey, shiftKey, altKey, ctrlKey } = event;
    if (!metaKey && !altKey && !ctrlKey && (key == "Escape" || key == "Tab")) {
      if (key == "Escape") {
        this.stop();
        this.change.focus();
      }
      return;
    }
    readKey.call(
      {
        prettifyShortcut,
        sendAsyncMessage: async (_name, data) => {
          if (data.isModifier) {
            this.newKey.value = data.modifierString;
          } else if (!data.isValid) {
            this.newKey.value = await document.l10n.formatValue(
              "customkeys-key-invalid"
            );
          } else {
            // Carbon modifier bits, as RegisterEventHotKey takes them.
            const bits =
              metaKey * 256 | shiftKey * 512 | altKey * 2048 | ctrlKey * 4096;
            this.apply(`${bits} ${event.code} ${data.shortcut}`);
            this.change.focus();
          }
        },
      },
      event
    );
  }

  // Registers both shortcuts with this row's as `value`; on failure the saved
  // ones stay.
  apply(value) {
    this.row.classList.remove("editing");
    const shortcuts = {
      focus: saved("shortcut.focus"),
      copy: saved("shortcut.copy"),
    };
    try {
      GlobalShortcuts.configure(
        ...Object.values({ ...shortcuts, [this.shortcut]: value })
      );
      this.value = value;
      this.message = "";
    } catch (error) {
      this.message = error.message;
      if (value !== this.value) {
        GlobalShortcuts.configure(shortcuts.focus, shortcuts.copy);
      }
    }
  }
}
customElements.define("hedgehog-shortcut", HedgehogShortcut);

SettingGroupManager.registerGroups({
  hedgehogLayout: {
    l10nId: "hedgehog-layout-group",
    headingLevel: 2,
    items: [
      {
        id: "hedgehogColumnWidth",
        l10nId: "hedgehog-column-width",
        control: "moz-input-number",
        controlAttrs: { min: 280, max: 1200, step: 1 },
      },
      { id: "hedgehogHideSingleTab", l10nId: "hedgehog-hide-single-tab" },
    ],
  },
  hedgehogShortcuts: {
    l10nId: "hedgehog-shortcuts-group",
    headingLevel: 2,
    hidden: !GlobalShortcuts.native,
    items: [
      {
        id: "hedgehogShortcutRows",
        control: "moz-box-group",
        items: ["focus", "copy"].map(shortcut => ({
          id: `hedgehogShortcut-${shortcut}`,
          control: "hedgehog-shortcut",
          controlAttrs: { name: shortcut },
        })),
      },
    ],
  },
});
