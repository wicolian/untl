//! What Untl does when Nexus Auto is slow or down.
//!
//! Each model call tries Nexus Auto first. A timeout, connection error, 429
//! or 5xx gets one retry after a short wait with jitter. If that also fails,
//! the call goes to the next provider in the chain: a direct Fireworks
//! serverless model on the same key. After `THRESHOLD` failed Nexus calls in a
//! row the breaker opens for `OPEN_FOR`: later calls skip Nexus and go straight
//! to the fallback. When the window ends, one call probes Nexus again; a
//! healthy reply closes the breaker, a failed one opens it for another window.
//!
//! A 4xx caused by the request itself (bad prompt, refused content, a spend
//! or budget refusal) never falls back: another provider would refuse it too,
//! or the refusal is a limit the owner set on purpose.
use serde_json::{Value, json};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Failed Nexus calls in a row that open the breaker.
pub const THRESHOLD: u32 = 3;
/// How long the breaker stays open before one probe call tries Nexus again.
pub const OPEN_FOR: Duration = Duration::from_secs(60);
/// The direct Fireworks serverless model used when Nexus Auto cannot answer.
pub const DEFAULT_FALLBACK_MODEL: &str = "accounts/fireworks/models/glm-5p3-flash";

/// Where one call should go first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    /// Breaker closed: Nexus Auto first.
    Nexus,
    /// Breaker window over: try Nexus once to see if it is healthy again.
    Probe,
    /// Breaker open: skip Nexus and use the fallback.
    Skip,
}

#[derive(Debug, Default)]
pub struct Breaker {
    failures: u32,
    opened: Option<Instant>,
    /// When the current probe started; a probe older than `OPEN_FOR` whose
    /// caller never reported back (a dropped request) no longer blocks.
    probing: Option<Instant>,
    /// Why the breaker last opened, for the Studio status line.
    reason: String,
}

impl Breaker {
    pub fn route(&mut self, now: Instant) -> Route {
        match self.opened {
            None => Route::Nexus,
            Some(at) if now.saturating_duration_since(at) < OPEN_FOR => Route::Skip,
            Some(_) if self.probing.is_some_and(|p| now.saturating_duration_since(p) < OPEN_FOR) => Route::Skip,
            Some(_) => {
                self.probing = Some(now);
                Route::Probe
            }
        }
    }

    /// Nexus answered: close the breaker.
    pub fn ok(&mut self) {
        *self = Self::default();
    }

    /// Nexus failed in a way another provider can help with.
    pub fn fail(&mut self, now: Instant, reason: &str) {
        self.failures = self.failures.saturating_add(1);
        if self.probing.is_some() || self.failures >= THRESHOLD {
            self.opened = Some(now);
            self.probing = None;
            self.reason = reason.to_owned();
        }
    }

    /// A probe that ended without a Nexus answer or failure (a refused request,
    /// a cancel) frees the probe slot so the next call can try.
    pub fn release(&mut self) {
        self.probing = None;
    }

    #[cfg(test)]
    pub fn is_open(&self) -> bool {
        self.opened.is_some()
    }

    pub fn status(&self, now: Instant) -> Value {
        match self.opened {
            None => json!({"state": "closed"}),
            Some(at) => {
                let left = OPEN_FOR.saturating_sub(now.saturating_duration_since(at)).as_secs();
                json!({
                    "state": "open",
                    "reason": self.reason,
                    "retryInSeconds": left,
                    "text": "Nexus Auto is slow or down. Builds use the backup model until it recovers.",
                })
            }
        }
    }
}

/// The one breaker every Nexus Auto call on this server shares.
pub static NEXUS: LazyLock<Arc<Mutex<Breaker>>> = LazyLock::new(|| Arc::new(Mutex::new(Breaker::default())));

pub fn status() -> Value {
    NEXUS.lock().map(|b| b.status(Instant::now())).unwrap_or_else(|_| json!({"state": "closed"}))
}

/// The fallback model, `UNTL_FALLBACK_MODEL` when set. Empty turns the fallback off.
pub fn fallback_model() -> Option<String> {
    let model = std::env::var("UNTL_FALLBACK_MODEL").unwrap_or_else(|_| DEFAULT_FALLBACK_MODEL.to_owned());
    let model = model.trim();
    (!model.is_empty()).then(|| model.to_owned())
}

/// The retry wait: `base` plus up to half of it again, so many calls that
/// failed together do not all retry in the same moment.
pub fn jitter(base: Duration) -> Duration {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
    let half = base.as_millis() as u64 / 2;
    base + Duration::from_millis(if half == 0 { 0 } else { u64::from(nanos) % half })
}

/// Whether an HTTP status is the provider's trouble (fall back) or the request's (do not).
pub fn provider_fault(status: u16) -> bool {
    status == 408 || status == 429 || (500..=599).contains(&status)
}

