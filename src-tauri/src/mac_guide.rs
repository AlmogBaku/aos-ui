//! The guide AOS lays over System Settings while the person gives it a
//! permission (`mac-helper guide …`): a card at the foot of the page, and above
//! it a layer that lets every click through.
//!
//! When AOS is in the list, the guide points at its switch. When it is not, the
//! card holds the app's icon to drag in, and the layer shows the way. Reading
//! the list takes Accessibility, so while AOS asks for that one the guide goes
//! by what macOS does, which is to list an app that asked, and the person can
//! say that it is missing.

use std::{
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering::Relaxed},
    time::{Duration, Instant},
};

use objc2::{
    class, define_class, msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, ProtocolObject},
    sel, AnyThread, MainThreadMarker, MainThreadOnly, Message,
};
use objc2_app_kit::{
    NSAccessibility, NSAnimatablePropertyContainer, NSAnimationContext, NSApplication,
    NSApplicationActivationPolicy, NSAutoresizingMaskOptions, NSBackingStoreType, NSBezelStyle,
    NSBox, NSBoxType, NSButton, NSColor, NSCursor, NSDragOperation, NSDraggingContext,
    NSDraggingItem, NSDraggingSession, NSDraggingSource, NSEvent, NSEventMask,
    NSFloatingWindowLevel, NSFont, NSGlassEffectView, NSImage, NSImageView, NSPanel,
    NSRunningApplication, NSScreen, NSTextAlignment, NSTextField, NSTitlePosition, NSView,
    NSWindowCollectionBehavior, NSWindowStyleMask, NSWorkspace, NSWritingDirection,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGMutablePath, CGWindowListCopyWindowInfo, CGWindowListOption};
use objc2_foundation::{
    NSArray, NSBundle, NSDate, NSDefaultRunLoopMode, NSDictionary, NSLocale,
    NSLocaleLanguageDirection, NSNumber, NSObjectProtocol, NSString, NSUserDefaults, NSValue,
    NSURL,
};
use objc2_quartz_core::{
    kCALineCapRound, kCALineJoinRound, CAAnimation, CAGradientLayer, CAKeyframeAnimation, CALayer,
    CAMediaTiming, CAMediaTimingFunction, CAShapeLayer, CATransaction,
};

use crate::mac_helper::{MacPermission, MacPermissions};

const SETTINGS: &str = "com.apple.systempreferences";
/// How long it waits for System Settings to open: macOS's own prompt comes first.
const WAIT: Duration = Duration::from_secs(120);
/// The longest it stays at all.
const STAY: Duration = Duration::from_secs(600);
/// How often it looks where System Settings is.
const TICK: Duration = Duration::from_millis(80);
/// How often it reads the list, which asks System Settings for every control.
const LOOK: Duration = Duration::from_millis(400);
/// How long the card says that it worked.
const DONE: Duration = Duration::from_millis(2400);

const CARD: f64 = 72.0;
const CORNER: f64 = 26.0;
/// The card once AOS is allowed, and where its words start.
const PILL: f64 = 52.0;
const PILL_WORDS: f64 = 62.0;
const BADGE: f64 = 18.0;
const MARGIN: f64 = 20.0;
const ICON: f64 = 44.0;
/// The sidebar and the title bar of System Settings, for when only its window
/// is known.
const SIDEBAR: f64 = 232.0;
const TITLE_BAR: f64 = 52.0;
/// One round of the drag shown.
const ROUND: f64 = 4.2;
/// How far behind the icon each trace of it is, and how strong.
const TRAIL: [(f64, f64); 3] = [(0.07, 0.32), (0.14, 0.2), (0.21, 0.1)];
/// One breath of the glass around the switch.
const BREATH: f64 = 2.0;

static CLOSED: AtomicBool = AtomicBool::new(false);
static MISSING: AtomicBool = AtomicBool::new(false);
static DRAGGING: AtomicBool = AtomicBool::new(false);
static DROPPED: AtomicBool = AtomicBool::new(false);
static GIVEN: AtomicBool = AtomicBool::new(false);

define_class!(
    /// The app's icon on the card, which drags the app itself.
    #[unsafe(super(NSImageView))]
    #[thread_kind = MainThreadOnly]
    #[name = "AOSGuideIcon"]
    struct DragIcon;

    unsafe impl NSObjectProtocol for DragIcon {}

    unsafe impl NSDraggingSource for DragIcon {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operations(&self, _: &NSDraggingSession, _: NSDraggingContext) -> NSDragOperation {
            NSDragOperation::Copy | NSDragOperation::Link | NSDragOperation::Generic
        }

        #[unsafe(method(draggingSession:endedAtPoint:operation:))]
        fn ended(&self, _: &NSDraggingSession, _: CGPoint, operation: NSDragOperation) {
            DROPPED.store(!operation.is_empty(), Relaxed);
            DRAGGING.store(false, Relaxed);
        }
    }

    impl DragIcon {
        #[unsafe(method(acceptsFirstMouse:))]
        fn first_mouse(&self, _: Option<&NSEvent>) -> bool {
            true
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, _: &NSEvent) {}

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            if !DRAGGING.swap(true, Relaxed) {
                self.drag(event);
            }
        }

        #[unsafe(method(resetCursorRects))]
        fn cursor(&self) {
            self.addCursorRect_cursor(self.bounds(), &NSCursor::openHandCursor());
        }

        #[unsafe(method(close:))]
        fn close(&self, _: Option<&AnyObject>) {
            CLOSED.store(true, Relaxed);
        }

        #[unsafe(method(missing:))]
        fn missing(&self, _: Option<&AnyObject>) {
            MISSING.store(true, Relaxed);
        }
    }
);

