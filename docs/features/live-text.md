# Live Text

macOS-only text selection directly on images, like Safari's Live Text.

- Resting the pointer on an `<img>` runs macOS Vision OCR and lays transparent, selectable text boxes over the recognized words.
- Dragging across recognized text selects it instead of dragging the image file, and blocks the trailing click so wrapping links or lightboxes don't fire.
- Links, phone numbers, and addresses detected by `NSDataDetector` get a dashed hover outline and can be clicked directly.

## Implementation

`src/hedgehog/live-text/`, `src/widget/cocoa/TextRecognition-mm.patch`, `src/layout/generic/nsImageFrame-cpp.patch`, `src/layout/generic/nsIFrame-cpp.patch`, `src/dom/base/nsImageLoadingContent-cpp.patch`, plus WebIDL/header patches for `ImageText` and `HTMLImageElement`.

`TextRecognition-mm.patch` adds per-word `boundingBoxForRange:` corner quads alongside line quads in Gecko's `VNRecognizeTextRequest` output. It enables automatic language detection with `NSLocale.preferredLanguages`, and falls back from `Accurate` to `Fast` recognition when `performRequests` returns `NO` (for example on VMs without a Neural Engine).

`nsImageFrame-cpp.patch` adds `HTMLImageElement.getPaintedRect()` so overlays line up with `object-fit`, `object-position`, and page zoom, while the `nsIFrame` and `nsImageLoadingContent` patches allow an `<img>` to render an overlay inside its closed UA shadow root.

After a 250ms hover delay, `LiveTextChild.sys.mjs` transforms transparent `1024px` word spans to fit each word quad (handling vertical lines and `ResizeObserver` updates) and blocks `dragstart` and post-selection `click` events. Recognized lines go to `LiveTextParent.sys.mjs` (`LiveText.sys.mjs` actor registration) to run `NSDataDetector` in the parent process.
