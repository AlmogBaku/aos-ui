fn main() {
    // An app manifest makes Tauri check the app's own commands against the
    // capabilities too; without one, local pages may call any app command
    // (tauri-2.12.7/src/webview/mod.rs). The generated permissions are
    // `allow-<command>` with `_` turned into `-`, e.g. `allow-socket-open`.
    // The names are the contract's (`src/host/shell-contract.ts`).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "shell_status",
            "connect",
            "forget_address",
            "socket_open",
            "socket_send",
            "socket_close",
            "save_file",
            "update_check",
            "update_install",
            "update_set_automatic",
        ]),
    ))
    .expect("tauri-build failed");
}
