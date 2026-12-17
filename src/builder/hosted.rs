//! The hosted build job. The operator starts `--build` outside any web request
//! and reads one JSON line per step; `--build-save` then puts the finished app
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
    let ending = super::work(
        prepared,
        Box::new(|step| say(&json!({"step": step}))),
        Default::default(),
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
