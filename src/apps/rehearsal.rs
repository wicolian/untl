// A rehearsal is a private Lambda call, never a deploy. A checked launch must
// match the same code, audience, end time, projected rows and linked fields.
use super::*;
use sha2::{Digest, Sha256};

pub(super) fn init(c: &Connection) -> Outcome<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS launch_checks(
   id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
   binding TEXT NOT NULL, position INTEGER NOT NULL, expires INTEGER NOT NULL, proof TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS launch_checks_expiry ON launch_checks(expires);",
    )?;
    Ok(())
}
pub(super) fn routes() -> Router<Database> {
    Router::new().route("/api/apps/rehearse", post(rehearse))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    app: Launch,
    index: usize,
    inputs: Vec<Value>,
    #[serde(default)]
    expected: Option<Vec<Step>>,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Step {
    schema: String,
    hash: String,
}

fn hash(v: &Value) -> String {
    format!("{:x}", Sha256::digest(v.to_string().as_bytes()))
}

pub(super) struct Prepared {
    pub app: Value,
    pub versions: Vec<(String, i64)>,
    binding: String,
}
impl Prepared {
    fn count(&self) -> usize {
        self.app["assignments"].as_array().map_or(1, Vec::len)
    }
    fn subject(&self, index: usize) -> Outcome<Value> {
        if index >= self.count() {
            return Err(Error::bad("Choose an assigned participant."));
        }
        let row = if self.app["assignments"].is_array() {
            &self.app["assignments"][index]
        } else {
            &self.app
        };
        Ok(json!({"data":row["data"],"links":row["links"]}))
    }
    pub fn approve(&self, c: &Connection, user: i64, now: i64, ids: &[String]) -> Outcome<Value> {
        if ids.len() != self.count() {
            return Err(stale());
        }
        let mut q=c.prepare("SELECT proof FROM launch_checks WHERE id=? AND owner=? AND binding=? AND position=? AND expires>?")?;
        let mut proofs = vec![];
        for (i, id) in ids.iter().enumerate() {
            let proof = q
                .query_row(params![id, user, self.binding, i as i64, now], |r| {
                    r.get::<_, String>(0)
                })
                .optional()?
                .ok_or_else(stale)?;
            proofs.push(serde_json::from_str::<Value>(&proof)?);
        }
        Ok(json!({"revision":self.binding,"approvedAt":now,"checks":proofs}))
    }
}
fn stale() -> Error {
    Error::conflict(
        "The rehearsal expired or the app, data or access changed. Test each view again.",
    )
}
pub(super) fn prepare(c: &Connection, user: i64, now: i64, input: &Launch) -> Outcome<Prepared> {
    if let Some(days) = input.retention_days
        && days != retention::policy(c, user)?
    {
        return Err(Error::conflict(
            "The workspace retention period changed. Reload and review it before launching.",
        ));
    }
    label(&input.title)?;
    generator::check(&input.html)?;
    if input.server.len() > 32_000 {
        return Err(Error::bad("Keep the action under 32 KB."));
    }
    if input.custom_domain && input.embed_origin.is_none() {
        return Err(Error::bad("Enter the custom address to review."));
    }
    if input.embed_origin.is_some() && input.access_plan.is_none() {
        return Err(Error::bad("Assign recipients before enabling embeds."));
    }
    if input.deadline <= now || input.deadline > now + 365 * 86_400_000 {
        return Err(Error::bad("Choose an end time within the next year."));
    }
    let parsed_steps = crate::steps::parse_optional(input.steps.as_ref())?;
    let ai_limit = crate::steps::parse_ai_limit(input.ai_limit)?;
    if !parsed_steps.is_empty()
        && (input.access_plan.is_some()
            || input.checks.is_some()
            || input.embed_origin.is_some()
            || input.custom_domain)
    {
        return Err(Error::bad("AI steps are only available for link apps."));
    }
    let versions = crate::products::versions(c, user, &input.selection)?;
    if let Some(expected) = &input.product_versions
        && *expected != versions.iter().cloned().collect()
    {
        return Err(Error::conflict(
            "A product view changed. Refresh the attached data and review the new preview before launching.",
        ));
    }
    let hosted = crate::cloud::origin().is_some();
    let parsed_assistant = crate::assist::parse_assistant(input.assistant.as_ref())?;
    let parsed_embed = crate::assist::parse_embed(input.embed.as_ref(), hosted)?;
    if (parsed_assistant.is_some() || parsed_embed.is_some())
        && (input.access_plan.is_some()
            || input.checks.is_some()
            || input.embed_origin.is_some()
            || input.custom_domain)
    {
        return Err(Error::bad(
            "The assistant and embed sites are only available for link apps.",
        ));
    }
    let mut app = json!({"title":input.title.trim(),"html":input.html,"server":input.server,"deadline":input.deadline,"state":{},"version":0,"data":{},"links":[]});
    if !parsed_steps.is_empty() {
        app["steps"] = crate::steps::steps_to_value(&parsed_steps);
        app["aiLimit"] = json!(ai_limit);
    }
    if let Some(assistant) = &parsed_assistant {
        app["assistant"] = assistant.to_value();
    }
    if let Some(origins) = &parsed_embed {
        app["embed"] = json!({"origins": origins});
    }
    if let Some(plan) = &input.access_plan {
        let slots = crate::scope::project(c, user, &input.selection, plan, now, input.deadline)?;
        app["assignments"] = slots;
        if let Some(origin) = &input.embed_origin {
            app["embedOrigin"] = json!(origin);
            if input.custom_domain {
                app["customDomain"] = json!(true);
            }
        }
    } else {
        let mut snap = context::project(c, user, &input.selection)?;
        if snap.to_string().len() > 5_000_000 {
            return Err(Error::bad("Reduce the selected data to under 5 MB."));
        }
        app["data"] = snap["data"].take();
        app["links"] = snap["links"].take();
    }
    // Random deployment and slot IDs are transport values, not approval inputs.
    let mut stable = app.clone();
    if let Some(slots) = stable["assignments"].as_array_mut() {
        for slot in slots {
            slot.as_object_mut()
                .ok_or_else(Error::internal)?
                .remove("id");
        }
    }
    let fields = input
        .selection
        .iter()
        .map(|s| json!([s.id, s.fields]))
        .collect::<Vec<_>>();
    let binding = hash(&json!([
        stable,
        fields,
        input.access_plan,
        versions,
        retention::policy(c, user)?
    ]));
    app["id"] = json!(token());
    app["token"] = json!(token());
    app["createdAt"] = json!(now);
    Ok(Prepared {
        app,
        versions,
        binding,
    })
}

async fn rehearse(State(db): State<Database>, h: HeaderMap, Json(req): Json<Request>) -> Reply {
    if crate::cloud::origin().is_none() {
        return Err(Error::bad("Private testing needs the cloud runtime."));
    }
    if req.app.checks.is_some()
        || req.inputs.len() > 3
        || req
            .inputs
            .iter()
            .any(|v| !v.is_object() || v.to_string().len() >= 32_000)
        || req.expected.as_ref().is_some_and(|steps| {
            steps.len() != req.inputs.len()
                || steps
                    .iter()
                    .any(|s| s.hash.len() != 64 || s.schema.len() != 64)
        })
    {
        return Err(Error::bad(
            "Use up to three test inputs, each a JSON object under 32 KB.",
        ));
    }
    let auth = h.clone();
    let (user, prepared) = db
        .transact(move |c, now| {
            let user = owner(c, &auth)?;
            Ok((user, prepare(c, user, now, &req.app)?))
        })
        .await?;
    let projection = prepared.subject(req.index)?;
    if prepared.app.to_string().len() > 345000 {
        return Err(Error::bad(
            "Use less than 345 KB for the app, action and data combined.",
        ));
    }
    let executable = prepared.app["server"] != "";
    let expires = prepared.app["assignments"][req.index]["deadline"]
        .as_i64()
        .or_else(|| prepared.app["deadline"].as_i64())
        .ok_or_else(Error::internal)?;
    let request = json!({"op":"rehearse","index":req.index,"app":prepared.app,"inputs":req.inputs,"expected":req.expected});
    let reply = crate::cloud::invoke("untl-runtime-v1", request).await?;
    if reply["ok"] != true {
        return Err(match reply["status"].as_u64() {
            Some(409) => Error::conflict(
                "The output or its structure changed. Review the difference before accepting a new baseline.",
            ),
            Some(410) => Error::gone(),
            Some(422) if reply["error"] == "The app reported failed verification." => {
                Error::conflict("The app declined this input. Check the values and try again.")
            }
            Some(422) => Error::invalid_action(),
            _ => Error::bad(
                "The runtime could not test this view. Check the app settings and try again.",
            ),
        });
    }
    let mut result = reply["result"].clone();
    let steps: Vec<Step> = serde_json::from_value(result["steps"].clone())?;
    if steps.len() != req.inputs.len() || !result["state"].is_object() {
        return Err(Error::internal());
    }
    result["projection"] = projection;
    result["revision"] = json!(prepared.binding);
    db.transact(move |c, now| {
        if owner(c, &h)? != user {
            return Err(Error::signed_out());
        }
        if expires <= now {
            return Err(Error::gone());
        }
        c.execute("DELETE FROM launch_checks WHERE expires<=?", [now])?;
        if !executable || (!steps.is_empty() && req.expected.is_some()) {
            let id = token();
            let evidence = json!({
                "at": now, "inputs": hash(&json!(req.inputs)), "steps": steps,
                "compared": req.expected.is_some()
            });
            let until = expires.min(now + 900_000);
            c.execute(
                "INSERT INTO launch_checks VALUES(?,?,?,?,?,?)",
                params![
                    id,
                    user,
                    prepared.binding,
                    req.index as i64,
                    until,
                    evidence.to_string()
                ],
            )?;
            result["check"] = json!(id);
            result["expiresAt"] = json!(until);
        }
        Ok(Json(result))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rehearsal_follows_the_exact_projection_revision_and_expires() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1),(2);",
        )
        .unwrap();
        super::super::init(&c).unwrap();
        let data=context::add(&c,1,json!({"name":"jobs","provider":"json","fields":["id","name","notes"],"key":"id","rows":[{"id":"A","name":"First","notes":"private"},{"id":"B","name":"Second","notes":"private"}]}),1).unwrap();
        let mut input:Launch=serde_json::from_value(json!({"title":"Review","html":"<html>Review</html>","deadline":40000,
    "server":"function handle(i,s){return {state:s,output:{ok:true}}}",
    "selection":[{"id":data["id"],"fields":["id","name","notes"]}],
    "accessPlan":{"sourceId":data["id"],"assignments":[
       {"label":"One","member":"a".repeat(64),"rows":["A"],"fields":["name"],"deadline":30000},
       {"label":"Two","member":"b".repeat(64),"rows":["B"],"fields":["id"],"deadline":35000}]}
  })).unwrap();
        let a = prepare(&c, 1, 100, &input).unwrap();
        assert_eq!(
            a.subject(0).unwrap()["data"],
            json!({"jobs":[{"name":"First"}]})
        );
        assert_eq!(a.subject(1).unwrap()["data"], json!({"jobs":[{"id":"B"}]}));
        assert!(a.subject(2).is_err());
        for i in 0..2 {
            c.execute(
                "INSERT INTO launch_checks VALUES(?,1,?,?,500,'{}')",
                params![i.to_string(), a.binding, i],
            )
            .unwrap();
        }
        let ids = vec!["0".to_string(), "1".to_string()];
        let again = prepare(&c, 1, 200, &input).unwrap();
        assert_ne!(a.app["id"], again.app["id"]);
        assert!(again.approve(&c, 1, 200, &ids).is_ok());
        assert!(again.approve(&c, 1, 500, &ids).is_err());
        assert!(again.approve(&c, 2, 200, &ids).is_err());
        assert!(again.approve(&c, 1, 200, &ids[..1]).is_err());
        assert!(
            again
                .approve(&c, 1, 200, &[ids[0].clone(), ids[0].clone()])
                .is_err()
        );
        let original = input.server.clone();
        input.server.push(' ');
        assert!(
            prepare(&c, 1, 200, &input)
                .unwrap()
                .approve(&c, 1, 200, &ids)
                .is_err()
        );
        input.server = original;
        input.access_plan.as_mut().unwrap()["assignments"][0]["fields"] = json!(["name", "notes"]);
        assert!(
            prepare(&c, 1, 200, &input)
                .unwrap()
                .approve(&c, 1, 200, &ids)
                .is_err()
        );
    }
}
