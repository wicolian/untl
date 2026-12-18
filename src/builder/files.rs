//! The project the agent works on: template files it can read, and the files it
//! wrote over them. Every path rule of docs/sandbox.md is checked here first, so
//! a refused write costs no sandbox call.
use std::collections::BTreeMap;

pub type Files = BTreeMap<String, String>;

const MAX_PATH: usize = 200;
const MAX_FILES: usize = 60;
/// Room for the sources in one stored version. The sandbox itself allows 2 MB.
pub const MAX_SOURCE_BYTES: usize = 300_000;
const MAX_FILE: usize = 60_000;
const EXTENSIONS: [&str; 5] = [".ts", ".tsx", ".css", ".json", ".svg"];

include!(concat!(env!("OUT_DIR"), "/template.rs"));

pub fn template(path: &str) -> Option<&'static str> {
    TEMPLATE
        .binary_search_by_key(&path, |(p, _)| p)
        .ok()
        .map(|i| TEMPLATE[i].1)
}

pub fn locked(path: &str) -> bool {
    path == "src/lib/untl.ts"
        || path.starts_with("src/components/ui/")
        || path.starts_with("src/components/blocks/")
}

/// The plain reason a path may not be written, or nothing when it may.
pub fn refuse(path: &str) -> Option<String> {
    if path.is_empty() || path.len() > MAX_PATH {
        return Some("Give a path of 1 to 200 characters.".into());
    }
    if path.contains('\\') || path.chars().any(char::is_control) {
        return Some(format!("{path:?} is not a valid path."));
    }
    if path.split('/').any(|part| matches!(part, "" | "." | "..")) {
        return Some(format!("{path} is refused: no empty, . or .. parts."));
    }
    if !path.starts_with("src/") {
        return Some(format!(
            "{path} is locked. You can only write files under src/. Packages cannot be added."
        ));
    }
    if locked(path) {
        return Some(format!(
            "{path} is locked. Use it as it is, or make your own component in src/components/."
        ));
    }
    if !EXTENSIONS.iter().any(|e| path.ends_with(e)) {
        return Some(format!("{path} must end in .ts, .tsx, .css, .json or .svg."));
    }
    None
}

/// The app's own files over the fixed template.
#[derive(Clone, Default)]
pub struct Project {
    pub files: Files,
}

impl Project {
    /// Stored files can be older than today's rules, so check them again.
    pub fn new(files: Files) -> Self {
        Self {
            files: files
                .into_iter()
                .filter(|(path, _)| refuse(path).is_none())
                .collect(),
        }
    }

    pub fn list(&self) -> String {
        let mut paths: BTreeMap<&str, (usize, &str)> = TEMPLATE
            .iter()
            .map(|(p, c)| (*p, (c.len(), if locked(p) { " (locked)" } else { "" })))
            .collect();
        for (path, content) in &self.files {
            paths.insert(path, (content.len(), " (yours)"));
        }
        paths
            .iter()
            .map(|(p, (size, note))| format!("{p} {size} bytes{note}"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    pub fn read(&self, path: &str) -> Result<String, String> {
        self.files
            .get(path)
            .cloned()
            .or_else(|| template(path).map(str::to_owned))
            .ok_or_else(|| format!("There is no file {path}. Call list_files to see the paths."))
    }

    pub fn write(&mut self, path: &str, content: &str) -> Result<(), String> {
        if let Some(reason) = refuse(path) {
            return Err(reason);
        }
        if content.len() > MAX_FILE {
            return Err(format!(
                "{path} is over 60 KB. Split it into smaller components."
            ));
        }
        let others: usize = self
            .files
            .iter()
            .filter(|(p, _)| *p != path)
            .map(|(p, c)| p.len() + c.len())
            .sum();
        if others + path.len() + content.len() > MAX_SOURCE_BYTES {
            return Err("The project is over 300 KB. Make it smaller.".into());
        }
        if !self.files.contains_key(path) && self.files.len() >= MAX_FILES {
            return Err("The project already has 60 files. Reuse one.".into());
        }
        self.files.insert(path.to_owned(), content.to_owned());
        Ok(())
    }

    pub fn edit(&mut self, path: &str, old: &str, new: &str) -> Result<(), String> {
        if let Some(reason) = refuse(path) {
            return Err(reason);
        }
        let current = self.read(path)?;
        if old.is_empty() {
            return Err("Give the exact text to replace in old.".into());
        }
        match current.matches(old).count() {
            0 => Err(format!(
                "That text is not in {path}. Call read_file and copy it exactly."
            )),
            1 => self.write(path, &current.replacen(old, new, 1)),
            n => Err(format!(
                "That text is in {path} {n} times. Add more lines around it so it matches once."
            )),
        }
    }

    pub fn delete(&mut self, path: &str) -> Result<(), String> {
        if let Some(reason) = refuse(path) {
            return Err(reason);
        }
        if self.files.remove(path).is_some() {
            return Ok(());
        }
        Err(if template(path).is_some() {
            format!("{path} is part of the template. Overwrite it instead.")
        } else {
            format!("There is no file {path}.")
        })
    }
}