impl DragIcon {
    fn new(main: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(main).set_ivars(());
        // SAFETY: `init` is NSImageView's own.
        unsafe { msg_send![super(this), init] }
    }

    fn drag(&self, event: &NSEvent) {
        let app = NSURL::fileURLWithPath(&NSBundle::mainBundle().bundlePath());
        let item = NSDraggingItem::initWithPasteboardWriter(
            NSDraggingItem::alloc(),
            ProtocolObject::from_ref(&*app),
        );
        // SAFETY: an NSImage is what this takes.
        unsafe {
            item.setDraggingFrame_contents(
                self.bounds(),
                self.image().as_deref().map(|i| i as &AnyObject),
            )
        };
        self.beginDraggingSessionWithItems_event_source(
            &NSArray::from_retained_slice(&[item]),
            event,
            ProtocolObject::from_ref(self),
        );
    }
}

/// What the guide says.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Step {
    /// AOS is in the list: turn it on.
    Switch,
    /// AOS is not in the list: drag it in.
    Drag,
    Done,
}

/// The list, as far as AOS may look. `None`: it may not.
fn step(listed: Option<bool>, missing: bool, given: bool) -> Step {
    match (given, listed) {
        (true, _) => Step::Done,
        (_, Some(false)) => Step::Drag,
        (_, None) if missing => Step::Drag,
        _ => Step::Switch,
    }
}

/// Where things are, in the coordinates of the window list: from the top left
/// of the first screen, down.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Place {
    /// The page beside the sidebar.
    page: CGRect,
    list: Option<CGRect>,
    toggle: Option<CGRect>,
}

impl Place {
    /// Where the page ends for the person: the card covers the rest.
    fn foot(&self) -> f64 {
        self.page.origin.y + self.page.size.height - CARD - 2.0 * MARGIN
    }

    /// AOS's switch, unless AOS may not look for it or it is scrolled away.
    fn switch(&self) -> Option<CGRect> {
        self.toggle.filter(|toggle| {
            toggle.origin.y >= self.page.origin.y
                && toggle.origin.y + toggle.size.height <= self.foot()
        })
    }

    /// The list as far as it shows; with no list to read, the page.
    fn zone(&self) -> CGRect {
        let page = self.page;
        let list = self.list.unwrap_or(CGRect::new(
            CGPoint::new(page.origin.x + MARGIN, page.origin.y + MARGIN),
            CGSize::new(page.size.width - 2.0 * MARGIN, page.size.height),
        ));
        let top = list.origin.y.max(page.origin.y);
        let tall = (list.origin.y + list.size.height).min(self.foot()) - top;
        CGRect::new(
            CGPoint::new(list.origin.x, top),
            CGSize::new(list.size.width, tall.max(52.0)),
        )
    }
}

/// The page of a System Settings window, its sidebar being on the right in a
/// right-to-left language.
fn page_of(window: CGRect, rtl: bool) -> CGRect {
    let x = window.origin.x + if rtl { 0.0 } else { SIDEBAR };
    CGRect::new(
        CGPoint::new(x, window.origin.y + TITLE_BAR),
        CGSize::new(window.size.width - SIDEBAR, window.size.height - TITLE_BAR),
    )
}

fn overlap(a: CGRect, b: CGRect) -> bool {
    a.origin.x < b.origin.x + b.size.width
        && b.origin.x < a.origin.x + a.size.width
        && a.origin.y < b.origin.y + b.size.height
        && b.origin.y < a.origin.y + a.size.height
}

fn inside(point: CGPoint, area: CGRect) -> bool {
    overlap(CGRect::new(point, CGSize::new(0.1, 0.1)), area)
}

/// The window of System Settings, when nothing covers its page.
fn window(settings: i32, rtl: bool) -> Option<CGRect> {
    let list = CGWindowListCopyWindowInfo(
        CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements,
        0,
    )?;
    // SAFETY: a CFArray of CFDictionary with string keys, which is what this is.
    let list = unsafe {
        &*std::ptr::from_ref(&*list).cast::<NSArray<NSDictionary<NSString, AnyObject>>>()
    };
    let number = |entry: &NSDictionary<NSString, AnyObject>, key: &str| {
        entry
            .objectForKey(&NSString::from_str(key))?
            .downcast::<NSNumber>()
            .ok()
            .map(|n| n.as_f64())
    };
    let mut above = Vec::new();
    for entry in list {
        // The layer of ordinary windows.
        if number(&entry, "kCGWindowLayer") != Some(0.0) {
            continue;
        }
        let bounds = entry.objectForKey(&NSString::from_str("kCGWindowBounds"))?;
        // SAFETY: the bounds are a dictionary of numbers by name.
        let bounds =
            unsafe { &*Retained::as_ptr(&bounds).cast::<NSDictionary<NSString, AnyObject>>() };
        let side = |key| number(bounds, key).unwrap_or_default();
        let frame = CGRect::new(
            CGPoint::new(side("X"), side("Y")),
            CGSize::new(side("Width"), side("Height")),
        );
        if number(&entry, "kCGWindowOwnerPID") != Some(f64::from(settings)) {
            above.push(frame);
        } else if frame.size.width > SIDEBAR * 2.0 {
            let page = page_of(frame, rtl);
            return (!above.iter().any(|other| overlap(*other, page))).then_some(frame);
        }
    }
    None
}

