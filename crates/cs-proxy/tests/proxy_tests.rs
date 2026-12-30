use cs_proxy::m3u8::rewrite_m3u8;
use cs_proxy::subtitle::to_webvtt;
use cs_proxy::ProxyServer;
use reqwest::header::RANGE;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

#[test]
fn test_rewrite_m3u8_master_and_media_with_keys() {
    let master = "\
#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aac\",NAME=\"English\",URI=\"audio/en.m3u8\"
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100000,URI=\"iframe/index.m3u8\"
#EXT-X-STREAM-INF:BANDWIDTH=1280000,RESOLUTION=1280x720
720p/playlist.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2560000,RESOLUTION=1920x1080
https://other.cdn.test/1080p/index
";
    let base = Url::parse("https://cdn.example.com/videos/123/master.m3u8").unwrap();
    let rewritten_master = rewrite_m3u8(master, &base, "http://127.0.0.1:4567", "sess-1");

    assert!(rewritten_master.contains("#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aac\",NAME=\"English\",URI=\"http://127.0.0.1:4567/stream/sess-1/playlist?u="));
    assert!(rewritten_master.contains("#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100000,URI=\"http://127.0.0.1:4567/stream/sess-1/playlist?u="));
    // Both variant playlists (even the one without .m3u8 extension) route to /playlist
    let playlist_lines: Vec<&str> = rewritten_master
        .lines()
        .filter(|l| !l.starts_with('#') && !l.is_empty())
        .collect();
    assert_eq!(playlist_lines.len(), 2);
    assert!(playlist_lines[0].starts_with("http://127.0.0.1:4567/stream/sess-1/playlist?u="));
    assert!(playlist_lines[1].starts_with("http://127.0.0.1:4567/stream/sess-1/playlist?u="));

    let media = "\
#EXTM3U
#EXT-X-VERSION:6
#EXT-X-KEY:METHOD=AES-128,URI=\"keys/enc.key\",IV=0x01
#EXT-X-MAP:URI=\"init.mp4\"
#EXTINF:6.0,
seg_0001.ts
#EXTINF:6.0,
https://seg.cdn.test/seg_0002.ts?token=abc
#EXT-X-ENDLIST
";
    let media_base = Url::parse("https://cdn.example.com/videos/123/720p/playlist.m3u8").unwrap();
    let rewritten_media = rewrite_m3u8(media, &media_base, "http://127.0.0.1:4567", "sess-1");

    assert!(rewritten_media.contains("#EXT-X-KEY:METHOD=AES-128,URI=\"http://127.0.0.1:4567/stream/sess-1/segment?u="));
    assert!(rewritten_media.contains("#EXT-X-MAP:URI=\"http://127.0.0.1:4567/stream/sess-1/segment?u="));
    let seg_lines: Vec<&str> = rewritten_media
        .lines()
        .filter(|l| !l.starts_with('#') && !l.is_empty())
        .collect();
    assert_eq!(seg_lines.len(), 2);
    assert!(seg_lines[0].starts_with("http://127.0.0.1:4567/stream/sess-1/segment?u="));
    assert!(seg_lines[1].starts_with("http://127.0.0.1:4567/stream/sess-1/segment?u="));
}

