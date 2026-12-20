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
    /// A short version for template-shaped prompts, where the starter already
    /// carries the structure and only the anti-slop and data rules need saying.
    pub digest: &'static str,
}

const DESIGN: Skill = Skill {
    id: "design",
    title: "Visual craft for business apps",
    body: include_str!("design.md"),
    digest: "Pick the density register from the brief: ops console, admin, CRM, queue or tracker gets className=\"kit-ops\" on the root div (13-14px text, 18-20px title, compact rows, 1px borders); landing, game, portfolio and portal keep the showcase register. Sizes the brief names always win. Open the first relevant row in master-detail. Use theme tokens, stack on phones and cover loading, empty and error states.",
};
const UX: Skill = Skill {
    id: "ux",
    title: "UX checks",
    body: include_str!("ux.md"),
    digest: "One primary action per screen, familiar patterns (table or rows, Sheet or Dialog), plain verb buttons, and an empty state that offers the one action that fills it.",
};
const ANTI_SLOP: Skill = Skill {
    id: "anti-slop",
    title: "AI-UI tells to avoid",
    body: include_str!("anti-slop.md"),
    digest: "Use one accent and the kit's depth scale. No gradient text, emoji, slogans, icon tiles, filler or dead controls. A dense ops tool never gets a display-size title or loose spacing. Flag values the brief names with a warning chip. Add no unrequested write-back or integration. Use kit components, never raw tables or unstyled buttons.",
};
const DATA_APPS: Skill = Skill {
    id: "data-apps",
    title: "Data apps on Untl",
    body: include_str!("data-apps.md"),
    digest: "Bound map objects are the source of truth: read them at runtime with dataset(\"Name\"), use only the listed fields, compute every total and list from the rows, and never copy sample values into code. Writes go through named actions or server functions with a plain label a person reads, never raw row edits from the page; call(), await, disable while saving, show the error, refresh after success. Keep the bound key in each record. Show the app's end condition in one calm line.",
};
const SECURITY: Skill = Skill {
    id: "security",
    title: "Security rules for apps",
    body: include_str!("security.md"),
    digest: "No secrets or keys in the page, no network or browser storage, no HTML from data, roles and row rules checked on the server, and one calm sentence plus a Connect card instead of a dead button.",
};

/// The intelligence layer (skills block, design lint, self-review, intent
/// step) is on unless `UNTL_BUILDER_SKILLS=off`. The switch exists so the eval
/// can measure the layer on and off with the same binary.
pub fn enabled() -> bool {
    std::env::var("UNTL_BUILDER_SKILLS").map_or(true, |v| v.trim() != "off")
}

/// The most the skills block may take in the builder prompt, in tokens.
pub const BUDGET_TOKENS: usize = 2200;

/// A rough token count (4 characters per token). The boundary is enforced on
/// this estimate, so the real prompt never grows past the budget.
pub fn tokens(text: &str) -> usize {
    text.chars().count().div_ceil(4)
}

/// Words that mean the app reads or writes business data, or saves what
/// people enter (a check-in, a sign-up, a request), which needs tables and
/// actions as much as a dashboard does.
const DATA_WORDS: [&str; 62] = [
    "table", "tables", "record", "records", "action", "actions", "row", "rows", "rule", "rules",
    "stock", "inventory", "booking", "bookings", "crm", "pipeline", "approve", "approval", "order",
    "orders", "ticket", "tickets", "dashboard", "dashboards", "chart", "charts", "report", "reports",
    "check", "checkin", "signup", "register", "registration", "rsvp", "attendee", "attendees",
    "request", "requests", "tracker", "track", "log", "queue", "triage", "book", "submit", "form",
    "poll", "polls", "vote", "votes", "voting", "survey", "surveys", "quiz", "quizzes", "feedback",
    "comment", "comments", "note", "notes", "post", "posts",
];

/// Skills for one request, most important first. Design, UX and anti-slop
/// apply to every screen; data-apps joins when the app touches business data.
/// Security is last for internal tools, so the budget drops it before a craft
/// rule; for an app outside people open (prospect, partner, public) it moves
/// up to right after design, so it is the last thing the budget would drop.
/// A template-shaped request (a starter is already in the project) gets only
/// the anti-slop and data-apps digests: the starter carries the layout and
/// craft rules, so the full block only adds tokens on every call.
pub fn pick(prompt: &str, metadata: &Value, intent: Option<&Intent>, template: bool) -> Vec<&'static Skill> {
    if !enabled() {
        return Vec::new();
    }
    if template {
        return vec![&ANTI_SLOP, &DATA_APPS];
    }
    let outside = intent.is_some_and(|i| i.audience != super::intent::Audience::Internal);
    let mut out = vec![&DESIGN];
    if outside {
        out.push(&SECURITY);
    }
    out.extend([&UX, &ANTI_SLOP]);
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
    if !outside {
        out.push(&SECURITY);
    }
    out
}

