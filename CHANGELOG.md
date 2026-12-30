# Changelog

All notable changes to **CloudStream Desktop** are documented in this file.

## [0.3.1] - 2026-12-31

### Fixed & Improved
- **Expanded `.cs3` Compatibility Tooling (`CoreExtractors.kt`, `CompatibilityScanner.kt`, `WebViewCrypto.java`, `ExtensionsPage.tsx`, `src/utils/format.ts`):**
  - Added core extractor aliases (`PixelDrain`, `GoFile`, `HubCloud`, `GDFlix`, `Streamlare`, `Sendvid`, `Vidoza`, `YourUpload`, `OkRu`, `SibNet`, `Rabbitstream`, `Megacloud`, `Vidplay`, `Mcloud`, `Chillx`, `VidSrcExtractor`, `StreamSB`, `DoodStream`) under `com.lagradost.cloudstream3.extractors`.
  - Added an ASM bytecode preflight scanner (`CompatibilityScanner`) on translated `.cs3` JARs to log missing CloudStream/Android/Gson classes and methods to Engine Logs.
  - Added friendly plugin install/load error formatting (`formatPluginError`) and a dismissible error banner in Extensions with one-click **Copy Details** and **Engine Logs** actions.
  - Added a JVM-backed `crypto.subtle` (`SHA-1`/`SHA-256`/`SHA-384`/`SHA-512`, `HMAC`, `AES-GCM`, `AES-CBC`), `crypto.getRandomValues`, `TextEncoder`/`TextDecoder`, and `atob`/`btoa` polyfill for headless `WebView` JS execution.
