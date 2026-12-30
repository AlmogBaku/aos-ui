// Prevents an extra console window on Windows in release; harmless elsewhere.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "macos")]
    {
        let words: Vec<String> = std::env::args().skip(1).collect();
        if let Some(("mac", rest)) = words
            .split_first()
            .map(|(first, rest)| (first.as_str(), rest))
        {
            std::process::exit(aos_ui_lib::mac_terminal(rest));
        }
    }
    aos_ui_lib::run()
}
