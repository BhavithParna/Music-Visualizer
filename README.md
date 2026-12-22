# LyricRoom

An always-on kinetic-typography lyric visualizer for a room display. Whatever you
play, the lyrics appear word by word in huge grotesque type over blurred album
art, with echo trails, a karaoke sweep, and the occasional glyph or inverted hook
word.

Runs on Linux, macOS and Windows. Only the player adapter differs between them;
the renderer knows nothing about any of them.

---

## Install it as an app

The one-step route on every platform. You get a real launcher with its own
icon that starts the daemon on demand and opens the display in a window.

### Windows

1. [Download the ZIP](https://github.com/BhavithParna/Music-Visualizer/archive/refs/heads/main.zip)
   and extract it (right-click → *Extract All*).
2. Open `deploy\windows` and double-click **`Install LyricRoom.cmd`**.

That is the whole install. A LyricRoom icon lands on the desktop and in the
Start menu, and the app opens when the installer finishes — play something in
Spotify, Apple Music or a browser tab and the lyrics appear.

The installer needs no administrator rights. It installs Node.js through
`winget` if you do not have it, builds the app (a few minutes the first time),
and puts it in `%LOCALAPPDATA%\LyricRoom`, so the extracted folder can be
deleted afterwards. Windows may ask *"Do you want to run this file?"* because
it came from the internet; choose **Run**. The display opens in Chrome, Edge or
Brave, and Edge ships with Windows, so there is nothing else to install.

To update, download the ZIP again and run the installer again. To uninstall,
delete the two shortcuts and the `%LOCALAPPDATA%\LyricRoom` folder.

### Linux

```bash
npm install && npm run build
deploy/linux/install.sh
```

LyricRoom appears in the app grid — right-click it there to pin it to the dock.
Requires `playerctl` (`dnf install playerctl` / `apt install playerctl`) and a
Chromium-family browser.

### macOS

```bash
npm install && npm run build
deploy/macos/install.sh
```

`LyricRoom.app` lands in `~/Applications`, so it shows up in Spotlight and
Launchpad and can be dragged to the Dock. Requires Node and Google Chrome (or
Chromium/Brave/Edge) in `/Applications`.

The installer copies the built runtime to
`~/Library/Application Support/LyricRoom` and the app runs from there, not from
this checkout: macOS refuses an unsigned app access to `~/Documents`,
`~/Desktop` and `~/Downloads`, which is where a checkout usually lives. So
after changing code, re-run `npm run build && deploy/macos/install.sh` to
update the installed app.

The first time it runs, macOS asks whether it may control Spotify or Music.
That prompt is how the now-playing data gets read at all — decline it and the
screen stays empty. If you miss it: System Settings → Privacy & Security →
Automation.

---

## Quick start, without installing

### Linux

```bash
npm install && npm run build
node apps/daemon/dist/index.js       # terminal 1: the daemon
deploy/linux/launch-kiosk.sh         # terminal 2: the display
```

### macOS

```bash
npm install && npm run build
node apps/daemon/dist/index.js       # terminal 1: the daemon
deploy/macos/launch-kiosk.command    # terminal 2: the display
```

### Windows

```powershell
npm install; npm run build
powershell -ExecutionPolicy Bypass -File deploy\windows\open-app.ps1
```

That starts the daemon and opens the display in a window; closing the window
stops the daemon again. Add `-Kiosk` to take over the whole screen.

Add `--windowed` to the Linux or macOS launcher to get an ordinary window instead of a
kiosk, which is what you want when the display is also the machine you work on.
In the window, the button in the corner (or `f`) goes fullscreen.

Then play something. Open `http://localhost:8321/remote` on your phone for
transport, sync nudging and display mode.

### Iterating on the look, with no player and no network

```bash
npm run dev            # Vite on :5173
```

- `http://localhost:5173/?fixture=1` — demo content on a loop.
- `http://localhost:5173/?fixture=1&t=7200` — pin the playhead to 7.2 s and hold
  it there, so a single composition can be inspected frame-exactly.
- `&dev=1` (or `d`) shows the overlay with the perf meter (and the track's
  look and colour scheme); `&orient=portrait` forces the portrait composition
  on any window.
- `&art=<image url>&seed=<album|artist|title>` judges a real track offline: the
  cover is graded and the look derived exactly as for a playing track (the url
  needs CORS, e.g. `i.scdn.co`). `&wps=4.2&held=0.02` overrides what the lyrics
  say about the song (words per second, share of held notes) to preview a dense
  or a slow track's look; `&nolyrics=1` shows the now-playing card instead.

The fixture covers the hard cases on purpose: a procedural album cover, a
170 ms-per-word rap bar, a word held 2.4 s, emoji phrases, syllable-timed words,
a line-level-only line and a 6 s instrumental gap.

```bash
node apps/renderer/tools/shot.mjs <outdir> http://localhost:5173/ 1600x900 5900,19800
VARIANTS=tracks.json node apps/renderer/tools/shot.mjs <outdir> http://localhost:5173/ 1600x900 7600
node apps/renderer/tools/perf.mjs http://localhost:5173/ 3840x2160 20
```

`shot.mjs` captures pinned frames through headless Brave/Chrome (with
`VARIANTS`, a JSON list of `{name, query}`, it captures each variant's query
string, e.g. the `art`/`seed` pairs above, as `<name>_t<ms>.png`); `perf.mjs`
runs the looping fixture and prints the in-page meter (`window.__lyricroomPerf()`)
plus Chrome's own per-frame task, layout and style counts.

### Diagnosing sync

```bash
npm run daemon:now
```

Prints the track, which provider tier won, and the word currently under the
playhead. If the word is right but early or late, it is an offset problem: nudge
it. If the word is wrong, it is a data problem: press `n` to try the next source.

---

## How it fits together

```
playerctl --follow  (Linux)   ─┐
osascript poll      (macOS)   ─┤
media sessions      (Windows) ─┼─► daemon ──► lyric cascade ──► cache
pw-record monitor              ┘      │
                                      └── WebSocket :8321 ──► renderer (Chrome)
```

The **daemon** watches whatever is playing, resolves lyrics, proxies album art
onto its own origin, picks glyphs, and streams a spectrum. The **renderer** owns
everything visual and is entirely platform-agnostic.

### The only platform-specific part

`players/mpris.ts` follows MPRIS over `playerctl`; `players/macos.ts` polls
Spotify and Music through `osascript`; `players/windows.ts` reads the system
media sessions (the ones in the volume flyout) through a long-lived PowerShell
process. All three hand the daemon the same `PlayerState`, and `index.ts` picks
one by `process.platform` — that line is the whole port. Spotify still yields a
`spotify:track:` id on macOS, so the lyric cache keys match across Linux and
macOS. Windows exposes no track id, so tracks there are keyed by artist, title
and duration, which skips the AMLL tier, and album art is the session thumbnail
rather than a URL.

### Inside the renderer

```
lyrics ─► phrases.ts ─► plan.ts ─────────────► scene.ts ─► gl/text.ts ┐
              │        (entrance, exit, camera,  (pure fn      (instanced  ├─► one WebGL2 canvas
              │         variants per phrase)      of posMs)     quads)     │
              └► prep.ts: compose.ts + prepare.ts ──► atlas    gl/backdrop.ts ┘
                 (idle slices, 3 ahead / 1 behind)

track + lyric timing ─► look.ts (faces, colour use, motion, backdrop character)
album art ─────────────► grade.ts (palette, scheme)  ─► plan, compose, scene, backdrop, card
```

- **One canvas, no DOM per frame.** The backdrop (the album cover, blurred
  and slowly moving) and the type draw into a single WebGL2 canvas. The only other DOM is the
  track card, rebuilt once per track, and the overlay, which is off by default
  and updates at 4 Hz.
- **The plan is computed once per lyric document.** `motion/plan.ts` walks the
  phrases forward and fixes, for each one, when it enters, how, when it is
  legible, when and how it leaves, and its camera move. Choices are seeded from
  the text, so a song always gets the same choreography. The hand-off rules are
  invariants, and they are tested: the outgoing phrase finishes leaving before
  the incoming one starts; a phrase never leaves before its last word is sung
  (within 80 ms or a fifth of the word); gaps up to 4 s are bridged and longer
  ones get an interlude.
- **Phrases are prepared ahead, off the frame.** `prep.ts` lays a phrase out
  (`layout/compose.ts`, which works from measured ink) and rasterises it
  (`type/prepare.ts`) during `requestIdleCallback` slices, three phrases ahead
  and one behind. It only prepares synchronously after a seek or a cold start.
  Each letter gets its own atlas cell, cut from the ink bounds, together with a
  quarter-resolution blurred copy that is used for glow and defocus.
- **A frame is a pure function of `posMs`.** `scene.ts` binary-searches the
  plan, evaluates every letter's transform and its sung fraction, and fills one
  preallocated instance buffer. The karaoke wipe, its feather and the
  syllable-piecewise timing are computed in the fragment shader. No objects are
  allocated per frame.
- **Energy without audio.** `motion/energy.ts` derives energy from the lyric
  timing itself: onset density plus an onset pulse. A dense bar reads as loud
  and a held note as calm. A live spectrum, when one is fresh (Linux), is
  blended in. macOS and Windows have none, and the fallback carries it.
- The loop pauses when the page is hidden and drops to 10 fps while playback
  is paused.

Measured on an Apple M5 (ANGLE Metal, headless Brave), looping fixture:

| | 1600×900 | 3840×2160 |
|---|---|---|
| main-thread JS per frame | 0.13–0.21 ms mean, 0.3 ms p95 | 0.17–0.22 ms mean, 0.3 ms p95 |
| main-thread script per frame (CDP) | 0.19 ms | 0.32 ms |
| layouts / style recalcs per frame | 0 / 0 | 0 / 0 |
| GPU time per frame (timer query) | 1.0–1.5 ms mean | 3.7–4.6 ms mean |
| dropped frames | 0 of 1200 | 0 of 1200 |

### Why there is no timeline object

The frame is computed from the playback position alone. There is no animation
timeline to scrub or drift, which is what makes seeking, pausing and
track-skipping exact on a display that runs for weeks at a time.

### How the playhead stays honest

MPRIS forbids a change signal on `Position`, and Spotify never emits `Seeked`. So
the daemon reads the position, then dead-reckons from a monotonic clock, and
re-anchors on every property change plus a 1 Hz re-read to catch silent seeks.
The renderer estimates the daemon's clock with an NTP-style exchange where the
lowest-round-trip sample wins.

### Lyric sources, in order

| Tier | Source | Level | Notes |
|---|---|---|---|
| 1 | `~/.local/share/lyricroom/lyrics/<key>.ttml\|.lrc` | whatever you author | Beats everything. How you fix a song permanently. |
| 2 | AMLL TTML DB | syllable | CC0, keyed directly by Spotify track id. Small catalogue. |
| 3 | LyricsPlus / KPoe | syllable | Apple Music TTML. The workhorse. Instances churn, so the list rotates. |
| 4 | lrcmux | word | KuGou excluded by default (machine-transcribed, often confidently wrong). |
| 5 | LRCLIB | line | Open and near-universal. Word timings are interpolated from line spans. |

Player metadata is not how lyric databases index a track, so every provider
retries with simplified queries -- featured artists, remaster and edit tags and
edition suffixes stripped, and the artist list cut to its first name -- stopping
at the first hit, which keeps the common case to a single request.

The cascade stops at the first word-level hit and keeps the best line-level
result as a running fallback, so a miss at the top never costs the safety net at
the bottom. A document whose last line starts more than 15 s past the end of the
track is rejected: it is timed against a different edit and is worse than none.

When only line timings exist, words are distributed by character count and the
motion deliberately calms down — aggressive per-word animation on guessed
timings just advertises the error.

---

## The look

### Every track gets its own

Two pure functions decide how a track looks, so the same song always looks the
same and two different songs never look alike:

- **The grade** (`grade.ts`) comes from the cover. Its colours are clustered in
  OKLab and rebuilt into a palette: base, shadow, mid, light, accent, glow.
  Small vivid details count by their chroma, not their area, so the red eyes
  on an otherwise black-and-white cover set the accent (charcoal and ember).
  Muddy warm covers are never graded brown: they get an amber-over-indigo
  split, or crimson with cool shadows when there is a red detail. Dark olive is
  pushed to forest green. A near-monochrome cover picks one of seven schemes
  (midnight-amber, oxblood-rose, emerald-gold, violet-cyan, steel-copper,
  ink-orange, plum-peach) from a hash of album + artist, so the songs on one
  album share a scheme and two black-and-white albums usually don't. The
  grade colours the type, the glow and the card; the backdrop itself is the
  cover in its own colours, and only borrows a little of the scheme when the
  cover has none. Tests pin a minimum
  OKLab distance between distinct dark covers and between schemes.
- **The look** (`look.ts`) comes from the artist, album and title, plus what
  the lyric timing says about the song (words per second, share of held notes,
  line-level only). It picks:
  - a **type family**: *block* (Archivo Black over Inter), *poster* (Anton
    caps), *serif* (DM Serif Display with its italic), *wide* (Unbounded,
    lower case over tracked caps) or *italic* (Instrument Serif). Each has its
    own case, tracking, size ratios and line spacing. A flat-out verse never
    gets the serifs and a ballad never gets poster caps. The album picks a
    primary family, so songs on one album look related, and the title can tip
    a song into a second one;
  - **colour use**: whether the accent goes on the hero, on chips, on the word
    being sung, or nowhere; how tinted the type is; where the glow comes from;
  - **motion**: weights over the entrance vocabulary, speed (dense tracks enter
    faster), camera moves, shake and flash, and the exit style (cut, punch or
    a soft blur-out);
  - **backdrop character**: how fast the blurred cover drifts and turns, its
    brightness and grain, and where its motion starts.

The backdrop is the cover itself: blurred enough to sit behind type, not so
much that it stops being the picture. It fills the frame, sways and warps
slowly, and is quietened (not blacked out) behind the words so they stay
readable. A track with no cover gets soft shapes in its grade's colours.

Only the faces a look uses are fetched (latin + latin-ext subsets, about
20–25 KB for a typical track), and no phrase is measured until they are in.
The now-playing card for tracks without synced lyrics is set in the same look:
the title in the hero face, the artist in the accent, over the same backdrop.

### Rules every look keeps

- The screen holds a **phrase** -- two to four words -- never a whole lyric line.
  A line is cut at its natural silences and at a fixed ink budget, and the
  pieces play in turn. Rendering a whole bar at once is what makes a rap line
  overflow the frame and read as a subtitle rather than as a composition.
- One **hero** word per phrase, chosen by how long it is *held*, its length and
  whether it rhymes. It is set in the look's hero face at up to 30 % of the
  frame height. A stopword can never become the hero. Words sung before the
  hero stack above it and words after it below, in the support face at
  roughly 25–40 % of its size, and no support row is ever wider than the hero.
- Layout uses **measured ink**, not advances: italic overhangs and descenders
  are inside the bounds. The whole block, plus headroom for its motion, fits an
  82 × 70 % safe area. Rest positions land on whole device pixels, and the
  atlas is drawn at device pixel ratio after the fonts have loaded, so type at
  rest is pin-sharp.
- **Entrances are a vocabulary, not a default.** Slam (a spring with a white
  flash), whip (a stretched lateral cut that carries motion blur), rise (from
  behind a mask), flip (3D, hinged on the baseline), cascade (letter by
  letter), track-in (letters converge out of a defocus) and fade.
  - Dense passages only get the fast-reading ones.
  - Line-level timing only gets the calm ones.
  - The same entrance never comes twice in a row, and slams stay rare.
  - Each entrance sets how the previous phrase leaves: a whip pushes it
    sideways and a slam punches through it.
- **Cuts are hard and clean.** The outgoing phrase is fully gone before the
  incoming one draws, and it leaves in 110–170 ms. What lingers is only a faint
  ghost of the hero's glow. Motion trails are short (at most about a third of
  a word's size) and faint, and no smear, ghost or streak is ever allowed to
  span the frame.
- The **karaoke sweep** is a feathered wipe per letter, done in the shader, and
  follows syllable timing where the source has it. Unsung type sits at about
  58 % opacity, and light builds behind each word as it is sung. A held note
  (the AMLL rule: ≥ 1 s, 2–7 letters) spreads its letters and blooms for as
  long as it is held.
- **Accents are scarce.** About one phrase in four gets one: a small word set
  in a chip, an outline word, or the accent colour taken from the cover,
  depending on what the look allows.
  A hook line that repeats is marked the same way every time it returns.
- A slow **camera** (a push, pull or drift per phrase, plus a whisper of
  handheld) keeps the frame alive between words. It is never the same move
  twice in a row.
- Long instrumental gaps show three breathing dots instead of an empty frame.
- **Glyphs** are scarce on purpose: at most one per line, on a minority of
  lines, scored by how rare the word is within that song. They are set inline
  on the hero row.
- Everything is seeded from the track and its lyric text, so a song looks
  identical every time it plays.

### Keyboard

| Key | Action |
|---|---|
| `d` | diagnostic overlay |
| `[` `]` | nudge sync 100 ms |
| `,` `.` | nudge sync 1 s |
| `m` | cycle display mode |
| `r` / `n` | reload lyrics / try next source |
| `space` | play-pause |
| `f` | fullscreen |

Offsets are saved per track.

---

## Run it as a service

For the always-on room display, where nobody should have to launch anything.
Neither installer enables this for you.

### Linux

```bash
deploy/linux/install.sh
systemctl --user enable --now lyricroom-daemon.service
systemctl --user enable --now lyricroom-kiosk.service
```

The daemon and the kiosk both restart on their own. The kiosk launcher holds
`gnome-session-inhibit` for as long as it runs, so the screen never blanks.

### macOS

```bash
deploy/macos/install.sh
mkdir -p ~/Library/LaunchAgents
sed "s#REPLACE_WITH_REPO_PATH#$PWD#g" deploy/macos/com.lyricroom.daemon.plist \
  > ~/Library/LaunchAgents/com.lyricroom.daemon.plist
launchctl load ~/Library/LaunchAgents/com.lyricroom.daemon.plist
```

That keeps the daemon resolving lyrics from login onwards; open LyricRoom.app
whenever you want the display. `caffeinate -d` in the kiosk launcher is the
equivalent of the GNOME idle inhibit.

Note that a launchd agent still needs the Automation permission granted to it
before it can read Spotify or Music, and that prompt only appears in a logged-in
GUI session — so open the app by hand once first.

---

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `LYRICROOM_PORT` | `8321` | HTTP + WebSocket port |
| `LYRICROOM_LYRICSPLUS` | two public instances | Comma-separated bases; put a self-hosted one first |
| `LYRICROOM_LRCMUX` | `https://api.lrcmux.dev` | lrcmux base |
| `LYRICROOM_ALLOW_KUGOU` | off | Opt back into KuGou word timings |

State lives in `~/.local/share/lyricroom/` (`cache/`, `art/`, `lyrics/`,
`offsets.json`) on every platform — the same path on macOS, deliberately, so a
cache can be copied between machines; on Windows that is
`%USERPROFILE%\.local\share\lyricroom`. Nothing is written into the repository.

---

## Layout

```
apps/daemon      now-playing, lyric cascade, art proxy, glyphs, spectrum, WS
  players/mpris.ts   Linux, via playerctl
  players/macos.ts   macOS, via osascript
  players/windows.ts Windows, via system media sessions
apps/renderer    all the visuals; knows nothing about the OS
packages/shared  the wire contract
deploy/linux     systemd units, kiosk launcher, .desktop entry
deploy/macos     launchd agent, kiosk launcher, LyricRoom.app
deploy/windows   double-click installer, launcher, icon
fixtures/        original demo content for offline iteration
reference/       the reel this was modelled on
```

## Tests

```bash
npm test         # parsers, timing normalisation, phrase splitting, title queries,
                 # macOS and Windows player rows, clock, grade, layout fitting, hand-off
                 # scheduling, entrance determinism, energy fallback, wipe timing
npm run typecheck
```
