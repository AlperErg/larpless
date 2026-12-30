# LarpLess

**Strava for studying.**

LarpLess watches your screen and webcam *on-device*, works out which subject you are studying or if you are distracted every 10 to 30 seconds, nudges you when you drift to Instagram on your screen or if you pick up your phone, and gives you a study session breakdown when you finish *(like Strava)*. You can then share the session stats with friends if you want to for a bit of friendly competition *(again, like Strava)*.

<p align="center"><img src="docs/images/home-screen.webp" alt="LarpLess home screen showing a Start session button, Pomodoro presets, a session heatmap and a list of recent sessions" width="800"></p>

**Download**: [macOS (.dmg)](https://github.com/AlperErg/larpless/releases/latest) · [Windows (Microsoft Store)](https://apps.microsoft.com/detail/9NRVVPHTMR9X)

**Demo Video**: [YouTube](https://youtu.be/mFhh-KMbzss) (1 minute)

It was started on a hackathon as an app for macOS built on react-native-macos. It now also runs on Windows 10/11 through react-native-windows, with C++ versions of the same native modules (see [Getting Started on Windows](#building-larpless-on-windows)).

## Features

| | |
| --- | --- |
| **Screen classification** | The frontmost app, the window title and (when needed) a screenshot go to a local vision model (`qwen3-vl:2b` via Ollama). It judges the *content*: a YouTube lecture counts as study, YouTube Shorts doesn't. |
| **Webcam presence & phone detection** | **YOLO11n** detects whether you are there and spots a phone, at 1 fps. CoreML on Mac, ONNX Runtime on Windows. |
| **Subjects out of the box** | A built-in library of subjects with keywords sets the labels automatically. Adding your own courses is optional. |
| **Rules + cache fast path** | Known distractions (Instagram, TikTok, Reddit, Netflix, Discord, …) are flagged from the app or window title alone, known study tools are labelled with their subject the same way, and an unchanged window reuses the last verdict. Most checks need no screenshot. |
| **Session Summary** | Each session's Duration, focus %, subject breakdown bar are given at the end of a session. Users can have study streaks and a study heatmap. |
| **Friends feed** | Off by default. Turned on, Supabase accounts, friend requests and a feed of shared session stats. Posts include stats only. |
| **Floating timer** | A panel that floats over every app (and every Space on Mac): a SwiftUI NSPanel on Mac, an always-on-top Direct2D window on Windows. It shows green when you're studying, red when you're distracted, grey when you're away and blue on breaks. Hover it for Pomodoro, sound and session controls. |
| **Now playing** | A strip under the timer shows the current song with its album art, the time left, and previous / play / next. The title is shown, never saved. |
| **Escalating alerts** | Panel turns red → notification + soft chime → second notification + pulse. A "Back on track" flash when you return. Strictness: 1 / 2 / 5 / 10 min (the second notification comes at three times that). |
| **Pomodoro** | Optional: 25 minutes of focus and a 5 minute break (with a 15 minute break after every fourth round), or 50/10. |
| **Power profiles** | Eco, Medium or High sets how often the screen is checked and how big the screenshot is. A session that falls behind steps down on its own, so slower computers still get answers. |
| **Ambient sound** | White, pink and brown noise generated on the fly (AVAudioEngine on Mac, XAudio2 on Windows), ducked during breaks. |
| **Demo mode** | Replays recorded chunks through the real store and panel, so the demo works offline with no Ollama and no camera. |

## How it works

```mermaid
flowchart TB
  UI[React Native UI] <-->|actions · state| ST[zustand stores]
  ST <-->|store actions · setState| CTRL

  subgraph core [src/core: pure TypeScript]
    CTRL[sessionController<br/>1 s live tick · 10–30 s chunks]
    CLS[classifier<br/>rules → cache → read the screen]
    CHUNK[each chunk<br/>chunkFuser → alerts]
    DB[(db: labels only<br/>AsyncStorage)]
    CTRL --> CLS
    CTRL --> CHUNK
    CTRL --> DB
  end

  subgraph in [Native inputs]
    SC[FLScreenCapture<br/>frontmost window ·<br/>screenshot in memory]
    WC[FLWebcam<br/>YOLO11n, 1 fps]
    AS[FLAppShell<br/>menu · sleep ·<br/>App Nap / EcoQoS]
  end

  subgraph read [Screen readers: one per mode]
    SM[FLScreenModel<br/>SigLIP 2 + OCR + multilingual MiniLM]
    OH[FLOllama<br/>open / restart / quit] --> OL[(Ollama vision LLM<br/>127.0.0.1:11434)]
  end

  subgraph out [Native outputs]
    NP[FLNowPlaying] -->|song, never sent to JS| PN[FLFloatingPanel]
    OUT[FLNotifications · FLSound]
  end

  SC -->|frontmost window · screenshot| core
  WC -->|presence · phone| CTRL
  AS <-->|sleep · session activity| CTRL
  AS -->|menu commands| UI
  CLS -->|on-device classifier mode: scores only| SM
  CLS -->|vision LLM mode: POST /api/chat| OL
  CTRL -->|session start / end| OH
  ST -->|app launch| OH
  CTRL <-->|panel state · actions| PN
  CTRL -->|nudges · focus sound| OUT
```

The session controller runs two cycles: a **live** one every second that keeps the floating panel current, and a **chunk** of 10, 15 or 30 s (set by the [power profile](#power-profiles)) that records what you did. Both label the screen the same way.

### Labelling the screen

The classifier stops at the cheapest step that gives an answer:

1. **LarpLess in front:** reuse the previous verdict.
2. **Rules:** a distraction keyword in the app or window title → `distracted`; a known study tool (Vivado, Quartus, RARS, …) → its subject. No screenshot.
3. **Cache:** same app and title as a recent verdict → reuse it. Verdicts last as long as the profile's cache time (2–3 min), "not study" verdicts at most 1 min so a wrong label doesn't stick. No screenshot.
4. **Read the screen** with one of two models, chosen by the [screen check mode](#screen-check-modes):
   - **On-device classifier:** SigLIP 2 image embeddings, OCR (Apple Vision on the Mac, Windows OCR on Windows) and multilingual MiniLM text embeddings score the screen in under a second, with no Ollama involved. One text model reads every screen language (English, Spanish, Portuguese).
   - **VLM:** take a screenshot and classify it with the vision model in Ollama (about 3 s on a fast Mac). Only one vision call runs at a time, and it is allowed to finish. A check for the same window shares its result. If you switched windows meanwhile, one follow-up reads whatever is in front when the call returns, so windows you only passed through are never captured.

### Screen check modes

**Settings → Local AI → Screen check** chooses which one model reads the screen (onboarding asks how powerful the Mac or PC is and picks it). The change applies from the next check, with no restart.

| | **Vision LLM (Ollama)** (default) | **On-device classifier** |
| --- | --- | --- |
| Reads the screen | Ollama's vision model; the on-device model is never run | the on-device model alone |
| Study verdict | Ollama's answer | always used |
| "Not study" verdict | Ollama's answer | used at ≥ 0.6; below that the chunk is `unknown` (no alert) |
| Ollama | opened at session start, model warmed up | never opened, warmed up or asked |
| Model not downloaded | not needed | every chunk is `unknown` (Settings only offers this mode once it's downloaded) |

The on-device classifier is for computers where Ollama is too slow or uses too much memory (8 GB RAM devices, PCs/Macs without a fast GPU). It reads English, Spanish and Portuguese screens (Settings → Local AI → Screen language) with one multilingual text model. On the 54-screenshot bench (Windows OCR; 30 study, 24 distractions) the shipped settings label 50 of 54 screens right (93%; 87–89% when the settings are re-fitted without the screen being scored), 51 of 54 when you pick the subjects you study in onboarding, and it tells study from distraction 54/54. On a frozen holdout of 11 screenshots from subjects the bench never covered (anatomy, history, law, languages, music theory, psychology, mechanical engineering, plus look-alike distractions such as an off-topic ChatGPT chat and a Wikipedia article on a footballer), never used for tuning, it gets 9 of 11 right and study vs distraction 11/11. On 14 Spanish screenshots it gets 13 right (7 before Spanish support); Portuguese hasn't been benched yet. Both apps run the same pinned ONNX files through ONNX Runtime, so the image scores match; the Mac's text side uses Apple Vision OCR and hasn't been re-benched yet.

### Live: what the panel shows

- **Window changes:** every second the controller reads the frontmost app and title, which needs no screenshot. Once a new window has stayed in front for the profile's settle time (1 s on High, 2 s on Medium, 3 s on Eco), it is labelled straight away: within about half a second through a rule or the cache, about 3 s later through the VLM. Quick ⌘-Tabs (Alt-Tabs on Windows) are ignored, and a result for a window you have already left is dropped.
- **Webcam (1 fps):** `Away` after 5 s without you, `Phone` when it shows in 2 of the last 3 samples. While you are away, no window checks or screenshots happen.

### Every chunk: what is stored

1. **Webcam:** person absent for more than ⅔ of the chunk → `away`, with no screen check.
2. **Screen:** otherwise label the screen as above. This usually reuses the live check from the cache, so the chunk costs no extra screenshot.
3. **Fuse** the screen verdict with the chunk's webcam samples (phone visible for more than ⅙ → `distracted · phone`) into a `Chunk`, save it to the history and run the alerts, which escalate per chunk.

Failed or timed-out checks give `unknown`, which is left out of the focus %. A vision call may take up to 30 s. One that hits that limit pauses vision checks for one chunk, so a struggling computer isn't handed the next screenshot straight away.

### Power profiles

Settings → Focus → **Power** picks how hard LarpLess works. Medium is the default.

| | Chunk | Settle | Screenshot | Cache | Ollama keep-alive |
| --- | --- | --- | --- | --- | --- |
| **Eco** | 30 s | 3 s | 768 px, JPEG 0.5 | 3 min | 5 min |
| **Medium** | 15 s | 2 s | 1024 px, JPEG 0.6 | 2 min | 15 min |
| **High** | 10 s | 1 s | 1280 px, JPEG 0.7 | 2 min | 30 min |

The keep-alive is how long Ollama keeps the model in memory after the last check. It only matters during long gaps such as Pomodoro breaks, because checks during a session keep resetting it.

The saved profile is a ceiling. If a vision call takes longer than a chunk, or you go through three different windows during one call (the one being checked included), the session steps down one level (High → Medium → Eco) and stays there until it ends. The step is not saved, so the next session starts at your chosen profile again.

### The model

Starting a session opens Ollama in the background if it isn't running, then warms the model up, which takes about 3 s while the first window settles, so the first check doesn't also wait for the model to load. LarpLess asks for a 4K context. The subject list sits in the system prompt, which is identical on every check, so Ollama reuses it and only processes the new screenshot and window line. Ending a session unloads the model to free its memory right away instead of waiting out the keep-alive.

**Memory saver.** Ollama 0.30+ runs models in llama.cpp's server, which keeps old prompts in a RAM cache of up to 8 GB. LarpLess never reuses one, so the cache only grows (about 340 MB per screenshot) and can push a 16–24 GB computer into swap. Only `LLAMA_ARG_CACHE_RAM=0` in Ollama's environment at launch turns it off, so LarpLess applies it itself. It opens the Ollama app (Ollama.app on Mac, the tray app on Windows) with that variable, and at app launch and session start it restarts an Ollama app running without it, as long as no other model is loaded. Your own `OLLAMA_*` and `LLAMA_*` settings carry over. **Settings → Local AI → Memory saver** shows the state and has a **Restart Ollama** button. If you run the server yourself (a terminal, or Homebrew on Mac), start it with `LLAMA_ARG_CACHE_RAM=0 ollama serve` (in PowerShell: `$env:LLAMA_ARG_CACHE_RAM=0; ollama serve`).

**Layering:** `ui → store → core → native facades → Swift (C++ on Windows)`. `src/core` is pure TypeScript with injected dependencies, so the whole session loop runs under Jest with fake timers.

## Tech stack

- **App:** react-native 0.81.6 on react-native-macos 0.81.9 and react-native-windows 0.81.36, TypeScript, Hermes. Both run Fabric + bridgeless; on Mac the legacy-style native modules work through the interop layer.
- **State / storage:** zustand 5, AsyncStorage 2.2.0 (pinned), date-fns 4.
- **Native, Mac (Swift 5, macOS 14.0+):** ScreenCaptureKit, AVFoundation, Vision, CoreML, UserNotifications, AppKit, SwiftUI, and the Keychain for the Supabase sign-in.
- **Now playing:** on Mac, a vendored [mediaremote-adapter](https://github.com/ungive/mediaremote-adapter) (BSD-3-Clause) run through `/usr/bin/perl`, because since macOS 15.4 a Developer ID app can't read MediaRemote itself. On Windows, the system media transport controls.
- **Models:** Ollama `qwen3-vl:2b` and YOLO11n (`nms=True`, bundled; presence and phone). CoreML on Mac, ONNX Runtime on Windows. On both, SigLIP 2 base/16 (vision tower) and paraphrase-multilingual-MiniLM-L12-v2 (int8, with a SentencePiece Unigram tokenizer whose vocabulary downloads as `unigram.json` and is converted once on the device) in ONNX Runtime for the on-device screen model. It replaced the English-only all-MiniLM-L6-v2 in November 2026.
- **Social:** `@supabase/supabase-js` + `react-native-url-polyfill`.
- **Website:** Vite + TypeScript in [AlperErg/larpless-site](https://github.com/AlperErg/larpless-site).
- **Native, Windows (C++ app, WinAppSDK 1.8):** C++/WinRT modules with Direct2D + DirectWrite, XAudio2, MediaCapture, ONNX Runtime, WIC, toast notifications, and DPAPI for the Supabase sign-in.

## Getting Started

You can find the app for macOS under releases in the GitHub repository, and for Windows you can find the app on Microsoft Store. Links to both were given at the [start](#larpless) of this README. To build it yourself for either platform, you can follow the instructions below.

## Building LarpLess on Mac

### Hardware Requirements

#### Minimum Requirements

- A Mac running **macOS 14.5** Sonoma or newer.

Xcode 16.1 is requires macOS 14.5 instead of macOS 14.0, which is the normal minimum requirement for LarpLess.

#### Recommended Requirements

This app works best in its VLM mode, which is better at recognition but requires a powerful computer. For a responsive experience, Macs with strong GPU performance is needed. M-series chips that have enhanced GPU performance which are the Pro, Max and Ultra lineups will perform much better than a regular M-series chip in this mode. It is also worth considering that responsiveness in this mode may degrade over time for MacBook Airs since they have no active cooling.

- A Mac with Apple M4 or M1 Pro or M1 Max chip
- 24 GB of RAM

### Software Requirements

- **Xcode 16.1+**.
- **Node 22** or above.
- **Cocoapods** (`brew install cocoapods`).
- **CMake** (`brew install cmake`).
- **[Ollama](https://ollama.com)** to run the vision model. Onboarding installs it and downloads the model for you (see [First launch](#first-launch)); from a terminal it's `ollama pull qwen3-vl:2b`. Not needed in the **On-device classifier** [screen check mode](#screen-check-modes), which only needs a one-time download of about 505 MB (into `~/Library/Application Support/com.larpless.app/Models`).

### Installation

Start by downloading/cloning this repository to your device. Then navigate to the root of the repository.

After that you only need to run this script to get started:

```bash
./larpless/scripts/fresh-run-mac.sh 8081
```

It runs three scripts in order:

1. `clean-build.sh` quits any running LarpLess, deletes `larpless/macos/build` and removes the `Focusline-*` folders from Xcode's DerivedData, so the build starts from scratch.
2. `setup-worktree.sh` runs `npm ci`, then `pod install` in `larpless/macos` with the UTF-8 locale CocoaPods needs. If you run `pod install` yourself, `export LANG=en_US.UTF-8` first.
3. `run-mac.sh 8081` starts Metro on port 8081 in the background unless something is already listening there (log in `larpless/.logs/metro-8081.log`), builds the Debug app with that port baked in, and opens it.

The Debug app is signed ad-hoc, so no Apple ID is needed, but macOS forgets its Screen Recording and Camera permissions after every rebuild. To keep them, sign with your own Apple Development certificate (**any Apple ID works**, via Xcode → Settings → Accounts → Manage Certificates). Create `larpless/macos/signing.local` (gitignored) and `run-mac.sh` picks it up:

```bash
CODE_SIGN_IDENTITY="Apple Development: Your Name (XXXXXXXXXX)"
DEVELOPMENT_TEAM=YOURTEAMID
```

`security find-identity -v -p codesigning` lists your certificate names; the team ID is the Organizational Unit in the certificate's details.

The Release configuration is set up for distribution: Developer ID signing, hardened runtime, and the camera entitlement from `LarpLess.entitlements`. Building it needs that team's **Developer ID Application** certificate. To build Release locally without it, override the identity:

```bash
xcodebuild -workspace larpless/macos/Focusline.xcworkspace -scheme Focusline-macOS -configuration Release -derivedDataPath larpless/macos/build CODE_SIGN_IDENTITY="Apple Development: Your Name (XXXXXXXXXX)" DEVELOPMENT_TEAM=YOURTEAMID build
```

### First launch

Onboarding first asks which model should read your screen, and the steps that follow depend on the answer. Ollama is only needed for the vision LLM; with the on-device classifier you never install or open it.

1. **Your Mac.** Pick the [screen check mode](#screen-check-modes):
   - **On-device classifier**, for any Mac, including Intel Macs, base M1–M3 chips and Macs with 8 GB. It's built into LarpLess and needs no other app.
   - **Vision LLM (Ollama)**, for an M4 or newer, or a Pro, Max or Ultra chip, with 16 GB or more. It copes better with unusual screens but needs Ollama and a strong GPU.

   LarpLess reads the chip and memory and preselects the mode that fits, showing why. You can pick the other one, and switch later in **Settings → Local AI → Screen check**. The hardware details aren't saved or sent anywhere.
2. **Your modules.** Optional. LarpLess recognises the built-in subjects on its own; add your own courses (course codes, topics, lecturer names) for sharper labels. For each course, add 6–10 distinctive keywords that actually show up on your screen while you study it (malloc, ER diagram, CS2010). Skip short or common words and anything shared with your other courses.
3. **Permissions.** **Screen Recording** (macOS only applies it after a relaunch; the **Relaunch** button does that), **Camera** (optional: presence and phone detection) and **Notifications**.

**With the on-device classifier**, onboarding ends with one more step:

4. **Classifier.** **Download classifier** fetches the model (about 505 MB, into `~/Library/Application Support/com.larpless.app/Models`) with a progress bar. If you finish before it's downloaded, you can get it later in **Settings → Local AI**; until then every screen check counts as `unknown`.

**With the vision LLM**, two Ollama steps follow:

4. **Ollama.** LarpLess checks whether Ollama is installed and running, and the page updates by itself.
   - Not installed: **Download Ollama** downloads `Ollama.dmg`. Open it and drag Ollama into Applications.
   - Installed but not running: **Open Ollama** starts it in the background, with the [memory saver](#the-model) on.
5. **AI model.** **Download model** pulls `qwen3-vl:2b` (about 1.9 GB) through Ollama with a progress bar. Cancel stops it, and the next download picks up where it left off. The download keeps going if you finish onboarding, and the sidebar shows its progress.

   You can finish without Ollama or the model and set them up later: **Settings → Local AI** has the same **Open Ollama** and **Download model** buttons.

Demo mode works in both modes without any model. Settings → Onboarding → **Run again** shows onboarding again.

## Building LarpLess on Windows

The Windows build uses the same TypeScript and the same JS ↔ native contract; only the native modules (`larpless/windows/LarpLess/Native/`) are C++ instead of Swift.

### Windows Hardware Requirements

- A computer running Windows 10/11 x64 with 16 GB of RAM or more.

### Windows Software Requirements

- **Visual Studio 2026** (Community is fine) with the *Desktop development with C++* and *WinUI application development* workloads, the *MSIX Packaging Tools* component and the **Windows 11 SDK 10.0.22621**.
- **.NET SDK 10**, **Node 22** or above.
- **Developer Mode** on and **long paths** enabled (Settings → System → For developers).
- **[Ollama for Windows](https://ollama.com)**, only for the **Vision LLM** [screen check mode](#screen-check-modes). Onboarding installs it and downloads the model for you, as on the Mac (see [First launch](#first-launch)); from a terminal it's `ollama pull qwen3-vl:2b`. Ollama skips integrated GPUs unless the user environment variable `OLLAMA_IGPU_ENABLE=1` is set (restart Ollama afterwards); with it, AMD iGPUs run through Vulkan. On the CPU alone a screenshot check can take 30 s or more. Not needed in the **On-device classifier** mode, which only needs a one-time download of about 505 MB (into the app's `LocalState\Models`).

### Windows Installation

**Install and run.** From `larpless/`, run `npm ci`, then:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\run-windows.ps1
```

This stops a running LarpLess and removes the installed package, bundles the JS into the app (so it runs without Metro, also from Start), restores the local PowerShell 7 tool the deploy step needs, then builds, deploys and launches the Debug app. Re-run it after JS changes. While developing, add `-Metro` to load the JS from Metro on port 8081 instead; it starts Metro if it isn't already running (log in `.logs/metro-8081.log`). The first build takes several minutes. No admin terminal is needed. Allow the camera when Windows asks; there is no Screen Recording permission on Windows.

Onboarding starts with an extra step, **Your PC**, which asks how powerful the computer is and picks the [screen check mode](#screen-check-modes). Pick the **On-device classifier** and a single download step for it (about 505 MB) replaces the Ollama and AI-model steps; pick the **Vision LLM** and they stay, with **Download Ollama** downloading `OllamaSetup.exe` to run. The rest of the first launch is the same as on the Mac. [Supabase setup](#supabase-setup-for-the-friends-tab) is the same as on the Mac.

The script uninstalls the old app package first, and that deletes the app's local data, including the downloaded on-device classifier. To keep it, rebuild without uninstalling (see `larpless/windows/AGENTS.md`); on a `-Metro` install, JS-only changes need no rebuild at all, while the default install embeds the JS bundle and ignores Metro.

### Differences from the Mac app

- Shortcuts use **Ctrl** instead of ⌘ (Ctrl+K palette, Ctrl+Enter start, Ctrl+. end).
- The webcam uses the same YOLO11n rules as Mac (`person` above 0.5, `cell phone` above 0.4), through ONNX Runtime instead of CoreML. Samples start once the model has loaded.
- The main window uses Segoe UI, Georgia and Consolas, because react-native-windows can't load bundled fonts yet. The floating panel draws its own text and keeps Inter + Instrument Serif.
- Page transitions and other `Animated` effects are off on Windows (`ANIMATE` in `src/ui/platform.ts`): react-native-windows drops the content of a re-rendered `Animated.View`. The floating panel's tint, pulse and flash animations are native and unaffected.
- Closing the main window quits the app (the Windows convention) instead of keeping it in the background.
- During a session the app holds a Windows power request and opts out of EcoQoS, the counterpart of disabling App Nap.

## Supabase Setup for the Friends Tab

Friends is **off by default**: until you turn it on in **Settings → Friends** (or with **Turn on Friends** on the Friends page), no Supabase client is created and nothing leaves your computer. Turned on, it uses the LarpLess server when the build has one (`config.HOSTED_SUPABASE` in `larpless/src/config.ts`), or your own Supabase project under **Settings → Friends → Use your own server**. The steps below set up your own project, for self-hosting or for a build without a LarpLess server.

1. **Create a project.** Sign up at [supabase.com](https://supabase.com) (the free plan is enough), click **New project**, pick a name, a database password and a region, and wait a minute or two for it to finish provisioning.
2. **Create the tables.** Open **SQL Editor** in the project's sidebar, paste the whole of [`larpless/supabase/schema.sql`](larpless/supabase/schema.sql) into a new query and click **Run**. It creates the profiles, friendships and posts tables with their row-level security policies. It is safe to re-run; run it again whenever it changes (for example, **Settings → Account → Delete account** needs its `delete_account` function). LarpLess 0.4.0 needs the current version, and once you've run it, older versions of the app can't load Friends until they're updated.
3. **Turn off email confirmation.** Go to **Authentication → Sign In / Providers → Email** and switch off **Confirm email**, then save. Accounts use a username + password with a placeholder address that can't receive mail, so a confirmation email would never arrive. You can also sign in with the email of an account made outside the app.
   On the same page, set **Minimum password length** to **8** and **Password requirements** to **Lowercase, uppercase letters, digits and symbols**, the rules the app checks before signing up. A stricter server policy still applies; the app shows the server's message.
   Then open **Authentication → Rate Limits** and lower the limit for sign-ups and sign-ins per IP address (for example to 10 per 5 minutes). There's no CAPTCHA yet, so this and the schema's limits (below) are what keep bots out.
4. **Copy the URL and key.** Open **Project Settings → API Keys**, select the **Publishable and secret API keys** tab (choose **Create new API keys** if it offers that) and copy the **publishable** key, which starts with `sb_publishable_`. Supabase is retiring the legacy **anon** key by the end of 2026; the app still accepts one until then. The project URL is `https://<project-ref>.supabase.co`, where `<project-ref>` is the ID in the dashboard's address bar (`supabase.com/dashboard/project/<project-ref>`). Use the bare URL, not the `/rest/v1/` path. Never use a **secret** key (`sb_secret_…`) or the legacy **service_role** key: they bypass row-level security, so the app refuses them.
5. **Connect the app.** In LarpLess, open **Settings → Friends**, turn on **Friends** and **Use your own server**, and paste the URL into **Project URL** and the key into **Publishable key**. They are saved with the rest of the settings, so they survive rebuilds and relaunches. Turning **Use your own server** off clears them and goes back to the LarpLess server; turning **Friends** off goes back to fully local.
6. **Create an account.** Click **Friends** in the sidebar, choose **Create an account** and pick a username (3–20 letters, digits or underscores; it is saved in lowercase) and a password (8 or more characters, with a lowercase and an uppercase letter, a digit and a symbol).

## Development

Run these from `larpless/`.

Type-check:

```bash
npm run typecheck
```

Run the Jest suites (`__tests__/core`, `native`, `social`, `ui`):

```bash
npm test
```

Run the same suites against react-native-windows:

```bash
npm run test:windows
```

Clean previous macOS build products before a fresh native rebuild:

```bash
./scripts/clean-build.sh
```

Run this from `larpless/`. The cleanup script stops a running `LarpLess` app and removes `macos/build` plus matching Xcode `Focusline-*` DerivedData.

Build the Mac app only:

```bash
xcodebuild -workspace macos/Focusline.xcworkspace -scheme Focusline-macOS -configuration Debug build
```

**Driving the running app from the shell.** `scripts/js-eval.mjs` connects to Metro's inspector, evaluates JS inside the app and prints JSON. `globalThis.__FL` exposes the native facades, the stores, `applyFixture`, `config` and `__FL.ui` for reading the rendered UI:

```bash
node scripts/js-eval.mjs 8081 "__FL.pingRoundTrip()"
```

Stream the JS console for 20 s (RN 0.81 no longer prints it in the Metro terminal):

```bash
node scripts/js-eval.mjs 8081 --console 20
```

On macOS, native logs use `os.Logger` under the subsystem `com.larpless.app`:

```bash
log show --last 5m --style compact --predicate 'subsystem == "com.larpless.app"'
```

**Classifier bench.** `node scripts/bench-classifier.ts --model qwen3-vl:2b` scores the prompt against `bench/<expected>__<desc>.png`. If that folder is empty it renders 10 synthetic mock-ups instead and never captures the real screen. Add `--clean` to delete the images afterwards.

**Acknowledgements.** The in-app Acknowledgements page (Settings → About, and LarpLess → Acknowledgements on macOS) shows the licences of everything third-party the app ships. After changing npm dependencies, pods, fonts, models or vendored code, run `pod install` and then:

```bash
node scripts/acknowledgements.mjs
```

It reads the packages Metro actually bundles for macOS and Windows, the notices CocoaPods generates, and the hand-kept texts in `licenses/`, and writes `src/legal/acknowledgements.json`. The macOS CI build runs it with `--check` and fails when the file is out of date. The Windows build's native libraries (NuGet packages and what react-native-windows compiles in) are listed by hand in the script's `EXTRAS`, so update their versions there.

**Adding native code.** `macos/Focusline-macOS/Native/` is an Xcode *synchronized folder*: drop files in and they join the target, with no `project.pbxproj` edits. Resources are flattened into the bundle, so prefix every type and file name (`FLCapture…`, `FLShell…`). The one exception is the **Bundle MediaRemote adapter** run-script phase in `project.pbxproj`: it calls `macos/scripts/build-mediaremote-adapter.sh`, which builds `macos/vendor/mediaremote-adapter` with CMake and copies the framework and the perl launcher into the app's Resources.

**Adding native code on Windows.** Each module is one header in `windows/LarpLess/Native/` (`REACT_MODULE` / `REACT_METHOD` / `REACT_EVENT`). Include it in `LarpLess.cpp` and add a `ClInclude` to `LarpLess.vcxproj`. Files to ship with the app go in `windows/LarpLess/Assets/` as `<None … DeploymentContent="true">` items. To rebuild without the script (Metro already running), use `npx @react-native-community/cli run-windows --no-packager --logging`. Two quirks of the bridgeless runtime: `ReactContext::JSDispatcher()` is empty, so emit events directly (that's thread-safe), and blocking `.get()` on WinRT async calls must run off the UI (STA) thread.

**Website.** larpless.app lives in its own repository, [AlperErg/larpless-site](https://github.com/AlperErg/larpless-site). Its guide, privacy and terms pages render `GUIDE.md`, `PRIVACY.md` and `TERMS.md` from this repository's `main` at build time, and a change to them here triggers a new deploy (`.github/workflows/site-docs.yml`). Releasing the Mac app writes the update feed into a `larpless-site` checkout next to this repository (see `scripts/release-mac.sh`).

### Demo mode

- **⌥-click Start** (Alt-click on Windows) on Home, or ⌘K (Ctrl+K on Windows) → *Start demo session*: replays fixture chunks through the real store and floating panel.
- ⌘K / Ctrl+K → *Toggle demo fast mode*: short alert thresholds (20 s / 50 s instead of minutes). How often the screen is checked still follows the power profile.
- `node scripts/demo-social.mjs seed`: creates demo accounts with friendships and sample posts. Also `accept`, `request <user>` and `status`.

## Privacy

The [Privacy Policy](PRIVACY.md) and the [Terms of Use](TERMS.md) cover the app and the Friends service in full. In brief:

- Screen and webcam frames stay in memory only. They never go to disk, AsyncStorage, temp files, logs, or the network (except local Ollama).
- Snapshots, base64 strings, pixel buffers and `CGImage`s are never logged. Logs carry sizes and timings only.
- Only labels are persisted. Window titles are never stored.
- The now-playing title and artist stay inside the native panel (Swift on Mac, C++ on Windows). They are never sent to JS, logged or stored, and the macOS debug OCR scan skips the media strip. Settings keep only the on/off toggle and drop any key they don't know on load and on save.
- Album art for the now-playing strip is scaled to 96 px and kept in memory in the native panel only; it is never logged, stored or sent to JS.
- `privacy.framesStored` is the constant `0`.
- Nothing is captured during Pomodoro breaks or while you're away.

## License

Copyright (C) 2026 the LarpLess contributors.

LarpLess is free software under the [GNU Affero General Public License v3.0](LICENSE). The webcam model, Ultralytics YOLO11n, is AGPL-3.0, so the app as a whole is too. The screen models (Qwen3-VL through Ollama; SigLIP 2 and paraphrase-multilingual-MiniLM-L12-v2 in the on-device classifier) are Apache-2.0, and the fonts are OFL-1.1. Third-party notices are listed in the app under Settings → About → Acknowledgements, generated by `larpless/scripts/acknowledgements.mjs` from the texts in [`larpless/licenses/`](larpless/licenses/).