#[test]
fn test_subtitle_srt_ass_vtt_and_encodings() {
    // SRT -> WebVTT
    let srt = b"1\r\n00:00:01,500 --> 00:00:04,250\r\nHello world!\r\n\r\n2\r\n00:00:05,000 --> 00:00:07,000\r\nSecond line\r\n";
    let vtt = to_webvtt(srt);
    assert!(vtt.starts_with("WEBVTT\n\n"));
    assert!(vtt.contains("00:00:01.500 --> 00:00:04.250"));
    assert!(vtt.contains("Hello world!"));
    assert!(!vtt.contains("\n1\n"));
    assert!(!vtt.contains("\n2\n"));

    // ASS -> WebVTT
    let ass = b"[Script Info]\nTitle: Demo\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:01:02.05,0:01:05.50,Default,,0,0,0,,{\\i1}Hello, world!{\\i0}\\NLine 2\n";
    let ass_vtt = to_webvtt(ass);
    assert!(ass_vtt.starts_with("WEBVTT\n\n"));
    assert!(ass_vtt.contains("00:01:02.050 --> 00:01:05.500"));
    assert!(ass_vtt.contains("Hello, world!\nLine 2"));
    assert!(!ass_vtt.contains("\\i1"));

    // WebVTT pass-through
    let existing = b"\xEF\xBB\xBFWEBVTT\n\n00:00:01.000 --> 00:00:02.000\nAlready VTT\n";
    assert_eq!(
        to_webvtt(existing),
        "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nAlready VTT\n"
    );

    // UTF-16LE BOM
    let srt_str = "1\n00:00:01,000 --> 00:00:02,000\nCafé\n";
    let mut utf16_bytes = vec![0xFF, 0xFE];
    for unit in srt_str.encode_utf16() {
        utf16_bytes.extend_from_slice(&unit.to_le_bytes());
    }
    let decoded_utf16 = to_webvtt(&utf16_bytes);
    assert!(decoded_utf16.contains("Café"));

    // Windows-1252 (0xE9 = é)
    let win1252 = b"1\n00:00:01,000 --> 00:00:02,000\nCaf\xe9\n";
    let decoded_1252 = to_webvtt(win1252);
    assert!(decoded_1252.contains("Café"));
}