/// The list on the page, and AOS's switch in it, read through Accessibility.
mod list {
    use super::*;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXUIElementCreateApplication(pid: i32) -> *mut AnyObject;
        fn AXUIElementCopyAttributeValue(
            element: *const AnyObject,
            name: *const NSString,
            value: *mut *mut AnyObject,
        ) -> i32;
        fn AXUIElementSetMessagingTimeout(element: *const AnyObject, seconds: f32) -> i32;
        fn AXValueGetValue(value: *const AnyObject, kind: u32, out: *mut CGRect) -> bool;
    }

    fn read(element: &AnyObject, name: &str) -> Option<Retained<AnyObject>> {
        let mut value = std::ptr::null_mut();
        // SAFETY: the call gives an owned object only when it answers 0.
        unsafe {
            (AXUIElementCopyAttributeValue(element, &*NSString::from_str(name), &mut value) == 0)
                .then(|| Retained::from_raw(value))
                .flatten()
        }
    }

    fn text(element: &AnyObject, name: &str) -> String {
        read(element, name)
            .and_then(|value| value.downcast::<NSString>().ok())
            .map(|value| value.to_string())
            .unwrap_or_default()
    }

    fn frame(element: &AnyObject) -> Option<CGRect> {
        const RECT: u32 = 3;
        let value = read(element, "AXFrame")?;
        let mut frame = CGRect::default();
        // SAFETY: AXFrame is an AXValue of this kind, or the call answers no.
        unsafe { AXValueGetValue(&*value, RECT, &mut frame) }.then_some(frame)
    }

    /// The first element, depth first, that `is` accepts.
    fn find(
        element: &AnyObject,
        depth: usize,
        is: &dyn Fn(&AnyObject) -> bool,
    ) -> Option<Retained<AnyObject>> {
        let children = read(element, "AXChildren")?;
        let children = children.downcast_ref::<NSArray>()?;
        for child in children {
            if is(&child) {
                return Some(child);
            }
            if depth > 0 {
                if let Some(found) = find(&child, depth - 1, is) {
                    return Some(found);
                }
            }
        }
        None
    }

    /// `None` when AOS may not look, or no list is shown.
    pub fn read_in(settings: i32, page: CGRect, name: &str) -> Option<(CGRect, Option<CGRect>)> {
        // SAFETY: takes nothing; the element it creates is owned.
        let app = unsafe {
            if !AXIsProcessTrusted() {
                return None;
            }
            Retained::from_raw(AXUIElementCreateApplication(settings))?
        };
        // SAFETY: only sets how long the calls below may wait.
        unsafe { AXUIElementSetMessagingTimeout(&*app, 0.5) };
        // The page's first list; the sidebar is one as well.
        let list = find(&app, 10, &|element| {
            text(element, "AXRole") == "AXOutline"
                && frame(element).is_some_and(|f| {
                    inside(f.origin, page) || overlap(f, page) && f.origin.x >= page.origin.x
                })
        })?;
        let toggle = format!("{name}_Toggle");
        let toggle = find(&list, 3, &|element| text(element, "AXIdentifier") == toggle);
        Some((frame(&list)?, toggle.and_then(|toggle| frame(&toggle))))
    }
}

fn text(key: &str) -> Retained<NSString> {
    NSBundle::mainBundle().localizedStringForKey_value_table(&NSString::from_str(key), None, None)
}

/// Whether System Settings runs right to left. The app can have a language of
/// its own, so this goes by the Mac's.
fn mac_is_rtl() -> bool {
    NSUserDefaults::standardUserDefaults()
        .persistentDomainForName(&NSString::from_str("NSGlobalDomain"))
        .and_then(|global| global.objectForKey(&NSString::from_str("AppleLanguages")))
        .and_then(|languages| languages.downcast::<NSArray>().ok()?.firstObject())
        .and_then(|language| language.downcast::<NSString>().ok())
        .is_some_and(|language| is_rtl(&language))
}

fn is_rtl(language: &NSString) -> bool {
    NSLocale::characterDirectionForLanguage(language) == NSLocaleLanguageDirection::RightToLeft
}

fn app_name() -> String {
    NSBundle::mainBundle()
        .objectForInfoDictionaryKey(&NSString::from_str("CFBundleName"))
        .and_then(|name| name.downcast::<NSString>().ok())
        .map(|name| name.to_string())
        .unwrap_or_default()
}

fn panel(main: MainThreadMarker) -> Retained<NSPanel> {
    let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(main),
        CGRect::default(),
        NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    panel.setLevel(NSFloatingWindowLevel);
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHidesOnDeactivate(false);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    // SAFETY: it is kept by a `Retained`, which would release it twice.
    unsafe { panel.setReleasedWhenClosed(false) };
    panel
}

