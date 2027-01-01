//! Native repository glob and grep backed by parallel `ignore` walks and `regex`.

use ignore::{WalkBuilder, WalkState};
use regex::RegexBuilder;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

pub(crate) const SKIP_DIR_NAMES: &[&str] = &[".git", "node_modules", ".next", "dist", "target", ".worktrees"];
pub(crate) const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const BINARY_PROBE_BYTES: usize = 4096;
const DEFAULT_LIMIT: usize = 200;
const MAX_LIMIT: usize = 2000;
const MAX_SEARCH_THREADS: usize = 8;

#[derive(Serialize)]
struct GlobOutput {
    files: Vec<String>,
    truncated: bool,
}

#[derive(Serialize)]
struct GrepOutput {
    matches: Vec<String>,
    truncated: bool,
}

pub(crate) fn search_thread_count() -> usize {
    std::thread::available_parallelism()
        .map(|count| count.get().min(MAX_SEARCH_THREADS))
        .unwrap_or(4)
        .max(2)
}

pub(crate) fn normalize_relative(root: &Path, candidate: &Path) -> String {
    let relative = candidate.strip_prefix(root).unwrap_or(candidate);
    relative.to_string_lossy().replace('\\', "/")
}

fn glob_to_regex(pattern: &str) -> Result<regex::Regex, regex::Error> {
    let normalized = pattern.replace('\\', "/");
    let chars: Vec<char> = normalized.chars().collect();
    let mut source = String::from("^");
    let mut index = 0;

    while index < chars.len() {
        let current = chars[index];
        let next = chars.get(index + 1).copied();
        if current == '*' && next == Some('*') {
            if chars.get(index + 2).copied() == Some('/') {
                source.push_str("(?:.*/)?");
                index += 3;
            } else {
                source.push_str(".*");
                index += 2;
            }
            continue;
        }
        if current == '*' {
            source.push_str("[^/]*");
        } else if current == '?' {
            source.push_str("[^/]");
        } else if ".+^${}()|[]\\".contains(current) {
            source.push('\\');
            source.push(current);
        } else {
            source.push(current);
        }
        index += 1;
    }
    source.push('$');
    RegexBuilder::new(&source).case_insensitive(true).build()
}

pub(crate) fn build_walker(root: &Path) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .require_git(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let file_type = entry.file_type();
            if file_type.is_some_and(|kind| kind.is_dir()) {
                let name = entry.file_name().to_string_lossy();
                return !SKIP_DIR_NAMES.iter().any(|skipped| *skipped == name);
            }
            true
        });
    builder
}

fn scan_file_lines(
    root: &Path,
    file_path: &Path,
    matcher: &regex::Regex,
    remaining_budget: usize,
) -> (Vec<String>, bool) {
    if remaining_budget == 0 {
        return (Vec::new(), false);
    }
    let Ok(metadata) = fs::metadata(file_path) else {
        return (Vec::new(), false);
    };
    if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
        return (Vec::new(), false);
    }
    let Ok(bytes) = fs::read(file_path) else {
        return (Vec::new(), false);
    };
    let probe_len = bytes.len().min(BINARY_PROBE_BYTES);
    if bytes[..probe_len].contains(&0) {
        return (Vec::new(), false);
    }
    let Ok(content) = std::str::from_utf8(&bytes) else {
        return (Vec::new(), false);
    };

    let rel = normalize_relative(root, file_path);
    let mut local_matches = Vec::new();
    let mut hit_cap = false;

    for (line_index, line) in content.lines().enumerate() {
        if matcher.is_match(line) {
            if local_matches.len() >= remaining_budget {
                hit_cap = true;
                break;
            }
            let trimmed_line = if line.len() > 240 {
                let mut end = 240;
                while end > 0 && !line.is_char_boundary(end) {
                    end -= 1;
                }
                format!("{}...", &line[..end])
            } else {
                line.to_string()
            };
            local_matches.push(format!("{rel}:{}:{trimmed_line}", line_index + 1));
        }
    }

    (local_matches, hit_cap)
}

pub fn collect_glob(root: &Path, pattern: &str, limit: usize) -> Result<(Vec<String>, bool), String> {
    let matcher =
        Arc::new(glob_to_regex(pattern).map_err(|error| format!("invalid glob pattern: {error}"))?);
    let capped_limit = limit.clamp(1, MAX_LIMIT);
    let root_owned = Arc::new(root.to_path_buf());
    let files = Arc::new(Mutex::new(Vec::<String>::new()));
    let hit_count = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));

    build_walker(root)
        .threads(search_thread_count())
        .build_parallel()
        .run(|| {
            let matcher_ref = Arc::clone(&matcher);
            let root_ref = Arc::clone(&root_owned);
            let files_ref = Arc::clone(&files);
            let count_ref = Arc::clone(&hit_count);
            let truncated_ref = Arc::clone(&truncated);
            Box::new(move |entry_result| {
                if count_ref.load(Ordering::Relaxed) >= capped_limit {
                    truncated_ref.store(true, Ordering::Relaxed);
                    return WalkState::Quit;
                }
                let Ok(entry) = entry_result else {
                    return WalkState::Continue;
                };
                if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                    return WalkState::Continue;
                }
                let rel = normalize_relative(&root_ref, entry.path());
                if matcher_ref.is_match(&rel) {
                    let prev = count_ref.fetch_add(1, Ordering::Relaxed);
                    if prev >= capped_limit {
                        truncated_ref.store(true, Ordering::Relaxed);
                        return WalkState::Quit;
                    }
                    if let Ok(mut guard) = files_ref.lock() {
                        guard.push(rel);
                    }
                }
                WalkState::Continue
            })
        });

    let mut collected = match files.lock() {
        Ok(mut guard) => std::mem::take(&mut *guard),
        Err(poisoned) => std::mem::take(&mut *poisoned.into_inner()),
    };
    collected.sort();
    let mut was_truncated = truncated.load(Ordering::Relaxed);
    if collected.len() > capped_limit {
        collected.truncate(capped_limit);
        was_truncated = true;
    }
    Ok((collected, was_truncated))
}

