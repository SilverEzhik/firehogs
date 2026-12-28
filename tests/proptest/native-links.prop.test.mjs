/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Compiles and executes real Objective-C++ property tests directly against
// src/hedgehog/common/mac/HedgehogLinks.mm and HedgehogCallerWindow.h under
// AddressSanitizer + UndefinedBehaviorSanitizer.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const repoRoot = globalThis.__firehogsRepoRoot ?? process.cwd();
const macDir = join(repoRoot, "src/hedgehog/common/mac");

function compileAndRun(cppSource, { linkHedgehogLinks = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "firehogs-native-prop-"));
  try {
    const src = join(dir, "driver.mm");
    const bin = join(dir, "driver");
    writeFileSync(src, cppSource);
    const args = [
      "-std=c++20",
      "-ObjC++",
      "-O1",
      "-g",
      "-fsanitize=address,undefined",
      `-I${macDir}`,
      ...(linkHedgehogLinks ? [join(macDir, "HedgehogLinks.mm")] : []),
      src,
      "-framework",
      "Cocoa",
      "-framework",
      "Carbon",
      "-o",
      bin,
    ];
    execFileSync("clang++", args, { stdio: "pipe" });
    try {
      return { status: 0, stdout: execFileSync(bin, { encoding: "utf8", stdio: "pipe" }), stderr: "" };
    } catch (err) {
      return {
        status: err.status ?? 1,
        stdout: err.stdout?.toString?.("utf8") ?? "",
        stderr: err.stderr?.toString?.("utf8") ?? err.message,
      };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("native_caller_window_eligible_smallcheck_exhaustion_with_asan_ubsan", () => {
  // SmallCheck exhaustion over PIDs, layers, onscreen flags, alphas, and
  // boundary dimensions (239..241 x 199..201) against real HedgehogCallerWindow.h.
  const out = compileAndRun(
    `
#include "HedgehogCallerWindow.h"
#include <cassert>
#include <cstdio>

int main() {
  const pid_t pids[] = {0, 1, 42};
  const int owners[] = {1, 42, 99};
  const int layers[] = {-1, 0, 3};
  const BOOL onscreens[] = {NO, YES};
  const double alphas[] = {0.0, 0.01, 1.0};
  const double widths[] = {239.0, 240.0, 241.0};
  const double heights[] = {199.0, 200.0, 201.0};

  int checked = 0;
  for (pid_t pid : pids) {
    for (int owner : owners) {
      for (int layer : layers) {
        for (BOOL onscreen : onscreens) {
          for (double alpha : alphas) {
            for (double w : widths) {
              for (double h : heights) {
                @autoreleasepool {
                  CGRect rect = CGRectMake(10, 20, w, h);
                  CFDictionaryRef bounds = CGRectCreateDictionaryRepresentation(rect);
                  NSDictionary* dict = @{
                    (id)kCGWindowOwnerPID: @(owner),
                    (id)kCGWindowLayer: @(layer),
                    (id)kCGWindowIsOnscreen: @(onscreen),
                    (id)kCGWindowAlpha: @(alpha),
                    (id)kCGWindowBounds: (__bridge id)bounds,
                  };
                  auto got = HedgehogExternalCaller::Eligible(dict, pid);
                  bool expected = (pid > 0 && owner == pid && layer == 0 &&
                                   onscreen && alpha > 0.0 && w >= 240.0 && h >= 200.0);
                  if (got.has_value() != expected) {
                    fprintf(stderr, "mismatch pid=%d owner=%d layer=%d onscreen=%d alpha=%f w=%f h=%f\\n",
                            pid, owner, layer, onscreen, alpha, w, h);
                    CFRelease(bounds);
                    return 1;
                  }
                  if (got.has_value()) {
                    assert(CGRectEqualToRect(*got, rect));
                  }
                  CFRelease(bounds);
                  checked++;
                }
              }
            }
          }
        }
      }
    }
  }
  printf("checked=%d\\n", checked);
  return 0;
}
`,
    { linkHedgehogLinks: false }
  );
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /checked=1458/);
});

test("native_link_caller_lasts_only_while_its_links_open", () => {
  // Real compiled test against HedgehogLinks.mm: each link event's caller is
  // what Firefox's openURLs: sees while it opens that event's links, and
  // nothing is left behind for a later link that brings no caller.
  const out = compileAndRun(`
#include "HedgehogCallerWindow.h"
#include <cstdio>
#include <unistd.h>

static NSAppleEventDescriptor* makeEvent(pid_t pid) {
  NSAppleEventDescriptor* ev =
      [NSAppleEventDescriptor appleEventWithEventClass:kInternetEventClass
                                               eventID:kAEGetURL
                                      targetDescriptor:nil
                                              returnID:kAutoGenerateReturnID
                                         transactionID:kAnyTransactionID];
  NSAppleEventDescriptor* pidDesc =
      [NSAppleEventDescriptor descriptorWithDescriptorType:typeSInt32
                                                     bytes:&pid
                                                    length:sizeof(pid)];
  [ev setAttributeDescriptor:pidDesc forKeyword:keySenderPIDAttr];
  return ev;
}

int main() {
  @autoreleasepool {
    HedgehogLinkReceived(makeEvent(100001));
    auto during = HedgehogExternalCaller::LinkCaller();
    HedgehogLinksOpened();
    auto brief = HedgehogExternalCaller::LinkCaller();
    if (brief.pid != during.pid || brief.window != during.window) {
      fprintf(stderr, "caller disappeared before async redirect window\\n");
      return 3;
    }
    usleep(550000);
    auto after = HedgehogExternalCaller::LinkCaller();
    printf("during=%d:%u after=%d:%u\\n", during.pid, during.window, after.pid, after.window);
    if (after.pid || after.window) {
      fprintf(stderr, "a caller outlived the links it sent\\n");
      return 2;
    }
  }
  return 0;
}
`);
  assert.equal(out.status, 0, `${out.stderr.trim()} (${out.stdout.trim()})`);
  assert.match(out.stdout, /after=0:0/);
});

const STAND_IN_PRELUDE = `
#include "HedgehogCallerWindow.h"
#include <cstdio>
#include <unistd.h>

static NSWindow* StartWithStandIn() {
  [NSApplication sharedApplication];
  [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
  [NSApp finishLaunching];
  HedgehogLinksInit();
  for (NSWindow* w in NSApp.windows)
    if ([NSStringFromClass(w.class) isEqualToString:@"HedgehogStandIn"]) return w;
  return nil;
}

static NSWindow* Window(NSWindowStyleMask extra) {
  NSWindow* w = [[NSWindow alloc] initWithContentRect:NSMakeRect(120, 120, 400, 300)
                                            styleMask:NSWindowStyleMaskTitled | extra
                                              backing:NSBackingStoreBuffered
                                                defer:NO];
  w.releasedWhenClosed = NO;
  [w orderFront:nil];
  return w;
}

static void Spin() {
  [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.08]];
}

static void Post(NSNotificationCenter* center, NSString* name, id object) {
  [center postNotificationName:name object:object];
  Spin();
}
`;

test("native_stand_in_can_join_full_screen_spaces_and_stays_hidden", () => {
  const out = compileAndRun(`${STAND_IN_PRELUDE}
int main() {
  @autoreleasepool {
    NSWindow* standIn = StartWithStandIn();
    Window(0);
    Spin();
    NSWindowCollectionBehavior spaces = NSWindowCollectionBehaviorCanJoinAllSpaces |
                                        NSWindowCollectionBehaviorFullScreenAuxiliary;
    if (!standIn || !(standIn.styleMask & NSWindowStyleMaskNonactivatingPanel) ||
        (standIn.collectionBehavior & spaces) != spaces || standIn.isOpaque ||
        !standIn.ignoresMouseEvents || standIn.isAccessibilityElement ||
        ![NSApp.orderedWindows containsObject:standIn])
      return 1;
    Post(NSNotificationCenter.defaultCenter, NSApplicationDidResignActiveNotification, NSApp);
    if (NSApp.orderedWindows.firstObject != standIn) return 2;
    printf("ok\\n");
  }
  return 0;
}
`);
  assert.equal(out.status, 0, `${out.stderr.trim()} (${out.stdout.trim()})`);
});

test("native_stand_in_returns_to_front_without_taking_a_link", () => {
  const out = compileAndRun(`${STAND_IN_PRELUDE}
int main() {
  @autoreleasepool {
    NSWindow* standIn = StartWithStandIn();
    NSWindow* browser = Window(NSWindowStyleMaskClosable);
    NSWindow* panel = Window(NSWindowStyleMaskClosable | NSWindowStyleMaskNonactivatingPanel);
    Spin();
    if (!standIn) return 1;
    // A Space change while in the background.
    [browser orderFront:nil];
    Post(NSWorkspace.sharedWorkspace.notificationCenter,
         NSWorkspaceActiveSpaceDidChangeNotification, NSWorkspace.sharedWorkspace);
    if (NSApp.orderedWindows.firstObject != standIn || NSApp.active) return 2;
    // A mini closing while in the background.
    [panel makeKeyWindow];
    [browser orderFront:nil];
    [panel close];
    Spin();
    if (NSApp.orderedWindows.firstObject != standIn) return 3;
    // An activation for a link keeps the browser window where it is.
    HedgehogLinkReceived(nil);
    HedgehogLinksOpened();
    Post(NSNotificationCenter.defaultCenter, NSApplicationDidBecomeActiveNotification, NSApp);
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.35]];
    if (NSApp.orderedWindows.firstObject != standIn) return 4;
    printf("ok\\n");
  }
  return 0;
}
`);
  assert.equal(out.status, 0, `${out.stderr.trim()} (${out.stdout.trim()})`);
});