/// The card's surface and the view its contents go in: macOS's own glass, or a
/// plain card before macOS 26.
fn surface(main: MainThreadMarker) -> (Retained<NSView>, Retained<NSView>) {
    let inner = NSView::new(main);
    if AnyClass::get(c"NSGlassEffectView").is_some() {
        let glass = NSGlassEffectView::new(main);
        glass.setCornerRadius(CORNER);
        glass.setContentView(Some(&inner));
        return (glass.into_super(), inner);
    }
    let back = NSBox::new(main);
    back.setBoxType(NSBoxType::Custom);
    back.setTitlePosition(NSTitlePosition::NoTitle);
    back.setContentViewMargins(CGSize::ZERO);
    back.setCornerRadius(CORNER);
    back.setBorderWidth(1.0);
    back.setBorderColor(&NSColor::separatorColor());
    back.setFillColor(&NSColor::windowBackgroundColor());
    back.setContentView(Some(&inner));
    (back.into_super(), inner)
}

/// From 0 to 1 as `t` goes from `a` to `b`.
fn part(t: f64, a: f64, b: f64) -> f64 {
    ((t - a) / (b - a)).clamp(0.0, 1.0)
}

fn mix(a: f64, b: f64, k: f64) -> f64 {
    a + (b - a) * k
}

fn ease_out(x: f64) -> f64 {
    1.0 - (1.0 - x).powi(4)
}

fn ease_both(x: f64) -> f64 {
    if x < 0.5 {
        4.0 * x.powi(3)
    } else {
        1.0 - (2.0 - 2.0 * x).powi(3) / 2.0
    }
}

/// Where the icon is `k` of the way: up off the card first, then into the list.
fn flight(from: CGPoint, to: CGPoint, k: f64) -> CGPoint {
    let bend = CGPoint::new(to.x, mix(from.y, to.y, 0.35));
    let (a, b, c) = ((1.0 - k).powi(2), 2.0 * k * (1.0 - k), k * k);
    CGPoint::new(
        a * from.x + b * bend.x + c * to.x,
        a * from.y + b * bend.y + c * to.y,
    )
}

/// An animation of `key` over `round` seconds, `value` giving it at each one.
fn play<V: Message>(
    layer: &CALayer,
    key: &str,
    round: f64,
    again: bool,
    value: impl Fn(f64) -> Retained<V>,
) {
    let name = NSString::from_str(key);
    let steps = (round * 30.0).ceil();
    let values: Vec<_> = (0..=steps as u32)
        .map(|step| value(f64::from(step) / steps * round))
        .collect();
    let values = NSArray::from_retained_slice(&values);
    let animation = CAKeyframeAnimation::animationWithKeyPath(Some(&name));
    // SAFETY: each caller gives what its key takes: numbers, or points.
    unsafe { animation.setValues(Some(values.cast_unchecked())) };
    animation.setDuration(round);
    if again {
        animation.setRepeatCount(f32::INFINITY);
    }
    let animation: &CAAnimation = &animation;
    layer.addAnimation_forKey(animation, Some(&name));
}

fn number(value: f64) -> Retained<NSNumber> {
    NSNumber::new_f64(value)
}

fn point(value: CGPoint) -> Retained<NSValue> {
    // SAFETY: only wraps the point.
    unsafe { NSValue::valueWithPoint(value) }
}

/// A blur that `filters.blur.inputRadius` changes.
fn blur(layer: &CALayer) {
    #[link(name = "CoreImage", kind = "framework")]
    extern "C" {}
    let name = NSString::from_str("CIGaussianBlur");
    // SAFETY: a filter of Core Image's own, with the key it documents; a layer
    // takes an array of them.
    unsafe {
        let filter: Option<Retained<AnyObject>> =
            msg_send![class!(CIFilter), filterWithName: &*name];
        let Some(filter) = filter else { return };
        let _: () = msg_send![&filter, setDefaults];
        let _: () = msg_send![&filter, setName: &*NSString::from_str("blur")];
        let _: () = msg_send![
            &filter,
            setValue: &*number(0.0),
            forKey: &*NSString::from_str("inputRadius")
        ];
        layer.setFilters(Some(
            NSArray::from_retained_slice(&[filter]).cast_unchecked(),
        ));
    }
}

fn picture(image: &NSImage, size: CGSize) -> Retained<CALayer> {
    let layer = CALayer::new();
    layer.setBounds(CGRect::new(CGPoint::ZERO, size));
    // SAFETY: a layer draws an NSImage.
    unsafe { layer.setContents(Some(image)) };
    layer
}

struct Guide {
    card: Retained<NSPanel>,
    layer: Retained<NSPanel>,
    surface: Retained<NSView>,
    icon: Retained<DragIcon>,
    title: Retained<NSTextField>,
    hint: Retained<NSTextField>,
    missing: Retained<NSButton>,
    close: Retained<NSButton>,
    /// The check on the card's icon once AOS is allowed, and its stroke.
    badge: Retained<NSView>,
    disc: Retained<CALayer>,
    check: Retained<CAShapeLayer>,
    /// The icon on its way into the list, and what it trails behind it.
    ghosts: Vec<Retained<CALayer>>,
    /// The pointer that carries it.
    hand: Retained<CALayer>,
    /// The glass over the list, or around the switch.
    mark: Retained<CAGradientLayer>,
    rtl: bool,
    still: bool,
    shown: Option<(Place, Step, bool)>,
}

