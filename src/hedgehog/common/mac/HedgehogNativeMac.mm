/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
#include "HedgehogNativeMac.h"
#include "HedgehogCallerWindow.h"
#include "mozilla/ClearOnShutdown.h"
#include "mozilla/PresShell.h"
#include "mozilla/Services.h"
#include "mozilla/dom/BrowsingContext.h"
#include "nsIAppWindow.h"
#include "nsIBaseWindow.h"
#include "nsIFrame.h"
#include "nsIObserverService.h"
#include "nsIWidget.h"
#include "nsIWidgetListener.h"
#include "nsIWindowMediator.h"
#include "nsIWindowMediatorListener.h"
#include "nsPIDOMWindowInlines.h"
#include "nsServiceManagerUtils.h"
#include "nsString.h"
#include "nsWeakReference.h"
#include <algorithm>
#include <cmath>
#include <map>
#include <optional>
#include <utility>
#include <vector>
#include "WidgetUtils.h"
#include "nsCocoaUtils.h"
#include "nsCocoaWindow.h"
#include "TextInputHandler.h"
#include "mozilla/TextEvents.h"
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>
#import <CoreServices/CoreServices.h>

using mozilla::widget::WidgetUtils;
using namespace mozilla::literals;

namespace {
// Dragging an attached mini this far detaches it.
constexpr double kDetachDistance = 84.0;
// How much of the pointer's offset an attached mini follows, from rest to
// the detach distance.
constexpr double kAttachedResistance = 0.18;
constexpr double kAttachedResistanceGain = 0.22;
constexpr double kSpringOmega = 32.0;
constexpr double kRestDistance = 0.25;
constexpr double kRestSpeed = 1.0;

NSWindow* NativeWindow(mozIDOMWindowProxy* window) {
  nsCOMPtr<nsIWidget> widget =
      WidgetUtils::DOMWindowToWidget(nsPIDOMWindowOuter::From(window));
  return widget ? (NSWindow*)widget->GetNativeData(NS_NATIVE_WINDOW) : nil;
}

bool IsFrontmost() {
  return NSApp.active ||
         NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier ==
             getpid();
}

bool InWindowButton(NSWindow* window, NSPoint locationInWindow) {
  for (NSWindowButton type : {NSWindowCloseButton, NSWindowMiniaturizeButton,
                              NSWindowZoomButton}) {
    NSButton* button = [window standardWindowButton:type];
    if (button && !button.isHidden) {
      NSPoint pt = [button convertPoint:locationInWindow fromView:nil];
      if (NSPointInRect(pt, button.bounds)) return true;
    }
  }
  return false;
}

// Whether Gecko lets a press at this point move the window, as on the empty
// parts of a toolbar.
bool InDraggableRegion(nsCocoaWindow* widget, NSPoint locationInWindow) {
  NSView* view =
      widget ? (NSView*)widget->GetNativeData(NS_NATIVE_WIDGET) : nil;
  if (!view) return false;
  NSPoint local = [view convertPoint:locationInWindow fromView:nil];
  if (!NSPointInRect(local, view.bounds)) return false;
  mozilla::LayoutDeviceIntPoint point = widget->CocoaPointsToDevPixels(local);
  return !widget->GetNonDraggableRegion().Contains(point.x, point.y);
}

void Notify(nsISupports* subject, const char* topic, const char16_t* data) {
  nsCOMPtr<nsIObserverService> observers =
      mozilla::services::GetObserverService();
  if (observers) observers->NotifyObservers(subject, topic, data);
}

// Window-server bounds have a top-left origin; AppKit frames, bottom-left.
std::optional<NSRect> CocoaFrame(NSDictionary* window) {
  CGRect bounds;
  if (!CGRectMakeWithDictionaryRepresentation(
          (CFDictionaryRef)window[(id)kCGWindowBounds], &bounds)) {
    return std::nullopt;
  }
  return NSMakeRect(bounds.origin.x,
                    nsCocoaUtils::FlippedScreenY(CGRectGetMaxY(bounds)),
                    bounds.size.width, bounds.size.height);
}

NSDictionary* WindowInfo(CGWindowID window) {
  NSArray* list = CFBridgingRelease(
      CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, window));
  return list.firstObject;
}

std::optional<NSRect> DrawnFrame(CGWindowID window) {
  NSDictionary* info = WindowInfo(window);
  return info ? CocoaFrame(info) : std::nullopt;
}

// Gecko's own mapping between DOM `code` values and Mac virtual key codes.
std::optional<uint32_t> NativeKeyCode(const nsAString& code) {
  auto index = mozilla::WidgetKeyboardEvent::GetCodeNameIndex(code);
  if (index == mozilla::CODE_NAME_INDEX_UNKNOWN) return std::nullopt;
  for (uint32_t key = 0; key < 128; ++key) {
    if (mozilla::widget::TISInputSourceWrapper::ComputeGeckoCodeNameIndex(
            key, ::LMGetKbdType()) == index) {
      return key;
    }
  }
  return std::nullopt;
}

NSDictionary* WindowNumbered(NSArray* windows, CGWindowID number) {
  for (NSDictionary* window in windows) {
    if ([window[(id)kCGWindowNumber] unsignedIntValue] == number) return window;
  }
  return nil;
}

bool IsOrdinary(NSDictionary* window) {
  return [window[(id)kCGWindowLayer] integerValue] == 0 &&
         [window[(id)kCGWindowAlpha] doubleValue] > 0;
}

// The ordinary on-screen window under `point`, front to back.
CGWindowID WindowAt(NSPoint point) {
  NSArray* windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
  for (NSDictionary* info in windows) {
    auto frame = CocoaFrame(info);
    if (IsOrdinary(info) && frame && NSPointInRect(point, *frame))
      return [info[(id)kCGWindowNumber] unsignedIntValue];
  }
  return kCGNullWindowID;
}

// `pid`'s frontmost window a mini can attach to, from front-to-back `windows`.
NSDictionary* FrontWindowOf(NSArray* windows, pid_t pid) {
  for (NSDictionary* info in windows) {
    if (HedgehogExternalCaller::Eligible(info, pid)) return info;
  }
  return nil;
}

// The window server lists the on-screen windows below the mini front to back.
bool DirectlyAbove(CGWindowID mini, CGWindowID caller) {
  NSArray* windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenBelowWindow, mini));
  for (NSDictionary* info in windows) {
    if ([info[(id)kCGWindowNumber] unsignedIntValue] == caller) return true;
    if (IsOrdinary(info)) return false;
  }
  return false;
}

