// A single HTTP request enters the same router as the private server.
// The caller supplies a unique, private workspace directory per invocation.
use axum::{
    body::{Body, to_bytes},
    http::{Request, header},
};
use serde::Deserialize;
use serde_json::json;
use tower::ServiceExt;
#[derive(Deserialize)]
struct Input {
    method: String,
    path: String,
    host: String,
    cookie: String,
    body: String,
}
pub async fn invoke() -> Result<(), Box<dyn std::error::Error>> {
    let input: Input = serde_json::from_reader(std::io::stdin().lock())?;
    if !input.path.starts_with("/api/")
        || input.path.contains("..")
        || (input.path == "/api/slack" && std::env::var("UNTL_SLACK_INVOKE").as_deref() != Ok("1"))
    {
        return Err("Invalid hosted route".into());
    }
    let file = std::path::PathBuf::from(std::env::var_os("UNTL_DB").ok_or("Database required")?);
    let db = crate::db::Database::open(file)?;
    let req = Request::builder()
        .method(input.method.as_str())
        .uri(&input.path)
        .header(header::HOST, &input.host)
        .header(
            header::AUTHORIZATION,
            format!(
                "Bearer {}",
                std::env::var("UNTL_SLACK_BRIDGE_KEY").unwrap_or_default()
            ),
        )
        .header("x-forwarded-proto", "https")
        .header(header::COOKIE, input.cookie)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(input.body))?;
    let res = crate::api::router(db.clone(), "web/dist".into())
        .oneshot(req)
        .await?;
    let status = res.status().as_u16();
    let cookie = res
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let body = String::from_utf8(to_bytes(res.into_body(), 4_000_000).await?.to_vec())?;
    let grants = if status < 300 && input.method == "POST" && input.path.starts_with("/api/runs") {
        db.transact(|conn, _| {
            let mut q = conn.prepare("SELECT token FROM grants")?;
            Ok(q.query_map([], |r| r.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?)
        })
        .await
        .map_err(|_| "Could not index grants")?
    } else {
        vec![]
    };
    println!(
        "{}",
        json!({"status":status,"cookie":cookie,"body":body,"grants":grants})
    );
    Ok(())
}
