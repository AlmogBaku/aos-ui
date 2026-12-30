#!/usr/bin/env bash
# Run once on the Mac after `tauri ios init` (and again after any re-init).
#
# Copies src-tauri/lproj/{en,he}.lproj (Localizable.strings for the APNs
# loc-key, InfoPlist.strings for the permission prompts) into the generated
# app folder, so they land at the root of the app bundle where iOS looks them
# up. Tauri's `bundle.resources` would put them under assets/ instead
# (tauri-cli 2.12.6, src/mobile/ios/mod.rs), and XcodeGen only runs at
# `ios init`, so the project is regenerated here to pick them up.
#
# Copies the app's icons (src-tauri/icons/ios) over the default ones that
# `tauri ios init` writes.
#
# Sets the push entitlement, aps-environment, in the generated target's
# entitlements file: `development` unless AOS_UI_APS_ENVIRONMENT names
# `production`. An App Store or TestFlight export re-signs it as
# `production` from its own profile. The app registers its device token
# under the matching APNs environment (AOS_UI_APNS_ENVIRONMENT,
# src-tauri/src/shell.rs). A device build needs a provisioning profile with
# push enabled, so a paid Apple membership (docs/native-app.md).
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
apple="$root/src-tauri/gen/apple"

if [[ ! -f "$apple/project.yml" ]]; then
  echo "No $apple/project.yml. Run 'tauri ios init' first." >&2
  exit 1
fi

shopt -s nullglob
targets=("$apple"/*_iOS)
shopt -u nullglob
if [[ ${#targets[@]} -ne 1 || ! -d "${targets[0]}" ]]; then
  echo "Expected exactly one *_iOS folder in $apple, found ${#targets[@]}." >&2
  exit 1
fi
target="${targets[0]}"

for lang in en he; do
  rm -rf "${target:?}/$lang.lproj"
  cp -R "$root/src-tauri/lproj/$lang.lproj" "$target/$lang.lproj"
done
echo "en.lproj and he.lproj copied into $target"

cp "$root"/src-tauri/icons/ios/*.png "$apple/Assets.xcassets/AppIcon.appiconset/"
echo "App icons copied into $apple/Assets.xcassets"

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "xcodegen not found on PATH; install it and run this script again." >&2
  exit 1
fi
xcodegen generate --spec "$apple/project.yml"
echo "Xcode project regenerated."

# After XcodeGen, which rewrites an entitlements file whose spec lists
# properties.
aps="${AOS_UI_APS_ENVIRONMENT:-development}"
if [[ "$aps" != development && "$aps" != production ]]; then
  echo "AOS_UI_APS_ENVIRONMENT must be development or production, not $aps." >&2
  exit 1
fi
shopt -s nullglob
entitlements=("$target"/*.entitlements)
shopt -u nullglob
if [[ ${#entitlements[@]} -ne 1 ]]; then
  echo "Expected exactly one .entitlements file in $target, found ${#entitlements[@]}." >&2
  exit 1
fi
buddy=/usr/libexec/PlistBuddy
"$buddy" -c "Delete :aps-environment" "${entitlements[0]}" >/dev/null 2>&1 || true
"$buddy" -c "Add :aps-environment string $aps" "${entitlements[0]}"
echo "aps-environment set to $aps in ${entitlements[0]}"
