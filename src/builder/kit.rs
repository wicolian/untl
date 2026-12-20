//! The design kit the agent can search: sandbox/template/catalog.json, built by
//! sandbox/scripts/catalog.mjs from the vendored components. The catalog is a
//! few hundred entries at most, so plain keyword and tag scoring is enough.
use serde_json::Value;
use std::sync::LazyLock;

pub static CATALOG: LazyLock<Vec<Value>> = LazyLock::new(|| {
    serde_json::from_str::<Value>(include_str!("../../sandbox/template/catalog.json"))
        .ok()
        .and_then(|v| v["entries"].as_array().cloned())
        .unwrap_or_default()
});

/// How many matches find_components returns, and how many of those carry their example.
const TOP: usize = 6;
const WITH_EXAMPLE: usize = 3;

const STOP: &[&str] = &[
    "a", "an", "and", "the", "for", "of", "to", "in", "on", "with", "or", "my", "is", "it", "that", "this", "be",
    "use", "show", "make", "page", "app", "component", "components",
];

/// Words people use for a need, pointed at the words the catalog uses.
const ALSO: &[(&str, &str)] = &[
    ("map", "relationshipgraph"), ("graph", "relationshipgraph"), ("relationship", "relationshipgraph"),
    ("lineage", "relationshipgraph"), ("org", "relationshipgraph"), ("network", "relationshipgraph"),
    ("pipeline", "kanbanboard"),
    ("hero", "heroband featurehero"), ("landing", "heroband featurehero"), ("portal", "portalhome"), ("hackathon", "portalhome"),
    ("background", "swell latticework"), ("wave", "swell"), ("bento", "ingotgrid"),
    ("game", "gamehud scene3d"), ("hud", "gamehud"), ("icon", "kiticon"),
    ("quote", "testimonials"), ("onboarding", "onboardingchecklist"), ("footer", "newsletterfooter"),
    ("heatmap", "activityheatmap"), ("funnel", "stagebars"), ("timezone", "timeoverlap"),
    ("radar", "radarchart"), ("spider", "radarchart"), ("radial", "radialchart"), ("gauge", "radialchart"),
    ("pie", "piechart"), ("area", "areachart"), ("tooltip", "charttooltip"),
    ("featured", "featurecards"), ("media", "featurecards"),
    ("standings", "leaderboard"), ("schedule", "timeline"), ("avatar", "avatarstack"), ("sample", "sampledata"),
    ("wizard", "multistepform"), ("multistep", "multistepform"), ("kanban", "kanbanboard"),
    ("pricing", "pricingtiers"), ("question", "faq"),
    ("inventory", "dashboardpanel"), ("crm", "dashboardpanel kanbanboard"), ("signup", "formflow"),
    ("graph", "chart"), ("plot", "chart"), ("kpi", "stat number"), ("metric", "stat number"), ("dashboard", "stat chart dashboardpanel"),
    ("date", "calendar day"), ("picker", "calendar pick"), ("modal", "dialog"), ("popup", "dialog popover"),
    ("nav", "sidebar navigation"), ("menu", "sidebar dropdown"), ("loading", "skeleton spinner"),
    ("toast", "toaster"), ("notification", "toaster alert"), ("vote", "votes share"), ("poll", "votes share radio formflow"),
    ("list", "item list"), ("row", "item table"), ("grid", "table"), ("search", "command input"), ("filter", "popover toggle"),
    ("status", "statusdot badge"), ("empty", "empty nothing"), ("error", "errorstate alert"), ("counter", "numberroll"),
    ("ticker", "numberroll"), ("animation", "motion"), ("animate", "motion"), ("detail", "detailpage listdetail sheet"),
    ("review", "listdetail section"), ("inbox", "listdetail section"), ("form", "field formflow"), ("booking", "calendar togglegroup"),
    ("seats", "dotmeter progress"), ("goal", "pace dotmeter"), ("chips", "togglegroup"), ("mobile", "drawer"),
];

fn words(text: &str) -> Vec<String> {
    let lower = text.to_lowercase();
    let raw: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() > 1 && !STOP.contains(w))
        .collect();
    // Synonyms match the word as typed and without a plural s ("status", "charts").
    let mut out: Vec<String> = raw
        .iter()
        .flat_map(|w| [*w, w.strip_suffix('s').unwrap_or(w)])
        .flat_map(|w| ALSO.iter().find(|(k, _)| *k == w).map(|(_, v)| *v))
        .flat_map(|v| v.split(' ').map(str::to_owned))
        .collect();
    out.extend(raw.iter().map(|w| w.strip_suffix('s').filter(|s| s.len() > 2).unwrap_or(w).to_owned()));
    out.sort();
    out.dedup();
    out
}

fn text(entry: &Value, key: &str) -> String {
    entry[key].as_str().unwrap_or_default().to_lowercase()
}

fn has_tag(entry: &Value, tag: &str) -> bool {
    entry["tags"].as_array().is_some_and(|t| t.iter().any(|x| x.as_str() == Some(tag)))
}