impl Guide {
    fn new(main: MainThreadMarker, rtl: bool) -> Self {
        let (card, layer) = (panel(main), panel(main));
        card.setHasShadow(true);
        layer.setHasShadow(false);
        layer.setIgnoresMouseEvents(true);
        let (surface, inner) = surface(main);
        card.setContentView(Some(&surface));

        let image =
            NSWorkspace::sharedWorkspace().iconForFile(&NSBundle::mainBundle().bundlePath());
        image.setSize(CGSize::new(ICON, ICON));
        let icon = DragIcon::new(main);
        icon.setImage(Some(&image));
        icon.setAccessibilityLabel(Some(&text("mac.guide.icon")));
        let label = |size: f64, weight: f64, color: &NSColor| {
            let label = NSTextField::labelWithString(&NSString::new(), main);
            label.setFont(Some(&NSFont::systemFontOfSize_weight(size, weight)));
            label.setTextColor(Some(color));
            label.setAlignment(if rtl {
                NSTextAlignment::Right
            } else {
                NSTextAlignment::Left
            });
            // A title that starts with the app's name would run the other way.
            label.setBaseWritingDirection(if rtl {
                NSWritingDirection::RightToLeft
            } else {
                NSWritingDirection::LeftToRight
            });
            label
        };
        let title = label(13.0, 0.3, &NSColor::labelColor());
        let hint = label(11.0, 0.0, &NSColor::secondaryLabelColor());
        let button = |title: &NSString, action| {
            // SAFETY: the icon outlives the buttons and answers both actions.
            let button = unsafe {
                NSButton::buttonWithTitle_target_action(title, Some(&icon), Some(action), main)
            };
            button.setBezelStyle(NSBezelStyle::Push);
            button
        };
        let missing = button(&text("mac.guide.missing"), sel!(missing:));
        let close = button(&NSString::new(), sel!(close:));
        close.setBordered(false);
        close.setImage(
            NSImage::imageWithSystemSymbolName_accessibilityDescription(
                &NSString::from_str("xmark"),
                Some(&text("mac.guide.close")),
            )
            .as_deref(),
        );
        let badge = NSView::new(main);
        badge.setWantsLayer(true);
        badge.setHidden(true);
        for view in [&icon as &NSView, &title, &hint, &missing, &close, &badge] {
            inner.addSubview(view);
        }
        let disc = CALayer::new();
        disc.setFrame(CGRect::new(CGPoint::ZERO, CGSize::new(BADGE, BADGE)));
        disc.setCornerRadius(BADGE / 2.0);
        disc.setBackgroundColor(Some(&NSColor::systemGreenColor().CGColor()));
        let check = CAShapeLayer::new();
        let stroke = CGMutablePath::new();
        // SAFETY: a path takes no transform here.
        unsafe {
            CGMutablePath::move_to_point(Some(&stroke), std::ptr::null(), 5.0, 9.6);
            CGMutablePath::add_line_to_point(Some(&stroke), std::ptr::null(), 8.2, 6.2);
            CGMutablePath::add_line_to_point(Some(&stroke), std::ptr::null(), 13.2, 12.6);
        }
        check.setPath(Some(&stroke));
        check.setFillColor(None);
        check.setStrokeColor(Some(&NSColor::whiteColor().CGColor()));
        check.setLineWidth(2.0);
        // SAFETY: names of QuartzCore's own.
        unsafe {
            check.setLineCap(kCALineCapRound);
            check.setLineJoin(kCALineJoinRound);
        }
        disc.addSublayer(&check);
        if let Some(badge) = badge.layer() {
            badge.addSublayer(&disc);
        }

        let over = NSView::new(main);
        over.setWantsLayer(true);
        over.setLayerUsesCoreImageFilters(true);
        over.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable,
        );
        layer.setContentView(Some(&over));
        let dark = NSUserDefaults::standardUserDefaults()
            .stringForKey(&NSString::from_str("AppleInterfaceStyle"))
            .is_some();
        // The app's violet, and the light that falls on glass from above.
        let violet = if dark {
            NSColor::colorWithSRGBRed_green_blue_alpha(0.62, 0.53, 1.0, 1.0)
        } else {
            NSColor::colorWithSRGBRed_green_blue_alpha(0.43, 0.31, 0.88, 1.0)
        };
        let shine = NSColor::whiteColor().colorWithAlphaComponent(if dark { 0.1 } else { 0.16 });
        let mark = CAGradientLayer::new();
        let colors = [
            shine.CGColor(),
            violet.colorWithAlphaComponent(0.08).CGColor(),
            violet.colorWithAlphaComponent(0.2).CGColor(),
        ];
        let colors: Vec<&AnyObject> = colors.iter().map(|color| (**color).as_ref()).collect();
        // SAFETY: an array of CGColor is what a gradient takes.
        unsafe { mark.setColors(Some(&NSArray::from_slice(&colors))) };
        mark.setStartPoint(CGPoint::new(0.2, 1.0));
        mark.setEndPoint(CGPoint::new(0.8, 0.0));
        mark.setBorderColor(Some(&violet.colorWithAlphaComponent(0.8).CGColor()));
        mark.setBorderWidth(1.5);

        let ghosts: Vec<_> = (0..=TRAIL.len())
            .map(|_| {
                let ghost = picture(&image, CGSize::new(ICON, ICON));
                blur(&ghost);
                ghost
            })
            .collect();
        ghosts[0].setShadowOpacity(0.3);
        ghosts[0].setShadowRadius(9.0);
        ghosts[0].setShadowOffset(CGSize::new(0.0, -7.0));
        let pointer = NSCursor::arrowCursor().image();
        let hand = picture(&pointer, pointer.size());
        hand.setAnchorPoint(CGPoint::new(0.2, 0.85));
        if let Some(over) = over.layer() {
            over.addSublayer(&mark);
            for ghost in ghosts.iter().rev() {
                over.addSublayer(ghost);
            }
            over.addSublayer(&hand);
        }

