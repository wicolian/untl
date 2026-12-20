//! Content-addressed vendor files: vetted packages and heavy kit libraries
//! (such as three.js) are built by the sandbox into one immutable script per
//! package, served from the app's own origin at `/vendor/<name>@<version>-<sha256>.js`.
//! The page loads them with Subresource Integrity and keeps only the app's own code.
//!
//! Local servers keep them in `UNTL_VENDOR_DIR` (default `.untl/vendor`).
//! Hosted layout (documented adapter, not wired on this server yet):
//!   s3://<bucket>/vendor/<file>   written when a build returns the file
//! and the runtime image mounts or downloads them to `/opt/untl/vendor`, served
//! by the runtime at `/vendor/<file>` with `cache-control: immutable`.
use axum::{
    extract::Path,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::Engine as _;
use serde::Deserialize;
use sha2::{Digest, Sha256, Sha384};
use std::path::{Path as FsPath, PathBuf};

#[derive(Clone, Debug, Deserialize)]
#[allow(dead_code)]
pub struct VendorFile {
    pub name: String,
    pub version: String,
    pub file: String,
    pub sha256: String,
    pub integrity: String,
    #[serde(default)]
    pub url: String,
    pub code: String,
}

pub fn dir() -> PathBuf {
    std::env::var_os("UNTL_VENDOR_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(".untl/vendor"))
}

/// A safe vendor file name: no paths, ends in .js, and names its sha256.
pub fn file_ok(file: &str) -> bool {
    if file.is_empty() || file.len() > 220 || !file.ends_with(".js") {
        return false;
    }
    if file.contains("..") || file.contains('/') || file.contains('\\') || file.chars().any(|c| c.is_control()) {
        return false;
    }
    let Some(stem) = file.strip_suffix(".js") else { return false };
    let Some((_, hash)) = stem.rsplit_once('-') else { return false };
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Check one vendor file from a sandbox reply against its hashes, then store it
/// in `dir`. Returns the file name. Content-addressed, so an existing file is kept.
pub fn store(dir: &FsPath, file: &VendorFile) -> Result<(), String> {
    if !file_ok(&file.file) {
        return Err("The build returned an invalid vendor file name.".into());
    }
    let digest = Sha256::digest(file.code.as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    if hex != file.sha256.to_lowercase() || !file.file.ends_with(&format!("-{hex}.js")) {
        return Err(format!("The vendor file {} does not match its sha256.", file.file));
    }
    let integrity = format!("sha384-{}", base64::engine::general_purpose::STANDARD.encode(Sha384::digest(file.code.as_bytes())));
    if integrity != file.integrity {
        return Err(format!("The vendor file {} does not match its integrity hash.", file.file));
    }
    let target = dir.join(&file.file);
    if target.is_file() {
        return Ok(());
    }
    std::fs::create_dir_all(dir).map_err(|_| "The vendor folder could not be made.".to_string())?;
    let temp = dir.join(format!(".tmp-{}-{}", file.file, crate::model::token()));
    std::fs::write(&temp, file.code.as_bytes()).map_err(|_| "The vendor file could not be stored.".to_string())?;
    match std::fs::rename(&temp, &target) {
        Ok(()) => Ok(()),
        Err(_) if target.is_file() => {
            let _ = std::fs::remove_file(&temp);
            Ok(())
        }
        Err(_) => {
            let _ = std::fs::remove_file(&temp);
            Err("The vendor file could not be stored.".into())
        }
    }
}

/// Store every vendor file a build returned.
pub fn store_all(files: &[VendorFile]) -> Result<(), String> {
    let dir = dir();
    for file in files {
        store(&dir, file)?;
    }
    Ok(())
}

/// `GET /vendor/<file>`: immutable, same-origin, no secrets. CORS is open so
/// an opaque-origin sandboxed frame can verify Subresource Integrity.
pub async fn serve(Path(file): Path<String>) -> Response {
    if !file_ok(&file) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let path = dir().join(&file);
    let Ok(bytes) = tokio::fs::read(path).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    (
        [
            (header::CONTENT_TYPE, "text/javascript; charset=utf-8".to_string()),
            (header::CACHE_CONTROL, "public, max-age=31536000, immutable".to_string()),
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        bytes,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hashes(code: &str) -> (String, String) {
        let sha256: String = Sha256::digest(code.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
        let integrity = format!("sha384-{}", base64::engine::general_purpose::STANDARD.encode(Sha384::digest(code.as_bytes())));
        (sha256, integrity)
    }

    #[test]
    fn vendor_files_are_content_addressed_and_bad_hashes_or_names_are_refused() {
        assert!(file_ok(&format!("three@0.187.0-{}.js", "a".repeat(64))));
        assert!(file_ok(&format!("@scope__pkg@1.0.0-{}.js", "b".repeat(64))));
        assert!(!file_ok("../x.js"));
        assert!(!file_ok("three@0.187.0-abc.js"));
        assert!(!file_ok(&format!("three@0.187.0-{}.js/..", "a".repeat(64))));
        let code = "window.__untlVendor={three:{}};";
        let (sha256, integrity) = hashes(code);
        let file = format!("three@0.187.0-{sha256}.js");
        let dir = std::env::temp_dir().join(format!("untl-vendor-{}", crate::model::token()));
        let good = VendorFile {
            name: "three".into(),
            version: "0.187.0".into(),
            file: file.clone(),
            sha256: sha256.clone(),
            integrity: integrity.clone(),
            url: format!("/vendor/{file}"),
            code: code.into(),
        };
        store(&dir, &good).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join(&file)).unwrap(), code);
        // A different body under the same name is refused.
        let mut bad = good.clone();
        bad.code = "alert(1)".into();
        assert!(store(&dir, &bad).is_err());
        let mut bad_integrity = good.clone();
        bad_integrity.integrity = "sha384-wrong".into();
        assert!(store(&dir, &bad_integrity).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
