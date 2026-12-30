<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="CloudStream Desktop Logo" width="96" height="96" />
  <h1>CloudStream Desktop</h1>
  <p><strong>Native CloudStream client for PC (Windows &amp; Linux) — stream movies, TV shows, anime, and Asian dramas with existing <code>.cs3</code> extensions, native 4K <code>libmpv</code> playback, Watch Together, and zero Android emulator required. Built with Rust &amp; Tauri v2.</strong></p>

  <p>
    <a href="https://github.com/hehewhy321-afk/cloudstream-desktop/actions/workflows/build.yml">
      <img src="https://github.com/hehewhy321-afk/cloudstream-desktop/actions/workflows/build.yml/badge.svg" alt="Build &amp; Test" />
    </a>
    <a href="https://github.com/hehewhy321-afk/cloudstream-desktop/releases">
      <img src="https://img.shields.io/github/v/release/hehewhy321-afk/cloudstream-desktop?include_prereleases&label=Release&color=f5b82e" alt="Latest Release" />
    </a>
    <a href="https://github.com/hehewhy321-afk/cloudstream-desktop/releases">
      <img src="https://img.shields.io/github/downloads/hehewhy321-afk/cloudstream-desktop/total?label=Downloads&color=22c55e" alt="Total Downloads" />
    </a>
    <a href="https://github.com/hehewhy321-afk/cloudstream-desktop/stargazers">
      <img src="https://img.shields.io/github/stars/hehewhy321-afk/cloudstream-desktop?style=flat&color=f5b82e" alt="GitHub Stars" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/License-GPL--3.0-blue.svg" alt="GPL-3.0 License" />
    </a>
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20Linux-181C22?logo=windows&logoColor=white" alt="Windows and Linux" />
    <img src="https://img.shields.io/badge/Built%20With-Rust%20%2B%20Tauri%20v2-orange" alt="Built with Rust and Tauri v2" />
  </p>

  <p>
    <a href="https://hehewhy321-afk.github.io/cloudstream-desktop/"><strong>Website</strong></a> ·
    <a href="https://github.com/hehewhy321-afk/cloudstream-desktop/releases"><strong>Download PC</strong></a> ·
    <a href="https://github.com/hehewhy321-afk/openstream/releases/latest"><strong>Android APK (OpenStream)</strong></a> ·
    <a href="#quick-start--first-time-setup-guide"><strong>Setup Guide</strong></a> ·
    <a href="#highlights--key-features"><strong>Highlights</strong></a> ·
    <a href="#adding-more-extensions--repositories"><strong>Repositories</strong></a> ·
    <a href="#faq"><strong>FAQ</strong></a> ·
    <a href="CHANGELOG.md"><strong>Changelog</strong></a>
  </p>
</div>

<br />

<div align="center">
  <img src="docs/screenshots/app-home.png" alt="CloudStream Desktop Home Screen on Windows and Linux" width="920" />
</div>

---

## What is CloudStream Desktop?

**CloudStream Desktop** brings the popular CloudStream Android `.cs3` extension ecosystem natively to **Windows 10/11 and Linux** — no BlueStacks, Windows Subsystem for Android (WSA), or Android emulator required. Powered by a lightweight **Rust + Tauri v2** desktop shell, a native **4K `libmpv` hardware-accelerated video player**, and a self-contained embedded JVM `.cs3` runtime, it lets you install standard `cloudstreamrepo://` repositories and stream movies, TV series, anime, Asian dramas, and cartoons straight from your PC.