pub fn collect_grep(
    root: &Path,
    target_path: &Path,
    pattern: &str,
    case_sensitive: bool,
    limit: usize,
) -> Result<(Vec<String>, bool), String> {
    let matcher = Arc::new(
        RegexBuilder::new(pattern)
            .case_insensitive(!case_sensitive)
            .build()
            .map_err(|error| format!("invalid regex pattern: {error}"))?,
    );
    let capped_limit = limit.clamp(1, MAX_LIMIT);

    if target_path.is_file() {
        let (matches, hit_cap) = scan_file_lines(root, target_path, &matcher, capped_limit);
        return Ok((matches, hit_cap));
    }

    let root_owned = Arc::new(root.to_path_buf());
    let matches = Arc::new(Mutex::new(Vec::<String>::new()));
    let hit_count = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));

    build_walker(target_path)
        .threads(search_thread_count())
        .build_parallel()
        .run(|| {
            let matcher_ref = Arc::clone(&matcher);
            let root_ref = Arc::clone(&root_owned);
            let matches_ref = Arc::clone(&matches);
            let count_ref = Arc::clone(&hit_count);
            let truncated_ref = Arc::clone(&truncated);
            Box::new(move |entry_result| {
                let current_count = count_ref.load(Ordering::Relaxed);
                if current_count >= capped_limit {
                    truncated_ref.store(true, Ordering::Relaxed);
                    return WalkState::Quit;
                }
                let Ok(entry) = entry_result else {
                    return WalkState::Continue;
                };
                if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                    return WalkState::Continue;
                }
                let remaining = capped_limit.saturating_sub(current_count);
                let (file_matches, hit_cap) =
                    scan_file_lines(&root_ref, entry.path(), &matcher_ref, remaining);
                if hit_cap {
                    truncated_ref.store(true, Ordering::Relaxed);
                }
                if !file_matches.is_empty() {
                    let added = file_matches.len();
                    count_ref.fetch_add(added, Ordering::Relaxed);
                    if let Ok(mut guard) = matches_ref.lock() {
                        guard.extend(file_matches);
                    }
                }
                if count_ref.load(Ordering::Relaxed) >= capped_limit {
                    if hit_cap {
                        return WalkState::Quit;
                    }
                }
                WalkState::Continue
            })
        });

    let mut collected = match matches.lock() {
        Ok(mut guard) => std::mem::take(&mut *guard),
        Err(poisoned) => std::mem::take(&mut *poisoned.into_inner()),
    };
    collected.sort();
    let mut was_truncated = truncated.load(Ordering::Relaxed);
    if collected.len() > capped_limit {
        collected.truncate(capped_limit);
        was_truncated = true;
    }
    Ok((collected, was_truncated))
}

pub fn run_glob(args: &[String]) -> ExitCode {
    let mut root: Option<PathBuf> = None;
    let mut pattern: Option<String> = None;
    let mut limit = DEFAULT_LIMIT;
    let mut cursor = 0;

    while cursor < args.len() {
        match args[cursor].as_str() {
            "--root" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --root");
                    return ExitCode::from(2);
                };
                root = Some(PathBuf::from(value));
                cursor += 2;
            }
            "--pattern" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --pattern");
                    return ExitCode::from(2);
                };
                pattern = Some(value.clone());
                cursor += 2;
            }
            "--limit" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --limit");
                    return ExitCode::from(2);
                };
                match value.parse::<usize>() {
                    Ok(parsed) => limit = parsed,
                    Err(_) => {
                        eprintln!("invalid --limit '{value}'");
                        return ExitCode::from(2);
                    }
                }
                cursor += 2;
            }
            flag => {
                eprintln!("unknown option for glob: {flag}");
                return ExitCode::from(2);
            }
        }
    }

    let Some(root_dir) = root else {
        eprintln!("missing required flag --root");
        return ExitCode::from(2);
    };
    let Some(glob_pattern) = pattern else {
        eprintln!("missing required flag --pattern");
        return ExitCode::from(2);
    };

    match collect_glob(&root_dir, &glob_pattern, limit) {
        Ok((files, truncated)) => {
            println!(
                "{}",
                serde_json::to_string(&GlobOutput { files, truncated }).unwrap_or_default()
            );
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("{message}");
            ExitCode::from(1)
        }
    }
}

