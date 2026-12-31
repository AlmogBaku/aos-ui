//! The app updating itself on macOS (ALM-113): `update_check`,
//! `update_install` and `update_set_automatic`, on the updater plugin.
//!
//! The page never sees the update address, the version a release claims
//! beyond its number, or the key. `update_check` and `update_install` take no
//! arguments, and an install takes only the update the shell's own check
//! found. The plugin downloads in Rust and verifies the archive against the
//! public key in `tauri.conf.json` before it installs anything; its default
//! version check never installs an older release. The page gets none of the
//! plugin's own permissions (`capabilities/*.json`).
//!
//! Automatic updates are on unless the operator turns them off in Settings.
//! The shell checks at launch and every [`RECHECK`]; with them on, it installs
//! what it finds without asking, then restarts once the app is idle
//! (`activity.rs`). On macOS the install replaces the app on disk, so the new
//! version also runs at the next launch whatever happens first.

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, Manager, Runtime, State};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::shell::Shell;

/// How often a running app looks for a newer release.
const RECHECK: Duration = Duration::from_secs(6 * 60 * 60);
/// How long the app must sit unfocused and quiet before an installed update
/// restarts it.
const IDLE: Duration = Duration::from_secs(10 * 60);
/// How often the shell looks at the clock for either.
const TICK: Duration = Duration::from_secs(30);
/// The operator's choice, in the app config directory beside the address.
const PREFERENCES_FILE: &str = "update-preferences.json";

/// `ShellUpdateState` in `src/host/shell-contract.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateState {
    /// Found; installs on Update now (or soon, when automatic).
    Available,
    Installing,
    /// On disk; runs after a restart.
    Installed,
}

/// `ShellUpdate` in `src/host/shell-contract.ts`.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct AvailableUpdate {
    pub version: String,
    pub state: UpdateState,
}

/// `ShellUpdateStatus` in `src/host/shell-contract.ts`.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct UpdateStatus {
    pub automatic: bool,
    pub update: Option<AvailableUpdate>,
}

/// `ShellUpdateEvent` in `src/host/shell-contract.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UpdateEvent {
    Started { content_length: Option<u64> },
    Progress { chunk_length: usize },
    Finished,
}

/// The update in this run: found, installing (by version), or installed.
struct Pending<U> {
    found: Option<U>,
    installing: Option<String>,
    installed: Option<String>,
}

impl<U> Default for Pending<U> {
    fn default() -> Self {
        Self {
            found: None,
            installing: None,
            installed: None,
        }
    }
}

impl<U> Pending<U> {
    /// A check's answer; ignored once an install has started.
    fn record(&mut self, update: Option<U>) {
        if self.installing.is_none() && self.installed.is_none() {
            self.found = update;
        }
    }

    /// Takes the found update for one install; a second install while it
    /// runs, after it finished, or with nothing found, is refused.
    fn begin_install(&mut self, version: impl Fn(&U) -> String) -> Result<U, String> {
        if self.installing.is_some() {
            return Err("an update is already installing".into());
        }
        if self.installed.is_some() {
            return Err("an update is already installed".into());
        }
        let update = self.found.take().ok_or("no update to install")?;
        self.installing = Some(version(&update));
        Ok(update)
    }

    fn install_done(&mut self) {
        self.installed = self.installing.take();
    }

    /// An install that failed keeps its update, so it can be tried again.
    fn install_failed(&mut self, update: U) {
        self.installing = None;
        self.found = Some(update);
    }

    fn is_installed(&self) -> bool {
        self.installed.is_some()
    }

    fn answer(&self, version: impl Fn(&U) -> String) -> Option<AvailableUpdate> {
        let (version, state) = if let Some(installed) = &self.installed {
            (installed.clone(), UpdateState::Installed)
        } else if let Some(installing) = &self.installing {
            (installing.clone(), UpdateState::Installing)
        } else {
            (version(self.found.as_ref()?), UpdateState::Available)
        };
        Some(AvailableUpdate { version, state })
    }
}

/// The stored choice; anything but an explicit `false` leaves it on.
fn automatic_from(text: Option<&str>) -> bool {
    text.and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok())
        .and_then(|value| value.get("automatic")?.as_bool())
        .unwrap_or(true)
}

pub struct Updates {
    pending: Mutex<Pending<Update>>,
    automatic: AtomicBool,
}

