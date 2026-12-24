use std::io::{Read, Write};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use cs_core::models::DiscordPresencePayload;
use serde_json::json;
use uuid::Uuid;

const DISCORD_CLIENT_ID: &str = "1317471216944545802";
const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;

#[cfg(windows)]
type IpcStream = std::fs::File;
#[cfg(unix)]
type IpcStream = std::os::unix::net::UnixStream;

/// Lightweight cross-platform Discord Rich Presence IPC client.
/// Fails silently whenever Discord is closed or not installed.
#[derive(Default)]
pub struct DiscordPresenceClient {
    conn: Mutex<Option<IpcStream>>,
}

impl DiscordPresenceClient {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn update(&self, payload: &DiscordPresencePayload) {
        let mut guard = self.conn.lock().unwrap_or_else(|p| p.into_inner());
        if guard.is_none() {
            if let Some(stream) = connect_and_handshake() {
                *guard = Some(stream);
            } else {
                return;
            }
        }

        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);

        let mut activity = serde_json::Map::new();
        activity.insert("details".to_string(), json!(payload.details));
        activity.insert("state".to_string(), json!(payload.state));
        activity.insert("type".to_string(), json!(3)); // Watching

        if !payload.paused {
            if let Some(pos) = payload.position_secs.filter(|p| p.is_finite() && *p >= 0.0) {
                let start = (now_secs - pos.round() as i64).max(0);
                let mut ts = serde_json::Map::new();
                ts.insert("start".to_string(), json!(start));
                if let Some(dur) = payload.duration_secs.filter(|d| d.is_finite() && *d > pos) {
                    let remaining = (dur - pos).round() as i64;
                    ts.insert("end".to_string(), json!(now_secs + remaining));
                }
                activity.insert("timestamps".to_string(), serde_json::Value::Object(ts));
            }
        }

        let frame = json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": std::process::id(),
                "activity": activity,
            },
            "nonce": Uuid::new_v4().to_string(),
        });

        if let Some(stream) = guard.as_mut() {
            if write_ipc_frame(stream, OP_FRAME, &frame.to_string()).is_err() {
                *guard = None;
            }
        }
    }

    pub fn clear(&self) {
        let mut guard = self.conn.lock().unwrap_or_else(|p| p.into_inner());
        let Some(stream) = guard.as_mut() else {
            return;
        };
        let frame = json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": std::process::id(),
                "activity": serde_json::Value::Null,
            },
            "nonce": Uuid::new_v4().to_string(),
        });
        if write_ipc_frame(stream, OP_FRAME, &frame.to_string()).is_err() {
            *guard = None;
        }
    }
}

fn write_ipc_frame(stream: &mut IpcStream, opcode: u32, payload: &str) -> std::io::Result<()> {
    let bytes = payload.as_bytes();
    let mut header = [0u8; 8];
    header[..4].copy_from_slice(&opcode.to_le_bytes());
    header[4..8].copy_from_slice(&(bytes.len() as u32).to_le_bytes());
    stream.write_all(&header)?;
    stream.write_all(bytes)?;
    stream.flush()
}

fn read_ipc_frame_best_effort(stream: &mut IpcStream) {
    let mut header = [0u8; 8];
    if stream.read_exact(&mut header).is_ok() {
        let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        if len > 0 && len <= 65_536 {
            let mut body = vec![0u8; len];
            let _ = stream.read_exact(&mut body);
        }
    }
}

fn connect_and_handshake() -> Option<IpcStream> {
    let mut stream = open_discord_ipc()?;
    let handshake = json!({
        "v": 1,
        "client_id": DISCORD_CLIENT_ID,
    });
    if write_ipc_frame(&mut stream, OP_HANDSHAKE, &handshake.to_string()).is_err() {
        return None;
    }
    read_ipc_frame_best_effort(&mut stream);
    Some(stream)
}

#[cfg(windows)]
fn open_discord_ipc() -> Option<IpcStream> {
    use std::fs::OpenOptions;
    for i in 0..10 {
        let pipe_path = format!(r"\\.\pipe\discord-ipc-{i}");
        if let Ok(file) = OpenOptions::new().read(true).write(true).open(&pipe_path) {
            return Some(file);
        }
    }
    None
}

#[cfg(unix)]
fn open_discord_ipc() -> Option<IpcStream> {
    use std::os::unix::net::UnixStream;
    use std::path::PathBuf;
    let mut bases = Vec::new();
    for env_key in ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"] {
        if let Ok(val) = std::env::var(env_key) {
            if !val.trim().is_empty() {
                bases.push(PathBuf::from(val));
            }
        }
    }
    bases.push(PathBuf::from("/tmp"));

    for base in bases {
        for i in 0..10 {
            let sock = base.join(format!("discord-ipc-{i}"));
            if sock.exists() {
                if let Ok(stream) = UnixStream::connect(&sock) {
                    let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(500)));
                    let _ = stream.set_write_timeout(Some(std::time::Duration::from_millis(500)));
                    return Some(stream);
                }
            }
        }
    }
    None
}
