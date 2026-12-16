// Owner-only export of a finalized table. The remote commit is create-only
// because a spreadsheet editor can change a cell between two requests.
mod google;
mod tab;
use crate::{
    api::{Error, Outcome, owner},
    context,
    db::Database,
    model::token,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::get,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};
use tab::Tab;
type Reply = Outcome<Json<Value>>;
const REVISION: &str = "untl_version";

pub fn init(c: &Connection) -> Outcome<()> {
    c.execute_batch("CREATE TABLE IF NOT EXISTS sheet_reviews(
   id TEXT PRIMARY KEY,owner INTEGER NOT NULL REFERENCES owners(id),app TEXT NOT NULL REFERENCES custom_apps(id),
   digest TEXT NOT NULL, expires INTEGER NOT NULL, present INTEGER NOT NULL, UNIQUE(owner,app,digest));
   CREATE TABLE IF NOT EXISTS sheet_review_fingerprints(
   review TEXT PRIMARY KEY REFERENCES sheet_reviews(id) ON DELETE CASCADE, digest TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS sheet_receipts(
   owner INTEGER NOT NULL REFERENCES owners(id),app TEXT NOT NULL REFERENCES custom_apps(id),book TEXT NOT NULL,
   tab INTEGER NOT NULL, digest TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(owner,app,book,tab));")?;
    Ok(())
}
pub fn routes() -> Router<Database> {
    Router::new().route("/api/apps/{id}/sheets", get(options).post(export))
}
struct Archive {
    version: i64,
    tables: BTreeMap<Vec<String>, Vec<Value>>,
}
fn flat(v: &Value) -> bool {
    v.as_object()
        .is_some_and(|m| !m.is_empty() && m.values().all(|v| !v.is_array() && !v.is_object()))
}
fn collect(v: &Value, path: Vec<String>, tables: &mut BTreeMap<Vec<String>, Vec<Value>>) {
    if let Some(rows) = v.as_array() {
        if !rows.is_empty() && rows.len() <= 500 && rows.iter().all(flat) {
            tables.entry(path).or_default().extend_from_slice(rows)
        }
    } else if flat(v) {
        tables.entry(path).or_default().push(v.clone());
    } else if path.len() < 4
        && let Some(obj) = v.as_object()
    {
        for (name, child) in obj {
            if context::safe_name(name).is_ok() {
                let mut next = path.clone();
                next.push(name.clone());
                collect(child, next, tables);
            }
        }
    }
}
fn archive(c: &Connection, user: i64, id: &str) -> Outcome<Archive> {
    let (state,version,closed,assigned)=c.query_row(
    "SELECT state,version,closed IS NOT NULL,json_type(snapshot,'$.accessPlan') IS 'object' FROM custom_apps WHERE id=? AND owner=?",
    params![id,user],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,bool>(2)?,r.get::<_,bool>(3)?))
 ).optional()?.ok_or_else(Error::missing)?;
    if !closed {
        return Err(Error::conflict(
            "Close the app before reviewing a delivery.",
        ));
    }
    if crate::cloud::deployment(c, id)?.is_some_and(|(_, _, retired)| !retired) {
        return Err(Error::conflict(
            "Wait for final results to sync, then reopen the app.",
        ));
    }
    let state: Value = serde_json::from_str(&state)?;
    let mut tables = BTreeMap::new();
    if assigned {
        // Account IDs, join metadata, prior assignments and labels never form part of the result set.
        for slot in state["assignments"]
            .as_array()
            .ok_or_else(Error::internal)?
        {
            collect(&slot["state"], vec![], &mut tables);
        }
    } else {
        collect(&state, vec![], &mut tables);
    }
    tables.retain(|_, rows| {
        rows.len() <= 500
            && rows.iter().all(|v| {
                v.as_object()
                    .unwrap()
                    .keys()
                    .eq(rows[0].as_object().unwrap().keys())
            })
    });
    Ok(Archive { tables, version })
}
async fn options(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Reply {
    db.transact(move |c, _| {
        let user = owner(c, &h)?;
        let a = archive(c, user, &id)?;
        let tables = a
            .tables
            .iter()
            .map(|(path, rows)| {
                let columns = rows[0].as_object().unwrap().keys().collect::<Vec<_>>();
                json!({"path":path, "columns":columns, "count":rows.len()})
            })
            .collect::<Vec<_>>();
        let mut q = c.prepare(
            "SELECT receipt FROM sheet_receipts WHERE owner=? AND app=? ORDER BY rowid DESC",
        )?;
        let receipts = q
            .query_map(params![user, id], |r| r.get::<_, String>(0))?
            .map(|r| Ok(serde_json::from_str::<Value>(&r?)?))
            .collect::<Outcome<Vec<_>>>()?;
        Ok(Json(
            json!({"version":a.version,"tables":tables,"receipts":receipts}),
        ))
    })
    .await
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Selection {
    version: i64,
    path: Vec<String>,
    key: String,
    fields: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    selection: Selection,
    book: String,
    #[serde(default)]
    token: String,
    action: Action,
}
#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Draft,
    Preview,
    Approve { review: String, approved: bool },
}
fn digest(v: &Value) -> String {
    format!("{:x}", Sha256::digest(v.to_string().as_bytes()))
}
fn matrix(a: &Archive, id: &str, s: &Selection) -> Outcome<Tab> {
    if a.version != s.version {
        return Err(stale());
    }
    let rows = a.tables.get(&s.path).ok_or_else(Error::missing)?;
    let fields = context::field_list(s.fields.clone())?;
    if !fields.contains(&s.key)
        || fields
            .iter()
            .any(|f| f == REVISION || !rows[0].as_object().unwrap().contains_key(f))
    {
        return Err(Error::bad(
            "Choose a result key and the fields you want to send. untl_version is reserved.",
        ));
    }
    let mut matrix = vec![fields.clone()];
    matrix[0].push(REVISION.into());
    let mut seen = BTreeSet::new();
    for row in rows {
        let key = &row[&s.key];
        if !(key.as_str().is_some_and(|s| !s.trim().is_empty())
            || key
                .as_i64()
                .is_some_and(|n| n.unsigned_abs() <= 9_007_199_254_740_991))
            || !seen.insert(
                key.as_str()
                    .map(String::from)
                    .unwrap_or_else(|| key.to_string()),
            )
        {
            return Err(Error::bad(
                "Choose a key with a unique, nonblank text or integer value for every row.",
            ));
        }
        let mut values = vec![];
        for field in &fields {
            let value = &row[field];
            let text = match value {
                Value::String(v) => v.clone(),
                Value::Null => String::new(),
                v => v.to_string(),
            };
            if text.chars().count() > 30000 || text.contains('\0') {
                return Err(Error::bad(
                    "One cell is too large or contains an unsupported character.",
                ));
            }
            values.push(text);
        }
        values.push(a.version.to_string());
        matrix.push(values);
    }
    if serde_json::to_vec(&matrix)?.len() > 400_000 {
        return Err(Error::bad(
            "Choose fewer columns to keep the review under 400 KB.",
        ));
    }
    let fingerprint = digest(&json!(["untl.sheet.v1", id, s.path]));
    let number = i64::from_str_radix(&fingerprint[..7], 16).map_err(|_| Error::internal())? + 1;
    Ok(Tab {
        id: number,
        title: format!("Untl {}", &fingerprint[..16]),
        matrix,
    })
}
fn stale() -> Error {
    Error::conflict("This review changed or expired. Preview the results again.")
}
trait Gateway {
    async fn metadata(&self) -> Outcome<Value>;
    async fn read(&self, tab: &Tab) -> Outcome<Value>;
    async fn create(&self, tab: &Tab) -> Outcome<()>;
}
async fn reconcile(
    g: &impl Gateway,
    tab: &Tab,
    found: bool,
    previously_sent: bool,
) -> Outcome<&'static str> {
    if found {
        tab.check_cells(&g.read(tab).await?)?;
        return Ok("matched");
    }
    if previously_sent {
        return Err(tab::conflict());
    }
    // A failed reply can still mean Google committed the atomic create.
    // Re-read by stable identity and confirm every cell before recording success.
    let sent = g.create(tab).await;
    if let Err(e) = sent {
        if !tab.existing(&g.metadata().await?)? {
            return Err(e);
        }
        tab.check_cells(&g.read(tab).await?)?;
        return Ok("matched");
    }
    tab.check_cells(&g.read(tab).await?)?;
    Ok("created")
}
async fn export(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<Request>,
) -> Reply {
    if matches!(req.action, Action::Draft) {
        return db
            .transact(move |c, _| {
                let tab = matrix(&archive(c, owner(c, &h)?, &id)?, &id, &req.selection)?;
                Ok(Json(
                    json!({"title":tab.title,"sheetId":tab.id,"rows":tab.matrix}),
                ))
            })
            .await;
    }
    let mut req = req;
    let token = std::mem::take(&mut req.token);
    let google = google::Google::new(&req.book, &token)?;
    tokio::time::timeout(Duration::from_secs(23), deliver(&db, h, id, req, &google))
        .await
        .map_err(|_| google::uncertain())?
}
async fn deliver(db: &Database, h: HeaderMap, id: String, req: Request, g: &impl Gateway) -> Reply {
    let app = id.clone();
    let sheet = req.book;
    let auth = h.clone();
    let destination = sheet.clone();
    let s = req.selection;
    let version = s.version;
    let key = s.key.clone();
    let (user, tab, receipt) = db
        .transact(move |c, _| {
            let user = owner(c, &auth)?;
            let tab = matrix(&archive(c, user, &app)?, &app, &s)?;
            let prior=c.query_row(
            "SELECT digest FROM sheet_receipts WHERE owner=? AND app=? AND book=? AND tab=?",
            params![user,app,destination,tab.id],|r|r.get::<_,String>(0)
        ).optional()?;
            Ok((user, tab, prior))
        })
        .await?;
    let mut view = json!({"title":tab.title,"sheetId":tab.id,"rows":tab.matrix,"book":sheet});
    let metadata = g.metadata().await?;
    if metadata["spreadsheetId"] != sheet {
        return Err(stale());
    }
    let name = metadata["properties"]["title"]
        .as_str()
        .ok_or_else(Error::internal)?
        .to_owned();
    let found = tab.existing(&metadata)?;
    let hash = digest(&json!([id, sheet, tab.id, key, tab.matrix]));
    if receipt
        .as_ref()
        .is_some_and(|value| !found || value != &hash)
    {
        return Err(tab::conflict());
    }
    let signature = digest(&json!([hash, name]));
    match req.action {
        Action::Draft => unreachable!(),
        Action::Preview => {
            if found {
                tab.check_cells(&g.read(&tab).await?)?;
            }
            view["name"] = json!(name);
            view["fingerprint"] = json!(hash);
            view["existing"] = json!(found);
            db.transact(move |c, now| {
                if owner(c, &h)? != user {
                    return Err(Error::signed_out());
                }
                c.execute("DELETE FROM sheet_reviews WHERE expires<=?", [now])?;
                let rid = token();
                c.execute(
                    "INSERT OR REPLACE INTO sheet_reviews VALUES(?,?,?,?,?,?)",
                    params![rid, user, id, signature, now + 600000, found],
                )?;
                c.execute(
                    "INSERT INTO sheet_review_fingerprints(review,digest) VALUES(?,?)",
                    params![rid, hash],
                )?;
                view["review"] = json!(rid);
                Ok(Json(view))
            })
            .await
        }
        Action::Approve { review, approved } => {
            if !approved {
                return Err(stale());
            }
            let app = id.clone();
            db.transact(move |c, now| {
                if owner(c, &h)? != user {
                    return Err(Error::signed_out());
                }
                let present = c
                    .query_row(
                        "SELECT present FROM sheet_reviews
                     WHERE id=? AND owner=? AND app=? AND digest=? AND expires>?",
                        params![review, user, app, signature, now],
                        |r| r.get::<_, bool>(0),
                    )
                    .optional()?
                    .ok_or_else(stale)?;
                if present && !found {
                    return Err(tab::conflict());
                }
                Ok(())
            })
            .await?;
            let outcome = reconcile(g, &tab, found, receipt.is_some()).await?;
            db.transact(move |c, now| {
                let receipt=json!({
                    "book":sheet,"sheetId":tab.id,"title":tab.title,"name":name,
                    "at":now,"version":version,"count":tab.matrix.len()-1,
                    "outcome":outcome,"fields":tab.matrix[0],"key":key,"digest":hash
                });
                c.execute(
                    "INSERT OR IGNORE INTO sheet_receipts VALUES(?,?,?,?,?,?)",
                    params![user,id,sheet,tab.id,hash,receipt.to_string()]
                )?;
                let recorded:String=c.query_row(
                    "SELECT receipt FROM sheet_receipts WHERE owner=? AND app=? AND book=? AND tab=?",
                    params![user,id,sheet,tab.id],|r|r.get(0)
                )?;
                let saved:Value=serde_json::from_str(&recorded)?;
                if saved["digest"]!=hash{return Err(tab::conflict())}
                crate::standins::sheet_verified(c,user,&hash,now)?;
                Ok(Json(json!({"receipt":saved,"outcome":outcome})))
            }).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    struct Book {
        grid: RefCell<Option<Value>>,
        writes: Cell<usize>,
    }
    impl Gateway for Book {
        async fn metadata(&self) -> Outcome<Value> {
            let mut result = json!({"spreadsheetId":"test","properties":{"title":"Team"},"sheets":[{"properties":{"title":"Source"}}]});
            if let Some(ref stored) = *self.grid.borrow() {
                result["sheets"]
                    .as_array_mut()
                    .unwrap()
                    .push(stored["sheets"][0].clone());
            }
            Ok(result)
        }
        async fn read(&self, _: &Tab) -> Outcome<Value> {
            self.grid.borrow().clone().ok_or_else(Error::missing)
        }
        async fn create(&self, tab: &Tab) -> Outcome<()> {
            self.writes.set(self.writes.get() + 1);
            assert!(self.grid.borrow().is_none());
            let req = tab.batch();
            let body = &req["requests"][1]["updateCells"];
            assert_eq!(body["start"]["sheetId"], tab.id);
            assert_eq!(
                body["rows"][1]["values"][1]["userEnteredValue"],
                json!({"stringValue":"=literal"})
            );
            self.grid.replace(Some(json!({"sheets":[{"properties":req["requests"][0]["addSheet"]["properties"],"data":[{"rowData":body["rows"]}]}]})));
            // The remote write won, but its response was lost.
            Err(google::uncertain())
        }
    }

    #[tokio::test]
    async fn reviewed_sheet_reconciles_a_lost_reply_and_refuses_changed_cells() {
        let dir = std::path::PathBuf::from("target").join(token());
        let db = Database::open(dir.join("sheets.db")).unwrap();
        let session = token();
        let hash = Sha256::digest(session.as_bytes()).to_vec();
        db.transact(move|c,now|{
            c.execute("INSERT INTO owners(id,email,name,hash) VALUES(1,'test@example.invalid','Test','fixture')",[])?;
            c.execute("INSERT INTO sessions(digest,owner,expires) VALUES(?,1,?)",params![hash,now+60000])?;
            let state=json!({"assignments":[{"member":"private","state":{"decisions":[{"id":"01","answer":"=literal","private":"hidden"}]}},{"state":{"decisions":[{"id":"02","answer":"yes","private":"hidden"}]}}],"history":[{"state":{"decisions":[{"id":"03","answer":"old"}]}}]});
            c.execute("INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,closed,version,state) VALUES('run',1,'Review','',?,1,2,2,7,?)",params![json!({"accessPlan":{}}).to_string(),state.to_string()])?;
            Ok(())
        }).await.unwrap();
        let mut h = HeaderMap::new();
        h.insert("cookie", format!("untl_session={session}").parse().unwrap());
        let g = Book {
            grid: RefCell::new(None),
            writes: Cell::new(0),
        };
        let ask = |action: Value| {
            serde_json::from_value::<Request>(json!({"action":action,"book":"test","selection":{"version":7,"path":["decisions"],"fields":["id","answer"],"key":"id"}})).unwrap()
        };
        let preview = || ask(json!({"mode":"preview"}));
        assert!(
            deliver(&db, HeaderMap::new(), "run".into(), preview(), &g)
                .await
                .is_err()
        );
        let plan = deliver(&db, h.clone(), "run".into(), preview(), &g)
            .await
            .unwrap()
            .0;
        assert_eq!(
            plan["rows"],
            json!([
                ["id", "answer", "untl_version"],
                ["01", "=literal", "7"],
                ["02", "yes", "7"]
            ])
        );
        let approve = || ask(json!({"mode":"approve","review":plan["review"],"approved":true}));
        let mut changed = approve();
        changed.selection.fields.push("private".into());
        assert!(
            deliver(&db, h.clone(), "run".into(), changed, &g)
                .await
                .is_err()
        );
        assert_eq!(g.writes.get(), 0);
        for _ in 0..2 {
            let reply = deliver(&db, h.clone(), "run".into(), approve(), &g)
                .await
                .unwrap()
                .0;
            assert_eq!(reply["outcome"], "matched");
        }
        let sheet = g.grid.borrow().clone().unwrap();
        for edit in [
            json!({"formulaValue":"=literal"}),
            json!({"stringValue":"new value"}),
            Value::Null,
        ] {
            let mut copy = sheet.clone();
            copy["sheets"][0]["data"][0]["rowData"][1]["values"][1]["userEnteredValue"] = edit;
            g.grid.replace(Some(copy));
            assert!(
                deliver(&db, h.clone(), "run".into(), approve(), &g)
                    .await
                    .is_err()
            );
        }
        let mut truncated = sheet;
        truncated["sheets"][0]["data"][0]["rowData"]
            .as_array_mut()
            .unwrap()
            .pop();
        g.grid.replace(Some(truncated));
        assert!(
            deliver(&db, h.clone(), "run".into(), preview(), &g)
                .await
                .is_err()
        );
        g.grid.replace(None);
        assert!(deliver(&db, h, "run".into(), approve(), &g).await.is_err());
        assert_eq!(g.writes.get(), 1);
        db.transact(|c, _| {
            assert_eq!(
                c.query_row("SELECT count(*) FROM sheet_receipts", [], |r| r
                    .get::<_, i64>(0))?,
                1
            );
            Ok(())
        })
        .await
        .unwrap();
        drop(db);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
