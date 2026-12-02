# Native app (macOS and iOS)

AOS UI also ships as a native app built with Tauri 2. The app is a shell
(`src-tauri`) around the same bundled UI. It connects to one AOS deployment,
which the operator enters on first launch.

Status: the macOS app builds and connects to a deployment. iOS runs on the
simulator and connects, but has not run on a device. Notifications are not built yet.

## Build and run on macOS

Requirements: Xcode, Rust, Bun, and Node 26 on `PATH`.

```sh
bun install
bun run app:mac            # src-tauri/target/release/bundle/macos/
bun run tauri build --debug --bundles app   # debug build, faster
bun run app:mac:dev        # run from source
```

The app builds with a placeholder name and bundle id (`AOS Dev`,
`com.example.aosui`). To use your own, copy
`src-tauri/tauri.identity.example.json` to `src-tauri/tauri.identity.json`,
fill it in, and pass it:

```sh
bun run tauri build --bundles app --config src-tauri/tauri.identity.json
```

`tauri.identity.json`, `src-tauri/gen` and `src-tauri/target` are git-ignored.
Never commit a bundle id, team id or signing file.

## iOS

```sh
bun run app:ios:init   # generates src-tauri/gen/apple, then scripts/ios-after-init.sh
```

On the simulator (no Apple ID or signing needed):

```sh
bun run tauri ios build --debug --target aarch64-sim
xcrun simctl install booted "src-tauri/gen/apple/build/arm64-sim/AOS Dev.app"
xcrun simctl launch booted com.example.aosui
```

Xcode needs the iOS simulator component that matches its version
(`xcodebuild -downloadPlatform iOS`). Use the rustup toolchain, which has the
iOS targets, ahead of any other Rust on `PATH`. `tauri ios dev` with
`--no-dev-server` does not serve the bundled page, so build and install as
above.

On an iPhone the app runs upright only (`src-tauri/Info.ios.plist`); an iPad
keeps every orientation.

A device build needs an Apple ID signed in to Xcode and a development team in
`tauri.identity.json`. Push notifications need a paid Apple Developer
membership.

## Continuous integration

- `.github/workflows/ci.yml` runs on every pull request and every push to
  `main`. The `web` job runs `typecheck`, `lint`, `format:check`, `test`,
  `test:gate` and `build`. The `shell` job runs
  `cargo clippy --all-targets -- -D warnings` and `cargo test` in `src-tauri`
  on macOS. It does not run `cargo fmt --check`, because the crate is not
  rustfmt-clean yet.
- `.github/workflows/app.yml` builds the app on a pull request that touches
  `src-tauri`, `src/host`, `package.json`, `bun.lock`, `vite.config.ts` or the
  workflow itself, and when run by hand. It builds the macOS app with the
  placeholder identity, signed ad hoc, and the iOS app for the simulator. The
  macOS build is kept as an artifact for three days. It is not notarized and
  is for checking the build only.

### Release

The release path has not run yet. Pushing a tag `app-v<version>`, where
`<version>` is `version` in `package.json`, starts it. It waits for a
reviewer to approve the `app-release` environment. Then it builds the macOS
app, signed with a Developer ID and notarized, and the iOS app, which it
uploads to TestFlight. Both builds are kept as workflow artifacts; nothing is
published as a GitHub release. TestFlight accepts each version once, so every
release needs a new version.

Create the `app-release` environment with required reviewers, and give it:

| Name | Kind | Holds |
| --- | --- | --- |
| `APP_PRODUCT_NAME` | variable | The app's name |
| `APP_IDENTIFIER` | secret | The bundle id |
| `APPLE_TEAM_ID` | secret | The Apple developer team id |
| `APPLE_CERTIFICATE` | secret | The Developer ID Application certificate with its private key, a `.p12` in base64 |
| `APPLE_CERTIFICATE_PASSWORD` | secret | The `.p12` export password |
| `APPLE_API_ISSUER` | secret | The App Store Connect API issuer id |
| `APPLE_API_KEY` | secret | The App Store Connect API key id |
| `APPLE_API_PRIVATE_KEY` | secret | The key's `.p8` file contents |

