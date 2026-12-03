//! The app updating itself on macOS (ALM-113): `update_check` and
//! `update_install`, on the updater plugin.
//!
//! The page never sees the update address, the version a release claims
//! beyond its number, or the key: both commands take no arguments, and
//! `update_install` installs only the update the shell's own check found. The
//! plugin downloads in Rust and verifies the archive against the public key in
//! `tauri.conf.json` before it installs anything; its default version check
//! never installs an older release. The page gets none of the plugin's own
//! permissions (`capabilities/*.json`).

use std::sync::Mutex;

use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, Manager, Runtime, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// `ShellUpdate` in `src/host/shell-contract.ts`.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct AvailableUpdate {
    pub version: String,
}

/// `ShellUpdateEvent` in `src/host/shell-contract.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum UpdateEvent {
    Started { content_length: Option<u64> },
    Progress { chunk_length: usize },
    Finished,
}

/// What the shell knows of an update in this run: the one its last check
/// found, and whether it is installing one.
struct Pending<U> {
    found: Option<U>,
    installing: bool,
}

impl<U> Default for Pending<U> {
    fn default() -> Self {
        Self {
            found: None,
            installing: false,
        }
    }
}

impl<U> Pending<U> {
    fn found(&self) -> Option<&U> {
        self.found.as_ref()
    }

    /// A check's answer; none while an install runs, which owns the update.
    fn record(&mut self, update: Option<U>) {
        if !self.installing {
            self.found = update;
        }
    }

    /// Takes the found update for one install; a second install while it runs,
    /// or an install with nothing found, is refused.
    fn begin_install(&mut self) -> Result<U, String> {
        if self.installing {
            return Err("an update is already installing".into());
        }
        let update = self.found.take().ok_or("no update to install")?;
        self.installing = true;
        Ok(update)
    }

    /// An install that failed keeps its update, so the page can try again.
    fn install_failed(&mut self, update: U) {
        self.installing = false;
        self.found = Some(update);
    }
}

#[derive(Default)]
pub struct Updates(Mutex<Pending<Update>>);

impl Updates {
    fn pending(&self) -> std::sync::MutexGuard<'_, Pending<Update>> {
        // A panic while holding it leaves nothing half-written worth refusing.
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn available(update: &Update) -> AvailableUpdate {
    AvailableUpdate {
        version: update.version.clone(),
    }
}

async fn check<R: Runtime>(app: &AppHandle<R>) -> Result<Option<AvailableUpdate>, String> {
    let found = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let answer = found.as_ref().map(available);
    app.state::<Updates>().pending().record(found);
    Ok(answer)
}

/// Looks once at launch, so Settings can show an update without asking first.
/// A failure is no news: the next `update_check` asks again.
pub fn check_at_launch<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = check(&app).await {
            if cfg!(debug_assertions) {
                eprintln!("aos-ui shell: update check at launch failed: {error}");
            }
        }
    });
}

/// `update_check()`: the newer release, or null. An update already found in
/// this run is answered without asking again.
#[tauri::command]
pub async fn update_check<R: Runtime>(
    app: AppHandle<R>,
    updates: State<'_, Updates>,
) -> Result<Option<AvailableUpdate>, String> {
    if let Some(found) = updates.pending().found() {
        return Ok(Some(available(found)));
    }
    check(&app).await
}

/// `update_install({ onEvent })`: downloads the found update, verifies it,
/// installs it over the app and restarts. Resolves only on failure.
#[tauri::command]
pub async fn update_install<R: Runtime>(
    app: AppHandle<R>,
    updates: State<'_, Updates>,
    on_event: Channel<UpdateEvent>,
) -> Result<(), String> {
    let update = updates.pending().begin_install()?;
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
        Ok(()) => app.restart(),
        Err(error) => {
            updates.pending().install_failed(update);
            Err(error.to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_serialize_as_the_contract_spells_them() {
        let cases = [
            (
                serde_json::to_value(AvailableUpdate {
                    version: "0.2.0".into(),
                })
                .unwrap(),
                serde_json::json!({ "version": "0.2.0" }),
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

    #[test]
    fn an_install_takes_the_found_update_once() {
        let mut pending = Pending::<&str>::default();
        assert!(pending.begin_install().is_err(), "nothing found yet");

        pending.record(Some("0.2.0"));
        assert_eq!(pending.begin_install(), Ok("0.2.0"));
        assert!(pending.begin_install().is_err(), "a second install while one runs");

        // A check that lands mid-install does not hand the update out again.
        pending.record(Some("0.2.0"));
        assert!(pending.begin_install().is_err());
    }

    #[test]
    fn a_failed_install_can_be_tried_again() {
        let mut pending = Pending::<&str>::default();
        pending.record(Some("0.2.0"));
        let update = pending.begin_install().unwrap();
        pending.install_failed(update);
        assert_eq!(pending.found(), Some(&"0.2.0"));
        assert_eq!(pending.begin_install(), Ok("0.2.0"));
    }
}