impl Default for Updates {
    fn default() -> Self {
        Self {
            pending: Mutex::default(),
            automatic: AtomicBool::new(true),
        }
    }
}

impl Updates {
    fn pending(&self) -> std::sync::MutexGuard<'_, Pending<Update>> {
        // A panic while holding it leaves nothing half-written worth refusing.
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn automatic(&self) -> bool {
        self.automatic.load(Ordering::SeqCst)
    }

    fn status(&self) -> UpdateStatus {
        UpdateStatus {
            automatic: self.automatic(),
            update: self.pending().answer(version_of),
        }
    }
}

fn version_of(update: &Update) -> String {
    update.version.clone()
}

fn preferences_file<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|dir| dir.join(PREFERENCES_FILE))
        .map_err(|e| format!("no app config directory: {e}"))
}

/// Looks for a newer release and records it; with automatic updates on, starts
/// installing it. A test build finds nothing: the release would replace it,
/// with the installed app's name, icon and bundle id.
async fn check<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Ok(());
    }
    let found = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let updates = app.state::<Updates>();
    updates.pending().record(found);
    if updates.automatic() {
        install_in_background(app);
    }
    Ok(())
}

/// Installs the found update without the page; nothing if none is found or
/// one is already installing or installed.
fn install_in_background<R: Runtime>(app: &AppHandle<R>) {
    let Ok(update) = app.state::<Updates>().pending().begin_install(version_of) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let installed = update.download_and_install(|_, _| {}, || {}).await;
        let updates = app.state::<Updates>();
        match installed {
            Ok(()) => updates.pending().install_done(),
            Err(error) => {
                if cfg!(debug_assertions) {
                    eprintln!("aos-ui shell: automatic update failed: {error}");
                }
                updates.pending().install_failed(update);
            }
        }
    });
}

/// At launch: reads the operator's choice, then checks now and every
/// [`RECHECK`], and restarts into an installed update once the app is idle.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let stored = preferences_file(app)
        .ok()
        .and_then(|file| std::fs::read_to_string(file).ok());
    app.state::<Updates>()
        .automatic
        .store(automatic_from(stored.as_deref()), Ordering::SeqCst);

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut next_check = Instant::now();
        loop {
            let now = Instant::now();
            let updates = app.state::<Updates>();
            if now >= next_check {
                next_check = now + RECHECK;
                if !updates.pending().is_installed() {
                    if let Err(error) = check(&app).await {
                        // No news: the next check asks again.
                        if cfg!(debug_assertions) {
                            eprintln!("aos-ui shell: update check failed: {error}");
                        }
                    }
                }
            }
            if updates.automatic()
                && updates.pending().is_installed()
                && app.state::<Shell>().activity.idle_for(IDLE, Instant::now())
            {
                app.request_restart();
                return;
            }
            tokio::time::sleep(TICK).await;
        }
    });
}

/// `update_check()`: whether updates are automatic, and the newer release in
/// whatever state it is. An update already found in this run is answered
/// without asking again.
#[tauri::command]
pub async fn update_check<R: Runtime>(
    app: AppHandle<R>,
    updates: State<'_, Updates>,
) -> Result<UpdateStatus, String> {
    if updates.pending().answer(version_of).is_none() {
        check(&app).await?;
    }
    Ok(updates.status())
}

/// `update_install({ onEvent })`: downloads the found update, verifies it,
/// installs it over the app and restarts; with one already installed, only
/// restarts. Resolves only on failure.
#[tauri::command]
pub async fn update_install<R: Runtime>(
    app: AppHandle<R>,
    updates: State<'_, Updates>,
    on_event: Channel<UpdateEvent>,
) -> Result<(), String> {
    if updates.pending().is_installed() {
        app.restart();
    }
    let update = updates.pending().begin_install(version_of)?;
    let mut started = false;
    let installed = update
        .download_and_install(
            |chunk_length, content_length| {
                if !started {
                    started = true;
                    let _ = on_event.send(UpdateEvent::Started { content_length });
                }
                let _ = on_event.send(UpdateEvent::Progress { chunk_length });
            },
            || {
                let _ = on_event.send(UpdateEvent::Finished);
            },
        )
        .await;
    match installed {
        Ok(()) => {
            updates.pending().install_done();
            app.restart()
        }
        Err(error) => {
            updates.pending().install_failed(update);
            Err(error.to_string())
        }
    }
}

