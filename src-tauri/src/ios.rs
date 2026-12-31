//! iOS only: the web view's own scroll view never moves.
//!
//! When the keyboard comes up, WKWebView scrolls its scroll view to reveal
//! the focused field. The workspace does not scroll as a page (it is exactly
//! as tall as the visible area, `src/host/window-chrome.ts`), so that scroll
//! only carries the header off the screen and leaves the text caret drawn
//! away from its field. A delegate puts the scroll view back at its origin
//! whenever it moves. Scrolling inside the page (the conversation, a list) is
//! a different scroll view and is untouched.

use std::cell::RefCell;
use std::ffi::CString;

use block2::RcBlock;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, NSObject};
#[cfg(feature = "system-glass")]
use objc2::sel;
use objc2::{class, define_class, msg_send, ClassType};
use objc2_core_foundation::CGPoint;
use tauri::{AppHandle, Manager, Runtime};

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and the class does
    // not implement Drop.
    #[unsafe(super(NSObject))]
    #[name = "AosUiScrollPin"]
    struct ScrollPin;

    impl ScrollPin {
        #[unsafe(method(scrollViewDidScroll:))]
        fn did_scroll(&self, scroll_view: &AnyObject) {
            // SAFETY: UIKit passes the UIScrollView that scrolled, on the
            // main thread; both selectors are its plain accessors.
            unsafe {
                let offset: CGPoint = msg_send![scroll_view, contentOffset];
                if offset.x != 0.0 || offset.y != 0.0 {
                    let _: () = msg_send![scroll_view, setContentOffset: CGPoint::ZERO];
                }
            }
        }
    }
);

pub(crate) fn pin_page_scroll<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(crate::MAIN_WINDOW) else {
        return;
    };
    let _ = window.with_webview(|webview| {
        let web_view = webview.inner() as *mut AnyObject;
        if web_view.is_null() {
            return;
        }
        // SAFETY: `inner` is the live WKWebView and this closure runs on the
        // main thread. The scroll view holds its delegate weakly, so the pin
        // is leaked to live as long as the app's one web view.
        unsafe {
            let scroll_view: *mut AnyObject = msg_send![web_view, scrollView];
            if scroll_view.is_null() {
                return;
            }
            // The page keeps clear of the notch and the home indicator itself
            // (`env(safe-area-inset-*)`, with `viewport-fit=cover`). Left to
            // adjust, the scroll view takes both insets out of the visible
            // height too, and the page, pinned to that height, stops short
            // of the bottom of the screen.
            // UIScrollViewContentInsetAdjustmentNever.
            let _: () = msg_send![scroll_view, setContentInsetAdjustmentBehavior: 2isize];
            let pin: Retained<ScrollPin> = msg_send![ScrollPin::class(), new];
            let _: () = msg_send![scroll_view, setDelegate: &*pin];
            let _: () = msg_send![scroll_view, setBounces: false];
            std::mem::forget(pin);
        }
    });
}

/// Asks WebKit to draw the system's own glass for the page's
/// `-apple-visual-effect` (`src/app/globals.css`). The preference is private,
/// which App Review can refuse, so only a build with the `system-glass`
/// feature asks; any other build, or a WebKit without it, keeps the page's
/// own glass.
#[cfg(feature = "system-glass")]
pub(crate) fn use_system_glass<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(crate::MAIN_WINDOW) else {
        return;
    };
    let _ = window.with_webview(|webview| {
        let web_view = webview.inner() as *mut AnyObject;
        if web_view.is_null() {
            return;
        }
        // SAFETY: `inner` is the live WKWebView and this closure runs on the
        // main thread. The setter takes one BOOL and is sent only when the
        // preferences answer to it.
        unsafe {
            let configuration: *mut AnyObject = msg_send![web_view, configuration];
            let preferences: *mut AnyObject = msg_send![configuration, preferences];
            let known: bool =
                msg_send![preferences, respondsToSelector: sel!(_setUseSystemAppearance:)];
            if known {
                let _: () = msg_send![preferences, _setUseSystemAppearance: true];
            }
        }
    });
}

/// `UIDevice.currentDevice.name`, which UIKit answers on the main thread
/// only: the name the person gave the device when the app holds Apple's
/// `com.apple.developer.device-information.user-assigned-device-name`
/// entitlement, otherwise the model (`iPhone`).
pub(crate) fn remember_device_name() {
    // SAFETY: called from the app's setup, on the main thread; both
    // selectors are UIDevice's and NSString's plain accessors, and the
    // autorelease pool outlives the copied text.
    let name = objc2::rc::autoreleasepool(|_| unsafe {
        let device: *mut AnyObject = msg_send![objc2::class!(UIDevice), currentDevice];
        if device.is_null() {
            return None;
        }
        let name: *mut AnyObject = msg_send![device, name];
        if name.is_null() {
            return None;
        }
        let text: *const std::ffi::c_char = msg_send![name, UTF8String];
        (!text.is_null()).then(|| {
            std::ffi::CStr::from_ptr(text)
                .to_string_lossy()
                .into_owned()
        })
    });
    crate::tailscale::remember_device_name(name);
}

