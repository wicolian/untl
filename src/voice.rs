//! Voice input: sound becomes text through ElevenLabs scribe_v3.
//! The sound and the text are never stored or logged.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    routing::post,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

pub const MAX_BYTES: usize = 1_500_000;
pub const MAX_TEXT: usize = 2_000;
pub const CLIPS_PER_MINUTE: i64 = 20;
pub const TIMEOUT_SECS: u64 = 15;
const ENDPOINT: &str = "https://api.elevenlabs.io/v1/speech-to-text";

/// The ElevenLabs key from the environment. Never logged or returned.
pub fn key() -> Option<String> {
    #[cfg(test)]
    if let Some(key) = TEST_KEY.lock().unwrap().clone() {
        return Some(key);
    }
    std::env::var("UNTL_VOICE_KEY")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// True when this server can turn sound into text.
pub fn available() -> bool {
    key().is_some() || std::env::var("UNTL_VOICE_AVAILABLE").as_deref() == Ok("1")
}

fn endpoint() -> String {
    #[cfg(test)]
    if let Some(endpoint) = TEST_ENDPOINT.lock().unwrap().clone() {
        return endpoint;
    }
    ENDPOINT.to_string()
}

/// The sound type without parameters, or None for anything not accepted.
pub fn sound_type(value: &str) -> Option<&'static str> {
    if value.len() > 120 || value.chars().any(|c| c.is_control()) {
        return None;
    }
    match value.split(';').next()?.trim().to_ascii_lowercase().as_str() {
        "audio/webm" => Some("audio/webm"),
        "audio/mp4" => Some("audio/mp4"),
        "audio/ogg" => Some("audio/ogg"),
        "audio/mpeg" => Some("audio/mpeg"),
        "audio/wav" => Some("audio/wav"),
        _ => None,
    }
}

fn unavailable() -> Error {
    Error::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "Voice is not available on this server.",
        None,
    )
}

fn provider_failed() -> Error {
    Error::new(
        StatusCode::BAD_GATEWAY,
        "Voice could not turn that into text. Try again in a moment.",
        None,
    )
}

fn multipart(boundary: &str, content_type: &str, bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len() + 512);
    out.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"model_id\"\r\n\r\nscribe_v3\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"timestamps_granularity\"\r\n\r\nnone\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"tag_audio_events\"\r\n\r\nfalse\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.webm\"\r\nContent-Type: {content_type}\r\n\r\n"
        )
        .as_bytes(),
    );
    out.extend_from_slice(bytes);
    out.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    out
}

async fn transcribe(
    url: &str,
    key: &str,
    content_type: &str,
    bytes: &[u8],
) -> Outcome<(String, String, u64)> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| provider_failed())?;
    let boundary = format!("untl{}", crate::model::token());
    let body = multipart(&boundary, content_type, bytes);
    let started = Instant::now();
    let response = client
        .post(url)
        .header("xi-api-key", key)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body)
        .send()
        .await
        .map_err(|_| provider_failed())?;
    if !response.status().is_success() {
        return Err(provider_failed());
    }
    let reply: Value = response.json().await.map_err(|_| provider_failed())?;
    let ms = started.elapsed().as_millis() as u64;
    let text = reply["text"].as_str().unwrap_or("").trim().to_string();
    let language = reply["language_code"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    Ok((text, language, ms))
}

fn prepare(headers: &HeaderMap, bytes: &Bytes) -> Outcome<&'static str> {
    let raw = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let sound = sound_type(raw).ok_or_else(|| {
        Error::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Send a voice recording (webm, mp4, ogg, mp3 or wav).",
            None,
        )
    })?;
    if bytes.len() > MAX_BYTES {
        return Err(Error::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "That recording is too long. Try a shorter clip.",
            None,
        ));
    }
    if bytes.is_empty() {
        return Err(Error::bad("I could not hear any words. Try again."));
    }
    Ok(sound)
}

async fn listen(sound: &str, bytes: &Bytes, key: &str) -> Outcome<Json<Value>> {
    let (text, language, ms) = transcribe(&endpoint(), key, sound, bytes).await?;
    let text: String = text
        .chars()
        .take(MAX_TEXT)
        .collect::<String>()
        .trim_end()
        .to_string();
    if text.is_empty() {
        return Err(Error::bad("I could not hear any words. Try again."));
    }
    Ok(Json(json!({"text": text, "language": language, "ms": ms})))
}