/// The skills block for the builder prompt. Skills that would push the block
/// over `BUDGET_TOKENS` are left out; the block never exceeds the budget.
/// With `template`, the short digests are sent and the model is told to keep
/// the starter's structure instead of rewriting working starter files.
pub fn render(picked: &[&'static Skill], template: bool) -> String {
    if picked.is_empty() {
        return String::new();
    }
    let head = if template {
        "SKILLS FOR THIS REQUEST (follow all of them)\nKEEP THE STARTER: its files already work. Keep its structure and edit only what the request needs with edit_file; do not rewrite working starter files.\n"
    } else {
        "SKILLS FOR THIS REQUEST (follow all of them)\n"
    };
    let mut out = head.to_owned();
    for skill in picked {
        let body = if template { skill.digest } else { skill.body.trim_end() };
        let block = format!("### {}\n{body}\n", skill.title);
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

/// Design, UX and anti-slop notes for the visual reviewer's prompt: what the
/// builder was taught, given to the model that looks at the rendered app.
pub fn vision_digest() -> String {
    [&DESIGN, &UX, &ANTI_SLOP]
        .into_iter()
        .map(|s| format!("### {}\n{}", s.title, s.digest))
        .collect::<Vec<_>>()
        .join("\n")
}

const TELLS: [(&str, &str); 11] = [
    ("bg-gradient-to-", "Gradient backgrounds are an AI-UI tell. Use one solid accent and neutral surfaces."),
    ("bg-clip-text", "Gradient text is an AI-UI tell. Use one solid text colour."),
    ("border-l-4", "Side-stripe callouts are an AI-UI tell. Use one quiet muted note or an empty state."),
    ("shadow-xl", "Heavy shadows on cards are an AI-UI tell. Use kit-feature for soft layered depth."),
    ("shadow-2xl", "Heavy shadows on cards are an AI-UI tell. Use kit-feature for soft layered depth."),
    ("backdrop-blur", "Glassmorphism is an AI-UI tell. Use a solid card surface."),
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
    if !enabled() {
        return out;
    }
    for (path, text) in files {
        // The kit files (shadcn ui, src/kit, the runtime helper) are locked and
        // not the model's code: their dialog scrims and overlay shadows are right.
        if !(path.ends_with(".tsx") || path.ends_with(".ts")) || super::files::locked(path) {
            continue;
        }
        let mut seen: Vec<&str> = Vec::new();
        for (tell, why) in TELLS {
            if seen.contains(&tell) {
                continue;
            }
            if tell == "bg-clip-text" && text.contains("bg-gradient-to-") {
                continue;
            }
            let Some(at) = text.match_indices(tell).map(|(i, _)| i).find(|&i| !allowed(tell, text, i)) else {
                continue;
            };
            seen.push(tell);
            out.push(format!("{path}:{} uses {tell}. {why}", line(text, at)));
        }
        // Display sizes belong on real headings. Gradient type remains a
        // violation regardless of whether it is used in a hero or a tool.
        if let Some(at) = ["text-5xl", "text-6xl", "text-7xl", "text-8xl"]
            .iter()
            .flat_map(|size| text.match_indices(size))
            .map(|(at, _)| at)
            .find(|&at| !allowed("display", text, at))
        {
            out.push(format!(
                "{path}:{} uses hero-size type. Use a solid heading or FeatureHero for display text.",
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

/// The uses the skills themselves allow: shadows and blur on overlays
/// (Dialog, Sheet, Popover, menus, tooltips: the design skill says shadows
/// belong there), and a translucent black scrim behind a dialog (bg-black/50).
fn allowed(tell: &str, text: &str, at: usize) -> bool {
    let start = text[..at].rfind('\n').map_or(0, |i| i + 1);
    let end = text[at..].find('\n').map_or(text.len(), |i| at + i);
    let row = &text[start..end];
    const OVERLAYS: [&str; 8] =
        ["Dialog", "Sheet", "Popover", "DropdownMenu", "Tooltip", "Overlay", "Drawer", "fixed inset-0"];
    match tell {
        "display" => {
            ["<h1", "<h2", "kit-hero", "kit-feature"]
                .iter().any(|s| row.contains(s))
                && !row.contains("bg-clip-text") && !row.contains("bg-gradient-to-")
        }
        "shadow-xl" | "shadow-2xl" | "backdrop-blur" => {
            OVERLAYS.iter().any(|o| row.contains(o))
                || row.contains("kit-feature")
                || row.contains("<FeatureHero")
        }
        "bg-black" => text[at + tell.len()..].starts_with('/'),
        _ => false,
    }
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
            let picked = pick(prompt, &meta, intent, false);
            let text = render(&picked, false);
            assert!(tokens(&text) <= BUDGET_TOKENS, "{prompt}: {} tokens", tokens(&text));
            assert!(text.contains("### UX checks"), "{prompt} lost the core skills");
        }
    }

    #[test]
    fn data_apps_joins_for_data_requests_and_polls() {
        // A lunch poll saves votes as entries, so it needs the data skill too.
        // This test pinned the old gap (a poll got no data-apps); updated on
        // perf/skills-trim with the fix named in the brief (MEASURE.md).
        let poll = pick("Make a lunch poll for the team", &json!({}), None, false);
        assert!(poll.iter().any(|s| s.id == "data-apps"));
        let data = pick("A usage dashboard", &json!({}), None, false);
        assert!(data.iter().any(|s| s.id == "data-apps"));
        let bound = pick("Make a page", &json!({"datasets": [{"name": "Deals"}]}), None, false);
        assert!(bound.iter().any(|s| s.id == "data-apps"));
    }

    #[test]
    fn a_template_prompt_gets_only_the_anti_slop_and_data_digests() {
        let picked = pick("Usage dashboard", &json!({}), None, true);
        let ids: Vec<&str> = picked.iter().map(|s| s.id).collect();
        assert_eq!(ids, vec!["anti-slop", "data-apps"]);
        let text = render(&picked, true);
        assert!(text.contains("KEEP THE STARTER"));
        assert!(text.contains("### AI-UI tells to avoid") && text.contains("### Data apps on Untl"));
        // The digest is far shorter than the full block, so the skills prefix stays small.
        let full = render(&pick("Usage dashboard", &json!({}), None, false), false);
        assert!(tokens(&text) < tokens(&full) / 2, "{} vs {}", tokens(&text), tokens(&full));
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

    #[test]
    fn review_leaves_overlays_kit_files_and_chart_gradients_alone() {
        // Real code the skills allow: a dialog scrim and an overlay shadow, an
        // SVG gradient in a chart, and the locked shadcn files themselves.
        let good = Files::from([
            (
                "src/App.tsx".into(),
                "export default function App() {\n  return <Dialog><DialogContent className=\"shadow-xl\" /></Dialog>;\n}\nconst scrim = <div className=\"fixed inset-0 bg-black/50 backdrop-blur-sm\" />;\nconst chart = <AreaChart><defs><linearGradient id=\"fill\" /></defs></AreaChart>;".into(),
            ),
            (
                "src/components/ui/dialog.tsx".into(),
                "<DialogPrimitive.Overlay className=\"bg-black/80\" />\n<div className=\"shadow-2xl rounded-3xl bg-white\"><button /></div>".into(),
            ),
        ]);
        assert!(review(&good).is_empty(), "{:?}", review(&good));
        // The same classes on a plain card are still found.
        let card = Files::from([(
            "src/App.tsx".into(),
            "export default function App() {\n  return <Card className=\"shadow-xl bg-black\" />;\n}".into(),
        )]);
        let found = review(&card);
        assert!(found.iter().any(|m| m.contains("App.tsx:2 uses shadow-xl")), "{found:?}");
        assert!(found.iter().any(|m| m.contains("uses bg-black")), "{found:?}");
    }

    #[test]
    fn an_app_that_saves_entries_gets_the_data_skill_and_outside_apps_keep_security_first() {
        let checkin = pick("An event check-in app for our customer summit", &json!({}), None, false);
        assert!(checkin.iter().any(|s| s.id == "data-apps"));
        let public = Intent {
            who: "Summit guests".into(),
            job: "Register for the summit".into(),
            audience: super::super::intent::Audience::Public,
            data: vec!["Attendees".into()],
            end: String::new(),
            questions: vec![],
        };
        let picked = pick("Registration page", &json!({}), Some(&public), false);
        let at = |id: &str| picked.iter().position(|s| s.id == id).unwrap();
        assert!(at("security") < at("ux"), "an outside app ranks security above the craft notes");
    }
}