The API key notarizes the macOS app, lets Xcode sign the iOS app, and uploads
it. The app must already have a record in App Store Connect.

## How the app connects

1. On first launch the app shows the server address screen. The operator
   enters the `https://` address they open AOS at in a browser.
2. The shell validates the address: it must be a bare origin, serve
   `/runtime-config.json` in `aos` mode, and answer `GET /api/v1/runtime`. A
   redirect to another host is refused. A `421` means the deployment does not
   accept that address as a public origin.
3. Only then does the shell store the address and grant the http plugin
   exactly that origin, for this run. If the address cannot be stored, nothing
   is granted. If the grant fails, the address stays stored, and the next
   launch checks it as in step 4.
4. Every later launch checks that the stored address is still a bare `https://`
   origin and reads the deployment's `/runtime-config.json`; it does not repeat
   the gateway read. Only once that read succeeds does the shell grant the
   origin again for the new run. If it fails, the address stays stored but
   nothing is granted, no socket opens, and the app shows why, with **Try
   again**, which runs the full check of step 2.
5. A page reload in the same run (iOS reloads the page when it ends the web
   process) loads with the last successful check, the launch's or a later
   **Try again**'s.

To change the address: **AOS → Settings…** (Cmd+,) → **Change address**. The
app forgets the address and restarts, which drops the old grant.

## MCP App views in the app

The app shows MCP App views only when the deployment lists the app's page
among the origins people open AOS UI at:

```sh
AOS_UI_PUBLIC_ORIGIN=https://agents.example,tauri://localhost
```

Deploy an AOS UI built on `@harness-gw/sdk` 0.18.0 or later first, and add
`tauri://localhost` after. An older build's sandbox page refuses that origin,
and every view fails, in the browser too. The app's page is never a sandbox
origin or a stable origin.

## When the gateway is newer than the app

The app's page ships inside the app, so a reload cannot fetch a newer one. When
the gateway speaks another hgw extension version, it refuses the connection
and the app shows "update the app" with its version, instead of the workspace.

## Security shape

- The page is served at `tauri://localhost` under a hand-written content
  security policy (`src-tauri/tauri.conf.json`).
- The page has no static http scope. `connect` grants one origin at run time.
- The page cannot open a socket itself. `socket_open` in the shell dials only
  the stored host and port, once that origin is granted in this run, and sends
  no `Origin` header. A close the peer does not answer within 5 seconds ends
  the socket with code 1006, as a browser does.
- The page has no fs, dialog, shell or process permission. Saving a file goes
  through the shell's `save_file`, which shows the system save dialog.
- Two windows hold capabilities, each for local content only: `main`, the
  workspace window (`src-tauri/capabilities/main.json`), and on macOS the
  `settings` window (`src-tauri/capabilities/settings.json`). `settings` holds
  three permissions and nothing else: `allow-shell-status` (read the stored
  address), `allow-forget-address` (forget it, which restarts the app), and
  `core:event:allow-emit-to`, with which it tells `main` the chosen theme and
  language. It has no connect, socket, save, http or opener permission.
- Links to other sites open in the system browser.

## Where the code lives

| Path | What it holds |
| --- | --- |
| `src-tauri/src` | The shell: address rules (`connect.rs`), commands (`shell.rs`), socket, save, menu |
| `src/host` | The only UI code that knows it runs in the app, and the only importer of `@tauri-apps/*` |
| `src/host/shell-contract.ts` | The commands and shapes both sides agree on |
| `src/app/native-app.tsx` | The app's start: address screen, launch failure, links |
| `src/app/settings-window.tsx` | The macOS Settings window |

`test/architecture/host-boundary.test.ts` fails if any file outside
`src/host` imports Tauri or detects the app.

## macOS window

- The workspace window has no title bar. The window buttons sit in the
  sidebar's top row, and the top band of the window drags it.
- The theme and language are in Settings, not in the sidebar.

## Known gaps

- No notifications in the app yet.
- Voice input can lose the first words when the microphone is slow to start.
- The Settings menu item and window title are English only.
