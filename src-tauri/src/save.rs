//! `save_file`: the page sends a file's bytes as the raw IPC body and its
//! suggested name in the `file-name` header; the shell shows the system save
//! dialog and writes the bytes itself. The page gets no dialog or fs
//! permission, so it has no write primitive and no read primitive.
//!
//! Ported from the probe's `save_native` (15c, passed on the Mac): the dialog
//! is `tauri-plugin-dialog` `FileDialogBuilder::blocking_save_file`; the write
//! goes through the fs plugin's Rust `Fs::open`, which on iOS starts the
//! security-scoped access the export picker's `file://` URL needs
//! (tauri-plugin-fs-2.7.1/src/ios.rs).

use std::io::Write;

use percent_encoding::percent_decode_str;
use tauri::{ipc::InvokeBody, AppHandle, Runtime};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_fs::{FsExt, OpenOptions};

/// Largest body accepted; the bytes are already in memory when this runs.
pub const MAX_SAVE_BYTES: usize = 256 * 1024 * 1024;
const MAX_NAME_CHARS: usize = 120;
const FALLBACK_NAME: &str = "download";

/// The suggested name from the `file-name` header. The header may be
/// percent-encoded (`encodeURIComponent`), since a header value cannot carry
/// non-ASCII text; a value that does not decode to UTF-8 is used as sent.
/// Path separators, control and bidi characters become `_`; leading dots and
/// spaces are dropped; the name is cut to 120 characters.
pub fn suggested_name(header: Option<&str>) -> String {
    let raw = header.unwrap_or_default();
    let decoded = percent_decode_str(raw)
        .decode_utf8()
        .map(|s| s.into_owned())
        .unwrap_or_else(|_| raw.to_string());
    let cleaned: String = decoded
        .chars()
        .map(|c| {
            let bidi = matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}');
            if c.is_control() || bidi || matches!(c, '/' | '\\' | ':' | '\0') {
                '_'
            } else {
                c
            }
        })
        .take(MAX_NAME_CHARS)
        .collect();
    let trimmed = cleaned.trim_start_matches(['.', ' ']).trim_end();
    if trimmed.is_empty() {
        FALLBACK_NAME.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Resolves with true when saved and false when the operator cancelled.
#[tauri::command]
pub async fn save_file<R: Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    let name = suggested_name(
        request
            .headers()
            .get("file-name")
            .and_then(|v| v.to_str().ok()),
    );
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("save_file expects the file's bytes as the raw body".into());
    };
    if bytes.len() > MAX_SAVE_BYTES {
        return Err(format!("file larger than {MAX_SAVE_BYTES} bytes"));
    }

    // Blocks this worker thread until the operator answers; never the main thread.
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name(&name)
        .blocking_save_file()
    else {
        return Ok(false);
    };

    let fs = app.fs();
    let mut options = OpenOptions::new();
    options.read(false).write(true).create(true).truncate(true);
    let written = fs
        .open(path.clone(), options)
        .map_err(|e| format!("open for writing failed: {e}"))
        .and_then(|mut file| {
            file.write_all(bytes)
                .and_then(|_| file.flush())
                .map_err(|e| format!("write failed: {e}"))?;
            let _ = file.sync_all();
            Ok(())
        });
    #[cfg(target_os = "ios")]
    let _ = fs.stop_accessing_security_scoped_resource(path);
    written.map(|()| true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_kept_readable_and_confined() {
        for (header, expected) in [
            (Some("report.pdf"), "report.pdf"),
            (Some("my%20notes.md"), "my notes.md"),
            (Some("%D7%A9%D7%9C%D7%95%D7%9D.txt"), "שלום.txt"),
            (Some("../../etc/passwd"), "_.._etc_passwd"),
            (Some("a\\b:c"), "a_b_c"),
            (Some("..hidden"), "hidden"),
            (Some("%2e%2e%2fx"), "_x"),
            (Some("a%E2%80%AEtxt.exe"), "a_txt.exe"),
            (Some("line%0Abreak"), "line_break"),
            (Some("%ff%fe.bin"), "%ff%fe.bin"),
            (Some(""), "download"),
            (Some("..."), "download"),
            (None, "download"),
        ] {
            assert_eq!(suggested_name(header), expected, "{header:?}");
        }
        assert_eq!(
            suggested_name(Some(&"x".repeat(500))).chars().count(),
            MAX_NAME_CHARS
        );
    }
}
