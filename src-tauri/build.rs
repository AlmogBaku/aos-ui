use std::{env, fs, path::PathBuf, process::Command};

/// The vendored libtailscale (`libtailscale/`): upstream
/// github.com/tailscale/libtailscale at this commit, its Go and C sources and
/// `go.mod`/`go.sum` only. Its Go modules come from the Go module cache or
/// proxy, checked against `go.sum`.
const LIBTAILSCALE_COMMIT: &str = "da5e102031f151a30e3534766ac23a903cc6f79d";

/// github.com/trycua/cua, MIT. The hash is the release archive's own.
const CUA_DRIVER_VERSION: &str = "0.88.2";
const CUA_DRIVER_SHA256: &str = "50b4fda80fc4195ecb3ed1b58d29d737edee61519d67956c51f75bf1da91c7ff";

/// The oldest OS releases the app runs on: the webview proxy
/// (`WKWebsiteDataStore.proxyConfigurations`) needs macOS 14 and iOS 17.
/// `tauri.conf.json` and `.cargo/config.toml` say the same.
const MACOS_MIN: &str = "14.0";
const IOS_MIN: &str = "17.0";

fn main() {
    build_libtailscale();
    fetch_cua_driver();

    // The APNs environment the page registers its device token under
    // (`shell.rs`, `APNS_ENVIRONMENT`); it has to match the build's
    // `aps-environment` entitlement.
    println!("cargo:rerun-if-env-changed=AOS_UI_APNS_ENVIRONMENT");
    if let Ok(environment) = env::var("AOS_UI_APNS_ENVIRONMENT") {
        assert!(
            matches!(environment.as_str(), "sandbox" | "production"),
            "AOS_UI_APNS_ENVIRONMENT must be sandbox or production"
        );
    }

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
            "mac_access_status",
            "mac_access_set",
            "mac_access_set_hours",
            "mac_access_permit",
            "mac_access_invite",
            "mac_access_disconnect",
            "mac_access_pair",
            "mac_access_unpair",
            "approvals_macs",
            "approvals_pair",
            "approvals_remove",
            "approvals_questions",
            "approvals_answer",
            "tilt_start",
            "tilt_stop",
            "tailscale_start",
            "tailscale_status",
            "tailscale_device_servers",
            "tailscale_sign_out",
            "tailscale_sign_in_open",
            "tailscale_sign_in_close",
            "tailscale_node_name",
            "tailscale_set_node_name",
            "settings_open",
            "settings_close",
        ]),
    ))
    .expect("tauri-build failed");
}

/// Puts `cua-driver`, which works in the Mac's apps for an agent
/// (`src/mac_access.rs`), where `tauri.macos.conf.json` bundles it from, with
/// its licence. It is the upstream release, checked against its hash.
fn fetch_cua_driver() {
    let folder = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"))
        .join("cua-driver");
    println!("cargo:rerun-if-changed={}", folder.display());
    if env::var("TARGET").as_deref() != Ok("aarch64-apple-darwin") {
        return;
    }
    let driver = folder.join("cua-driver-aarch64-apple-darwin");
    let version = folder.join("version");
    if driver.is_file() && fs::read_to_string(&version).is_ok_and(|v| v == CUA_DRIVER_SHA256) {
        return;
    }
    fs::create_dir_all(&folder).expect("cua-driver: create its folder");
    let name = format!("cua-driver-rs-{CUA_DRIVER_VERSION}-darwin-arm64-cli");
    let archive = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR")).join("cua-driver.tar.gz");
    run(Command::new("curl")
        .args(["-fsSL", "--proto", "=https", "--retry", "3", "-o"])
        .arg(&archive)
        .arg(format!("https://github.com/trycua/cua/releases/download/cua-driver-rs-v{CUA_DRIVER_VERSION}/{name}.tar.gz")));
    let sum = Command::new("shasum")
        .args(["-a", "256"])
        .arg(&archive)
        .output()
        .expect("cua-driver: run shasum");
    assert!(
        sum.stdout.starts_with(CUA_DRIVER_SHA256.as_bytes()),
        "cua-driver {CUA_DRIVER_VERSION}: the download does not match its hash"
    );
    let unpacked = archive.with_file_name("cua-driver");
    fs::create_dir_all(&unpacked).expect("cua-driver: create a folder");
    run(Command::new("tar")
        .args(["-xzf"])
        .arg(&archive)
        .args(["--strip-components", "1", "-C"])
        .arg(&unpacked));
    fs::copy(
        unpacked.join("CuaDriver.app/Contents/MacOS/cua-driver"),
        &driver,
    )
    .expect("cua-driver: copy the program");
    let licence = ["LICENSE", "THIRD_PARTY_NOTICES.md"]
        .map(|file| fs::read_to_string(unpacked.join(file)).expect("cua-driver: read its licence"));
    fs::write(folder.join("LICENSE.txt"), licence.join("\n"))
        .expect("cua-driver: write its licence");
    fs::write(version, CUA_DRIVER_SHA256).expect("cua-driver: note its version");
}

