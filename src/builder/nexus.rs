//! One streamed Nexus call with tools. Streaming lets the page say "Writing
//! src/App.tsx" while the file is still being written.
use serde_json::{Value, json};
use crate::chain::{self, Breaker, Route};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const CALL_LIMIT: Duration = Duration::from_secs(60);
const MAX_TOKENS: u32 = 16_000;
/// How long Nexus may take to start its reply when a backup model is ready.
/// A hung call then costs seconds, not the whole build budget.
const FIRST_BYTE: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, Default)]
pub struct Call {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Default)]
pub struct Reply {
    pub text: String,
    /// Reasoning tokens the model returned, if any. Only a short safe summary
    /// of it ever reaches the page.
    pub reasoning: String,
    pub calls: Vec<Call>,
    /// `length` means the reply was cut off.
    pub finish: String,
    /// Only `model` and `usage`, the two things a receipt reads.
    pub receipt: Value,
    pub ms: u64,
    /// Which provider answered: `nexus` or `fireworks-direct`.
    pub provider: String,
    /// Why the fallback answered instead of Nexus Auto. Empty when Nexus answered.
    pub fallback: String,
}

impl Reply {
    /// The assistant turn to send back with the next call.
    pub fn message(&self) -> Value {
        let calls: Vec<Value> = self
            .calls
            .iter()
            .map(|c| {
                // A cut-off call is not valid JSON and providers refuse it in the history.
                let arguments = if serde_json::from_str::<Value>(&c.arguments).is_ok() {
                    c.arguments.as_str()
                } else {
                    "{}"
                };
                json!({"id": c.id, "type": "function", "function": {"name": c.name, "arguments": arguments}})
            })
            .collect();
        let mut message = json!({"role": "assistant", "content": self.text});
        if !calls.is_empty() {
            message["tool_calls"] = json!(calls);
        }
        message
    }
}

pub struct Nexus {
    pub endpoint: String,
    pub key: String,
    pub client: reqwest::Client,
    /// The next provider when Nexus Auto cannot answer: endpoint and model.
    pub fallback: Option<(String, String)>,
    pub breaker: Arc<Mutex<Breaker>>,
    /// The first-byte wait for Nexus Auto when there is a fallback.
    pub first_byte: Duration,
}

/// Why one attempt failed.
struct Fault {
    message: String,
    /// Another try, or another provider, can help.
    again: bool,
    cause: String,
}

impl Nexus {
    /// The fallback (a direct Fireworks model on the same key) is on only for
    /// the real Nexus endpoint, so a test server never gets a second provider.
    pub fn new(endpoint: &str, key: &str) -> Result<Self, String> {
        let fallback = (endpoint == crate::engine::NEXUS_ENDPOINT)
            .then(chain::fallback_model)
            .flatten()
            .map(|model| (endpoint.to_owned(), model));
        // The shared breaker only matters when there is somewhere to fall back to.
        let breaker = if fallback.is_some() { chain::NEXUS.clone() } else { Arc::default() };
        Self::with_chain(endpoint, key, fallback, breaker)
    }

