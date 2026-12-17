//! One call to the build sandbox (docs/sandbox.md): the Lambda microVM when
//! `UNTL_SANDBOX_FUNCTION` is set, otherwise the local runner with the same reply.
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
}

#[cfg(test)]
pub type FakeBuild = dyn Fn(&Files) -> Result<Reply, String> + Send + Sync;

#[derive(Clone)]
pub enum Sandbox {
    Lambda(String),
    Local(PathBuf),
    #[cfg(test)]
    Fake(std::sync::Arc<FakeBuild>),
}

impl Sandbox {
    pub fn configured() -> Self {
        match std::env::var("UNTL_SANDBOX_FUNCTION") {
            Ok(name) if !name.trim().is_empty() => Self::Lambda(name.trim().to_owned()),
            _ => Self::Local(
                std::env::var_os("UNTL_SANDBOX_CLI")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| "sandbox/cli.mjs".into()),
            ),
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

    /// `Err` means the sandbox itself failed. A build with errors is `Ok` with `ok: false`.
    pub async fn build(&self, files: &Files) -> Result<Reply, String> {
        let request = json!({"files": files, "command": "build"});
        let reply: Value = match self {
            #[cfg(test)]
            Self::Fake(run) => return run(files),
            Self::Lambda(name) => crate::cloud::call_function(name, request, WAIT)
                .await
                .map_err(|e| e.message().to_owned())?,
            Self::Local(cli) => local(cli, &request).await?,
        };
        let reply: Reply = serde_json::from_value(reply)
            .map_err(|_| "The build sandbox sent an unreadable reply.".to_owned())?;
        if reply.exit_code == 3 {
            return Err(reply
                .error
                .unwrap_or_else(|| "The build sandbox failed.".into()));
        }
        Ok(reply)
    }
}

async fn local(cli: &PathBuf, request: &Value) -> Result<Value, String> {
    let down = |_| "The build sandbox did not start.".to_owned();
    let mut child = tokio::process::Command::new("node")
        .arg(cli)
        // The build never sees this server's keys.
        .env_clear()
        .envs(["PATH", "HOME", "TMPDIR"].iter().filter_map(|k| Some((k, std::env::var_os(k)?))))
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
