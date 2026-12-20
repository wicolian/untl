//! Untl's own builder skills: short, dense craft notes picked for each request
//! and loaded into the builder prompt within a token budget. A final review
//! pass checks the written code against the same rules once.
use super::files::Files;
use super::intent::Intent;
use serde_json::Value;

pub struct Skill {
    pub id: &'static str,
    pub title: &'static str,
    pub body: &'static str,
}

const DESIGN: Skill = Skill { id: "design", title: "Visual craft for business apps", body: include_str!("design.md") };
const UX: Skill = Skill { id: "ux", title: "UX checks", body: include_str!("ux.md") };
const ANTI_SLOP: Skill = Skill { id: "anti-slop", title: "AI-UI tells to avoid", body: include_str!("anti-slop.md") };
const DATA_APPS: Skill = Skill { id: "data-apps", title: "Data apps on Untl", body: include_str!("data-apps.md") };
const SECURITY: Skill = Skill { id: "security", title: "Security rules for apps", body: include_str!("security.md") };

/// The most the skills block may take in the builder prompt, in tokens.
pub const BUDGET_TOKENS: usize = 2200;

/// A rough token count (4 characters per token). The boundary is enforced on
/// this estimate, so the real prompt never grows past the budget.
pub fn tokens(text: &str) -> usize {
    text.chars().count().div_ceil(4)
}

/// Words that mean the app reads or writes business data.
const DATA_WORDS: [&str; 28] = [
    "table", "tables", "record", "records", "action", "actions", "row", "rows", "rule", "rules",
    "stock", "inventory", "booking", "bookings", "crm", "pipeline", "approve", "approval", "order",
    "orders", "ticket", "tickets", "dashboard", "dashboards", "chart", "charts", "report", "reports",
];

/// Skills for one request, most important first. Design, UX and anti-slop
/// apply to every screen; data-apps joins when the app touches business data;
/// security is always last so the budget can drop it before a craft rule.
pub fn pick(prompt: &str, metadata: &Value, intent: Option<&Intent>) -> Vec<&'static Skill> {
    let mut out = vec![&DESIGN, &UX, &ANTI_SLOP];
    let bound = metadata["datasets"].as_array().is_some_and(|sets| !sets.is_empty());
    let intent_data = intent.is_some_and(|i| !i.data.is_empty());
    let lower = prompt.to_lowercase();
    let mentions = DATA_WORDS.iter().any(|w| {
        lower
            .split(|c: char| !c.is_alphanumeric())
            .any(|word| word == *w)
    });
    if bound || intent_data || mentions {
        out.push(&DATA_APPS);
    }
    out.push(&SECURITY);
    out
}

/// The skills block for the builder prompt. Skills that would push the block
/// over `BUDGET_TOKENS` are left out; the block never exceeds the budget.
pub fn render(picked: &[&'static Skill]) -> String {
    let head = "SKILLS FOR THIS REQUEST (follow all of them)\n";
    let mut out = head.to_owned();
    for skill in picked {
        let block = format!("### {}\n{}\n", skill.title, skill.body.trim_end());
        if tokens(&out) + tokens(&block) > BUDGET_TOKENS {
            continue;
        }
        out.push_str(&block);
    }
    out.trim_end().to_owned()
}

/// The ids of the skills that fit, for the step log.
pub fn shown(rendered: &str) -> Vec<&'static str> {
    [&DESIGN, &UX, &ANTI_SLOP, &DATA_APPS, &SECURITY]
        .into_iter()
        .filter(|s| rendered.contains(&format!("### {}\n", s.title)))
        .map(|s| s.id)
        .collect()
}

const TELLS: [(&str, &str); 12] = [
    ("bg-gradient-to-", "Gradient backgrounds are an AI-UI tell. Use one solid accent and neutral surfaces."),
    ("bg-clip-text", "Gradient text is an AI-UI tell. Use one solid text colour."),
    ("border-l-4", "Side-stripe callouts are an AI-UI tell. Use one quiet muted note or an empty state."),
    ("shadow-xl", "Heavy shadows on cards are an AI-UI tell. Use a 1px border; shadows are for overlays only."),
    ("shadow-2xl", "Heavy shadows on cards are an AI-UI tell. Use a 1px border; shadows are for overlays only."),
    ("backdrop-blur", "Glassmorphism is an AI-UI tell. Use a solid card surface."),
    ("rounded-3xl", "Oversized rounding reads as a template. Use the theme radius."),
    ("hover:scale-", "Scale-on-hover is decoration. Keep motion for values that change."),
    ("animate-bounce", "Bounce animation is an AI-UI tell. Remove it."),
    ("bg-white", "Hard-coded colour. Use theme classes (bg-background, bg-card, bg-muted) so dark mode works."),
    ("bg-black", "Hard-coded colour. Use theme classes (bg-background, bg-card, bg-muted) so dark mode works."),
    ("text-gray-", "Hard-coded colour. Use text-foreground, text-muted-foreground or a theme token."),
];

