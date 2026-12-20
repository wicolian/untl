// The issuer signs the exact JSON bytes. No private material ships with Untl.
use aws_lc_rs::signature::{ED25519, UnparsedPublicKey};
use serde::Deserialize;
use std::{
    error::Error,
    fs::File,
    io::Read,
    sync::atomic::{AtomicBool, AtomicI64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const ISSUER: &[u8] = include_bytes!("../licensing/issuer.der");
const MAX_FILE: u64 = 4096;
const INVALID: &str = "Invalid Untl license. Install the original signed license file.";
/// The public evaluation license shipped in `licensing/evaluation.license`.
const EVALUATION_COMPANY: &str = "Public evaluation (judges and reviewers)";
static ACTIVE: AtomicBool = AtomicBool::new(false);
static EXPIRES: AtomicI64 = AtomicI64::new(0);
static EVALUATION: AtomicBool = AtomicBool::new(false);

/// True while the signed license that passed verification at startup has not expired.
pub fn active() -> bool {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    ACTIVE.load(Ordering::Relaxed) && now < EXPIRES.load(Ordering::Relaxed)
}

/// True while the active license is the free evaluation license. A commercial
/// license for a company returns false.
pub fn evaluation() -> bool {
    active() && EVALUATION.load(Ordering::Relaxed)
}

#[cfg(test)]
pub(crate) fn mark_active_for_test() {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    EXPIRES.store(now + 3600, Ordering::Relaxed);
    ACTIVE.store(true, Ordering::Relaxed);
}

#[cfg(test)]
pub(crate) fn mark_evaluation_for_test() {
    mark_active_for_test();
    EVALUATION.store(true, Ordering::Relaxed);
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Claims {
    product: String,
    company: String,
    license_id: String,
    issued_at: u64,
    expires_at: u64,
}

/// Verify before opening the database or binding the operator listener.
pub fn verify() -> Result<(), Box<dyn Error>> {
    let path = std::env::var_os("UNTL_LICENSE_FILE")
        .filter(|s| !s.is_empty())
        .ok_or("Set UNTL_LICENSE_FILE to your signed Untl license.")?;
    let mut text = String::new();
    File::open(path)
        .map_err(|_| "Cannot open UNTL_LICENSE_FILE. Check its path and permissions.")?
        .take(MAX_FILE + 1)
        .read_to_string(&mut text)
        .map_err(|_| INVALID)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let (expires, evaluation) = check(&text, ISSUER, now)?;
    EXPIRES.store(expires as i64, Ordering::Relaxed);
    EVALUATION.store(evaluation, Ordering::Relaxed);
    ACTIVE.store(true, Ordering::Relaxed);
    Ok(())
}

fn check(text: &str, issuer: &[u8], now: u64) -> Result<(u64, bool), &'static str> {
    if text.len() > MAX_FILE as usize {
        return Err(INVALID);
    }
    let (payload, encoded) = text
        .trim_end_matches(['\r', '\n'])
        .split_once('\n')
        .ok_or(INVALID)?;
    let payload = payload.trim_end_matches('\r');
    if encoded.len() != 128 || !encoded.is_ascii() {
        return Err(INVALID);
    }
    let mut signature = [0u8; 64];
    for (n, byte) in signature.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&encoded[n * 2..n * 2 + 2], 16).map_err(|_| INVALID)?;
    }
    UnparsedPublicKey::new(&ED25519, issuer)
        .verify(payload.as_bytes(), &signature)
        .map_err(|_| INVALID)?;
    let claims: Claims = serde_json::from_str(payload).map_err(|_| INVALID)?;
    if claims.product != "untl-self-host-v1"
        || claims.license_id.trim().is_empty()
        || claims.company.trim().is_empty()
        || claims.issued_at >= claims.expires_at
    {
        return Err(INVALID);
    }
    if now < claims.issued_at {
        return Err("Untl license is not active yet. Check the system clock.");
    }
    if now >= claims.expires_at {
        return Err("Untl license has expired. Install a renewed license and restart Untl.");
    }
    Ok((claims.expires_at, claims.company.trim() == EVALUATION_COMPANY))
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};

    #[test]
    fn signed_license_covers_the_customer_and_the_exact_validity_window() {
        let key = Ed25519KeyPair::generate().unwrap();
        let payload = r#"{"product":"untl-self-host-v1","company":"Sample","license_id":"sample-1","issued_at":100,"expires_at":200}"#;
        let mut file = format!("{payload}\n");
        for b in key.sign(payload.as_bytes()).as_ref() {
            use std::fmt::Write;
            write!(&mut file, "{b:02x}").unwrap();
        }
        let public = key.public_key().as_ref();
        assert!(check(&file, public, 100).is_ok());
        assert!(check(&file, public, 99).is_err());
        assert!(check(&file, public, 200).is_err());
        assert!(check(&file.replace("Sample", "Other"), public, 101).is_err());
        assert!(check(&file.replace("200", "300"), public, 201).is_err());
        assert!(check(&file, ISSUER, 100).is_err());
    }

    #[test]
    fn the_public_evaluation_license_is_recognised_and_a_company_license_is_not() {
        let text = std::fs::read_to_string("licensing/evaluation.license").unwrap();
        let (expires, evaluation) = check(&text, ISSUER, 1_797_700_000).unwrap();
        assert_eq!(expires, 1_800_256_328);
        assert!(evaluation);
        let key = Ed25519KeyPair::generate().unwrap();
        let payload = r#"{"product":"untl-self-host-v1","company":"Sample","license_id":"sample-1","issued_at":100,"expires_at":200}"#;
        let mut file = format!("{payload}\n");
        for b in key.sign(payload.as_bytes()).as_ref() {
            use std::fmt::Write;
            write!(&mut file, "{b:02x}").unwrap();
        }
        let public = key.public_key().as_ref();
        let (_, evaluation) = check(&file, public, 150).unwrap();
        assert!(!evaluation);
    }
}
