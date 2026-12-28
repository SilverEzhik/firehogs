/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
#include "HedgehogCallerWindow.h"
#import <Carbon/Carbon.h>
#include <cfloat>

using namespace HedgehogExternalCaller;

// The caller of the link Firefox is opening. Links that arrive while Firehogs
// starts are opened once it has, and keep it until then; async command-line
// redirects read it shortly after openURLs: returns.
static CallerInfo sCaller;
static CFAbsoluteTime sCallerUntil;
static CFAbsoluteTime sLinkTime;
static NSWindow* sStandIn;
// The window in use when Firehogs last went to the background.
static NSInteger sInUse;

CallerInfo HedgehogExternalCaller::LinkCaller() {
  return CFAbsoluteTimeGetCurrent() < sCallerUntil ? sCaller : CallerInfo{};
}

// The sender's window under the pointer, else its frontmost one. A sender
// without windows, like `open` run in a terminal, stands for the topmost window
// of another app, which a link's activation leaves in front of Firehogs.
static CallerInfo Capture(pid_t sender) {
  NSArray* windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
  CGEventRef event = CGEventCreate(nullptr);
  CGPoint pointer = event ? CGEventGetLocation(event) : CGPointMake(CGFLOAT_MAX, CGFLOAT_MAX);
  if (event) CFRelease(event);
  CallerInfo first, other;
  for (NSDictionary* window in windows) {
    pid_t owner = [window[(id)kCGWindowOwnerPID] intValue];
    auto bounds = Eligible(window, owner);
    if (owner == getpid() || !bounds) continue;
    CallerInfo found{owner, [window[(id)kCGWindowNumber] unsignedIntValue]};
    if (owner != sender) {
      if (!other.pid) other = found;
      continue;
    }
    if (!first.pid) first = found;
    if (CGRectContainsPoint(*bounds, pointer)) return found;
  }
  return first.pid ? first : other;
}

void HedgehogLinkReceived(NSAppleEventDescriptor* event) {
  sLinkTime = CFAbsoluteTimeGetCurrent();
  sCaller = Capture([event attributeDescriptorForKeyword:keySenderPIDAttr].int32Value);
  sCallerUntil = DBL_MAX;
}

void HedgehogLinksOpened() {
  sCallerUntil = CFAbsoluteTimeGetCurrent() + 0.5;
}

@interface NSWindow (HedgehogStandInPrivate)
+ (NSWindowStyleMask)_validateStyleMask:(NSWindowStyleMask)mask;
- (void)_setPreventsActivation:(BOOL)prevents;
@end

@interface HedgehogStandIn : NSWindow
@end

@implementation HedgehogStandIn
// As Firefox's BaseWindow does: keep the panel bit, which lets it join
// full-screen Spaces, and let AppKit validate the rest.
+ (NSWindowStyleMask)_validateStyleMask:(NSWindowStyleMask)mask {
  NSWindowStyleMask keep = mask & NSWindowStyleMaskNonactivatingPanel;
  return [super _validateStyleMask:mask & ~keep] | keep;
}
- (BOOL)canBecomeKeyWindow {
  return YES;
}
- (BOOL)canBecomeMainWindow {
  return YES;
}
// Window switchers, window managers and VoiceOver should not list it.
- (BOOL)isAccessibilityElement {
  return NO;
}
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-implementations"
- (BOOL)accessibilityIsIgnored {
  return YES;
}
#pragma clang diagnostic pop
@end

static bool IsFrontmostApp() {
  return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier ==
         getpid();
}

static void ParkStandIn(NSWindow* standIn, bool whileActive) {
  [standIn orderFront:nil];
  [standIn makeMainWindow];
  // Keying the stand-in once inactive would activate Firehogs again.
  if (whileActive) {
    [standIn makeKeyWindow];
  } else if (NSWindow* key = NSApp.keyWindow; key && key != standIn) {
    [key resignKeyWindow];
  }
}

