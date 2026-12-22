#!/usr/bin/env bash
# Installs LyricRoom.app into ~/Applications, backed by a copy of the built
# runtime in ~/Library/Application Support/LyricRoom.
# Re-runnable: run it again after `npm run build` to update the installed copy.
# Does NOT enable the launchd auto-start agent -- see the note printed at the
# end if you want LyricRoom running before you open it.
#
# Why a copy and not a pointer back at the checkout: an app opened from
# Finder/Spotlight/the Dock is subject to macOS privacy protection (TCC), and
# an unsigned bundle is refused access to ~/Documents, ~/Desktop and
# ~/Downloads without ever being offered a prompt. A checkout in one of those
# folders -- the usual place for one -- made the app exit silently with
# "Operation not permitted". Application Support is not protected.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEST="$HOME/Applications/LyricRoom.app"
RUNTIME="$HOME/Library/Application Support/LyricRoom"

for built in apps/daemon/dist/index.js apps/renderer/dist/index.html packages/shared/dist; do
  if [ ! -e "${REPO}/${built}" ]; then
    echo "missing ${built} -- run 'npm install && npm run build' first" >&2
    exit 1
  fi
done

# Same layout as the repo, so the daemon's own relative lookups (renderer dist,
# workspace symlinks in node_modules) resolve unchanged.
mkdir -p "$RUNTIME"
rsync -a --delete \
  --include='/package.json' \
  --include='/node_modules/***' \
  --include='/apps/' \
  --include='/apps/daemon/' --include='/apps/daemon/package.json' --include='/apps/daemon/dist/***' \
  --include='/apps/renderer/' --include='/apps/renderer/package.json' --include='/apps/renderer/dist/***' \
  --include='/packages/' \
  --include='/packages/shared/' --include='/packages/shared/package.json' --include='/packages/shared/dist/***' \
  --include='/deploy/' --include='/deploy/macos/' --include='/deploy/macos/*.command' \
  --exclude='*' \
  "${REPO}/" "${RUNTIME}/"
chmod +x "${RUNTIME}/deploy/macos/open-app.command" "${RUNTIME}/deploy/macos/launch-kiosk.command"

mkdir -p "$HOME/Applications"
# Updated in place, not removed and re-copied: a Dock tile is a bookmark to the
# bundle, and deleting the bundle on every reinstall can leave a dead tile.
mkdir -p "$DEST"
rsync -a --delete "${REPO}/deploy/macos/LyricRoom.app/" "${DEST}/"
touch "$DEST"
sed -i '' "s#@REPO@#${RUNTIME}#g" "${DEST}/Contents/MacOS/LyricRoom"
chmod +x "${DEST}/Contents/MacOS/LyricRoom"

# Clear the quarantine flag so Gatekeeper doesn't block a locally-built app
# the first time it's opened (a code-signing prompt would otherwise appear
# since this bundle isn't signed/notarized).
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true

echo "installed ${DEST}"
echo "runtime   ${RUNTIME}"
echo "It's in Launchpad / Spotlight now as \"LyricRoom\" -- drag it to the Dock from there, or from Finder > Applications."
echo
echo "For it to also run as a background service (so it's already resolving lyrics"
echo "before you open the window), install the launchd agent:"
echo "  mkdir -p ~/Library/LaunchAgents"
echo "  sed \"s#REPLACE_WITH_REPO_PATH#${RUNTIME}#g\" \"${REPO}/deploy/macos/com.lyricroom.daemon.plist\" > ~/Library/LaunchAgents/com.lyricroom.daemon.plist"
echo "  launchctl load ~/Library/LaunchAgents/com.lyricroom.daemon.plist"
