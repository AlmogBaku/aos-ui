//! Whether someone is using the app: a window has focus, or a socket frame went
//! either way recently. An automatic update restarts the app only once it is
//! idle (`update.rs`), so a streaming agent, a voice call or someone typing
//! keeps it from restarting under them.

use std::{
    collections::HashSet,
    sync::Mutex,
    time::{Duration, Instant},
};

#[derive(Debug)]
struct Seen {
    /// The last socket frame, in or out, or the last focus change.
    last: Instant,
    focused: HashSet<String>,
}

#[derive(Debug)]
pub struct Activity(Mutex<Seen>);

impl Default for Activity {
    fn default() -> Self {
        Self(Mutex::new(Seen {
            last: Instant::now(),
            focused: HashSet::new(),
        }))
    }
}

impl Activity {
    fn seen(&self) -> std::sync::MutexGuard<'_, Seen> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// A socket frame went either way.
    pub fn frame(&self) {
        self.seen().last = Instant::now();
    }

    /// A window gained or lost focus; losing it starts the idle time.
    pub fn focus(&self, window: &str, focused: bool) {
        let mut seen = self.seen();
        seen.last = Instant::now();
        if focused {
            seen.focused.insert(window.to_owned());
        } else {
            seen.focused.remove(window);
        }
    }

    /// A window closed; it can no longer hold focus.
    pub fn closed(&self, window: &str) {
        self.seen().focused.remove(window);
    }

    pub fn idle_for(&self, quiet: Duration, now: Instant) -> bool {
        let seen = self.seen();
        is_idle(seen.focused.is_empty(), seen.last, quiet, now)
    }
}

/// Idle: no window has focus, and nothing has happened for `quiet`.
fn is_idle(unfocused: bool, last: Instant, quiet: Duration, now: Instant) -> bool {
    unfocused && now.saturating_duration_since(last) >= quiet
}

#[cfg(test)]
mod tests {
    use super::*;

    const QUIET: Duration = Duration::from_secs(600);

    #[test]
    fn idle_needs_no_focus_and_a_quiet_spell() {
        let last = Instant::now();
        let later = last + QUIET;
        assert!(is_idle(true, last, QUIET, later));
        assert!(
            !is_idle(false, last, QUIET, later),
            "a focused window keeps it awake"
        );
        assert!(
            !is_idle(true, last, QUIET, later - Duration::from_secs(1)),
            "a recent frame keeps it awake"
        );
    }

    #[test]
    fn focus_follows_each_window() {
        let activity = Activity::default();
        activity.focus("main", true);
        activity.focus("settings", true);
        activity.focus("main", false);
        let much_later = Instant::now() + QUIET * 2;
        assert!(
            !activity.idle_for(QUIET, much_later),
            "settings still has focus"
        );
        activity.closed("settings");
        assert!(activity.idle_for(QUIET, much_later));
    }
}