- **Fixed `Piratexplay` & `BasePlugin` Install Failure (`Plugin.kt`, `Cs3Loader.kt`, `CoreExtractors.kt`, `RpcDispatcher.kt`):** Moved `registerMainAPI`, `registerExtractorAPI`, `openSettings`, `__filename`, and `reload()` onto `BasePlugin`, added `com.lagradost.cloudstream3.extractors` base classes (`Filesim`, `VidStack`, `StreamWishExtractor`, `VidhideExtractor`, `FileMoon`, `DoodLaExtractor`, `MixDrop`, `StreamTape`, `Voe`, etc.), and unwrapped `InvocationTargetException` in JSON-RPC errors so root causes are surfaced cleanly.
- **Fixed Home Screen Crash After Installing Extensions (`src/pages/HomePage.tsx`):** Moved hero metadata enrichment `useEffect` and `filterAndSortItems` `useCallback` above the empty-provider early return so React hook order never changes when transitioning from `0` to `1+` providers (fixes *"Something went wrong"* / Error #310 requiring multiple clicks or Reload App).
- **Fixed `AniChan` Stream Extraction Hang & Added Headless WebView Shims (`cs3-runtime/src/main/java/android/webkit/`, `androidx/appcompat/app/AlertDialog.java`, `RpcDispatcher.kt`):** Added headless shims for `WebView`, `WebViewClient`, `WebChromeClient`, `WebSettings`, `CookieManager`, `ValueCallback`, `JavascriptInterface`, and `AlertDialog` so WebView-probing plugins never throw `NoClassDefFoundError` or hang indefinitely. Bounded `loadLinks` with a 22s timeout so stalled plugins fall back cleanly.
- **Fixed Common `.cs3` Internal Runtime Errors (`cs3-runtime/`):**
  - Bundled `com.google.code.gson:gson:2.11.0` (fixes `NoClassDefFoundError: com/google/gson/JsonParser` in `AniKoto Anime` and other Gson plugins).
  - Added `logoUrl` property to `LoadResponse` and all concrete subclasses (fixes `NoSuchMethodError: AnimeLoadResponse.setLogoUrl` in `RaghavAnime(Kitsu)`).
  - Updated `MainAPI.fixUrl` to preserve raw JSON strings (`{...}` / `[...]`) used as episode/channel data URLs (fixes `Elite Streams`).
  - Added `Coroutines.ioSafe(receiver, ...)`, `main(receiver, ...)`, `ioWorkSafe`, and `ioWork` overloads matching Android CloudStream bytecode (fixes `MegaProvider`).
- **Live Plugin Working / Health Status Chips (`crates/cs-core/src/models.rs`, `src-tauri/src/commands.rs`, `ProviderStatusChip.tsx`, `ExtensionsPage.tsx`, `TopBar.tsx`, `HomePage.tsx`):** Added `check_providers_health` command and color-coded status chips (`Working · ms`, `Empty`, `Error`, `Not Loaded`, `Untested`) on installed extension cards and in the Top Bar provider switcher, with a **Check Working Status** button and automatic real-time updates when browsing Home.

## [0.3.0] - 2026-12-31

### OpenStream Android Companion Integration
- **Website & README Android APK Downloads (`website/index.html`, `website/app.js`, `README.md`):** Added a live-hydrated **OpenStream for Android (`.apk`)** download section (`arm64-v8a`, `universal`, `armeabi-v7a`, `x86_64`) pulled directly from `hehewhy321-afk/openstream` GitHub Releases, an Android OS-aware hero download button, a **5. Android (OpenStream)** setup tab, and README documentation highlighting `.cs3` parity.

### Major New Features
- **Cross-Provider "Find Better Sources" & Auto-Fallback (`src-tauri/src/commands.rs`, `StreamExtractorModal.tsx`, `DetailsPage.tsx`, `VideoPlayer.tsx`):** Added `find_cross_provider_sources` to query enabled `.cs3` plugins in parallel and merge deduplicated quality-sorted streams. Added **Other Providers** buttons in Details, Stream Extractor, Player Sources drawer, and Playback Error card, plus automatic failover when a provider returns zero playable links.
- **Airing Calendar & New Episode Tracker (`src-tauri/src/metadata.rs`, `AiringCalendarModal.tsx`, `TopBar.tsx`, `CommandPalette.tsx`):** Login-free weekly TV & anime schedule powered by **TVMaze** and **AniList** for shows in your Favorites and Watching list, complete with **NEW** badges, reminder toggles, and quick navigation.
- **Real-Time GPU Upscaling & Pro `libmpv` Video Controls (`src-tauri/src/shaders.rs`, `native_player.rs`, `PlayerVideoFxDrawer.tsx`, `VideoPlayer.tsx`):** Added embedded **Anime4K Fast**, **Anime4K HQ**, and **Cinema Sharp (CAS)** GLSL shaders, Brightness/Contrast/Saturation/Gamma/Hue sliders, **Deinterlace** toggle, **21:9 Ultrawide Black-Bar Crop**, **Sleep Timer** (`15m` / `30m` / `45m` / `60m` / `End of Episode`), and clean **`F12` Frame Screenshots**.
- **Zero-Account Cross-Device Sync (`crates/cs-core/src/db.rs`, `crates/cs-proxy/src/server.rs`, `SyncSettingsSection.tsx`):** Added conflict-free latest-`updated_at`-wins merge sync (`merge_sync_bundle`) across profiles, repos, favorites, watch history, and collections via a **shared folder** (OneDrive/Google Drive/Syncthing with optional auto-sync on launch/exit) or **PIN-protected LAN pairing** (`cssync://`).
- **Watch Stats & Activity Insights (`src/utils/watchStats.ts`, `WatchStatsModal.tsx`):** Local SQLite stats dashboard aligned with OpenStream Android — total hours watched, 7-day activity chart, current/longest binge streaks, completion rate, peak time of day, lazily enriched **Top Genres & Favorite Actors**, **Milestones & Badges**, **Most Watched** leaderboard, and shareable 1080×1350 PNG recap cards.

### Home Screen Cinematic Redesign & Feature Expansion (since v0.2.10)
- **Edge-to-Edge Widescreen Hero & Cleaner Home Screen (`src/pages/HomePage.tsx`, `src-tauri/src/metadata.rs`):**
  - Replaced the boxed blurred-poster hero with a full-bleed `clamp(280px, 42vh, 420px)` 16:9 widescreen hero fetching real Cinemeta backdrops & transparent title logos, bleeding smoothly into the page background so the first poster row peeks above the fold.
  - Replaced the cramped Bento right-hand panel with a dedicated borderless **16:9 Continue Watching** shelf directly below the hero.
  - Simplified hero metadata to a single clean tagline line (`Year • Genres • Runtime • ★ • Quality Pill`) with primary **Play**, quiet **More Info**, and **Heart**.
  - Added optional **Unified Home Mode** (Cinemeta trending/top-rated cross-provider catalog that resolves streams across enabled `.cs3` extensions when opened) and a **Surprise Me** randomizer button.
- **Netflix-Style Hover Preview Cards (`src/components/HoverPreviewPopover.tsx`, `MediaCard.tsx`):** Portal-rendered viewport-clamped preview cards after a short hover showing 16:9 artwork, quality badge, lazy-enriched plot snippet & genres, and quick **Play**, **Favorite**, **+ Collection**, and **Details** actions.
- **Global Command Palette (`Ctrl+K`) (`src/components/CommandPalette.tsx`, `TopBar.tsx`):** Instant fuzzy search across Quick Actions (Surprise Me, Unified Home toggle, Profiles, Layouts, Theme), Providers, Continue Watching, Favorites, Collections, and live global search.
- **Amazon Prime-Style In-Player X-Ray (`src/components/PlayerXRayOverlay.tsx`, `VideoPlayer.tsx`):** Automatically displays cast photos, character roles, director, rating, genres, and plot when paused (toggleable via `X` key or HUD button, configurable in Settings).
- **Seek-Bar Frame Thumbnail Previews (`crates/cs-proxy/src/media_probe.rs`, `server.rs`, `VideoPlayer.tsx`):** Added LRU-cached 10s-bucketed `/stream/{session_id}/thumb?t=<sec>` endpoint powered by `ffmpeg` to show preview frames while hovering or scrubbing the seek bar.
- **Live Audio Sync Offset (`±ms`), Night Mode (DRC) & 5-Band Equalizer (`src/components/PlayerAudioFxDrawer.tsx`, `native_player.rs`, `VideoPlayer.tsx`):** Live `audio-delay` & `lavfi=[acompressor, highpass, equalizer]` filters in `libmpv` plus Web Audio API (`DynamicsCompressorNode` + 5 `BiquadFilterNode`s) fallback with presets (**Flat**, **Cinema**, **Voice Boost**, **Bass Boost**, **Late Night**).
- **Multi-User Profiles & Kids Mode (`crates/cs-core/src/db.rs`, `ProfileSwitcherModal.tsx`, `AppContext.tsx`):** Separate watch history, favorites, and collections per profile with optional PIN locks and automatic NSFW/adult filtering in Kids Mode.
- **Custom Collections / Playlists & "Surprise Me" Picker (`LibraryPage.tsx`, `DetailsPage.tsx`, `SurpriseMeModal.tsx`):** Create mood playlists, add titles from cards or details pages, export/import shareable collection JSON, and pick unplayed titles with the dice randomizer.
- **Smart Offline Storage & Auto-Download Next Episodes (`db.rs`, `VideoPlayer.tsx`, `SettingsPage.tsx`):** Optionally auto-download the next `1–2` upcoming episodes at 50% playback, auto-delete watched downloads at 90%, and enforce a configurable offline GB storage limit.
- **Discord Rich Presence, Media Keys & System Tray (`src-tauri/src/presence.rs`, `main.rs`, `VideoPlayer.tsx`):** Cross-platform Discord IPC presence (Windows named pipe / Linux Unix socket), OS `navigator.mediaSession` hardware key support, and optional minimize-to-tray with quick **Play / Pause** controls.
- **Home Screen Polish & Issue Fixes:**
  - **Edge-to-Edge Hero Proxy & Error Fallback (`HomePage.tsx`):** Dedicated `EdgeHeroSlide` uses proxied backdrop/poster images and resets error states cleanly so `Referer`-protected posters and missing backdrops/logos always render sharply.
  - **Cleaner Top Bar & Help `Ctrl+K` Pill (`TopBar.tsx`):** Replaced search-icon `Ctrl+K` pill with **`HelpCircle` + `Ctrl+K`**, and removed redundant Layout & Theme buttons from the top bar (still available in Settings and `Ctrl+K`).
  - **X-Ray Icon & Seek-Bar Frame Thumbnails (`PlayerXRayOverlay.tsx`, `VideoPlayer.tsx`, `media_probe.rs`, `server.rs`):** Switched X-Ray icon to `ScanEye`, accelerated seek-bar thumbnail previews via warm local `/stream/{id}/raw` (and HLS `?noprefetch=1`) keep-alive proxy passthrough (bypassing cold TLS handshakes and keeping `TurboPrefetcher`'s cursor untouched), keyframe-only audio/sub-skipped decoding (`-an -sn -dn -skip_frame nokey -fflags +fastseek+nobuffer+discardcorrupt -probesize 256k` with single deeper-probe fallback), in-flight request deduplication, automatic next-bucket background pre-warming, and `60ms` hover debounce with seamless cross-frame preview loading.
  - **Scrollable Home Category & Filter Action Bar (`HomePage.tsx`, `HomeFilterModal.tsx`):** Made the Home category/action bar smoothly horizontally scrollable with vertical-to-horizontal wheel scroll, subtle left/right overflow chevron controls, and a pinned right-side action cluster (`Unified`/`Provider`, `Surprise`, `Filter`, `Refresh`) so options never clip on narrower viewports.
  - **Removed Duplicate Details Back Button (`TopBar.tsx`):** Hid the redundant top-left Top Bar Back button on Movie/Show Details screens where `DetailsPage` already renders its own Back button above the poster.
  - **Sleek Continue Watching Progress Bar (`HomePage.tsx`):** Overlaid a thin `3px` glowing progress bar directly along the bottom edge of each 16:9 Continue Watching thumbnail.
  - **Advanced Discovery Filter Modal (`HomeFilterModal.tsx`, `HomePage.tsx`):** Added a **Filter** button beside **Surprise** with niche presets (`4K Gems`, `No Cam / HD Only`, `Recent Hits`, `Hidden Classics`), content types, multi-select genres, quality tiers, Hide CAM toggle, audio/language/dub filter, year range, min rating, and sorting.
  - **Multi-Section Smart Recommendations (`metadata.rs`, `DetailsPage.tsx`):** Replaced the single *More Like This* row with distinct deduplicated shelves: **More Like `<Title>`**, **Starring `<Lead Actor>`**, **More `<Genre>` Picks**, **`<Genre 2>` Favorites**, and **Top Rated Around `<Year>`**.
  - **Removed Manual Cloud Watch Sync:** Removed manual token-based Trakt/Simkl/AniList/MAL forms and `sync.rs` to keep settings clean and focused on **Profiles & Integrations**.
- **CI/CD Hardening (`.github/workflows/build.yml`):** Added `cargo clippy --workspace --all-targets -- -D clippy::correctness` to the cross-platform Linux & Windows CI pipeline.

### Android-Style Quality Badge Pills on Posters & Thumbnails
- **Upgraded `.cs3` Quality Parsing, URL Inference & Verified Cache (`Models.kt`, `MainAPI.kt`, `RpcModels.kt`, `qualityBadge.ts`, `VideoPlayer.tsx`):** Added `WebDL`, `Telesync`, `Telecine`, and `SDR` `SearchQuality` entries, checked cam/theatrical tiers *before* resolution, fixed `HDRip` false-matching `HDR`, added strict title & URL-slug inference (`inferQualityFromTitle`, `inferQualityFromUrl`), persisted verified stream quality per title (`cs_known_quality_v1`), and bumped home cache key to `cs_home_cache_v2`.
- **Color-Coded Semantic Quality Pills (`src/utils/qualityBadge.ts`, `src/components/QualityBadge.tsx`):** Added unified badge resolver and crisp high-contrast pills across tiers — **Ultra** (`4K`, `4K UHD`, `HDR` in gold), **High** (`BluRay`, `1080p` in emerald), **Standard** (`WEB-DL`, `WEB`, `HD`, `HQ` in sky blue), **Low** (`DVDRip`, `DVD`, `SD` in slate), and **Cam/TS** (`CamHD`, `HDTS`, `CamRip`, `CAM`, `TS`, `TC`, `WP` in rose).
- **Consistent Coverage Across All Media Surfaces (`MediaCard.tsx`, `HomePage.tsx`, `DetailsPage.tsx`):** Rendered quality badge pills on every poster grid/shelf card, Hero Spotlight metadata pills and framed poster cards, `serivia` peek cards, `bento` Up Next thumbnails, and the Details page poster (respecting the existing **Settings → Show Quality & Dub Badges** toggle).

## [0.2.10] - 2026-12-24

### Low-RAM Optimizations (Zero Streaming Regression)
- **Bounded `cs-proxy` Stream, HLS & Subtitle Buffers (`crates/cs-proxy/src/server.rs`, `turbo_stream.rs`):** Evict oldest entries beyond `2` active stream sessions and `16` subtitle sessions, add `clear_media_sessions()`, cap `TurboPrefetcher` at `32 MiB` (keeping all **6 parallel workers** intact), tighten HLS segment cache to `16 MiB` (`8 MiB` max single segment), and enforce strict `read_bounded_bytes` + immediate rejection of full-body `200 OK` responses on Range requests so rogue servers can never pin gigabytes in RAM.
- **Tuned `libmpv` Demuxer, 10-bit Frame Pools & Working-Set Trim (`src-tauri/src/native_player.rs`, `commands.rs`, `VideoPlayer.tsx`):** Tuned demuxer budgets (`48 MiB + 12 MiB` Auto, `64 MiB + 16 MiB` Turbo, `24 MiB + 8 MiB` Saver, `demuxer-readahead-secs=30`, `demuxer-donate-buffer=no`, `demuxer-mkv-subtitle-preroll=no`), tightened frame-pool & GPU surface caps without quality loss (`vd-lavc-threads=4`, `hwdec-extra-frames=3`, `fbo-format=rgb10_a2`, `vd-lavc-dr=no`, applying `FAST_MPV_OPTIONS` before explicit limits), added `release_player_memory` (Windows `SetProcessWorkingSetSize` trim + proxy cleanup on close), trimmed `hls.js` web fallback buffers, and surfaced live video codec / `hwdec` / pixel-format diagnostics in the player stream-speed hover tooltip and `<data_dir>/player-diag.json`.
- **Lean JVM Sidecar (`crates/cs-bridge/src/lib.rs`, `crates/cs-core/src/models.rs`, `RpcDispatcher.kt`):** Switched the `.cs3` sidecar to `-XX:+UseSerialGC -Xms16m -XX:MinHeapFreeRatio=5 -XX:MaxHeapFreeRatio=15 -XX:MaxMetaspaceSize=96m` with a `256 MB` default max heap and rate-limited background `System.gc()` after plugin listing to return startup heap aggressively.
- **Lighter WebView2 GPU Layers (`src/pages/HomePage.tsx`, `src/components/ProxiedImage.tsx`):** Keep only the active + outgoing hero slide mounted during crossfades and add `decoding="async"` to lazy poster images.

### Skip Opening / Skip Recap / Skip Credits & Auto Next Episode Overlays
- **Multi-Source Skip Timestamp Detection (`src-tauri/src/metadata.rs`, `src-tauri/src/native_player.rs`):** Added `get_skip_segments` combining embedded MKV/MP4 video chapters (`libmpv` `chapter-list`), **AniSkip** (`api.aniskip.com` with **AniList GraphQL** MAL ID lookup for anime), and **IntroDB** (`api.introdb.app` with Cinemeta IMDb ID fallback for TV series and movies) with in-memory TTL caching and fail-soft timeouts.
- **Floating Player Skip Pill & Timeline Markers (`src/components/VideoPlayer.tsx`):** Automatically displays a non-intrusive bottom-right **Skip Opening / Skip Intro / Skip Recap / Skip Credits** overlay button during detected segments (also triggered by pressing `S`), highlights segment ranges on the seek bar, and keeps time tracking active smoothly even while the HUD is hidden.
- **Auto "Next Episode" Ending Overlay Card (`src/components/VideoPlayer.tsx`):** Shows an **Up Next** card automatically during detected ending/credits segments or in the final 35s of an episode, with a 10s auto-play countdown (when **Auto-Play Next** is enabled), instant **Next Episode** button, and **Watch Credits** dismiss button.
- **Session Metadata Propagation:** Threaded `tvType` and `externalIds` through `ResumeTarget`, `PlaybackSession`, `StreamExtractorModal`, `DetailsPage`, `HomePage`, and `App.tsx` so `.cs3` provider IMDb/MAL IDs resolve instantly.

## [0.2.9] - 2026-12-23

### Seamless Shimmer Loading, Instant Startup Speedups & Guided First-Run Plugin Installer
- **Shimmer Card Skeletons on Home & Startup (`src/pages/HomePage.tsx`, `src/index.css`):** Replaced the startup **"Starting CloudStream"** loading card and the **"Loading home feed from ..."** spinner screen with theme-aware shimmering skeleton cards matching the active layout (**Editorial Bento**, **Floating Dock**, **Top-Nav**, and **Classic Cinema**), category pills, and poster grid.
- **No Auto-Open Startup Popup for Existing Users & Guided First-Run Plugin Installer (`src/components/OnboardingGuideModal.tsx`):** Returning users (or users who already have at least 1 plugin installed) never see the startup modal. On a true first launch with 0 plugins, Step 3 now renders a direct, categorized plugin browser (**All**, **Movies**, **TV Series**, **Anime**, **Asian Drama**, **Cartoons**, **Live / Others**) with repository tabs, live search, and one-click **Install** directly inside the popup — requiring at least 1 installed plugin before **Start Watching** unlocks (with a **Continue Offline** fallback if network loading fails).
- **Instant Startup & Home Feed Speedups:**
  - **SWR Home Feed Cache (`src/pages/HomePage.tsx`):** Cached recent Home feeds in `localStorage` (`cs_home_cache_v1`) so repeat launches paint the Hero and Cards instantly on frame 1 while refreshing silently in the background.
  - **Progressive Streaming Sections (`RpcDispatcher.kt`, `state.rs`, `HomePage.tsx`):** Streamed each Home section to the UI as soon as it resolves (`homeSectionFound` / `"home-section-found"`), lowered per-section timeout from `20s` to `10s`, and capped `sequentialMainPageDelay` at `200ms`.
  - **Priority-First Plugin Loading & Faster JVM Boot (`state.rs`, `Cs3Loader.kt`, `cs-bridge`):** Loaded the last active provider's plugin first and deferred secondary plugins to a background task, added a `.fingerprint` fast-path cache in `Cs3Loader.kt` to skip re-reading/re-hashing cached `.cs3` JARs on boot, and enabled C1 fast-startup JIT (`-XX:+TieredCompilation -XX:TieredStopAtLevel=1`).
  - **Zero-IPC Image Proxy URLs (`tauri.ts`, `useProxiedImage.ts`, `commands.rs`):** Added `get_proxy_base_url` + synchronous client-side `URL_SAFE_NO_PAD` encoding so poster `<img>` tags start fetching immediately instead of firing dozens of IPC calls.
  - **Reduced Startup Contention (`HomePage.tsx`, `AppContext.tsx`):** Deferred background recommendation fetches until after Home finishes loading and avoided restarting active Home fetches when secondary plugins finish registering.

## [0.2.8] - 2026-12-19

### Searchable 42-Repo Directory, Redesigned Homepage Ecosystem & Single-Instance Deep Linking
- **Single-Instance & Auto-Registered Deep Linking (`tauri-plugin-single-instance`):** Clicking `cloudstreamrepo://` or `cs3repo://` links now focuses the already-open CloudStream Desktop window (no duplicate instance!) and opens the repository preview modal with auto-fetch and one-click install. Both schemes auto-register cleanly on startup (HKCU on Windows, `xdg-mime` on Linux).
- **Searchable 42-Repository Website Directory (`website/repos.html`):** Added a dedicated filterable directory indexing **42 repositories** and **646 extensions** across 12 languages with live search, status pills, language filter, sort selector, **Direct Install**, **Copy Link**, shortcode copy, raw JSON copy/view, and source links.
- **Redesigned Homepage `04 / Community Ecosystem` Section:** Replaced static links with an interactive dark-on-amber showcase displaying featured repositories directly on the homepage with live search across all 42 repos, filter pills, expandable extension tags, **Direct Install**, **Copy Link**, **Raw JSON**, and source links.

## [0.2.7] - 2026-12-18

### Homescreen Hero Banner Fix & Bundled JRE `jdk.zipfs` Support (`#1`)
- **Fixed Homescreen Hero Banner Displaying Only Blur (`src/pages/HomePage.tsx`):** Added `absolute inset-0 pointer-events-none select-none` positioning to backdrop `<img>` elements in `HeroEditorialArtwork` (`backdrop-only` and `dock-stage` variants) so title metadata, CTA buttons, and the sharp portrait poster card layer cleanly inside the hero frame rather than being pushed out of overflow bounds, ensured poster cards stay visible across screen widths, and tuned gradient scrims and dot placement.
- **Added Missing `jdk.zipfs` (+ `java.instrument`, `jdk.dynalink`) to Bundled JRE (Fixes `#1`):** Updated `jlink --add-modules` across [build-release.ps1](scripts/build-release.ps1), [build-release.sh](scripts/build-release.sh), [release.yml](.github/workflows/release.yml), and [build.yml](.github/workflows/build.yml), and added a fail-fast `--list-modules` check asserting `jdk.zipfs` is bundled in every Windows and Linux build.

## [0.2.6] - 2026-12-18

### Editorial Bento Default, Crisp 3s Hero Slider, Enriched Cast & Floating Popup Player
- **Editorial Bento Default & Cleaner Home Navigation:** Made **Editorial Bento** (`bento`) the default layout on startup (with a one-time migration on upgrade) and removed the redundant Back button from the Home root top bar.
- **Crisp Uncropped Hero Banner & Reliable 3s Auto-Slider:** Upgraded the Hero Spotlight into a layered editorial showcase (ambient blurred backdrop + dark gradient scrim + sharp framed poster / full-bleed wide art) and removed cursor-hover freeze so slides smoothly auto-advance every 3 seconds alongside working Prev/Next arrows and indicator dots.
- **Enriched Actor Details, Character Roles & Bios (`metadata.rs` + `DetailsPage.tsx`):** Added background metadata enrichment via TVMaze, Cinemeta, and Wikipedia to show cast portraits, playing character names (`as <Character>`), missing director/writer/rating info, and clickable Actor Bio modals.
- **Scrollbar-Free Recommended & Cast Shelves:** Replaced native bottom horizontal scrollbars on **More Like This / Recommended** and **Cast & Crew** in `DetailsPage` with Left/Right chevron arrows and mouse-wheel horizontal scrolling.
- **Floating Overlay Popup Video Mode (`set_window_popup_mode` + `VideoPlayer.tsx`):** Added a draggable, always-on-top compact overlay window mode (`480x270`) inside the video player with mini hover controls and a **Back to Default** restore button (`Escape` / close cleanup included).
- **GitHub Pages Deployment Enabled:** Configured repository Pages source to **GitHub Actions** so `Deploy Static Website to GitHub Pages` publishes cleanly.

## [0.2.5] - 2026-12-18

### One-Time Onboarding, In-App Auto-Updater, 4 Creative UI Layouts & Official Website
- **Fixed Quick Setup Modal Repetition:** Gated auto-launch on `settingsLoaded` and persisted completion in both SQLite (`hasCompletedOnboarding`) and `localStorage` (`cs_onboarding_done`), so Quick Setup opens only on a user's true first launch (or when manually replayed from **Guide & Help**).
- **Automatic In-App Update Checker & Installer (`updater.rs` + `UpdateModal.tsx`):** Automatically checks GitHub Releases against the running version on startup (with manual **Check for Updates** and toggle under **Settings → General**), displays release changelogs inside a clean modal with **Download & Install** (live download progress bar + detached installer launch), **Later**, and **Skip This Version**.
- **4 Switchable Creative UI & Layout Presets:** Added **Classic Cinema** (`serivia`), **Streamline Top-Nav** (`topbar` with compact header navigation and widescreen hero), **Floating Dock** (`dock` vertical pill rail + centered hero split), and **Editorial Bento** (`bento` asymmetric hero + Continue Watching showcase), live-switchable via the TopBar **Layout** menu or wireframe cards in **Settings → Appearance & Layout**.
- **Official Static Website (`website/` + GitHub Pages):** Built the CloudStream Desktop landing & documentation site (`https://hehewhy321-afk.github.io/cloudstream-desktop/`) featuring live GitHub stars and release download counts, OS-aware downloads, Windows & Linux installation guides, repository links (`cloudstreamrepo.com`, `cloudstreamrepos.com`, CloudStream Extensions Wiki), FAQ accordion, and `.github/workflows/pages.yml` deployment.

## [0.2.4] - 2026-12-16

### Embedded Native 4K Player (`libmpv`), Native Fullscreen & Instant Stream Start
- **Embedded Hardware-Accelerated `libmpv` Core:** Bundled `libmpv-2.dll` inside the standalone package and integrated dynamic `libmpv` FFI (`native_player.rs`) inside the main app window with zero-copy D3D11VA hardware decoding (`hwdec=d3d11va,auto-safe`), `profile=fast`, bilinear low-overhead scaling, `vd-lavc-dr`, native MKV/HEVC/AV1/AC-3/E-AC-3/DTS/TrueHD decoding, embedded & external ASS/SRT/VTT/PGS captions, instant audio/subtitle/quality track switching, 0ms A/V sync (`video-sync=audio`), and instant precise 4K scrubbing (`hr-seek=yes`), with automatic fallback and a live **Native 4K / Web Player** switcher in the player HUD.
- **Opaque Loading Curtain (No Desktop Flash):** Added `videoReady` (`vo-configured`) tracking so the player keeps an opaque black cinema backdrop while buffering/loading frames and only exposes the transparent `libmpv` surface once video renders.
- **Fixed Fullscreen Video Rendering:** Replaced DOM element fullscreen with Tauri native window fullscreen (`set_window_fullscreen` / `is_window_fullscreen`) across the Fullscreen button, double-click, `F`, `Escape`, and close actions so fullscreen playback never goes black.
- **Instant Speed-Aware Play & Progressive Server Discovery:** Added streaming `loadLinksProgress` sidecar notifications (`"stream-link-found"`) with `12s` per-extractor timeouts, speed-adapted automatic stream selection (`pickBestStreamIndexForSpeed`), and live background merging of remaining servers and subtitles into the active player session (`Scanning more servers...`).
- **Faster 4K Engine & Zero-RTT Startup:** Upgraded `cs-proxy` `TurboPrefetcher` to pre-cache Chunk 0 (`0..2 MiB`) during the initial range probe, and switched `libmpv` state polling to `240 ms` with event-driven `track-list` caching (`FILE_LOADED` / `TRACKS_CHANGED`) to eliminate periodic UI/IPC stalls.

## [0.2.3] - 2026-12-16

### 4K Turbo Streaming Engine, DoH Bypass, Sync & Resume Fixes
- **Adaptive 4K Turbo Parallel Prefetcher & HLS Cache (`cs-proxy`):** Added multi-connection HTTP Range chunk prefetching (up to 6x parallel connections and 56 MB sliding cache for fast 4K streams, automatically scaling down to 2x / 10 MB for slower connections) plus RAM pre-warming for upcoming HLS segments and a live throughput pill (`/stream/{id}/stats`) in the player HUD.
- **Encrypted DNS-over-HTTPS (DoH) Bypass for Streams & APIs:** Implemented a native Rust `DohResolver` (Cloudflare, Google, AdGuard, Quad9 over direct IPs) wired directly into `cs-proxy` and extension metadata fetches so ISP DNS blocks and hoster throttling are bypassed transparently.
- **Streaming Acceleration Mode Setting:** Added **Auto (Adaptive)**, **4K Turbo (6x)**, and **Data Saver (2x)** selector in **Settings → Network & DNS** plus adaptive `hls.js` buffer & frame-drop scaling (`capLevelOnFPSDrop`).
- **Fixed 4K A/V Desync:** Routed `ffprobe`/`ffmpeg` audio remuxing through the local Turbo proxy with `-noaccurate_seek`, `-fflags +genpts+discardcorrupt`, `-avoid_negative_ts make_zero`, and `aresample=async=1:first_pts=0` so video keyframes and AAC audio stay tightly synced.
- **Fixed 4K Progress Bar & Drag-to-Scrub:** Resolved `Infinity`/`NaN` duration handling on fragmented MP4 remux streams using probed duration, fixed remux-offset buffer calculation, and debounced seek commits until pointer/touch/key release.
- **Fixed Resume Playback (Movies & Series):** Guarded initial seek before `canplay`/`MANIFEST_PARSED`, awaited watch-progress persistence on player exit before refreshing watch history, carried resume offset into auto-remux, and added episode-aware `Resume SxEy` primary CTAs on media details.

## [0.2.2] - 2026-12-16

### Playback, 4K Audio & Server Fixes
- **Fixed Missing 4K Audio & Surround Codec Playback:** Added background `ffprobe`/`ffmpeg` inspection (`/stream/{id}/tracks`) and zero-video-re-encode audio remuxing (`/stream/{id}/remux` copying 4K HEVC/H.264 while converting AC-3/E-AC-3/DTS/TrueHD tracks to AAC stereo), plus a silent-audio watchdog banner with quick Server / External Player fallback.
- **Added Audio / Dubbed Language Track Selector:** New **Audio** drawer inside the theater player unifying HLS multi-audio tracks (`hls.audioTracks`), embedded MKV/MP4 tracks, and language/dubbed server switching (`Hindi`, `English`, `Tamil`, `Telugu`, `Japanese`, `Dual Audio`, etc.).
- **Smoother 4K Streaming & Reduced Stutter:** Increased `hls.js` 4K buffer limits, enabled TCP `nodelay` and HTTP connection pooling in `cs-proxy`, removed compositing blur layers over active video frames, and skipped unnecessary HUD state re-renders while the HUD is hidden.
- **More Video Servers Returned & Resolved:** Updated `M3u8Helper` to preserve master playlists when `#EXT-X-MEDIA` audio renditions exist, added built-in core extractors (`PixelDrain`, `GoFile`, `HubCloud`, `GDFlix`, `StreamWish`, `VidHide`, `FileLions`, `FileMoon`, `LuluStream`, `Vidmoly`, `MixDrop`, `DoodStream`, `StreamTape`, `Voe`, `Mp4Upload`), added direct media fallback & domain-stem matching in `loadExtractor`, and ensured partial server errors never drop working servers in `RpcDispatcher` / `ParCollections`.
- **Server Filter Chips & Adaptive Quality Picker:** Added quick quality/language filter chips in **Select Stream Source** plus live `hls.levels` quality selection and server counts inside the player's **Sources** drawer.

## [0.2.1] - 2026-12-16

### Fixes & UI Polish
- **Fixed GitHub Actions Release Pipeline:** Fixed stdin EOF drain race in `cs3-runtime` (`Main.kt`) so piped JSON-RPC commands flush all in-flight responses cleanly before process exit during Windows and Linux CI smoke tests, and fixed changelog tag extraction in `.github/workflows/release.yml`.
- **Cleaner System Settings & Extension Engine UX:** Replaced developer-facing JVM terminology in **Settings → System** and **Extensions** with plain-language status while keeping custom overrides tucked behind a collapsed **Developer Overrides** toggle.
- **Minimal Setup Guide & Guide Page:** Redesigned **Quick Setup** and **Guide & Help** with a quiet neutral two-column layout, 3-step live appearance & DNS configurator, and concise reference notes.

## [0.2.0] - 2026-12-16

### Critical Runtime & Installer Fixes
- **Fixed Windows Embedded JVM Startup Crash (`jimage file name is null`):** Stripped Rust `canonicalize()` Windows verbatim `\\?\` UNC prefixes before passing `java.exe`, `cs3-runtime-all.jar`, data/cache paths, and `.cs3` paths to the bundled Temurin Java 21 runtime.
- **Automatic Runtime Self-Healing & Diagnostics:** Added automatic re-extraction fallback, system-Java fallback, and full captured stdout/stderr sidecar diagnostics if startup fails.
- **Restored Multi-Resolution Application & Installer Icons:** Rebuilt standard Windows DIB + PNG `icon.ico` frames (`16x16` through `256x256`), `.icns`, NSIS `installerIcon`, taskbar/window runtime icon assignment, and web favicon.

### New Features
- **Watch Together (Synchronized Group Viewing):**
  - **Internet P2P Rooms (`CS-XXXXXX`):** PeerJS/WebRTC room codes so friends can join across networks without extra setup.
  - **Local Wi-Fi / LAN WebSocket Hub:** Built-in Rust/Axum `/ws/watch-together/{room_code}` hub for low-latency room sync, participant roster, host handoff, live chat, and emoji reactions directly inside the **Watch Together** page and **Theater Video Player** Party HUD.
- **Interactive First-Time Guide & ISP Bypass Center:**
  - Step-by-step onboarding tour on first launch plus a permanent **Guide & Help** section covering extension installation, **1-click Cloudflare (`1.1.1.1`) / AdGuard DNS-over-HTTPS ISP bypass**, per-plugin mirror domain overrides, proxy setup, and keyboard shortcuts.
- **Personalized Recommendations Engine:**
  - **Recommended For You** carousel on Home driven by watch history, favorites affinity, provider recommendations, and catalog ratings, plus fallback **More Like This** recommendations on Details pages.
- **Rich Details, Cast To & Share:**
  - Clickable Genres, Cast & Crew actor profiles, Content Rating & external IDs, Favorites Heart toggle, Share menu, and a **Cast To Device / Player** modal backed by LAN stream proxying (`0.0.0.0:0`).
- **Realtime Plugin Loading & Dynamic Extension Settings:**
  - Installing or importing `.cs3` plugins now initializes the runtime and refreshes Home automatically without restarting.
  - Per-extension **Settings Modal** for overriding provider `mainUrl` mirror domains and configuring dynamic plugin preferences.
- **UI & Customization Upgrades:**
  - **System / Light / Dark / AMOLED / Slate** themes defaulting to OS **System** preference.
  - Collapsible & hideable sidebar (`Expanded` -> `Compact` -> `Hidden`).
  - Cleaner TopBar chrome, Favorites-first Library tab, and expanded Search type filters (**Asian Dramas**, **Cartoons**, **Others**).

---

## [0.1.0] - 2026-12-15

### Initial Release
- Self-contained standalone `.exe`, NSIS, MSI, AppImage, and `.deb` packages bundling the frontend, Rust HTTP/HLS/subtitle proxy, `.cs3` DEX-to-JVM runtime, and minimized `jlink` Java 21 runtime.
- Built-in `hls.js` theater player with 10-second cursor-idle HUD, persistent volume, custom subtitle styling, and external `mpv`/`VLC`/`ffplay` integration.
- Serivia-inspired dark cinema interface, `cloudstreamrepo://` protocol handler, pre-seeded Raghav repository, offline downloads, and JSON backup/restore.