/// `update_set_automatic({ automatic })`: stores the operator's choice; turned
/// on, it starts installing an update already found.
#[tauri::command]
pub async fn update_set_automatic<R: Runtime>(
    app: AppHandle<R>,
    updates: State<'_, Updates>,
    automatic: bool,
) -> Result<UpdateStatus, String> {
    let file = preferences_file(&app)?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create config directory: {e}"))?;
    }
    let temporary = file.with_extension("json.tmp");
    std::fs::write(
        &temporary,
        serde_json::json!({ "automatic": automatic }).to_string(),
    )
    .map_err(|e| format!("write update preference: {e}"))?;
    std::fs::rename(&temporary, &file).map_err(|e| format!("write update preference: {e}"))?;
    updates.automatic.store(automatic, Ordering::SeqCst);
    if automatic {
        install_in_background(&app);
    }
    Ok(updates.status())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(update: &&str) -> String {
        (*update).to_owned()
    }

    #[test]
    fn answers_serialize_as_the_contract_spells_them() {
        let cases = [
            (
                serde_json::to_value(UpdateStatus {
                    automatic: true,
                    update: Some(AvailableUpdate {
                        version: "0.2.0".into(),
                        state: UpdateState::Installed,
                    }),
                })
                .unwrap(),
                serde_json::json!({
                    "automatic": true,
                    "update": { "version": "0.2.0", "state": "installed" }
                }),
            ),
            (
                serde_json::to_value(UpdateStatus {
                    automatic: false,
                    update: None,
                })
                .unwrap(),
                serde_json::json!({ "automatic": false, "update": null }),
            ),
            (
                serde_json::to_value(UpdateEvent::Started {
                    content_length: Some(10),
                })
                .unwrap(),
                serde_json::json!({ "kind": "started", "contentLength": 10 }),
            ),
            (
                serde_json::to_value(UpdateEvent::Progress { chunk_length: 4 }).unwrap(),
                serde_json::json!({ "kind": "progress", "chunkLength": 4 }),
            ),
            (
                serde_json::to_value(UpdateEvent::Finished).unwrap(),
                serde_json::json!({ "kind": "finished" }),
            ),
        ];
        for (value, expected) in cases {
            assert_eq!(value, expected);
        }
    }

    fn state(pending: &Pending<&str>) -> Option<(String, UpdateState)> {
        pending
            .answer(named)
            .map(|answer| (answer.version, answer.state))
    }

    #[test]
    fn an_update_moves_from_found_to_installed_once() {
        let mut pending = Pending::<&str>::default();
        assert!(pending.begin_install(named).is_err(), "nothing found yet");
        assert_eq!(state(&pending), None);

        pending.record(Some("0.2.0"));
        assert_eq!(
            state(&pending),
            Some(("0.2.0".into(), UpdateState::Available))
        );
        assert_eq!(pending.begin_install(named), Ok("0.2.0"));
        assert_eq!(
            state(&pending),
            Some(("0.2.0".into(), UpdateState::Installing))
        );
        assert!(
            pending.begin_install(named).is_err(),
            "a second install while one runs"
        );

        // A check that lands mid-install does not hand the update out again.
        pending.record(Some("0.2.0"));
        assert!(pending.begin_install(named).is_err());

        pending.install_done();
        assert!(pending.is_installed());
        assert_eq!(
            state(&pending),
            Some(("0.2.0".into(), UpdateState::Installed))
        );
        pending.record(Some("0.3.0"));
        assert!(
            pending.begin_install(named).is_err(),
            "nothing installs over an installed update"
        );
        assert_eq!(
            state(&pending),
            Some(("0.2.0".into(), UpdateState::Installed))
        );
    }

    #[test]
    fn a_failed_install_can_be_tried_again() {
        let mut pending = Pending::<&str>::default();
        pending.record(Some("0.2.0"));
        let update = pending.begin_install(named).unwrap();
        pending.install_failed(update);
        assert_eq!(
            state(&pending),
            Some(("0.2.0".into(), UpdateState::Available))
        );
        assert_eq!(pending.begin_install(named), Ok("0.2.0"));
    }

    #[test]
    fn updates_are_automatic_unless_turned_off() {
        assert!(automatic_from(None), "nothing stored");
        assert!(automatic_from(Some("not json")));
        assert!(automatic_from(Some(r#"{"automatic":true}"#)));
        assert!(!automatic_from(Some(r#"{"automatic":false}"#)));
    }
}