// Whether the window server is drawing one of Firehogs' windows somewhere
// other than its frame, as it does while animating Mission Control or a
// Space switch.
bool Animating(NSArray* windows) {
  for (NSDictionary* info in windows) {
    if ([info[(id)kCGWindowOwnerPID] intValue] != getpid() ||
        ![info[(id)kCGWindowIsOnscreen] boolValue])
      continue;
    NSWindow* window = [NSApp
        windowWithWindowNumber:[info[(id)kCGWindowNumber] integerValue]];
    auto drawn = CocoaFrame(info);
    if (window && drawn &&
        (std::abs(NSMinX(*drawn) - NSMinX(window.frame)) > 1 ||
         std::abs(NSMinY(*drawn) - NSMinY(window.frame)) > 1 ||
         std::abs(NSWidth(*drawn) - NSWidth(window.frame)) > 1 ||
         std::abs(NSHeight(*drawn) - NSHeight(window.frame)) > 1)) {
      return true;
    }
  }
  return false;
}

// Centered near the caller's top, filling it but for a margin unless the user
// chose a size.
NSRect ModalFrame(NSRect caller, std::optional<NSSize> chosen) {
  NSSize size = chosen.value_or(NSMakeSize(MAX(180.0, caller.size.width - 48.0),
                                           MAX(160.0, caller.size.height - 72.0)));
  size.width = MIN(size.width, caller.size.width - 16.0);
  size.height = MIN(size.height, caller.size.height - 32.0);
  CGFloat topInset = MIN(48.0, caller.size.height - size.height - 16.0);
  return NSMakeRect(NSMidX(caller) - size.width / 2,
                    NSMaxY(caller) - topInset - size.height, size.width,
                    size.height);
}

struct MiniState {
  mozilla::WeakPtr<mozilla::dom::BrowsingContext> browsingContext;
  // The caller of a link from another app, until the mini attaches to it.
  HedgehogExternalCaller::CallerInfo link;
  enum class Attachment {
    None,
    Caller,
    ExternalCaller
  } attachment = Attachment::None;
  // While attached: the caller's frame, and a size the user chose by resizing
  // the mini.
  NSRect callerFrame = NSZeroRect;
  std::optional<NSSize> chosenSize;
  // An external caller's window, where the window server last drew it, and
  // the mini presentation it replaced.
  pid_t callerPid = 0;
  CGWindowID callerWindow = 0;
  std::optional<NSRect> drawnFrame;
  // Until when a caller window that goes away hands the mini to its app's
  // next window: a link from a sheet or dialog arrives as it closes.
  double adoptUntil = 0;
  // Where the caller was drawn while Mission Control hid the mini.
  std::optional<NSRect> overviewFrame;
  NSInteger level = 0;
  NSWindowCollectionBehavior behavior = 0;
  // The opacity saved while a new mini stays transparent until placed.
  std::optional<CGFloat> alpha;
};

OSStatus HotKey(EventHandlerCallRef, EventRef event, void*) {
  EventHotKeyID key;
  if (GetEventParameter(event, kEventParamDirectObject, typeEventHotKeyID,
                        nullptr, sizeof(key), nullptr, &key) != noErr ||
      key.signature != 'ezhk') {
    return eventNotHandledErr;
  }
  if (key.id == 1) [NSApp activateIgnoringOtherApps:YES];
  Notify(nullptr, "hedgehog-global-shortcut", key.id == 1 ? u"focus" : u"copy");
  return noErr;
}

void FolderChanged(ConstFSEventStreamRef, void*, size_t, void*,
                   const FSEventStreamEventFlags*,
                   const FSEventStreamEventId*) {
  Notify(nullptr, "hedgehog-userscripts-changed", nullptr);
}
}  // namespace

