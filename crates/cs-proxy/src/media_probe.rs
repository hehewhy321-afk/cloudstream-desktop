use anyhow::{Context, Result};
use axum::body::Body;
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::{Child, Command};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrackInfo {
    pub index: usize,
    pub stream_index: usize,
    pub codec: String,
    pub language: Option<String>,
    pub title: Option<String>,
    pub channels: Option<u32>,
    pub channel_layout: Option<String>,
    pub browser_supported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct StreamMediaInfo {
    pub ffmpeg_available: bool,
    pub duration_secs: Option<f64>,
    pub video_codec: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub audio_tracks: Vec<AudioTrackInfo>,
    pub needs_audio_transcode: bool,
}

pub fn discover_media_binary(name: &str) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(&exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    #[cfg(windows)]
    {
        let mut candidates = Vec::new();
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            candidates.push(
                PathBuf::from(local_app)
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links")
                    .join(&exe_name),
            );
        }
        if let Ok(pf) = std::env::var("ProgramFiles") {
            candidates.push(
                PathBuf::from(pf)
                    .join("ffmpeg")
                    .join("bin")
                    .join(&exe_name),
            );
        }
        candidates.push(PathBuf::from(r"C:\ffmpeg\bin").join(&exe_name));
        for c in candidates {
            if c.is_file() {
                return Some(c);
            }
        }
    }

    #[cfg(not(windows))]
    {
        for dir in ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"] {
            let c = PathBuf::from(dir).join(&exe_name);
            if c.is_file() {
                return Some(c);
            }
        }
    }

    None
}

pub fn is_browser_supported_audio_codec(codec: &str) -> bool {
    let c = codec.trim().to_ascii_lowercase();
    if c.is_empty() {
        return true;
    }
    matches!(
        c.as_str(),
        "aac" | "mp3" | "opus" | "vorbis" | "flac" | "mp4a" | "alac"
    )
}

fn format_ffmpeg_headers(
    referer: Option<&str>,
    headers: &HashMap<String, String>,
) -> Option<String> {
    let mut lines = Vec::new();
    let mut has_referer = false;
    for (k, v) in headers {
        let key = k.trim();
        let val = v.trim();
        if key.is_empty() || val.is_empty() {
            continue;
        }
        if key.eq_ignore_ascii_case("referer") {
            has_referer = true;
        }
        lines.push(format!("{key}: {val}"));
    }
    if !has_referer {
        if let Some(r) = referer.map(str::trim).filter(|s| !s.is_empty()) {
            lines.push(format!("Referer: {r}"));
        }
    }
    if lines.is_empty() {
        None
    } else {
        Some(format!("{}\r\n", lines.join("\r\n")))
    }
}

pub fn parse_ffprobe_json(json_str: &str, ffmpeg_available: bool) -> Result<StreamMediaInfo> {
    let root: Value = serde_json::from_str(json_str).context("Invalid ffprobe JSON output")?;
    let duration_secs = root
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0);

    let mut video_codec = None;
    let mut width = None;
    let mut height = None;
    let mut audio_tracks = Vec::new();

    if let Some(streams) = root.get("streams").and_then(|s| s.as_array()) {
        let mut audio_ordinal = 0usize;
        for s in streams {
            let codec_type = s
                .get("codec_type")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let codec_name = s
                .get("codec_name")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string();

            if codec_type == "video" && video_codec.is_none() {
                video_codec = Some(codec_name);
                width = s.get("width").and_then(|v| v.as_u64()).map(|v| v as u32);
                height = s.get("height").and_then(|v| v.as_u64()).map(|v| v as u32);
            } else if codec_type == "audio" {
                let stream_index = s
                    .get("index")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(audio_ordinal as u64) as usize;
                let tags = s.get("tags");
                let language = tags
                    .and_then(|t| t.get("language"))
                    .and_then(|v| v.as_str())
                    .map(|v| v.trim().to_string())
                    .filter(|v| !v.is_empty());
                let title = tags
                    .and_then(|t| t.get("title").or_else(|| t.get("handler_name")))
                    .and_then(|v| v.as_str())
                    .map(|v| v.trim().to_string())
                    .filter(|v| !v.is_empty());
                let channels = s.get("channels").and_then(|v| v.as_u64()).map(|v| v as u32);
                let channel_layout = s
                    .get("channel_layout")
                    .and_then(|v| v.as_str())
                    .map(|v| v.trim().to_string())
                    .filter(|v| !v.is_empty());
                let browser_supported = is_browser_supported_audio_codec(&codec_name);

                audio_tracks.push(AudioTrackInfo {
                    index: audio_ordinal,
                    stream_index,
                    codec: codec_name,
                    language,
                    title,
                    channels,
                    channel_layout,
                    browser_supported,
                });
                audio_ordinal += 1;
            }
        }
    }

    let needs_audio_transcode = audio_tracks
        .first()
        .map(|first| !first.browser_supported)
        .unwrap_or(false);

    Ok(StreamMediaInfo {
        ffmpeg_available,
        duration_secs,
        video_codec,
        width,
        height,
        audio_tracks,
        needs_audio_transcode,
    })
}

