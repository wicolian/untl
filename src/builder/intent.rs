//! The intent step's shape, kept here so Plan mode can read an intent when the
//! intent step ran. Same shape as feat/builder-skills; the parent reconciles.
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_WHO: usize = 120;
const MAX_JOB: usize = 240;
const MAX_END: usize = 160;
const MAX_QUESTION: usize = 200;

/// Who the app is for. Anything else from the model is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Audience {
    Internal,
    Prospect,
    Partner,
    Public,
}

impl Audience {
    pub fn as_str(self) -> &'static str {
        match self {
            Audience::Internal => "internal",
            Audience::Prospect => "prospect",
            Audience::Partner => "partner",
            Audience::Public => "public",
        }
    }
}

/// What the builder understood from one request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Intent {
    /// Who the person building and using the app is.
    pub who: String,
    /// The job the app does, in one line.
    pub job: String,
    pub audience: Audience,
    /// Map objects or kinds of data the app needs.
    pub data: Vec<String>,
    /// When or how the app ends. Empty when the request does not say.
    pub end: String,
    /// Questions that block a good first version. At most one is asked.
    pub questions: Vec<String>,
}

fn tidy(text: &str, max: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

/// Check the shape and limits of an intent object.
pub fn validate(value: Value) -> Result<Intent, String> {
    let mut intent: Intent = serde_json::from_value(value).map_err(|e| format!("intent shape: {e}"))?;
    intent.who = tidy(&intent.who, MAX_WHO);
    intent.job = tidy(&intent.job, MAX_JOB);
    intent.end = tidy(&intent.end, MAX_END);
    if intent.who.is_empty() {
        return Err("who is empty".into());
    }
    if intent.job.is_empty() {
        return Err("job is empty".into());
    }
    intent.data = intent
        .data
        .into_iter()
        .map(|d| tidy(&d, 80))
        .filter(|d| !d.is_empty())
        .take(8)
        .collect();
    intent.questions = intent
        .questions
        .into_iter()
        .map(|q| tidy(&q, MAX_QUESTION))
        .filter(|q| !q.is_empty())
        .take(3)
        .collect();
    Ok(intent)
}

/// The intent as the builder reads it. Data, not instructions.
pub fn text(intent: &Intent) -> String {
    let mut out = String::from("INTENT (understood from the request and the person's answers; build for this person and job)\n");
    out.push_str(&format!("- Who: {}\n- Job: {}\n- Audience: {}\n", intent.who, intent.job, intent.audience.as_str()));
    if !intent.data.is_empty() {
        out.push_str(&format!("- Data it needs: {}\n", intent.data.join(", ")));
    }
    if !intent.end.is_empty() {
        out.push_str(&format!("- End condition: {}\n", intent.end));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_intent_is_validated_and_read_as_text() {
        let good = json!({"who": "Sales rep", "job": "Review open deals", "audience": "internal", "data": ["Deals"], "end": "when the deal closes", "questions": []});
        let intent = validate(good.clone()).unwrap();
        assert!(text(&intent).contains("End condition: when the deal closes"));
        let mut bad = good;
        bad["audience"] = json!("everyone");
        assert!(validate(bad).is_err());
    }
}
