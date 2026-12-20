//! The hosted build job. The operator starts `--build` outside any web request
//! and reads the list of steps as JSON lines; `--build-save` then puts the finished app
//! into the workspace. The workspace file is never open while Nexus works.
use super::{Ending, Prepared};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::Write;

fn say(line: &Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

pub async fn build() -> Result<(), Box<dyn std::error::Error>> {
    let prepared: Prepared = serde_json::from_reader(std::io::stdin().lock())?;
    // Stop in Studio reaches this process as SIGTERM.
    let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut stop = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let heard = cancel.clone();
    tokio::spawn(async move {
        stop.recv().await;
        heard.store(true, std::sync::atomic::Ordering::Relaxed);
    });
    let mut steps = Vec::new();
    let ending = super::work(
        prepared,
        Box::new(move |mut step| {
            if let Some(html) = super::take_preview(&mut step) {
                say(&json!({"preview": {"id": step["id"], "html": html}}));
            }
            super::put_step(&mut steps, step);
            say(&json!({"steps": steps}));
        }),
        cancel,
    )
    .await;
    say(&json!({"ending": ending}));
    Ok(())
}

#[derive(Deserialize)]
struct Save {
    owner: i64,
    project: Option<String>,
    prompt: String,
    ending: Ending,
}

pub async fn save() -> Result<(), Box<dyn std::error::Error>> {
    let input: Save = serde_json::from_reader(std::io::stdin().lock())?;
    let file = std::env::var_os("UNTL_DB").ok_or("Database required")?;
    let db = crate::db::Database::open(file.into())?;
    let reply = super::store(&db, input.owner, input.project, &input.prompt, input.ending).await;
    say(&match reply {
        Ok(result) => json!({"result": result}),
        Err(error) => json!({"error": error.message()}),
    });
    Ok(())
}