pub async fn probe_stream_media(
    url: &str,
    referer: Option<&str>,
    headers: &HashMap<String, String>,
) -> StreamMediaInfo {
    let ffmpeg_available = discover_media_binary("ffmpeg").is_some();
    let Some(ffprobe_bin) = discover_media_binary("ffprobe") else {
        return StreamMediaInfo {
            ffmpeg_available,
            ..Default::default()
        };
    };

    let mut cmd = Command::new(ffprobe_bin);
    cmd.arg("-v")
        .arg("quiet")
        .arg("-probesize")
        .arg("10M")
        .arg("-analyzeduration")
        .arg("5M")
        .arg("-print_format")
        .arg("json")
        .arg("-show_streams")
        .arg("-show_format");

    if let Some(hdrs) = format_ffmpeg_headers(referer, headers) {
        cmd.arg("-headers").arg(hdrs);
    }

    cmd.arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = match tokio::time::timeout(Duration::from_secs(15), cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => out,
        _ => {
            return StreamMediaInfo {
                ffmpeg_available,
                ..Default::default()
            }
        }
    };

    let text = String::from_utf8_lossy(&output.stdout);
    parse_ffprobe_json(&text, ffmpeg_available).unwrap_or(StreamMediaInfo {
        ffmpeg_available,
        ..Default::default()
    })
}