// The in-app sign-in sheet: the built-in node's own sign-in page in an
// `ASWebAuthenticationSession`, which shares Safari's cookies, so a sign-in
// the person already has there (Google, say) carries over. Tailscale's page
// never calls an app back, so the sheet has no callback scheme: the page
// closes it once the node is signed in (`close_sign_in`), or the person does.
#[link(name = "AuthenticationServices", kind = "framework")]
unsafe extern "C" {}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and the class does
    // not implement Drop.
    #[unsafe(super(NSObject))]
    #[name = "AosUiSignInAnchor"]
    struct SignInAnchor;

    impl SignInAnchor {
        /// The window the sheet is presented over: the web view's.
        #[unsafe(method(presentationAnchorForWebAuthenticationSession:))]
        fn anchor(&self, _session: &AnyObject) -> *mut AnyObject {
            ANCHOR.with(|anchor| {
                anchor
                    .borrow()
                    .as_ref()
                    .map_or(std::ptr::null_mut(), |window| Retained::as_ptr(window).cast_mut())
            })
        }
    }
);

thread_local! {
    // All three live on the main thread, where UIKit runs the sheet.
    static ANCHOR: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    static PROVIDER: RefCell<Option<Retained<SignInAnchor>>> = const { RefCell::new(None) };
    static SESSION: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
}

/// Shows `url` (checked by the caller) in the sheet, closing one already
/// open first.
pub(crate) fn open_sign_in<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), String> {
    let window = app
        .get_webview_window(crate::MAIN_WINDOW)
        .ok_or("the main window is gone")?;
    let url = CString::new(url).map_err(|e| e.to_string())?;
    window
        .with_webview(move |webview| {
            let web_view = webview.inner() as *mut AnyObject;
            if web_view.is_null() {
                return;
            }
            close_session();
            // SAFETY: this closure runs on the main thread; every selector is
            // the documented one of its class, and each object passed lives
            // for the call.
            unsafe {
                let ui_window: *mut AnyObject = msg_send![web_view, window];
                ANCHOR.with(|anchor| *anchor.borrow_mut() = Retained::retain(ui_window));
                let text: *mut AnyObject =
                    msg_send![class!(NSString), stringWithUTF8String: url.as_ptr()];
                let page: *mut AnyObject = msg_send![class!(NSURL), URLWithString: text];
                if page.is_null() {
                    return;
                }
                // Called once the sheet closes, whoever closed it.
                let done = RcBlock::new(|_url: *mut AnyObject, _error: *mut AnyObject| {
                    SESSION.with(|session| session.borrow_mut().take());
                });
                let allocated: Allocated<AnyObject> =
                    msg_send![class!(ASWebAuthenticationSession), alloc];
                let session: Option<Retained<AnyObject>> = msg_send![
                    allocated,
                    initWithURL: page,
                    callbackURLScheme: std::ptr::null_mut::<AnyObject>(),
                    completionHandler: &*done
                ];
                let Some(session) = session else { return };
                let provider = PROVIDER.with(|slot| {
                    slot.borrow_mut()
                        .get_or_insert_with(|| {
                            conform_to_presentation_protocol();
                            msg_send![SignInAnchor::class(), new]
                        })
                        .clone()
                });
                let _: () = msg_send![&*session, setPresentationContextProvider: &*provider];
                let started: bool = msg_send![&*session, start];
                if started {
                    SESSION.with(|slot| *slot.borrow_mut() = Some(session));
                }
            }
        })
        .map_err(|e| e.to_string())
}

/// Closes the sheet, if one is open.
pub(crate) fn close_sign_in<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.run_on_main_thread(close_session);
}

fn close_session() {
    if let Some(session) = SESSION.with(|slot| slot.borrow_mut().take()) {
        // SAFETY: on the main thread; `cancel` is the session's own.
        let _: () = unsafe { msg_send![&*session, cancel] };
    }
}

/// Declares that the anchor class provides the sheet's window, as the
/// session expects of its presentation context provider.
fn conform_to_presentation_protocol() {
    if let Some(protocol) = AnyProtocol::get(c"ASWebAuthenticationPresentationContextProviding") {
        let class: &AnyClass = SignInAnchor::class();
        // SAFETY: the class implements the protocol's one required method,
        // and adding a protocol to a registered class is allowed.
        unsafe {
            objc2::ffi::class_addProtocol(
                class as *const AnyClass as *mut AnyClass,
                protocol as *const AnyProtocol,
            );
        }
    }
}