    pub fn with_chain(
        endpoint: &str,
        key: &str,
        fallback: Option<(String, String)>,
        breaker: Arc<Mutex<Breaker>>,
    ) -> Result<Self, String> {
        Ok(Self {
            endpoint: endpoint.to_owned(),
            key: key.to_owned(),
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| crate::engine::BUSY.to_owned())?,
            fallback,
            breaker,
            first_byte: FIRST_BYTE,
        })
    }

    /// `started` runs once per tool call, as soon as its name and path are known.
    pub async fn ask(
        &self,
        messages: &[Value],
        tools: &Value,
        deadline: Instant,
        started: &mut (dyn FnMut(usize, &str, Option<&str>) + Send),
    ) -> Result<Reply, String> {
        // Some long prompts consume all 16k tokens before the first
        // write. Spend the project turn on source, as the page editor does.
        let effort = if tools.as_array().is_some_and(|list| !list.is_empty()) { "none" } else { "low" };
        let body = json!({
            "model": "auto", "max_tokens": MAX_TOKENS, "messages": messages, "tools": tools,
            "reasoning_effort": effort, "stream": true, "stream_options": {"include_usage": true},
        });
        self.ask_body(body, deadline, started).await
    }

    /// Keep the single-component retry small enough for a compiler repair.
    pub async fn component(&self, messages: &[Value], deadline: Instant) -> Result<Reply, String> {
        let body = json!({
            "model": "auto", "max_tokens": 6000, "messages": messages,
            "reasoning_effort": "none", "stream": true, "stream_options": {"include_usage": true},
        });
        self.ask_body(body, deadline, &mut |_, _, _| {}).await
    }

    /// One call with no tools, for a plain JSON or text reply.
    pub async fn complete(&self, messages: &[Value], deadline: Instant) -> Result<Reply, String> {
        let body = json!({
            "model": "auto", "max_tokens": MAX_TOKENS, "messages": messages,
            "reasoning_effort": "low", "stream": true, "stream_options": {"include_usage": true},
        });
        self.ask_body(body, deadline, &mut |_, _, _| {}).await
    }

    async fn ask_body(
        &self,
        body: Value,
        deadline: Instant,
        started: &mut (dyn FnMut(usize, &str, Option<&str>) + Send),
    ) -> Result<Reply, String> {
        let began = Instant::now();
        let route = if self.fallback.is_some() {
            self.breaker.lock().map(|mut b| b.route(Instant::now())).unwrap_or(Route::Nexus)
        } else {
            Route::Nexus
        };
        // Without a fallback, keep the old three tries; with one, retry once and move on.
        let tries = if self.fallback.is_some() { 2 } else { 3 };
        let cause = if route == Route::Skip {
            let reason = self.breaker.lock().map(|b| b.status(Instant::now())["reason"].as_str().unwrap_or_default().to_owned());
            format!("Nexus skipped while the breaker is open ({})", reason.unwrap_or_default())
        } else {
            // With a backup ready, a Nexus call that does not start soon counts as down.
            let wait = if self.fallback.is_some() { self.first_byte } else { CALL_LIMIT };
            match self.attempts(&self.endpoint, &body, tries, wait, deadline, started).await {
                Ok(mut reply) => {
                    if let Ok(mut b) = self.breaker.lock() {
                        b.ok();
                    }
                    reply.ms = began.elapsed().as_millis() as u64;
                    reply.provider = "nexus".into();
                    return Ok(reply);
                }
                Err(fault) if !fault.again => {
                    if let Ok(mut b) = self.breaker.lock() {
                        b.release();
                    }
                    return Err(fault.message);
                }
                Err(fault) => {
                    if let Ok(mut b) = self.breaker.lock() {
                        b.fail(Instant::now(), &fault.cause);
                    }
                    if self.fallback.is_none() {
                        return Err(fault.message);
                    }
                    fault.cause
                }
            }
        };
        let Some((endpoint, model)) = &self.fallback else {
            return Err(crate::engine::BUSY.to_owned());
        };
        let body = chain::fallback_body(&body, model);
        match self.attempts(endpoint, &body, 2, CALL_LIMIT, deadline, started).await {
            Ok(mut reply) => {
                reply.ms = began.elapsed().as_millis() as u64;
                reply.provider = "fireworks-direct".into();
                reply.fallback = cause;
                if reply.receipt["model"].is_null() {
                    reply.receipt["model"] = json!(model);
                }
                Ok(reply)
            }
            Err(fault) => Err(fault.message),
        }
    }

    async fn attempts(
        &self,
        endpoint: &str,
        body: &Value,
        tries: u32,
        wait: Duration,
        deadline: Instant,
        started: &mut (dyn FnMut(usize, &str, Option<&str>) + Send),
    ) -> Result<Reply, Fault> {
        let mut last = Fault { message: crate::engine::BUSY.to_owned(), again: true, cause: "Nexus busy".into() };
        for attempt in 0..tries {
            if attempt > 0 {
                tokio::time::sleep(chain::jitter(Duration::from_millis(500 * u64::from(attempt)))).await;
            }
            let left = deadline.saturating_duration_since(Instant::now()).min(CALL_LIMIT);
            if left < Duration::from_secs(1) {
                return Err(Fault { message: "The build ran out of time.".into(), again: false, cause: String::new() });
            }
            // Retry a Nexus Auto denial on every attempt before the last one
            // (three tries without a backup, two with one). The final denial is
            // fatal: a persistent 403 never opens the breaker or routes the
            // request to a backup.
            let retry_denial = body["model"] == "auto" && attempt + 1 < tries;
            match self.once(endpoint, body, left, wait, retry_denial, started).await {
                Ok(reply) => return Ok(reply),
                Err(fault) if fault.message == chain::TOO_LARGE => {
                    let left = deadline.saturating_duration_since(Instant::now()).min(CALL_LIMIT);
                    if left < Duration::from_secs(1) {
                        return Err(fault);
                    }
                    return self.once(endpoint, &chain::compact(body), left, wait, false, started).await;
                }
                Err(fault) if fault.again => last = fault,
                Err(fault) => return Err(fault),
            }
        }
        Err(last)
    }

    async fn once(
        &self,
        endpoint: &str,
        body: &Value,
        limit: Duration,
        wait: Duration,
        retry_denial: bool,
        started: &mut (dyn FnMut(usize, &str, Option<&str>) + Send),
    ) -> Result<Reply, Fault> {
        let busy = |error: reqwest::Error| Fault {
            message: crate::engine::BUSY.to_owned(),
            again: true,
            cause: chain::cause_of_error(&error),
        };
        let request = self.client.post(endpoint).bearer_auth(&self.key).json(body).timeout(limit).send();
        let slow = || Fault { message: crate::engine::BUSY.to_owned(), again: true, cause: "Nexus timeout".into() };
        let mut response = tokio::time::timeout(wait.min(limit), request).await.map_err(|_| slow())?.map_err(busy)?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            if !chain::provider_fault(status) && chain::refusal(response).await {
                return Err(Fault { message: chain::TOO_LARGE.into(), again: false, cause: String::new() });
            }
            let message = if status == 403 {
                chain::REFUSED.to_owned()
            } else {
                crate::generator::status_message(status).to_owned()
            };
            return Err(Fault {
                message,
                again: chain::provider_fault(status) || (status == 403 && retry_denial),
                cause: chain::cause_of_status(status),
            });
        }
        let mut stream = Stream::default();
        let mut pending: Vec<u8> = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(busy)? {
            pending.extend_from_slice(&chunk);
            while let Some(end) = pending.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = pending.drain(..=end).collect();
                stream.line(String::from_utf8_lossy(&line).trim(), started);
            }
        }
        stream.line(String::from_utf8_lossy(&pending).trim(), started);
        // A length stop can consume the entire reply before a tool call.
        // Return its receipt so the builder can reduce scope instead of
        // retrying the same oversized request as a transient network error.
        if stream.reply.finish != "length" && stream.reply.calls.is_empty() && stream.reply.text.trim().is_empty() {
            return Err(Fault { message: "Nexus sent an empty reply.".into(), again: true, cause: "Nexus empty reply".into() });
        }
        Ok(stream.reply)
    }
}

