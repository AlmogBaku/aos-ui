// Prevents an extra console window on Windows in release; harmless elsewhere.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "macos")]
    {
        let words: Vec<String> = std::env::args().skip(1).collect();
        if let Some((first, rest)) = words.split_first() {
            if first == "mac-helper" {
                std::process::exit(aos_ui_lib::mac_helper(rest))
            }
        }
    }
    aos_ui_lib::run()
}
