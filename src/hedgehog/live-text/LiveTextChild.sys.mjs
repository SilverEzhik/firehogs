/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Makes text in images selectable, like Safari's Live Text: when the pointer
// rests on an image, its recognized lines are laid over it as transparent text
// in the image's closed UA shadow root. As in WebKit, each word is fitted to
// its own box, lines are separate unless one wraps into the next, and links,
// phone numbers and addresses found in the text can be clicked. A click that
// ends a selection drag within that text is swallowed, so selecting does not
// also follow a link or close a lightbox.

const HOVER_DELAY_MS = 250;
// Safari drops a lone word on an image this small; it is usually an icon.
const SMALL_IMAGE_SIZE = 64;
const FONT_SIZE = 1024;

const STYLE = `
/* An inline grid keeps a surrounding link's underline off the text. */
.overlay {
  position: relative; display: inline-grid; grid-template: 100% / 100%;
  place-items: start; overflow: clip; pointer-events: none;
  color: transparent; text-shadow: none; text-align: start;
  font: 0 system-ui; letter-spacing: normal; word-spacing: normal;
}
.line, .detected { position: relative; grid-area: 1 / 1; }
.line {
  overflow: clip; white-space: nowrap;
  pointer-events: auto; cursor: text; user-select: text;
}
.line.vertical { writing-mode: vertical-rl; cursor: vertical-text; }
.word { font-size: ${FONT_SIZE}px; vertical-align: top; }
.word::selection, .break::selection {
  color: transparent; background-color: Highlight;
}
/* macOS's data detector highlight, as in Safari, without its menu button. */
.detected {
  pointer-events: auto; cursor: pointer; user-select: none;
  border-radius: 4px; outline: 1px dashed transparent; outline-offset: 2px;
  transition: outline-color 150ms;
}
.detected:hover { outline-color: rgb(128 128 128 / 0.9); }
`;

/**
 * Lays recognized text over images and handles selecting and copying it.
 */
export class HedgehogLiveTextChild extends JSWindowActorChild {
  overlays = new WeakMap();
  pending = null;
  timer = null;