class HedgehogNativeMac final : public nsIHedgehogNative,
                                public nsIWindowMediatorListener {
 public:
  NS_DECL_ISUPPORTS
  NS_DECL_NSIHEDGEHOGNATIVE
  NS_DECL_NSIWINDOWMEDIATORLISTENER

 private:
  friend already_AddRefed<nsIHedgehogNative> CreateHedgehogNative();
  ~HedgehogNativeMac() { Stop(); }

  FSEventStreamRef folderStream = nullptr;
  EventHandlerRef handler = nullptr;
  EventHotKeyRef keys[2] = {nullptr, nullptr};
  uint32_t hotKeyCodes[2] = {0, 0};
  uint32_t hotKeyModifiers[2] = {0, 0};
  NSTimer* timer = nil;
  // A press on an external caller's window which may become a window drag:
  // the mini, where the press began, and the caller's frame then.
  struct CallerDrag {
    NSWindow* mini = nil;
    NSPoint start = NSZeroPoint;
    NSRect callerFrame = NSZeroRect;
    bool moving = false;
    // Added to the mouse's offset after the window stopped following the
    // mouse, for example at the menu bar or when it snapped.
    NSPoint correction = NSZeroPoint;
    // Where the last few mouse events put the caller. The window server
    // draws the caller up to an event or two behind the mouse.
    std::vector<NSPoint> placed;
  };
  std::optional<CallerDrag> callerDrag;
  id callerDragMonitor = nil;
  std::map<NSWindow*, MiniState> minis;

  // Installed while any mini is attached or being dragged.
  id eventMonitor = nil;
  id resizeObserver = nil;
  id endResizeObserver = nil;
  id activationObserver = nil;
  // Installed with the first mini; removes each mini's entry as it closes.
  id closeObserver = nil;
  bool listeningWindowMediator = false;
  NSWindow* dragWindow = nil;
  NSEvent* dragMouseDown = nil;
  NSTimer* springTimer = nil;
  NSPoint dragStart, dragOrigin, dragTarget, velocity, mousePoint,
      mouseDownPoint, mouseDownOrigin;
  bool dragAttached = false;
  bool mouseHeld = false;
  bool fitting = false;
  double lastFrameTime = 0;

  MiniState* Attached(NSWindow* mini) {
    auto found = minis.find(mini);
    return found != minis.end() &&
                   found->second.attachment != MiniState::Attachment::None
               ? &found->second
               : nullptr;
  }

  bool AnyAttached(bool external = false) {
    for (auto& [mini, state] : minis) {
      if (external ? state.attachment == MiniState::Attachment::ExternalCaller
                   : state.attachment != MiniState::Attachment::None)
        return true;
    }
    return false;
  }

  // AppKit / WindowServer dragging must not compete with the spring, even
  // when a native titlebar or a draggable chrome region receives the press.
  static void LockNativeMovement(NSWindow* mini) { mini.movable = NO; }

  void RestoreNativeMovement(NSWindow* mini) {
    if (minis.count(mini) && !Attached(mini) && dragWindow != mini)
      mini.movable = YES;
  }

  // AppKit moves a child window with its parent, so a Firehogs caller's frame
  // is read live; another app's window is where the follower last saw it.
  static NSRect CallerFrame(NSWindow* mini, const MiniState& state) {
    return mini.parentWindow ? mini.parentWindow.frame : state.callerFrame;
  }

  void UpdateAttachment(NSWindow* mini, NSRect caller, MiniState& state) {
    if (fitting) return;
    state.callerFrame = caller;
    if (dragWindow == mini) return;
    NSRect frame = ModalFrame(caller, state.chosenSize);
    fitting = true;
    if (mini.inLiveResize) {
      // Keep native resize tracking, but retain the modal's top-center anchor.
      [mini setFrameOrigin:NSMakePoint(NSMidX(caller) - mini.frame.size.width / 2,
                                       NSMaxY(frame) - mini.frame.size.height)];
    } else if (NSEqualSizes(mini.frame.size, frame.size)) {
      if (!NSEqualPoints(mini.frame.origin, frame.origin))
        [mini setFrameOrigin:frame.origin];
    } else {
      [mini setFrame:frame display:YES];
    }
    fitting = false;
  }

  void StopSpring() {
    [springTimer invalidate];
    [springTimer release];
    springTimer = nil;
    NSWindow* mini = dragWindow;
    dragWindow = nil;
    [dragMouseDown release];
    dragMouseDown = nil;
    mouseHeld = false;
    if (mini) RestoreNativeMovement(mini);
    [mini release];
    // A detaching drag keeps the monitors until its spring stops.
    StopFollowingIfEmpty();
  }

  void DetachNative(NSWindow* mini, bool restoreControls = true) {
    if (restoreControls) SetAttachedControls(mini, false);
    [mini.parentWindow removeChildWindow:mini];
    if (MiniState* state = Attached(mini)) {
      if (state->attachment == MiniState::Attachment::ExternalCaller)
        RestoreExternalPresentation(mini, *state);
      state->attachment = MiniState::Attachment::None;
    }
    RestoreNativeMovement(mini);
    StopFollowingIfEmpty();
  }

  void UpdateDragTarget() {
    double dx = mousePoint.x - dragStart.x, dy = mousePoint.y - dragStart.y;
    double distance = std::hypot(dx, dy);
    if (dragAttached && distance >= kDetachDistance) {
      dragAttached = false;
      DetachNative(dragWindow);
      if (auto state = minis.find(dragWindow); state != minis.end()) {
        RefPtr context = state->second.browsingContext.get();
        if (context && !context->IsDiscarded()) context->SetOpener(nullptr);
      }
    }
    double resistance =
        dragAttached ? kAttachedResistance + kAttachedResistanceGain *
                                                 distance / kDetachDistance
                     : 1.0;
    dragTarget = NSMakePoint(dragOrigin.x + dx * resistance,
                             dragOrigin.y + dy * resistance);
  }

  bool AtRest(NSPoint point) {
    return std::hypot(point.x - dragTarget.x, point.y - dragTarget.y) <
               kRestDistance &&
           std::hypot(velocity.x, velocity.y) < kRestSpeed;
  }

  void EndDrag() {
    if (!dragWindow || !mouseHeld) return;
    UpdateDragTarget();
    mouseHeld = false;
    if (!dragAttached) {
      // A threshold crossed only on release needs no new native drag session.
      [dragWindow setFrameOrigin:dragTarget];
      StopSpring();
      return;
    }
    if (MiniState* state = Attached(dragWindow)) {
      dragTarget =
          ModalFrame(CallerFrame(dragWindow, *state), state->chosenSize).origin;
    }
    if (AtRest(dragWindow.frame.origin)) StopSpring();
  }

  void AnimateDrag() {
    if (!dragWindow) return;
    if (mouseHeld) UpdateDragTarget();
    if (!mouseHeld && dragAttached) {
      if (MiniState* state = Attached(dragWindow)) {
        NSRect target =
            ModalFrame(CallerFrame(dragWindow, *state), state->chosenSize);
        if (!NSEqualSizes(dragWindow.frame.size, target.size)) {
          NSRect frame = dragWindow.frame;
          frame.size = target.size;
          fitting = true;
          [dragWindow setFrame:frame display:YES];
          fitting = false;
        }
        dragTarget = target.origin;
      }
    }
    double now = NSProcessInfo.processInfo.systemUptime;
    double dt = MIN(0.05, MAX(0.001, now - lastFrameTime));
    lastFrameTime = now;
    NSPoint point = dragWindow.frame.origin;
    // Exact critically damped spring integration stays stable when frames drop.
    double decay = std::exp(-kSpringOmega * dt);
    auto step = [=](CGFloat position, CGFloat target, CGFloat& speed) {
      double offset = position - target;
      double term = (speed + kSpringOmega * offset) * dt;
      speed = (speed - kSpringOmega * term) * decay;
      return target + (offset + term) * decay;
    };
    point.x = step(point.x, dragTarget.x, velocity.x);
    point.y = step(point.y, dragTarget.y, velocity.y);
    [dragWindow setFrameOrigin:point];
    if (!mouseHeld && AtRest(point)) {
      [dragWindow setFrameOrigin:dragTarget];
      StopSpring();
    }
  }

  void BeginDrag(NSWindow* mini, NSEvent* mouseDown) {
    if (!mini || mini.inLiveResize) return;
    StopSpring();
    dragWindow = [mini retain];
    LockNativeMovement(mini);
    dragMouseDown = [mouseDown retain];
    dragStart = mouseDownPoint;
    dragOrigin = dragTarget = mouseDownOrigin;
    velocity = NSZeroPoint;
    mouseHeld = true;
    dragAttached = true;
    lastFrameTime = NSProcessInfo.processInfo.systemUptime;
    HedgehogNativeMac* owner = this;
    springTimer = [[NSTimer timerWithTimeInterval:1.0 / 60.0
                                          repeats:YES
                                            block:^(NSTimer*) {
                                              owner->AnimateDrag();
                                            }] retain];
    [NSRunLoop.mainRunLoop addTimer:springTimer forMode:NSRunLoopCommonModes];
  }

  void HandOffToAppKit() {
    NSWindow* mini = [dragWindow retain];
    NSEvent* original = [dragMouseDown retain];
    NSPoint target = dragTarget;
    // AppKit may consume mouse-up. End all custom state before handing over,
    // restoring native movement and leaving no timer which could pull it back.
    StopSpring();
    [mini setFrameOrigin:target];
    if (original) {
      // The spring already applied the pointer delta. Passing the old event
      // would let AppKit apply that delta a second time. Rebase the down to
      // the current screen point in the newly positioned window; its local
      // point is exactly the grab offset from the original press.
      NSEvent* down =
          [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown
                             location:[mini convertPointFromScreen:mousePoint]
                        modifierFlags:original.modifierFlags
                            timestamp:NSProcessInfo.processInfo.systemUptime
                         windowNumber:mini.windowNumber
                              context:nil
                          eventNumber:original.eventNumber
                           clickCount:original.clickCount
                             pressure:original.pressure];
      [mini performWindowDragWithEvent:down];
    }
    [original release];
    [mini release];
  }

  NSEvent* HandleMouse(NSEvent* event) {
    if (CGEventRef nativeEvent = event.CGEvent) {
      // locationInWindow is relative to a window which the spring is moving.
      // Read the event's immutable screen point to avoid feeding window motion
      // back into the next target and making the mini oscillate.
      mousePoint = NSPointFromCGPoint(CGEventGetUnflippedLocation(nativeEvent));
    } else if (event.window) {
      mousePoint = [event.window convertPointToScreen:event.locationInWindow];
    }
    if (event.type == NSEventTypeLeftMouseDown) {
      mouseDownPoint = mousePoint;
      mouseDownOrigin = event.window.frame.origin;
    }
    if (dragWindow && mouseHeld && event.type == NSEventTypeLeftMouseDragged) {
      UpdateDragTarget();
      if (!dragAttached) HandOffToAppKit();
      return nil;
    }
    if (dragWindow && mouseHeld && event.type == NSEventTypeLeftMouseUp) {
      EndDrag();
      // Gecko still receives release for toolbar-initiated gestures.
      return event;
    }
    NSWindow* mini = event.window;
    if (event.type != NSEventTypeLeftMouseDown || !Attached(mini) ||
        InWindowButton(mini, event.locationInWindow))
      return event;
    WindowDelegate* delegate = (WindowDelegate*)mini.delegate;
    if (![delegate isKindOfClass:[WindowDelegate class]] ||
        !InDraggableRegion(delegate.geckoWidget, event.locationInWindow))
      return event;
    // movable=NO prevents AppKit's drag loop from competing with our spring;
    // subsequent dragged events are consumed above until the handoff.
    BeginDrag(mini, event);
    return event;
  }

  MiniState& RegisterMini(NSWindow* mini, mozIDOMWindowProxy* window) {
    MiniState& registered = minis[mini];
    registered.browsingContext =
        nsPIDOMWindowOuter::From(window)->GetBrowsingContext();
    if (closeObserver) return registered;
    if (!listeningWindowMediator) {
      if (nsCOMPtr<nsIWindowMediator> wm =
              do_GetService(NS_WINDOWMEDIATOR_CONTRACTID)) {
        wm->AddListener(this);
        listeningWindowMediator = true;
      }
    }
    HedgehogNativeMac* owner = this;
    closeObserver = [NSNotificationCenter.defaultCenter
        addObserverForName:NSWindowWillCloseNotification
                    object:nil
                     queue:nil
                usingBlock:^(NSNotification* notification) {
                  NSWindow* window = notification.object;
                  for (NSWindow* child in window.childWindows) {
                    if (owner->Attached(child)) {
                      // A page that cancels the close keeps an ordinary window.
                      owner->DetachNative(child);
                      [child performClose:nil];
                    }
                  }
                  if (owner->dragWindow == window) owner->StopSpring();
                  owner->minis.erase(window);
                  owner->StopFollowingIfEmpty();
                }];
    return registered;
  }

  static void SetAttachedControls(NSWindow* mini, bool attached) {
    if (attached) LockNativeMovement(mini);
    NSButton* min = [mini standardWindowButton:NSWindowMiniaturizeButton];
    NSButton* zoom = [mini standardWindowButton:NSWindowZoomButton];
    bool changed = min.hidden != attached || zoom.hidden != attached;
    min.hidden = attached;
    zoom.hidden = attached;
    WindowDelegate* delegate = (WindowDelegate*)mini.delegate;
    if (changed && [delegate isKindOfClass:[WindowDelegate class]] &&
        delegate.geckoWidget) {
      if (nsIWidgetListener* listener =
              delegate.geckoWidget->GetWidgetListener()) {
        if (RefPtr<mozilla::PresShell> ps = listener->GetPresShell()) {
          if (nsIFrame* root = ps->GetRootFrame()) {
            ps->FrameNeedsReflow(
                root, mozilla::IntrinsicDirty::FrameAncestorsAndDescendants,
                NS_FRAME_IS_DIRTY);
          }
        }
      }
    }
  }

  // AppKit carries a Firehogs caller's minis along; only another app's window
  // needs watching.
  void StartFollowing(bool external) {
    HedgehogNativeMac* owner = this;
    if (external && !timer) {
      timer =
          [[NSTimer scheduledTimerWithTimeInterval:0.1
                                           repeats:YES
                                             block:^(NSTimer*) {
                                               owner->FollowAttachedWindows();
                                             }] retain];
      // Restack at once on an app switch, rather than on the next tick.
      activationObserver = [NSWorkspace.sharedWorkspace.notificationCenter
          addObserverForName:NSWorkspaceDidActivateApplicationNotification
                      object:nil
                       queue:nil
                  usingBlock:^(NSNotification* notification) {
                    // Another app coming forward ends a caller's drag, even
                    // one whose release went unseen.
                    MiniState* dragged = owner->callerDrag
                                             ? owner->Attached(owner->callerDrag->mini)
                                             : nullptr;
                    NSRunningApplication* app =
                        notification.userInfo[NSWorkspaceApplicationKey];
                    if (!dragged || dragged->callerPid != app.processIdentifier)
                      owner->callerDrag.reset();
                    owner->FollowAttachedWindows();
                  }];
      // Move with a dragged caller as the mouse moves, rather than on a tick.
      callerDragMonitor = [NSEvent
          addGlobalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown |
                                                NSEventMaskLeftMouseDragged |
                                                NSEventMaskLeftMouseUp
                                        handler:^(NSEvent* event) {
                                          owner->TrackCallerDrag(event);
                                        }];
    }
    if (!eventMonitor) {
      NSNotificationCenter* center = NSNotificationCenter.defaultCenter;
      eventMonitor = [NSEvent
          addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown |
                                               NSEventMaskLeftMouseDragged |
                                               NSEventMaskLeftMouseUp
                                       handler:^NSEvent*(NSEvent* event) {
                                         return owner->HandleMouse(event);
                                       }];
      // A resized mini or Firehogs caller refits the mini.
      auto resized = ^(NSNotification* notification) {
        NSWindow* window = notification.object;
        NSArray* windows =
            [@[ window ] arrayByAddingObjectsFromArray:window.childWindows];
        for (NSWindow* mini in windows) {
          MiniState* attached = owner->Attached(mini);
          if (!attached || owner->fitting || owner->dragWindow == mini)
            continue;
          owner->UpdateAttachment(mini, CallerFrame(mini, *attached),
                                  *attached);
        }
      };
      resizeObserver =
          [center addObserverForName:NSWindowDidResizeNotification
                              object:nil
                               queue:nil
                          usingBlock:resized];
      // Only the user's own resize sets the mini's size; the system may resize
      // it too, for example while Mission Control shows it.
      endResizeObserver = [center
          addObserverForName:NSWindowDidEndLiveResizeNotification
                      object:nil
                       queue:nil
                  usingBlock:^(NSNotification* notification) {
                    if (MiniState* attached =
                            owner->Attached(notification.object)) {
                      attached->chosenSize =
                          ((NSWindow*)notification.object).frame.size;
                    }
                    resized(notification);
                  }];
    }
    if (external) FollowAttachedWindows();
  }

  // A caller's window drag moves its window by exactly the mouse's offset.
  // Once the caller is seen to move that way, place the mini from the mouse
  // on each event; the timer corrects the rest, such as snapping on release.
  void TrackCallerDrag(NSEvent* event) {
    NSPoint mouse = NSEvent.mouseLocation;
    if (event.type == NSEventTypeLeftMouseDown) {
      callerDrag.reset();
      CGWindowID pressed = WindowAt(mouse);
      for (auto& [mini, state] : minis) {
        if (state.attachment != MiniState::Attachment::ExternalCaller ||
            !mini.visible || NSPointInRect(mouse, mini.frame))
          continue;
        // The press brings its window forward at once: float the mini of that
        // window now, and put any other back just above its own caller, so
        // neither waits for the activation to be noticed.
        if (pressed == state.callerWindow) {
          callerDrag = CallerDrag{mini, mouse, state.callerFrame};
          mini.level = NSFloatingWindowLevel;
        } else if (pressed != kCGNullWindowID &&
                   mini.level != NSNormalWindowLevel) {
          mini.level = NSNormalWindowLevel;
          [mini orderWindow:NSWindowAbove relativeTo:state.callerWindow];
        }
      }
      return;
    }
    if (!callerDrag) return;
    MiniState* state = Attached(callerDrag->mini);
    if (!state || event.type == NSEventTypeLeftMouseUp) {
      callerDrag.reset();
      FollowAttachedWindows();
      return;
    }
    NSRect frame =
        NSOffsetRect(callerDrag->callerFrame,
                     mouse.x - callerDrag->start.x + callerDrag->correction.x,
                     mouse.y - callerDrag->start.y + callerDrag->correction.y);
    if (!callerDrag->moving) {
      // Selecting text leaves the window where it is, and resizing changes
      // its size; a window drag moves it whole.
      auto drawn = DrawnFrame(state->callerWindow);
      if (!drawn || NSEqualRects(*drawn, callerDrag->callerFrame)) return;
      if (!NSEqualSizes(drawn->size, callerDrag->callerFrame.size)) {
        callerDrag.reset();
        return;
      }
      callerDrag->moving = true;
    }
    std::vector<NSPoint>& placed = callerDrag->placed;
    if (placed.size() == 8) placed.erase(placed.begin());
    placed.push_back(frame.origin);
    UpdateAttachment(callerDrag->mini, frame, *state);
  }

  // Moves a mini whose caller is being dragged to where the caller really is,
  // when the caller is not where the recent mouse events put it.
  void CorrectCallerDrag(NSRect drawn) {
    std::vector<NSPoint>& placed = callerDrag->placed;
    for (NSPoint origin : placed) {
      if (std::hypot(origin.x - drawn.origin.x, origin.y - drawn.origin.y) < 2)
        return;
    }
    if (!placed.empty()) {
      callerDrag->correction.x += drawn.origin.x - placed.back().x;
      callerDrag->correction.y += drawn.origin.y - placed.back().y;
    }
    placed.assign(1, drawn.origin);
    if (MiniState* state = Attached(callerDrag->mini))
      UpdateAttachment(callerDrag->mini, drawn, *state);
  }

  void StopFollowingIfEmpty() {
    if (!AnyAttached(true)) StopWatchingCallers();
    if (!dragWindow && !AnyAttached()) StopFollowing();
  }

  void StopWatchingCallers() {
    [timer invalidate];
    [timer release];
    timer = nil;
    if (activationObserver)
      [NSWorkspace.sharedWorkspace.notificationCenter
          removeObserver:activationObserver];
    activationObserver = nil;
    if (callerDragMonitor) [NSEvent removeMonitor:callerDragMonitor];
    callerDragMonitor = nil;
    callerDrag.reset();
  }

  void StopFollowing() {
    StopWatchingCallers();
    if (eventMonitor) [NSEvent removeMonitor:eventMonitor];
    eventMonitor = nil;
    for (id observer : {resizeObserver, endResizeObserver}) {
      if (observer)
        [NSNotificationCenter.defaultCenter removeObserver:observer];
    }
    resizeObserver = endResizeObserver = nil;
  }

  void PresentExternal(NSWindow* mini, MiniState& state) {
    state.behavior = mini.collectionBehavior;
    // Mission Control lays out each app's windows apart, which would tear it
    // off its caller; transient windows stay out of it.
    mini.collectionBehavior =
        (mini.collectionBehavior & ~NSWindowCollectionBehaviorManaged) |
        NSWindowCollectionBehaviorTransient;
    if (@available(macOS 13.0, *)) {
      mini.collectionBehavior =
          (mini.collectionBehavior & ~(NSWindowCollectionBehaviorPrimary |
                                       NSWindowCollectionBehaviorAuxiliary)) |
          NSWindowCollectionBehaviorCanJoinAllApplications;
    }
    mini.styleMask |= NSWindowStyleMaskNonactivatingPanel;
  }

  void RestoreExternalPresentation(NSWindow* mini, const MiniState& state) {
    constexpr NSWindowCollectionBehavior kFullScreenMask =
        NSWindowCollectionBehaviorFullScreenPrimary |
        NSWindowCollectionBehaviorFullScreenAuxiliary |
        NSWindowCollectionBehaviorFullScreenAllowsTiling |
        NSWindowCollectionBehaviorFullScreenDisallowsTiling;
    mini.level = state.level;
    mini.collectionBehavior =
        (state.behavior & ~kFullScreenMask) |
        (mini.collectionBehavior & kFullScreenMask);
  }

  bool RegisterKeys(const uint32_t (&codes)[2],
                    const uint32_t (&modifiers)[2]) {
    ClearKeys();
    for (size_t i = 0; i < 2; ++i) {
      if (!modifiers[i]) continue;
      EventHotKeyID id = {'ezhk', uint32_t(i + 1)};
      // Non-exclusive registrations can succeed while another process owns the
      // same keys, leaving Firefox silently unable to receive the shortcut.
      if (RegisterEventHotKey(codes[i], modifiers[i], id,
                              GetApplicationEventTarget(),
                              kEventHotKeyExclusive, &keys[i]) != noErr) {
        ClearKeys();
        return false;
      }
    }
    return true;
  }

  void ClearKeys() {
    for (auto& key : keys) {
      if (key) UnregisterEventHotKey(key);
      key = nullptr;
    }
  }

  void StopWatchingFolder() {
    if (!folderStream) return;
    FSEventStreamStop(folderStream);
    FSEventStreamInvalidate(folderStream);
    FSEventStreamRelease(folderStream);
    folderStream = nullptr;
  }

  void Stop() {
    StopWatchingFolder();
    StopSpring();
    StopFollowing();
    if (listeningWindowMediator) {
      if (nsCOMPtr<nsIWindowMediator> wm =
              do_GetService(NS_WINDOWMEDIATOR_CONTRACTID)) {
        wm->RemoveListener(this);
      }
      listeningWindowMediator = false;
    }
    if (closeObserver)
      [NSNotificationCenter.defaultCenter removeObserver:closeObserver];
    closeObserver = nil;
    minis.clear();
    ClearKeys();
    if (handler) RemoveEventHandler(handler);
    handler = nullptr;
  }

  // The front window on screen, other than a mini or the activation stand-in.
  // Only the on-screen list comes front to back.
  CGWindowID TopWindow() {
    NSArray* windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    for (NSDictionary* info in windows) {
      auto frame = CocoaFrame(info);
      if (!IsOrdinary(info) || !frame || frame->size.width < 100 ||
          frame->size.height < 100)
        continue;
      CGWindowID number = [info[(id)kCGWindowNumber] unsignedIntValue];
      if (!minis.count([NSApp windowWithWindowNumber:number])) return number;
    }
    return kCGNullWindowID;
  }

  void FollowAttachedWindows() {
    // Closing a mini erases its entry, so walk a copy of the attached windows.
    // AppKit carries a Firehogs caller's child minis along by itself.
    std::vector<NSWindow*> external;
    for (auto& [mini, state] : minis) {
      if (state.attachment == MiniState::Attachment::ExternalCaller)
        external.push_back(mini);
    }
    if (external.empty()) {
      StopFollowingIfEmpty();
      return;
    }
    NSArray* windows = CFBridgingRelease(
        CGWindowListCopyWindowInfo(kCGWindowListOptionAll, kCGNullWindowID));
    if (!windows) return;
    CGWindowID top = TopWindow();
    bool animating = Animating(windows);
    for (NSWindow* mini : external) {
      MiniState* state = Attached(mini);
      if (!state) continue;
      NSDictionary* found = WindowNumbered(windows, state->callerWindow);
      if (![found[(id)kCGWindowIsOnscreen] boolValue] &&
          NSProcessInfo.processInfo.systemUptime < state->adoptUntil) {
        if (NSDictionary* next = FrontWindowOf(windows, state->callerPid)) {
          found = next;
          state->callerWindow = [found[(id)kCGWindowNumber] unsignedIntValue];
          state->drawnFrame.reset();
        }
      }
      if (!found) {
        // The caller closed its window. Use the normal close path so web-page
        // unload handling remains intact, rather than leaving an invisible
        // mini; a page that cancels it keeps an ordinary window.
        DetachNative(mini);
        [mini performClose:nil];
        continue;
      }
      // Mission Control and Space switches move and scale windows as they
      // draw them. Follow only where the window server has settled.
      auto drawn = CocoaFrame(found);
      bool settled = drawn && state->drawnFrame &&
                     NSEqualRects(*drawn, *state->drawnFrame);
      state->drawnFrame = drawn;
      // Whether the mini is on the current Space. AppKit and the window server
      // can each say it is not when it is: an inactive app's window, Mission
      // Control. Take it as elsewhere only when both say so.
      bool miniShown = [WindowNumbered(
          windows, mini.windowNumber)[(id)kCGWindowIsOnscreen] boolValue];
      bool miniElsewhere = mini.visible && !miniShown && !mini.onActiveSpace;
      if (mini.visible && !miniShown && mini.onActiveSpace)
        state->overviewFrame = drawn;
      if (![found[(id)kCGWindowIsOnscreen] boolValue]) {
        // The caller is minimized, hidden or on another Space. The mini stays
        // on the caller's Space, so hide it only if the caller left this one.
        if (miniShown) [mini orderOut:nil];
        continue;
      }
      if (animating) continue;
      if (callerDrag && callerDrag->moving && callerDrag->mini == mini) {
        if (drawn) CorrectCallerDrag(*drawn);
        continue;
      }
      // Show a hidden mini, or move it to this Space, only once the caller
      // has settled here, never partway through a Space switch.
      bool showing = !mini.visible || miniElsewhere;
      if (showing && !settled) continue;
      // Follow where the caller is drawn once that has held still. Mission
      // Control hides the mini and draws the caller as a thumbnail, which stays
      // put until the caller is drawn elsewhere.
      if (settled && (miniShown || showing) &&
          !(state->overviewFrame && NSEqualRects(*drawn, *state->overviewFrame))) {
        UpdateAttachment(mini, *drawn, *state);
        state->overviewFrame.reset();
      }
      // The caller moved to this Space: bring the mini along.
      if (miniElsewhere) [mini orderOut:nil];
      // Like a sheet: float over the caller while it is the front window.
      // Otherwise sit directly above it, where other windows, another of its
      // app's or a Firehogs browser window, cover both. In use, it is in front.
      bool callerFront = top == state->callerWindow;
      bool inUse = NSApp.active && mini.keyWindow;
      NSInteger level =
          callerFront ? NSFloatingWindowLevel : NSNormalWindowLevel;
      if (mini.level != level) mini.level = level;
      if (callerFront || inUse) {
        // In front, whatever was ordered in last.
        NSArray* above = CFBridgingRelease(CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenAboveWindow, mini.windowNumber));
        if (!mini.visible || WindowNumbered(above, state->callerWindow))
          [mini orderFrontRegardless];
      } else if (!mini.visible ||
                 !DirectlyAbove(mini.windowNumber, state->callerWindow)) {
        [mini orderWindow:NSWindowAbove relativeTo:state->callerWindow];
      }
    }
  }
};

