//! One call to the build sandbox (docs/sandbox.md): the Lambda microVM when
//! `UNTL_SANDBOX_FUNCTION` is set, a separate sandbox container when
//! `UNTL_SANDBOX_URL` is set (self-host, docs/self-host.md), otherwise the
//! local runner with the same reply.
use super::files::Files;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::io::AsyncWriteExt;

const WAIT: Duration = Duration::from_secs(60);

#[derive(Clone, Deserialize, Debug)]
pub struct Diagnostic {
    #[serde(default)]
    pub file: String,
    #[serde(default)]
    pub line: u32,
    #[serde(default)]
    pub col: u32,
    #[serde(default)]
    pub message: String,
}

#[derive(Clone, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub ok: bool,
    #[serde(default)]
    pub exit_code: i64,
    #[serde(default)]
    pub diagnostics: Vec<Diagnostic>,
    #[serde(default)]
    pub log: String,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    /// Content-addressed vendor files the build split out (vetted packages and heavy kit libs).
    #[serde(default)]
    pub vendor: Vec<crate::vendor::VendorFile>,
}

#[cfg(test)]
pub type FakeBuild = dyn Fn(&Files, &Value) -> Result<Reply, String> + Send + Sync;

#[derive(Clone)]
pub enum Sandbox {
    Lambda(String),
    /// Base URL of `sandbox/server.mjs`, for example `http://sandbox:8080`.
    Http(String),
    Local(PathBuf),
    #[cfg(test)]
    Fake(std::sync::Arc<FakeBuild>),
}

impl Sandbox {
    pub fn configured() -> Self {
        match std::env::var("UNTL_SANDBOX_FUNCTION") {
            Ok(name) if !name.trim().is_empty() => Self::Lambda(name.trim().to_owned()),
            _ => match std::env::var("UNTL_SANDBOX_URL") {
                Ok(url) if !url.trim().is_empty() => {
                    Self::Http(url.trim().trim_end_matches('/').to_owned())
                }
                _ => Self::Local(
                std::env::var_os("UNTL_SANDBOX_CLI")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| "sandbox/cli.mjs".into()),
                ),
            },
        }
    }

    /// False when this server was never set up to build projects, so the
    /// one-page builder can start at once.
    pub fn installed(&self) -> bool {
        match self {
            Self::Local(cli) => {
                cli.is_file() && cli.with_file_name("template").join("node_modules").is_dir()
            }
            _ => true,
        }
    }

    /// True when this sandbox can link packages from this server's package
    /// cache. Only a sandbox on this machine reads that folder; the hosted
    /// Lambda image has no package cache yet, so `add_package` is not offered there.
    pub fn packages_ok(&self) -> bool {
        match self {
            #[cfg(test)]
            Self::Fake(_) => true,
            Self::Local(_) => crate::packages::HostedS3Cache::configured().is_none(),
            Self::Lambda(_) | Self::Http(_) => false,
        }
    }

    /// True when built pages may load vendor files from `/vendor/`: only when
    /// this server also serves the pages (no hosted guest runtime, which has no
    /// vendor files yet) and the sandbox runs on this machine. Otherwise heavy kit
    /// libraries and packages stay inline in the page.
    pub fn vendor_ok(&self) -> bool {
        let served_here = crate::cloud::origin().is_none();
        match self {
            #[cfg(test)]
            Self::Fake(_) => served_here,
            Self::Local(_) => served_here,
            Self::Lambda(_) | Self::Http(_) => false,
        }
    }

    /// The heavy kit libraries the sandbox image has (`three` for Scene3D).
    /// A local sandbox is read from its template; a hosted image says so in
    /// `UNTL_SANDBOX_KIT` (comma list), set only after that image is deployed.
    pub fn kit_has(&self, library: &str) -> bool {
        match self {
            #[cfg(test)]
            Self::Fake(_) => true,
            Self::Local(cli) => cli.with_file_name("template").join("node_modules").join(library).is_dir(),
            Self::Lambda(_) | Self::Http(_) => std::env::var("UNTL_SANDBOX_KIT")
                .is_ok_and(|list| list.split(',').any(|item| item.trim() == library)),
        }
    }

    /// `Err` means the sandbox itself failed. A build with errors is `Ok` with `ok: false`.
    /// `packages` is the project's pinned lockfile packages (`[{name, version, key}]`);
    /// the sandbox links them from the package cache only and never installs anything.
    pub async fn build(&self, files: &Files, packages: &Value) -> Result<Reply, String> {
        let mut request = json!({"files": files, "command": "build"});
        if packages.as_array().is_some_and(|list| !list.is_empty()) {
            request["packages"] = packages.clone();
        }
        // The hosted guest runtime ships the pinned three.js build at /vendor/; a
        // hosted build loads it from there instead of inlining it, once the kit has three.
        if matches!(self, Self::Lambda(_)) && self.kit_has("three") {
            request["pinnedVendor"] = json!(true);
        }
        let reply: Value = match self {
            #[cfg(test)]
            Self::Fake(run) => return run(files, packages),
            Self::Lambda(name) => {
                let pinned = request.get("pinnedVendor").is_some();
                let reply = crate::cloud::call_function(name, request.clone(), WAIT)
                    .await
                    .map_err(|e| e.message().to_owned())?;
                // An image deployed before pinned vendor support refuses the field;
                // build inline with the same image until it is redeployed.
                if pinned && old_image_refused_pinned(&reply) {
                    let mut plain = request.clone();
                    if let Some(map) = plain.as_object_mut() {
                        map.remove("pinnedVendor");
                    }
                    crate::cloud::call_function(name, plain, WAIT)
                        .await
                        .map_err(|e| e.message().to_owned())?
                } else {
                    reply
                }
            }
            Self::Http(url) => remote(url, &request).await?,
            Self::Local(cli) => local(cli, &request, self.vendor_ok()).await?,
        };
        let mut reply: Reply = serde_json::from_value(reply)
            .map_err(|_| "The build sandbox sent an unreadable reply.".to_owned())?;
        if reply.exit_code == 3 {
            return Err(reply
                .error
                .unwrap_or_else(|| "The build sandbox failed.".into()));
        }
        if let (Some(html), Some(config)) = (&mut reply.html, files.get("src/untl-poc.json")) {
            *html = crate::templates::configure_poc(html, config);
        }
        Ok(reply)
    }
}

