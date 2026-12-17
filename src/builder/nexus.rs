//! One streamed Nexus call with tools. Streaming lets the page say "Writing
//! src/App.tsx" while the file is still being written.
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const CALL_LIMIT: Duration = Duration::from_secs(60);
const MAX_TOKENS: u32 = 16_000;

#[derive(Clone, Debug, Default)]
pub struct Call {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Default)]
pub struct Reply {
    pub text: String,
    pub calls: Vec<Call>,
    /// `length` means the reply was cut off.
    pub finish: String,
    /// Only `model` and `usage`, the two things a receipt reads.
    pub receipt: Value,
    pub ms: u64,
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
}

impl Nexus {
    pub fn new(endpoint: &str, key: &str) -> Result<Self, String> {
        Ok(Self {
            endpoint: endpoint.to_owned(),
            key: key.to_owned(),
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| crate::engine::BUSY.to_owned())?,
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
        let body = json!({
            "model": "auto", "max_tokens": MAX_TOKENS, "messages": messages, "tools": tools,
            "reasoning_effort": "low", "stream": true, "stream_options": {"include_usage": true},
        });
        let began = Instant::now();
        let mut last = crate::engine::BUSY.to_owned();
        for attempt in 0..3u32 {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(500 * u64::from(attempt))).await;
            }
            let left = deadline.saturating_duration_since(Instant::now()).min(CALL_LIMIT);
            if left < Duration::from_secs(1) {
                return Err("The build ran out of time.".into());
            }
            match self.once(&body, left, started).await {
                Ok(mut reply) => {
                    reply.ms = began.elapsed().as_millis() as u64;
                    return Ok(reply);
                }
                Err((message, true)) => last = message,
                Err((message, false)) => return Err(message),
            }
        }
        Err(last)
    }

    /// The flag on an error says whether another try can help.
    async fn once(
        &self,
        body: &Value,
        limit: Duration,
        started: &mut (dyn FnMut(usize, &str, Option<&str>) + Send),
    ) -> Result<Reply, (String, bool)> {
        let busy = |_| (crate::engine::BUSY.to_owned(), true);
        let mut response = self
            .client
            .post(&self.endpoint)
            .bearer_auth(&self.key)
            .json(body)
            .timeout(limit)
            .send()
            .await
            .map_err(busy)?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            let again = status == 429 || status >= 500;
            return Err((crate::generator::status_message(status).to_owned(), again));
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
        if stream.reply.calls.is_empty() && stream.reply.text.trim().is_empty() {
            return Err(("Nexus sent an empty reply.".into(), true));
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
                if path.is_some() || matches!(call.name.as_str(), "build" | "finish" | "list_files") {
                    self.announced[at] = true;
                    started(at, &call.name, path.as_deref());
                }
            }
        }
    }
}

/// The `path` value as soon as it is complete, before the rest has arrived.
fn early_path(arguments: &str) -> Option<String> {
    let rest = arguments.split_once("\"path\"")?.1.trim_start().strip_prefix(':')?;
    let rest = rest.trim_start().strip_prefix('"')?;
    let (path, _) = rest.split_once('"')?;
    Some(path.to_owned())
}
