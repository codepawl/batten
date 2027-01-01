//! Zero-token repository inventory extraction backed by parallel `ignore` walks.

use crate::search::{
    build_walker, normalize_relative, search_thread_count, BINARY_PROBE_BYTES, MAX_FILE_BYTES,
};
use ignore::WalkState;
use regex::Regex;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::{Arc, Mutex, OnceLock};

pub const DEFAULT_HOTSPOT_LOC: usize = 400;
pub const DEFAULT_MAX_FILES: usize = 5000;
pub const DEFAULT_MAX_SYMBOLS_PER_FILE: usize = 32;
pub const DEFAULT_MAX_TODOS: usize = 500;
const MAX_TODO_TEXT_BYTES: usize = 240;

#[derive(Debug, Clone, Copy)]
pub struct InventoryOptions {
    pub hotspot_loc: usize,
    pub max_files: usize,
    pub max_symbols_per_file: usize,
    pub max_todos: usize,
}

impl InventoryOptions {
    pub fn normalized(self) -> Self {
        Self {
            hotspot_loc: self.hotspot_loc.max(1),
            max_files: self.max_files.max(1),
            max_symbols_per_file: self.max_symbols_per_file,
            max_todos: self.max_todos,
        }
    }
}

impl Default for InventoryOptions {
    fn default() -> Self {
        Self { hotspot_loc: DEFAULT_HOTSPOT_LOC, max_files: DEFAULT_MAX_FILES, max_symbols_per_file: DEFAULT_MAX_SYMBOLS_PER_FILE, max_todos: DEFAULT_MAX_TODOS }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditInventory { pub root: String, pub hotspot_threshold_loc: usize, pub summary: InventorySummary, pub tree: Vec<TreeDirSummary>, pub files: Vec<InventoryFileEntry>, pub hotspots: Vec<InventoryHotspot>, pub todos: Vec<InventoryTodo> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InventorySummary { pub total_files: usize, pub total_loc: usize, pub total_bytes: u64, pub hotspot_count: usize, pub todo_count: usize, pub truncated: bool, pub languages: BTreeMap<String, LanguageSummary> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageSummary { pub files: usize, pub loc: usize }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeDirSummary { pub dir: String, pub file_count: usize, pub total_loc: usize, pub hotspot_count: usize }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryFileEntry { pub path: String, pub dir: String, pub loc: usize, pub bytes: u64, pub language: String, pub is_hotspot: bool, pub symbols: Vec<InventorySymbol> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InventorySymbol { pub name: String, pub kind: String, pub line: usize }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryHotspot { pub path: String, pub loc: usize, pub bytes: u64, pub language: String }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryTodo { pub file: String, pub line: usize, pub kind: String, pub text: String }

struct ScannedFile {
    entry: InventoryFileEntry,
    todos: Vec<InventoryTodo>,
}

struct SymbolMatchers {
    ts: Vec<(Regex, &'static str)>,
    rust: Vec<(Regex, &'static str)>,
    py_def: Regex,
    py_class: Regex,
    go_func: Regex,
    go_type: Regex,
    todo_comment: Regex,
    todo_tag: Regex,
}

fn compile(pattern: &str) -> Regex {
    Regex::new(pattern).expect("valid static regex")
}

fn matchers() -> &'static SymbolMatchers {
    static MATCHERS: OnceLock<SymbolMatchers> = OnceLock::new();
    MATCHERS.get_or_init(|| SymbolMatchers {
        ts: vec![
            (compile(r"^\s*export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)"), "function"),
            (compile(r"^\s*export\s+(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)"), "class"),
            (compile(r"^\s*export\s+(?:type\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)"), "interface"),
            (compile(r"^\s*export\s+type\s+([A-Za-z_$][A-Za-z0-9_$]*)"), "type"),
            (compile(r"^\s*export\s+(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)"), "enum"),
            (compile(r"^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)"), "const"),
            (compile(r"^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)"), "function"),
            (compile(r"^(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)"), "class"),
        ],
        rust: vec![
            (compile(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)"), "fn"),
            (compile(r"^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][A-Za-z0-9_]*)"), "struct"),
            (compile(r"^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_][A-Za-z0-9_]*)"), "enum"),
            (compile(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_][A-Za-z0-9_]*)"), "trait"),
            (compile(r"^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)"), "mod"),
            (compile(r"^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_][A-Za-z0-9_]*)"), "type"),
            (compile(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+([A-Za-z_][A-Za-z0-9_]*)"), "const"),
            (compile(r"^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[A-Za-z_][A-Za-z0-9_:<>]*\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)"), "impl"),
        ],
        py_def: compile(r"^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)"),
        py_class: compile(r"^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)"),
        go_func: compile(r"^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)"),
        go_type: compile(r"^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b"),
        todo_comment: compile(r"(?://|#|/\*|\*|<!--|--)\s*\b(TODO|FIXME|HACK|XXX)\b(?:\([^)]*\))?:?\s*(.*)"),
        todo_tag: compile(r"^\s*\b(TODO|FIXME|HACK|XXX):(?:\([^)]*\))?\s*(.*)"),
    })
}

fn infer_language(rel_path: &str) -> &'static str {
    let file_name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    let lower_name = file_name.to_ascii_lowercase();
    if lower_name == "dockerfile" || lower_name.starts_with("dockerfile.") {
        return "docker";
    }
    if lower_name == "makefile" {
        return "makefile";
    }
    let Some((_, ext)) = lower_name.rsplit_once('.') else {
        return "other";
    };
    match ext {
        "ts" | "tsx" | "mts" | "cts" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "rs" => "rust",
        "py" | "pyi" => "python",
        "go" => "go",
        "json" | "jsonc" => "json",
        "toml" => "toml",
        "yaml" | "yml" => "yaml",
        "md" | "mdx" => "markdown",
        "css" | "scss" | "less" => "css",
        "html" | "htm" => "html",
        "sql" => "sql",
        "sh" | "bash" | "zsh" => "shell",
        "ps1" | "psm1" => "powershell",
        "c" | "h" => "c",
        "cc" | "cpp" | "cxx" | "hpp" | "hh" => "cpp",
        "java" => "java",
        "rb" => "ruby",
        "php" => "php",
        "swift" => "swift",
        "kt" | "kts" => "kotlin",
        "cs" => "csharp",
        "txt" => "text",
        _ => "other",
    }
}

fn extract_dir(rel_path: &str) -> String {
    match rel_path.rfind('/') {
        Some(idx) if idx > 0 => rel_path[..idx].to_string(),
        _ => ".".to_string(),
    }
}

fn clean_todo_text(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches("*/").trim_end_matches("-->").trim();
    if trimmed.len() <= MAX_TODO_TEXT_BYTES {
        return trimmed.to_string();
    }
    let mut end = MAX_TODO_TEXT_BYTES;
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...", &trimmed[..end])
}

fn first_match(pairs: &[(Regex, &'static str)], line: &str, line_num: usize) -> Option<InventorySymbol> {
    for (regex, kind) in pairs {
        if let Some(name) = regex.captures(line).and_then(|c| c.get(1)) {
            return Some(InventorySymbol {
                name: name.as_str().to_string(),
                kind: (*kind).to_string(),
                line: line_num,
            });
        }
    }
    None
}

fn extract_symbol(language: &str, line: &str, line_num: usize) -> Option<InventorySymbol> {
    let m = matchers();
    match language {
        "typescript" | "javascript" => first_match(&m.ts, line, line_num),
        "rust" => first_match(&m.rust, line, line_num),
        "python" => {
            if let Some(name) = m.py_def.captures(line).and_then(|c| c.get(1)) {
                return Some(InventorySymbol { name: name.as_str().into(), kind: "def".into(), line: line_num });
            }
            m.py_class.captures(line).and_then(|c| c.get(1)).map(|name| InventorySymbol {
                name: name.as_str().into(),
                kind: "class".into(),
                line: line_num,
            })
        }
        "go" => {
            if let Some(name) = m.go_func.captures(line).and_then(|c| c.get(1)) {
                return Some(InventorySymbol { name: name.as_str().into(), kind: "func".into(), line: line_num });
            }
            m.go_type.captures(line).and_then(|c| Some((c.get(1)?, c.get(2)?))).map(|(name, kind)| InventorySymbol {
                name: name.as_str().into(),
                kind: kind.as_str().into(),
                line: line_num,
            })
        }
        _ => None,
    }
}

fn extract_todo(rel_path: &str, line: &str, line_num: usize) -> Option<InventoryTodo> {
    let m = matchers();
    let caps = m.todo_comment.captures(line).or_else(|| m.todo_tag.captures(line))?;
    let kind = caps.get(1)?.as_str().to_string();
    let raw_text = caps.get(2).map(|v| v.as_str()).unwrap_or("");
    Some(InventoryTodo {
        file: rel_path.to_string(),
        line: line_num,
        kind,
        text: clean_todo_text(raw_text),
    })
}

fn scan_single_file(
    rel_path: &str,
    full_path: &Path,
    hotspot_loc: usize,
    max_symbols_per_file: usize,
) -> Option<ScannedFile> {
    let metadata = fs::metadata(full_path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
        return None;
    }
    let bytes = fs::read(full_path).ok()?;
    let probe_len = bytes.len().min(BINARY_PROBE_BYTES);
    if bytes[..probe_len].contains(&0) {
        return None;
    }
    let content = std::str::from_utf8(&bytes).ok()?;

    let language = infer_language(rel_path).to_string();
    let dir = extract_dir(rel_path);
    let mut loc = 0usize;
    let mut symbols = Vec::new();
    let mut todos = Vec::new();

    for (idx, line) in content.lines().enumerate() {
        loc += 1;
        let line_num = idx + 1;
        if symbols.len() < max_symbols_per_file {
            if let Some(symbol) = extract_symbol(&language, line, line_num) {
                symbols.push(symbol);
            }
        }
        if let Some(todo) = extract_todo(rel_path, line, line_num) {
            todos.push(todo);
        }
    }

    Some(ScannedFile {
        entry: InventoryFileEntry {
            path: rel_path.to_string(),
            dir,
            loc,
            bytes: metadata.len(),
            language,
            is_hotspot: loc >= hotspot_loc,
            symbols,
        },
        todos,
    })
}

fn collect_candidate_paths(root: &Path) -> Vec<(String, PathBuf)> {
    let root_owned = Arc::new(root.to_path_buf());
    let candidates = Arc::new(Mutex::new(Vec::<(String, PathBuf)>::new()));
    build_walker(root)
        .threads(search_thread_count())
        .build_parallel()
        .run(|| {
            let root_ref = Arc::clone(&root_owned);
            let candidates_ref = Arc::clone(&candidates);
            Box::new(move |entry_result| {
                let Ok(entry) = entry_result else {
                    return WalkState::Continue;
                };
                if entry.file_type().is_some_and(|kind| kind.is_file()) {
                    let full_path = entry.path().to_path_buf();
                    let rel = normalize_relative(&root_ref, &full_path);
                    if let Ok(mut guard) = candidates_ref.lock() {
                        guard.push((rel, full_path));
                    }
                }
                WalkState::Continue
            })
        });

    let mut collected = match candidates.lock() {
        Ok(mut guard) => std::mem::take(&mut *guard),
        Err(poisoned) => std::mem::take(&mut *poisoned.into_inner()),
    };
    collected.sort_by(|left, right| left.0.cmp(&right.0));
    collected
}

fn scan_batch_parallel(
    batch: &[(String, PathBuf)],
    hotspot_loc: usize,
    max_symbols_per_file: usize,
) -> Vec<Option<ScannedFile>> {
    if batch.is_empty() {
        return Vec::new();
    }
    let thread_count = search_thread_count().min(batch.len()).max(1);
    let chunk_size = batch.len().div_ceil(thread_count);
    let mut results: Vec<Option<ScannedFile>> = Vec::with_capacity(batch.len());

    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for chunk in batch.chunks(chunk_size) {
            handles.push(scope.spawn(move || {
                chunk
                    .iter()
                    .map(|(rel, path)| scan_single_file(rel, path, hotspot_loc, max_symbols_per_file))
                    .collect::<Vec<_>>()
            }));
        }
        for handle in handles {
            if let Ok(part) = handle.join() {
                results.extend(part);
            }
        }
    });
    results
}

pub fn collect_inventory(root: &Path, options: InventoryOptions) -> Result<AuditInventory, String> {
    let options = options.normalized();
    let meta = fs::metadata(root)
        .map_err(|err| format!("failed to access root '{}': {err}", root.display()))?;
    if !meta.is_dir() {
        return Err(format!("root '{}' is not a directory", root.display()));
    }

    let candidates = collect_candidate_paths(root);
    let mut files: Vec<InventoryFileEntry> = Vec::new();
    let mut all_todos: Vec<InventoryTodo> = Vec::new();
    let mut file_truncated = false;
    let mut offset = 0usize;

    while offset < candidates.len() && files.len() < options.max_files {
        let needed = options.max_files - files.len();
        let end = (offset + needed).min(candidates.len());
        for scanned in scan_batch_parallel(&candidates[offset..end], options.hotspot_loc, options.max_symbols_per_file)
            .into_iter()
            .flatten()
        {
            files.push(scanned.entry);
            all_todos.extend(scanned.todos);
        }
        offset = end;
    }

    while offset < candidates.len() {
        let (rel, path) = &candidates[offset];
        offset += 1;
        if scan_single_file(rel, path, options.hotspot_loc, 0).is_some() {
            file_truncated = true;
            break;
        }
    }

    files.sort_by(|left, right| left.path.cmp(&right.path));
    all_todos.sort_by(|left, right| left.file.cmp(&right.file).then_with(|| left.line.cmp(&right.line)));

    let mut todo_truncated = false;
    if all_todos.len() > options.max_todos {
        all_todos.truncate(options.max_todos);
        todo_truncated = true;
    }

    let mut total_loc = 0usize;
    let mut total_bytes = 0u64;
    let mut languages: BTreeMap<String, LanguageSummary> = BTreeMap::new();
    let mut tree_map: BTreeMap<String, (usize, usize, usize)> = BTreeMap::new();
    let mut hotspots: Vec<InventoryHotspot> = Vec::new();

    for entry in &files {
        total_loc += entry.loc;
        total_bytes += entry.bytes;
        let lang = languages.entry(entry.language.clone()).or_insert(LanguageSummary { files: 0, loc: 0 });
        lang.files += 1;
        lang.loc += entry.loc;

        let dir_stats = tree_map.entry(entry.dir.clone()).or_insert((0, 0, 0));
        dir_stats.0 += 1;
        dir_stats.1 += entry.loc;
        if entry.is_hotspot {
            dir_stats.2 += 1;
            hotspots.push(InventoryHotspot {
                path: entry.path.clone(),
                loc: entry.loc,
                bytes: entry.bytes,
                language: entry.language.clone(),
            });
        }
    }

    hotspots.sort_by(|left, right| right.loc.cmp(&left.loc).then_with(|| left.path.cmp(&right.path)));
    let tree = tree_map
        .into_iter()
        .map(|(dir, (file_count, total_loc, hotspot_count))| TreeDirSummary { dir, file_count, total_loc, hotspot_count })
        .collect();

    Ok(AuditInventory {
        root: root.to_string_lossy().replace('\\', "/"),
        hotspot_threshold_loc: options.hotspot_loc,
        summary: InventorySummary {
            total_files: files.len(),
            total_loc,
            total_bytes,
            hotspot_count: hotspots.len(),
            todo_count: all_todos.len(),
            truncated: file_truncated || todo_truncated,
            languages,
        },
        tree,
        files,
        hotspots,
        todos: all_todos,
    })
}

fn parse_usize_flag(args: &[String], cursor: usize, flag: &str) -> Result<usize, ExitCode> {
    let Some(value) = args.get(cursor + 1) else {
        eprintln!("missing value for {flag}");
        return Err(ExitCode::from(2));
    };
    value.parse::<usize>().map_err(|_| { eprintln!("invalid {flag} '{value}'"); ExitCode::from(2) })
}

pub fn run_inventory(args: &[String]) -> ExitCode {
    let mut root: Option<PathBuf> = None;
    let mut options = InventoryOptions::default();
    let mut cursor = 0usize;

    while cursor < args.len() {
        match args[cursor].as_str() {
            "--root" => {
                let Some(value) = args.get(cursor + 1) else { eprintln!("missing value for --root"); return ExitCode::from(2); };
                root = Some(PathBuf::from(value));
                cursor += 2;
            }
            "--hotspot-loc" => { options.hotspot_loc = match parse_usize_flag(args, cursor, "--hotspot-loc") { Ok(v) => v.max(1), Err(c) => return c }; cursor += 2; }
            "--max-files" => { options.max_files = match parse_usize_flag(args, cursor, "--max-files") { Ok(v) => v.max(1), Err(c) => return c }; cursor += 2; }
            "--max-symbols" => { options.max_symbols_per_file = match parse_usize_flag(args, cursor, "--max-symbols") { Ok(v) => v, Err(c) => return c }; cursor += 2; }
            "--max-todos" => { options.max_todos = match parse_usize_flag(args, cursor, "--max-todos") { Ok(v) => v, Err(c) => return c }; cursor += 2; }
            flag => { eprintln!("unknown option for inventory: {flag}"); return ExitCode::from(2); }
        }
    }

    let Some(root_dir) = root else { eprintln!("missing required flag --root"); return ExitCode::from(2); };
    match collect_inventory(&root_dir, options) {
        Ok(inventory) => { println!("{}", serde_json::to_string(&inventory).unwrap_or_default()); ExitCode::SUCCESS }
        Err(message) => { eprintln!("{message}"); ExitCode::from(1) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        let path = std::env::temp_dir().join(format!("batten-inventory-{label}-{nanos}"));
        fs::create_dir_all(&path).expect("create temp dir");
        path
    }

    #[test]
    fn collects_tree_loc_hotspots_symbols_and_todos_respecting_filters() {
        let root = make_temp_dir("basic");
        fs::create_dir_all(root.join("src/nested")).unwrap();
        fs::create_dir_all(root.join("node_modules/dep")).unwrap();
        fs::write(root.join(".gitignore"), "ignored.ts\n").unwrap();
        fs::write(root.join("root.ts"), "// TODO: top level item\nexport function greet(name: string) {\n  return name;\n}\n").unwrap();
        fs::write(root.join("src/lib.rs"), "pub struct Engine;\npub async fn run_step() {}\n// FIXME(core): handle retry\n").unwrap();
        fs::write(root.join("src/nested/mod.py"), "class Worker:\n    pass\n# HACK: fallback path\ndef run_worker():\n    return 1\n").unwrap();
        fs::write(root.join("src/nested/server.go"), "package main\ntype Config struct{}\nfunc (c *Config) Boot() {}\n").unwrap();
        let hotspot = (1..=6).map(|i| format!("export const line{i} = {i};\n")).collect::<String>();
        fs::write(root.join("src/big.ts"), hotspot).unwrap();
        fs::write(root.join("ignored.ts"), "export const nope = 1;\n").unwrap();
        fs::write(root.join("node_modules/dep/index.ts"), "export const dep = 1;\n").unwrap();
        fs::write(root.join("src/blob.bin"), b"abc\0\x01\x02").unwrap();
        fs::write(root.join("src/huge.ts"), vec![b'a'; (MAX_FILE_BYTES as usize) + 128]).unwrap();
        fs::write(root.join("src/bad_utf8.txt"), [0xff, 0xfe, 0xfd]).unwrap();

        let inv = collect_inventory(&root, InventoryOptions { hotspot_loc: 6, max_files: 5000, max_symbols_per_file: 32, max_todos: 500 }).expect("inventory ok");
        assert!(!inv.summary.truncated);
        assert_eq!(inv.hotspot_threshold_loc, 6);
        assert_eq!(inv.summary.total_files, 6);
        assert_eq!(inv.summary.hotspot_count, 1);
        assert_eq!(inv.summary.todo_count, 3);
        assert_eq!(inv.hotspots[0].path, "src/big.ts");
        assert_eq!(inv.hotspots[0].loc, 6);

        let paths: Vec<&str> = inv.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, vec![".gitignore", "root.ts", "src/big.ts", "src/lib.rs", "src/nested/mod.py", "src/nested/server.go"]);
        assert_eq!(inv.files[1].symbols[0].name, "greet");
        assert_eq!(inv.files[3].symbols.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), vec!["Engine", "run_step"]);
        assert_eq!(inv.files[4].symbols.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), vec!["Worker", "run_worker"]);
        assert_eq!(inv.files[5].symbols.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), vec!["Config", "Boot"]);
        assert_eq!(inv.todos.iter().map(|t| (t.file.as_str(), t.kind.as_str())).collect::<Vec<_>>(), vec![("root.ts", "TODO"), ("src/lib.rs", "FIXME"), ("src/nested/mod.py", "HACK")]);
        assert_eq!(inv.tree.iter().find(|t| t.dir == ".").unwrap().file_count, 2);
        assert_eq!(inv.tree.iter().find(|t| t.dir == "src").unwrap().hotspot_count, 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn enforces_max_files_max_symbols_and_max_todos_caps() {
        let root = make_temp_dir("caps");
        fs::write(root.join("a.ts"), "// TODO: first\n// XXX: second\nexport const s1 = 1;\nexport const s2 = 2;\nexport const s3 = 3;\n").unwrap();
        fs::write(root.join("b.ts"), "// FIXME: third\nexport const b1 = 1;\n").unwrap();
        fs::write(root.join("c.ts"), "export const c1 = 1;\n").unwrap();

        let capped_files = collect_inventory(&root, InventoryOptions { hotspot_loc: 400, max_files: 2, max_symbols_per_file: 2, max_todos: 50 }).expect("ok");
        assert!(capped_files.summary.truncated);
        assert_eq!(capped_files.files.len(), 2);
        assert_eq!(capped_files.files[0].symbols.len(), 2);

        let capped_todos = collect_inventory(&root, InventoryOptions { hotspot_loc: 400, max_files: 50, max_symbols_per_file: 10, max_todos: 2 }).expect("ok");
        assert!(capped_todos.summary.truncated);
        assert_eq!(capped_todos.todos.len(), 2);
        assert_eq!(capped_todos.summary.todo_count, 2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cli_flag_validation_returns_expected_exit_codes() {
        assert_eq!(run_inventory(&[]), ExitCode::from(2));
        assert_eq!(run_inventory(&["--root".into(), "dir".into(), "--bogus".into()]), ExitCode::from(2));
        assert_eq!(run_inventory(&["--root".into(), "dir".into(), "--max-files".into(), "abc".into()]), ExitCode::from(2));
        assert_eq!(run_inventory(&["--root".into(), "/definitely/nonexistent/batten-inv-path".into()]), ExitCode::from(1));
    }

    #[test]
    fn clamps_zero_hotspot_loc_and_max_files_to_at_least_one() {
        let root = make_temp_dir("clamp");
        fs::write(root.join("a.ts"), "export const a = 1;\n").unwrap();
        fs::write(root.join("b.ts"), "export const b = 2;\n").unwrap();
        let inv = collect_inventory(&root, InventoryOptions { hotspot_loc: 0, max_files: 0, max_symbols_per_file: 0, max_todos: 0 }).expect("ok");
        assert_eq!(inv.hotspot_threshold_loc, 1);
        assert_eq!(inv.files.len(), 1);
        assert!(inv.summary.truncated);
        assert_eq!(inv.hotspots.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }
}