/// Plain line for a Nexus Auto 403 that outlasts its retry. The person has no
/// provider key to check, so the own-key wording of `status_message` would mislead.
pub const REFUSED: &str = "Nexus Auto refused this request. Nothing was changed. Try again in a moment.";

pub const TOO_LARGE: &str = "This request is too large. Try one change at a time.";

/// The provider may echo prompts, credentials or generated code. Log only
/// fixed categories from a bounded prefix, never upstream text or headers.
pub async fn refusal(mut response: reqwest::Response) -> bool {
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while bytes.len() < 4096 {
        let Ok(Some(chunk)) = response.chunk().await else { break };
        bytes.extend_from_slice(&chunk[..chunk.len().min(4096 - bytes.len())]);
    }
    let text = String::from_utf8_lossy(&bytes).to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| text.contains(word));
    let reason = if has(&["policy", "moderation", "safety"]) {
        "policy"
    } else if status == 413 || has(&[
        "context_length", "context length", "context window", "too many tokens",
        "input too long", "request too large", "payload too large", "prompt is too long",
    ]) {
        "context"
    } else if has(&["quota", "credit", "budget"]) {
        "quota"
    } else if matches!(status, 401 | 403) {
        "access"
    } else {
        "other"
    };
    eprintln!("Nexus HTTP {status} {reason}");
    reason == "context"
}

/// Keep system rules, the original request and complete tool-call pairs.
/// Discard older tool rounds and reduce the requested output allowance.
pub fn compact(body: &Value) -> Value {
    let mut smaller = body.clone();
    if let Some(max) = body["max_tokens"].as_u64() {
        smaller["max_tokens"] = json!((max / 2).max(1));
    }
    if let Some(messages) = smaller["messages"].as_array_mut() {
        if let Some(last) = messages.iter().rposition(|m| m["role"] == "assistant")
            && let Some(user) = messages[..last].iter().rposition(|m| m["role"] == "user")
        {
            messages.drain(user + 1..last);
        }
        for message in messages {
            let Some(content) = message["content"].as_str() else { continue };
            if message["role"] == "tool" && content.len() > 4096 {
                message["content"] = json!(format!("{} [truncated]", &content[..content.floor_char_boundary(4096)]));
            } else if message["role"] == "system" {
                // Drop optional design guidance and the long persistence
                // example, never the sandbox rules or the user's request.
                let core = content.split("\nSKILLS FOR THIS REQUEST (").next().unwrap_or(content);
                let core = if let Some((head, rest)) = core.split_once("\nPERSISTENCE EXAMPLE")
                    && let Some((_, tail)) = rest.split_once("\nSAVING RULES")
                {
                    format!("{head}\nSAVING RULES{tail}")
                } else {
                    core.to_owned()
                };
                message["content"] = json!(core);
            }
        }
    }
    smaller
}

/// A plain word for why the fallback ran, for receipts and the build chat.
pub fn cause_of_status(status: u16) -> String {
    match status {
        429 => "Nexus rate limit (429)".into(),
        408 => "Nexus timeout (408)".into(),
        s => format!("Nexus error ({s})"),
    }
}

pub fn cause_of_error(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "Nexus timeout".into()
    } else if error.is_connect() {
        "Nexus connection error".into()
    } else {
        "Nexus stream error".into()
    }
}

/// The request body for the fallback: same messages, a named model, and no
/// Nexus-only routing hints.
pub fn fallback_body(body: &Value, model: &str) -> Value {
    let mut body = body.clone();
    body["model"] = json!(model);
    if let Some(map) = body.as_object_mut() {
        map.remove("reasoning_effort");
    }
    body
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_probe_runs_at_a_time_and_a_failed_probe_reopens_the_breaker() {
        let mut b = Breaker::default();
        let t = Instant::now();
        for _ in 0..THRESHOLD {
            b.fail(t, "Nexus timeout");
        }
        let later = t + OPEN_FOR;
        assert_eq!(b.route(later), Route::Probe);
        // Only one probe at a time: the others keep using the fallback.
        assert_eq!(b.route(later), Route::Skip);
        b.fail(later, "Nexus timeout");
        assert_eq!(b.route(later + Duration::from_secs(1)), Route::Skip);
        let after = later + OPEN_FOR;
        assert_eq!(b.route(after), Route::Probe);
        b.ok();
        assert_eq!(b.route(after), Route::Nexus);
        assert_eq!(b.status(after)["state"], "closed");
    }

    #[test]
    fn a_probe_whose_caller_never_reports_back_expires_and_a_new_probe_can_run() {
        let mut b = Breaker::default();
        let t = Instant::now();
        for _ in 0..THRESHOLD {
            b.fail(t, "Nexus timeout");
        }
        let later = t + OPEN_FOR;
        assert_eq!(b.route(later), Route::Probe);
        // The request that held the probe was dropped: no ok, fail or release.
        assert_eq!(b.route(later + OPEN_FOR), Route::Probe);
    }
}
