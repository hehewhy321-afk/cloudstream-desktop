use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_int, c_void};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cs_core::paths::normalize_fs_path;
use libloading::Library;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tracing::{debug, info, warn};

use crate::runtime_extract::ExtractedRuntime;

const MPV_FORMAT_FLAG: c_int = 3;
const MPV_FORMAT_INT64: c_int = 4;
const MPV_FORMAT_DOUBLE: c_int = 5;

const MPV_EVENT_NONE: c_int = 0;
const MPV_EVENT_SHUTDOWN: c_int = 1;
const MPV_EVENT_START_FILE: c_int = 6;
const MPV_EVENT_END_FILE: c_int = 7;
const MPV_EVENT_FILE_LOADED: c_int = 8;
const MPV_EVENT_TRACKS_CHANGED: c_int = 16;
const MPV_EVENT_PLAYBACK_RESTART: c_int = 21;

const MPV_END_FILE_REASON_ERROR: c_int = 4;

const STATE_POLL_INTERVAL_SECS: f64 = 0.25;
const STATE_EMIT_MIN_INTERVAL: Duration = Duration::from_millis(240);

const FAST_MPV_OPTIONS: &[(&str, &str)] = &[
    ("profile", "fast"),
    ("scale", "bilinear"),
    ("cscale", "bilinear"),
    ("dscale", "bilinear"),
    ("dither-depth", "no"),
    ("deband", "no"),
    ("correct-downscaling", "no"),
    ("sigmoid-upscaling", "no"),
    ("vd-lavc-dr", "no"),
    ("vd-lavc-fast", "yes"),
    ("vd-lavc-threads", "4"),
    ("hwdec-extra-frames", "3"),
    ("fbo-format", "rgb10_a2"),
    ("demuxer-mkv-subtitle-preroll", "no"),
    ("demuxer-donate-buffer", "no"),
    ("framedrop", "vo"),
    ("stream-buffer-size", "4MiB"),
    ("cache-pause-initial", "yes"),
    ("cache-pause-wait", "1"),
    ("force-window", "immediate"),
    ("background-color", "#000000"),
];

#[repr(C)]
pub struct MpvHandle {
    _private: [u8; 0],
}

#[repr(C)]
pub struct MpvEvent {
    pub event_id: c_int,
    pub error: c_int,
    pub reply_userdata: u64,
    pub data: *mut c_void,
}

#[repr(C)]
pub struct MpvEventEndFile {
    pub reason: c_int,
    pub error: c_int,
}

type FnMpvCreate = unsafe extern "C" fn() -> *mut MpvHandle;
type FnMpvInitialize = unsafe extern "C" fn(*mut MpvHandle) -> c_int;
type FnMpvSetOption =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int;
type FnMpvSetOptionString =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int;
type FnMpvCommand = unsafe extern "C" fn(*mut MpvHandle, *const *const c_char) -> c_int;
type FnMpvSetProperty =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int;
type FnMpvSetPropertyString =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int;
type FnMpvGetProperty =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int;
type FnMpvGetPropertyString = unsafe extern "C" fn(*mut MpvHandle, *const c_char) -> *mut c_char;
type FnMpvFree = unsafe extern "C" fn(*mut c_void);
type FnMpvWaitEvent = unsafe extern "C" fn(*mut MpvHandle, f64) -> *mut MpvEvent;
type FnMpvTerminateDestroy = unsafe extern "C" fn(*mut MpvHandle);
type FnMpvErrorString = unsafe extern "C" fn(c_int) -> *const c_char;
type FnMpvWakeup = unsafe extern "C" fn(*mut MpvHandle);

struct MpvApi {
    mpv_create: FnMpvCreate,
    mpv_initialize: FnMpvInitialize,
    mpv_set_option: FnMpvSetOption,
    mpv_set_option_string: FnMpvSetOptionString,
    mpv_command: FnMpvCommand,
    mpv_set_property: FnMpvSetProperty,
    mpv_set_property_string: FnMpvSetPropertyString,
    mpv_get_property: FnMpvGetProperty,
    mpv_get_property_string: FnMpvGetPropertyString,
    mpv_free: FnMpvFree,
    mpv_wait_event: FnMpvWaitEvent,
    mpv_terminate_destroy: FnMpvTerminateDestroy,
    mpv_error_string: Option<FnMpvErrorString>,
    mpv_wakeup: Option<FnMpvWakeup>,
    _library: Library,
}

unsafe impl Send for MpvApi {}
unsafe impl Sync for MpvApi {}

impl MpvApi {
    fn load(path_or_name: &std::ffi::OsStr) -> Result<Self, String> {
        unsafe {
            let library = Library::new(path_or_name).map_err(|e| {
                format!(
                    "Failed loading libmpv '{}': {e}",
                    Path::new(path_or_name).display()
                )
            })?;

            macro_rules! load_sym {
                ($name:literal, $ty:ty) => {{
                    let sym = library
                        .get::<$ty>($name)
                        .map_err(|e| format!("Missing libmpv symbol {:?}: {e}", $name))?;
                    *sym
                }};
            }

            let mpv_create = load_sym!(b"mpv_create\0", FnMpvCreate);
            let mpv_initialize = load_sym!(b"mpv_initialize\0", FnMpvInitialize);
            let mpv_set_option = load_sym!(b"mpv_set_option\0", FnMpvSetOption);
            let mpv_set_option_string = load_sym!(b"mpv_set_option_string\0", FnMpvSetOptionString);
            let mpv_command = load_sym!(b"mpv_command\0", FnMpvCommand);
            let mpv_set_property = load_sym!(b"mpv_set_property\0", FnMpvSetProperty);
            let mpv_set_property_string =
                load_sym!(b"mpv_set_property_string\0", FnMpvSetPropertyString);
            let mpv_get_property = load_sym!(b"mpv_get_property\0", FnMpvGetProperty);
            let mpv_get_property_string =
                load_sym!(b"mpv_get_property_string\0", FnMpvGetPropertyString);
            let mpv_free = load_sym!(b"mpv_free\0", FnMpvFree);
            let mpv_wait_event = load_sym!(b"mpv_wait_event\0", FnMpvWaitEvent);
            let mpv_terminate_destroy =
                load_sym!(b"mpv_terminate_destroy\0", FnMpvTerminateDestroy);

            let mpv_error_string = library
                .get::<FnMpvErrorString>(b"mpv_error_string\0")
                .ok()
                .map(|s| *s);
            let mpv_wakeup = library.get::<FnMpvWakeup>(b"mpv_wakeup\0").ok().map(|s| *s);

            Ok(Self {
                mpv_create,
                mpv_initialize,
                mpv_set_option,
                mpv_set_option_string,
                mpv_command,
                mpv_set_property,
                mpv_set_property_string,
                mpv_get_property,
                mpv_get_property_string,
                mpv_free,
                mpv_wait_event,
                mpv_terminate_destroy,
                mpv_error_string,
                mpv_wakeup,
                _library: library,
            })
        }
    }

    fn error_string(&self, code: c_int) -> String {
        if let Some(f) = self.mpv_error_string {
            unsafe {
                let ptr = f(code);
                if !ptr.is_null() {
                    return CStr::from_ptr(ptr).to_string_lossy().into_owned();
                }
            }
        }
        format!("mpv error code {code}")
    }