#[tokio::test]
async fn test_live_proxy_server_range_playlist_subtitle_image() {
    let media_bytes = b"0123456789ABCDEF";
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let upstream_base = format!("http://127.0.0.1:{}", addr.port());
    let upstream_base_clone = upstream_base.clone();

    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let ubase = upstream_base_clone.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let path = first.split_whitespace().nth(1).unwrap_or("/");

                let resp: Vec<u8> = match path {
                    "/video.mp4" => {
                        assert!(req.to_ascii_lowercase().contains("referer: https://origin.test/"));
                        assert!(req.to_ascii_lowercase().contains("x-auth: bearer-123"));
                        if let Some(range_line) = req
                            .lines()
                            .find(|l| l.to_ascii_lowercase().starts_with("range:"))
                        {
                            assert!(range_line.contains("bytes=4-9"));
                            let slice = &media_bytes[4..=9];
                            let hdr = format!(
                                "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nContent-Range: bytes 4-9/{}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",
                                slice.len(),
                                media_bytes.len()
                            );
                            let mut out = hdr.into_bytes();
                            out.extend_from_slice(slice);
                            out
                        } else {
                            let hdr = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",
                                media_bytes.len()
                            );
                            let mut out = hdr.into_bytes();
                            out.extend_from_slice(media_bytes);
                            out
                        }
                    }
                    "/hls/master.m3u8" => {
                        let body = format!(
                            "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n{ubase}/hls/stream.m3u8\n"
                        );
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        )
                        .into_bytes()
                    }
                    "/hls/stream.m3u8" => {
                        let body = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:5.0,\nseg0.ts\n";
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        )
                        .into_bytes()
                    }
                    "/hls/seg0.ts" => {
                        let body = b"TS_SEGMENT_BYTES";
                        let mut out = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        )
                        .into_bytes();
                        out.extend_from_slice(body);
                        out
                    }
                    "/hls/redirect" => {
                        "HTTP/1.1 302 Found\r\nLocation: /hls/nested/sub.m3u8\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            .as_bytes()
                            .to_vec()
                    }
                    "/hls/nested/sub.m3u8" => {
                        let body = "#EXTM3U\n#EXTINF:4.0,\nchunk.ts\n";
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        )
                        .into_bytes()
                    }
                    "/hls/nested/chunk.ts" => {
                        let body = b"NESTED_REDIRECT_CHUNK";
                        let mut out = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        )
                        .into_bytes();
                        out.extend_from_slice(body);
                        out
                    }
                    "/sub.srt" => {
                        let body = b"1\n00:00:00,500 --> 00:00:02,000\nSub test\n";
                        let mut out = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        )
                        .into_bytes();
                        out.extend_from_slice(body);
                        out
                    }
                    "/poster.jpg" => {
                        assert!(req.to_ascii_lowercase().contains("referer: https://img.ref/"));
                        let body = b"JPEG_DATA";
                        let mut out = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        )
                        .into_bytes();
                        out.extend_from_slice(body);
                        out
                    }
                    _ => b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_vec(),
                };

                let _ = socket.write_all(&resp).await;
                let _ = socket.shutdown().await;
            });
        }
    });

    let proxy = ProxyServer::start().await.unwrap();
    assert!(proxy.base_url().starts_with("http://127.0.0.1:"));

    let client = reqwest::Client::new();

    // 1. Direct MP4 Range test + custom headers + CORS
    let mut headers = HashMap::new();
    headers.insert("x-auth".into(), "bearer-123".into());
    let direct_url = proxy.register_stream(
        format!("{upstream_base}/video.mp4"),
        Some("https://origin.test/".into()),
        headers.clone(),
    );

    let range_resp = client
        .get(&direct_url)
        .header(RANGE, "bytes=4-9")
        .send()
        .await
        .unwrap();
    assert_eq!(range_resp.status().as_u16(), 206);
    assert_eq!(
        range_resp.headers().get("access-control-allow-origin").unwrap(),
        "*"
    );
    assert_eq!(
        range_resp.headers().get("content-range").unwrap(),
        "bytes 4-9/16"
    );
    assert_eq!(range_resp.bytes().await.unwrap().as_ref(), b"456789");

    // 2. HLS playlist -> nested playlist -> segment test
    let hls_url = proxy.register_stream(
        format!("{upstream_base}/hls/master.m3u8"),
        None,
        HashMap::new(),
    );
    assert!(hls_url.ends_with("/index.m3u8"));
    let master_body = client.get(&hls_url).send().await.unwrap().text().await.unwrap();
    let variant_url = master_body
        .lines()
        .find(|l| !l.starts_with('#') && !l.is_empty())
        .unwrap();
    assert!(variant_url.contains("/playlist?u="));

    let media_body = client
        .get(variant_url)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(media_body.contains("#EXT-X-KEY:METHOD=AES-128,URI=\"http://127.0.0.1:"));
    let seg_url = media_body
        .lines()
        .find(|l| !l.starts_with('#') && !l.is_empty())
        .unwrap();
    assert!(seg_url.contains("/segment?u="));

    let seg_bytes = client.get(seg_url).send().await.unwrap().bytes().await.unwrap();
    assert_eq!(seg_bytes.as_ref(), b"TS_SEGMENT_BYTES");

    // 2b. Extensionless URL with link_type = Some("M3u8") + HTTP redirect base URL resolution
    let redirected_hls_url = proxy.register_stream_with_kind(
        format!("{upstream_base}/hls/redirect"),
        None,
        HashMap::new(),
        Some("M3u8"),
    );
    assert!(redirected_hls_url.ends_with("/index.m3u8"));
    let redirected_body = client
        .get(&redirected_hls_url)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    let nested_chunk_url = redirected_body
        .lines()
        .find(|l| !l.starts_with('#') && !l.is_empty())
        .unwrap();
    assert!(nested_chunk_url.contains("/segment?u="));
    let nested_chunk_bytes = client
        .get(nested_chunk_url)
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    assert_eq!(nested_chunk_bytes.as_ref(), b"NESTED_REDIRECT_CHUNK");

    // 3. Subtitle SRT -> WebVTT proxy test
    let sub_url = proxy.register_subtitle(format!("{upstream_base}/sub.srt"), HashMap::new());
    let sub_resp = client.get(&sub_url).send().await.unwrap();
    assert_eq!(sub_resp.status().as_u16(), 200);
    assert!(sub_resp
        .headers()
        .get("content-type")
        .unwrap()
        .to_str()
        .unwrap()
        .contains("text/vtt"));
    let sub_text = sub_resp.text().await.unwrap();
    assert!(sub_text.starts_with("WEBVTT\n\n"));
    assert!(sub_text.contains("00:00:00.500 --> 00:00:02.000"));

    // 4. Image proxy test
    let img_url = proxy.image_proxy_url(
        &format!("{upstream_base}/poster.jpg"),
        Some("https://img.ref/"),
    );
    let img_resp = client.get(&img_url).send().await.unwrap();
    assert_eq!(img_resp.status().as_u16(), 200);
    assert_eq!(img_resp.bytes().await.unwrap().as_ref(), b"JPEG_DATA");

    // Keep Arc usage clean if needed
    let _ = Arc::new(proxy);
}