#[derive(Default)]
struct Stream {
    reply: Reply,
    announced: Vec<bool>,
}

impl Stream {
    fn line(&mut self, line: &str, started: &mut (dyn FnMut(usize, &str, Option<&str>) + Send)) {
        let Some(data) = line.strip_prefix("data:") else {
            return;
        };
        let Ok(event) = serde_json::from_str::<Value>(data.trim()) else {
            return;
        };
        if event["usage"].is_object() {
            self.reply.receipt = json!({"model": event["model"], "usage": event["usage"]});
        }
        let choice = &event["choices"][0];
        if let Some(reason) = choice["finish_reason"].as_str() {
            self.reply.finish = reason.to_owned();
        }
        if let Some(text) = choice["delta"]["content"].as_str() {
            self.reply.text.push_str(text);
        }
        for key in ["reasoning_content", "reasoning"] {
            if let Some(part) = choice["delta"][key].as_str() {
                self.reply.reasoning.push_str(part);
            }
        }
        for delta in choice["delta"]["tool_calls"].as_array().into_iter().flatten() {
            let at = delta["index"].as_u64().unwrap_or(0) as usize;
            if at >= 32 {
                continue;
            }
            if self.reply.calls.len() <= at {
                self.reply.calls.resize(at + 1, Call::default());
                self.announced.resize(at + 1, false);
            }
            let call = &mut self.reply.calls[at];
            if let Some(id) = delta["id"].as_str() {
                call.id = id.to_owned();
            }
            if let Some(name) = delta["function"]["name"].as_str() {
                call.name.push_str(name);
            }
            if let Some(part) = delta["function"]["arguments"].as_str() {
                call.arguments.push_str(part);
            }
            if !self.announced[at] {
                let path = early_path(&call.arguments);
                if path.is_some() || matches!(call.name.as_str(), "write_project" | "build" | "finish" | "list_files") {
                    self.announced[at] = true;
                    started(at, &call.name, path.as_deref());
                }
            }
        }
    }
}