        Self {
            card,
            layer,
            surface,
            icon,
            title,
            hint,
            missing,
            close,
            badge,
            disc,
            check,
            ghosts,
            hand,
            mark,
            rtl,
            still: NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion(),
            shown: None,
        }
    }

    fn hide(&mut self) {
        if self.shown.take().is_some() {
            self.card.orderOut(None);
            self.layer.orderOut(None);
        }
    }

    fn show(&mut self, place: Place, step: Step, main: MainThreadMarker) {
        let now = (place, step, DRAGGING.load(Relaxed));
        if self.shown == Some(now) {
            return;
        }
        let before = self.shown.replace(now);
        // AppKit measures from the bottom of the first screen, up.
        let Some(screen) = NSScreen::screens(main).firstObject() else {
            return;
        };
        let height = screen.frame().size.height;
        let page = place.page;
        let foot = height - page.origin.y - page.size.height;
        self.layer.setFrame_display(
            CGRect::new(CGPoint::new(page.origin.x, foot), page.size),
            true,
        );

        self.say(place, step);
        let full = page.size.width - 2.0 * MARGIN;
        let size = if step == Step::Done {
            let words = self.title.intrinsicContentSize().width.ceil();
            CGSize::new((PILL_WORDS + words + 24.0).min(full), PILL)
        } else {
            CGSize::new(full, CARD)
        };
        let card = CGRect::new(
            CGPoint::new(
                page.origin.x + (page.size.width - size.width) / 2.0,
                foot + MARGIN,
            ),
            size,
        );
        let turns = before.is_some_and(|(_, was, _)| was != Step::Done) && step == Step::Done;
        let moves = !self.still && (before.is_none() || turns);
        if before.is_none() {
            // It comes up from the foot of the page.
            let mut start = card;
            if moves {
                start.origin.y -= MARGIN;
            }
            self.lay_out(size, step, false);
            self.card.setFrame_display(start, true);
            self.card.setAlphaValue(0.0);
        }
        // The card first: the icon flies over it.
        self.card.orderFrontRegardless();
        self.layer.orderFrontRegardless();
        NSAnimationContext::beginGrouping();
        let context = NSAnimationContext::currentContext();
        context.setDuration(if moves { 0.55 } else { 0.0 });
        // Past its place and back, as glass does.
        context.setTimingFunction(Some(&CAMediaTimingFunction::functionWithControlPoints(
            0.3, 1.35, 0.5, 1.0,
        )));
        if moves {
            self.card.animator().setFrame_display(card, true);
            self.card.animator().setAlphaValue(1.0);
        } else {
            self.card.setFrame_display(card, true);
            self.card.setAlphaValue(1.0);
        }
        self.lay_out(size, step, moves);
        NSAnimationContext::endGrouping();

        let new = before.is_none_or(|(_, was, _)| was != step);
        self.draw(place, step, now.2);
        if step == Step::Done && new {
            self.tick();
        }
    }

    fn say(&self, place: Place, step: Step) {
        let (title, hint) = match step {
            Step::Switch if place.switch().is_none() => ("mac.guide.find", "mac.guide.find.hint"),
            Step::Switch => ("mac.guide.switch", "mac.guide.switch.hint"),
            Step::Drag => ("mac.guide.drag", "mac.guide.drag.hint"),
            Step::Done => ("mac.guide.done", "mac.guide.done.hint"),
        };
        self.title.setStringValue(&text(title));
        self.hint.setStringValue(&text(hint));
        // Only a guide that may not look has to ask.
        self.missing
            .setHidden(step != Step::Switch || place.list.is_some());
        self.hint.setHidden(step == Step::Done);
        self.close.setHidden(step == Step::Done);
        self.badge.setHidden(step != Step::Done);
    }

    fn lay_out(&self, size: CGSize, step: Step, moves: bool) {
        let put = |view: &NSView, x: f64, y: f64, w: f64, h: f64| {
            let x = if self.rtl { size.width - x - w } else { x };
            let frame = CGRect::new(CGPoint::new(x, y), CGSize::new(w, h));
            if moves {
                view.animator().setFrame(frame);
            } else {
                view.setFrame(frame);
            }
        };
        let done = step == Step::Done;
        if let Some(glass) = self.surface.downcast_ref::<NSGlassEffectView>() {
            glass.setCornerRadius(if done { PILL / 2.0 } else { CORNER });
        }
        if done {
            put(&self.icon, 14.0, 9.0, 34.0, 34.0);
            self.badge.setFrame(CGRect::new(
                CGPoint::new(
                    if self.rtl {
                        size.width - 14.0 - 34.0 - 6.0
                    } else {
                        14.0 + 34.0 + 6.0 - BADGE
                    },
                    4.0,
                ),
                CGSize::new(BADGE, BADGE),
            ));
            put(
                &self.title,
                PILL_WORDS,
                17.0,
                size.width - PILL_WORDS - 16.0,
                18.0,
            );
            return;
        }
        put(&self.icon, 16.0, 14.0, ICON, ICON);
        put(&self.close, size.width - 36.0, 26.0, 20.0, 20.0);
        self.missing.sizeToFit();
        let ask = if self.missing.isHidden() {
            0.0
        } else {
            self.missing.frame().size.width
        };
        put(&self.missing, size.width - 44.0 - ask, 22.0, ask, 28.0);
        let start = 16.0 + ICON + 12.0;
        let room = size.width - start - 52.0 - ask;
        put(&self.title, start, 37.0, room, 18.0);
        put(&self.hint, start, 19.0, room, 16.0);
    }

    /// The check lands on the icon and draws itself.
    fn tick(&self) {
        if self.still {
            return;
        }
        play(&self.disc, "transform.scale", 1.1, false, |t| {
            let t = part(t, 0.25, 1.1);
            number(1.0 - (-7.0 * t).exp() * (11.0 * t).cos())
        });
        play(&self.check, "strokeEnd", 0.9, false, |t| {
            number(ease_out(part(t, 0.45, 0.9)))
        });
    }

    fn draw(&self, place: Place, step: Step, dragging: bool) {
        let page = place.page;
        // In the layer, from the bottom of the page up.
        let local = |r: CGRect| {
            CGRect::new(
                CGPoint::new(
                    r.origin.x - page.origin.x,
                    page.size.height - (r.origin.y - page.origin.y) - r.size.height,
                ),
                r.size,
            )
        };
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        self.mark.removeAllAnimations();
        self.mark.setHidden(true);
        for layer in self.ghosts.iter().chain([&self.hand]) {
            layer.removeAllAnimations();
            layer.setHidden(true);
        }
        let wave = |t: f64| (1.0 - (t / BREATH * std::f64::consts::TAU).cos()) / 2.0;
        let lens = place.switch().filter(|_| step == Step::Switch);
        if let Some(switch) = lens {
            let lens = local(switch);
            let lens = CGRect::new(
                CGPoint::new(lens.origin.x - 8.0, lens.origin.y - 8.0),
                CGSize::new(lens.size.width + 16.0, lens.size.height + 16.0),
            );
            self.mark.setFrame(lens);
            self.mark.setCornerRadius(lens.size.height / 2.0);
            self.mark.setHidden(false);
            if !self.still {
                play(&self.mark, "transform.scale", BREATH, true, |t| {
                    number(mix(1.0, 1.08, wave(t)))
                });
            }
        } else if step != Step::Done {
            // All of the list: AOS is somewhere in it, or may be dropped on it.
            let zone = local(place.zone());
            self.mark.setFrame(zone);
            self.mark.setCornerRadius(12.0);
            self.mark.setHidden(false);
            if step == Step::Drag && !self.still && !dragging {
                self.show_the_way(zone);
            }
        }
        if step == Step::Switch && !self.still {
            play(&self.mark, "opacity", BREATH, true, |t| {
                number(mix(1.0, 0.45, wave(t)))
            });
        }
        CATransaction::commit();
    }

    /// The icon peels off the card, trails into the list and melts there.
    fn show_the_way(&self, zone: CGRect) {
        let page = self.layer.frame().size.width;
        let start = MARGIN + 16.0 + ICON / 2.0;
        let from = CGPoint::new(
            if self.rtl { page - start } else { start },
            MARGIN + 14.0 + ICON / 2.0,
        );
        let to = CGPoint::new(
            zone.origin.x + zone.size.width / 2.0,
            zone.origin.y + zone.size.height / 2.0,
        );
        let way = |t: f64| part(t, 0.95, 2.15);
        let melt = |t: f64| ease_out(part(t, 2.25, 2.9));
        let on = |t: f64, a: f64| if t > a { 1.0 } else { 0.0 };

        play(&self.mark, "opacity", ROUND, true, |t| {
            number(mix(0.4, 1.0, ease_out(part(t, 0.8, 1.3))) - 0.6 * part(t, 3.4, 3.9))
        });

        for layer in self.ghosts.iter().chain([&self.hand]) {
            layer.setHidden(false);
        }
        let icon = &self.ghosts[0];
        play(icon, "position", ROUND, true, |t| {
            point(flight(from, to, ease_both(way(t))))
        });
        play(icon, "opacity", ROUND, true, |t| {
            number(part(t, 0.5, 0.65) * (1.0 - melt(t)))
        });
        play(icon, "transform.scale", ROUND, true, |t| {
            number(1.0 + 0.12 * ease_out(part(t, 0.7, 0.95)) + 0.9 * melt(t))
        });
        play(icon, "filters.blur.inputRadius", ROUND, true, |t| {
            number(12.0 * melt(t))
        });

        for (ghost, (late, strength)) in self.ghosts[1..].iter().zip(TRAIL) {
            play(ghost, "position", ROUND, true, |t| {
                point(flight(from, to, ease_both((way(t) - late).max(0.0))))
            });
            play(ghost, "opacity", ROUND, true, |t| {
                let near = part(way(t), late, late + 0.1) * (1.0 - part(way(t), 0.85, 1.0));
                number(strength * near)
            });
            play(ghost, "filters.blur.inputRadius", ROUND, true, |_| {
                number(late * 22.0)
            });
        }

        // The pointer comes from the page, takes the icon and lets go.
        play(&self.hand, "position", ROUND, true, |t| {
            let at = flight(from, to, ease_both(way(t)));
            let reach = 1.0 - ease_out(part(t, 0.0, 0.65));
            let side = if self.rtl { -1.0 } else { 1.0 };
            point(CGPoint::new(
                at.x + 5.0 + side * 70.0 * reach,
                at.y - 13.0 + 60.0 * reach,
            ))
        });
        play(&self.hand, "opacity", ROUND, true, |t| {
            number(part(t, 0.05, 0.3) * (1.0 - part(t, 2.3, 2.55)))
        });
        play(&self.hand, "transform.scale", ROUND, true, |t| {
            number(1.0 - 0.1 * on(t, 0.68) * (1.0 - on(t, 2.2)))
        });
    }
}