NS_IMPL_ISUPPORTS(HedgehogNativeMac, nsIHedgehogNative,
                  nsIWindowMediatorListener)

NS_IMETHODIMP HedgehogNativeMac::OnOpenWindow(nsIAppWindow*) { return NS_OK; }

NS_IMETHODIMP HedgehogNativeMac::OnCloseWindow(nsIAppWindow* appWindow) {
  nsCOMPtr<nsIBaseWindow> base = do_QueryInterface(appWindow);
  nsCOMPtr<nsIWidget> widget;
  if (base) base->GetMainWidget(getter_AddRefs(widget));
  NSWindow* mini =
      widget ? (NSWindow*)widget->GetNativeData(NS_NATIVE_WINDOW) : nil;
  MiniState* state = mini ? Attached(mini) : nullptr;
  if (!state) return NS_OK;
  pid_t yieldCaller =
      state->attachment == MiniState::Attachment::ExternalCaller &&
              mini.isKeyWindow && IsFrontmost()
          ? state->callerPid
          : 0;
  if (dragWindow == mini) StopSpring();
  DetachNative(mini, false);
  if (yieldCaller > 0) HedgehogYieldTo(yieldCaller);
  return NS_OK;
}

already_AddRefed<nsIHedgehogNative> CreateHedgehogNative() {
  constexpr auto phase = mozilla::ShutdownPhase::AppShutdownConfirmed;
  if (!NS_IsMainThread() || mozilla::PastShutdownPhase(phase)) return nullptr;
  RefPtr<HedgehogNativeMac> service = new HedgehogNativeMac();
  mozilla::RunOnShutdown([service] { service->Stop(); }, phase);
  return service.forget();
}

