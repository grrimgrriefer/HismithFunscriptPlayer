# Interactive Funscript Video Player

[![CodeQL](https://github.com/grrimgrriefer/HismithFunscriptPlayer/actions/workflows/github-code-scanning/codeql/badge.svg)](https://github.com/grrimgrriefer/HismithFunscriptPlayer/actions/workflows/github-code-scanning/codeql)
[![Dependabot Updates](https://github.com/grrimgrriefer/HismithFunscriptPlayer/actions/workflows/dependabot/dependabot-updates/badge.svg)](https://github.com/grrimgrriefer/HismithFunscriptPlayer/actions/workflows/dependabot/dependabot-updates)

A web-based video player (built with Rust, Actix-web, and plain JavaScript) that synchronizes video playback with oscillating (e.g., Hismith) and vibrating (e.g., Wildolo) hardware devices via [Intiface / Buttplug.io](https://intiface.com/).

---

## Key Features

- **Funscript Synchronization**  
  Continuous real-time intensity calculation from `.funscript` files.
- **On-Screen Graph & HUD**  
  Real-time visualization of upcoming thrusts, intensity curve, beat markers, and active user-defined safety hardware limits.
- **Pause Info Overlay**  
  Displays the current video title, intensity/volatility/duration stats, and quick access to the **Up Next** suggestions while paused.
- **Directory Badges, Session Indicators & Sorting**  
  Displays Peak (`🔺`), Average (`🌡️`), Volatility (`⚡️`), Duration (`⏱️`), Likes (`❤️`), and Views (`👁️`) on file tree items, plus `▶` (currently playing) and `✓` (watched this session) markers. Sort directory contents by Peak, Avg, Volatility, Duration, Liked, or Views.
- **View Tracking, Likes & Auto-Like**  
  Persists video view counts, like counts, and last-watched timestamps. Automatically likes a video after watching 90% of its duration, with an interactive toast notification and **Undo** option.
- **Side-by-Side (SBS) 3D Support**  
  SBS toggle and automatic activation for 32:9 aspect ratio videos.
- **Smart Next-Video Overlay**  
  Automatic recommendations (Lower, Similar, Higher intensity) when a video or script ends—or on demand via the Pause Overlay—featuring thumbnail previews, **`🎲 Reroll`**, relative intensity/volatility deltas (`🔺`, `🌡️`, `⚡️`), duration (`⏱️`), and likes/views (`❤️`, `👁️`).
- **Folder Start Recommendations**  
  Suggests starting videos from the Low (bottom 30%), Medium (middle 40%), and High (top 30%) average-intensity tiers when opening a folder, with **`🎲 Reroll`** support.
- **Speed Modulation**  
  Play scripts normally (`1.0x`), half-beat (`0.5x`), quarter-beat (`0.25x`), or double-beat (`2.0x`) to facilitate various toy sizes and preferences.
- **Script Variant Support**  
  Load custom alternate script variants (e.g., `.low.funscript`, `.hard.funscript`) for customized pattern variations.
- **Vibration Modes**  
  Choose between continuous intensity-scaled vibration (`Rate`) or beat-pulsed vibration (`Beat`).
- **In-Browser Funscript Editor**  
  Create or adjust funscripts directly in the authoring tool using tap-along controls, multi-selection, dragging, real-time intensity calculations, and an interactive volatility section heatmap.
- **Hardware Calibration (Desktop Overlay & Mobile Page)**  
  Map screen intensities (10%–50%) to actual physical stroke speeds (BPM) to compensate for motor power curves and mechanical friction, either via the in-app modal or the dedicated mobile tap-pad page (`/site/calibration/mobile`).
- **Duration Discrepancy Tool**  
  Built-in analysis page (`/site/analysis/durations`) comparing video length against script length to spot incomplete scripts.

---

## Setup & Quick Start

### 1. Prerequisites
- **Intiface Central / Engine:**
  - Install and run [Intiface Central](https://intiface.com/central/).
  - Ensure the WebSocket server is active on the default port `12345` (`ws://127.0.0.1:12345/buttplug`).
  - Connect compatible devices inside Intiface.
- **FFmpeg & FFprobe:**
  - Required for generating dynamic video thumbnails and analyzing video duration gaps. Must be available in system `PATH` for native execution (pre-installed in the Docker image).

### 2. Configuration (`.env`)
Create a `.env` file in the project root (required before `cargo run` or `docker build`, as the `Dockerfile` copies `.env` into the image):

```bash
VIDEO_SHARE_PATH="/path/to/videos"           # Required: Absolute path to your video library (read-only is fine)
FUNSCRIPT_SHARE_PATH="/path/to/funscripts"   # Required: Absolute path to your funscript directory (needs write permissions)
HOST_IP=0.0.0.0                              # Required: Network IP (use 0.0.0.0 for Docker, or your LAN IP when running natively)
SERVER_PORT=5441                             # Required: Server port (default is 5441; update Dockerfile EXPOSE if changed)
INTIFACE_SERVER_URL="ws://192.168.x.x:12345/buttplug" # Optional: Intiface server URL (defaults to ws://127.0.0.1:12345/buttplug)
```

### 3. Build & Run

#### Cargo (Native)
```bash
cargo run --release
```

#### Docker
```bash
docker build -t hismith-player-site:v1 . && \
docker run -d -p 5441:5441 \
  --user "$(id -u):$(id -g)" \
  --mount type=bind,source=/path/to/videos,target=/path/to/videos,readonly \
  --mount type=bind,source=/path/to/funscripts,target=/path/to/funscripts \
  --name hismith-player hismith-player-site:v1
```
*(Adjust `--user` if your host/NAS requires specific UID/GID permissions for writing to `FUNSCRIPT_SHARE_PATH`.)*

Open your browser at `http://<HOST_IP>:5441/site/`

---

## User Guide & Interface Overview

### URL Query Parameters & Utility Routes
- **`?no_fullscreen=1`** (or `true`/`yes`)  
  Disables automatic browser fullscreen mode upon video playback start. Useful for windowed browsing or testing.
- **`?calibration=1`** (or `#calibration`)  
  Automatically opens the Hardware Calibration modal on load (`/site/calibration` also redirects here).
- **`/site/calibration/mobile`**  
  Opens the dedicated mobile-friendly calibration page with a large tap pad and WebSocket connection badge.
- **`/site/editor?video=<relative_path>[&variant=<name>]`**  
  Opens the in-browser Funscript Editor for a specific video (and optional variant).
- **`/site/analysis/durations`**  
  Opens an automated analysis page that runs `ffprobe` on all `.mp4`, `.mkv`, `.avi`, and `.mov` videos and reports script-to-video duration gaps.

### Directory Browser (Left Sidebar)
- **Toggle Directory Button**  
  Click top-left to show or hide the file explorer. Opening it refreshes live view/like stats and scrolls the active video into view.
- **Sorting Controls**  
  Select **Order by:** `Peak` (🔺), `Avg` (🌡️), `Volatility` (⚡️), `Duration` (⏱️), `Liked` (❤️), or `Views` (👁️) in the directory header. Re-sorting maintains currently open folders.
- **Badges & Session Markers**  
  Files display badges in the format `🔺Peak  🌡️Avg  ⚡️Volatility  ⏱️Duration  ❤️Likes  👁️Views`. Intensity and volatility colors adapt dynamically. The currently playing video shows `▶` and videos watched during the current session show `✓`.
- **Folder Start Recommendations**  
  Opening a folder suggests three videos from that folder's average-intensity distribution: **Low** (bottom 30%), **Medium** (middle 40%), and **High** (top 30%), with a **`🎲 Reroll`** button to cycle through other candidates.

<img src="./documentation/directory-files.jpg" width="50%">

---

### On-Screen Display (HUD Graph & Pause Overlay)
When playing a video with a funscript attached, a real-time graph overlay appears at the bottom of the screen:
- **Green Curve**  
  Continuous intensity curve calculated from the script.
- **Circles (Beat Markers)**  
  Represent individual extended stroke hits (every `0` → `100` transition). The playhead flashes as it passes each circle.
- **Horizontal White/Red Line**  
  Indicates your configured **Max Intensity Limit**. Only visible when the current video reaches or exceeds the limit, and turns thick red when actively clamping values.
- **Red Playhead Line**  
  Current playback timestamp.

When playback is paused, a **Now Watching** overlay appears showing the video title, exact calculated **Peak** (`🔺`), **Avg** (`🌡️`), **Volatility** (`⚡️`), and **Duration** (`⏱️`) for the active script/variant/speed, along with a **`🎲 Up Next`** button to manually open recommendations.

<table>
  <tr>
    <td><img src="./documentation/intensity-curves.jpg"></td>
    <td><img src="./documentation/intensity-curves-clamped.jpg"></td>
  </tr>
</table>

---

### Top-Right Player Controls & Settings Menu
- **`❤️ <count>` (Like Button):** Appears once a video is loaded. Allows manually liking the current video (limited to once per session per video). Watching ≥ 90% of a video also triggers an **Auto-liked** toast in the corner with a thumbnail preview and **Undo** button.
- **`Settings`:** Click to open the player options panel:

| Setting | Description |
| :--- | :--- |
| **SBS 3D Mode** | Configures the player for Side-by-Side 3D viewing (e.g., Oculus Browser). Automatically toggles on for 32:9 aspect ratio videos. |
| **Loop Toggle** | Toggles looping of the current video on or off. |
| **Funscript Variant** | Visible when multiple `.funscript` variants exist for the current video (e.g., `original`, `low`, `hard`, or custom names). Click **Refresh** to rescan disk files. |
| **Calibration / Mobile Page** | Opens the in-app **Calibration** modal, links to the **`📱 Mobile Page`**, and displays the currently **Active Profile**. |
| **Max Intensity Limit** | Sets a hard ceiling (`0–100`, default `60%`) enforced on both the client WebSocket and backend device manager. Click **Unlock** to edit. *Playback is paused when unlocked and refused until re-locked for safety.* |
| **Vibrate Mode** | **`Rate`**: Continuous vibration scaled to stroke intensity (with a deadzone filter).<br>**`Beat`**: Vibrates in pulses on each stroke hit and decays rapidly before the next stroke. |
| **Speed Modulation** | Adjusts stroke cadence:<br>• `Quarter-beat (0.25x)`<br>• `Half-beat (0.5x)`<br>• `Normal (1.0x)`<br>• `Double-beat (2.0x)` |
| **Open Editor** | Opens the current video in the in-browser Funscript Editor in a new tab. |

<table>
  <tr>
    <td><img src="./documentation/settings.jpg"></td>
    <td><img src="./documentation/intensity-display-settings.jpg"></td>
  </tr>
</table>

---

### Up Next / Next Video Overlay
When a video ends, when the funscript actions finish (if looping is off), or when clicked from the Pause Overlay (`🎲 Up Next`), the **Up Next** overlay opens (with a 6-second auto-advance countdown on playback end):

- **Options Provided:**
  - **Lower:** Selects a video from the same folder with a `-7.5` to `-22.5` peak intensity delta.
  - **Similar:** Selects a video within `±7.5` peak intensity delta (falling back to the closest available peak intensity).
  - **Higher:** Selects a video from the same folder with a `+7.5` to `+22.5` peak intensity delta.
  - **`🎲 Reroll`:** Fetches new non-repeating candidates and resets the timer.
  - **`Replay Current`:** Restarts playback of the current video.
  - **`Cancel`:** Dismisses the overlay and stays on the current video.
- Each card displays a thumbnail (`/site/thumbnails/...`), relative deltas (`🔺 Peak`, `🌡️ Avg`, `⚡️ Vol`), duration (`⏱️`), likes (`❤️`), and views (`👁️`).

<table>
  <tr>
    <td><img src="./documentation/start-selection-hover.jpg"></td>
    <td><img src="./documentation/next-up.jpg"></td>
  </tr>
</table>

---

## In-Browser Funscript Editor

Access the editor via **Settings → Open Editor** (or `/site/editor?video=<path>`).

### Controls & Features
- **Tap Thrust (`Spacebar` or `Tap Thrust` button)**  
  Inserts a stroke extended point (`pos: 100`) at the current video playback timestamp.
- **Select & Move Taps**  
  Click and drag on the timeline canvas to box-select points (hold `Ctrl`/`Cmd` to add to selection), then drag selected points left or right to shift timing.
- **Delete (`Delete` / `Backspace` key or `Delete Selected` button)**  
  Removes all currently highlighted points.
- **Undo (`Undo Last Tap` button)**  
  Removes the last placed tap.
- **Variant Field**  
  Enter or pick a variant name (e.g., `chill`, `hard`, `bumpy`) to create/edit a `.variant.funscript` file without overwriting `original`. When editing a variant, the original script's taps and intensity curve remain visible in grey as a reference.
- **Live Draft Intensity & Volatility Heatmap**  
  Automatically calculates **Peak**, **Average**, and **Volatility** (updates heatmap & section breakdown when paused). Clicking a section in the heatmap bar or section list jumps to its start time; clicking a section's `🔺` badge jumps directly to that section's peak stroke pair (highlighted on the canvas with cyan caliper brackets).
- **Save Funscript**  
  Generates retraction points (`pos: 0`), writes the `.funscript` file under `FUNSCRIPT_SHARE_PATH`, and updates the intensity cache in the background.

<table>
  <tr>
    <td><img src="./documentation/funscript-editor.jpg"></td>
    <td><img src="./documentation/funscript-variants.jpg"></td>
  </tr>
</table>

---

## Hardware Calibration

Motor responsiveness and mechanical resistance differ across physical hardware (attachment size, angle, logarithmic device power scaling). The Calibration tool maps screen intensities (`10%`, `20%`, `30%`, `40%`, `50%`) to actual measured physical stroke rates (BPM).

### Calibration Steps:
1. Open **Settings → Calibration** (or navigate to `/site/calibration/mobile` on your phone).
2. Select an intensity preset button (e.g., **30%**).
3. Click **Start** to begin sending test movement commands to your physical device.
4. Tap along with the device rhythm using the **Spacebar**, clicking the **Spinner**, or tapping the **Tap Pad** (on mobile). You can also fine-tune the reading with **`-5` / `-1` / `+1` / `+5`** or reset the rotation visual with **Sync Spinner**.
5. Once **Measured BPM** settles, click **Save Point** and repeat for any remaining presets.
6. Enter a profile name (or select an existing profile) to save to `.calibration_profiles.json`. The active profile is synced to the backend, persisted across sessions, and immediately recalculates active funscript intensity curves.

<table>
  <tr>
    <td><img src="./documentation/calibration-bpm-ticker.jpg"></td>
    <td><img src="./documentation/calibration-done.jpg"></td>
  </tr>
</table>

*(Baseline curve was measured using a Hismith without any attachment.)*

---

## Important Notes

### 1. Funscript Format Requirements
> [!IMPORTANT]
> The intensity generator expects discrete position values of **`0`** (fully retracted) or **`100`** (fully extended). Smooth multi-point funscripts containing intermediate values (e.g., 30, 70) are not supported by the intensity engine.

### 2. Path Matching & Parent Directory Fallback
- Videos and funscripts match by relative directory path and stem:
  - Video: `Category/VideoName.mp4`
  - Base Funscript: `Category/VideoName.funscript`
  - Variant Funscript: `Category/VideoName.hard.funscript`
- **Parent Fallback:** If a video file in a subfolder (e.g., a 3D SBS variant) lacks a script in its own directory, the server automatically checks the parent directory for a matching script.

---

## Troubleshooting & Edge Cases

### Unsupported Video Codecs (HEVC / H.265)
- **Symptom:** Audio plays normally, but the video screen remains black or shows a red error overlay: *"Unsupported video codec. This browser requires H.264/AVC."*
- Native web browser HTML5 video lacks built-in decoding support for HEVC (H.265).
- **Solution:** Re-encode affected files to **H.264 (AVC)** video with **AAC** audio using `ffmpeg`:
  ```bash
  ffmpeg -i input_video.mp4 -c:v libx264 -c:a copy output_h264.mp4
  ```

### Server Permission Denied (Cache / Saving Errors)
- **Symptom:** Red error banner appears in the file tree: *"Server cannot write to the funscripts directory; caching disabled..."*
- The server process lacks write permissions to `FUNSCRIPT_SHARE_PATH`. Write access is required to generate intensity caches (`.funscripts_cache.json`), thumbnails (`.thumbnails/`), calibration profiles (`.calibration_profiles.json`), user video stats (`.video_stats.json`), and saved funscripts.
- **Solution:** Ensure the process or Docker container user owns or has write access to the funscript folder (or pass `--user` in `docker run`).

### Device Connection Failures
- **Symptom:** Video plays smoothly, but connected devices do not move.
- **Troubleshooting:**
  1. Verify Intiface Central is running and connected to your hardware device.
  2. Confirm Intiface WebSocket port is set to `12345` (`ws://127.0.0.1:12345/buttplug`), or set `INTIFACE_SERVER_URL` when running in Docker.
  3. Ensure your browser is not blocking local WebSocket traffic (`ws://<HOST_IP>:5441/ws`).
  4. Check Cargo/Docker logs for potential firewall issues when using separate devices for client and server (e.g., a VR headset).

---

## Project Structure Overview

```text
├── src/
│   ├── main.rs                       # Entry point, background cache/stats/Intiface startup, Actix server
│   ├── lib.rs                        # Module declarations & crate documentation
│   ├── config.rs                     # Environment configuration loader (AppConfig)
│   ├── routes.rs                     # Endpoint routing (/site, /api, /ws)
│   ├── utils.rs                      # Safe path resolution, funscript path builders, JSON helpers
│   ├── client_socket.rs              # WebSocket handler receiving client device commands
│   ├── directory_browser.rs          # Video directory tree scanner
│   ├── funscripts_cache.rs           # Funscript intensity/volatility hashing & caching
│   ├── device/
│   │   └── device_manager.rs         # Buttplug connection, scanning, calibration & motor loop
│   ├── funscript/
│   │   ├── structs.rs                # Funscript & stats data structures
│   │   ├── curves.rs                 # BPM calibration tables & intensity curve generation
│   │   ├── generation.rs             # Tap-to-funscript generation & speed modulation (0.25x–2x)
│   │   └── volatility.rs             # Section segmentation & volatility scoring
│   └── handlers/
│       ├── index.rs                  # Main index page & directory tree JSON API
│       ├── video.rs                  # Video streaming handler (HTTP Range support)
│       ├── funscript.rs              # Funscript loading, variant listing & intensity generation
│       ├── editor.rs                 # Funscript editor page, draft stats & save POST API
│       ├── calibration.rs            # Calibration redirect, mobile page & profile/limit APIs
│       ├── recommendations.rs        # Next-video & folder-start recommendation APIs
│       ├── video_stats.rs            # Asynchronous view/like/unlike persistence worker
│       ├── analysis.rs               # Video vs. script duration gap analysis page
│       └── thumbnail.rs              # Dynamic video thumbnail generator (ffmpeg)
└── static/                           # Web Client SPA (HTML, CSS, ES Modules)
    ├── index.html / main.js          # Main web interface entry & directory sorting
    ├── styles.css                    # Application, HUD, modal & mobile styles
    ├── video_player.js               # Core playback loop, pause overlay, device control & fullscreen
    ├── funscript_handler.js          # Intensity calculation, beat detection & speed modulation
    ├── funscript_display_graphs.js   # Canvas HUD graph visualizer
    ├── settings_menu.js              # Settings overlay, safety limit lock & calibration modal control
    ├── directory_tree.js             # File tree UI, sorting, session indicators & badges
    ├── recommendation_overlay.js     # Up Next & Folder Start recommendation cards + reroll logic
    ├── video_stats_tracker.js        # Session view/like tracking & 90% auto-like logic
    ├── utils_ui.js                   # Temporary overlay alerts & interactive auto-like undo toast
    ├── socket.js                     # WebSocket connection manager to Rust backend
    ├── utils.js                      # Intensity/volatility colors, duration formatting & helpers
    ├── editor.html / editor.js       # Interactive funscript editor UI, canvas & volatility heatmap
    ├── calibration.js                # In-app calibration modal, beat visualizer & curve plotting
    └── calibration_mobile.html / .js # Dedicated mobile calibration tap-pad interface
```

## License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.