fn active_app(conn: &Connection, token: &str, now: i64) -> Outcome<String> {
    conn.query_row(
        "SELECT id FROM custom_apps WHERE access=?1 AND closed IS NULL AND deadline>?2",
        params![token, now],
        |r| r.get::<_, String>(0),
    )
    .optional()?
    .ok_or_else(Error::gone)
}

fn rate(conn: &Connection, mark: &str, now: i64) -> Outcome<()> {
    let window = now / 60_000;
    conn.execute(
        "DELETE FROM live_rates WHERE app=?1 AND bucket='voice' AND window<?2",
        params![mark, window - 1],
    )?;
    let count: i64 = conn
        .query_row(
            "SELECT count FROM live_rates WHERE app=?1 AND bucket='voice' AND window=?2",
            params![mark, window],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0);
    if count >= CLIPS_PER_MINUTE {
        return Err(Error::limit(
            "Too many voice clips. Wait a minute and try again.",
            "voice_rate",
        ));
    }
    conn.execute(
        "INSERT INTO live_rates(app,bucket,window,count) VALUES(?1,'voice',?2,1)
         ON CONFLICT(app,bucket,window) DO UPDATE SET count=count+1",
        params![mark, window],
    )?;
    Ok(())
}

async fn guest(
    State(db): State<Database>,
    Path(token): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Outcome<Json<Value>> {
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::gone());
    }
    // An app that chose sign-in never answers its share link, voice included;
    // workspace-shared apps need the signed-in member's session.
    crate::apps::share_open(&db, &headers, &token).await?;
    let token_for_tx = token.clone();
    db.transact(move |conn, now| {
        active_app(conn, &token_for_tx, now)?;
        Ok(())
    })
    .await?;
    let key = key().ok_or_else(unavailable)?;
    let sound = prepare(&headers, &bytes)?;
    let token_for_tx = token.clone();
    db.transact(move |conn, now| {
        let app = active_app(conn, &token_for_tx, now)?;
        rate(conn, &app, now)?;
        Ok(())
    })
    .await?;
    listen(sound, &bytes, &key).await
}

