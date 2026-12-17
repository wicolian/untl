//! Puts the app template's source files into the binary, so the agent can list
//! and read them without a sandbox call.
use std::{env, fs, path::Path};

fn walk(dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk(&path, out);
        } else if path.is_file() {
            out.push(path.to_string_lossy().into_owned());
        }
    }
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=sandbox/template/src");
    let root = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("sandbox/template");
    let mut paths = Vec::new();
    walk(&root.join("src"), &mut paths);
    let prefix = format!("{}/", root.to_string_lossy());
    let mut rows: Vec<(String, String)> = paths
        .into_iter()
        .filter_map(|p| Some((p.strip_prefix(&prefix)?.to_owned(), p)))
        .collect();
    rows.sort();
    let body: String = rows
        .iter()
        .map(|(short, full)| format!("    ({short:?}, include_str!({full:?})),\n"))
        .collect();
    fs::write(
        Path::new(&env::var("OUT_DIR").unwrap()).join("template.rs"),
        format!("pub static TEMPLATE: &[(&str, &str)] = &[\n{body}];\n"),
    )
    .unwrap();
}