#[tokio::test]
async fn test_proxy_network_config_custom_user_agent() {
    let seen_ua = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let seen_ua_clone = Arc::clone(&seen_ua);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let upstream_base = format!("http://127.0.0.1:{}", addr.port());

    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let ua_log = Arc::clone(&seen_ua_clone);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let ua = req
                    .lines()
                    .find(|l| l.to_ascii_lowercase().starts_with("user-agent:"))
                    .map(|l| l.split_once(':').map(|x| x.1.trim().to_string()).unwrap_or_default())
                    .unwrap_or_default();
                ua_log.lock().unwrap().push(ua);

                let resp = "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: 3\r\nConnection: close\r\n\r\nPNG";
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });

    let proxy = ProxyServer::start_with_config(Some("CustomAgent/1.0".into()), None, true, None, None)
        .await
        .unwrap();
    let client = reqwest::Client::new();

    let img_url = proxy.image_proxy_url(&format!("{upstream_base}/a.png"), None);
    let resp1 = client.get(&img_url).send().await.unwrap();
    assert_eq!(resp1.status().as_u16(), 200);

    proxy
        .configure_network(Some("UpdatedAgent/2.0".into()), None, false, None, None)
        .unwrap();
    let resp2 = client.get(&img_url).send().await.unwrap();
    assert_eq!(resp2.status().as_u16(), 200);

    let recorded = seen_ua.lock().unwrap().clone();
    assert_eq!(recorded, vec!["CustomAgent/1.0", "UpdatedAgent/2.0"]);
}