/// True when a sandbox image from before pinned vendor support refused the request.
fn old_image_refused_pinned(reply: &Value) -> bool {
    reply["exitCode"] == 2
        && reply["error"]
            .as_str()
            .is_some_and(|e| e.contains("Unknown field") && e.contains("pinnedVendor"))
}

/// The sandbox container answers every request with the contract reply, a
/// refusal included; only a transport failure is an `Err`.
async fn remote(url: &str, request: &Value) -> Result<Value, String> {
    let down = |_| "The build sandbox is not available.".to_owned();
    let client = reqwest::Client::builder()
        .timeout(WAIT + Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(down)?;
    let mut response = client
        .post(format!("{url}/build"))
        .json(request)
        .send()
        .await
        .map_err(down)?;
    let unreadable = || "The build sandbox sent an unreadable reply.".to_owned();
    if !response.status().is_success() {
        return Err("The build sandbox is not available.".to_owned());
    }
    // Same ceiling as the Lambda reply, so a broken or hostile sandbox cannot fill this server's memory.
    const REPLY_MAX: usize = 8 * 1024 * 1024;
    if response.content_length().is_some_and(|n| n as usize > REPLY_MAX) {
        return Err(unreadable());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| unreadable())? {
        if body.len() + chunk.len() > REPLY_MAX {
            return Err(unreadable());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice::<Value>(&body).map_err(|_| unreadable())
}

async fn local(cli: &PathBuf, request: &Value, vendor: bool) -> Result<Value, String> {
    let down = |_| "The build sandbox did not start.".to_owned();
    let mut child = tokio::process::Command::new("node")
        .arg(cli)
        // The build never sees this server's keys.
        .env_clear()
        .envs(["PATH", "HOME", "TMPDIR", "UNTL_PACKAGE_CACHE"].iter().filter_map(|k| Some((k, std::env::var_os(k)?))))
        // Pages are served by the hosted runtime, which has no vendor files: keep everything inline.
        .env("UNTL_SANDBOX_VENDOR", if vendor { "1" } else { "0" })
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(down)?;
    let mut stdin = child.stdin.take().ok_or("The build sandbox did not start.")?;
    let bytes = request.to_string().into_bytes();
    let feed = async move {
        let _ = stdin.write_all(&bytes).await;
        drop(stdin);
    };
    let (_, out) = tokio::time::timeout(WAIT, async {
        tokio::join!(feed, child.wait_with_output())
    })
    .await
    .map_err(|_| "The build sandbox took too long.".to_owned())?;
    let out = out.map_err(down)?;
    serde_json::from_slice(&out.stdout)
        .map_err(|_| "The build sandbox sent an unreadable reply.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A sandbox container that echoes the file count back, so the request
    /// shape and the reply parsing are both checked over real HTTP.
    #[tokio::test]
    async fn http_sandbox_posts_the_request_and_reads_the_reply() {
        use axum::{Json, Router, routing::post};
        let app = Router::new().route(
            "/build",
            post(|Json(body): Json<Value>| async move {
                let files = body["files"].as_object().map_or(0, |f| f.len());
                Json(json!({
                    "ok": body["command"] == "build",
                    "command": body["command"],
                    "exitCode": 0,
                    "diagnostics": [],
                    "log": format!("{files} files"),
                    "html": "<!doctype html>",
                }))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let sandbox = Sandbox::Http(format!("http://{address}"));
        assert!(sandbox.installed());
        let mut files = Files::new();
        files.insert("src/App.tsx".into(), "export default function App() {}".into());
        let reply = sandbox.build(&files, &Value::Null).await.unwrap();
        assert!(reply.ok);
        assert_eq!(reply.log, "1 files");
        assert_eq!(reply.html.as_deref(), Some("<!doctype html>"));
        let gone = Sandbox::Http("http://127.0.0.1:9".into());
        assert_eq!(gone.build(&files, &Value::Null).await.unwrap_err(), "The build sandbox is not available.");
    }
}
