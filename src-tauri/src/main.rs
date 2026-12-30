// Prevents an extra console window on Windows in release; harmless elsewhere.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "macos")]
    {
        let words: Vec<String> = std::env::args().skip(1).collect();
        match words.split_first() {
            Some((first, rest)) if first == "mac" => {
                std::process::exit(aos_ui_lib::mac_terminal(rest))
            }
            Some((first, rest)) if first == "mac-helper" => {
                std::process::exit(aos_ui_lib::mac_helper(rest))
            }
            _ => {}
        }
    }
    aos_ui_lib::run()
}
