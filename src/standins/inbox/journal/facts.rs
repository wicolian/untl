use crate::api::{Error, Outcome};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Plan,
    Usage,
    Verified,
    Failed,
    AwaitingSheet,
    SheetReceipt,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Fact {
    pub kind: Kind,
    pub digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_micros: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<i64>,
}

#[derive(Default, Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub sequence: i64,
    pub plans: i64,
    pub plan: Option<String>,
    pub verified: Option<bool>,
    pub verification: Option<String>,
    pub expected_receipt: Option<String>,
    pub receipt: Option<String>,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost_micros: i64,
    pub usage_count: i64,
}

const LIMIT: i64 = 1_000_000_000;

fn valid_digest(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn valid_model(s: &str) -> bool {
    let n = s.len();
    (1..=100).contains(&n)
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'/' | b'_' | b'-' | b':'))
}

impl Summary {
    pub fn push(&mut self, f: &Fact) -> Outcome<()> {
        if self.receipt.is_some() {
            return Err(Error::conflict("event is sealed by receipt"));
        }
        if self.sequence >= 128 {
            return Err(Error::conflict("event fact limit reached"));
        }
        if !valid_digest(&f.digest) {
            return Err(Error::bad("invalid digest"));
        }
        let has_usage =
            f.cost_micros.is_some() || f.input_tokens.is_some() || f.output_tokens.is_some();
        if f.kind != Kind::Usage && (has_usage || f.model.is_some()) {
            return Err(Error::bad(
                "Only a usage step accepts model and billing fields.",
            ));
        }
        if self.expected_receipt.is_some() && f.kind != Kind::SheetReceipt {
            return Err(Error::conflict("Wait for the verified Sheets receipt."));
        }
        // Leave room for verification and the automatic provider receipt.
        if (self.sequence >= 126 && matches!(f.kind, Kind::Plan | Kind::Usage | Kind::Failed))
            || (self.sequence >= 127 && matches!(f.kind, Kind::AwaitingSheet))
        {
            return Err(Error::conflict(
                "Insufficient journal space for this stage.",
            ));
        }
        match f.kind {
            Kind::Plan => {
                if self.plan.as_ref() == Some(&f.digest) {
                    return Err(Error::conflict("Use a new plan revision."));
                }
                self.plans += 1;
                self.plan = Some(f.digest.clone());
                self.verified = None;
                self.verification = None;
                self.expected_receipt = None;
            }
            Kind::Usage => {
                if self.plan.is_none() {
                    return Err(Error::conflict("usage before plan"));
                }
                if self.verified.is_some() {
                    return Err(Error::conflict("usage after verification"));
                }
                if !f.model.as_deref().is_some_and(valid_model) {
                    return Err(Error::bad(
                        "Include the model identifier for this usage step.",
                    ));
                }
                let (ci, co, cc) = match (f.input_tokens, f.output_tokens, f.cost_micros) {
                    (Some(a), Some(b), Some(c)) => (a, b, c),
                    _ => return Err(Error::bad("usage requires all counters")),
                };
                for v in [ci, co, cc] {
                    if !(0..=LIMIT).contains(&v) {
                        return Err(Error::bad("usage counter out of range"));
                    }
                }
                if self.input_tokens + ci > LIMIT
                    || self.output_tokens + co > LIMIT
                    || self.cost_micros + cc > LIMIT
                {
                    return Err(Error::conflict("usage exceeds event totals"));
                }
                self.input_tokens += ci;
                self.output_tokens += co;
                self.cost_micros += cc;
                self.usage_count += 1;
            }
            Kind::Verified | Kind::Failed => {
                if self.plan.is_none() {
                    return Err(Error::conflict("verification before plan"));
                }
                if self.verified.is_some() {
                    return Err(Error::conflict("verification already recorded"));
                }
                if self.expected_receipt.is_some() {
                    return Err(Error::conflict("verification blocked by awaiting sheet"));
                }
                self.verified = Some(matches!(f.kind, Kind::Verified));
                self.verification = Some(f.digest.clone());
            }
            Kind::AwaitingSheet => {
                if self.verified != Some(true) {
                    return Err(Error::conflict("awaiting sheet requires verification"));
                }
                if self.expected_receipt.is_some() {
                    return Err(Error::conflict("sheet already awaited"));
                }
                self.expected_receipt = Some(f.digest.clone());
            }
            Kind::SheetReceipt => {
                match &self.expected_receipt {
                    Some(expected) if expected == &f.digest => {}
                    Some(_) => return Err(Error::bad("receipt digest mismatch")),
                    None => {
                        return Err(Error::conflict("no expected receipt"));
                    }
                }
                self.receipt = Some(f.digest.clone());
            }
        }
        self.sequence += 1;
        Ok(())
    }
}