pub fn spawn_audio_remux_body(
    url: &str,
    referer: Option<&str>,
    headers: &HashMap<String, String>,
    audio_index: usize,
    start_secs: f64,
) -> Result<Body> {
    let ffmpeg_bin = discover_media_binary("ffmpeg")
        .context("ffmpeg executable was not found for 4K audio remuxing")?;

    let mut cmd = Command::new(ffmpeg_bin);
    cmd.arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-fflags")
        .arg("+genpts+discardcorrupt")
        .arg("-probesize")
        .arg("10M")
        .arg("-analyzeduration")
        .arg("5M");

    if let Some(hdrs) = format_ffmpeg_headers(referer, headers) {
        cmd.arg("-headers").arg(hdrs);
    }

    cmd.arg("-reconnect")
        .arg("1")
        .arg("-reconnect_streamed")
        .arg("1")
        .arg("-reconnect_delay_max")
        .arg("4");

    if start_secs.is_finite() && start_secs > 0.5 {
        // Align stream-copied video and transcoded audio to the exact same IDR keyframe
        // so 4K MKV/MP4 files with 5-10s GOPs never start with 2-8s A/V desync.
        cmd.arg("-noaccurate_seek")
            .arg("-ss")
            .arg(format!("{start_secs:.3}"));
    }

    cmd.arg("-i")
        .arg(url)
        .arg("-map")
        .arg("0:v:0")
        .arg("-map")
        .arg(format!("0:a:{audio_index}?"))
        .arg("-c:v")
        .arg("copy")
        .arg("-c:a")
        .arg("aac")
        .arg("-b:a")
        .arg("256k")
        .arg("-ac")
        .arg("2")
        .arg("-ar")
        .arg("48000")
        .arg("-af")
        .arg("aresample=async=1:min_hard_comp=0.100000:first_pts=0")
        .arg("-avoid_negative_ts")
        .arg("make_zero")
        .arg("-muxpreload")
        .arg("0")
        .arg("-muxdelay")
        .arg("0")
        .arg("-max_muxing_queue_size")
        .arg("4096")
        .arg("-movflags")
        .arg("frag_keyframe+empty_moov+default_base_moof")
        .arg("-f")
        .arg("mp4")
        .arg("pipe:1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child: Child = cmd.spawn().context("Failed to spawn ffmpeg remuxer")?;
    let stdout = child
        .stdout
        .take()
        .context("Failed to open ffmpeg stdout pipe")?;

    let stream = futures_util::stream::unfold(
        (child, stdout, vec![0u8; 131_072]),
        |(mut child, mut stdout, mut buf)| async move {
            match stdout.read(&mut buf).await {
                Ok(0) => {
                    let _ = child.wait().await;
                    None
                }
                Ok(n) => {
                    let chunk = Bytes::copy_from_slice(&buf[..n]);
                    Some((Ok::<Bytes, std::io::Error>(chunk), (child, stdout, buf)))
                }
                Err(err) => {
                    let _ = child.start_kill();
                    Some((Err(err), (child, stdout, buf)))
                }
            }
        },
    );

    Ok(Body::from_stream(stream))
}

/// Quantizes a seek timestamp into 10-second buckets to maximize thumbnail cache reuse.
pub fn quantize_thumb_bucket(secs: f64) -> u64 {
    if !secs.is_finite() || secs <= 0.0 {
        return 0;
    }
    ((secs / 10.0).floor() as u64) * 10
}

#[allow(clippy::too_many_arguments)]
async fn run_ffmpeg_thumb(
    ffmpeg_bin: &Path,
    url: &str,
    referer: Option<&str>,
    headers: &HashMap<String, String>,
    seek_secs: f64,
    probesize: &str,
    analyzeduration: &str,
    timeout_secs: u64,
) -> Result<Bytes> {
    let mut cmd = Command::new(ffmpeg_bin);
    cmd.arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-fflags")
        .arg("+fastseek+nobuffer+discardcorrupt")
        .arg("-flags")
        .arg("low_delay");

    if referer.is_some() || !headers.is_empty() {
        if let Some(hdrs) = format_ffmpeg_headers(referer, headers) {
            cmd.arg("-headers").arg(hdrs);
        }
    }

    cmd.arg("-probesize")
        .arg(probesize)
        .arg("-analyzeduration")
        .arg(analyzeduration)
        .arg("-noaccurate_seek")
        .arg("-skip_frame")
        .arg("nokey")
        .arg("-ss")
        .arg(format!("{seek_secs:.1}"))
        .arg("-i")
        .arg(url)
        .arg("-an")
        .arg("-sn")
        .arg("-dn")
        .arg("-threads")
        .arg("2")
        .arg("-frames:v")
        .arg("1")
        .arg("-vf")
        .arg("scale=160:-2:flags=fast_bilinear")
        .arg("-q:v")
        .arg("9")
        .arg("-f")
        .arg("image2pipe")
        .arg("-vcodec")
        .arg("mjpeg")
        .arg("pipe:1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output())
        .await
        .context("Seek thumbnail extraction timed out")??;
    if !output.status.success() || output.stdout.is_empty() {
        anyhow::bail!("ffmpeg failed to extract seek thumbnail frame");
    }
    Ok(Bytes::from(output.stdout))
}

/// Extracts a single lightweight JPEG seek-bar preview frame at `timestamp_secs` via ffmpeg.
///
/// Uses a fast low-probe keyframe pass first (skipping audio/subtitle/data streams), then
/// falls back once to a slightly deeper probe for containers with larger headers.
pub async fn capture_seek_thumbnail(
    url: &str,
    referer: Option<&str>,
    headers: &HashMap<String, String>,
    timestamp_secs: f64,
) -> Result<Bytes> {
    let ffmpeg_bin =
        discover_media_binary("ffmpeg").context("ffmpeg not available for thumbnails")?;
    let seek_secs = timestamp_secs.max(0.0);

    match run_ffmpeg_thumb(
        &ffmpeg_bin,
        url,
        referer,
        headers,
        seek_secs,
        "256k",
        "250000",
        5,
    )
    .await
    {
        Ok(bytes) => Ok(bytes),
        Err(_) => {
            run_ffmpeg_thumb(
                &ffmpeg_bin,
                url,
                referer,
                headers,
                seek_secs,
                "1M",
                "750000",
                6,
            )
            .await
        }
    }
}
