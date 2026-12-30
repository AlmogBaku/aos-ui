//! What AOS asks macOS and the person for so an agent can use this Mac, each
//! in a short-lived process of the app's own program (`mac-helper …`).
//!
//! macOS answers a process about its permissions once and keeps the answer,
//! so only a new process sees that one was just given. The question is a
//! process too, because ending it takes the dialog away when a terminal
//! answered first. All of them carry the app's name and icon.

use std::process::Stdio;

use objc2::{
    rc::Retained,
    runtime::{AnyObject, Bool},
    MainThreadMarker,
};
use objc2_app_kit::{
    NSAlert, NSAlertSecondButtonReturn, NSApplication, NSApplicationActivationPolicy,
    NSWindowCollectionBehavior,
};
use objc2_foundation::{ns_string, NSBundle, NSDictionary, NSString};
use serde::{Deserialize, Serialize};
use tokio::process::{Child, Command};

use crate::mac_guide;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGSessionCopyCurrentDictionary() -> *mut NSDictionary<NSString, AnyObject>;
}

/// Whether the screen is locked, or this process has none: no agent can work.
pub fn screen_locked() -> bool {
    // SAFETY: the caller owns what a Copy function returns, and a
    // CFDictionary with string keys is an NSDictionary.
    let session = unsafe { Retained::from_raw(CGSessionCopyCurrentDictionary()) };
    session.is_none_or(|session| {
        // Set only while it is locked.
        session
            .objectForKey(ns_string!("CGSSessionScreenIsLocked"))
            // SAFETY: the value is a CFBoolean, which is an NSNumber.
            .is_some_and(|locked| unsafe {
                let locked: Bool = objc2::msg_send![&*locked, boolValue];
                locked.as_bool()
            })
    })
}

/// The two permissions `cua-driver` works with, as macOS groups them.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MacPermission {
    /// Accessibility: read an app's controls, click and type.
    Control,
    /// Screen Recording: take pictures of a window.
    Screen,
}

impl MacPermission {
    const fn word(self) -> &'static str {
        match self {
            Self::Control => "control",
            Self::Screen => "screen",
        }
    }

    /// Its name in the privacy database, and its page in System Settings.
    const fn service(self) -> (&'static str, &'static str) {
        match self {
            Self::Control => ("Accessibility", "Privacy_Accessibility"),
            Self::Screen => ("ScreenCapture", "Privacy_ScreenCapture"),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct MacPermissions {
    control: bool,
    screen: bool,
}

impl MacPermissions {
    pub fn all(self) -> bool {
        self.control && self.screen
    }

    pub fn has(self, permission: MacPermission) -> bool {
        match permission {
            MacPermission::Control => self.control,
            MacPermission::Screen => self.screen,
        }
    }

    pub fn read(line: &str) -> Self {
        let has =
            |permission: MacPermission| line.split_whitespace().any(|w| w == permission.word());
        Self {
            control: has(MacPermission::Control),
            screen: has(MacPermission::Screen),
        }
    }
}

fn helper(words: &[&str]) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap_or_default());
    command
        .arg("mac-helper")
        .args(words)
        .stdin(Stdio::null())
        .kill_on_drop(true);
    command
}

/// What macOS allows AOS now.
pub async fn permissions() -> MacPermissions {
    match helper(&["permissions"]).output().await {
        Ok(answer) => MacPermissions::read(&String::from_utf8_lossy(&answer.stdout)),
        Err(_) => MacPermissions::default(),
    }
}

/// Has macOS ask the person for `permission`.
pub async fn request(permission: MacPermission) -> Result<(), String> {
    done(helper(&["request", permission.word()])).await
}

pub async fn open_settings(permission: MacPermission) -> Result<(), String> {
    // macOS can lose the first request, and then its list has no AOS to turn on.
    if permission == MacPermission::Screen {
        done(helper(&["list", permission.word()])).await?;
    }
    let mut open = Command::new("/usr/bin/open");
    // The older `com.apple.preference.security` does not change the page of a
    // System Settings that is already open.
    open.arg(format!(
        "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?{}",
        permission.service().1
    ));
    done(open).await
}

/// Starts the guide over System Settings (`mac_guide.rs`). Dropping it takes
/// the guide away.
pub fn guide(permission: MacPermission) -> Result<Child, String> {
    helper(&["guide", permission.word()])
        .spawn()
        .map_err(|e| e.to_string())
}

async fn done(mut command: Command) -> Result<(), String> {
    match command.status().await {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(format!("{status}")),
        Err(e) => Err(e.to_string()),
    }
}