/// A short summary of the model's reasoning for the chat's Thinking block.
/// Takes one sentence, clips it, and refuses anything that looks like a
/// secret or like text from the system prompt.
pub fn reasoning_summary(reasoning: &str, system: &str) -> Option<String> {
    let flat = reasoning.replace(['\n', '\r'], " ");
    let sentences: Vec<&str> = flat
        .split(". ")
        .map(str::trim)
        .filter(|s| s.chars().count() >= 16)
        .collect();
    let system = system.to_lowercase();
    for sentence in sentences.iter().rev() {
        if leaks(sentence, &system) {
            continue;
        }
        let cleaned = sentence.trim_end_matches(['.', ',', ';', ':']);
        if cleaned.chars().count() <= 140 {
            return Some(cleaned.to_owned());
        }
        let clipped: String = cleaned.chars().take(140).collect();
        let trimmed = clipped.rsplit_once(' ').map_or(clipped.as_str(), |(head, _)| head);
        return Some(trimmed.trim_end_matches(['.', ',', ';', ':']).to_owned());
    }
    None
}

fn leaks(sentence: &str, system: &str) -> bool {
    let lower = sentence.to_lowercase();
    let words: Vec<&str> = lower.split_whitespace().collect();
    let norm = |t: &str| -> String {
        t.chars()
            .map(|c| if c.is_alphanumeric() { c } else { ' ' })
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    };
    let system = norm(system);
    if words.len() >= 5 {
        for window in words.windows(5) {
            if system.contains(&norm(&window.join(" "))) {
                return true;
            }
        }
    }
    const SECRET: [&str; 9] = [
        "sk-", "bearer ", "api_key", "api key", "password", "authorization:", "-----begin",
        "secret key", "system prompt",
    ];
    SECRET.iter().any(|p| lower.contains(p))
        || words.iter().any(|w| w.len() >= 32 && w.chars().all(|c| c.is_ascii_alphanumeric()))
}

/// The `path` value as soon as it is complete, before the rest has arrived.
fn early_path(arguments: &str) -> Option<String> {
    let rest = arguments.split_once("\"path\"")?.1.trim_start().strip_prefix(':')?;
    let rest = rest.trim_start().strip_prefix('"')?;
    let (path, _) = rest.split_once('"')?;
    Some(path.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reasoning_summary_never_leaks_the_system_prompt_or_a_secret() {
        let system = "You are the Untl builder. Hidden rule: always call finish with a plan.";
        // A plain sentence is summarised and clipped.
        let plain = reasoning_summary("The person wants a poll for lunch. I will make one card with choices.", system);
        assert_eq!(plain.as_deref(), Some("I will make one card with choices"));
        // Text copied from the system prompt is refused.
        let leaked = reasoning_summary(
            "First I read You are the Untl builder Hidden rule always call finish with a plan and now I build a poll for the team.",
            system,
        );
        assert!(leaked.is_none_or(|s| !s.contains("Hidden rule")));
        // A secret or token is refused.
        assert!(reasoning_summary("Use the key sk-live-1234567890abcdef to call the API for the poll.", system).is_none());
        assert!(reasoning_summary("Send Bearer abcdef123456 as the header for the request to the server.", system).is_none());
        assert!(reasoning_summary("abcdefghijklmnopqrstuvwxyz0123456789ABCD is the token for the poll screen.", system).is_none());
        assert!(reasoning_summary("", system).is_none());
    }
}
