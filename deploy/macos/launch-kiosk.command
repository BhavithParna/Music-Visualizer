#!/usr/bin/env bash
# macOS display launcher. `caffeinate -d` is the equivalent of the GNOME idle
# inhibit, and only makes sense for the always-on kiosk case.
#
# --windowed opens a normal window instead of taking over the screen, which is
# what you want while developing, when the display is also your work machine,
# or when launching LyricRoom as a regular app (see open-app.command).
set -euo pipefail

WINDOWED=0
if [ "${1:-}" = "--windowed" ]; then WINDOWED=1; fi

PORT="${LYRICROOM_PORT:-8321}"
URL="http://localhost:${PORT}/"
PROFILE="$HOME/Library/Caches/lyricroom-chrome"

for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null "http://localhost:${PORT}/api/state"; then break; fi
  sleep 1
done

CHROME=""
for candidate in \
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  "/Applications/Chromium.app/Contents/MacOS/Chromium" \
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"; do
  if [ -x "$candidate" ]; then CHROME="$candidate"; break; fi
done
if [ -z "$CHROME" ]; then
  echo "No Chromium-family browser found in /Applications." >&2
  exit 1
fi

MODE=(--kiosk)
RUNNER=(caffeinate -d)
if [ "$WINDOWED" = "1" ]; then
  MODE=(--window-size=1600,1000 --window-position=80,60)
  RUNNER=()
fi

# In a window, closing the window must quit the app. A Chromium app-mode process
# on macOS stays alive with no windows, and because this script exec's into it,
# LaunchServices still counts LyricRoom as running: clicking the icon again then
# only "activates" a process with nothing to show, and the app looks like it will
# not open. So leave a watcher behind that ends this process (same pid after the
# exec) once the daemon has had no display connected for a few seconds.
if [ "$WINDOWED" = "1" ]; then
  APP_PID=$$
  (
    sleep 20
    idle=0
    while kill -0 "$APP_PID" 2>/dev/null; do
      state="$(curl -fsS -m 2 "http://localhost:${PORT}/api/state" 2>/dev/null || true)"
      case "$state" in
        *'"clients": 0'*) idle=$((idle + 1)) ;;
        *) idle=0 ;;
      esac
      if [ "$idle" -ge 4 ]; then kill "$APP_PID" 2>/dev/null; exit 0; fi
      sleep 2
    done
  ) >/dev/null 2>&1 &
  disown
fi

# ${arr[@]+...} because macOS ships bash 3.2, where expanding an empty array
# under `set -u` is an "unbound variable" error -- which is the windowed case.
exec ${RUNNER[@]+"${RUNNER[@]}"} "$CHROME" \
  --app="$URL" \
  "${MODE[@]}" \
  --user-data-dir="$PROFILE" \
  --autoplay-policy=no-user-gesture-required \
  --noerrdialogs --disable-infobars --disable-session-crashed-bubble \
  --no-first-run --check-for-update-interval=31536000 --password-store=basic