/// Asks the person whether the agent of this name may use this Mac. Dropping it takes the
/// dialog away.
pub async fn ask(agent: String, hours: u64) -> bool {
    helper(&["ask", &hours.to_string(), &agent])
        .status()
        .await
        .is_ok_and(|status| status.success())
}

/// `mac-helper …`: the process itself, and its exit code.
pub fn run(identifier: &str, words: &[String]) -> i32 {
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    match words[..] {
        ["permissions"] => {
            // SAFETY: neither takes an argument or keeps anything.
            let (control, screen) =
                unsafe { (AXIsProcessTrusted(), CGPreflightScreenCaptureAccess()) };
            for (permission, given) in [
                (MacPermission::Control, control),
                (MacPermission::Screen, screen),
            ] {
                if given {
                    println!("{}", permission.word());
                }
            }
            0
        }
        ["request", "control"] => request_now(identifier, MacPermission::Control),
        ["request", "screen"] => request_now(identifier, MacPermission::Screen),
        // Puts AOS in the list, without a prompt when it is there already.
        ["list", "screen"] => {
            // SAFETY: as above.
            unsafe { CGRequestScreenCaptureAccess() };
            0
        }
        ["guide", "control"] => mac_guide::run(MacPermission::Control),
        ["guide", "screen"] => mac_guide::run(MacPermission::Screen),
        ["ask", hours, agent] => i32::from(!alert(hours, agent)),
        _ => 2,
    }
}

/// macOS shows its prompt once for each app, and an update of an ad-hoc signed
/// app leaves an answer behind that no longer counts though System Settings
/// shows it as given. Clearing AOS's own answer first brings the prompt back.
fn request_now(identifier: &str, permission: MacPermission) -> i32 {
    // SAFETY: as in `run`.
    let given = unsafe {
        match permission {
            MacPermission::Control => AXIsProcessTrusted(),
            MacPermission::Screen => CGPreflightScreenCaptureAccess(),
        }
    };
    if given {
        return 0;
    }
    let _ = std::process::Command::new("/usr/bin/tccutil")
        .args(["reset", permission.service().0, identifier])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    match permission {
        MacPermission::Control => prompt_for_accessibility(),
        // SAFETY: as in `run`.
        MacPermission::Screen => unsafe {
            CGRequestScreenCaptureAccess();
        },
    }
    0
}

fn prompt_for_accessibility() {
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSDictionary, NSNumber};

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrustedWithOptions(options: *const AnyObject) -> bool;
    }
    let options = NSDictionary::from_slices(
        &[&*NSString::from_str("AXTrustedCheckOptionPrompt")],
        &[&*NSNumber::new_bool(true)],
    );
    // SAFETY: an NSDictionary is a CFDictionary, and the call only reads it.
    unsafe { AXIsProcessTrustedWithOptions(std::ptr::from_ref(&*options).cast()) };
}

/// The question, in the system's own alert. Return answers nothing, since the
/// person may be typing in another app when it appears; Esc answers no.
fn alert(hours: &str, agent: &str) -> bool {
    let Some(main) = MainThreadMarker::new() else {
        return false;
    };
    let text = |key: &str| {
        NSBundle::mainBundle().localizedStringForKey_value_table(
            &NSString::from_str(key),
            None,
            None,
        )
    };
    let app = NSApplication::sharedApplication(main);
    // No second AOS in the Dock.
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    let alert = NSAlert::new(main);
    let title = text("mac.title").to_string().replace("{agent}", agent);
    alert.setMessageText(&NSString::from_str(&title));
    let time = text(&format!("mac.hours.{hours}")).to_string();
    let body = text("mac.body").to_string().replace("{time}", &time);
    alert.setInformativeText(&NSString::from_str(&body));
    alert
        .addButtonWithTitle(&text("mac.deny"))
        .setKeyEquivalent(&NSString::from_str("\u{1b}"));
    alert.addButtonWithTitle(&text("mac.allow"));
    // It stays in front and in view when the person changes desktops or uses a
    // full-screen app; otherwise it waits, unseen, where it opened.
    let window = alert.window();
    window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
    #[allow(deprecated)] // `activate` may leave the question behind other apps.
    app.activateIgnoringOtherApps(true);
    alert.runModal() == NSAlertSecondButtonReturn
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_permissions_are_needed() {
        assert!(MacPermissions::read("control\nscreen\n").all());
        for some in ["", "control\n", "screen\n"] {
            assert!(!MacPermissions::read(some).all(), "{some:?}");
        }
    }
}