async fn signed_in(
    State(db): State<Database>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Outcome<Json<Value>> {
    let headers_for_check = headers.clone();
    db.transact(move |conn, _| {
        owner(conn, &headers_for_check)?;
        Ok(())
    })
    .await?;
    let key = key().ok_or_else(unavailable)?;
    let sound = prepare(&headers, &bytes)?;
    db.transact(move |conn, now| {
        let user = owner(conn, &headers)?;
        rate(conn, &format!("owner:{user}"), now)?;
        Ok(())
    })
    .await?;
    listen(sound, &bytes, &key).await
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/voice", post(signed_in))
        .route("/api/voice/{token}", post(guest))
}

#[cfg(test)]
static TEST_KEY: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
#[cfg(test)]
static TEST_ENDPOINT: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        api::router,
        db::Database,
        model::{now, token},
    };
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::Request,
    };
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tower::ServiceExt;

    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    struct Fixture {
        path: std::path::PathBuf,
        app: Router,
    }
    impl Fixture {
        fn new() -> Self {
            let path = std::path::PathBuf::from("target")
                .join(format!("voice-test-{}", token()))
                .join("state.sqlite3");
            let db = Database::open(path.clone()).unwrap();
            Self {
                app: router(db, path.with_extension("dist")),
                path,
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
        }
    }

    async fn call(
        app: &Router,
        cookie: &str,
        path: &str,
        content_type: &str,
        body: Vec<u8>,
    ) -> (u16, Value, String) {
        let mut req = Request::post(path)
            .header("host", "test.ts.net")
            .header("origin", "https://test.ts.net")
            .header("cookie", cookie);
        if !content_type.is_empty() {
            req = req.header(header::CONTENT_TYPE, content_type);
        }
        let response = app
            .clone()
            .oneshot(req.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let code = response.status().as_u16();
        let cookie = response
            .headers()
            .get(header::SET_COOKIE)
            .map(|h| h.to_str().unwrap().to_owned())
            .unwrap_or_default();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let out: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (code, out, cookie)
    }

    async fn get_call(app: &Router, cookie: &str, path: &str) -> (u16, Value) {
        let req = Request::get(path)
            .header("host", "test.ts.net")
            .header("origin", "https://test.ts.net")
            .header("cookie", cookie);
        let response = app
            .clone()
            .oneshot(req.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let code = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let out: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (code, out)
    }

    async fn json_call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value, String) {
        call(
            app,
            cookie,
            path,
            "application/json",
            body.to_string().into_bytes(),
        )
        .await
    }

    async fn signup(app: &Router) -> String {
        let (code, out, cookie) = json_call(
            app,
            "",
            "/api/signup",
            json!({"name":"owner","email":"owner@example.test","password":"test-password"}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        cookie.split(';').next().unwrap().into()
    }

    async fn launch(app: &Router, cookie: &str, title: &str) -> (String, String) {
        let (code, out, _) = json_call(
            app,
            cookie,
            "/api/apps",
            json!({
                "title": title,
                "html": "<!doctype html><html><head><title>Desk</title></head><body><script>window.untl.records</script></body></html>",
                "selection": [],
                "deadline": now() + 600_000,
                "server": ""
            }),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        (
            out["id"].as_str().unwrap().to_string(),
            out["token"].as_str().unwrap().to_string(),
        )
    }

    async fn fake_provider(text: &'static str, language: &'static str) -> (String, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/v1/speech-to-text",
            listener.local_addr().unwrap()
        );
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = hits.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    return;
                };
                counter.fetch_add(1, Ordering::SeqCst);
                let mut buf = vec![0u8; 65536];
                let mut seen = Vec::new();
                let mut header_end = 0;
                loop {
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    seen.extend_from_slice(&buf[..n]);
                    if header_end == 0
                        && let Some(pos) = seen.windows(4).position(|w| w == b"\r\n\r\n")
                    {
                        header_end = pos + 4;
                    }
                    if header_end > 0 {
                        let head = String::from_utf8_lossy(&seen[..header_end]).to_lowercase();
                        let length = head
                            .lines()
                            .find_map(|l| l.strip_prefix("content-length:"))
                            .and_then(|v| v.trim().parse::<usize>().ok())
                            .unwrap_or(0);
                        if seen.len() >= header_end + length {
                            break;
                        }
                    }
                }
                let payload = json!({"text": text, "language_code": language, "language_probability": 0.99})
                    .to_string();
                let response = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                    payload.len(),
                    payload
                );
                let _ = stream.write_all(response.as_bytes()).await;
            }
        });
        (url, hits)
    }

    #[tokio::test]
    async fn voice_refuses_closed_and_wrong_tokens_before_the_provider() {
        let _guard = LOCK.lock().await;
        let fixture = Fixture::new();
        let app = &fixture.app;
        let cookie = signup(app).await;
        let (id, token) = launch(app, &cookie, "Desk one").await;
        let (url, hits) = fake_provider("hello", "eng").await;
        *TEST_ENDPOINT.lock().unwrap() = Some(url);
        *TEST_KEY.lock().unwrap() = Some("test-voice-key".into());

        // A wrong token is refused without calling the provider.
        let (code, out, _) = call(
            app,
            "",
            &format!("/api/voice/{}", "a".repeat(64)),
            "audio/webm;codecs=opus",
            vec![1, 2, 3],
        )
        .await;
        assert_eq!(code, 410, "{out}");
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        // A closed app is refused too.
        let (code, out, _) = json_call(app, &cookie, &format!("/api/apps/{id}/close"), json!({})).await;
        assert_eq!(code, 200, "{out}");
        let (code, out, _) = call(
            app,
            "",
            &format!("/api/voice/{token}"),
            "audio/webm",
            vec![1, 2, 3],
        )
        .await;
        assert_eq!(code, 410, "{out}");
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        *TEST_KEY.lock().unwrap() = None;
        *TEST_ENDPOINT.lock().unwrap() = None;
    }

    #[tokio::test]
    async fn voice_refuses_the_share_link_of_an_app_that_chose_sign_in() {
        let _guard = LOCK.lock().await;
        let fixture = Fixture::new();
        let app = &fixture.app;
        let cookie = signup(app).await;
        let (id, token) = launch(app, &cookie, "Desk private").await;
        let (url, hits) = fake_provider("hello", "eng").await;
        *TEST_ENDPOINT.lock().unwrap() = Some(url);
        *TEST_KEY.lock().unwrap() = Some("test-voice-key".into());
        let db = Database::open(fixture.path.clone()).unwrap();
        db.transact(move |conn, _| {
            conn.execute(
                "UPDATE custom_apps SET snapshot=json_set(snapshot,'$.requireSignIn',json('true')) WHERE id=?1",
                [id],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        let (code, out, _) = call(app, "", &format!("/api/voice/{token}"), "audio/webm", vec![1, 2, 3]).await;
        assert_eq!(code, 410, "{out}");
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        *TEST_KEY.lock().unwrap() = None;
        *TEST_ENDPOINT.lock().unwrap() = None;
    }

    #[tokio::test]
    async fn voice_checks_the_byte_limit_and_type() {
        let _guard = LOCK.lock().await;
        let fixture = Fixture::new();
        let app = &fixture.app;
        let cookie = signup(app).await;
        let (_, token) = launch(app, &cookie, "Desk one").await;
        let (url, hits) = fake_provider("hello", "eng").await;
        *TEST_ENDPOINT.lock().unwrap() = Some(url);
        *TEST_KEY.lock().unwrap() = Some("test-voice-key".into());

        let (code, out, _) = call(
            app,
            "",
            &format!("/api/voice/{token}"),
            "text/plain",
            vec![0; 10],
        )
        .await;
        assert_eq!(code, 415, "{out}");
        let (code, out, _) = call(
            app,
            "",
            &format!("/api/voice/{token}"),
            "audio/wav",
            vec![0; MAX_BYTES + 1],
        )
        .await;
        assert_eq!(code, 413, "{out}");
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        // One byte under the limit is accepted, with a codec suffix.
        let (code, out, _) = call(
            app,
            "",
            &format!("/api/voice/{token}"),
            "audio/webm;codecs=opus",
            vec![0; MAX_BYTES],
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["text"], "hello");
        assert_eq!(out["language"], "eng");
        assert!(out["ms"].as_u64().is_some());
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        *TEST_KEY.lock().unwrap() = None;
        *TEST_ENDPOINT.lock().unwrap() = None;
    }

    #[tokio::test]
    async fn voice_without_a_key_is_unavailable_and_the_app_view_hides_it() {
        let _guard = LOCK.lock().await;
        let fixture = Fixture::new();
        let app = &fixture.app;
        let cookie = signup(app).await;
        let (id, token) = launch(app, &cookie, "Desk one").await;
        *TEST_KEY.lock().unwrap() = None;

        let (code, out, _) = call(
            app,
            "",
            &format!("/api/voice/{token}"),
            "audio/webm",
            vec![1, 2, 3],
        )
        .await;
        assert_eq!(code, 503, "{out}");
        assert_eq!(out["error"], "Voice is not available on this server.");
        let (code, out, _) = call(app, &cookie, "/api/voice", "audio/webm", vec![1, 2, 3]).await;
        assert_eq!(code, 503, "{out}");

        let (code, view) = get_call(app, "", &format!("/api/share/{token}")).await;
        assert_eq!(code, 200, "{view}");
        assert!(view.get("voice").is_none(), "{view}");
        let (code, view) = get_call(app, &cookie, &format!("/api/apps/{id}")).await;
        assert_eq!(code, 200, "{view}");
        assert!(view.get("voice").is_none(), "{view}");

        *TEST_KEY.lock().unwrap() = Some("test-voice-key".into());
        let (code, view) = get_call(app, "", &format!("/api/share/{token}")).await;
        assert_eq!(code, 200, "{view}");
        assert_eq!(view["voice"], true);
        let (code, view) = get_call(app, &cookie, &format!("/api/apps/{id}")).await;
        assert_eq!(code, 200, "{view}");
        assert_eq!(view["voice"], true);
        *TEST_KEY.lock().unwrap() = None;
    }

    #[tokio::test]
    async fn voice_stops_at_the_minute_limit_before_the_provider() {
        let _guard = LOCK.lock().await;
        let fixture = Fixture::new();
        let app = &fixture.app;
        let cookie = signup(app).await;
        let (_, token) = launch(app, &cookie, "Desk one").await;
        let (url, hits) = fake_provider("hello", "eng").await;
        *TEST_ENDPOINT.lock().unwrap() = Some(url);
        *TEST_KEY.lock().unwrap() = Some("test-voice-key".into());

        // The limit counts per clock minute: start each batch early in a minute,
        // so a slow test run cannot split one batch across two minutes.
        async fn fresh_minute() {
            let into = crate::model::now() % 60_000;
            if into > 30_000 {
                tokio::time::sleep(std::time::Duration::from_millis((60_000 - into + 50) as u64)).await;
            }
        }
        fresh_minute().await;
        for i in 0..CLIPS_PER_MINUTE {
            let (code, out, _) = call(
                app,
                "",
                &format!("/api/voice/{token}"),
                "audio/webm",
                vec![1, 2, 3],
            )
            .await;
            assert_eq!(code, 200, "clip {i}: {out}");
        }
        let (code, out, _) = call(
            app,
            "",
            &format!("/api/voice/{token}"),
            "audio/webm",
            vec![1, 2, 3],
        )
        .await;
        assert_eq_limit(code, &out);
        assert_eq!(hits.load(Ordering::SeqCst), CLIPS_PER_MINUTE as usize);

        // The signed-in route has its own counter and refuses before the provider.
        fresh_minute().await;
        for _ in 0..CLIPS_PER_MINUTE {
            let (code, out, _) = call(app, &cookie, "/api/voice", "audio/webm", vec![1, 2, 3]).await;
            assert_eq!(code, 200, "{out}");
        }
        let (code, out, _) = call(app, &cookie, "/api/voice", "audio/webm", vec![1, 2, 3]).await;
        assert_eq!(code, 429, "{out}");
        assert_eq!(out["code"], "voice_rate");
        assert_eq!(hits.load(Ordering::SeqCst), (CLIPS_PER_MINUTE * 2) as usize);

        *TEST_KEY.lock().unwrap() = None;
        *TEST_ENDPOINT.lock().unwrap() = None;
    }

    fn assert_eq_limit(code: u16, out: &Value) {
        assert_eq!(code, 429, "{out}");
        assert_eq!(out["code"], "voice_rate");
    }

    #[tokio::test]
    async fn voice_replies_with_cut_text_and_owner_route_needs_sign_in() {
        let _guard = LOCK.lock().await;
        let fixture = Fixture::new();
        let app = &fixture.app;
        let cookie = signup(app).await;
        let (_, token) = launch(app, &cookie, "Desk one").await;
        let long: &'static str = Box::leak("a".repeat(2_500).into_boxed_str());
        let (url, _) = fake_provider(long, "tam").await;
        *TEST_ENDPOINT.lock().unwrap() = Some(url);
        *TEST_KEY.lock().unwrap() = Some("test-voice-key".into());

        let (code, out, _) = call(
            app,
            "",
            &format!("/api/voice/{token}"),
            "audio/mp4",
            vec![1, 2, 3],
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["text"].as_str().unwrap().chars().count(), MAX_TEXT);
        assert_eq!(out["language"], "tam");

        // Empty speech is a plain 400.
        *TEST_ENDPOINT.lock().unwrap() = Some(fake_provider("   ", "eng").await.0);
        let (code, out, _) = call(
            app,
            "",
            &format!("/api/voice/{token}"),
            "audio/ogg",
            vec![1, 2, 3],
        )
        .await;
        assert_eq!(code, 400, "{out}");
        assert_eq!(out["error"], "I could not hear any words. Try again.");

        // The signed-in route refuses a caller without a session.
        let (code, out, _) = call(app, "", "/api/voice", "audio/webm", vec![1, 2, 3]).await;
        assert_eq!(code, 401, "{out}");
        let (code, out, _) = call(app, &cookie, "/api/voice", "audio/webm", vec![1, 2, 3]).await;
        assert_eq!(code, 400, "{out}");

        // Same-origin check applies to voice like the assistant route.
        let response = app
            .clone()
            .oneshot(
                Request::post("/api/voice")
                    .header("host", "test.ts.net")
                    .header("origin", "https://evil.example")
                    .header(header::CONTENT_TYPE, "audio/webm")
                    .body(Body::from(vec![1, 2, 3]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), 403);

        *TEST_KEY.lock().unwrap() = None;
        *TEST_ENDPOINT.lock().unwrap() = None;
    }
}
