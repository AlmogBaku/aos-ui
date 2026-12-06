# dmgbuild settings for the release DMG (.github/workflows/app.yml).
# dmgbuild writes the window layout into the image's .DS_Store itself, so the
# build needs no Finder and no logged-in desktop.
#
#   dmgbuild -s src-tauri/dmg/settings.py -D app=<path to AOS.app> "AOS" out.dmg
#
# Run from the repository root; the background is found from there.
import os.path

_here = os.path.abspath("src-tauri/dmg")
app = defines["app"]  # noqa: F821
appname = os.path.basename(app)

format = "ULFO"
files = [app]
symlinks = {"Applications": "/Applications"}
# No hide_extensions: it sets a Finder flag on the bundle itself, which a
# strict signature check rejects. Finder hides ".app" on its own.

# The volume's own icon is the app's.
icon = os.path.join(app, "Contents", "Resources", "icon.icns")

# 660 x 420 points: background.png, with background@2x.png beside it for
# Retina. The icon centres sit in the frosted card, either side of the arrow.
background = os.path.join(_here, "background.png")
window_rect = ((200, 160), (660, 420))
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
icon_size = 112
text_size = 13
icon_locations = {
    appname: (170, 172),
    "Applications": (490, 172),
}