  handleEvent(event) {
    switch (event.type) {
      case "pagehide":
        this.cancelPending();
        break;
      case "mousemove":
        this.pointerMoved(event.target);
        break;
      case "mousedown":
        this.selectionAtPress = this.inOverlay(event.originalTarget)
          ? this.selectionKey()
          : null;
        break;
      case "click":
        if (this.selectedByDrag()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        this.selectionAtPress = null;
        break;
      case "copy":
        this.copy(event);
        break;
      case "dragstart":
        // As in Safari, a drag that starts on recognized text selects it
        // instead of dragging the image.
        if (this.inOverlay(event.originalTarget)) {
          event.preventDefault();
        }
        break;
    }
  }

  // Copies the text exactly as laid out: its words, spaces and line breaks.
  copy(event) {
    const selection = this.contentWindow.getSelection();
    if (
      !selection?.rangeCount ||
      selection.isCollapsed ||
      !this.inOverlay(selection.anchorNode) ||
      !this.inOverlay(selection.focusNode)
    ) {
      return;
    }
    let text = "";
    for (let index = 0; index < selection.rangeCount; index++) {
      text += selection.getRangeAt(index).toString();
    }
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  // Listens on the detected element itself, so the click reaches it only after
  // the page and tools such as the DevTools element picker had their say.
  openDetected = event => {
    if (event.button !== 0 || event.defaultPrevented) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.sendAsyncMessage("OpenDetected", event.currentTarget.dataset.detected);
  };

  selectionKey() {
    const selection = this.contentWindow.getSelection();
    return (
      selection && [
        selection.anchorNode,
        selection.anchorOffset,
        selection.focusNode,
        selection.focusOffset,
      ]
    );
  }

  selectedByDrag() {
    const before = this.selectionAtPress;
    const selection = this.contentWindow.getSelection();
    if (!before || !selection || selection.isCollapsed) {
      return false;
    }
    const after = this.selectionKey();
    return (
      after.some((value, index) => value !== before[index]) &&
      this.inOverlay(selection.anchorNode) &&
      this.inOverlay(selection.focusNode)
    );
  }

  inOverlay(node) {
    return this.overlays.has(node?.containingShadowRoot?.host);
  }

  didDestroy() {
    this.cancelPending();
    this.resizeObserver?.disconnect();
  }

  pointerMoved(image) {
    if (image === this.pending) {
      return;
    }
    this.cancelPending();
    // An image already analyzed needs no layout check on every move.
    const overlay = this.overlays.get(image);
    if (
      (overlay && overlay.source === image.currentSrc) ||
      !this.eligible(image)
    ) {
      return;
    }
    this.pending = image;
    this.timer = this.contentWindow.setTimeout(() => {
      this.timer = null;
      this.pending = null;
      this.analyze(image).catch(error => {
        if (error?.name !== "InvalidStateError") {
          console.error(error);
        }
      });
    }, HOVER_DELAY_MS);
  }

  cancelPending() {
    if (this.timer) {
      this.contentWindow?.clearTimeout(this.timer);
    }
    this.timer = null;
    this.pending = null;
  }

  eligible(image) {
    return (
      this.contentWindow.HTMLImageElement.isInstance(image) &&
      image.complete &&
      image.naturalWidth > 0 &&
      !image.closest("button, [contenteditable]")
    );
  }

  async analyze(image) {
    const source = image.currentSrc;
    const recognized = await image.recognizeCurrentImageText();
    if (!image.isConnected || image.currentSrc !== source) {
      return;
    }
    const lines = layOut(recognized);
    const words = lines.flatMap(line => line.words);
    if (
      words.length === 1 &&
      image.clientWidth <= SMALL_IMAGE_SIZE &&
      image.clientHeight <= SMALL_IMAGE_SIZE
    ) {
      return;
    }
    const text = words.map(word => word.before + word.text).join("");
    const detected = text.trim()
      ? await this.sendQuery("DetectData", text)
      : [];
    if (!image.isConnected || image.currentSrc !== source) {
      return;
    }
    let overlay = this.overlays.get(image);
    if (!overlay) {
      const root = image.attachUAShadowRoot();
      if (!root) {
        return;
      }
      const element = this.document.createElement("div");
      element.className = "overlay";
      root.adoptedStyleSheets = [this.styleSheet()];
      root.replaceChildren(element);
      overlay = { element };
      this.overlays.set(image, overlay);
      image.addEventListener("load", () => this.forget(image), {
        mozSystemGroup: true,
      });
    }
    Object.assign(overlay, { source, lines, detected });
    this.observe(image);
  }

  forget(image) {
    const overlay = this.overlays.get(image);
    overlay.source = null;
    overlay.element.replaceChildren();
  }

  styleSheet() {
    if (!this.sheet) {
      this.sheet = new this.contentWindow.CSSStyleSheet();
      this.sheet.replaceSync(STYLE);
    }
    return this.sheet;
  }

  observe(image) {
    this.resizeObserver ||= new this.contentWindow.ResizeObserver(entries => {
      for (const { target, contentRect } of entries) {
        this.place(target, contentRect);
      }
    });
    // Fresh OCR needs a first notification even if the size stayed the same.
    this.resizeObserver.unobserve(image);
    this.resizeObserver.observe(image);
  }

  // Fits each line, then each word within it, to its box on the painted image.
  place(image, { width, height }) {
    const overlay = this.overlays.get(image);
    if (overlay.source === null) {
      return;
    }
    const painted = image.getPaintedRect();
    Object.assign(overlay.element.style, {
      width: `${width}px`,
      height: `${height}px`,
    });
    const toBox = point => ({
      x: painted.x + point.x * painted.width,
      y: painted.y + (1 - point.y) * painted.height,
    });
    const elements = [];
    const fits = [];
    for (const line of overlay.lines) {
      const box = fitLine(line.quad, line.vertical, toBox);
      if (box.length < 1 || box.thickness < 1) {
        continue;
      }
      const element = this.document.createElement("div");
      element.className = line.vertical ? "line vertical" : "line";
      const [w, h] = line.vertical
        ? [box.thickness, box.length]
        : [box.length, box.thickness];
      setBox(element, box.center, w, h, box.angle);
      for (const word of line.words) {
        if (word.before) {
          const separator = this.document.createElement("span");
          separator.className = "break";
          separator.textContent = word.before;
          element.append(separator);
        }
        word.element = this.document.createElement("span");
        word.element.className = "word";
        word.element.textContent = word.text;
        element.append(word.element);
      }
      tile(line.words, box, toBox);
      elements.push(element);
      fits.push({ line, box });
    }
    overlay.element.replaceChildren(...elements);
    // Gecko's selection finds the text under a drag from in-flow frames and
    // ignores transforms, so words follow each other in the line, sized with
    // font-size and letter-spacing. Measure every word first, so layout runs
    // once.
    const words = fits.flatMap(({ line }) => line.words);
    const sizes = words.map(({ element, box }) =>
      box.vertical
        ? [element.offsetWidth, element.offsetHeight]
        : [element.offsetHeight, element.offsetWidth]
    );
    words.forEach((word, index) => {
      const [across, along] = sizes[index].map(value => Math.max(value, 1));
      const ratio = word.box.thickness / across;
      const spacing =
        (word.extent - along * ratio) / Math.max([...word.text].length, 1);
      Object.assign(word.element.style, {
        fontSize: `${FONT_SIZE * ratio}px`,
        letterSpacing: `${spacing}px`,
      });
    });
    this.placeDetected(overlay, fits);
  }

  // Covers each detected link, phone number or address on every line it spans.
  placeDetected(overlay, fits) {
    for (const { start, length, url } of overlay.detected) {
      const end = start + length;
      for (const { line, box } of fits) {
        const covered = line.words.filter(
          word => word.start < end && word.start + word.text.length > start
        );
        if (!covered.length) {
          continue;
        }
        const from = covered[0].offset;
        const last = covered.at(-1);
        const extent = last.offset + last.extent - from;
        const element = this.document.createElement("div");
        element.className = "detected";
        element.dataset.detected = url;
        element.addEventListener("click", this.openDetected);
        const [w, h] = box.vertical
          ? [box.thickness, extent]
          : [extent, box.thickness];
        const along = from - box.length / 2;
        const center = {
          x: box.center.x + box.axis.x * (along + extent / 2),
          y: box.center.y + box.axis.y * (along + extent / 2),
        };
        setBox(element, center, w, h, box.angle);
        overlay.element.append(element);
      }
    }
  }
}

// Places an element by its center, rotating it only when the text is tilted.
function setBox(element, center, width, height, angle) {
  Object.assign(element.style, {
    left: `${center.x - width / 2}px`,
    top: `${center.y - height / 2}px`,
    width: `${width}px`,
    height: `${height}px`,
    transform: Math.abs(angle) > 0.001 ? `rotate(${angle}rad)` : "",
  });
}

// Splits Vision's lines into words, keeping every character: text between
// words stays with the word after it, and lines are separated by a line break
// unless one wraps into the next.
function layOut(recognized) {
  const lines = recognized.map(({ string, quad, words }) => {
    const ranges = words.length
      ? words.map(word => ({ ...word }))
      : [{ start: 0, length: string.length, quad }];
    const result = ranges.map((range, index) => ({
      before: string.slice(
        index ? ranges[index - 1].start + ranges[index - 1].length : 0,
        range.start
      ),
      text: string.slice(range.start, range.start + range.length),
      quad: range.quad,
    }));
    const last = ranges.at(-1);
    result.at(-1).text += string.slice(last.start + last.length);
    return { quad, vertical: isVertical(quad, string), words: result };
  });
  let position = 0;
  lines.forEach((line, index) => {
    if (index) {
      const wraps = wrapsInto(lines[index - 1], line);
      line.words[0].before = (wraps ? " " : "\n") + line.words[0].before;
    }
    for (const word of line.words) {
      position += word.before.length;
      word.start = position;
      position += word.text.length;
    }
  });
  return lines;
}

function corners(quad, toBox) {
  return [quad.p1, quad.p2, quad.p3, quad.p4].map(toBox);
}

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

// Vision measures up from the bottom; pages measure down from the top.
const flip = point => ({ x: point.x, y: 1 - point.y });

// A line is written top to bottom when it is much taller than wide.
function isVertical(quad, string) {
  return (
    [...string.trim()].length > 1 &&
    fitLine(quad, true, flip).length > fitLine(quad, false, flip).length * 1.5
  );
}

// WebKit's rotated bounding rectangle: the axis runs between the midpoints of
// the start and end edges, and the thickness covers every corner.
function fitLine(quad, vertical, toBox) {
  const [bottomLeft, topLeft, topRight, bottomRight] = corners(quad, toBox);
  const [start, end] = vertical
    ? [mid(topLeft, topRight), mid(bottomLeft, bottomRight)]
    : [mid(bottomLeft, topLeft), mid(bottomRight, topRight)];
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  const axis = {
    x: (end.x - start.x) / (length || 1),
    y: (end.y - start.y) / (length || 1),
  };
  const center = mid(start, end);
  const normal = { x: -axis.y, y: axis.x };
  const thickness =
    2 *
    Math.max(
      ...[bottomLeft, topLeft, topRight, bottomRight].map(point =>
        Math.abs(
          (point.x - center.x) * normal.x + (point.y - center.y) * normal.y
        )
      )
    );
  const angle = Math.atan2(axis.y, axis.x) - (vertical ? Math.PI / 2 : 0);
  return { center, axis, length, thickness, angle, start, vertical };
}

// Gives each word its span along the line. Neighbours split the gap between
// them, so the words cover the whole line and a selection has no holes.
function tile(words, box, toBox) {
  const along = point =>
    Math.min(
      box.length,
      Math.max(
        0,
        (point.x - box.start.x) * box.axis.x +
          (point.y - box.start.y) * box.axis.y
      )
    );
  const spans = words.map(word => {
    const [bottomLeft, topLeft, topRight, bottomRight] = corners(
      word.quad,
      toBox
    );
    const [first, second] = box.vertical
      ? [mid(topLeft, topRight), mid(bottomLeft, bottomRight)]
      : [mid(bottomLeft, topLeft), mid(bottomRight, topRight)];
    const a = along(first),
      b = along(second);
    return [Math.min(a, b), Math.max(a, b)];
  });
  words.forEach((word, index) => {
    const from = index
      ? (spans[index - 1][1] + spans[index][0]) / 2
      : Math.min(spans[index][0], 0);
    const to =
      index < words.length - 1
        ? (spans[index][1] + spans[index + 1][0]) / 2
        : box.length;
    word.offset = from;
    word.extent = Math.max(to - from, 0.25);
    word.box = box;
  });
}

// A line wraps into the next one when they look like one paragraph: the same
// direction and size, close together and overlapping across the axis.
function wrapsInto(previous, next) {
  if (previous.vertical || next.vertical) {
    return false;
  }
  const a = fitLine(previous.quad, false, flip);
  const b = fitLine(next.quad, false, flip);
  const size = Math.max(a.thickness, b.thickness);
  const gap =
    (b.center.x - a.center.x) * -a.axis.y +
    (b.center.y - a.center.y) * a.axis.x -
    (a.thickness + b.thickness) / 2;
  const left = (box, sign) =>
    (box.center.x + (sign * box.axis.x * box.length) / 2) * a.axis.x +
    (box.center.y + (sign * box.axis.y * box.length) / 2) * a.axis.y;
  return (
    Math.abs(a.angle - b.angle) < 0.05 &&
    Math.abs(a.thickness - b.thickness) < size * 0.25 &&
    gap > -size * 0.5 &&
    gap < size * 0.8 &&
    left(b, -1) < left(a, 1) &&
    left(a, -1) < left(b, 1) &&
    a.length >= b.length * 0.7
  );
}