fn run(command: &mut Command) {
    let status = command
        .status()
        .unwrap_or_else(|e| panic!("cua-driver: {command:?}: {e}"));
    assert!(status.success(), "cua-driver: {command:?} failed");
}

/// Builds libtailscale as a Go C archive for the Rust target and links it
/// statically. Needs Go (the version `libtailscale/go.mod` names) and, for
/// iOS, Xcode's iOS SDKs.
fn build_libtailscale() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let source = manifest.join("libtailscale");
    for file in [
        "tailscale.go",
        "tailscale.c",
        "tailscale.h",
        "fd_other.go",
        "go.mod",
        "go.sum",
    ] {
        println!("cargo:rerun-if-changed={}", source.join(file).display());
    }
    for variable in [
        "GOFLAGS",
        "GOPROXY",
        "GOTOOLCHAIN",
        "GOMODCACHE",
        "AOS_UI_GO",
    ] {
        println!("cargo:rerun-if-env-changed={variable}");
    }

    let target = env::var("TARGET").expect("TARGET");
    let (goos, sdk, clang_target, deployment) = match target.as_str() {
        "aarch64-apple-darwin" => (
            "darwin",
            "macosx",
            format!("arm64-apple-macos{MACOS_MIN}"),
            ("MACOSX_DEPLOYMENT_TARGET", MACOS_MIN),
        ),
        "aarch64-apple-ios" => (
            "ios",
            "iphoneos",
            format!("arm64-apple-ios{IOS_MIN}"),
            ("IPHONEOS_DEPLOYMENT_TARGET", IOS_MIN),
        ),
        "aarch64-apple-ios-sim" => (
            "ios",
            "iphonesimulator",
            format!("arm64-apple-ios{IOS_MIN}-simulator"),
            ("IPHONEOS_DEPLOYMENT_TARGET", IOS_MIN),
        ),
        other => panic!("libtailscale: no build for target {other} (the app ships for Apple silicon Macs and iOS only)"),
    };

    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let sdk_path = xcrun(&["--sdk", sdk, "--show-sdk-path"]);
    let clang = xcrun(&["--sdk", sdk, "--find", "clang"]);
    let flags = format!("-target {clang_target} -isysroot {sdk_path}");
    let go = env::var("AOS_UI_GO").unwrap_or_else(|_| "go".into());
    let status = Command::new(&go)
        .current_dir(&source)
        .args([
            "build",
            "-trimpath",
            "-buildmode=c-archive",
            "-ldflags=-s -w",
            "-o",
        ])
        .arg(out.join("libtailscale.a"))
        .arg(".")
        .env("CGO_ENABLED", "1")
        .env("GOOS", goos)
        .env("GOARCH", "arm64")
        .env("CC", &clang)
        .env("CGO_CFLAGS", &flags)
        .env("CGO_LDFLAGS", &flags)
        .env(deployment.0, deployment.1)
        .status()
        .unwrap_or_else(|e| {
            panic!("libtailscale: could not run {go:?} (Go is needed to build the app): {e}")
        });
    assert!(
        status.success(),
        "libtailscale {LIBTAILSCALE_COMMIT}: go build failed for {target}"
    );

    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=tailscale");
    // What a Go C archive on Apple platforms links against (cgo's net and
    // crypto/x509 packages).
    for framework in ["CoreFoundation", "Security"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
    println!("cargo:rustc-link-lib=resolv");
}

fn xcrun(args: &[&str]) -> String {
    let output = Command::new("xcrun")
        .args(args)
        .output()
        .unwrap_or_else(|e| panic!("libtailscale: xcrun {args:?}: {e}"));
    assert!(
        output.status.success(),
        "libtailscale: xcrun {args:?} failed"
    );
    String::from_utf8(output.stdout)
        .expect("xcrun output")
        .trim()
        .to_owned()
}
