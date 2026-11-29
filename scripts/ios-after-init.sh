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
# No entitlement is added: the push entitlement belongs to the Notifications
# lane and needs a paid Apple membership.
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

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "xcodegen not found on PATH; install it and run this script again." >&2
  exit 1
fi
xcodegen generate --spec "$apple/project.yml"
echo "Xcode project regenerated."
