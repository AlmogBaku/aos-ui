# Native app (macOS and iOS)

AOS UI also ships as a native app built with Tauri 2. The app is a shell
(`src-tauri`) around the same bundled UI. It connects to one AOS deployment,
which the operator enters on first launch.

Status: the macOS app builds and connects to a deployment. iOS runs on the
simulator and connects, but has not run on a device. Notifications through
APNs are built but have not yet been delivered to a device.

## Build and run on macOS

Requirements: Xcode, Rust, Go (the version `src-tauri/libtailscale/go.mod`
names), Bun, and Node 26 on `PATH`. The app runs on macOS 14 and iOS 17 or
later: the webview proxy the built-in Tailscale mode needs is not older.

`src-tauri/build.rs` builds the vendored libtailscale
(`src-tauri/libtailscale`, upstream `tailscale/libtailscale` at commit
`da5e102`, its Go and C sources only) as a Go C archive for the target
(`aarch64-apple-darwin`, `aarch64-apple-ios`, `aarch64-apple-ios-sim`) and
links it statically. Its Go modules come from the module cache or proxy,
checked against its `go.sum`; set `GOFLAGS=-mod=mod GOPROXY=off` to build
offline from a filled cache, and `AOS_UI_GO` to use another `go` binary.

For macOS it also downloads the pinned cua-driver release once, checks its
hash, and puts the program and its licence in `src-tauri/cua-driver`
(git-ignored), from where `tauri.macos.conf.json` bundles them.

```sh
bun install
bun run app:mac            # src-tauri/target/release/bundle/macos/
bun run app:mac:test       # debug build, faster
bun run app:mac:dev        # run from source
```

The last two are named `AOS Dev` and carry a DEV mark on their icon
(`src-tauri/tauri.dev.json`), so they are not mistaken for the installed app.
They never update themselves, since a release would replace them with it.
A test build with a bundle id of its own adds a second `--config`.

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

On an iPhone or iPad the Agents' eyes follow the way the device is tilted
(`src-tauri/src/tilt.rs`). The sensor runs only while a face that can look is on
screen, not under reduced motion, and its readings never leave the page.