#[tokio::test]
async fn test_watch_together_room_sync_and_chat() {
    use futures_util::{SinkExt, StreamExt};
    use serde_json::{json, Value};
    use tokio_tungstenite::{connect_async, tungstenite::Message};

    let proxy = ProxyServer::start().await.unwrap();
    let host_info = proxy
        .start_watch_together_host(Some("CS-TEST01".into()))
        .await
        .unwrap();
    assert_eq!(host_info.room_code, "CS-TEST01");
    assert!(host_info.local_ws_url.ends_with("/ws/watch-together/CS-TEST01"));

    let (mut host_ws, _) = connect_async(&host_info.local_ws_url).await.unwrap();
    host_ws
        .send(Message::Text(
            json!({ "type": "hello", "clientId": "host-1", "name": "Alice" })
                .to_string()
                .into(),
        ))
        .await
        .unwrap();

    // Receive welcome message on host
    let mut saw_welcome = false;
    for _ in 0..5 {
        let msg = host_ws.next().await.unwrap().unwrap().into_text().unwrap();
        let val: Value = serde_json::from_str(&msg).unwrap();
        if val["type"] == "welcome" {
            assert_eq!(val["state"]["hostId"], "host-1");
            saw_welcome = true;
            break;
        }
    }
    assert!(saw_welcome, "expected welcome message for host");

    // Connect guest
    let (mut guest_ws, _) = connect_async(&host_info.local_ws_url).await.unwrap();
    guest_ws
        .send(Message::Text(
            json!({ "type": "hello", "clientId": "guest-2", "name": "Bob" })
                .to_string()
                .into(),
        ))
        .await
        .unwrap();

    // Host broadcasts media + play sync + chat
    host_ws
        .send(Message::Text(
            json!({
                "type": "media",
                "media": {
                    "apiName": "TestProv",
                    "mediaUrl": "https://example.test/m/1",
                    "title": "Dune",
                    "episodeData": "ep1"
                }
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

    host_ws
        .send(Message::Text(
            json!({
                "type": "sync",
                "action": "seek",
                "playing": true,
                "positionSecs": 42.5,
                "playbackRate": 1.25,
                "sentAtMs": 1700000000000_i64
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

    host_ws
        .send(Message::Text(
            json!({ "type": "chat", "text": "Ready?" }).to_string().into(),
        ))
        .await
        .unwrap();

    // Collect messages on guest until we observe media, sync, and chat
    let mut saw_media = false;
    let mut saw_sync = false;
    let mut saw_chat = false;
    for _ in 0..20 {
        if saw_media && saw_sync && saw_chat {
            break;
        }
        let msg = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            guest_ws.next(),
        )
        .await
        .expect("guest timeout")
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
        let val: Value = serde_json::from_str(&msg).unwrap();
        match val["type"].as_str() {
            Some("media") => {
                assert_eq!(val["media"]["title"], "Dune");
                saw_media = true;
            }
            Some("sync") => {
                assert_eq!(val["action"], "seek");
                assert_eq!(val["playing"], true);
                assert_eq!(val["positionSecs"], 42.5);
                saw_sync = true;
            }
            Some("chat") if val["senderId"] == "host-1" => {
                assert_eq!(val["text"], "Ready?");
                saw_chat = true;
            }
            _ => {}
        }
    }

    assert!(saw_media && saw_sync && saw_chat);
}


#[test]
fn test_media_probe_codec_and_dual_audio_4k_parsing() {
    use cs_proxy::media_probe::{is_browser_supported_audio_codec, parse_ffprobe_json};

    assert!(is_browser_supported_audio_codec("aac"));
    assert!(is_browser_supported_audio_codec("opus"));
    assert!(!is_browser_supported_audio_codec("ac3"));
    assert!(!is_browser_supported_audio_codec("eac3"));
    assert!(!is_browser_supported_audio_codec("dts"));
    assert!(!is_browser_supported_audio_codec("truehd"));

    let sample = r#"{
        "format": { "duration": "7420.5" },
        "streams": [
            { "index": 0, "codec_type": "video", "codec_name": "hevc", "width": 3840, "height": 2160 },
            { "index": 1, "codec_type": "audio", "codec_name": "eac3", "channels": 6, "channel_layout": "5.1(side)", "tags": { "language": "hin", "title": "Hindi DD+ 5.1" } },
            { "index": 2, "codec_type": "audio", "codec_name": "ac3", "channels": 6, "tags": { "language": "eng", "title": "English AC3" } }
        ]
    }"#;

    let parsed = parse_ffprobe_json(sample, true).unwrap();
    assert!(parsed.ffmpeg_available);
    assert_eq!(parsed.width, Some(3840));
    assert_eq!(parsed.height, Some(2160));
    assert_eq!(parsed.video_codec.as_deref(), Some("hevc"));
    assert_eq!(parsed.audio_tracks.len(), 2);
    assert!(parsed.needs_audio_transcode);
    assert_eq!(parsed.audio_tracks[0].language.as_deref(), Some("hin"));
    assert_eq!(parsed.audio_tracks[1].language.as_deref(), Some("eng"));
    assert!(!parsed.audio_tracks[0].browser_supported);
}

#[test]
fn test_doh_json_parser_and_provider_mapping() {
    use cs_proxy::doh::{parse_doh_json_answers, DohProvider};

    assert_eq!(DohProvider::from_str_lossy("cloudflare"), DohProvider::Cloudflare);
    assert_eq!(DohProvider::from_str_lossy("1.1.1.1"), DohProvider::Cloudflare);
    assert_eq!(DohProvider::from_str_lossy("google"), DohProvider::Google);
    assert_eq!(DohProvider::from_str_lossy("adguard"), DohProvider::Adguard);
    assert_eq!(DohProvider::from_str_lossy("quad9"), DohProvider::Quad9);
    assert_eq!(DohProvider::from_str_lossy("system"), DohProvider::System);

    let cf_json = r#"{
        "Status": 0,
        "Answer": [
            { "name": "cdn.example.", "type": 5, "TTL": 30, "data": "alias.cdn.example." },
            { "name": "alias.cdn.example.", "type": 1, "TTL": 120, "data": "104.21.10.5" },
            { "name": "alias.cdn.example.", "type": 28, "TTL": 20, "data": "2606:4700:3030::6815:a05" }
        ]
    }"#;

    let (ips, ttl) = parse_doh_json_answers(cf_json);
    assert_eq!(ips.len(), 2);
    assert_eq!(ips[0].to_string(), "104.21.10.5");
    assert_eq!(ips[1].to_string(), "2606:4700:3030::6815:a05");
    // TTL clamps minimum to 60s
    assert_eq!(ttl, 60);
}

#[tokio::test]
async fn test_turbo_parallel_range_prefetch_and_seek() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    const TOTAL_SIZE: usize = 6 * 1024 * 1024; // 6 MiB (>= 4 MiB threshold)
    let payload: Arc<Vec<u8>> = Arc::new((0..TOTAL_SIZE).map(|i| ((i * 31) & 0xFF) as u8).collect());
    let range_requests = Arc::new(AtomicUsize::new(0));

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://127.0.0.1:{}", addr.port());

    let payload_srv = Arc::clone(&payload);
    let hits_srv = Arc::clone(&range_requests);
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let data = Arc::clone(&payload_srv);
            let hits = Arc::clone(&hits_srv);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let range_line = req
                    .lines()
                    .find(|l| l.to_ascii_lowercase().starts_with("range:"))
                    .and_then(|l| l.split_once(':'))
                    .map(|(_, v)| v.trim().to_string());

                if let Some(rng) = range_line {
                    hits.fetch_add(1, Ordering::SeqCst);
                    let spec = rng.strip_prefix("bytes=").unwrap_or("");
                    let (s_str, e_str) = spec.split_once('-').unwrap_or(("0", ""));
                    let start: usize = s_str.parse().unwrap_or(0);
                    let end: usize = if e_str.is_empty() {
                        data.len() - 1
                    } else {
                        e_str.parse().unwrap_or(data.len() - 1).min(data.len() - 1)
                    };
                    let slice = &data[start..=end];
                    let hdr = format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",
                        start,
                        end,
                        data.len(),
                        slice.len()
                    );
                    let _ = socket.write_all(hdr.as_bytes()).await;
                    let _ = socket.write_all(slice).await;
                } else {
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",
                        data.len()
                    );
                    let _ = socket.write_all(hdr.as_bytes()).await;
                    let _ = socket.write_all(&data).await;
                }
            });
        }
    });

    let proxy = ProxyServer::start_with_config(
        None,
        None,
        false,
        Some("system".to_string()),
        Some("turbo".to_string()),
    )
    .await
    .unwrap();
    let direct_url = proxy.register_stream_with_kind(
        format!("{base_url}/movie.mp4"),
        None,
        HashMap::new(),
        Some("video"),
    );
    let stats_url = direct_url.replace("/direct", "/stats");

    let client = reqwest::Client::new();

    // 1. Initial slice at byte 0..65535
    let r1 = client
        .get(&direct_url)
        .header(RANGE, "bytes=0-65535")
        .send()
        .await
        .unwrap();
    assert_eq!(r1.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    let b1 = r1.bytes().await.unwrap();
    assert_eq!(b1.len(), 65536);
    assert_eq!(&b1[..], &payload[0..65536]);

    // Allow background prefetch workers to warm the next 2 MiB chunks
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;

    // 2. Jump into middle of file (crosses chunk 1 -> chunk 2 boundary)
    let r2 = client
        .get(&direct_url)
        .header(RANGE, "bytes=3900000-4300000")
        .send()
        .await
        .unwrap();
    assert_eq!(r2.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    let b2 = r2.bytes().await.unwrap();
    assert_eq!(&b2[..], &payload[3_900_000..=4_300_000]);

    // 3. Jump near end
    let tail_start = TOTAL_SIZE - 4096;
    let r3 = client
        .get(&direct_url)
        .header(RANGE, format!("bytes={tail_start}-"))
        .send()
        .await
        .unwrap();
    assert_eq!(r3.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    let b3 = r3.bytes().await.unwrap();
    assert_eq!(&b3[..], &payload[tail_start..]);

    // 4. Verify live stats snapshot reports Turbo active with total size
    let stats: cs_proxy::StreamStatsSnapshot = client
        .get(&stats_url)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(stats.turbo_active);
    assert_eq!(stats.total_bytes, Some(TOTAL_SIZE as u64));
    assert_eq!(stats.mode, "turbo");
    assert!(range_requests.load(Ordering::SeqCst) >= 3);
}

#[tokio::test]
async fn test_hls_segment_prefetch_cache() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    let seg0_hits = Arc::new(AtomicUsize::new(0));
    let seg1_hits = Arc::new(AtomicUsize::new(0));

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://127.0.0.1:{}", addr.port());

    let s0_cnt = Arc::clone(&seg0_hits);
    let s1_cnt = Arc::clone(&seg1_hits);
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let c0 = Arc::clone(&s0_cnt);
            let c1 = Arc::clone(&s1_cnt);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let path = first.split_whitespace().nth(1).unwrap_or("");

                if path == "/media.m3u8" {
                    let body = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\nseg0.ts\n#EXTINF:4.0,\nseg1.ts\n#EXT-X-ENDLIST\n";
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                } else if path == "/seg0.ts" {
                    c0.fetch_add(1, Ordering::SeqCst);
                    let body = b"SEGMENT_ZERO_DATA";
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.write_all(body).await;
                } else if path == "/seg1.ts" {
                    c1.fetch_add(1, Ordering::SeqCst);
                    let body = b"SEGMENT_ONE_DATA";
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.write_all(body).await;
                }
            });
        }
    });

    let proxy = ProxyServer::start().await.unwrap();
    let m3u8_url = proxy.register_stream(format!("{base_url}/media.m3u8"), None, HashMap::new());
    let client = reqwest::Client::new();

    let playlist = client.get(&m3u8_url).send().await.unwrap().text().await.unwrap();
    // Wait briefly so playlist pre-warming fetches seg0.ts & seg1.ts into RAM
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;

    let seg_urls: Vec<&str> = playlist
        .lines()
        .filter(|l| !l.starts_with('#') && !l.is_empty())
        .collect();
    assert_eq!(seg_urls.len(), 2);

    let b0 = client.get(seg_urls[0]).send().await.unwrap().bytes().await.unwrap();
    let b1 = client.get(seg_urls[1]).send().await.unwrap().bytes().await.unwrap();
    assert_eq!(&b0[..], b"SEGMENT_ZERO_DATA");
    assert_eq!(&b1[..], b"SEGMENT_ONE_DATA");
    // Each segment was fetched upstream only once thanks to HLS RAM prefetch cache
    assert_eq!(seg0_hits.load(Ordering::SeqCst), 1);
    assert_eq!(seg1_hits.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn test_session_eviction_and_clear_media_sessions() {
    let proxy = ProxyServer::start().await.unwrap();
    for i in 0..5 {
        proxy.register_stream(
            format!("https://example.com/video_{i}.mp4"),
            None,
            HashMap::new(),
        );
    }
    for i in 0..20 {
        proxy.register_subtitle(format!("https://example.com/sub_{i}.vtt"), HashMap::new());
    }
    let (streams, subs) = proxy.active_session_counts();
    assert_eq!(streams, 2);
    assert_eq!(subs, 16);

    proxy.clear_media_sessions();
    assert_eq!(proxy.active_session_counts(), (0, 0));
}

#[tokio::test]
async fn test_seek_thumb_bucket_and_missing_session() {
    use cs_proxy::media_probe::quantize_thumb_bucket;
    assert_eq!(quantize_thumb_bucket(-5.0), 0);
    assert_eq!(quantize_thumb_bucket(9.9), 0);
    assert_eq!(quantize_thumb_bucket(10.0), 10);
    assert_eq!(quantize_thumb_bucket(127.4), 120);

    let proxy = ProxyServer::start().await.unwrap();
    let client = reqwest::Client::new();
    let resp = client
        .get(format!("{}/stream/nonexistent/thumb?t=25", proxy.base_url()))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), reqwest::StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_raw_passthrough_supports_range_and_cors() {
    let media_bytes = b"RAW_PASSTHROUGH_0123456789ABCDEF";
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let upstream_url = format!("http://127.0.0.1:{}/movie.mp4", addr.port());

    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(req.to_ascii_lowercase().contains("referer: https://cdn.test/"));
                let (status, slice, range_hdr) = if req
                    .lines()
                    .any(|l| l.to_ascii_lowercase().starts_with("range: bytes=4-14"))
                {
                    (
                        "206 Partial Content",
                        &media_bytes[4..=14],
                        format!("Content-Range: bytes 4-14/{}\r\n", media_bytes.len()),
                    )
                } else {
                    ("200 OK", &media_bytes[..], String::new())
                };
                let hdr = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\n{range_hdr}Accept-Ranges: bytes\r\nConnection: close\r\n\r\n",
                    slice.len()
                );
                let _ = socket.write_all(hdr.as_bytes()).await;
                let _ = socket.write_all(slice).await;
            });
        }
    });

    let proxy = ProxyServer::start().await.unwrap();
    let direct_url = proxy.register_stream(
        upstream_url,
        Some("https://cdn.test/".to_string()),
        HashMap::new(),
    );
    let raw_url = direct_url.replace("/direct", "/raw");
    let client = reqwest::Client::new();
    let resp = client
        .get(&raw_url)
        .header(RANGE, "bytes=4-14")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        resp.headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("*")
    );
    let body = resp.bytes().await.unwrap();
    assert_eq!(&body[..], &media_bytes[4..=14]);
}