NS_IMETHODIMP HedgehogNativeMac::ConfigureShortcuts(const nsAString& focusCode,
                                                    uint32_t focusModifiers,
                                                    const nsAString& copyCode,
                                                    uint32_t copyModifiers) {
  auto focusKey =
      focusModifiers ? NativeKeyCode(focusCode) : std::optional<uint32_t>(0);
  auto copyKey =
      copyModifiers ? NativeKeyCode(copyCode) : std::optional<uint32_t>(0);
  if (!focusKey || !copyKey) return NS_ERROR_INVALID_ARG;
  if (!handler) {
    EventTypeSpec type = {kEventClassKeyboard, kEventHotKeyPressed};
    if (InstallApplicationEventHandler(HotKey, 1, &type, nullptr, &handler) !=
        noErr) {
      return NS_ERROR_FAILURE;
    }
  }
  uint32_t keyCodes[2] = {*focusKey, *copyKey};
  uint32_t modifiers[2] = {focusModifiers, copyModifiers};
  if (!RegisterKeys(keyCodes, modifiers)) {
    // Keep the previous shortcuts working when the new ones are taken.
    RegisterKeys(hotKeyCodes, hotKeyModifiers);
    return NS_ERROR_NOT_AVAILABLE;
  }
  std::copy_n(keyCodes, 2, hotKeyCodes);
  std::copy_n(modifiers, 2, hotKeyModifiers);
  return NS_OK;
}

