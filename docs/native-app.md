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

Without a signing identity, only the app's binary carries the linker's
ad-hoc signature and the bundle is not sealed: it runs where it was built, but
a downloaded copy is refused as damaged. To hand a build to someone else, sign
the whole bundle ad-hoc, as the release does, and check it:

```sh
APPLE_SIGNING_IDENTITY=- bun run app:mac
codesign --verify --deep --strict src-tauri/target/release/bundle/macos/*.app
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

Pushing a tag `app-v<version>`, where `<version>` is `version` in
`package.json`, publishes a macOS release that installed apps update from. It
has not run yet. Each release needs a version higher than the last.

1. `release-build` builds the app with read access only and no secret,
   ad-hoc signed, under the public release identity, and packs it into
   `aos-macos-aarch64.app.tar.gz`. Install scripts do not run.
2. `release-publish` waits for a reviewer to approve the `app-release`
   environment. It never installs the project: it installs only the Tauri CLI
   at the version `bun.lock` pins and checks it against `bun.lock`'s hash. It
   signs the archive with the update key, bound to the release's version,
   writes `latest.json` pointing at this tag's download, attests the archive's
   build provenance, and publishes the GitHub release.

Before the first release:

- Generate the update key pair on your own machine, never in CI or an agent
  session: `bun tauri signer generate -w ~/.tauri/aos-updater.key`. Keep that
  file offline: GitHub cannot give a secret back, so it is the only copy. Keep
  its password apart from it.
- Put the public key (`aos-updater.key.pub`) in `plugins.updater.pubkey` in
  `src-tauri/tauri.conf.json`. It is public by design.
- Give the `app-release` environment required reviewers, limit it to `app-v*`
  tags, and give it the secrets below. Set the repository variables below;
  they are public, because every download carries them.

| Name | Where | Holds |
| --- | --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | `app-release` secret | The update key's contents |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | `app-release` secret | Its password |
| `APP_PUBLIC_NAME` | repository variable | The app's name |
| `APP_PUBLIC_IDENTIFIER` | repository variable | The app's bundle id, published with every release |

A release is ad-hoc signed and not notarized, so a first install from the
browser needs right-click, **Open**. After that, the app updates itself:
by default it installs a new release on its own and restarts into it once
nobody is using it. **Settings… → Updates** turns that off, and offers
**Update now** or **Restart now**, as does the "update the app" screen.
macOS may ask again for the microphone after an update, since an ad-hoc
signature changes with every build.

The notarized macOS build and the TestFlight upload (`release-apple`) wait for
the paid Apple Developer membership, and run only while the `APPLE_RELEASE`
repository variable is `true`. They read these from `app-release`:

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
it. The app must already have a record in App Store Connect. TestFlight
accepts each version once.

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
On the Mac that screen looks for a newer release and offers **Update now**,
or, once automatic updates have installed it, **Restart now**.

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
  six permissions and nothing else: `allow-shell-status` (read the stored
  address), `allow-forget-address` (forget it, which restarts the app),
  `allow-update-check`, `allow-update-install` and
  `allow-update-set-automatic` (below), and
  `core:event:allow-emit-to`, with which it tells `main` the chosen theme and
  language. It has no connect, socket, save, http or opener permission.
  `test/architecture/capabilities.test.ts` holds both windows to their exact
  lists.
- Links to other sites open in the system browser.
- On macOS the app updates itself (`src-tauri/src/update.rs`). The shell
  checks `latest.json` on the aos-ui GitHub releases at launch and every 6
  hours. Unless the operator turned automatic updates off (stored by the shell
  in `update-preferences.json` beside the address), it installs what it finds
  without asking, and restarts the app once no window has had focus and no
  socket frame has passed either way for 10 minutes (`activity.rs`), so it
  never restarts under a running agent, a voice call or someone typing.
  `update_check` and `update_install` take no arguments, and
  `update_set_automatic` takes only the on-or-off choice, from the settings
  window alone: the page can neither read nor set the address, the version or
  the key, and an install takes only the update the shell's own check found. The page gets none of the updater
  plugin's permissions. The shell downloads the archive and verifies it
  against the public key in `tauri.conf.json`. `requireSignedVersion` makes
  the signature carry the version, so `latest.json`, which is not signed,
  cannot pass an older release off as a newer one, and the plugin's version
  check never installs an older release.

## Where the code lives

| Path | What it holds |
| --- | --- |
| `src-tauri/src` | The shell: address rules (`connect.rs`), commands (`shell.rs`), socket, save, menu |
| `src/host` | The only UI code that knows it runs in the app, and the only importer of `@tauri-apps/*` |
| `src/host/shell-contract.ts` | The commands and shapes both sides agree on |
| `src/app/native-app.tsx` | The app's start: address screen, launch failure, links |
| `src/app/settings-window.tsx` | The macOS Settings window |
| `src/app/app-update.tsx` | The app's update state, **Update now**, **Restart now** and the automatic-updates switch (macOS) |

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
- The update key cannot be revoked. If it leaks, take the releases down and
  reinstall the app by hand everywhere, with a new key. To rotate it on
  purpose, publish one release signed with the old key that carries the new
  public key. If the key is lost, installed apps can never update again.
- Releases are for Apple silicon only.