    fn set_option_i64(&self, handle: *mut MpvHandle, name: &str, mut val: i64) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let rc = unsafe {
            (self.mpv_set_option)(
                handle,
                c_name.as_ptr(),
                MPV_FORMAT_INT64,
                (&mut val as *mut i64).cast::<c_void>(),
            )
        };
        if rc < 0 {
            return Err(format!(
                "mpv_set_option('{name}') failed: {}",
                self.error_string(rc)
            ));
        }
        Ok(())
    }

    fn set_option_string(
        &self,
        handle: *mut MpvHandle,
        name: &str,
        val: &str,
    ) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let c_val = CString::new(val).map_err(|e| e.to_string())?;
        let rc = unsafe { (self.mpv_set_option_string)(handle, c_name.as_ptr(), c_val.as_ptr()) };
        if rc < 0 {
            return Err(format!(
                "mpv_set_option_string('{name}') failed: {}",
                self.error_string(rc)
            ));
        }
        Ok(())
    }

    fn set_property_flag(
        &self,
        handle: *mut MpvHandle,
        name: &str,
        val: bool,
    ) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let mut flag: c_int = if val { 1 } else { 0 };
        let rc = unsafe {
            (self.mpv_set_property)(
                handle,
                c_name.as_ptr(),
                MPV_FORMAT_FLAG,
                (&mut flag as *mut c_int).cast::<c_void>(),
            )
        };
        if rc < 0 {
            return Err(format!(
                "mpv_set_property('{name}') failed: {}",
                self.error_string(rc)
            ));
        }
        Ok(())
    }

    fn set_property_f64(&self, handle: *mut MpvHandle, name: &str, mut val: f64) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let rc = unsafe {
            (self.mpv_set_property)(
                handle,
                c_name.as_ptr(),
                MPV_FORMAT_DOUBLE,
                (&mut val as *mut f64).cast::<c_void>(),
            )
        };
        if rc < 0 {
            return Err(format!(
                "mpv_set_property('{name}') failed: {}",
                self.error_string(rc)
            ));
        }
        Ok(())
    }

    fn set_property_string(
        &self,
        handle: *mut MpvHandle,
        name: &str,
        val: &str,
    ) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let c_val = CString::new(val).map_err(|e| e.to_string())?;
        let rc = unsafe { (self.mpv_set_property_string)(handle, c_name.as_ptr(), c_val.as_ptr()) };
        if rc < 0 {
            return Err(format!(
                "mpv_set_property_string('{name}') failed: {}",
                self.error_string(rc)
            ));
        }
        Ok(())
    }

    fn get_property_flag(&self, handle: *mut MpvHandle, name: &str) -> Option<bool> {
        let c_name = CString::new(name).ok()?;
        let mut flag: c_int = 0;
        let rc = unsafe {
            (self.mpv_get_property)(
                handle,
                c_name.as_ptr(),
                MPV_FORMAT_FLAG,
                (&mut flag as *mut c_int).cast::<c_void>(),
            )
        };
        if rc == 0 {
            Some(flag != 0)
        } else {
            None
        }
    }

    fn get_property_f64(&self, handle: *mut MpvHandle, name: &str) -> Option<f64> {
        let c_name = CString::new(name).ok()?;
        let mut val: f64 = 0.0;
        let rc = unsafe {
            (self.mpv_get_property)(
                handle,
                c_name.as_ptr(),
                MPV_FORMAT_DOUBLE,
                (&mut val as *mut f64).cast::<c_void>(),
            )
        };
        if rc == 0 && val.is_finite() {
            Some(val)
        } else {
            None
        }
    }

    fn get_property_i64(&self, handle: *mut MpvHandle, name: &str) -> Option<i64> {
        let c_name = CString::new(name).ok()?;
        let mut val: i64 = 0;
        let rc = unsafe {
            (self.mpv_get_property)(
                handle,
                c_name.as_ptr(),
                MPV_FORMAT_INT64,
                (&mut val as *mut i64).cast::<c_void>(),
            )
        };
        if rc == 0 {
            Some(val)
        } else {
            None
        }
    }

    fn get_property_string(&self, handle: *mut MpvHandle, name: &str) -> Option<String> {
        let c_name = CString::new(name).ok()?;
        unsafe {
            let ptr = (self.mpv_get_property_string)(handle, c_name.as_ptr());
            if ptr.is_null() {
                return None;
            }
            let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            (self.mpv_free)(ptr.cast::<c_void>());
            Some(s)
        }
    }

    fn command(&self, handle: *mut MpvHandle, args: &[&str]) -> Result<(), String> {
        let c_args: Vec<CString> = args
            .iter()
            .map(|a| CString::new(*a).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?;
        let mut ptrs: Vec<*const c_char> = c_args.iter().map(|s| s.as_ptr()).collect();
        ptrs.push(std::ptr::null());
        let rc = unsafe { (self.mpv_command)(handle, ptrs.as_ptr()) };
        if rc < 0 {
            return Err(format!(
                "mpv_command({:?}) failed: {}",
                args,
                self.error_string(rc)
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
struct SendMpvHandle(*mut MpvHandle);

unsafe impl Send for SendMpvHandle {}
unsafe impl Sync for SendMpvHandle {}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePlayerAvailability {
    pub available: bool,
    pub path: Option<String>,
    pub backend: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativePlayerTrack {
    pub id: i64,
    pub track_type: String,
    pub title: Option<String>,
    pub lang: Option<String>,
    pub codec: Option<String>,
    pub channels: Option<u32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub selected: bool,
    pub external: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NativePlayerChapter {
    pub title: String,
    pub time: f64,
    #[serde(default)]
    pub end_time: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePlayerState {
    pub active: bool,
    pub paused: bool,
    pub paused_for_cache: bool,
    pub buffering_percent: f64,
    pub time_pos: f64,
    pub duration: f64,
    pub buffered_end: f64,
    pub volume: f64,
    pub muted: bool,
    pub speed: f64,
    pub eof_reached: bool,
    pub audio_tracks: Vec<NativePlayerTrack>,
    pub subtitle_tracks: Vec<NativePlayerTrack>,
    pub video_tracks: Vec<NativePlayerTrack>,
    #[serde(default)]
    pub chapters: Vec<NativePlayerChapter>,
    pub selected_aid: Option<i64>,
    pub selected_sid: Option<i64>,
    pub selected_vid: Option<i64>,
    pub video_ready: bool,
    #[serde(default)]
    pub video_codec: Option<String>,
    #[serde(default)]
    pub hwdec_current: Option<String>,
    #[serde(default)]
    pub video_pixel_format: Option<String>,
    #[serde(default)]
    pub demuxer_cache_bytes: Option<i64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSubtitleStyle {
    #[serde(default)]
    pub font_size: Option<u32>,
    #[serde(default)]
    pub font_family: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub bg_color: Option<String>,
    #[serde(default)]
    pub bg_opacity: Option<f64>,
    #[serde(default)]
    pub edge_style: Option<String>,
    #[serde(default)]
    pub bottom_offset: Option<u32>,
    #[serde(default)]
    pub delay_ms: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExternalSubtitle {
    pub url: String,
    #[serde(default)]
    pub lang: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub selected: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePlayerOpenRequest {
    pub url: String,
    #[serde(default)]
    pub start_secs: Option<f64>,
    #[serde(default)]
    pub volume: Option<f64>,
    #[serde(default)]
    pub muted: Option<bool>,
    #[serde(default)]
    pub playback_rate: Option<f64>,
    #[serde(default)]
    pub resize_mode: Option<String>,
    #[serde(default)]
    pub subtitles: Vec<NativeExternalSubtitle>,
    #[serde(default)]
    pub subtitle_style: Option<NativeSubtitleStyle>,
    #[serde(default)]
    pub stream_performance_mode: Option<String>,
    #[serde(default)]
    pub allow_insecure_ssl: Option<bool>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub referer: Option<String>,
    #[serde(default)]
    pub headers: Option<HashMap<String, String>>,
    #[serde(default)]
    pub audio_delay_ms: Option<i32>,
    #[serde(default)]
    pub audio_night_mode: Option<bool>,
    #[serde(default)]
    pub audio_eq_bands: Option<Vec<f64>>,
}

struct ActiveSession {
    api: Arc<MpvApi>,
    handle: SendMpvHandle,
    stop_flag: Arc<AtomicBool>,
    event_thread: Option<JoinHandle<()>>,
}

pub struct NativePlayerController {
    cached_api: Mutex<Option<(String, Arc<MpvApi>)>>,
    session: Mutex<Option<ActiveSession>>,
}

impl Default for NativePlayerController {
    fn default() -> Self {
        Self::new()
    }
}

impl NativePlayerController {
    pub fn new() -> Self {
        Self {
            cached_api: Mutex::new(None),
            session: Mutex::new(None),
        }
    }

    fn resolve_and_load_api(
        &self,
        app_handle: Option<&AppHandle>,
        extracted: Option<&ExtractedRuntime>,
    ) -> Result<(String, Arc<MpvApi>), String> {
        {
            let guard = self
                .cached_api
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            if let Some((path, api)) = guard.as_ref() {
                return Ok((path.clone(), Arc::clone(api)));
            }
        }

        let (resolved_name, api) = discover_and_load_mpv(app_handle, extracted)?;
        let api = Arc::new(api);
        {
            let mut guard = self
                .cached_api
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            *guard = Some((resolved_name.clone(), Arc::clone(&api)));
        }
        Ok((resolved_name, api))
    }

    pub fn availability(
        &self,
        app_handle: Option<&AppHandle>,
        extracted: Option<&ExtractedRuntime>,
    ) -> NativePlayerAvailability {
        match self.resolve_and_load_api(app_handle, extracted) {
            Ok((path, _)) => NativePlayerAvailability {
                available: true,
                path: Some(path),
                backend: "libmpv".to_string(),
            },
            Err(err) => {
                debug!("libmpv unavailable: {err}");
                NativePlayerAvailability {
                    available: false,
                    path: None,
                    backend: "libmpv".to_string(),
                }
            }
        }
    }

    pub fn open(
        &self,
        app_handle: &AppHandle,
        extracted: Option<&ExtractedRuntime>,
        req: NativePlayerOpenRequest,
        diag_path: Option<PathBuf>,
    ) -> Result<(), String> {
        if req.url.trim().is_empty() {
            return Err("Stream URL is empty".to_string());
        }

        self.close();

        let wid = extract_window_wid(app_handle)?;
        let (lib_path, api) = self.resolve_and_load_api(Some(app_handle), extracted)?;
        info!("Opening native libmpv player using '{lib_path}' (wid={wid})");

        let raw_handle = unsafe { (api.mpv_create)() };
        if raw_handle.is_null() {
            return Err("mpv_create() returned null".to_string());
        }
        let handle = SendMpvHandle(raw_handle);

        let perf_mode = req
            .stream_performance_mode
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .unwrap_or_else(|| "auto".to_string());
        let (demuxer_max_bytes, demuxer_max_back_bytes) = match perf_mode.as_str() {
            "saver" => ("24MiB", "8MiB"),
            "turbo" => ("64MiB", "16MiB"),
            _ => ("48MiB", "12MiB"),
        };

        let setup_res = (|| -> Result<(), String> {
            api.set_option_i64(handle.0, "wid", wid)?;
            api.set_option_string(handle.0, "vo", "gpu")?;
            #[cfg(windows)]
            {
                api.set_option_string(handle.0, "gpu-api", "d3d11")?;
                api.set_option_string(handle.0, "hwdec", "d3d11va,auto-safe")?;
            }
            #[cfg(not(windows))]
            api.set_option_string(handle.0, "hwdec", "auto-safe")?;

            // Apply profile/baseline options first so explicit caps below always win.
            for &(opt, val) in FAST_MPV_OPTIONS {
                let _ = api.set_option_string(handle.0, opt, val);
            }

            api.set_option_string(handle.0, "keep-open", "yes")?;
            api.set_option_string(handle.0, "osc", "no")?;
            api.set_option_string(handle.0, "osd-level", "0")?;
            api.set_option_string(handle.0, "input-default-bindings", "no")?;
            api.set_option_string(handle.0, "input-vo-keyboard", "no")?;
            api.set_option_string(handle.0, "video-sync", "audio")?;
            api.set_option_string(handle.0, "audio-pitch-correction", "yes")?;
            api.set_option_string(handle.0, "hr-seek", "yes")?;
            api.set_option_string(handle.0, "cache", "yes")?;

            api.set_option_string(handle.0, "demuxer-max-bytes", demuxer_max_bytes)?;
            api.set_option_string(handle.0, "demuxer-max-back-bytes", demuxer_max_back_bytes)?;
            api.set_option_string(handle.0, "demuxer-readahead-secs", "30")?;
            api.set_option_string(handle.0, "network-timeout", "25")?;
            api.set_option_string(handle.0, "volume-max", "150")?;
            api.set_option_string(handle.0, "sub-auto", "fuzzy")?;
            api.set_option_string(handle.0, "sub-visibility", "yes")?;

            if req.allow_insecure_ssl.unwrap_or(false) {
                api.set_option_string(handle.0, "tls-verify", "no")?;
            }

            if let Some(title) = req.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let _ = api.set_option_string(handle.0, "force-media-title", title);
            }

            if let Some(ref_url) = req.referer.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let _ = api.set_option_string(handle.0, "referrer", ref_url);
            }

            if let Some(headers) = req.headers.as_ref() {
                if let Some((_, ua)) = headers
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
                {
                    if !ua.trim().is_empty() {
                        let _ = api.set_option_string(handle.0, "user-agent", ua.trim());
                    }
                }
                let extra: Vec<String> = headers
                    .iter()
                    .filter(|(k, _)| {
                        !k.eq_ignore_ascii_case("user-agent") && !k.eq_ignore_ascii_case("referer")
                    })
                    .map(|(k, v)| format!("{k}: {v}"))
                    .collect();
                if !extra.is_empty() {
                    let _ = api.set_option_string(handle.0, "http-header-fields", &extra.join(","));
                }
            }

            if let Some(start) = req.start_secs.filter(|s| s.is_finite() && *s > 0.5) {
                api.set_option_string(handle.0, "start", &format!("{start:.3}"))?;
            }

            if let Some(vol) = req.volume.filter(|v| v.is_finite()) {
                api.set_option_string(handle.0, "volume", &format!("{:.1}", vol.clamp(0.0, 150.0)))?;
            }

            if let Some(muted) = req.muted {
                api.set_option_string(handle.0, "mute", if muted { "yes" } else { "no" })?;
            }

            if let Some(rate) = req.playback_rate.filter(|r| r.is_finite()) {
                api.set_option_string(
                    handle.0,
                    "speed",
                    &format!("{:.3}", rate.clamp(0.25, 4.0)),
                )?;
            }

            let (keepaspect, panscan) =
                resize_mode_mpv_props(req.resize_mode.as_deref().unwrap_or("contain"));
            api.set_option_string(handle.0, "keepaspect", keepaspect)?;
            api.set_option_string(handle.0, "panscan", panscan)?;

            if let Some(style) = req.subtitle_style.as_ref() {
                apply_subtitle_style_options(&api, handle.0, style);
            }

            if let Some(delay_ms) = req.audio_delay_ms {
                let secs = (delay_ms.clamp(-2000, 2000) as f64) / 1000.0;
                let _ = api.set_option_string(handle.0, "audio-delay", &format!("{secs:.3}"));
            }

            let af_chain = build_mpv_audio_filter_chain(
                req.audio_night_mode.unwrap_or(false),
                req.audio_eq_bands.as_deref().unwrap_or(&[]),
            );
            if !af_chain.is_empty() {
                let _ = api.set_option_string(handle.0, "af", &af_chain);
            }

            let init_rc = unsafe { (api.mpv_initialize)(handle.0) };
            if init_rc < 0 {
                return Err(format!(
                    "mpv_initialize failed: {}",
                    api.error_string(init_rc)
                ));
            }

            api.command(handle.0, &["loadfile", req.url.trim(), "replace"])?;
            Ok(())
        })();

        if let Err(err) = setup_res {
            unsafe {
                (api.mpv_terminate_destroy)(handle.0);
            }
            return Err(err);
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let thread_stop = Arc::clone(&stop_flag);
        let thread_api = Arc::clone(&api);
        let thread_app = app_handle.clone();
        let pending_subs = req.subtitles;
        let trimmed_url = req.url.trim().to_ascii_lowercase();
        let stream_kind = if trimmed_url.ends_with(".m3u8") || trimmed_url.contains(".m3u8?") {
            "hls"
        } else if (trimmed_url.starts_with("http://127.0.0.1:")
            || trimmed_url.starts_with("http://localhost:"))
            && trimmed_url.ends_with("/direct")
        {
            "direct"
        } else {
            "remote"
        };
        let diag_ctx = PlaybackDiagContext {
            diag_path,
            stream_kind,
            stream_performance_mode: perf_mode,
            demuxer_max_bytes,
            demuxer_max_back_bytes,
        };

        let event_thread = std::thread::Builder::new()
            .name("mpv-event-loop".to_string())
            .spawn(move || {
                run_event_loop(
                    thread_api,
                    handle,
                    thread_stop,
                    thread_app,
                    pending_subs,
                    diag_ctx,
                );
            })
            .map_err(|e| {
                unsafe {
                    (api.mpv_terminate_destroy)(handle.0);
                }
                format!("Failed spawning mpv event thread: {e}")
            })?;

        let mut guard = self.session.lock().unwrap_or_else(|p| p.into_inner());
        *guard = Some(ActiveSession {
            api,
            handle,
            stop_flag,
            event_thread: Some(event_thread),
        });

        Ok(())
    }

    pub fn command(&self, action: &str, value: Option<Value>) -> Result<(), String> {
        let guard = self.session.lock().unwrap_or_else(|p| p.into_inner());
        let Some(session) = guard.as_ref() else {
            return Err("Native player is not active".to_string());
        };
        let api = &session.api;
        let handle = session.handle.0;

        match action.trim() {
            "play" => api.set_property_flag(handle, "pause", false),
            "pause" => api.set_property_flag(handle, "pause", true),
            "toggle_pause" => api.command(handle, &["cycle", "pause"]),
            "seek" => {
                let secs = value
                    .as_ref()
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| "seek requires a numeric seconds value".to_string())?;
                api.command(handle, &["seek", &format!("{:.3}", secs.max(0.0)), "absolute"])
            }
            "seek_relative" => {
                let delta = value
                    .as_ref()
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| "seek_relative requires a numeric seconds delta".to_string())?;
                api.command(handle, &["seek", &format!("{delta:.3}"), "relative"])
            }
            "set_volume" => {
                let vol = value
                    .as_ref()
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| "set_volume requires a numeric value (0..150)".to_string())?;
                api.set_property_f64(handle, "volume", vol.clamp(0.0, 150.0))
            }
            "set_mute" => {
                let muted = value
                    .as_ref()
                    .and_then(Value::as_bool)
                    .ok_or_else(|| "set_mute requires a boolean value".to_string())?;
                api.set_property_flag(handle, "mute", muted)
            }
            "set_speed" => {
                let speed = value
                    .as_ref()
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| "set_speed requires a numeric playback speed".to_string())?;
                api.set_property_f64(handle, "speed", speed.clamp(0.25, 4.0))
            }
            "set_audio_track" => {
                let id_str = parse_track_selector_value(value.as_ref(), "auto");
                api.set_property_string(handle, "aid", &id_str)
            }
            "set_subtitle_track" => {
                let id_str = parse_track_selector_value(value.as_ref(), "no");
                api.set_property_string(handle, "sid", &id_str)
            }
            "set_video_track" => {
                let id_str = parse_track_selector_value(value.as_ref(), "auto");
                api.set_property_string(handle, "vid", &id_str)
            }
            "set_sub_delay" => {
                let secs = value
                    .as_ref()
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| "set_sub_delay requires a numeric seconds value".to_string())?;
                api.set_property_f64(handle, "sub-delay", secs)
            }
            "set_audio_delay" => {
                let secs = value
                    .as_ref()
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| "set_audio_delay requires a numeric seconds value".to_string())?;
                api.set_property_f64(handle, "audio-delay", secs.clamp(-2.0, 2.0))
            }
            "set_audio_filters" => {
                let night_mode = value
                    .as_ref()
                    .and_then(|v| v.get("nightMode"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let bands: Vec<f64> = value
                    .as_ref()
                    .and_then(|v| v.get("eqBands"))
                    .and_then(Value::as_array)
                    .map(|arr| arr.iter().filter_map(Value::as_f64).collect())
                    .unwrap_or_default();
                let chain = build_mpv_audio_filter_chain(night_mode, &bands);
                api.set_property_string(handle, "af", &chain)
            }
            "set_resize_mode" => {
                let mode = value
                    .as_ref()
                    .and_then(Value::as_str)
                    .ok_or_else(|| "set_resize_mode requires a string mode".to_string())?;
                let (keepaspect, panscan) = resize_mode_mpv_props(mode);
                api.set_property_string(handle, "keepaspect", keepaspect)?;
                api.set_property_string(handle, "panscan", panscan)
            }
            "set_video_eq" => {
                let obj = value
                    .as_ref()
                    .and_then(Value::as_object)
                    .ok_or_else(|| "set_video_eq requires an object payload".to_string())?;
                for key in ["brightness", "contrast", "saturation", "gamma", "hue"] {
                    if let Some(raw) = obj.get(key).and_then(Value::as_f64) {
                        if raw.is_finite() {
                            let clamped = raw.round().clamp(-100.0, 100.0) as i64;
                            api.set_property_string(handle, key, &clamped.to_string())?;
                        }
                    }
                }
                Ok(())
            }
            "set_deinterlace" => {
                let enabled = value
                    .as_ref()
                    .and_then(Value::as_bool)
                    .ok_or_else(|| "set_deinterlace requires a boolean value".to_string())?;
                api.set_property_string(handle, "deinterlace", if enabled { "yes" } else { "no" })
            }
            "set_aspect_crop" => {
                let mode = value
                    .as_ref()
                    .and_then(Value::as_str)
                    .unwrap_or("off");
                let (keepaspect, panscan, zoom, aspect_override) = aspect_crop_mpv_props(mode);
                api.set_property_string(handle, "keepaspect", keepaspect)?;
                api.set_property_string(handle, "panscan", panscan)?;
                api.set_property_string(handle, "video-zoom", zoom)?;
                api.set_property_string(handle, "video-aspect-override", aspect_override)
            }
            "set_video_shader" => {
                let path = value
                    .as_ref()
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                api.set_property_string(handle, "glsl-shaders", path)
            }
            "add_subtitle" => {
                let (url, flag, title, lang) = match value.as_ref() {
                    Some(Value::String(s)) => (s.trim().to_string(), "select", None, None),
                    Some(Value::Object(map)) => {
                        let url = map
                            .get("url")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .ok_or_else(|| "add_subtitle object requires 'url'".to_string())?
                            .to_string();
                        let select = map.get("select").and_then(Value::as_bool).unwrap_or(true);
                        let title = map
                            .get("title")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        let lang = map
                            .get("lang")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        (url, if select { "select" } else { "auto" }, title, lang)
                    }
                    _ => {
                        return Err(
                            "add_subtitle requires a URL string or { url, title?, lang?, select? }"
                                .to_string(),
                        );
                    }
                };
                if url.is_empty() {
                    return Err("add_subtitle URL cannot be empty".to_string());
                }
                add_subtitle_command(api, handle, &url, flag, title.as_deref(), lang.as_deref())
            }
            other => Err(format!("Unsupported native player command '{other}'")),
        }
    }

    pub fn take_screenshot(&self, output_path: &Path) -> Result<String, String> {
        let guard = self.session.lock().unwrap_or_else(|p| p.into_inner());
        let Some(active) = guard.as_ref() else {
            return Err("No active native player session".to_string());
        };
        let path_str = output_path.to_string_lossy().to_string();
        active
            .api
            .command(active.handle.0, &["screenshot-to-file", &path_str, "video"])?;
        Ok(path_str)
    }

    pub fn close(&self) {
        let mut session = {
            let mut guard = self.session.lock().unwrap_or_else(|p| p.into_inner());
            guard.take()
        };

        let Some(ref mut active) = session else {
            return;
        };

        active.stop_flag.store(true, Ordering::SeqCst);
        if let Some(wakeup) = active.api.mpv_wakeup {
            unsafe {
                wakeup(active.handle.0);
            }
        }

        if let Some(join_handle) = active.event_thread.take() {
            if let Err(err) = join_handle.join() {
                warn!("mpv event thread panicked during close: {err:?}");
            }
        }

        unsafe {
            (active.api.mpv_terminate_destroy)(active.handle.0);
        }
        trim_process_working_set();
        info!("Closed native libmpv player session");
    }
}

/// Asks Windows to trim unused pages from the current process working set after
/// releasing large video/demuxer allocations. Safe no-op on non-Windows platforms.
pub fn trim_process_working_set() {
    #[cfg(windows)]
    {
        extern "system" {
            fn GetCurrentProcess() -> *mut c_void;
            fn SetProcessWorkingSetSize(
                process: *mut c_void,
                min_size: usize,
                max_size: usize,
            ) -> i32;
        }
        unsafe {
            let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
        }
    }
}

impl Drop for NativePlayerController {
    fn drop(&mut self) {
        self.close();
    }
}

fn parse_track_selector_value(value: Option<&Value>, default_str: &str) -> String {
    match value {
        None | Some(Value::Null) => default_str.to_string(),
        Some(Value::Number(n)) => {
            if let Some(id) = n.as_i64() {
                if id <= 0 {
                    default_str.to_string()
                } else {
                    id.to_string()
                }
            } else {
                default_str.to_string()
            }
        }
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("off") {
                "no".to_string()
            } else {
                trimmed.to_string()
            }
        }
        _ => default_str.to_string(),
    }
}

fn add_subtitle_command(
    api: &MpvApi,
    handle: *mut MpvHandle,
    url: &str,
    flag: &str,
    title: Option<&str>,
    lang: Option<&str>,
) -> Result<(), String> {
    match (title, lang) {
        (Some(t), Some(l)) => api.command(handle, &["sub-add", url, flag, t, l]),
        (Some(t), None) => api.command(handle, &["sub-add", url, flag, t]),
        (None, Some(l)) => api.command(handle, &["sub-add", url, flag, "", l]),
        (None, None) => api.command(handle, &["sub-add", url, flag]),
    }
}

struct PlaybackDiagContext {
    diag_path: Option<PathBuf>,
    stream_kind: &'static str,
    stream_performance_mode: String,
    demuxer_max_bytes: &'static str,
    demuxer_max_back_bytes: &'static str,
}

#[derive(Default)]
struct TrackCache {
    audio_tracks: Vec<NativePlayerTrack>,
    subtitle_tracks: Vec<NativePlayerTrack>,
    video_tracks: Vec<NativePlayerTrack>,
    chapters: Vec<NativePlayerChapter>,
    last_track_count: Option<i64>,
    last_chapter_count: Option<i64>,
    last_aid: Option<String>,
    last_sid: Option<String>,
    last_vid: Option<String>,
    video_codec: Option<String>,
    hwdec_current: Option<String>,
    video_pixel_format: Option<String>,
    hw_pixel_format: Option<String>,
    video_width: Option<i64>,
    video_height: Option<i64>,
    demuxer_cache_bytes: Option<i64>,
    demuxer_fw_bytes: Option<i64>,
    last_diag_poll: Option<Instant>,
    last_diag_write: Option<Instant>,
}

fn write_playback_diag_snapshot(ctx: &PlaybackDiagContext, tc: &TrackCache, active: bool) {
    let Some(path) = ctx.diag_path.as_ref() else {
        return;
    };
    let snapshot = serde_json::json!({
        "active": active,
        "streamKind": ctx.stream_kind,
        "streamPerformanceMode": ctx.stream_performance_mode,
        "demuxerMaxBytes": ctx.demuxer_max_bytes,
        "demuxerMaxBackBytes": ctx.demuxer_max_back_bytes,
        "videoCodec": tc.video_codec,
        "hwdecCurrent": tc.hwdec_current,
        "videoPixelFormat": tc.video_pixel_format,
        "hwPixelFormat": tc.hw_pixel_format,
        "videoWidth": tc.video_width,
        "videoHeight": tc.video_height,
        "demuxerCacheBytes": tc.demuxer_cache_bytes,
        "demuxerFwBytes": tc.demuxer_fw_bytes,
    });
    if let Ok(bytes) = serde_json::to_vec_pretty(&snapshot) {
        let _ = std::fs::write(path, bytes);
    }
}

fn run_event_loop(
    api: Arc<MpvApi>,
    handle: SendMpvHandle,
    stop_flag: Arc<AtomicBool>,
    app_handle: AppHandle,
    pending_subtitles: Vec<NativeExternalSubtitle>,
    diag_ctx: PlaybackDiagContext,
) {
    let mut external_subs_added = false;
    let mut last_error: Option<String> = None;
    let mut last_emit = Instant::now() - STATE_EMIT_MIN_INTERVAL;
    let mut track_cache = TrackCache::default();
    let mut tracks_dirty = true;
    let mut diag_dirty = true;
    let mut playback_restarted = false;
    let mut vo_configured = false;

    while !stop_flag.load(Ordering::Relaxed) {
        let mut timeout = STATE_POLL_INTERVAL_SECS;
        let mut saw_shutdown = false;
        let mut force_emit = false;

        loop {
            let event_ptr = unsafe { (api.mpv_wait_event)(handle.0, timeout) };
            timeout = 0.0;
            if event_ptr.is_null() {
                break;
            }
            let event = unsafe { &*event_ptr };
            if event.event_id == MPV_EVENT_NONE {
                break;
            }

            match event.event_id {
                MPV_EVENT_SHUTDOWN => {
                    saw_shutdown = true;
                    break;
                }
                MPV_EVENT_START_FILE => {
                    playback_restarted = false;
                    tracks_dirty = true;
                    diag_dirty = true;
                }
                MPV_EVENT_FILE_LOADED => {
                    force_emit = true;
                    tracks_dirty = true;
                    diag_dirty = true;
                    last_error = None;
                    if !external_subs_added && !pending_subtitles.is_empty() {
                        external_subs_added = true;
                        for sub in &pending_subtitles {
                            let flag = if sub.selected { "select" } else { "auto" };
                            let title = sub
                                .title
                                .as_deref()
                                .or(sub.lang.as_deref())
                                .map(str::trim)
                                .filter(|s| !s.is_empty());
                            let lang = sub
                                .lang
                                .as_deref()
                                .map(str::trim)
                                .filter(|s| !s.is_empty());
                            if let Err(err) =
                                add_subtitle_command(&api, handle.0, &sub.url, flag, title, lang)
                            {
                                warn!("Failed adding external subtitle '{}': {err}", sub.url);
                            }
                        }
                    }
                }
                MPV_EVENT_TRACKS_CHANGED => {
                    force_emit = true;
                    tracks_dirty = true;
                    diag_dirty = true;
                }
                MPV_EVENT_PLAYBACK_RESTART => {
                    playback_restarted = true;
                    diag_dirty = true;
                    force_emit = true;
                }
                MPV_EVENT_END_FILE => {
                    force_emit = true;
                    if !event.data.is_null() {
                        let end_info = unsafe { &*(event.data.cast::<MpvEventEndFile>()) };
                        if end_info.reason == MPV_END_FILE_REASON_ERROR && end_info.error < 0 {
                            last_error = Some(format!(
                                "Playback failed: {}",
                                api.error_string(end_info.error)
                            ));
                        }
                    }
                }
                _ => {}
            }
        }

        if saw_shutdown || stop_flag.load(Ordering::Relaxed) {
            if saw_shutdown && !stop_flag.load(Ordering::Relaxed) {
                let mut state = collect_player_state(
                    &api,
                    handle.0,
                    last_error.clone(),
                    &mut track_cache,
                    &mut tracks_dirty,
                    &mut diag_dirty,
                    playback_restarted,
                    &mut vo_configured,
                    &diag_ctx,
                );
                state.active = false;
                state.video_ready = false;
                write_playback_diag_snapshot(&diag_ctx, &track_cache, false);
                let _ = app_handle.emit_to("main", "native-player-state", &state);
            }
            break;
        }

        if force_emit || last_emit.elapsed() >= STATE_EMIT_MIN_INTERVAL {
            let state = collect_player_state(
                &api,
                handle.0,
                last_error.clone(),
                &mut track_cache,
                &mut tracks_dirty,
                &mut diag_dirty,
                playback_restarted,
                &mut vo_configured,
                &diag_ctx,
            );
            if let Err(err) = app_handle.emit_to("main", "native-player-state", &state) {
                debug!("Failed emitting native-player-state: {err}");
            }
            last_emit = Instant::now();
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn collect_player_state(
    api: &MpvApi,
    handle: *mut MpvHandle,
    error: Option<String>,
    track_cache: &mut TrackCache,
    tracks_dirty: &mut bool,
    diag_dirty: &mut bool,
    playback_restarted: bool,
    vo_configured: &mut bool,
    diag_ctx: &PlaybackDiagContext,
) -> NativePlayerState {
    if let Some(configured) = api.get_property_flag(handle, "vo-configured") {
        *vo_configured = configured;
    }

    let paused = api.get_property_flag(handle, "pause").unwrap_or(false);
    let paused_for_cache = api
        .get_property_flag(handle, "paused-for-cache")
        .unwrap_or(false);
    let buffering_percent = api
        .get_property_f64(handle, "cache-buffering-state")
        .or_else(|| {
            api.get_property_i64(handle, "cache-buffering-state")
                .map(|v| v as f64)
        })
        .map(|v| v.clamp(0.0, 100.0))
        .unwrap_or(if paused_for_cache { 0.0 } else { 100.0 });
    let time_pos = api
        .get_property_f64(handle, "time-pos")
        .unwrap_or(0.0)
        .max(0.0);
    let duration = api
        .get_property_f64(handle, "duration")
        .unwrap_or(0.0)
        .max(0.0);
    let buffered_end = api
        .get_property_f64(handle, "demuxer-cache-time")
        .unwrap_or(0.0)
        .max(0.0);
    let volume = api
        .get_property_f64(handle, "volume")
        .unwrap_or(100.0)
        .clamp(0.0, 150.0);
    let muted = api.get_property_flag(handle, "mute").unwrap_or(false);
    let speed = api
        .get_property_f64(handle, "speed")
        .unwrap_or(1.0)
        .clamp(0.25, 4.0);
    let eof_reached = api
        .get_property_flag(handle, "eof-reached")
        .unwrap_or(false);

    let track_count = api.get_property_i64(handle, "track-list/count");
    let chapter_count = api.get_property_i64(handle, "chapter-list/count");
    let raw_aid = api.get_property_string(handle, "aid");
    let raw_sid = api.get_property_string(handle, "sid");
    let raw_vid = api.get_property_string(handle, "vid");

    if *tracks_dirty
        || track_count != track_cache.last_track_count
        || raw_aid != track_cache.last_aid
        || raw_sid != track_cache.last_sid
        || raw_vid != track_cache.last_vid
    {
        let track_list_json = api
            .get_property_string(handle, "track-list")
            .unwrap_or_default();
        let ParsedTrackLists {
            audio,
            subtitle,
            video,
        } = parse_track_list_json(&track_list_json).unwrap_or_default();
        track_cache.audio_tracks = audio;
        track_cache.subtitle_tracks = subtitle;
        track_cache.video_tracks = video;
        track_cache.last_track_count = track_count;
        track_cache.last_aid = raw_aid.clone();
        track_cache.last_sid = raw_sid.clone();
        track_cache.last_vid = raw_vid.clone();
        *tracks_dirty = false;
    }

    if chapter_count != track_cache.last_chapter_count
        || (track_cache.chapters.is_empty() && chapter_count.unwrap_or(0) > 0)
    {
        let chapter_list_json = api
            .get_property_string(handle, "chapter-list")
            .unwrap_or_default();
        track_cache.chapters = parse_chapter_list_json(
            &chapter_list_json,
            (duration > 0.0).then_some(duration),
        );
        track_cache.last_chapter_count = chapter_count;
    }

    let selected_aid = parse_selected_track_id(raw_aid.as_deref(), &track_cache.audio_tracks);
    let selected_sid = parse_selected_track_id(raw_sid.as_deref(), &track_cache.subtitle_tracks);
    let selected_vid = parse_selected_track_id(raw_vid.as_deref(), &track_cache.video_tracks);
    let video_ready = *vo_configured && (playback_restarted || time_pos > 0.01);

    let need_static_diag = *diag_dirty
        || track_cache.video_codec.is_none()
        || track_cache.hwdec_current.is_none()
        || track_cache.video_pixel_format.is_none();
    let mut diag_changed = false;
    if need_static_diag {
        let non_empty = |opt: Option<String>| opt.filter(|s| !s.trim().is_empty());
        let next_codec = non_empty(api.get_property_string(handle, "video-codec"));
        let next_hwdec = non_empty(api.get_property_string(handle, "hwdec-current"));
        let next_pixfmt = non_empty(api.get_property_string(handle, "video-params/pixelformat"));
        let next_hwpix = non_empty(api.get_property_string(handle, "video-params/hw-pixelformat"));
        let next_w = api.get_property_i64(handle, "video-params/w");
        let next_h = api.get_property_i64(handle, "video-params/h");
        if next_codec != track_cache.video_codec
            || next_hwdec != track_cache.hwdec_current
            || next_pixfmt != track_cache.video_pixel_format
            || next_hwpix != track_cache.hw_pixel_format
            || next_w != track_cache.video_width
            || next_h != track_cache.video_height
        {
            diag_changed = true;
        }
        track_cache.video_codec = next_codec;
        track_cache.hwdec_current = next_hwdec;
        track_cache.video_pixel_format = next_pixfmt;
        track_cache.hw_pixel_format = next_hwpix;
        track_cache.video_width = next_w;
        track_cache.video_height = next_h;
        *diag_dirty = false;
    }

    let now = Instant::now();
    let poll_demuxer = track_cache
        .last_diag_poll
        .map(|t| now.duration_since(t) >= Duration::from_secs(3))
        .unwrap_or(true);
    if poll_demuxer {
        track_cache.last_diag_poll = Some(now);
        track_cache.demuxer_cache_bytes = api.get_property_i64(handle, "demuxer-cache-state/total-bytes");
        track_cache.demuxer_fw_bytes = api.get_property_i64(handle, "demuxer-cache-state/fw-bytes");
    }

    let write_diag = diag_changed
        || track_cache
            .last_diag_write
            .map(|t| now.duration_since(t) >= Duration::from_secs(5))
            .unwrap_or(true);
    if write_diag {
        track_cache.last_diag_write = Some(now);
        write_playback_diag_snapshot(diag_ctx, track_cache, true);
    }

    NativePlayerState {
        active: true,
        paused,
        paused_for_cache,
        buffering_percent,
        time_pos,
        duration,
        buffered_end,
        volume,
        muted,
        speed,
        eof_reached,
        audio_tracks: track_cache.audio_tracks.clone(),
        subtitle_tracks: track_cache.subtitle_tracks.clone(),
        video_tracks: track_cache.video_tracks.clone(),
        chapters: track_cache.chapters.clone(),
        selected_aid,
        selected_sid,
        selected_vid,
        video_ready,
        video_codec: track_cache.video_codec.clone(),
        hwdec_current: track_cache.hwdec_current.clone(),
        video_pixel_format: track_cache
            .hw_pixel_format
            .clone()
            .or_else(|| track_cache.video_pixel_format.clone()),
        demuxer_cache_bytes: track_cache.demuxer_cache_bytes,
        error,
    }
}

fn parse_selected_track_id(raw: Option<&str>, tracks: &[NativePlayerTrack]) -> Option<i64> {
    if let Some(raw) = raw {
        let trimmed = raw.trim();
        if trimmed.eq_ignore_ascii_case("no") {
            return None;
        }
        if let Ok(id) = trimmed.parse::<i64>() {
            return Some(id);
        }
    }
    tracks.iter().find(|t| t.selected).map(|t| t.id)
}

/// Builds an `mpv` `lavfi=[...]` audio filter chain for Night Mode (DRC) and a 5-band EQ.
/// Returns an empty string when no audio processing is active.
pub fn build_mpv_audio_filter_chain(night_mode: bool, eq_bands: &[f64]) -> String {
    let freqs = [60, 230, 910, 3600, 14000];
    let mut filters: Vec<String> = Vec::new();

    if night_mode {
        filters.push(
            "acompressor=threshold=-22dB:ratio=4:attack=5:release=180:makeup=4dB".to_string(),
        );
        filters.push("highpass=f=85".to_string());
    }

    for (idx, freq) in freqs.iter().enumerate() {
        let gain = eq_bands.get(idx).copied().unwrap_or(0.0);
        if gain.is_finite() && gain.abs() >= 0.05 {
            let clamped = gain.clamp(-12.0, 12.0);
            filters.push(format!(
                "equalizer=f={freq}:width_type=o:w=1.2:g={clamped:.1}"
            ));
        }
    }

    if filters.is_empty() {
        String::new()
    } else {
        format!("lavfi=[{}]", filters.join(","))
    }
}

/// Maps UI resize mode (`contain`, `cover`, `fill`) to `(keepaspect, panscan)` mpv values.
pub fn resize_mode_mpv_props(mode: &str) -> (&'static str, &'static str) {
    match mode.trim().to_ascii_lowercase().as_str() {
        "cover" => ("yes", "1"),
        "fill" => ("no", "0"),
        _ => ("yes", "0"),
    }
}

/// Maps UI ultrawide/aspect crop mode to `(keepaspect, panscan, video-zoom, video-aspect-override)`.
pub fn aspect_crop_mpv_props(
    mode: &str,
) -> (&'static str, &'static str, &'static str, &'static str) {
    match mode.trim().to_ascii_lowercase().as_str() {
        "ultrawide_21_9" => ("yes", "1", "0.14", "-1"),
        "zoom_fill" => ("yes", "1", "0", "-1"),
        "stretch_16_9" => ("no", "0", "0", "16:9"),
        _ => ("yes", "0", "0", "-1"),
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ParsedTrackLists {
    pub audio: Vec<NativePlayerTrack>,
    pub subtitle: Vec<NativePlayerTrack>,
    pub video: Vec<NativePlayerTrack>,
}

/// Parses libmpv's `chapter-list` JSON array and infers each chapter's `end_time`.
pub fn parse_chapter_list_json(json: &str, duration_secs: Option<f64>) -> Vec<NativePlayerChapter> {
    let trimmed = json.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(trimmed) else {
        return Vec::new();
    };
    let mut parsed: Vec<(String, f64)> = items
        .into_iter()
        .filter_map(|item| {
            let time = item.get("time")?.as_f64()?;
            if !time.is_finite() || time < 0.0 {
                return None;
            }
            let title = item
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Chapter")
                .to_string();
            Some((title, time))
        })
        .collect();

    parsed.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));

    let end_times: Vec<Option<f64>> = (0..parsed.len())
        .map(|i| {
            if i + 1 < parsed.len() {
                let next_t = parsed[i + 1].1;
                (next_t > parsed[i].1).then_some(next_t)
            } else {
                duration_secs.filter(|d| d.is_finite() && *d > parsed[i].1)
            }
        })
        .collect();

    parsed
        .into_iter()
        .zip(end_times)
        .map(|((title, time), end_time)| NativePlayerChapter {
            title,
            time,
            end_time,
        })
        .collect()
}

/// Parses libmpv's `track-list` JSON string into `(audio, subtitle, video)` track lists.
pub fn parse_track_list_json(json: &str) -> Result<ParsedTrackLists, String> {
    let trimmed = json.trim();
    if trimmed.is_empty() {
        return Ok(ParsedTrackLists::default());
    }

    let items: Vec<Value> =
        serde_json::from_str(trimmed).map_err(|e| format!("Invalid track-list JSON: {e}"))?;

    let mut parsed = ParsedTrackLists::default();

    for item in items {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_i64) else {
            continue;
        };
        let Some(track_type) = obj.get("type").and_then(Value::as_str) else {
            continue;
        };

        let title = obj
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let lang = obj
            .get("lang")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let codec = obj
            .get("codec")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let channels = obj
            .get("audio-channels")
            .or_else(|| obj.get("demux-channel-count"))
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok());
        let width = obj
            .get("demux-w")
            .or_else(|| obj.get("w"))
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok());
        let height = obj
            .get("demux-h")
            .or_else(|| obj.get("h"))
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok());
        let selected = obj.get("selected").and_then(Value::as_bool).unwrap_or(false);
        let external = obj.get("external").and_then(Value::as_bool).unwrap_or(false);

        let track = NativePlayerTrack {
            id,
            track_type: track_type.to_string(),
            title,
            lang,
            codec,
            channels,
            width,
            height,
            selected,
            external,
        };

        match track_type {
            "audio" => parsed.audio.push(track),
            "sub" => parsed.subtitle.push(track),
            "video" => parsed.video.push(track),
            _ => {}
        }
    }

    Ok(parsed)
}

fn apply_subtitle_style_options(
    api: &MpvApi,
    handle: *mut MpvHandle,
    style: &NativeSubtitleStyle,
) {
    if let Some(font_size) = style.font_size {
        let scaled = ((font_size as f64) * 2.2).round().clamp(20.0, 120.0);
        let _ = api.set_option_string(handle, "sub-font-size", &format!("{scaled:.0}"));
    }

    if let Some(font_family) = style.font_family.as_deref() {
        match font_family.trim().to_ascii_lowercase().as_str() {
            "serif" => {
                let _ = api.set_option_string(handle, "sub-font", "Georgia");
            }
            "mono" => {
                let _ = api.set_option_string(handle, "sub-font", "Consolas");
            }
            _ => {}
        }
    }

    if let Some(color) = style.color.as_deref().and_then(normalize_hex_color) {
        let _ = api.set_option_string(handle, "sub-color", &color);
    }

    if style.bg_color.is_some() || style.bg_opacity.is_some() {
        let bg_hex = style.bg_color.as_deref().unwrap_or("#000000");
        let opacity = style.bg_opacity.unwrap_or(0.65);
        if let Some(mpv_back) = hex_with_opacity_to_mpv_argb(bg_hex, opacity) {
            let _ = api.set_option_string(handle, "sub-back-color", &mpv_back);
        }
    }

    if let Some(edge) = style.edge_style.as_deref() {
        match edge.trim().to_ascii_lowercase().as_str() {
            "none" => {
                let _ = api.set_option_string(handle, "sub-border-size", "0");
                let _ = api.set_option_string(handle, "sub-shadow-offset", "0");
            }
            "outline" => {
                let _ = api.set_option_string(handle, "sub-border-size", "3.0");
                let _ = api.set_option_string(handle, "sub-shadow-offset", "0");
            }
            _ => {
                let _ = api.set_option_string(handle, "sub-border-size", "1.5");
                let _ = api.set_option_string(handle, "sub-shadow-offset", "1.5");
            }
        }
    }

    if let Some(bottom_offset) = style.bottom_offset {
        let sub_pos = (100.0 - (bottom_offset as f64 / 8.0)).clamp(50.0, 100.0);
        let _ = api.set_option_string(handle, "sub-pos", &format!("{sub_pos:.1}"));
    }

    if let Some(delay_ms) = style.delay_ms {
        let delay_secs = delay_ms as f64 / 1000.0;
        let _ = api.set_option_string(handle, "sub-delay", &format!("{delay_secs:.3}"));
    }
}

fn normalize_hex_color(raw: &str) -> Option<String> {
    let hex = raw.trim().trim_start_matches('#');
    if hex.len() == 3 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        let expanded: String = hex.chars().flat_map(|c| [c, c]).collect();
        return Some(format!("#{}", expanded.to_ascii_uppercase()));
    }
    if (hex.len() == 6 || hex.len() == 8) && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Some(format!("#{}", hex.to_ascii_uppercase()));
    }
    None
}

fn hex_with_opacity_to_mpv_argb(hex: &str, opacity: f64) -> Option<String> {
    let normalized = normalize_hex_color(hex)?;
    let rgb = normalized.trim_start_matches('#');
    let rgb6 = if rgb.len() == 8 { &rgb[2..] } else { rgb };
    let alpha = (opacity.clamp(0.0, 1.0) * 255.0).round() as u8;
    Some(format!("#{alpha:02X}{rgb6}"))
}

fn extract_window_wid(app_handle: &AppHandle) -> Result<i64, String> {
    let window = app_handle
        .get_webview_window("main")
        .ok_or_else(|| "Main window 'main' not found".to_string())?;
    let handle = window
        .window_handle()
        .map_err(|e| format!("Failed retrieving window handle for native player: {e}"))?;
    match handle.as_raw() {
        RawWindowHandle::Win32(h) => Ok(h.hwnd.get() as i64),
        RawWindowHandle::Xlib(h) => Ok(h.window as i64),
        RawWindowHandle::Xcb(h) => Ok(h.window.get() as i64),
        RawWindowHandle::AppKit(h) => Ok(h.ns_view.as_ptr() as i64),
        RawWindowHandle::Wayland(_) => Err(
            "Native embedded libmpv is not supported on Wayland; falling back to HTML5 player."
                .to_string(),
        ),
        other => Err(format!(
            "Unsupported window handle type ({other:?}) for native embedded libmpv"
        )),
    }
}

fn libmpv_file_names() -> &'static [&'static str] {
    if cfg!(windows) {
        &["libmpv-2.dll", "mpv-2.dll"]
    } else if cfg!(target_os = "macos") {
        &["libmpv.2.dylib", "libmpv.dylib"]
    } else {
        &["libmpv.so.2", "libmpv.so"]
    }
}

fn discover_file_candidates(
    app_handle: Option<&AppHandle>,
    extracted: Option<&ExtractedRuntime>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let names = libmpv_file_names();

    // 1. ExtractedRuntime.libmpv_path
    if let Some(ext) = extracted {
        if let Some(path) = ext.libmpv_path.as_ref() {
            candidates.push(path.clone());
        }
    }

    // 2. Exe-adjacent resources/<lib> and <lib>, plus Tauri resource_dir
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            for name in names {
                candidates.push(exe_dir.join("resources").join(name));
                candidates.push(exe_dir.join(name));
            }
        }
    }

    if let Some(handle) = app_handle {
        if let Ok(res_dir) = handle.path().resource_dir() {
            for name in names {
                candidates.push(res_dir.join("resources").join(name));
                candidates.push(res_dir.join(name));
            }
        }
    }

    // 3. Dev workspace target/native-deps/<lib>
    for name in names {
        candidates.push(PathBuf::from("target").join("native-deps").join(name));
        candidates.push(PathBuf::from("..").join("target").join("native-deps").join(name));
        candidates.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("target")
                .join("native-deps")
                .join(name),
        );
    }

    candidates
}