// Opening a link activates Firehogs, and activation raises its front window
// before the link arrives. So while Firehogs is in the background, an invisible
// window is its front, key and main window: a link's activation raises nothing,
// and only the link's mini comes up. Any other activation gets the window that
// was in use back.
void HedgehogLinksInit() {
  NSWindow* standIn = [[HedgehogStandIn alloc]
      initWithContentRect:NSMakeRect(0, 0, 1, 1)
                styleMask:NSWindowStyleMaskBorderless |
                          NSWindowStyleMaskNonactivatingPanel
                  backing:NSBackingStoreBuffered
                    defer:NO];
  standIn.opaque = NO;
  standIn.backgroundColor = NSColor.clearColor;
  standIn.ignoresMouseEvents = YES;
  standIn.excludedFromWindowsMenu = YES;
  standIn.collectionBehavior =
      NSWindowCollectionBehaviorCanJoinAllSpaces |
      NSWindowCollectionBehaviorFullScreenAuxiliary |
      NSWindowCollectionBehaviorFullScreenDisallowsTiling |
      NSWindowCollectionBehaviorTransient |
      NSWindowCollectionBehaviorIgnoresCycle;
  if ([standIn respondsToSelector:@selector(_setPreventsActivation:)])
    [standIn _setPreventsActivation:YES];
  [standIn orderBack:nil];
  sStandIn = standIn;
  NSNotificationCenter* center = NSNotificationCenter.defaultCenter;
  [center addObserverForName:NSApplicationWillResignActiveNotification
                      object:nil
                       queue:nil
                  usingBlock:^(NSNotification*) {
                    NSWindow* key = NSApp.keyWindow;
                    if (key && key != standIn &&
                        !(key.styleMask & NSWindowStyleMaskNonactivatingPanel))
                      sInUse = key.windowNumber;
                    ParkStandIn(standIn, true);
                  }];
  [center addObserverForName:NSApplicationDidResignActiveNotification
                      object:nil
                       queue:nil
                  usingBlock:^(NSNotification*) {
                    ParkStandIn(standIn, false);
                  }];
  [NSWorkspace.sharedWorkspace.notificationCenter
      addObserverForName:NSWorkspaceActiveSpaceDidChangeNotification
                  object:nil
                   queue:nil
              usingBlock:^(NSNotification*) {
                if (!IsFrontmostApp()) ParkStandIn(standIn, false);
              }];
  [center addObserverForName:NSWindowWillCloseNotification
                      object:nil
                       queue:nil
                  usingBlock:^(NSNotification* notification) {
                    if (notification.object == standIn || IsFrontmostApp()) return;
                    dispatch_async(dispatch_get_main_queue(), ^{
                      if (!IsFrontmostApp()) ParkStandIn(standIn, false);
                    });
                  }];
  [center addObserverForName:NSApplicationDidBecomeActiveNotification
                      object:nil
                       queue:nil
                  usingBlock:^(NSNotification*) {
                    // Once a click has picked its window, or a link's mini has
                    // come up, nothing is left to restore.
                    CFAbsoluteTime activated = CFAbsoluteTimeGetCurrent();
                    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 50 * NSEC_PER_MSEC),
                                   dispatch_get_main_queue(), ^{
                                     NSWindow* window = [NSApp windowWithWindowNumber:sInUse];
                                     // A window on another Space would bring
                                     // that Space along, and a link opening now
                                     // must not lose focus to a browser window.
                                     if (!IsFrontmostApp() || activated - sLinkTime <= 0.5 ||
                                         NSApp.keyWindow != standIn || !window.visible ||
                                         !window.onActiveSpace)
                                       return;
                                     [window makeKeyWindow];
                                     [window makeMainWindow];
                                   });
                    // A Dock click raises every window; activation for anything
                    // but a link raises only the front one, which is the stand-in.
                    // A link can arrive just before the activation it causes.
                    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC),
                                   dispatch_get_main_queue(), ^{
                                     NSWindow* window = [NSApp windowWithWindowNumber:sInUse];
                                     if (IsFrontmostApp() && activated - sLinkTime > 0.5 &&
                                         NSApp.keyWindow == window && window.onActiveSpace)
                                       [window orderFront:nil];
                                   });
                  }];
}

void HedgehogActivate(NSWindow* window) {
  if (!window.visible) [window orderFront:nil];
  if (!(window.styleMask & NSWindowStyleMaskNonactivatingPanel) &&
      window.canBecomeMainWindow) {
    [window makeMainWindow];
  }
  [window makeKeyAndOrderFront:nil];
  if (!(window.styleMask & NSWindowStyleMaskNonactivatingPanel))
    sInUse = window.windowNumber;
  if (NSApp.active) return;
  if (window.styleMask & NSWindowStyleMaskNonactivatingPanel) {
    [NSApp activateIgnoringOtherApps:YES];
    return;
  }
  // The app in front may refuse a plain activation request, but not one that
  // goes through Launch Services.
  [NSWorkspace.sharedWorkspace openApplicationAtURL:NSBundle.mainBundle.bundleURL
                                      configuration:NSWorkspaceOpenConfiguration.configuration
                                  completionHandler:nil];
}

void HedgehogYieldTo(pid_t caller) {
  NSRunningApplication* app =
      caller > 0
          ? [NSRunningApplication runningApplicationWithProcessIdentifier:caller]
          : nil;
  if (!app || app.terminated) return;
  if (sStandIn) ParkStandIn(sStandIn, NSApp.active || IsFrontmostApp());
  dispatch_async(dispatch_get_main_queue(), ^{
    if (app.terminated) return;
    if (@available(macOS 14.0, *)) {
      [NSApp yieldActivationToApplication:app];
      [app activateFromApplication:NSRunningApplication.currentApplication
                           options:0];
    } else {
      [app activateWithOptions:0];
    }
  });
}
