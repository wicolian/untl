//! Freeze a separate, forward-only subset of the organizer's snapshot for each recipient.
use crate::{
    api::{Error, Outcome},
    context::{self, Selection},
    model::token,
};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Plan {
    source_id: String,
    assignments: Vec<Assignment>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Assignment {
    member: String,
    label: String,
    deadline: i64,
    rows: Vec<String>,
    fields: Vec<String>,
}

// Match String(value) in the browser, preserving whitespace in nonblank strings.
// Primary keys must also round-trip exactly through the assignment picker.
fn key(value: &Value, primary: bool) -> Option<String> {
    match value {
        Value::String(s) if !s.trim().is_empty() && (!primary || s.chars().count() <= 256) => {
            Some(s.clone())
        }
        Value::Bool(b) if !primary => Some(b.to_string()),
        Value::Number(n) => {
            let number = n.as_f64()?;
            if primary && (number.fract() != 0.0 || number.abs() > 9_007_199_254_740_991.0) {
                return None;
            }
            Some(if number == 0.0 {
                "0".into()
            } else if number.abs() >= 1e21 {
                format!("{number:e}").replace('e', "e+")
            } else if number.abs() < 1e-6 {
                format!("{number:e}")
            } else {
                number.to_string()
            })
        }
        _ => None,
    }
}

struct Dataset<'a> {
    name: &'a str,
    rows: &'a [Value],
    by_key: HashMap<String, usize>,
    outgoing: Vec<Edge<'a>>,
}

struct Edge<'a> {
    field: &'a str,
    target: usize,
    link: usize,
}

fn index<'a>(
    description: &'a Value,
    snapshot: &'a Value,
    root: usize,
) -> Outcome<Vec<Dataset<'a>>> {
    // describe preserves selection order and only reports a key if it was selected.
    let metadata = description["datasets"]
        .as_array()
        .ok_or_else(Error::internal)?;
    let mut sets = Vec::new();
    for (i, meta) in metadata.iter().enumerate() {
        let name = meta["name"].as_str().ok_or_else(Error::internal)?;
        let rows = snapshot["data"][name]
            .as_array()
            .ok_or_else(Error::internal)?;
        let mut by_key = HashMap::new();
        if let Some(field) = meta["key"].as_str() {
            for (row, record) in rows.iter().enumerate() {
                let id = key(&record[field], i == root)
                    .ok_or_else(|| Error::bad("Use nonblank text up to 256 characters or safe integers as assignment keys."))?;
                if by_key.insert(id, row).is_some() {
                    return Err(Error::bad(
                        "Use unique keys that stay distinct when converted to text.",
                    ));
                }
            }
        } else if i == root {
            return Err(Error::bad(
                "Select the unique key of the dataset you want to assign.",
            ));
        }
        sets.push(Dataset {
            name,
            rows,
            by_key,
            outgoing: vec![],
        });
    }
    let position = |name: &Value| {
        metadata
            .iter()
            .position(|m| &m["name"] == name)
            .ok_or_else(Error::internal)
    };
    for (link, edge) in snapshot["links"]
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .enumerate()
    {
        let source = position(&edge["from"])?;
        let target = position(&edge["to"])?;
        // A refreshed product may no longer have the key used by an earlier relationship.
        if target != root && metadata[target]["key"] == edge["toField"] {
            sets[source].outgoing.push(Edge {
                field: edge["fromField"].as_str().ok_or_else(Error::internal)?,
                target,
                link,
            });
        }
    }
    Ok(sets)
}