The iPhone answers some touches with a small tap (Tauri's haptics plugin),
which follows the phone's own System Haptics setting. `DESIGN.md` › Motion lists
when.

On an iPhone the app runs upright only (`src-tauri/Info.ios.plist`); an iPad
keeps every orientation.

A device build needs an Apple ID signed in to Xcode and a development team in
`tauri.identity.json`. Push notifications need a paid Apple Developer
membership (see [Notifications](#notifications)).

## Notifications

The app's notifications come from the gateway through APNs; the page shows
none itself. A deployment that does not send through APNs (`GET /push`
without `apns: true`) leaves the app quiet: it asks for no device token and
registers nothing.

- **The switch.** One switch and three categories (input, failure,
  completion), the same preferences the browser keeps. Turning the switch on
  raises the OS prompt the first time. While notifications are on and the OS
  has granted them, the app asks the notifications plugin for its device
  token once per launch and registers it with the gateway
  (`PUT /push/subscriptions`, `{transport: "apns", token, environment,
  categories, locale}`). A change to a category or the language registers
  again; turning the switch off removes the device
  (`src/lib/notifications/push-subscription.ts`).
- **Refused.** When the OS has refused, the switch cannot turn it on; Settings
  offers **Open System Settings** (`notifications.openSystemSettings()` on the
  app host), which opens System Settings' Notifications pane on macOS and the
  app's own Settings page on iOS. The app notices a change made there when its
  window is focused again.
- **A tap** opens its Session the way an `aos:` link does
  (`src/host/app-links.ts`, `notificationLink`). A tap that launched the app
  is held by the plugin until the page listens.
- **Text.** The gateway sends localization keys, not words; the app's
  `src-tauri/lproj/{en,he}.lproj/Localizable.strings` hold the 35 keys
  harness-gw's `docs/protocol.md` lists, in the device's language.

### Provisioning

Push needs a paid Apple Developer membership, an App ID with the Push
Notifications capability, and the gateway's APNs key (`push.apns` in the
harness-gw configuration, or its `HARNESS_GW_*` overrides). The APNs
environment the app registers under has to be the one its `aps-environment`
entitlement names:

| Build                                          | Entitlement   | Registers as |
| ---------------------------------------------- | ------------- | ------------ |
| Debug (`tauri ios dev`, `tauri build --debug`) | `development` | `sandbox`    |
| Release, App Store / TestFlight / Developer ID | `production`  | `production` |

The shell decides from the build (`src-tauri/src/shell.rs`,
`APNS_ENVIRONMENT`); a build whose signing does not follow that rule sets
`AOS_UI_APNS_ENVIRONMENT=sandbox` or `production` when it compiles.

- **iOS.** `scripts/ios-after-init.sh` sets `aps-environment` to
  `development` (or `AOS_UI_APS_ENVIRONMENT`) in the generated target's
  entitlements file. An App Store or TestFlight export re-signs it as
  `production` from its distribution profile.
- **macOS.** `com.apple.developer.aps-environment` is a restricted
  entitlement: macOS refuses to launch an app that claims it without a
  provisioning profile, so `Entitlements.macos.plist`, which the ad-hoc
  builds use, leaves it out. A build signed with a Developer ID profile that
  has push enabled points at `Entitlements.macos.push.plist` and embeds the
  profile, through its identity config:

  ```json
  {
    "bundle": {
      "macOS": {
        "entitlements": "Entitlements.macos.push.plist",
        "files": {
          "embedded.provisionprofile": "/absolute/private/path/aos.provisionprofile"
        }
      }
    }
  }
  ```

  The profile's application and team identifiers come with it; add any
  entitlement the profile names that the plist lacks.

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
   ad-hoc signed, under the public release identity, and packs it twice:
   `aos-macos-aarch64.app.tar.gz` for the updater and `aos-macos-aarch64.dmg`
   for a first install. Install scripts do not run. The DMG's window comes
   from `src-tauri/dmg`: dmgbuild (pinned by hash in `requirements.txt`)
   lays it out from `settings.py` over `background.png`, which
   `render-background.sh` renders from `background.html`.
2. `release-publish` waits for a reviewer to approve the `app-release`
   environment. It never installs the project: it installs only the Tauri CLI
   at the version `bun.lock` pins and checks it against `bun.lock`'s hash. It
   signs the archive with the update key, bound to the release's version,
   writes `latest.json` pointing at this tag's download, attests both files'
   build provenance, and publishes the GitHub release with them.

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

| Name                                 | Where                | Holds                                             |
| ------------------------------------ | -------------------- | ------------------------------------------------- |
| `TAURI_SIGNING_PRIVATE_KEY`          | `app-release` secret | The update key's contents                         |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | `app-release` secret | Its password                                      |
| `APP_PUBLIC_NAME`                    | repository variable  | The app's name                                    |
| `APP_PUBLIC_IDENTIFIER`              | repository variable  | The app's bundle id, published with every release |

A first install opens the release's `aos-macos-aarch64.dmg` and drags AOS
to Applications. A release is ad-hoc signed and not notarized, so macOS
blocks its first open: allow it in **System Settings → Privacy & Security →
Open Anyway**, or, instead, sign it on that Mac once it is in Applications.
Until the paid Apple Developer membership brings notarized builds, every
release's notes give these commands:

```sh
xattr -dr com.apple.quarantine /Applications/AOS.app
codesign --force --deep --sign - --preserve-metadata=entitlements,requirements,flags,runtime /Applications/AOS.app
```

The second keeps the app's entitlements (the microphone) and its hardened
runtime. After that, the app updates itself:
by default it installs a new release on its own and restarts into it once
nobody is using it. **Settings… → General → Updates** turns that off, and offers
**Update now** or **Restart now**, as does the "update the app" screen.
macOS may ask again for the microphone after an update, since an ad-hoc
signature changes with every build.

The notarized macOS build and the TestFlight upload (`release-apple`) wait for
the paid Apple Developer membership, and run only while the `APPLE_RELEASE`
repository variable is `true`. They read these from `app-release`:

| Name                         | Kind     | Holds                                                                             |
| ---------------------------- | -------- | --------------------------------------------------------------------------------- |
| `APP_PRODUCT_NAME`           | variable | The app's name                                                                    |
| `APP_IDENTIFIER`             | secret   | The bundle id                                                                     |
| `APPLE_TEAM_ID`              | secret   | The Apple developer team id                                                       |
| `APPLE_CERTIFICATE`          | secret   | The Developer ID Application certificate with its private key, a `.p12` in base64 |
| `APPLE_CERTIFICATE_PASSWORD` | secret   | The `.p12` export password                                                        |
| `APPLE_API_ISSUER`           | secret   | The App Store Connect API issuer id                                               |
| `APPLE_API_KEY`              | secret   | The App Store Connect API key id                                                  |
| `APPLE_API_PRIVATE_KEY`      | secret   | The key's `.p8` file contents                                                     |

The API key notarizes the macOS app, lets Xcode sign the iOS app, and uploads
it. The app must already have a record in App Store Connect. TestFlight
accepts each version once.

## How the app connects

The app reaches a deployment one of three ways, the connection mode, which
the shell stores beside the address (`src-tauri/src/connect.rs`):

| Mode        | How                                              | Proxy |
| ----------- | ------------------------------------------------ | ----- |
| `tailscale` | The app's built-in Tailscale node (libtailscale) | Yes   |
| `device`    | The device's own Tailscale connection            | No    |
| `address`   | A plain `https://` address on the normal network | No    |

The address file always carries the mode. A file without one, as an older app
wrote, is refused, and the app shows onboarding again.

In the `tailscale` mode the shell runs a local HTTP CONNECT proxy on
`127.0.0.1` (`src-tauri/src/connect_proxy.rs`). Both webviews (`proxy_url`),
the page's http plugin (`proxy` on each request), and the shell's own
requests and socket go through it. It sends exactly the stored gateway host,
on the stored port and on the MCP App sandbox's port when the sandbox is on
that host (8443 on a tailnet deployment), over the tailnet
(`tailscale_dial`). While an address is being validated, only that address
goes over the tailnet. Every other host, such as a sandbox on another host or
a font CDN, goes over the normal network. A webview's proxy is fixed when it
is created, so the workspace window is created in code at launch: with the
proxy when the stored mode is `tailscale` or nothing is stored yet, and
without it for a stored `device` or `address` mode. Choosing `tailscale` in a
run whose window has no proxy answers `restart_required`.

For the same reason the proxy keeps its port for the life of the process.
iOS can reclaim a listening socket while the app is suspended (Apple TN2277),
so the proxy binds that same port again whenever its listener fails, waiting
from 0.1 up to 5 seconds between attempts, and every time the app returns to
the foreground (`WindowEvent::Resumed`). Connections already open are kept. A
tailnet dial, the wait for the node to run included, gives up after 30
seconds and answers `502`, so the page's own retry tries again; the shell's
own requests through the proxy (the launch read, a connect) wait out that
dial and their TLS handshake, 40 seconds, before they give up. At most 32
dials are in flight at once, since a dial libtailscale does not return from
keeps its thread.

The built-in node keeps its state (its keys) in `tailscale/` under the app
data directory, a directory only this user can enter, its files `0600`. On
first start it asks for a sign-in; the shell reports the sign-in URL, the
state, the login once signed in, and the online nodes of the tailnet,
Harness Gateways first. On macOS the sign-in page opens in the browser. On
iOS it opens in an in-app sheet (`ASWebAuthenticationSession`, through
`tailscale_sign_in_open`, which takes no address and shows only the node's
own `https` sign-in page); the sheet shares Safari's cookies, so a sign-in
the person already has there carries over, and the app closes it once the
node is past the sign-in page. Sign out logs the node out through its local API
(as `tailscale logout` does), which expires its key at the coordination
server, then stops it and deletes its state; the stored address stays. The
logout is waited for about 5 seconds, so a sign-out without a network still
completes on the device. Logging out does not delete the device from the
tailnet: it stays in the admin console's Machines list, logged out, until a
tailnet admin removes it.

When the node is signed out from elsewhere (an admin removes the device in
the admin console, or its key expires), it falls to `needs_login` and the
proxy refuses every tailnet dial. tsnet asks for a sign-in URL only when it
starts, so once per such episode the shell's status read asks the node's
local API for one (`POST /localapi/v0/login-interactive`, as `tailscale
login` does). A launch or connect that fails for this reason reports
`tailscale_sign_in` instead of `unreachable`, and the app shows **Sign in to
Tailscale again**: the sign-in button (or the approval wait), then, once the
node runs, it connects the stored address again, with no change of address.
While the workspace is open in this mode the app reads the node's state every
15 seconds (the shell status, which asks no server) and shows the same
screen over the window, reloading the page once signed in. In any mode, after
60 seconds of reconnecting the workspace notice says the app still cannot
reach the server and offers **Server settings** (the macOS Settings window's
Server tab, or the iOS Settings).

The node's name on the tailnet is the device name the person set, made into
one DNS label by the gateway's rule with `-aos-app` at the end: apostrophes
dropped, first label, lowercased, every character outside `[a-z0-9-]` a `-`,
cut to fit 63 characters, no `-` at either end. On macOS that name is the
Computer Name (System Settings › General › About), so `Dana’s MacBook Pro`
becomes `danas-macbook-pro-aos-app`; when it is empty or leaves nothing, the
host name is used, then `aos-app`. On iOS it is `UIDevice.name`, which gives
the person's device name only with Apple's
`com.apple.developer.device-information.user-assigned-device-name`
entitlement, requested from Apple; until the app has it, iOS answers the model
name and an iPhone is `iphone-aos-app`. **Device name
on Tailscale** in Settings → **Server**, shown only in the `tailscale` mode,
sets another name: one DNS label (1 to 63 of `a-z`, `0-9` and `-`, no `-` at
either end); empty, or **Use default**, returns to the default. The shell
stores it with the app's other preferences (`tailscale-preferences.json` in
the app config directory, `0600`), names the node with it at every start,
and renames a running node at once through its local API (`PATCH
/localapi/v0/prefs` with `Hostname`, as `tailscale set --hostname` does),
which reports it to the coordination server; it never signs the node out to
rename it. When the running node cannot take the name, Settings says it
applies after the app restarts. A name a tailnet admin set in the admin
console is kept by Tailscale over the device's own.

The app finds gateways by asking each device; a gateway's node needs no tag.
For every online node the shell sends `GET https://<node's MagicDNS
name>/api/v1/healthz`, all at once, each with about 2 seconds to answer
(`src-tauri/src/tailscale.rs`, `find_gateways`). A node that answers `200`
with a JSON object whose `service` is `harness-gw` is a gateway; one that
refuses, times out, has no HTTPS certificate, or answers anything else is an
ordinary device and is listed under the other devices. Through the built-in
node the probe uses the shell's own client and the node's tailnet dial,
through a second local proxy that sends only the nodes being probed, on port
443, and only while the probe runs, and refuses every other host; the
workspace proxy's policy is unchanged. Through the device's own connection
the probe goes over the system network, which the Tailscale app routes. The
list shows its loading state while the probe runs, and refresh asks every
node again.

The device has its own Tailscale connection when one of its addresses is in
`100.64.0.0/10` or `fd7a:115c:a1e0::/48`. On macOS the shell lists that
tailnet's online nodes through the Tailscale app's local API, found the way
the `tailscale` command finds it, and probes them as above; on iOS the person
types the server's name.

1. On first launch the app shows onboarding. On iOS it offers the built-in
   Tailscale sign-in or a typed address; a typed `.ts.net` name uses the
   `device` mode when the device is on a tailnet. In the `address` mode the
   operator enters the `https://` address they open AOS at in a browser.
2. The shell validates the address: it must be a bare origin, serve
   `/runtime-config.json` in `aos` mode, and answer `GET /api/v1/runtime`. A
   redirect to another host is refused. A `421` means the deployment does not
   accept that address as a public origin. On a tailnet path the gateway reads
   the Tailscale identity: `401` (`no_identity`) means none reached it, and
   `403` (`not_operator`) that the login is not an operator.
3. Only then does the shell store the address and its mode and grant the http
   plugin exactly that origin, for this run. If the address cannot be stored,
   nothing is granted. If the grant fails, the address stays stored, and the
   next launch checks it as in step 4.
4. Every later launch checks that the stored address is still a bare `https://`
   origin with a mode, starts the built-in node in the `tailscale` mode, and
   reads the deployment's `/runtime-config.json`; it does not repeat the
   gateway read. Only once that read succeeds does the shell grant the origin
   again for the new run. If it fails, the address stays stored but nothing is
   granted, no socket opens, and the app shows why, with **Try again**, which
   runs the full check of step 2 in the stored mode.
5. A page reload in the same run (iOS reloads the page when it ends the web
   process) loads with the last successful check, the launch's or a later
   **Try again**'s.

To change the address: **AOS → Settings…** (Cmd+,) → **Server** →
**Change address**; on iOS, **Settings** (the gear) on the first screen. The
shell forgets the address and ends its grant in the same run: it adds a
runtime capability that denies the old origin to every window it was granted
to (Tauri can add a capability but not remove one, and the http plugin
refuses any URL a deny entry matches, whatever allows it), ends the page's
open requests and every shell socket, and stores nothing, so no socket opens
until a new address connects with its own grant. On iOS the page then
reloads into onboarding, with no restart. The Mac also restarts, as before,
which drops every runtime capability. Through the built-in Tailscale node,
**Sign out of Tailscale** there also signs the node out first. Each asks
once more before it acts.

The forgotten address cannot be connected to again in the same run, since
its deny stays until the app restarts: on iOS, entering it again answers
`restart_required`, as does choosing `tailscale` when the window opened
without the proxy (the forgotten address was in the `device` or `address`
mode). Close and reopen the app for either.

**Change address** on the launch failure screen (or **Use a different
server** when the built-in node needs sign-in again at launch) differs on
iOS: the failed read granted nothing, so the app goes to onboarding without
forgetting, and the next connect replaces the stored address, the same one
included. Only a refusal a restart alone lifts (choosing `tailscale` in a
window opened without the proxy) forgets it then, so the reopened app asks
for an address. On the Mac it forgets and restarts, as from Settings.

## Settings

On macOS, **Settings…** opens a window with five toolbar tabs: **General**
(appearance, language, **Updates**, and the app's version), **Server** (the
deployment, how the app reaches it, **Device name on Tailscale**,
**Change address**, **Sign out of Tailscale**), **Agents** (which Agents show in the workspace and which may
notify), **Computer use** (see below), and **Notifications** (this Mac's switch, what AOS notifies about,
and **Open System Settings** while the OS blocks it). The Agents tab opens the
window's own connection to the gateway the first time it is shown, built as
the workspace's is, and closes it with the window. Notification changes are
announced to the workspace window, which holds the device's APNs
registration. The Server tab also shows **Gateway on Tailscale**, the
gateway's own node as the gateway reports it: on your tailnet at its address,
starting, **Waiting for sign-in** with **Sign in to Tailscale**, not on a
tailnet, or failed and why. While that node waits for a sign-in, the
workspace shows the same notice a browser does, **Add this workspace to
your tailnet**; in the app, **Sign in to Tailscale** opens the sign-in link in
the system browser. See
[Approve the gateway's Tailscale node](deployment.md#approve-the-gateways-tailscale-node).
On iOS, Settings is a destination of the navigator. **Server**,
**Notifications**, and **Agents** (Manage Agents, with a menu on each row) each open a page of their own,
and appearance and language are chosen in place. There is no Updates, since the
App Store updates the app.

### The iPhone's glass

The phone's floating buttons are glass. By default the page draws it. A build
with `--features system-glass` has iOS draw its own, through a private WebKit
preference (`use_system_glass` in `src-tauri/src/ios.rs`). App Review can refuse
a private preference, so leave the feature off for TestFlight and the App Store.

## Computer use

An agent can use the apps on this Mac, once you allow it. The app carries
[cua-driver](https://github.com/trycua/cua), serves its tools over MCP and puts
your permission in front of them (`src-tauri/src/mac_access.rs`). There is
nothing else to install.

1. On first launch, once a server is connected, choose **Set up** under **Let
   agents use this Mac?**. Later, turn on **Let agents ask to use this Mac** in
   Settings, **Computer use**. The Mac needs its own Tailscale app; the built-in
   node does not serve this.
2. Press **Allow** beside **Control your apps** (macOS calls it Accessibility,
   or Device Control and Data Access from macOS 27), then beside **See your
   screen** (Screen Recording), and turn on AOS where macOS asks. A card over System
   Settings (`src-tauri/src/mac_guide.rs`) points at its switch, or, when AOS is
   not in the list, shows how to drag its icon in. The row shows **Allowed**
   once macOS does.
   At an agent's first picture, and again about every 30 days, macOS also asks
   whether AOS may capture the screen directly; allow that too.
3. In Settings, **Computer use**, choose an agent beside **Connect an agent** and
   press **Connect**. AOS opens a chat that asks the agent to add this Mac to
   its MCP servers. Its row shows **Connected** once it has.

The agent then has this Mac in every session, wherever you start it. Ask it to
use your Mac.

- **Connecting.** The chat names no harness: it gives the MCP address (by this
  Mac's Tailscale name, or its IP address while Tailscale gives no name), the
  tool timeout (120 seconds, since a call waits up to 110 for your answer) and a
  code. The agent sends the code to `/connect` and gets its key, which it sends
  as `Authorization: Bearer`. The code works once, within 10 minutes, and 20
  wrong codes end it. The key
  works only from the machine that asked, so an agent whose MCP servers run
  elsewhere has to ask from there. This Mac keeps only a hash of it
  (`src-tauri/src/mac_agents.rs`). Any program that can read the agent's own
  secrets can read the key.
- **The view without a key.** A gateway fetches the live view itself and has no
  agent's key, so a caller without one gets the empty page and the view's tool
  list, and nothing else. Pictures and **Stop** also need the random secret that
  `show_screen` puts in the chat, and only the newest one works.
- **Connected agents.** Settings lists each with its machine and when it last
  used this Mac. An agent that got its key and never came
  back with it shows **Not connected yet** and **Fix**. **Fix**, and choosing a
  connected agent beside **Connect an agent**, send the same request with a new
  code, and the agent repairs its entry; the new key replaces the old one. **Disconnect** asks once more, then cancels its key and ends what it is doing; the
  others go on. AOS then opens a chat that asks the agent to remove this Mac from its setup; the key is dead whether or not it does.
- **Permission.** The first call opens a dialog on the Mac that names the agent
  and waits 110 seconds. No answer allows nothing, and the next call asks again.
  One yes is for one agent, in all its sessions. It ends after
  15 minutes without an action, and at the latest at the **Time limit for one
  permission** in Settings: 1, 2, 4 (the default) or 8 hours, however busy the
  agent is. Watching is not an action. A shorter limit applies at once, a longer
  one from your next yes.
- **iPhone.** **Pair** in Settings shows a QR code that the iPhone's Camera
  opens AOS with. It works once, within 10 minutes (Settings makes a new one
  while it shows it), and not while an agent may
  use this Mac, so an agent cannot pair itself. A paired iPhone talks to this
  Mac directly over Tailscale, never through the gateway. It signs each yes with
  a key that stays in its Secure Enclave, for that one question, agent and time
  limit (`src-tauri/src/mac_phones.rs`). While this Mac is locked, a yes is
  refused. The iPhone shows the question while AOS is open on it, and asks for
  Face ID (or the passcode) before it signs (`src-tauri/src/approvals.rs`).
  **Remove**, in Settings on either device, ends it. When nobody answers at the
  Mac within 10 seconds, it asks the gateway to alert your iPhones (`POST
  /api/v1/push/mac-question`), if one is paired and this Mac is unlocked. That
  needs push ([Notifications](#notifications)) with input requests on; without
  it the question shows only while AOS is open. The alert carries both names and
  no way to answer: a tap opens AOS, which asks the Mac itself.
- **Watching.** The agent's `show_screen` opens a view in the chat with a live
  picture of the window it works in, covered or not, and **Stop**. The view
  only shows; to take over, stop the agent and use the app.
- **macOS permissions.** They are AOS's own: the app runs the cua-driver inside
  its bundle as `mcp --direct`, which works with the app's permissions and opens
  no socket. `Info.macos.plist` keeps it out of the Dock. A separately installed CuaDriver is not used or changed. macOS ties
  a permission to the app's signature, so an update of an ad-hoc signed release
  can lose both; the rows then offer **Allow** again, which clears the old
  answer first. Until both are given an agent is told to ask you to finish
  Settings, and no question appears.
- **Off.** The switch ends every running permission and every unused code, and
  this Mac stops answering agents. Those that connected stay in the list, and
  can ask again once it is on. **Disconnect** cancels a key.
- **Limits.** While it is allowed, the agent can use any app, with your logins.
  It is told to ask before it sends, buys or deletes, but nothing enforces
  that. AOS must be open and the Mac awake and unlocked.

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
- The page has no static http scope. `connect` grants one origin at run time,
  and forgetting the address denies it again for the rest of the run
  (`shell.rs`, `http_revoke`).
- The page cannot open a socket itself. `socket_open` in the shell dials only
  the stored host and port, once that origin is granted in this run, and sends
  no `Origin` header. A close the peer does not answer within 5 seconds ends
  the socket with code 1006, as a browser does.
- The page has no fs, dialog, shell or process permission. Saving a file goes
  through the shell's `save_file`, which shows the system save dialog.
- Of the notifications plugin, `main` may only read and ask for the OS
  permission, get the APNs device token, and listen for taps; it cannot show,
  schedule or cancel a notification. The opener opens `https:` links and the
  OS's notification settings, nothing else.
- Two windows hold capabilities, each for local content only: `main`, the
  workspace window (`src-tauri/capabilities/main.json`), and on macOS the
  `settings` window (`src-tauri/capabilities/settings.json`). `settings`
  holds `allow-shell-status` (read the stored address and Tailscale login),
  `allow-forget-address` (forget it, which restarts the app),
  `allow-tailscale-sign-out`, `allow-tailscale-node-name` and
  `allow-tailscale-set-node-name` (the node's name on the tailnet),
  `allow-socket-open`, `allow-socket-send` and
  `allow-socket-close` (its own connection, which `socket_open` dials only to
  the stored host and port), `allow-update-check`, `allow-update-install` and
  `allow-update-set-automatic` (below), `allow-mac-access-status`,
  `allow-mac-access-set`, `allow-mac-access-set-hours`, `allow-mac-access-permit`,
  `allow-mac-access-invite` and `allow-mac-access-disconnect`
  (**Computer use**: the switch, the time limit, having macOS ask for one of two
  permissions, with the guide over System Settings, a one-time code for one
  agent, and cancelling an agent's key; none of them allows a request), `allow-settings-close` (it closes
  itself on Esc), `core:event:allow-emit-to`, with which it tells `main` the
  chosen theme, language and notification preferences, and the chat to open so
  an agent connects, `core:event:allow-listen` and `core:event:allow-unlisten`, with which it
  hears the tab `main` asked for, the notifications plugin's permission read
  and request, and the opener for the OS's notification settings URL alone.
  `main` holds `allow-settings-open`: Manage agents opens the settings window
  at its Agents tab through `settings_open`, which takes only a tab name the
  shell checks against the window's four tabs. `main` also holds three
  `allow-mac-access-*` permissions, for onboarding: the shell refuses them to
  `main` once it has opened a socket (`mac_access_app.rs`), and never tells it
  which agents are connected. The settings window has no connect,
  save, deep-link or APNs-token permission and no static http scope: when
  `connect` or the launch grants the stored origin to `main`, the shell
  (`shell.rs`, `settings_window_grant`) adds a second runtime capability that
  grants that origin alone to the `settings` window alone.
  `test/architecture/capabilities.test.ts` holds both windows to their exact
  lists, and `cargo test` holds the runtime grant to its origin and window
  and drives the http plugin to show that a forget's deny ends the grant
  while a new origin's grant still works.
- A socket belongs to the window that opened it: `socket_send` and
  `socket_close` refuse an id another window opened.
- Links to other sites open in the system browser.
- The built-in node runs only through `tailscale_start`, `tailscale_status`,
  `tailscale_device_servers`, `tailscale_sign_out` and
  `tailscale_node_name`, which take no arguments, and
  `tailscale_set_node_name`, which takes only the name, a DNS label the shell
  checks. The page sees the node's state, login and server list, never
  its keys or its LocalAPI credential.
- The local HTTP CONNECT proxy listens on `127.0.0.1` only and takes no
  credential. Any process on the device can use it, and through it reach the
  stored gateway host as this device's Tailscale identity, which the gateway
  maps to the signed-in operator. This is an accepted risk on a personal
  device: a process that runs as the person can already read the app's state.
  The proxy sends nothing but the stored gateway host and sandbox port over
  the tailnet, so it does not open the rest of the tailnet.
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

| Path                                             | What it holds                                                                                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src-tauri/src`                                  | The shell: address rules and modes (`connect.rs`), commands (`shell.rs`), the local CONNECT proxy (`connect_proxy.rs`), the built-in Tailscale node and detection (`tailscale.rs`), socket, save, menu |
| `src-tauri/libtailscale`                         | The vendored libtailscale sources `build.rs` builds                                                                                                                                                    |
| `src/host`                                       | The only UI code that knows it runs in the app, and the only importer of `@tauri-apps/*`                                                                                                               |
| `src/host/shell-contract.ts`                     | The commands and shapes both sides agree on                                                                                                                                                            |
| `src/app/native-app.tsx`                         | The app's start: address screen, launch failure, links                                                                                                                                                 |
| `src/app/settings-window.tsx`                    | The macOS Settings window and its tabs                                                                                                                                                                 |
| `src/app/app-settings.tsx`                       | The iOS Settings, a navigator destination                                                                                                                                                              |
| `src/app/app-notification-settings.tsx`          | The Notifications rows both share                                                                                                                                                                      |
| `src/runtime-adapters/aos/settings-workspace.ts` | The settings window's own gateway connection                                                                                                                                                           |
| `src/app/app-update.tsx`                         | The app's update state, **Update now**, **Restart now** and the automatic-updates switch (macOS)                                                                                                       |

`test/architecture/host-boundary.test.ts` fails if any file outside
`src/host` imports Tauri or detects the app.

## macOS window

- The settings window has no title bar either: the page draws the tab's name and
  the tabs up to the top edge, and that band drags the window. The theme chosen
  in Settings also sets the app's native theme, for menus and window buttons.
- The workspace window has no title bar. The window buttons sit in the
  sidebar's top row, and the top band of the window drags it.
- The theme and language are in Settings, not in the sidebar.
- The settings window's connection and its notification announcement have
  not yet run on a Mac.

## Known gaps

- An agent using this Mac was tried on macOS 27.2 with cua-driver 0.88.2, in
  Notes and Chrome 159, and showed these limits:
  - A Chrome window on another desktop, full screen included, takes text and
    clicks but is not redrawn, so the live picture and the agent's own
    screenshots stay old until it is visible. A Chrome window covered on the
    current desktop is shown as it is.
  - Menus do not open in the background; the agent has to use a button or a
    key.
  - On a busy Mac the driver can list only part of an app's controls, and can
    report that typed text arrived incompletely when all of it did. It says so
    each time, and the agent has to look again.
- Dragging the app's icon into System Settings, and the onboarding step for
  agents on this Mac, have not yet been used on a Mac that had not allowed AOS.
- No APNs notification has yet reached a device, so registration, the
  localized text and a tap from a closed app are unverified there. The macOS
  build with push and its provisioning profile has not been made.
- The built-in Tailscale node, the webview proxy, the macOS read of the
  Tailscale app's local API, and an iOS build that links the libtailscale
  archive (with the CoreFoundation, Security and `libresolv` libraries it
  needs) have not yet run on a device.
- Voice input can lose the first words when the microphone is slow to start.
- The Settings menu item and window title are English only.
- The update key cannot be revoked. If it leaks, take the releases down and
  reinstall the app by hand everywhere, with a new key. To rotate it on
  purpose, publish one release signed with the old key that carries the new
  public key. If the key is lost, installed apps can never update again.
- Releases are for Apple silicon only.
