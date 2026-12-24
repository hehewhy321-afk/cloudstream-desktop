use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::response::Response;
use dashmap::DashMap;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::broadcast;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchTogetherMedia {
    pub api_name: String,
    pub media_url: String,
    pub title: String,
    #[serde(default)]
    pub poster_url: Option<String>,
    pub episode_data: String,
    #[serde(default)]
    pub episode_name: Option<String>,
    #[serde(default)]
    pub season: Option<i32>,
    #[serde(default)]
    pub episode: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchTogetherParticipant {
    pub id: String,
    pub name: String,
    pub is_host: bool,
    pub joined_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchTogetherRoomState {
    pub room_code: String,
    pub host_id: String,
    pub allow_guest_control: bool,
    pub media: Option<WatchTogetherMedia>,
    pub playing: bool,
    pub position_secs: f64,
    pub playback_rate: f64,
    pub updated_at_ms: i64,
    pub participants: Vec<WatchTogetherParticipant>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchTogetherHostInfo {
    pub room_code: String,
    pub lan_ws_url: String,
    pub local_ws_url: String,
    pub port: u16,
}

struct RoomInner {
    room_code: String,
    host_id: String,
    allow_guest_control: bool,
    media: Option<WatchTogetherMedia>,
    playing: bool,
    position_secs: f64,
    playback_rate: f64,
    updated_at_ms: i64,
    participants: HashMap<String, WatchTogetherParticipant>,
}

impl RoomInner {
    fn new(room_code: String) -> Self {
        Self {
            room_code,
            host_id: String::new(),
            allow_guest_control: false,
            media: None,
            playing: false,
            position_secs: 0.0,
            playback_rate: 1.0,
            updated_at_ms: now_ms(),
            participants: HashMap::new(),
        }
    }

    fn snapshot(&self) -> WatchTogetherRoomState {
        let mut participants: Vec<WatchTogetherParticipant> =
            self.participants.values().cloned().collect();
        participants.sort_by_key(|a| a.joined_at_ms);
        WatchTogetherRoomState {
            room_code: self.room_code.clone(),
            host_id: self.host_id.clone(),
            allow_guest_control: self.allow_guest_control,
            media: self.media.clone(),
            playing: self.playing,
            position_secs: self.position_secs,
            playback_rate: self.playback_rate,
            updated_at_ms: self.updated_at_ms,
            participants,
        }
    }
}

pub struct WatchTogetherRoom {
    inner: Mutex<RoomInner>,
    tx: broadcast::Sender<String>,
}

impl WatchTogetherRoom {
    fn new(room_code: String) -> Self {
        let (tx, _) = broadcast::channel(256);
        Self {
            inner: Mutex::new(RoomInner::new(room_code)),
            tx,
        }
    }

    fn broadcast_value(&self, val: &Value) {
        if let Ok(text) = serde_json::to_string(val) {
            let _ = self.tx.send(text);
        }
    }

    fn broadcast_room_state(&self, state: &WatchTogetherRoomState) {
        self.broadcast_value(&json!({
            "type": "room_state",
            "state": state,
        }));
    }
}

#[derive(Default)]
pub struct WatchTogetherHub {
    rooms: DashMap<String, Arc<WatchTogetherRoom>>,
}

impl WatchTogetherHub {
    pub fn new() -> Self {
        Self {
            rooms: DashMap::new(),
        }
    }

    pub fn normalize_code(raw: &str) -> String {
        let cleaned: String = raw
            .trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect();
        if cleaned.is_empty() {
            generate_room_code()
        } else {
            cleaned.to_ascii_uppercase()
        }
    }

    fn get_or_create_room(&self, room_code: &str) -> Arc<WatchTogetherRoom> {
        let normalized = Self::normalize_code(room_code);
        self.rooms
            .entry(normalized.clone())
            .or_insert_with(|| Arc::new(WatchTogetherRoom::new(normalized)))
            .clone()
    }

    fn cleanup_if_empty(&self, room_code: &str, room: &Arc<WatchTogetherRoom>) {
        let empty = room
            .inner
            .lock()
            .map(|g| g.participants.is_empty())
            .unwrap_or(false);
        if empty {
            self.rooms.remove(room_code);
        }
    }
}

pub fn generate_room_code() -> String {
    const CHARSET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let uuid = Uuid::new_v4();
    let bytes = uuid.as_bytes();
    let suffix: String = (0..6)
        .map(|i| {
            let idx = (bytes[i] as usize) % CHARSET.len();
            CHARSET[idx] as char
        })
        .collect();
    format!("CS-{suffix}")
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum IncomingMsg {
    Hello {
        #[serde(rename = "clientId", default)]
        client_id: Option<String>,
        name: String,
        #[serde(rename = "allowGuestControl", default)]
        allow_guest_control: Option<bool>,
    },
    Sync {
        action: String,
        playing: bool,
        #[serde(rename = "positionSecs")]
        position_secs: f64,
        #[serde(rename = "playbackRate", default = "default_rate")]
        playback_rate: f64,
        #[serde(rename = "sentAtMs", default)]
        sent_at_ms: Option<i64>,
    },
    Media {
        media: WatchTogetherMedia,
    },
    Chat {
        text: String,
    },
    Reaction {
        emoji: String,
    },
    Config {
        #[serde(rename = "allowGuestControl")]
        allow_guest_control: bool,
    },
    Ping {
        #[serde(rename = "sentAtMs", default)]
        sent_at_ms: i64,
    },
}

fn default_rate() -> f64 {
    1.0
}

pub async fn handle_watch_together_ws(
    ws: WebSocketUpgrade,
    hub: Arc<WatchTogetherHub>,
    room_code: String,
) -> Response {
    let normalized = WatchTogetherHub::normalize_code(&room_code);
    ws.on_upgrade(move |socket| run_ws_session(socket, hub, normalized))
}

pub async fn ws_watch_together_route(
    ws: WebSocketUpgrade,
    Path(room_code): Path<String>,
    State(hub): State<Arc<WatchTogetherHub>>,
) -> Response {
    handle_watch_together_ws(ws, hub, room_code).await
}

async fn run_ws_session(socket: WebSocket, hub: Arc<WatchTogetherHub>, room_code: String) {
    let room = hub.get_or_create_room(&room_code);
    let mut rx = room.tx.subscribe();
    let (mut ws_sender, mut ws_receiver) = socket.split();

    let (direct_tx, mut direct_rx) = tokio::sync::mpsc::unbounded_channel::<String>();

    let writer_task = tokio::spawn(async move {
        loop {
            tokio::select! {
                biased;
                Some(direct_msg) = direct_rx.recv() => {
                    if ws_sender.send(Message::Text(direct_msg.into())).await.is_err() {
                        break;
                    }
                }
                res = rx.recv() => {
                    match res {
                        Ok(broadcast_msg) => {
                            if ws_sender.send(Message::Text(broadcast_msg.into())).await.is_err() {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }
    });

    let mut participant_id: Option<String> = None;
    let mut participant_name: String = "Guest".to_string();

    while let Some(Ok(frame)) = ws_receiver.next().await {
        let text = match frame {
            Message::Text(t) => t.to_string(),
            Message::Close(_) => break,
            Message::Ping(_) | Message::Pong(_) | Message::Binary(_) => continue,
        };

        let Ok(msg) = serde_json::from_str::<IncomingMsg>(&text) else {
            continue;
        };

        match msg {
            IncomingMsg::Hello {
                client_id,
                name,
                allow_guest_control,
            } => {
                let id = client_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| Uuid::new_v4().to_string());
                let clean_name = {
                    let trimmed = name.trim();
                    if trimmed.is_empty() {
                        "Viewer".to_string()
                    } else {
                        trimmed.chars().take(40).collect()
                    }
                };

                participant_id = Some(id.clone());
                participant_name = clean_name.clone();

                let snapshot = {
                    let mut inner = room.inner.lock().unwrap_or_else(|p| p.into_inner());
                    let becoming_host = inner.host_id.is_empty()
                        || !inner.participants.contains_key(&inner.host_id);
                    if becoming_host {
                        inner.host_id = id.clone();
                        if let Some(allow) = allow_guest_control {
                            inner.allow_guest_control = allow;
                        }
                    }
                    let joined = WatchTogetherParticipant {
                        id: id.clone(),
                        name: clean_name.clone(),
                        is_host: inner.host_id == id,
                        joined_at_ms: now_ms(),
                    };
                    inner.participants.insert(id.clone(), joined);
                    inner.snapshot()
                };

                if let Ok(direct_payload) = serde_json::to_string(&json!({
                    "type": "welcome",
                    "clientId": id,
                    "state": snapshot,
                })) {
                    let _ = direct_tx.send(direct_payload);
                }

                room.broadcast_room_state(&snapshot);
                room.broadcast_value(&json!({
                    "type": "chat",
                    "id": Uuid::new_v4().to_string(),
                    "senderId": "system",
                    "senderName": "System",
                    "text": format!("{clean_name} joined the watch party"),
                    "sentAtMs": now_ms(),
                    "system": true,
                }));
            }

            IncomingMsg::Sync {
                action,
                playing,
                position_secs,
                playback_rate,
                sent_at_ms,
            } => {
                let Some(ref sender_id) = participant_id else {
                    continue;
                };
                let (allowed, updated_at) = {
                    let mut inner = room.inner.lock().unwrap_or_else(|p| p.into_inner());
                    let ok = inner.host_id == *sender_id || inner.allow_guest_control;
                    if ok {
                        inner.playing = playing;
                        inner.position_secs = position_secs.max(0.0);
                        inner.playback_rate = playback_rate.clamp(0.25, 4.0);
                        inner.updated_at_ms = sent_at_ms.unwrap_or_else(now_ms);
                    }
                    (ok, inner.updated_at_ms)
                };
                if allowed {
                    room.broadcast_value(&json!({
                        "type": "sync",
                        "senderId": sender_id,
                        "action": action,
                        "playing": playing,
                        "positionSecs": position_secs.max(0.0),
                        "playbackRate": playback_rate.clamp(0.25, 4.0),
                        "sentAtMs": updated_at,
                    }));
                }
            }

            IncomingMsg::Media { media } => {
                let Some(ref sender_id) = participant_id else {
                    continue;
                };
                let maybe_snapshot = {
                    let mut inner = room.inner.lock().unwrap_or_else(|p| p.into_inner());
                    let ok = inner.host_id == *sender_id || inner.allow_guest_control;
                    if ok {
                        inner.media = Some(media.clone());
                        inner.playing = true;
                        inner.position_secs = 0.0;
                        inner.updated_at_ms = now_ms();
                        Some(inner.snapshot())
                    } else {
                        None
                    }
                };
                if let Some(snapshot) = maybe_snapshot {
                    room.broadcast_value(&json!({
                        "type": "media",
                        "senderId": sender_id,
                        "media": media,
                    }));
                    room.broadcast_room_state(&snapshot);
                }
            }

            IncomingMsg::Chat { text } => {
                let Some(ref sender_id) = participant_id else {
                    continue;
                };
                let clean = text.trim();
                if clean.is_empty() {
                    continue;
                }
                let bounded: String = clean.chars().take(500).collect();
                room.broadcast_value(&json!({
                    "type": "chat",
                    "id": Uuid::new_v4().to_string(),
                    "senderId": sender_id,
                    "senderName": participant_name,
                    "text": bounded,
                    "sentAtMs": now_ms(),
                    "system": false,
                }));
            }

            IncomingMsg::Reaction { emoji } => {
                let Some(ref sender_id) = participant_id else {
                    continue;
                };
                let clean: String = emoji.trim().chars().take(8).collect();
                if clean.is_empty() {
                    continue;
                }
                room.broadcast_value(&json!({
                    "type": "reaction",
                    "id": Uuid::new_v4().to_string(),
                    "senderId": sender_id,
                    "senderName": participant_name,
                    "emoji": clean,
                    "sentAtMs": now_ms(),
                }));
            }

            IncomingMsg::Config { allow_guest_control } => {
                let Some(ref sender_id) = participant_id else {
                    continue;
                };
                let maybe_snapshot = {
                    let mut inner = room.inner.lock().unwrap_or_else(|p| p.into_inner());
                    if inner.host_id == *sender_id {
                        inner.allow_guest_control = allow_guest_control;
                        Some(inner.snapshot())
                    } else {
                        None
                    }
                };
                if let Some(snapshot) = maybe_snapshot {
                    room.broadcast_room_state(&snapshot);
                }
            }

            IncomingMsg::Ping { sent_at_ms } => {
                if let Ok(pong) = serde_json::to_string(&json!({
                    "type": "pong",
                    "sentAtMs": sent_at_ms,
                })) {
                    let _ = direct_tx.send(pong);
                }
            }
        }
    }

    if let Some(leaving_id) = participant_id {
        let snapshot_opt = {
            let mut inner = room.inner.lock().unwrap_or_else(|p| p.into_inner());
            let removed = inner.participants.remove(&leaving_id);
            if removed.is_some() && !inner.participants.is_empty() {
                if inner.host_id == leaving_id {
                    let next_host_id = inner
                        .participants
                        .values()
                        .min_by_key(|p| p.joined_at_ms)
                        .map(|p| p.id.clone());
                    if let Some(next_id) = next_host_id {
                        inner.host_id = next_id.clone();
                        for p in inner.participants.values_mut() {
                            p.is_host = p.id == next_id;
                        }
                    }
                }
                Some(inner.snapshot())
            } else {
                None
            }
        };

        if let Some(snapshot) = snapshot_opt {
            room.broadcast_room_state(&snapshot);
            room.broadcast_value(&json!({
                "type": "chat",
                "id": Uuid::new_v4().to_string(),
                "senderId": "system",
                "senderName": "System",
                "text": format!("{participant_name} left the watch party"),
                "sentAtMs": now_ms(),
                "system": true,
            }));
        }
    }

    hub.cleanup_if_empty(&room.inner.lock().unwrap_or_else(|p| p.into_inner()).room_code, &room);
    writer_task.abort();
}