> Looking for the repository directory, installation guide, and direct downloads? Visit the [**official CloudStream Desktop website**](https://hehewhy321-afk.github.io/cloudstream-desktop/).

---

## Quick Start & First-Time Setup Guide

Follow these four steps to go from download to streaming in under two minutes:

### Step 1 — Download from GitHub Releases

Grab the latest package for your OS from [**GitHub Releases**](https://github.com/hehewhy321-afk/cloudstream-desktop/releases):

| Platform | Package | Recommended Use |
|---|---|---|
| **Windows (x64)** | `CloudStream Desktop_<version>_x64-setup.exe` *(Recommended)* | Standard Windows installer with Start Menu shortcut & uninstaller (`currentUser` install — no admin required). |
| **Windows (x64)** | `CloudStream Desktop_<version>_x64_en-US.msi` | Standard Windows MSI installer. |
| **Windows (x64)** | `CloudStreamDesktop-windows-x86_64.exe` *(Portable)* | Single-file executable — copy anywhere and double-click. Extracts its runtime automatically on first launch. |
| **Linux (x64)** | `.AppImage` / `.deb` | Run the AppImage (`chmod +x` then launch) or install the `.deb` via `sudo apt install ./CloudStream*.deb`. |
| **Linux (x64)** | `CloudStreamDesktop-linux-x86_64` *(Portable)* | Single-file executable (`chmod +x` then run). |
| **Android (APK)** | [**OpenStream** `arm64-v8a` / `universal`](https://github.com/hehewhy321-afk/openstream/releases/latest) | Companion Android app with the same `.cs3` repositories, Rust 6× proxy, Media3 ExoPlayer, and Watch Stats. |

### Step 2 — Install & Launch

- **Windows Installer:** Run the `.exe` setup file and follow the prompts (no administrator rights needed).
- **Portable / Linux:** Run the executable directly. No manual Java, VLC, `mpv`, or Android emulator installation is required — everything is bundled.
- **First Launch:** Startup takes a couple of seconds while the self-contained runtime unpacks into your local app data folder. Every subsequent launch opens right away.

### Step 3 — Follow the In-App 3-Step Setup Guide

On your first launch, CloudStream Desktop opens a clean, guided 3-step setup popup:

1. **Choose Your Theme** — Pick **System**, **Dark**, or **Light** (you can switch anytime later).
2. **Configure DNS / ISP Bypass (Optional)** — Keep **System DNS**, or switch in one click to **Cloudflare `1.1.1.1`** or **AdGuard DNS** (encrypted DNS-over-HTTPS) to help bypass ISP domain blocks.
3. **Install at Least 1 Extension Plugin** — This is required so your Home screen has content to show:
   - Select **`Raghav Repo`** *(Recommended — pre-configured right in the setup guide)*.
   - Filter by category (**All**, **Movies**, **TV Series**, **Anime**, **Asian Drama**, **Cartoons**, **Live / Others**) or use the search bar.
   - Click **Install** on **`HDHub4u`** *(recommended starter plugin from Raghav Repo)* — or any other plugin you prefer.
   - Once at least one plugin is installed, click **Finish**.

### Step 4 — Start Streaming

- You will land directly on the **Home** screen with your newly installed provider's **Latest** movies, shows, and spotlight banner loaded automatically.
- Your active provider, volume level, theme, layout, and watch progress are saved across restarts.
- Want more sources later? Open **Extensions** in the sidebar, click a `cloudstreamrepo://` link from the [**Repository Directory**](https://hehewhy321-afk.github.io/cloudstream-desktop/), or replay the setup walkthrough anytime from **Guide & Help**.

---

## Highlights & Key Features

- **Full Existing `.cs3` Extension Support** — Run real CloudStream Android extensions (`repo.json`, `plugins.json`, `.cs3` DEX plugins, and `cloudstreamrepo://` deep links) natively on Windows and Linux without an Android emulator.
- **Zero Prerequisites for End Users** — Release builds embed the UI, Rust streaming proxy, `.cs3` runtime (`cs3-runtime-all.jar`), minimized `jlink` Java runtime, and native playback engine inside a **single standalone executable** or **installer**.
- **Native 4K Hardware Player (`libmpv`) & Turbo Streaming** — Smooth 4K/10-bit/HDR playback with hardware acceleration (`D3D11VA` on Windows), up to **6× parallel Range prefetching**, adaptive buffering, dual/multi-audio dubbed language selection, and an automatic built-in **Web Player (`hls.js` + HTML5)** fallback.
- **Smart Playback Controls** — **Skip Opening / Intro / Recap / Credits** overlays (powered by chapters, AniSkip, and IntroDB), **Auto Next Episode** countdown card, **Picture-in-Picture Popup Overlay** mode, 10-second cursor-idle HUD, custom subtitle styling & delay, resume-from-last-position, and keyboard shortcuts (`Space`, `Left/Right`, `Up/Down`, `M`, `F`, `Esc`).
- **Watch Together (P2P & LAN Sync)** — Host or join synchronized watch parties using Internet P2P room codes (`CS-XXXXXX`) or a local Wi-Fi Rust WebSocket hub with live chat, quick emoji reactions, and latency readout inside the player.
- **4 Cinema Layouts & Themes** — Switch between **Editorial Bento** *(default)*, **Serivia**, **Streamline Top-Nav**, and **Floating Dock**, paired with **System**, **Light**, and **Dark** themes, seamless shimmer loading, actor/cast details, **Recommended For You**, and **Favorites** management.
- **Built-In ISP Bypass, External Players & LAN Casting** — 1-click **Cloudflare `1.1.1.1`** / **AdGuard** DNS-over-HTTPS, per-extension custom mirror domains, HTTP proxy settings, **Cast To** LAN stream URLs for Smart TVs/mobile players, and external `mpv`/`VLC` launch with progress sync.
- **Cross-Provider "Find Better Sources" & Auto-Fallback** — Search other enabled `.cs3` extensions in parallel from Details, the Stream Extractor, or inside the Player Sources drawer, with automatic failover when a provider returns dead links.
- **Airing Calendar & New Episode Tracker** — Login-free weekly TV & anime airing schedule powered by TVMaze and AniList for your Library and Watching lists, complete with reminder toggles and quick navigation.
- **Real-Time GPU Upscaling & Pro `libmpv` Controls** — Embedded **Anime4K Fast**, **Anime4K HQ**, and **Cinema Sharp (CAS)** GLSL shaders, Brightness/Contrast/Saturation/Gamma/Hue picture controls, Deinterlace, **21:9 Ultrawide Auto-Crop**, Sleep Timer (`15/30/45/60 min` or end of episode), and clean **`F12` Frame Screenshots**.
- **Zero-Account Cross-Device Sync** — Conflict-free latest-wins merge sync across profiles, watch history, favorites, and collections via a shared folder (**OneDrive / Google Drive / Syncthing**) or direct **LAN QR Pairing** (`cssync://`) between PCs.
- **Watch Stats & Activity Insights** — Local SQLite profile stats dashboard featuring total watch hours, 7-day activity chart, binge streaks, completion rate, top genres & favorite actors, unlocked milestones, most-watched leaderboard, and shareable recap cards.
- **Automatic In-App Updates** — Checks GitHub Releases automatically, shows changelogs in-app, and lets you download & install updates in one click.

---

## Android Companion App — OpenStream

On Android? Use [**OpenStream**](https://github.com/hehewhy321-afk/openstream) (`dev.openstream.mobile`), our dedicated open-source Android sibling built with Rust, Tauri v2, Kotlin, and Media3 ExoPlayer:

- **Full `.cs3` & Repo Parity:** Supports the exact same `cloudstreamrepo://`, `openstreamrepo://`, and `cs3repo://` repositories plus Stremio add-ons.
- **Highlights:** Apple Liquid Glass UI, 6× parallel streaming proxy, instant 4K MKV seeking, Mascot profiles, Watch Stats, Upcoming Calendar, Universal Cast (Chromecast + DLNA), offline downloads, and Watch Together.
- **Download APKs:** Grab [`arm64-v8a`](https://github.com/hehewhy321-afk/openstream/releases/latest) *(~16 MB, recommended)*, `universal`, `armeabi-v7a`, or `x86_64` from [**OpenStream Releases**](https://github.com/hehewhy321-afk/openstream/releases/latest) or the [**CloudStream Desktop Website**](https://hehewhy321-afk.github.io/cloudstream-desktop/#android).

> See [CHANGELOG.md](CHANGELOG.md) for detailed release notes per version.

---

## Why CloudStream Desktop vs. Android Emulators?

| Feature | CloudStream Desktop (Native PC) | Android Emulator (BlueStacks / WSA) |
|---|---|---|
| **Startup & RAM Footprint** | Lightweight native Rust + Tauri v2 app; opens in seconds | Heavy VM overhead; several GB of idle RAM |
| **4K & HDR Playback** | Native `libmpv` + GPU hardware decode (`D3D11VA`) & multi-audio | Emulated video decode; prone to stutter and high CPU usage |
| **Keyboard & Mouse UX** | Built for desktop — shortcuts, hover scrubbing, popup overlay | Touch-first mobile UI mapped to mouse clicks |
| **Setup Effort** | Install & pick a plugin (`Raghav Repo` → `HDHub4u`) | Install emulator, sideload APK, configure virtual controls |
| **Desktop Extras** | Watch Together (`CS-XXXXXX`), LAN Cast, auto-updater, 4 layouts | Not natively integrated |

---

## Adding More Extensions & Repositories

You can manage and discover repositories directly inside the **Extensions** page or on the web:

- **Pre-Configured Starter Repo:** **`Raghav Repo`** (`cloudstreamrepo://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/repo.json`) — recommended starter plugin: **`HDHub4u`**.
- **More Curated Starter Repos:** **Phisher Repo** and **CSX / Megix** are built into the setup guide and Suggestions tab.
- **Browse All Repositories:** Search and filter community repos with 1-click **`cloudstreamrepo://`** deep-link install on the [**CloudStream Desktop Website**](https://hehewhy321-afk.github.io/cloudstream-desktop/) or explore the [**CloudStream Extensions Wiki**](https://cloudstream.miraheze.org/wiki/List_of_extensions).
- **Local `.cs3` Import:** Import any downloaded `.cs3` plugin file straight from disk inside **Extensions**.

---

## Architecture

| Component | Path | Responsibility |
|---|---|---|
| **Desktop UI** | [`src/`](src/) | React 19, TypeScript, Tailwind CSS v4, 4 layout presets, `hls.js` fallback player, Watch Together UI, Onboarding Guide, and App Settings. |
| **Tauri Shell** | [`src-tauri/`](src-tauri/) | Native window host, IPC commands, `libmpv` native 4K player controller, embedded runtime self-extractor, `cloudstreamrepo://` deep-link handler, auto-updater, and external player launcher. |
| **Core Engine** | [`crates/cs-core/`](crates/cs-core/) | Canonical models, cross-platform paths, bundled SQLite (`rusqlite`), repository/`cloudstreamrepo://` parser, `.cs3` validator, and async downloader. |
| **Stream Proxy** | [`crates/cs-proxy/`](crates/cs-proxy/) | Local `127.0.0.1:0` `axum` server with Turbo multi-connection Range prefetching, DoH ISP bypass, HLS playlist rewriting, header/`Referer` forwarding, LAN Watch Together WebSockets, image proxy, and `.srt`/`.ass` → WebVTT conversion. |
| **Sidecar Bridge** | [`crates/cs-bridge/`](crates/cs-bridge/) | Subprocess lifecycle manager & multiplexed NDJSON JSON-RPC 2.0 client with `CREATE_NO_WINDOW` on Windows and crash auto-restart. |
| **`.cs3` JVM Runtime** | [`cs3-runtime/`](cs3-runtime/) | Self-contained Gradle 9.2.1 Kotlin/JVM sidecar translating `.cs3` `classes.dex` via `dex2jar`, shimming `com.lagradost.cloudstream3.*` & `android.*`, and running plugins in isolated `URLClassLoader`s. |
| **Website & Repo Directory** | [`website/`](website/) | Static landing page, installation guide, downloads, FAQ, and searchable repository directory deployed to GitHub Pages. |

---

## Building from Source

### Prerequisites
- **Rust** (`1.93+` via `rustup`)
- **Node.js** (`22+`) & `npm`
- **JDK** (`17–25`, e.g., Eclipse Temurin JDK 21 or 25) with `jlink` — no global Gradle needed (`cs3-runtime/` includes Gradle 9.2.1 wrapper)
- **Linux only (Debian/Ubuntu):**
  ```bash
  sudo apt-get update && sudo apt-get install -y \
    libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
    libssl-dev libxdo-dev build-essential curl wget file patchelf zip
  ```

### Development Mode
```powershell
# 1. Build the JVM extension runtime JAR
cd cs3-runtime
.\gradlew.bat fatJar   # Linux: ./gradlew fatJar
cd ..

# 2. Install frontend packages & launch Tauri dev window
npm install
npx @tauri-apps/cli@2 dev
```

### Build True Single-File Release & Installers
**Windows (PowerShell):**
```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-release.ps1
```
Produces:
- `dist-portable/CloudStreamDesktop.exe` (single-file standalone executable)
- `target/release/bundle/nsis/CloudStream Desktop_<version>_x64-setup.exe`
- `target/release/bundle/msi/CloudStream Desktop_<version>_x64_en-US.msi`

**Linux:**
```bash
chmod +x scripts/build-release.sh
./scripts/build-release.sh
```

### Run Test Suites
```powershell
cd cs3-runtime && .\gradlew.bat test fatJar && cd ..
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
npx tsc --noEmit && npm run build
```

---

## FAQ

<details>
<summary><strong>Can I run CloudStream on Windows or Linux without an Android emulator?</strong></summary>

Yes. CloudStream Desktop runs real CloudStream `.cs3` extensions natively on Windows 10/11 and Linux via an embedded JVM runtime and Rust backend — no BlueStacks, WSA, or emulator needed.
</details>

<details>
<summary><strong>Do I need to install Java, VLC, or mpv manually?</strong></summary>

No. Release installers and portable builds bundle the minimized `jlink` Java runtime, `.cs3` engine, and built-in playback engine. External players like `mpv` and `VLC` are optional.
</details>

<details>
<summary><strong>Which repository and plugin should I install first?</strong></summary>

In the first-launch Setup Guide, select **`Raghav Repo`** *(recommended and pre-configured)* and install **`HDHub4u`** (or any other plugin from the category tabs). You can add more repositories like **Phisher Repo** or **CSX / Megix** anytime afterward from **Extensions**.
</details>

<details>
<summary><strong>Some sources fail to load or appear blocked by my ISP. How do I fix that?</strong></summary>

Open **Settings → Network** (or Step 2 of the Setup Guide) and switch DNS to **Cloudflare `1.1.1.1`** or **AdGuard DNS** (DNS-over-HTTPS). You can also configure custom mirror domains inside each plugin's settings or set an HTTP proxy.
</details>

<details>
<summary><strong>Does it support 4K video, dubbed audio tracks, and popup mode?</strong></summary>

Yes. The native `libmpv` player supports hardware-accelerated 4K/10-bit/HDR playback, multi-audio dubbed language switching, subtitle customization, Skip Intro/Opening/Recap overlays, Auto Next Episode, and a floating Picture-in-Picture popup overlay mode.
</details>

---

## Contributing & License

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines and [LICENSE](LICENSE) (GNU GPL v3.0).

## Disclaimer

CloudStream Desktop is a standalone media player and extension host shell. It does **not** bundle, host, or distribute any copyrighted media content. Users are solely responsible for the third-party repositories and `.cs3` extensions they choose to install and use.