fn score(entry: &Value, query: &[String], tags: &[String]) -> usize {
    let name = text(entry, "name");
    let (usage, props, example) = (text(entry, "use"), text(entry, "props"), text(entry, "example"));
    let mut s = 0;
    for w in query {
        if name == *w {
            s += 10;
        } else if name.contains(w.as_str()) {
            s += 5;
        }
        if has_tag(entry, w) {
            s += 3;
        }
        if usage.contains(w.as_str()) {
            s += 2;
        }
        if props.contains(w.as_str()) || example.contains(w.as_str()) {
            s += 1;
        }
    }
    s + tags.iter().filter(|t| has_tag(entry, t)).count() * 2
}

fn line(entry: &Value, example: bool) -> String {
    let tags: Vec<&str> = entry["tags"].as_array().map(|t| t.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let mut out = format!(
        "{} ({}): {}\n  {}\n  props: {}",
        entry["name"].as_str().unwrap_or_default(),
        tags.join(", "),
        entry["use"].as_str().unwrap_or_default(),
        entry["import"].as_str().unwrap_or_default(),
        entry["props"].as_str().unwrap_or_default(),
    );
    if example {
        out.push_str("\n  example:\n");
        for l in entry["example"].as_str().unwrap_or_default().lines() {
            out.push_str("    ");
            out.push_str(l);
            out.push('\n');
        }
    }
    out
}

/// The best catalog matches for a need, with import lines; the first few with an example.
pub fn find(query: &str, tags: &[String]) -> String {
    find_except(query, tags, &[])
}

/// `find` without the entries this server cannot build (such as Scene3D when
/// the sandbox image has no three.js).
pub fn find_except(query: &str, tags: &[String], hidden: &[&str]) -> String {
    let q = words(query);
    let exact = query.trim().to_lowercase();
    let tags: Vec<String> = tags.iter().map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty()).collect();
    let mut ranked: Vec<(usize, &Value)> = CATALOG
        .iter()
        .filter(|e| !e["name"].as_str().is_some_and(|n| hidden.contains(&n)))
        .filter(|e| tags.is_empty() || tags.iter().any(|t| has_tag(e, t)))
        // Exact lookups win even for names ending in s. Keep low-level hooks
        // out of broad searches so a model gets ready-to-use blocks first.
        .filter_map(|e| {
            let name = e["name"].as_str()?;
            if name.to_lowercase() == exact {
                Some((usize::MAX, e))
            } else if name.starts_with(char::is_lowercase) {
                None
            } else {
                Some((score(e, &q, &tags), e))
            }
        })
        .filter(|(s, _)| *s > 0)
        .collect();
    ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1["name"].as_str().cmp(&b.1["name"].as_str())));
    if ranked.is_empty() {
        return "Nothing matched. Try a shorter need such as hero, form, chart, background or game.".into();
    }
    let shown: Vec<String> = ranked.iter().take(TOP).enumerate().map(|(i, (_, e))| line(e, i < WITH_EXAMPLE)).collect();
    format!("{}\nread_component(name) gives the full entry.", shown.join("\n"))
}

/// One catalog entry in full, by name (any case).
pub fn read(name: &str) -> Result<String, String> {
    let want = name.trim().to_lowercase();
    CATALOG
        .iter()
        .find(|e| e["name"].as_str().is_some_and(|n| n.to_lowercase() == want))
        .map(|e| {
            format!(
                "{}\n  path: {} (locked: use it, do not write it)\n  source: {}, licence {}",
                line(e, true),
                e["path"].as_str().unwrap_or_default(),
                e["source"].as_str().unwrap_or_default(),
                e["license"].as_str().unwrap_or_default()
            )
        })
        .ok_or_else(|| format!("There is no component named {name}. Use find_components to search the kit."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_search_miss_is_short_and_does_not_advertise_unavailable_components() {
        let answer = find_except("zzzz", &[], &["Scene3D"]);
        assert!(!answer.contains("Scene3D"));
        assert!(answer.len() <= 160, "{answer}");
    }

    #[test]
    fn relationship_requests_get_a_graph_example_on_the_first_turn() {
        for query in ["create a data map would ya? and make it beautiful", "graph", "relationships",
                      "lineage", "org chart", "network"] {
            let result = find(query, &[]);
            assert!(result.contains("<RelationshipGraph "), "{query}: {result}");
        }
    }

    #[test]
    fn the_kit_answers_a_need_with_real_imports() {
        assert!(CATALOG.len() > 40, "catalog.json did not load");
        let dash = find("dashboard with revenue chart and stat cards", &[]);
        assert!(dash.contains("StatCard") && dash.contains("BarChart"), "{dash}");
        assert!(dash.contains("from \"@/kit/"), "{dash}");
        let forms = find("pick a day", &["form".into()]);
        assert!(forms.starts_with("Calendar"), "{forms}");
        assert!(!find("chart", &["form".into()]).contains("BarChart"));
        assert!(find("zzzz", &[]).starts_with("Nothing matched"));
        assert!(find("status", &[]).starts_with("StatusDot"), "{}", find("status", &[]));
        assert!(read("statcard").unwrap().contains("src/kit/stat-card.tsx"));
        assert!(read("NoSuchThing").is_err());
        // Every entry points at a template file the agent cannot write.
        for e in CATALOG.iter() {
            let path = e["path"].as_str().unwrap();
            assert!(super::super::files::template(path).is_some(), "{path} is not in the template");
            assert!(super::super::files::locked(path), "{path} is not locked");
        }
    }
}
