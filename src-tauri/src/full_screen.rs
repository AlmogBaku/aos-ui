//! Tells the workspace page whether its window is in full screen
//! (`data-app-fullscreen` on the root), where macOS hides the window buttons
//! and the page takes their corner back.
//!
//! The page cannot tell by itself: on a display with a camera housing, a full
//! screen window sits below the housing and is shorter than the screen. The
//! shell asks the window instead, so the page needs no window permission.

use tauri::{Manager, Runtime};

use crate::MAIN_WINDOW;

/// Sets the page's flag from the window's state; for the workspace window
/// only, after a resize (entering and leaving full screen are both one) or a
/// page load.
pub(crate) fn sync<R: Runtime, M: Manager<R>>(manager: &M) {
    let Some(window) = manager.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let full_screen = window.is_fullscreen().unwrap_or(false);
    let _ = window.eval(script(full_screen));
}

fn script(full_screen: bool) -> String {
    format!("document.documentElement.toggleAttribute(\"data-app-fullscreen\", {full_screen})")
}

#[cfg(test)]
mod tests {
    use super::script;

    #[test]
    fn sets_or_clears_the_flag() {
        assert_eq!(
            script(true),
            "document.documentElement.toggleAttribute(\"data-app-fullscreen\", true)"
        );
        assert!(script(false).ends_with(", false)"));
    }
}
