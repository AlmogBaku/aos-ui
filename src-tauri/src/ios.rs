//! iOS only: the web view's own scroll view never moves.
//!
//! When the keyboard comes up, WKWebView scrolls its scroll view to reveal
//! the focused field. The workspace does not scroll as a page (it is exactly
//! as tall as the visible area, `src/host/window-chrome.ts`), so that scroll
//! only carries the header off the screen and leaves the text caret drawn
//! away from its field. A delegate puts the scroll view back at its origin
//! whenever it moves. Scrolling inside the page (the conversation, a list) is
//! a different scroll view and is untouched.

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject};
use objc2::{define_class, msg_send, ClassType};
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
        (!text.is_null()).then(|| std::ffi::CStr::from_ptr(text).to_string_lossy().into_owned())
    });
    crate::tailscale::remember_device_name(name);
}