pub fn run_grep(args: &[String]) -> ExitCode {
    let mut root: Option<PathBuf> = None;
    let mut subpath: Option<PathBuf> = None;
    let mut pattern: Option<String> = None;
    let mut case_sensitive = false;
    let mut limit = DEFAULT_LIMIT;
    let mut cursor = 0;

    while cursor < args.len() {
        match args[cursor].as_str() {
            "--root" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --root");
                    return ExitCode::from(2);
                };
                root = Some(PathBuf::from(value));
                cursor += 2;
            }
            "--path" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --path");
                    return ExitCode::from(2);
                };
                subpath = Some(PathBuf::from(value));
                cursor += 2;
            }
            "--pattern" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --pattern");
                    return ExitCode::from(2);
                };
                pattern = Some(value.clone());
                cursor += 2;
            }
            "--case-sensitive" => {
                case_sensitive = true;
                cursor += 1;
            }
            "--limit" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --limit");
                    return ExitCode::from(2);
                };
                match value.parse::<usize>() {
                    Ok(parsed) => limit = parsed,
                    Err(_) => {
                        eprintln!("invalid --limit '{value}'");
                        return ExitCode::from(2);
                    }
                }
                cursor += 2;
            }
            flag => {
                eprintln!("unknown option for grep: {flag}");
                return ExitCode::from(2);
            }
        }
    }

    let Some(root_dir) = root else {
        eprintln!("missing required flag --root");
        return ExitCode::from(2);
    };
    let Some(regex_pattern) = pattern else {
        eprintln!("missing required flag --pattern");
        return ExitCode::from(2);
    };
    let target = match subpath {
        Some(rel_or_abs) if rel_or_abs.is_absolute() => rel_or_abs,
        Some(rel) => root_dir.join(rel),
        None => root_dir.clone(),
    };

    match collect_grep(&root_dir, &target, &regex_pattern, case_sensitive, limit) {
        Ok((matches, truncated)) => {
            println!(
                "{}",
                serde_json::to_string(&GrepOutput { matches, truncated }).unwrap_or_default()
            );
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("{message}");
            ExitCode::from(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("batten-search-{label}-{nanos}"));
        fs::create_dir_all(&path).expect("create temp dir");
        path
    }

    #[test]
    fn glob_respects_gitignore_and_skips_binary() {
        let root = make_temp_dir("glob");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::write(root.join(".gitignore"), "ignored.ts\n").unwrap();
        fs::write(root.join("src/alpha.ts"), "export const needle = 42;\n").unwrap();
        fs::write(root.join("ignored.ts"), "export const needle = 99;\n").unwrap();
        fs::write(root.join("node_modules/pkg/index.ts"), "export const needle = 1;\n").unwrap();
        fs::write(root.join("src/blob.bin"), b"needle\0\x01\x02").unwrap();

        let (files, truncated) = collect_glob(&root, "**/*.ts", 100).expect("glob ok");
        assert!(!truncated);
        assert_eq!(files, vec!["src/alpha.ts"]);

        let (matches, grep_truncated) =
            collect_grep(&root, &root, "needle", false, 100).expect("grep ok");
        assert!(!grep_truncated);
        assert_eq!(matches.len(), 1);
        assert!(matches[0].starts_with("src/alpha.ts:1:"));

        let (sensitive, _) = collect_grep(&root, &root, "NEEDLE", true, 100).expect("grep ok");
        assert!(sensitive.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn grep_enforces_limit_truncation() {
        let root = make_temp_dir("limit");
        fs::write(root.join("lines.txt"), "hit one\nhit two\nhit three\n").unwrap();
        let (matches, truncated) = collect_grep(&root, &root, "hit", false, 2).expect("grep ok");
        assert!(truncated);
        assert_eq!(matches.len(), 2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parallel_grep_is_deterministic_across_subdirs() {
        let root = make_temp_dir("parallel");
        for folder_index in 0..8 {
            let folder = root.join(format!("dir_{folder_index}"));
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("item.txt"), "alpha parallel_hit\nbeta parallel_hit\n").unwrap();
        }
        let (first, first_truncated) =
            collect_grep(&root, &root, "parallel_hit", false, 100).expect("first grep ok");
        let (second, second_truncated) =
            collect_grep(&root, &root, "parallel_hit", false, 100).expect("second grep ok");
        assert!(!first_truncated);
        assert!(!second_truncated);
        assert_eq!(first.len(), 16);
        assert_eq!(first, second);

        let (capped, capped_truncated) =
            collect_grep(&root, &root, "parallel_hit", false, 5).expect("capped grep ok");
        assert!(capped_truncated);
        assert_eq!(capped.len(), 5);
        let mut sorted_capped = capped.clone();
        sorted_capped.sort();
        assert_eq!(capped, sorted_capped);
        assert!(capped.iter().all(|entry| first.contains(entry)));
        let _ = fs::remove_dir_all(&root);
    }
}