pub fn project(
    c: &Connection,
    user: i64,
    selection: &[Selection],
    plan: &Value,
    now: i64,
    deadline: i64,
) -> Outcome<Value> {
    // Check the list bound before allocating the typed assignments. Serde can
    // also decode structs from positional arrays, but this protocol uses objects.
    if !plan["assignments"]
        .as_array()
        .is_some_and(|items| (1..=20).contains(&items.len()) && items.iter().all(Value::is_object))
    {
        return Err(Error::bad("Assign work to between 1 and 20 people."));
    }
    let plan = Plan::deserialize(plan)
        .map_err(|_| Error::bad("Check each assignment and its end time."))?;
    let root = selection
        .iter()
        .position(|s| s.id == plan.source_id)
        .ok_or_else(|| Error::bad("Choose a dataset from the selected data."))?;
    let description = context::describe(c, user, selection)?;
    let snapshot = context::project(c, user, selection)?;
    let sets = index(&description, &snapshot, root)?;

    let mut members = HashSet::new();
    let mut labels = HashSet::new();
    let mut assigned = HashSet::new();
    let mut result = vec![];
    for person in &plan.assignments {
        let label = person.label.trim();
        if label.is_empty()
            || label.chars().count() > 80
            || label.chars().any(char::is_control)
            || !labels.insert(label.to_ascii_lowercase())
        {
            return Err(Error::bad(
                "Give each person a distinct name of up to 80 characters.",
            ));
        }
        if person.member.len() != 64
            || !person
                .member
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            || !members.insert(&person.member)
        {
            return Err(Error::bad(
                "Choose a valid, distinct account for each person.",
            ));
        }
        if person.deadline <= now || person.deadline > deadline {
            return Err(Error::bad(
                "Choose a future end time no later than the app's end time.",
            ));
        }
        let fields: HashSet<_> = person.fields.iter().map(String::as_str).collect();
        if fields.is_empty()
            || fields.len() != person.fields.len()
            || person
                .fields
                .iter()
                .any(|f| !selection[root].fields.contains(f))
        {
            return Err(Error::bad(
                "Choose one or more selected fields for each person, each only once.",
            ));
        }
        if person.rows.is_empty() {
            return Err(Error::bad("Choose at least one record for each person."));
        }

        let mut visible = vec![BTreeSet::new(); sets.len()];
        let mut links = BTreeSet::new();
        let mut queue = VecDeque::new();
        for id in &person.rows {
            let row = *sets[root]
                .by_key
                .get(id)
                .ok_or_else(|| Error::bad("A chosen record is missing. Review the assignments."))?;
            if !assigned.insert(row) {
                return Err(Error::bad("Assign each record only once."));
            }
            visible[root].insert(row);
            queue.push_back((root, row));
        }

        // Visit each row once, even when several paths converge or form a cycle.
        while let Some((source, row)) = queue.pop_front() {
            for edge in &sets[source].outgoing {
                if source == root && !fields.contains(edge.field) {
                    continue;
                }
                let Some(id) = key(&sets[source].rows[row][edge.field], false) else {
                    continue;
                };
                let Some(&matched) = sets[edge.target].by_key.get(&id) else {
                    continue;
                };
                links.insert(edge.link);
                if visible[edge.target].insert(matched) {
                    queue.push_back((edge.target, matched));
                }
            }
        }

        // Keep the original row and relationship order. The key can be used to
        // select records without being present in the recipient's snapshot.
        let mut data = Map::new();
        for (i, rows) in visible.into_iter().enumerate() {
            if rows.is_empty() {
                continue;
            }
            let records = rows
                .into_iter()
                .map(|r| {
                    let row = &sets[i].rows[r];
                    if i == root {
                        Value::Object(
                            person
                                .fields
                                .iter()
                                .map(|f| (f.clone(), row[f].clone()))
                                .collect(),
                        )
                    } else {
                        row.clone()
                    }
                })
                .collect();
            data.insert(sets[i].name.into(), Value::Array(records));
        }
        let links: Vec<_> = links.into_iter().map(|i| &snapshot["links"][i]).collect();
        result.push(
            json!({"id": token(), "member": person.member, "label": label,
            "deadline": person.deadline, "data": data, "links": links}),
        );
    }
    Ok(Value::Array(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn add(c: &Connection, name: &str, fields: &[&str], rows: Value) -> Selection {
        let set = context::add(
            c,
            1,
            json!({
                "name": name, "provider": "json", "key": "id", "fields": fields, "rows": rows,
            }),
            0,
        )
        .unwrap();
        Selection {
            id: set["id"].as_str().unwrap().into(),
            fields: fields.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn fixture() -> (Connection, Selection, Value) {
        let c = Connection::open_in_memory().unwrap();
        context::init(&c).unwrap();
        let mut work = add(
            &c,
            "work",
            &["id", "task", "team", "cost"],
            json!([
                {"id": 1, "task": "first", "team": "7", "cost": 20},
                {"id": " 2 ", "task": "second", "team": "8"},
                {"id": 3, "task": "unassigned", "team": "8"}
            ]),
        );
        work.fields.pop();
        let plan = json!({"sourceId": work.id, "assignments": [
            {"member": "a".repeat(64), "label": " Ana ", "deadline": 15, "rows": ["1"], "fields": ["task","team"]},
            {"member": "b".repeat(64), "label": "Ben", "deadline": 20, "rows": [" 2 "], "fields": ["task"]}
        ]});
        (c, work, plan)
    }

    #[test]
    fn each_recipient_gets_only_reachable_rows_and_visible_relationships() {
        let (c, work, plan) = fixture();
        let teams = add(
            &c,
            "teams",
            &["id", "area", "other"],
            json!([
                {"id": 7, "area": "A", "other": 3},
                {"id": 8, "area": "B", "other": 1},
                {"id": 9, "area": "A", "other": null}
            ]),
        );
        let areas = add(
            &c,
            "areas",
            &["id", "lead"],
            json!([
                {"id": "A", "lead": 9}, {"id": "B", "lead": 8}
            ]),
        );
        let notes = add(
            &c,
            "notes",
            &["id", "team"],
            json!([{"id": "private", "team": 7}]),
        );
        for (from, field, to) in [
            (&work, "team", &teams),
            (&teams, "area", &areas),
            (&areas, "lead", &teams),
            (&teams, "other", &work),
            (&notes, "team", &teams),
        ] {
            context::link(
                &c,
                1,
                json!({
                    "fromId": from.id, "fromField": field, "toId": to.id, "toField": "id"
                }),
            )
            .unwrap();
        }
        let selection = [teams, work, areas, notes];
        assert!(project(&c, 2, &selection, &plan, 10, 20).is_err());
        let result = project(&c, 1, &selection, &plan, 10, 20).unwrap();
        assert_eq!(result.as_array().unwrap().len(), 2);
        assert_ne!(result[0]["id"], result[1]["id"]);
        assert_eq!(result[0]["member"], "a".repeat(64));
        assert_eq!(result[0]["label"], "Ana");
        assert_eq!(result[0]["deadline"], 15);
        assert_eq!(
            result[0]["data"],
            json!({
                "work": [{"task": "first", "team": "7"}],
                "teams": [{"id": 7, "area": "A", "other": 3}, {"id": 9, "area": "A", "other": null}],
                "areas": [{"id": "A", "lead": 9}]
            })
        );
        assert_eq!(
            result[0]["links"],
            json!([
                {"from": "work", "fromField": "team", "to": "teams", "toField": "id", "label": ""},
                {"from": "teams", "fromField": "area", "to": "areas", "toField": "id", "label": ""},
                {"from": "areas", "fromField": "lead", "to": "teams", "toField": "id", "label": ""}
            ])
        );
        assert_eq!(result[1]["data"], json!({"work": [{"task": "second"}]}));
        assert_eq!(result[1]["links"], json!([]));
    }

    #[test]
    fn invalid_assignments_reject_the_whole_plan() {
        let (c, work, plan) = fixture();
        let run = |p: &Value| project(&c, 1, std::slice::from_ref(&work), p, 10, 20);
        assert!(run(&plan).is_ok());
        for patch in [
            json!({"rows": ["1"]}),
            json!({"rows": [" 2 ", " 2 "]}),
            json!({"rows": []}),
            json!({"rows": ["2"]}),
            json!({"fields": []}),
            json!({"fields": ["cost"]}),
            json!({"fields": ["task", "task"]}),
            json!({"label": "aNA "}),
            json!({"label": " "}),
            json!({"label": "x".repeat(81)}),
            json!({"member": "a".repeat(64)}),
            json!({"member": "C".repeat(64)}),
            json!({"member": "c".repeat(63)}),
            json!({"member": "g".repeat(64)}),
            json!({"deadline": 10}),
            json!({"deadline": 21}),
        ] {
            let mut bad = plan.clone();
            bad["assignments"][1]
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert!(run(&bad).is_err(), "accepted {patch}");
        }
        let mut bad = plan.clone();
        bad["sourceId"] = json!("other");
        assert!(run(&bad).is_err());
        bad = plan.clone();
        bad["assignments"] = json!([]);
        assert!(run(&bad).is_err());
        let mut no_key = work;
        no_key.fields.remove(0);
        assert!(project(&c, 1, &[no_key], &plan, 10, 20).is_err());
    }

    #[test]
    fn twenty_distinct_recipients_are_allowed_but_a_twenty_first_is_refused() {
        let c = Connection::open_in_memory().unwrap();
        context::init(&c).unwrap();
        let rows: Vec<_> = (1..=21).map(|id| json!({"id": id})).collect();
        let set = add(&c, "queue", &["id"], Value::Array(rows));
        let people: Vec<_> = (1..=21)
            .map(|n| {
                json!({
                    "member": format!("{n:064x}"), "label": format!("Person {n}"),
                    "deadline": 20, "rows": [n.to_string()], "fields": ["id"]
                })
            })
            .collect();
        let mut plan = json!({"sourceId": set.id, "assignments": people});
        let selection = [set];
        assert!(project(&c, 1, &selection, &plan, 10, 20).is_err());
        plan["assignments"].as_array_mut().unwrap().pop();
        assert_eq!(
            project(&c, 1, &selection, &plan, 10, 20)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            20
        );
    }

    #[test]
    fn assignment_keys_must_be_unambiguous_in_the_browser() {
        for (rows, id) in [
            (json!([{"id": 1.0}, {"id": "1"}]), "1".to_string()),
            (
                json!([{"id": 9007199254740992_i64}]),
                "9007199254740992".into(),
            ),
            (json!([{"id": true}]), "true".into()),
            (json!([{"id": 1.25}]), "1.25".into()),
            (json!([{"id": "x".repeat(257)}]), "x".repeat(257)),
        ] {
            let (c, _, mut plan) = fixture();
            let set = add(&c, "extra", &["id"], rows);
            plan["sourceId"] = json!(set.id);
            plan["assignments"].as_array_mut().unwrap().truncate(1);
            plan["assignments"][0]["fields"] = json!(["id"]);
            plan["assignments"][0]["rows"] = json!([id]);
            assert!(project(&c, 1, &[set], &plan, 10, 20).is_err());
        }
    }
}