fn discover_and_load_mpv(
    app_handle: Option<&AppHandle>,
    extracted: Option<&ExtractedRuntime>,
) -> Result<(String, MpvApi), String> {
    let mut errors = Vec::new();

    for path in discover_file_candidates(app_handle, extracted) {
        if path.is_file() {
            let norm = normalize_fs_path(&path);
            match MpvApi::load(norm.as_os_str()) {
                Ok(api) => return Ok((norm.to_string_lossy().into_owned(), api)),
                Err(err) => errors.push(err),
            }
        }
    }

    // 4. System loader names
    for sys_name in ["libmpv-2.dll", "mpv-2.dll", "libmpv.so.2", "libmpv.so"] {
        match MpvApi::load(std::ffi::OsStr::new(sys_name)) {
            Ok(api) => return Ok((sys_name.to_string(), api)),
            Err(err) => errors.push(err),
        }
    }

    Err(format!(
        "Could not locate or load libmpv shared library ({} attempts)",
        errors.len()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_track_list_json_across_audio_subtitle_and_video() {
        let json = r#"[
            {
                "id": 1,
                "type": "video",
                "codec": "hevc",
                "demux-w": 3840,
                "demux-h": 2160,
                "selected": true,
                "external": false
            },
            {
                "id": 1,
                "type": "audio",
                "title": "English Atmos",
                "lang": "eng",
                "codec": "eac3",
                "audio-channels": 6,
                "selected": true,
                "external": false
            },
            {
                "id": 2,
                "type": "audio",
                "title": "Hindi",
                "lang": "hin",
                "codec": "aac",
                "demux-channel-count": 2,
                "selected": false,
                "external": false
            },
            {
                "id": 1,
                "type": "sub",
                "title": "English SDH",
                "lang": "eng",
                "codec": "subrip",
                "selected": false,
                "external": false
            },
            {
                "id": 2,
                "type": "sub",
                "title": "External SRT",
                "lang": "en",
                "codec": "subrip",
                "selected": true,
                "external": true
            }
        ]"#;

        let parsed = parse_track_list_json(json).expect("valid track-list JSON");
        let audio = parsed.audio;
        let subs = parsed.subtitle;
        let video = parsed.video;
        assert_eq!(video.len(), 1);
        assert_eq!(video[0].id, 1);
        assert_eq!(video[0].track_type, "video");
        assert_eq!(video[0].codec.as_deref(), Some("hevc"));
        assert_eq!(video[0].width, Some(3840));
        assert_eq!(video[0].height, Some(2160));
        assert!(video[0].selected);

        assert_eq!(audio.len(), 2);
        assert_eq!(audio[0].title.as_deref(), Some("English Atmos"));
        assert_eq!(audio[0].lang.as_deref(), Some("eng"));
        assert_eq!(audio[0].channels, Some(6));
        assert!(audio[0].selected);
        assert_eq!(audio[1].id, 2);
        assert_eq!(audio[1].channels, Some(2));
        assert!(!audio[1].selected);

        assert_eq!(subs.len(), 2);
        assert_eq!(subs[0].id, 1);
        assert!(!subs[0].external);
        assert_eq!(subs[1].id, 2);
        assert!(subs[1].selected);
        assert!(subs[1].external);
    }

    #[test]
    fn parses_empty_or_invalid_track_list_json() {
        let parsed = parse_track_list_json("   ").expect("empty string ok");
        assert!(parsed.audio.is_empty() && parsed.subtitle.is_empty() && parsed.video.is_empty());

        let err = parse_track_list_json("{not-an-array").expect_err("invalid json errors");
        assert!(err.contains("Invalid track-list JSON"));
    }

    #[test]
    fn maps_resize_modes_to_mpv_keepaspect_and_panscan() {
        assert_eq!(resize_mode_mpv_props("contain"), ("yes", "0"));
        assert_eq!(resize_mode_mpv_props("cover"), ("yes", "1"));
        assert_eq!(resize_mode_mpv_props("fill"), ("no", "0"));
        assert_eq!(resize_mode_mpv_props("COVER"), ("yes", "1"));
        assert_eq!(resize_mode_mpv_props("unknown"), ("yes", "0"));
    }

    #[test]
    fn maps_aspect_crop_modes_to_mpv_props() {
        assert_eq!(aspect_crop_mpv_props("off"), ("yes", "0", "0", "-1"));
        assert_eq!(
            aspect_crop_mpv_props("ultrawide_21_9"),
            ("yes", "1", "0.14", "-1")
        );
        assert_eq!(aspect_crop_mpv_props("zoom_fill"), ("yes", "1", "0", "-1"));
        assert_eq!(
            aspect_crop_mpv_props("stretch_16_9"),
            ("no", "0", "0", "16:9")
        );
    }

    #[test]
    fn formats_subtitle_colors_and_opacity() {
        assert_eq!(normalize_hex_color("#fff").as_deref(), Some("#FFFFFF"));
        assert_eq!(
            hex_with_opacity_to_mpv_argb("#000000", 0.65).as_deref(),
            Some("#A6000000")
        );
        assert_eq!(
            hex_with_opacity_to_mpv_argb("#112233", 0.0).as_deref(),
            Some("#00112233")
        );
    }

    #[test]
    fn builds_mpv_audio_filter_chain_for_drc_and_eq() {
        assert_eq!(build_mpv_audio_filter_chain(false, &[0.0, 0.0, 0.0, 0.0, 0.0]), "");
        let drc_only = build_mpv_audio_filter_chain(true, &[]);
        assert!(drc_only.starts_with("lavfi=["));
        assert!(drc_only.contains("acompressor="));
        assert!(drc_only.contains("highpass=f=85"));
        let combined = build_mpv_audio_filter_chain(true, &[3.5, 0.0, 2.0, 20.0, -4.0]);
        assert!(combined.contains("equalizer=f=60:width_type=o:w=1.2:g=3.5"));
        assert!(combined.contains("equalizer=f=3600:width_type=o:w=1.2:g=12.0"));
        assert!(combined.contains("equalizer=f=14000:width_type=o:w=1.2:g=-4.0"));
        assert!(!combined.contains("equalizer=f=230"));
    }

    #[test]
    fn fast_mpv_options_include_memory_caps() {
        assert!(FAST_MPV_OPTIONS.contains(&("vd-lavc-dr", "no")));
        assert!(FAST_MPV_OPTIONS.contains(&("hwdec-extra-frames", "3")));
        assert!(FAST_MPV_OPTIONS.contains(&("fbo-format", "rgb10_a2")));
        assert!(FAST_MPV_OPTIONS.contains(&("demuxer-mkv-subtitle-preroll", "no")));
        assert!(FAST_MPV_OPTIONS.contains(&("demuxer-donate-buffer", "no")));
        assert!(FAST_MPV_OPTIONS.contains(&("vd-lavc-threads", "4")));
    }

    #[test]
    fn parses_chapter_list_json_with_end_times() {
        let json = r#"[
            {"title":"Opening","time":85.0},
            {"title":"Prologue","time":0.0},
            {"title":"Episode","time":175.5}
        ]"#;
        let chapters = parse_chapter_list_json(json, Some(1420.0));
        assert_eq!(chapters.len(), 3);
        assert_eq!(chapters[0].title, "Prologue");
        assert_eq!(chapters[0].time, 0.0);
        assert_eq!(chapters[0].end_time, Some(85.0));
        assert_eq!(chapters[1].title, "Opening");
        assert_eq!(chapters[1].end_time, Some(175.5));
        assert_eq!(chapters[2].title, "Episode");
        assert_eq!(chapters[2].end_time, Some(1420.0));
    }
}
