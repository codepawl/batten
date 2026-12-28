//! Native repository glob and grep backed by `ignore` and `regex`.

use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

const SKIP_DIR_NAMES: &[&str] = &[".git", "node_modules", ".next", "dist", "target", ".worktrees"];
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const BINARY_PROBE_BYTES: usize = 4096;
const DEFAULT_LIMIT: usize = 200;
const MAX_LIMIT: usize = 2000;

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

fn normalize_relative(root: &Path, candidate: &Path) -> String {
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

fn build_walker(root: &Path) -> WalkBuilder {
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

fn is_probably_binary(path: &Path) -> bool {
    let Ok(mut file) = File::open(path) else {
        return true;
    };
    let mut buffer = [0u8; BINARY_PROBE_BYTES];
    let Ok(bytes_read) = file.read(&mut buffer) else {
        return true;
    };
    buffer[..bytes_read].contains(&0)
}

pub fn collect_glob(root: &Path, pattern: &str, limit: usize) -> Result<(Vec<String>, bool), String> {
    let matcher = glob_to_regex(pattern).map_err(|error| format!("invalid glob pattern: {error}"))?;
    let capped_limit = limit.clamp(1, MAX_LIMIT);
    let mut files = Vec::new();
    let mut truncated = false;

    for result in build_walker(root).build() {
        let Ok(entry) = result else {
            continue;
        };
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        let rel = normalize_relative(root, entry.path());
        if matcher.is_match(&rel) {
            if files.len() >= capped_limit {
                truncated = true;
                break;
            }
            files.push(rel);
        }
    }

    files.sort();
    Ok((files, truncated))
}

pub fn collect_grep(
    root: &Path,
    target_path: &Path,
    pattern: &str,
    case_sensitive: bool,
    limit: usize,
) -> Result<(Vec<String>, bool), String> {
    let matcher = RegexBuilder::new(pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|error| format!("invalid regex pattern: {error}"))?;
    let capped_limit = limit.clamp(1, MAX_LIMIT);
    let mut matches = Vec::new();
    let mut truncated = false;

    let scan_single_file = |file_path: &Path, out: &mut Vec<String>, hit_limit: &mut bool| {
        if *hit_limit {
            return;
        }
        let Ok(metadata) = fs::metadata(file_path) else {
            return;
        };
        if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
            return;
        }
        if is_probably_binary(file_path) {
            return;
        }
        let Ok(content) = fs::read_to_string(file_path) else {
            return;
        };
        let rel = normalize_relative(root, file_path);
        for (line_index, line) in content.lines().enumerate() {
            if matcher.is_match(line) {
                if out.len() >= capped_limit {
                    *hit_limit = true;
                    return;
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
                out.push(format!("{rel}:{}:{trimmed_line}", line_index + 1));
            }
        }
    };

    if target_path.is_file() {
        scan_single_file(target_path, &mut matches, &mut truncated);
        return Ok((matches, truncated));
    }

    for result in build_walker(target_path).build() {
        if truncated {
            break;
        }
        let Ok(entry) = result else {
            continue;
        };
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        scan_single_file(entry.path(), &mut matches, &mut truncated);
    }

    Ok((matches, truncated))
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
}
