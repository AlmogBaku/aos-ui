#!/bin/sh
# Renders background.html to background.png (1x) and background@2x.png with
# headless Chrome. Run after changing background.html; commit both PNGs.
set -eu
cd "$(dirname "$0")"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
for scale in 1 2; do
  out=background.png
  [ "$scale" = 2 ] && out=background@2x.png
  "$chrome" --headless=new --disable-gpu --hide-scrollbars \
    --force-device-scale-factor="$scale" --window-size=660,420 \
    --screenshot="$PWD/$out" "file://$PWD/background.html" 2>/dev/null
done
sips -g pixelWidth -g pixelHeight background.png background@2x.png