#[tokio::test]
async fn test_lan_sync_host_pin_auth_and_exchange() {
    let proxy = ProxyServer::start().await.unwrap();
    let initial = r#"{"version":2,"library":[],"watchHistory":[]}"#.to_string();
    let host_info = proxy.start_lan_sync_host(initial.clone()).await.unwrap();
    assert_eq!(host_info.pin.len(), 6);
    assert!(host_info.qr_payload.starts_with("cssync://"));

    let client = reqwest::Client::new();
    let local_base = format!("http://127.0.0.1:{}", host_info.port);

    // Wrong PIN -> 403
    let bad = client
        .get(format!("{local_base}/sync/bundle?pin=000000"))
        .send()
        .await
        .unwrap();
    assert_eq!(bad.status(), reqwest::StatusCode::FORBIDDEN);

    // Valid PIN -> returns snapshot
    let ok = client
        .get(format!("{local_base}/sync/bundle?pin={}", host_info.pin))
        .send()
        .await
        .unwrap();
    assert_eq!(ok.status(), reqwest::StatusCode::OK);
    assert_eq!(ok.text().await.unwrap(), initial);

    // Peer push -> stored in incoming_bundles
    let peer_bundle = r#"{"version":2,"library":[{"id":"x"}],"watchHistory":[]}"#;
    let pushed = client
        .post(format!("{local_base}/sync/push?pin={}", host_info.pin))
        .body(peer_bundle)
        .send()
        .await
        .unwrap();
    assert_eq!(pushed.status(), reqwest::StatusCode::OK);

    let drained = proxy.take_lan_sync_incoming().await;
    assert_eq!(drained, vec![peer_bundle.to_string()]);
    assert!(proxy.take_lan_sync_incoming().await.is_empty());

    proxy.stop_lan_sync_host().await;
    let stopped = client
        .get(format!("{local_base}/sync/bundle?pin={}", host_info.pin))
        .send()
        .await
        .unwrap();
    assert_eq!(stopped.status(), reqwest::StatusCode::NOT_FOUND);
}
