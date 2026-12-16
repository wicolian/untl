use crate::api::{Error, Outcome};
use chrono::NaiveDateTime;
const MINUTE: i64 = 60_000;
const DAY: i64 = 86_400_000;
pub fn deadline(text: &str, now: i64) -> Outcome<i64> {
    let invalid = || {
        Error::bad(
            "Use a duration from 1 minute to 30 days, such as for 2 hours, or until YYYY-MM-DD HH:MM UTC.",
        )
    };
    let lower = text
        .trim()
        .trim_end_matches(['.', ',', ';', '!', '?'])
        .to_ascii_lowercase();
    let words = lower.split_whitespace().collect::<Vec<_>>();
    let mut duration = DAY;
    if let Some(pos) = words.iter().rposition(|w| *w == "until") {
        let [date, time, "utc"] = &words[pos + 1..] else {
            return Err(invalid());
        };
        let stamp = NaiveDateTime::parse_from_str(&format!("{date} {time}"), "%Y-%m-%d %H:%M")
            .map_err(|_| invalid())?
            .and_utc()
            .timestamp_millis();
        duration = stamp.checked_sub(now).ok_or_else(invalid)?;
    } else if let Some(pos) = words.iter().rposition(|w| *w == "for") {
        let rest = &words[pos + 1..];
        if let Some(raw) = rest.first() {
            let n = raw.bytes().take_while(|b| b.is_ascii_digit()).count();
            let unit = if n > 0 && n < raw.len() {
                &raw[n..]
            } else {
                rest.get(1).copied().unwrap_or("")
            };
            let factor = match unit {
                "m" | "min" | "mins" | "minute" | "minutes" => MINUTE,
                "h" | "hr" | "hrs" | "hour" | "hours" => 60 * MINUTE,
                "d" | "day" | "days" => DAY,
                "week" | "weeks" => 7 * DAY,
                _ => 0,
            };
            if factor > 0 {
                let amount = match *raw {
                    "an" | "a" | "one" => 1,
                    "two" => 2,
                    "three" => 3,
                    _ => raw[..n].parse::<i64>().map_err(|_| invalid())?,
                };
                duration = amount.checked_mul(factor).ok_or_else(invalid)?;
            }
        }
    }
    if !(MINUTE..=30 * DAY).contains(&duration) {
        return Err(invalid());
    }
    now.checked_add(duration).ok_or_else(invalid)
}
