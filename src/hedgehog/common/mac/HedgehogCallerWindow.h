/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
#ifndef HedgehogCallerWindow_h
#define HedgehogCallerWindow_h
#import <Cocoa/Cocoa.h>
#include <optional>

// Firefox's app delegate calls these: the first as the app starts, the others
// around opening the links of each event it receives.
void HedgehogLinksInit();
void HedgehogLinkReceived(NSAppleEventDescriptor* event);
void HedgehogLinksOpened();
// Brings Firehogs forward with `window` in front and its other windows where
// they are.
void HedgehogActivate(NSWindow* window);
// Parks the activation stand-in and hands focus back to `caller`.
void HedgehogYieldTo(pid_t caller);

namespace HedgehogExternalCaller {
struct CallerInfo {
  pid_t pid = 0;
  CGWindowID window = kCGNullWindowID;
};

// The app and window that sent the link Firefox is opening.
CallerInfo LinkCaller();

inline std::optional<CGRect> Eligible(NSDictionary* window, pid_t pid) {
  CGRect bounds;
  if (pid > 0 && [window[(id)kCGWindowOwnerPID] intValue] == pid &&
      [window[(id)kCGWindowLayer] intValue] == 0 &&
      [window[(id)kCGWindowIsOnscreen] boolValue] &&
      [window[(id)kCGWindowAlpha] doubleValue] > 0 &&
      CGRectMakeWithDictionaryRepresentation(
          (__bridge CFDictionaryRef)window[(id)kCGWindowBounds], &bounds) &&
      bounds.size.width >= 240 && bounds.size.height >= 200) return bounds;
  return std::nullopt;
}

}  // namespace HedgehogExternalCaller
#endif