NS_IMETHODIMP HedgehogNativeMac::AttachWindow(
    mozIDOMWindowProxy* miniWindow, mozIDOMWindowProxy* callerWindow) {
  NSWindow* mini = NativeWindow(miniWindow);
  NSWindow* caller = NativeWindow(callerWindow);
  if (!mini || !caller || mini == caller) return NS_ERROR_INVALID_ARG;
  if (dragWindow == mini) StopSpring();
  DetachNative(mini, false);
  [caller addChildWindow:mini ordered:NSWindowAbove];
  MiniState& state = RegisterMini(mini, miniWindow);
  state.attachment = MiniState::Attachment::Caller;
  SetAttachedControls(mini, true);
  UpdateAttachment(mini, caller.frame, state);
  StartFollowing(false);
  return NS_OK;
}

NS_IMETHODIMP HedgehogNativeMac::AttachExternalWindow(
    mozIDOMWindowProxy* miniWindow) {
  NSWindow* mini = NativeWindow(miniWindow);
  if (!mini) return NS_ERROR_INVALID_ARG;
  if (dragWindow == mini) StopSpring();
  DetachNative(mini, false);
  auto found = minis.find(mini);
  if (found == minis.end()) return NS_ERROR_INVALID_ARG;
  HedgehogExternalCaller::CallerInfo taken = std::exchange(found->second.link, {});
  NSDictionary* caller = taken.pid ? WindowInfo(taken.window) : nil;
  bool resuming = !(mini.collectionBehavior & NSWindowCollectionBehaviorTransient);
  if (resuming ? [caller[(id)kCGWindowOwnerPID] intValue] != taken.pid
               : !HedgehogExternalCaller::Eligible(caller, taken.pid)) {
    // The window the link came from closed, as a sheet or dialog does.
    NSArray* windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    caller = taken.pid ? FrontWindowOf(windows, taken.pid) : nil;
  }
  if (caller) {
    MiniState& state = RegisterMini(mini, miniWindow);
    state.attachment = MiniState::Attachment::ExternalCaller;
    state.drawnFrame.reset();
    state.callerPid = taken.pid;
    state.callerWindow = [caller[(id)kCGWindowNumber] unsignedIntValue];
    state.adoptUntil = NSProcessInfo.processInfo.systemUptime + 2;
    if (resuming) PresentExternal(mini, state);
    state.level = mini.level;
    SetAttachedControls(mini, true);
    mini.level = NSFloatingWindowLevel;
    if (auto frame = CocoaFrame(caller)) UpdateAttachment(mini, *frame, state);
    StartFollowing(true);
  } else {
    // A mini with nothing to attach to is an ordinary window.
    SetAttachedControls(mini, false);
    RestoreExternalPresentation(mini, found->second);
  }
  return caller ? NS_OK : NS_ERROR_NOT_AVAILABLE;
}

