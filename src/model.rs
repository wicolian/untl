use crate::api::{Error, Outcome};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}
pub fn token() -> String {
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
pub fn label(s: &str) -> Outcome<()> {
    if s.trim().is_empty() || s.chars().count() > 256 || s.chars().any(char::is_control) {
        return Err(Error::bad("Provide a valid name or title."));
    }
    Ok(())
}
fn distinct(values: &mut [String]) -> Outcome<()> {
    let mut seen = HashSet::new();
    for v in values {
        *v = v.trim().into();
        label(v)?;
        if v.encode_utf16().count() > 60 {
            return Err(Error::bad("Limit names and criteria to 60 characters."));
        }
        if !seen.insert(v.to_lowercase()) {
            return Err(Error::bad("Names and criteria must be unique."));
        }
    }
    Ok(())
}
fn deadline(value: i64, after: i64, time: i64) -> Outcome<()> {
    if value <= after || value > time + 365 * 86_400_000 {
        return Err(Error::bad("Choose a later deadline."));
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Item {
    id: String,
    title: String,
    detail: String,
    team: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: String,
    name: String,
    items: Vec<Item>,
    created_at: i64,
}
impl Source {
    pub fn new(name: String, items: Vec<Item>, time: i64) -> Outcome<Self> {
        label(&name)?;
        if items.is_empty() || items.len() > 5000 {
            return Err(Error::bad("Provide 1 to 5,000 items."));
        }
        let mut ids = HashSet::new();
        for i in &items {
            label(&i.id)?;
            label(&i.title)?;
            if !ids.insert(i.id.trim()) || i.team.chars().count() > 256 || i.detail.len() > 16_384 {
                return Err(Error::bad(
                    "Check item lengths and give each item a unique ID.",
                ));
            }
        }
        Ok(Self {
            id: token(),
            name,
            items,
            created_at: time,
        })
    }
}

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Review,
    Checkin,
    Awards,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    version: u8,
    kind: Kind,
    title: String,
    pub source_id: String,
    reviewers: Vec<String>,
    reviews_per_item: usize,
    rubric: Vec<String>,
    pub deadline: i64,
    top_n: usize,
}

#[derive(Serialize, Deserialize)]
pub struct Link {
    name: String,
    pub token: String,
}
#[derive(Serialize, Deserialize)]
struct Task {
    item: Item,
    assigned: Vec<usize>,
    votes: Vec<(usize, Vec<u8>)>,
}
impl Task {
    fn pending(&self, guest: usize) -> bool {
        if self.assigned.is_empty() {
            return self.votes.is_empty();
        }
        self.assigned.contains(&guest) && !self.votes.iter().any(|(i, _)| *i == guest)
    }
    fn complete(&self) -> bool {
        self.votes.len() == self.assigned.len().max(1)
    }
    fn sum(&self) -> u32 {
        self.votes
            .iter()
            .flat_map(|(_, v)| v)
            .map(|&s| u32::from(s))
            .sum()
    }
}

// A run is a snapshot. Guest indices are stable so replacements cannot rewrite old votes.
#[derive(Serialize, Deserialize)]
pub struct Run {
    pub id: String,
    pub manifest: Manifest,
    created_at: i64,
    pub closed_at: Option<i64>,
    reason: Option<String>,
    pub links: Vec<Link>,
    tasks: Vec<Task>,
    result_source_id: Option<String>,
}
impl Run {
    pub fn new(mut m: Manifest, source: Source, derived: bool, time: i64) -> Outcome<Self> {
        label(&m.title)?;
        deadline(m.deadline, time, time)?;
        if m.version != 1
            || m.title.encode_utf16().count() > 80
            || m.reviewers.len() > 50
            || m.rubric.len() > 8
        {
            return Err(Error::bad("Check the version, roster and rubric."));
        }
        distinct(&mut m.reviewers)?;
        distinct(&mut m.rubric)?;
        let count = m.reviewers.len();
        if (m.kind != Kind::Review && (!m.rubric.is_empty() || m.reviews_per_item != 1))
            || (m.kind != Kind::Awards && m.top_n != 1)
            || (m.kind == Kind::Awards && count != 0)
        {
            return Err(Error::bad("Check the fields for this type of run."));
        }
        let mut items = source.items;
        match m.kind {
            Kind::Review => {
                if m.rubric.is_empty() || !(1..=count).contains(&m.reviews_per_item) {
                    return Err(Error::bad(
                        "Provide criteria and enough distinct reviewers for each item.",
                    ));
                }
            }
            Kind::Checkin if count == 0 => return Err(Error::bad("Provide a staff list.")),
            Kind::Checkin => {}
            Kind::Awards => {
                if !derived || !(1..=items.len()).contains(&m.top_n) {
                    return Err(Error::bad(
                        "Choose recipients from a closed review's results.",
                    ));
                }
                items.truncate(m.top_n);
            }
        }
        let names = if m.kind == Kind::Awards {
            items
                .iter()
                .map(|i| {
                    if i.team.trim().is_empty() {
                        i.title.clone()
                    } else {
                        i.team.clone()
                    }
                })
                .collect()
        } else {
            m.reviewers.clone()
        };
        let links = names
            .into_iter()
            .map(|name| Link {
                name,
                token: token(),
            })
            .collect();
        let tasks = items
            .into_iter()
            .enumerate()
            .map(|(i, item)| {
                // Continue round robin across items for a load difference of at most one.
                let assigned = match m.kind {
                    Kind::Review => (0..m.reviews_per_item)
                        .map(|j| (i * m.reviews_per_item + j) % count)
                        .collect(),
                    Kind::Checkin => vec![],
                    Kind::Awards => vec![i],
                };
                Task {
                    item,
                    assigned,
                    votes: vec![],
                }
            })
            .collect();
        Ok(Self {
            id: token(),
            manifest: m,
            created_at: time,
            closed_at: None,
            reason: None,
            links,
            tasks,
            result_source_id: None,
        })
    }
    pub fn live(&self) -> Outcome<()> {
        if self.closed_at.is_some() {
            return Err(Error::gone());
        }
        Ok(())
    }
    pub fn extend(&mut self, until: i64, time: i64) -> Outcome<()> {
        self.live()?;
        deadline(until, self.manifest.deadline, time)?;
        self.manifest.deadline = until;
        Ok(())
    }
    pub fn replace(&mut self, name: &str, replacement: &str) -> Outcome<()> {
        self.live()?;
        let replacement = replacement.trim();
        label(replacement)?;
        if replacement.encode_utf16().count() > 60
            || self.manifest.kind == Kind::Awards
            || self
                .links
                .iter()
                .any(|l| l.name.to_lowercase() == replacement.to_lowercase())
        {
            return Err(Error::bad("Choose a new reviewer or staff name."));
        }
        let old = self
            .links
            .iter()
            .position(|l| l.name == name && !l.token.is_empty())
            .ok_or_else(Error::missing)?;
        if !self.tasks.iter().any(|t| t.pending(old)) {
            return Err(Error::conflict("No work remains for this guest."));
        }
        let new = self.links.len();
        for t in &mut self.tasks {
            if t.pending(old) {
                for i in &mut t.assigned {
                    if *i == old {
                        *i = new;
                    }
                }
            }
        }
        self.links[old].token.clear();
        self.links.push(Link {
            name: replacement.into(),
            token: token(),
        });
        for n in &mut self.manifest.reviewers {
            if n == name {
                *n = replacement.into();
            }
        }
        Ok(())
    }
    pub fn submit(&mut self, guest: usize, id: &str, scores: Vec<u8>) -> Outcome<()> {
        self.live()?;
        let fields = if self.manifest.kind == Kind::Review {
            self.manifest.rubric.len()
        } else {
            0
        };
        if scores.len() != fields || scores.iter().any(|s| !(1..=5).contains(s)) {
            return Err(Error::bad("Provide one score from 1 to 5 per criterion."));
        }
        let t = self
            .tasks
            .iter_mut()
            .find(|t| t.item.id == id)
            .ok_or_else(Error::missing)?;
        if !t.assigned.is_empty() && !t.assigned.contains(&guest) {
            return Err(Error::missing());
        }
        if !t.pending(guest) {
            return Err(Error::conflict("Already recorded."));
        }
        t.votes.push((guest, scores));
        Ok(())
    }
    pub fn complete(&self) -> bool {
        self.tasks.iter().all(Task::complete)
    }
    fn ranked(&self) -> Vec<(&Task, Option<usize>)> {
        let mut rows: Vec<_> = self.tasks.iter().collect();
        if self.manifest.kind != Kind::Review {
            return rows.into_iter().map(|t| (t, None)).collect();
        }
        rows.sort_by_key(|t| std::cmp::Reverse((t.complete(), t.sum())));
        let mut previous = None;
        let mut rank = None;
        rows.into_iter()
            .enumerate()
            .map(|(index, t)| {
                if !t.complete() {
                    return (t, None);
                }
                if previous != Some(t.sum()) {
                    rank = Some(index + 1);
                    previous = Some(t.sum());
                }
                (t, rank)
            })
            .collect()
    }
    pub fn finish(&mut self, time: i64, reason: &str) -> Outcome<Option<Source>> {
        self.live()?;
        self.closed_at = Some(time);
        self.reason = Some(reason.into());
        if self.manifest.kind != Kind::Review {
            return Ok(None);
        }
        let items: Vec<_> = self
            .ranked()
            .into_iter()
            .filter_map(|(t, rank)| {
                Some(Item {
                    id: token(),
                    title: t.item.title.clone(),
                    team: t.item.team.clone(),
                    detail: format!("Rank #{}", rank?),
                })
            })
            .collect();
        if items.is_empty() {
            return Ok(None);
        }
        let source = Source {
            id: token(),
            name: format!("{} results", self.manifest.title),
            items,
            created_at: time,
        };
        self.result_source_id = Some(source.id.clone());
        Ok(Some(source))
    }
    fn progress(&self, i: usize) -> (usize, usize) {
        if self.manifest.kind == Kind::Checkin {
            return (
                self.tasks.iter().filter(|t| t.complete()).count(),
                self.tasks.len(),
            );
        }
        let mut total = 0;
        let mut done = 0;
        for t in &self.tasks {
            if t.assigned.contains(&i) {
                total += 1;
                done += usize::from(!t.pending(i));
            }
        }
        (done, total)
    }
    pub fn guest(&self, i: usize) -> Value {
        let (done, total) = self.progress(i);
        let items: Vec<_> = self
            .tasks
            .iter()
            .filter(|t| t.pending(i))
            .map(|t| &t.item)
            .collect();
        let m = &self.manifest;
        let rubric: &[String] = if m.kind == Kind::Review {
            &m.rubric
        } else {
            &[]
        };
        json!({"title":m.title,"kind":m.kind,"name":self.links[i].name,"deadline":m.deadline,
            "rubric":rubric,"done":done,"total":total,"closed":items.is_empty(),"items":items})
    }
    pub fn owner(&self) -> Value {
        // Count every assignment and vote once, even for a large awards roster.
        let mut progress = vec![(0usize, 0usize); self.links.len()];
        if self.manifest.kind == Kind::Checkin {
            progress.fill(self.progress(0));
        } else {
            for task in &self.tasks {
                for &i in &task.assigned {
                    progress[i].1 += 1;
                }
                for &(i, _) in &task.votes {
                    progress[i].0 += 1;
                }
            }
        }
        let guests: Vec<_> = self
            .links
            .iter()
            .enumerate()
            .filter(|(_, l)| !l.token.is_empty())
            .map(|(i, l)| {
                let (done, total) = progress[i];
                json!({"name":l.name,"token":l.token,"done":done,"total":total})
            })
            .collect();
        let mut done = 0;
        let mut total = 0;
        let results: Vec<_> = self
            .ranked()
            .into_iter()
            .map(|(t, rank)| {
                done += t.votes.len();
                total += t.assigned.len().max(1);
                let i = &t.item;
                let score = (self.manifest.kind == Kind::Review && !t.votes.is_empty())
                    .then(|| t.sum() as f64 / (t.votes.len() * self.manifest.rubric.len()) as f64);
                json!({
                    "id": i.id, "title": i.title, "team": i.team, "detail": i.detail,
                    "complete": t.complete(), "score": score, "rank": rank, "count": t.votes.len()
                })
            })
            .collect();
        json!({
            "id": self.id, "manifest": self.manifest, "createdAt": self.created_at,
            "closedAt": self.closed_at, "reason": self.reason,
            "status": if self.closed_at.is_some() { "closed" } else { "live" },
            "guests": guests, "done": done, "total": total,
            "results": results, "resultSourceId": self.result_source_id
        })
    }
}
