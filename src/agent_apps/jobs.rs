//! A private operator can delegate a single data-free draft. A job bearer
//! can propose a transition. Only the signed-in owner can commit one.
use super::{find_draft, owner};
use crate::{
    api::{Error, Outcome},
    apps,
    db::Database,
    model::token,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

type Reply = Outcome<Json<Value>>;
const DAY: i64 = 86_400_000;

pub(super) fn init(c: &Connection) -> Outcome<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_jobs(
      id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
      caller TEXT NOT NULL UNIQUE, deadline INTEGER NOT NULL, results INTEGER NOT NULL,
      pending TEXT, operator TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
      app TEXT, launched TEXT, stopped TEXT);",
    )?;
    // Pre-binding private previews have no trustworthy destination. Preserve
    // their receipts, but never adopt a caller-supplied host for an old grant.
    if !c.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('agent_jobs') WHERE name='operator')",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        c.execute_batch("ALTER TABLE agent_jobs ADD COLUMN operator TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

pub(super) fn routes() -> Router<Database> {
    // Hosted request snapshots cannot durably reserve work before dispatch.
    // Never expose an approval without a shared, durable SQLite transaction.
    if std::env::args().nth(1).as_deref() == Some("--invoke") || crate::cloud::origin().is_some() {
        return Router::new();
    }
    Router::new()
        .route("/api/agent-jobs", post(issue))
        .route("/api/agent-jobs/{id}", get(review).post(decide))
        .route("/api/job", get(plan))
        .route("/api/job/preview", get(preview))
        .route("/api/job/results", get(results))
        .route("/api/job/propose/{action}", post(propose))
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

struct Job {
    id: String,
    owner: i64,
    caller: String,
    deadline: i64,
    results: bool,
    pending: Option<String>,
    operator: String,
    revoked: bool,
    app: Option<String>,
    launched: Option<String>,
    stopped: Option<String>,
}

fn load(c: &Connection, key: &str, account: Option<i64>) -> Outcome<Job> {
    c.query_row(
        "SELECT * FROM agent_jobs WHERE
        (owner=?1 AND id=?2) OR (?1 IS NULL AND caller=?2)",
        params![account, key],
        |r| {
            Ok(Job {
                id: r.get("id")?,
                owner: r.get("owner")?,
                caller: r.get("caller")?,
                deadline: r.get("deadline")?,
                results: r.get("results")?,
                pending: r.get("pending")?,
                operator: r.get("operator")?,
                revoked: r.get::<_, bool>("revoked")? || r.get::<_, String>("operator")?.is_empty(),
                app: r.get("app")?,
                launched: r.get("launched")?,
                stopped: r.get("stopped")?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| {
        if account.is_some() {
            Error::missing()
        } else {
            Error::signed_out()
        }
    })
}

fn host(h: &HeaderMap) -> Outcome<String> {
    let name = h
        .get("host")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(Error::signed_out)?;
    let scheme =
        if h.get("x-forwarded-proto").is_some_and(|p| p == "https") || name.ends_with(".ts.net") {
            "https"
        } else {
            "http"
        };
    Ok(format!("{scheme}://{name}"))
}

fn session(c: &Connection, h: &HeaderMap) -> Outcome<i64> {
    if h.contains_key("authorization") {
        return Err(Error::signed_out());
    }
    owner(c, h)
}

fn bearer(c: &Connection, h: &HeaderMap, now: i64) -> Outcome<Job> {
    let secret = h
        .get("authorization")
        .and_then(|s| s.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer untl_job_"))
        .ok_or_else(Error::signed_out)?;
    let j = load(c, &digest(secret.as_bytes()), None)?;
    if j.revoked || now >= j.deadline || j.operator != host(h)? {
        return Err(Error::signed_out());
    }
    Ok(j)
}

fn source(c: &Connection, user: i64, id: &str) -> Outcome<Value> {
    let draft = find_draft(c, user, id)?;
    if draft["server"] != "" || draft["selection"] != json!([]) {
        return Err(Error::bad(
            "Use a draft without attached data or a server action.",
        ));
    }
    Ok(json!({"title":draft["title"],"html":draft["html"]}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Grant {
    draft_id: String,
    deadline: i64,
    #[serde(default)]
    allow_results: bool,
}

async fn issue(State(db): State<Database>, h: HeaderMap, Json(g): Json<Grant>) -> Reply {
    db.transact(move|c,now|{
        let user=session(c,&h)?;
        if g.deadline<=now || g.deadline>now+DAY {return Err(Error::bad("Set an end time within 24 hours."))}
        source(c,user,&g.draft_id)?;
        c.execute("DELETE FROM agent_jobs WHERE owner=? AND (deadline<=? OR revoked=1 OR operator='') AND app IS NULL", params![user,now])?;
        let secret=token();
        if c.execute("INSERT OR IGNORE INTO agent_jobs(id,owner,caller,deadline,results,operator) VALUES(?,?,?,?,?,?)",
            params![g.draft_id,user,digest(secret.as_bytes()),g.deadline,g.allow_results,host(&h)?])?!=1 {
            return Err(Error::conflict("This draft already has a job."));
        }
        Ok(Json(json!({"id":g.draft_id,"token":format!("untl_job_{secret}"),"deadline":g.deadline})))
    }).await
}

impl Job {
    fn action(&self) -> &'static str {
        if self.app.is_some() { "stop" } else { "launch" }
    }
    fn receipt(&self, action: &str) -> Outcome<Option<Value>> {
        let raw = if action == "launch" {
            &self.launched
        } else {
            &self.stopped
        };
        Ok(raw.as_ref().map(|s| serde_json::from_str(s)).transpose()?)
    }
    fn proposal(&self, c: &Connection, h: &HeaderMap) -> Outcome<Value> {
        if self.operator != host(h)? {
            return Err(Error::conflict("Use the original operator address."));
        }
        let target = match &self.app {
            None => source(c, self.owner, &self.id)?,
            Some(app) => json!({"app":app}),
        };
        let mut proposal = json!({"job":self.id,"action":self.action(),"caller":self.caller,
            "operator":self.operator,"destination":self.app.as_deref().unwrap_or("anyone with the link"),
            "retentionDays":apps::retention::policy(c,self.owner)?,
            "deadline":self.deadline,"allowResults":self.results,"input":target});
        proposal["inputHash"] = json!(digest(proposal.to_string().as_bytes()));
        Ok(proposal)
    }
    fn view(&self) -> Outcome<Value> {
        Ok(
            json!({"id":self.id,"deadline":self.deadline,"allowResults":self.results,
            "revoked":self.revoked,"pending":self.pending,
            "launch":self.receipt("launch")?,"stop":self.receipt("stop")?}),
        )
    }
}

async fn plan(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |c, now| bearer(c, &h, now)?.view().map(Json))
        .await
}

async fn preview(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |c, now| {
        let j = bearer(c, &h, now)?;
        if j.app.is_some() {
            return Err(Error::missing());
        }
        Ok(Json(json!({"id":j.id,"preview":source(c,j.owner,&j.id)?})))
    })
    .await
}

async fn results(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |c, now| {
        let j = bearer(c, &h, now)?;
        if !j.results {
            return Err(Error::forbidden("Result access was not granted."));
        }
        let app = j.app.ok_or_else(Error::missing)?;
        let state: String = c
            .query_row(
                "SELECT state FROM custom_apps WHERE id=? AND owner=?",
                params![app, j.owner],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        Ok(Json(
            json!({"id":app,"state":serde_json::from_str::<Value>(&state)?}),
        ))
    })
    .await
}

async fn propose(
    State(db): State<Database>,
    h: HeaderMap,
    Path(action): Path<String>,
    Json(body): Json<Value>,
) -> Reply {
    db.transact(move |c, now| {
        let j = bearer(c, &h, now)?;
        if body != json!({}) || !matches!(action.as_str(), "launch" | "stop") {
            return Err(Error::bad("Choose launch or stop with no extra inputs."));
        }
        if let Some(receipt) = j.receipt(&action)? {
            return Ok(Json(receipt));
        }
        if j.action() != action {
            return Err(Error::conflict("Check the current job."));
        }
        let proposal = j.proposal(c, &h)?;
        let hash = proposal["inputHash"].as_str().ok_or_else(Error::internal)?;
        if j.pending.as_ref().is_some_and(|prior| prior != hash) {
            return Err(Error::conflict("The proposal changed."));
        }
        c.execute(
            "UPDATE agent_jobs SET pending=? WHERE id=?",
            params![hash, j.id],
        )?;
        Ok(Json(
            json!({"id":j.id,"awaitingOwner":action,"inputHash":hash}),
        ))
    })
    .await
}

async fn review(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Reply {
    db.transact(move |c, _| {
        let job = load(c, &id, Some(session(c, &h)?))?;
        let mut view = job.view()?;
        if job.pending.is_some() && !job.revoked {
            view["proposal"] = job.proposal(c, &h)?;
        }
        Ok(Json(view))
    })
    .await
}

#[derive(Deserialize)]
#[serde(tag = "decision", rename_all = "camelCase", deny_unknown_fields)]
enum Decision {
    Revoke,
    Approve {
        action: String,
        #[serde(rename = "inputHash")]
        input_hash: String,
    },
}

async fn decide(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(decision): Json<Decision>,
) -> Reply {
    db.transact(move|c,now|{
        let job=load(c,&id,Some(session(c,&h)?))?;
        let Decision::Approve{action,input_hash}=decision else {
            c.execute("UPDATE agent_jobs SET revoked=1,pending=NULL WHERE id=?",[&id])?;
            return Ok(Json(json!({"revoked":true})));
        };
        if job.revoked || now>=job.deadline {return Err(Error::gone());}
        let destination=host(&h)?;
        if matches!(action.as_str(),"launch"|"stop") && let Some(r)=job.receipt(&action)?
            && r["inputHash"]==input_hash && r["operator"]==destination {
            return Ok(Json(r));
        }
        if job.action()!=action || job.pending.as_ref()!=Some(&input_hash) {
            return Err(Error::conflict("Review the pending proposal before approving."));
        }
        let mut receipt=job.proposal(c,&h)?;
        if receipt["inputHash"]!=input_hash {return Err(Error::conflict("The approved input changed."));}
        let input=receipt.as_object_mut().ok_or_else(Error::internal)?.remove("input").ok_or_else(Error::internal)?;
        // Local apps only. The change, private grant, draft removal, retention
        // and receipt all roll back together on failure, including disk errors.
        let (app,version,sql)=if let Some(app)=&job.app {
            let version:i64=c.query_row(
                "UPDATE custom_apps SET closed=coalesce(closed,?1),access=NULL WHERE id=?2 AND owner=?3
                 AND NOT EXISTS(SELECT 1 FROM deployments WHERE id=?2) RETURNING version",
                params![now,app,job.owner],|r|r.get(0)
            ).optional()?.ok_or_else(Error::missing)?;
            (app.clone(),version,"UPDATE agent_jobs SET stopped=?1,pending=NULL WHERE id=?3 AND app=?2")
        } else {
            let title=input["title"].as_str().ok_or_else(Error::internal)?;
            let html=input["html"].as_str().ok_or_else(Error::internal)?;
            crate::generator::check(html)?;
            crate::model::label(title)?;
            if html.contains("untl-stock-v1") {return Err(Error::bad("Stock counts require assigned access."));}
            let app=token();
            let snapshot=json!({"data":{},"links":[],"reuse":{"selection":[]}});
            c.execute("INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access) VALUES(?,?,?,?,?,?,?,?)",
                params![app,job.owner,title.trim(),html,snapshot.to_string(),now,job.deadline,token()])?;
            apps::retention::capture(c,job.owner,&app)?;
            c.execute("DELETE FROM agent_drafts WHERE owner=? AND id=?",params![job.owner,job.id])?;
            (app,0,"UPDATE agent_jobs SET launched=?1,app=?2,pending=NULL WHERE id=?3")
        };
        receipt["id"]=json!(app);
        receipt["version"]=json!(version);
        receipt["provider"]=json!("untl");
        receipt["at"]=json!(now);
        if c.execute(sql,params![receipt.to_string(),app,job.id])?!=1 {return Err(Error::internal());}
        Ok(Json(receipt))
    }).await
}