NS_IMETHODIMP HedgehogNativeMac::SuspendMini(mozIDOMWindowProxy* window,
                                             bool* wasAttached) {
  NSWindow* mini = NativeWindow(window);
  MiniState* state = mini ? Attached(mini) : nullptr;
  *wasAttached = state;
  if (!state) return NS_OK;
  if (state->attachment == MiniState::Attachment::ExternalCaller)
    state->link = {state->callerPid, state->callerWindow};
  return DetachWindow(window);
}

NS_IMETHODIMP HedgehogNativeMac::BindLinkCaller(mozIDOMWindowProxy* window) {
  // A headless window has nothing to attach.
  if (NSWindow* mini = NativeWindow(window))
    RegisterMini(mini, window).link = HedgehogExternalCaller::LinkCaller();
  return NS_OK;
}

NS_IMETHODIMP HedgehogNativeMac::LinkMini(mozIDOMWindowProxy** result) {
  *result = nullptr;
  CGWindowID caller = HedgehogExternalCaller::LinkCaller().window;
  for (auto& [mini, state] : minis) {
    RefPtr context = state.browsingContext.get();
    // A mini for an earlier link from the same window may not have attached.
    CGWindowID its = state.attachment == MiniState::Attachment::ExternalCaller
                         ? state.callerWindow
                         : state.link.window;
    if (!caller || its != caller || !context || context->IsDiscarded()) continue;
    NS_IF_ADDREF(*result = context->GetDOMWindow());
    break;
  }
  return NS_OK;
}

