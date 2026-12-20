//! Server check for imported component templates. A template carries only a
//! layout: block order, theme and field roles. It never carries owner data,
//! credentials, code, access settings or a listing entry. There is no public
//! catalog and no paid listing.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    license,
};
use axum::{Json, Router, extract::State, http::HeaderMap, routing::post};
use serde::Deserialize;
use serde_json::{Map, Value, json};

const BLOCKS: [&str; 4] = ["summary", "review", "compare", "table"];
const THEMES: [&str; 3] = ["forest", "ink", "cobalt"];
const ROLES: [&str; 4] = ["key", "key-label", "label", "detail"];
const BAD: &str = "Use an Untl layout template with only its format, blocks, theme and field roles.";

mod starters;
pub use starters::action_label;
pub(crate) use starters::{StarterDraft, auroral_basin, configure_poc, poc_file};

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/templates/import", post(check_import))
        .merge(starters::routes())
}

/// A starter draft project for a Slack request.
pub(crate) fn draft_starter(
    conn: &rusqlite::Connection,
    user: i64,
    id: &str,
    now: i64,
) -> Outcome<(String, String)> {
    starters::draft_project(conn, user, id, now)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Import {
    layout: Value,
}

async fn check_import(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Import>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| {
        // Only a signed-in workspace owner can import. Guest links have no session.
        owner(c, &h)?;
        if !license::active() {
            return Err(Error::forbidden(
                "This workspace license is not active. Template import is off.",
            ));
        }
        let layout = validate(&input.layout)?;
        Ok(Json(json!({
            "layout": layout,
            "importAllowed": true,
            "license": "active",
            "listing": false,
        })))
    })
    .await
}

fn validate(value: &Value) -> Outcome<Value> {
    let map = value.as_object().ok_or(Error::bad(BAD))?;
    if map.len() != 4
        || !["blocks", "format", "roles", "theme"]
            .iter()
            .all(|k| map.contains_key(*k))
    {
        return Err(Error::bad(BAD));
    }
    if map["format"] != "untl/layout-v1" {
        return Err(Error::bad(BAD));
    }
    let theme = map["theme"]
        .as_str()
        .filter(|t| THEMES.contains(t))
        .ok_or(Error::bad(BAD))?;
    let blocks = map["blocks"]
        .as_array()
        .filter(|b| (1..=4).contains(&b.len()))
        .ok_or(Error::bad(BAD))?;
    let mut ordered = Vec::new();
    for block in blocks {
        let name = block
            .as_str()
            .filter(|b| BLOCKS.contains(b))
            .ok_or(Error::bad(BAD))?;
        if ordered.contains(&name) {
            return Err(Error::bad(BAD));
        }
        ordered.push(name);
    }
    let roles = map["roles"]
        .as_array()
        .filter(|r| (1..=8).contains(&r.len()))
        .ok_or(Error::bad(BAD))?;
    let mut checked: Vec<&str> = Vec::new();
    let (mut keys, mut labels) = (0, 0);
    for role in roles {
        let name = role
            .as_str()
            .filter(|r| ROLES.contains(r))
            .ok_or(Error::bad(BAD))?;
        if name == "key" || name == "key-label" {
            keys += 1;
        }
        if name == "label" || name == "key-label" {
            labels += 1;
        }
        checked.push(name);
    }
    if keys != 1 || labels != 1 {
        return Err(Error::bad(BAD));
    }
    let mut out = Map::new();
    out.insert("format".into(), json!("untl/layout-v1"));
    out.insert("theme".into(), json!(theme));
    out.insert("blocks".into(), json!(ordered));
    out.insert("roles".into(), json!(checked));
    Ok(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{api::router, db::Database, license, model::token};
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::{Request, StatusCode, header},
    };
    use std::path::PathBuf;
    use tower::ServiceExt;

    async fn call(app: &Router, cookie: &str, body: Value) -> (u16, Value, String) {
        let req = Request::post("/api/templates/import")
            .header("host", "test.ts.net")
            .header("origin", "https://test.ts.net")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, cookie)
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        let code = response.status().as_u16();
        let cookie = response
            .headers()
            .get(header::SET_COOKIE)
            .map(|h| h.to_str().unwrap().to_owned())
            .unwrap_or_default();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let out: Value = serde_json::from_slice(&bytes).unwrap();
        (code, out, cookie)
    }

    async fn signup(app: &Router, name: &str) -> String {
        let req = Request::post("/api/signup")
            .header("host", "test.ts.net")
            .header("origin", "https://test.ts.net")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"name":name,"email":format!("{name}@example.test"),"password":"test-password"})
                    .to_string(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        response
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned()
    }

    #[tokio::test]
    async fn template_import_checks_owner_license_and_refuses_extra_fields() {
        license::mark_active_for_test();
        let path = PathBuf::from("target").join(format!("tpl-{}", token()));
        let db = Database::open(path.join("state.sqlite3")).unwrap();
        let app = router(db, path.join("dist"));
        let good = json!({"format":"untl/layout-v1","theme":"forest","blocks":["summary","review"],"roles":["label","key"]});
        // A guest or signed-out request cannot import.
        assert_eq!(call(&app, "", json!({"layout":good})).await.0, 401);
        let first = signup(&app, "first").await;
        let second = signup(&app, "second").await;
        for cookie in [&first, &second] {
            let (code, out, _) = call(&app, cookie, json!({"layout":good})).await;
            assert_eq!(code, 200, "{out}");
            assert_eq!(out["importAllowed"], true);
            assert_eq_listing(&out);
            assert_eq!(out["layout"]["roles"], json!(["label", "key"]));
        }
        // Data, code, credentials, access settings and ownership fields are refused.
        for extra in [
            json!({"rows":[]}),
            json!({"html":"<script>"}),
            json!({"server":"code"}),
            json!({"token":"secret"}),
            json!({"owner":1}),
            json!({"accessPlan":{}}),
            json!({"providerKey":"sk-test"}),
        ] {
            let mut bad = good.clone();
            for (k, v) in extra.as_object().unwrap() {
                bad[k] = v.clone();
            }
            let (code, out, _) = call(&app, &first, json!({"layout":bad})).await;
            assert_eq!(code, 400, "{out}");
        }
        let (code, _, _) = call(
            &app,
            &first,
            json!({"layout":good,"listing":true}),
        )
        .await;
        assert_eq!(code, 422);
        std::fs::remove_dir_all(path).unwrap();
    }

    fn assert_eq_listing(out: &Value) {
        assert_eq!(out["listing"], false);
        assert_eq!(out["license"], "active");
    }
}