/// Watches for the permission: only a new process hears that it was given.
fn watch(permission: MacPermission) {
    std::thread::spawn(move || loop {
        let answer = std::env::current_exe().and_then(|program| {
            std::process::Command::new(program)
                .args(["mac-helper", "permissions"])
                .stdin(Stdio::null())
                .output()
        });
        let given = answer
            .map(|answer| MacPermissions::read(&String::from_utf8_lossy(&answer.stdout)))
            .is_ok_and(|now| now.has(permission));
        if given {
            GIVEN.store(true, Relaxed);
            return;
        }
        std::thread::sleep(Duration::from_secs(1));
    });
}

/// `mac-helper guide …`: stays until the permission is given, the person closes
/// it or System Settings, or AOS ends.
pub fn run(permission: MacPermission) -> i32 {
    let Some(main) = MainThreadMarker::new() else {
        return 1;
    };
    let app = NSApplication::sharedApplication(main);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    app.finishLaunching();
    // The card runs the way its own words do.
    let rtl = NSBundle::mainBundle()
        .preferredLocalizations()
        .firstObject()
        .is_some_and(|language| is_rtl(&language));
    let mac_rtl = mac_is_rtl();
    let name = app_name();
    let parent = std::os::unix::process::parent_id();
    let mut guide = Guide::new(main, rtl);
    watch(permission);

    let start = Instant::now();
    let (mut seen, mut done) = (false, None::<Instant>);
    let (mut read, mut looked) = (None, None::<(CGRect, Instant)>);
    loop {
        let until = NSDate::dateWithTimeIntervalSinceNow(TICK.as_secs_f64());
        // SAFETY: a mode of Foundation's own.
        while let Some(event) = app.nextEventMatchingMask_untilDate_inMode_dequeue(
            NSEventMask::Any,
            Some(&until),
            unsafe { NSDefaultRunLoopMode },
            true,
        ) {
            app.sendEvent(&event);
        }
        if CLOSED.load(Relaxed)
            || start.elapsed() > STAY
            || std::os::unix::process::parent_id() != parent
            || done.is_some_and(|since| since.elapsed() > DONE)
        {
            return 0;
        }
        if GIVEN.load(Relaxed) && done.is_none() {
            done = Some(Instant::now());
        }
        let settings = NSRunningApplication::runningApplicationsWithBundleIdentifier(
            &NSString::from_str(SETTINGS),
        )
        .firstObject()
        .map(|settings| settings.processIdentifier());
        let Some(settings) = settings else {
            // Closed again, or not open yet.
            if seen || start.elapsed() > WAIT {
                return 0;
            }
            continue;
        };
        let Some(window) = window(settings, mac_rtl) else {
            guide.hide();
            continue;
        };
        seen = true;
        if DROPPED.swap(false, Relaxed) {
            MISSING.store(false, Relaxed);
        }
        let page = page_of(window, mac_rtl);
        if !looked.is_some_and(|(at, since)| at == window && since.elapsed() < LOOK) {
            read = list::read_in(settings, page, &name);
            looked = Some((window, Instant::now()));
        }
        let place = Place {
            page,
            list: read.map(|(list, _)| list),
            toggle: read.and_then(|(_, toggle)| toggle),
        };
        let listed = read.map(|(_, toggle)| toggle.is_some());
        guide.show(
            place,
            step(listed, MISSING.load(Relaxed), done.is_some()),
            main,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_drag_is_shown_only_for_an_app_that_is_not_in_the_list() {
        assert_eq!(step(Some(true), true, false), Step::Switch);
        assert_eq!(step(Some(false), false, false), Step::Drag);
        // Without a look at the list, the person says so.
        assert_eq!(step(None, false, false), Step::Switch);
        assert_eq!(step(None, true, false), Step::Drag);
        assert_eq!(step(Some(false), true, true), Step::Done);
    }

    #[test]
    fn a_switch_the_person_cannot_see_is_not_pointed_at() {
        let page = CGRect::new(CGPoint::new(232.0, 100.0), CGSize::new(508.0, 900.0));
        let at = |y| Place {
            page,
            list: Some(CGRect::new(
                CGPoint::new(252.0, 60.0),
                CGSize::new(468.0, 1200.0),
            )),
            toggle: Some(CGRect::new(CGPoint::new(674.0, y), CGSize::new(36.0, 16.0))),
        };
        assert!(at(300.0).switch().is_some());
        // Scrolled past the top, and under the card.
        assert!(at(90.0).switch().is_none());
        assert!(at(900.0).switch().is_none());
        // The lit part of the list stays between the two.
        let zone = at(90.0).zone();
        assert_eq!(zone.origin.y, 100.0);
        assert_eq!(zone.origin.y + zone.size.height, at(90.0).foot());
    }

    #[test]
    fn the_page_is_beside_the_sidebar_in_either_direction() {
        let window = CGRect::new(CGPoint::new(600.0, 63.0), CGSize::new(740.0, 959.0));
        assert_eq!(page_of(window, false).origin.x, 832.0);
        assert_eq!(page_of(window, true).origin.x, 600.0);
        assert_eq!(page_of(window, true).size.width, 508.0);
    }
}