NS_IMETHODIMP HedgehogNativeMac::DetachWindow(mozIDOMWindowProxy* miniWindow) {
  NSWindow* mini = NativeWindow(miniWindow);
  if (!mini) return NS_OK;
  if (dragWindow == mini) StopSpring();
  DetachNative(mini);
  return NS_OK;
}

NS_IMETHODIMP HedgehogNativeMac::PrepareMini(mozIDOMWindowProxy* window,
                                             bool external) {
  NSWindow* mini = NativeWindow(window);
  if (!mini || minis[mini].alpha) return NS_OK;
  MiniState& state = RegisterMini(mini, window);
  // Before it is first shown, which places it on a Space.
  if (external) PresentExternal(mini, state);
  state.alpha = mini.alphaValue;
  mini.alphaValue = 0;
  LockNativeMovement(mini);
  return NS_OK;
}

NS_IMETHODIMP HedgehogNativeMac::GetForceClickLooksUp(bool* looksUp) {
  // As in nsCocoaWindow's pressureChangeWithEvent:, the only way to read it.
  *looksUp = [NSUserDefaults.standardUserDefaults
                 integerForKey:@"com.apple.trackpad.forceClick"] == 1;
  return NS_OK;
}

NS_IMETHODIMP HedgehogNativeMac::DetectData(const nsAString& text,
                                            nsAString& json) {
  NSString* string = nsCocoaUtils::ToNSString(text);
  static NSDataDetector* detector = [[NSDataDetector alloc]
      initWithTypes:NSTextCheckingTypeLink | NSTextCheckingTypePhoneNumber |
                    NSTextCheckingTypeAddress
              error:nil];
  NSMutableArray* found = [NSMutableArray array];
  for (NSTextCheckingResult* match in
       [detector matchesInString:string
                         options:0
                           range:NSMakeRange(0, string.length)]) {
    NSURL* url = match.URL;
    if (match.resultType == NSTextCheckingTypePhoneNumber) {
      NSString* digits = [[match.phoneNumber
          componentsSeparatedByCharactersInSet:
              [NSCharacterSet characterSetWithCharactersInString:@" ()-."]]
          componentsJoinedByString:@""];
      url = [NSURL URLWithString:[@"tel:" stringByAppendingString:digits]];
    } else if (match.resultType == NSTextCheckingTypeAddress) {
      NSURLComponents* maps =
          [NSURLComponents componentsWithString:@"https://maps.apple.com/"];
      maps.queryItems = @[ [NSURLQueryItem
          queryItemWithName:@"q"
                      value:[string substringWithRange:match.range]] ];
      url = maps.URL;
    }
    if (!url) continue;
    [found addObject:@{
      @"start" : @(match.range.location),
      @"length" : @(match.range.length),
      @"url" : url.absoluteString
    }];
  }
  NSData* data = [NSJSONSerialization dataWithJSONObject:found
                                                 options:0
                                                   error:nil];
  nsCocoaUtils::GetStringForNSString(
      [[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]
          autorelease],
      json);
  return NS_OK;
}

NS_IMETHODIMP HedgehogNativeMac::RevealMini(mozIDOMWindowProxy* window,
                                            bool background) {
  NSWindow* mini = NativeWindow(window);
  if (!mini) return NS_OK;
  if (auto found = minis.find(mini);
      found != minis.end() && found->second.alpha) {
    mini.alphaValue = *found->second.alpha;
    found->second.alpha.reset();
  }
  RestoreNativeMovement(mini);
  MiniState* attached = Attached(mini);
  // A mini left on another Space comes to this one, instead of taking the
  // user back there.
  if (attached &&
      attached->attachment == MiniState::Attachment::ExternalCaller &&
      mini.visible && !mini.onActiveSpace) {
    [mini orderOut:nil];
  }
  if (background) {
    if (attached &&
        attached->attachment == MiniState::Attachment::ExternalCaller) {
      FollowAttachedWindows();
    } else if (!mini.visible && (!attached || !mini.parentWindow)) {
      [mini orderFrontRegardless];
    }
    return NS_OK;
  }
  HedgehogActivate(mini);
  return NS_OK;
}

NS_IMETHODIMP HedgehogNativeMac::WatchFolder(const nsAString& path) {
  StopWatchingFolder();
  if (path.IsEmpty()) return NS_OK;
  NSString* folder = nsCocoaUtils::ToNSString(path);
  // The latency coalesces the several events of one save into one call.
  folderStream = FSEventStreamCreate(
      nullptr, FolderChanged, nullptr, (CFArrayRef) @[ folder ],
      kFSEventStreamEventIdSinceNow, 0.2, kFSEventStreamCreateFlagNone);
  if (!folderStream) return NS_ERROR_FAILURE;
  FSEventStreamSetDispatchQueue(folderStream, dispatch_get_main_queue());
  if (!FSEventStreamStart(folderStream)) {
    StopWatchingFolder();
    return NS_ERROR_FAILURE;
  }
  return NS_OK;
}