/// A once-only self-review of the written code against the design, UX and
/// anti-slop skills. Only clear violations, so real work is never blocked.
pub fn review(files: &Files) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (path, text) in files {
        if !(path.ends_with(".tsx") || path.ends_with(".ts")) {
            continue;
        }
        let mut seen: Vec<&str> = Vec::new();
        for (tell, why) in TELLS {
            if seen.contains(&tell) || !text.contains(tell) {
                continue;
            }
            if tell == "bg-clip-text" && text.contains("bg-gradient-to-") {
                continue;
            }
            seen.push(tell);
            let at = text.find(tell).unwrap_or(0);
            out.push(format!("{path}:{} uses {tell}. {why}", line(text, at)));
        }
        if let Some(at) = ["text-5xl", "text-6xl", "text-7xl", "text-8xl"].iter().find_map(|c| text.find(c)) {
            out.push(format!(
                "{path}:{} uses hero-size type. Use text-2xl for the largest number or title in an app screen.",
                line(text, at)
            ));
        }
        if path.ends_with(".tsx") && !path.starts_with("src/components/ui/") {
            if let Some(at) = find_tag(text, "<table") {
                out.push(format!("{path}:{} uses a raw HTML table. Use Table from @/components/ui/table.", line(text, at)));
            }
            if let Some(at) = find_tag(text, "<button") {
                out.push(format!("{path}:{} uses a raw HTML button. Use Button from @/components/ui/button.", line(text, at)));
            }
        }
    }
    out.truncate(8);
    out
}

fn line(text: &str, at: usize) -> usize {
    text[..at].matches('\n').count() + 1
}

/// A lowercase HTML tag, not a TypeScript generic such as `<table, ...>`.
fn find_tag(text: &str, tag: &str) -> Option<usize> {
    text.match_indices(tag).map(|(i, _)| i).find(|i| {
        let next = text[i + tag.len()..].chars().next();
        next.is_some_and(|c| c.is_whitespace() || c == '>' || c == '/')
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn skills_never_exceed_the_prompt_budget() {
        let meta = json!({"datasets": [{"name": "Deals", "fields": ["id"]}]});
        let intent = Intent {
            who: "Sales rep".into(),
            job: "Review deals".into(),
            audience: super::super::intent::Audience::Internal,
            data: vec!["Deals".into()],
            end: "When the deal closes".into(),
            questions: vec![],
        };
        for (prompt, meta, intent) in [
            ("Make a lunch poll", json!({}), None),
            ("Build a usage dashboard", meta.clone(), None),
            ("Review open deals", meta, Some(&intent)),
        ] {
            let picked = pick(prompt, &meta, intent);
            let text = render(&picked);
            assert!(tokens(&text) <= BUDGET_TOKENS, "{prompt}: {} tokens", tokens(&text));
            assert!(text.contains("### UX checks"), "{prompt} lost the core skills");
        }
    }

    #[test]
    fn data_apps_joins_for_data_requests_and_not_for_a_poll() {
        let poll = pick("Make a lunch poll for the team", &json!({}), None);
        assert!(poll.iter().all(|s| s.id != "data-apps"));
        let data = pick("A usage dashboard", &json!({}), None);
        assert!(data.iter().any(|s| s.id == "data-apps"));
        let bound = pick("Make a page", &json!({"datasets": [{"name": "Deals"}]}), None);
        assert!(bound.iter().any(|s| s.id == "data-apps"));
    }

    #[test]
    fn review_flags_ai_ui_tells_once_and_leaves_clean_code_alone() {
        let clean = Files::from([(
            "src/App.tsx".into(),
            "export default function App() { return <main className=\"bg-background text-foreground\"><h1 className=\"text-2xl\">Deals</h1><Table /></main>; }".into(),
        )]);
        assert!(review(&clean).is_empty());
        let slop = Files::from([(
            "src/components/Hero.tsx".into(),
            "export function Hero() {\n  return <h1 className=\"bg-gradient-to-r bg-clip-text text-5xl\">Welcome</h1>;\n}".into(),
        )]);
        let found = review(&slop);
        assert!(found.iter().any(|m| m.contains("Hero.tsx:2") && m.contains("bg-gradient-to-")));
        assert!(found.iter().any(|m| m.contains("hero-size")));
        assert!(!found.iter().any(|m| m.contains("bg-clip-text")), "one gradient message is enough");
    }
}
