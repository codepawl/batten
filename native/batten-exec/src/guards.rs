//! Deterministic Plane A command and path guards (cross-platform Windows/macOS/Linux).

use serde::{Deserialize, Serialize};
use std::time::Instant;

pub const GUARD_NAMES: &[&str] = &[
    "bare_python",
    "sensitive_path",
    "destructive_root",
    "unsafe_windows_rmdir",
    "kill_by_name",
    "sleep_poll",
    "root_paths",
    "one_way_publish",
];

#[derive(Debug, Deserialize)]
pub struct GuardRequest {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    #[allow(dead_code)]
    pub tool: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub disabled_rules: Vec<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct GuardDecision {
    pub id: String,
    pub action: &'static str,
    pub rule: Option<&'static str>,
    pub reason: Option<String>,
    pub duration_us: u64,
}

fn is_disabled(request: &GuardRequest, rule: &str) -> bool {
    request
        .disabled_rules
        .iter()
        .any(|entry| entry.eq_ignore_ascii_case(rule))
}

pub fn evaluate_request(request: &GuardRequest) -> GuardDecision {
    let started = Instant::now();
    let trimmed_command = request.command.trim();

    let hit = check_rule(request, "bare_python", || check_bare_python(trimmed_command))
        .or_else(|| {
            check_rule(request, "destructive_root", || {
                check_destructive_root(trimmed_command)
            })
        })
        .or_else(|| {
            check_rule(request, "unsafe_windows_rmdir", || {
                check_unsafe_windows_rmdir(trimmed_command)
            })
        })
        .or_else(|| check_rule(request, "kill_by_name", || check_kill_by_name(trimmed_command)))
        .or_else(|| check_rule(request, "sleep_poll", || check_sleep_poll(trimmed_command)))
        .or_else(|| check_rule(request, "root_paths", || check_root_paths(trimmed_command)))
        .or_else(|| {
            check_rule(request, "sensitive_path", || {
                check_sensitive_path(trimmed_command, &request.paths)
            })
        })
        .or_else(|| {
            check_rule(request, "one_way_publish", || {
                check_one_way_publish(trimmed_command)
            })
        });

    let duration_us = started.elapsed().as_micros() as u64;

    match hit {
        Some((action, rule, reason)) => GuardDecision {
            id: request.id.clone(),
            action,
            rule: Some(rule),
            reason: Some(reason),
            duration_us,
        },
        None => GuardDecision {
            id: request.id.clone(),
            action: "allow",
            rule: None,
            reason: None,
            duration_us,
        },
    }
}

fn check_rule<F>(
    request: &GuardRequest,
    rule_name: &str,
    evaluator: F,
) -> Option<(&'static str, &'static str, String)>
where
    F: FnOnce() -> Option<(&'static str, &'static str, String)>,
{
    if is_disabled(request, rule_name) {
        return None;
    }
    evaluator()
}

fn split_segments(lowered: &str) -> Vec<&str> {
    lowered
        .split([';', '|', '&', '\n'])
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .collect()
}

fn strip_command_prefixes<'a>(tokens: &'a [&'a str]) -> &'a [&'a str] {
    let mut index = 0;
    while index < tokens.len() {
        let cleaned = tokens[index].trim_matches(['"', '\'']);
        if matches!(cleaned, "sudo" | "doas" | "env" | "command") {
            index += 1;
            continue;
        }
        if is_env_assignment(cleaned) {
            index += 1;
            continue;
        }
        break;
    }
    &tokens[index..]
}

fn is_env_assignment(token: &str) -> bool {
    let Some(equals_pos) = token.find('=') else {
        return false;
    };
    if equals_pos == 0 {
        return false;
    }
    let key = &token[..equals_pos];
    key.chars()
        .all(|character| character.is_ascii_alphanumeric() || character == '_')
        && !key.starts_with(|character: char| character.is_ascii_digit())
}

fn command_basename(raw_token: &str) -> &str {
    let cleaned = raw_token.trim_matches(['"', '\'']);
    cleaned.rsplit(['/', '\\']).next().unwrap_or(cleaned)
}

fn check_bare_python(command: &str) -> Option<(&'static str, &'static str, String)> {
    if command.is_empty() {
        return None;
    }
    let lowered = command.to_ascii_lowercase();
    for segment in split_segments(&lowered) {
        let tokens: Vec<&str> = segment.split_whitespace().collect();
        let stripped = strip_command_prefixes(&tokens);
        let Some(first) = stripped.first() else {
            continue;
        };
        let first_base = command_basename(first);
        if first_base == "uv"
            && stripped
                .get(1)
                .map(|token| *token == "run")
                .unwrap_or(false)
        {
            continue;
        }
        if matches!(
            first_base,
            "python" | "python.exe" | "python3" | "python3.exe"
        ) {
            return Some((
                "deny",
                "bare_python",
                "Use `uv run --no-project python` instead of bare `python`.".to_string(),
            ));
        }
    }
    None
}

fn check_sensitive_path(
    command: &str,
    paths: &[String],
) -> Option<(&'static str, &'static str, String)> {
    const SENSITIVE_MARKERS: &[&str] = &[
        ".ssh/",
        ".ssh\\",
        "id_rsa",
        "id_ed25519",
        "credentials.json",
        ".aws/credentials",
        ".aws\\credentials",
        ".npmrc",
    ];

    let mut candidates: Vec<&str> = Vec::with_capacity(paths.len() + 1);
    if !command.is_empty() {
        candidates.push(command);
    }
    for item in paths {
        candidates.push(item.as_str());
    }

    for candidate in candidates {
        let lowered = candidate.to_ascii_lowercase();
        for marker in SENSITIVE_MARKERS {
            if lowered.contains(marker) {
                return Some((
                    "ask",
                    "sensitive_path",
                    format!("Touches sensitive credential path matching '{marker}'."),
                ));
            }
        }
        if contains_dotenv_file(&lowered) {
            return Some((
                "ask",
                "sensitive_path",
                "Touches a .env secret file. Require explicit approval.".to_string(),
            ));
        }
    }

    None
}

fn contains_dotenv_file(lowered: &str) -> bool {
    for raw_token in lowered.split(|character: char| {
        character.is_whitespace()
            || matches!(
                character,
                '"' | '\'' | '=' | ',' | ';' | '|' | '&' | '>' | '<'
            )
    }) {
        if raw_token.is_empty() {
            continue;
        }
        let base_name = raw_token.rsplit(['/', '\\']).next().unwrap_or(raw_token);
        if base_name == ".env" || (base_name.starts_with(".env.") && base_name != ".env.example") {
            return true;
        }
    }
    false
}

fn check_destructive_root(command: &str) -> Option<(&'static str, &'static str, String)> {
    if command.is_empty() {
        return None;
    }
    let lowered = command.to_ascii_lowercase();
    for segment in split_segments(&lowered) {
        let tokens: Vec<&str> = segment.split_whitespace().collect();
        let stripped = strip_command_prefixes(&tokens);
        let Some(first) = stripped.first() else {
            continue;
        };
        let first_base = command_basename(first);

        if first_base == "rm" {
            let has_recursive_force = stripped.iter().any(|token| {
                token.starts_with('-') && token.contains('r') && token.contains('f')
            }) || (stripped.contains(&"-r") && stripped.contains(&"-f"))
                || (stripped.contains(&"--recursive") && stripped.contains(&"--force"));

            if has_recursive_force {
                for token in stripped.iter().skip(1) {
                    if token.starts_with('-') {
                        continue;
                    }
                    let cleaned = token.trim_matches(['"', '\'']);
                    if is_destructive_target(cleaned) {
                        return Some((
                            "deny",
                            "destructive_root",
                            format!("Blocked destructive recursive delete targeting '{cleaned}'."),
                        ));
                    }
                }
            }
        }

        if first_base == "remove-item"
            && stripped
                .iter()
                .any(|token| *token == "-recurse" || *token == "-r")
        {
            for token in stripped.iter().skip(1) {
                if token.starts_with('-') {
                    continue;
                }
                let cleaned = token.trim_matches(['"', '\'']);
                if is_destructive_target(cleaned) {
                    return Some((
                        "deny",
                        "destructive_root",
                        format!("Blocked recursive Remove-Item targeting root '{cleaned}'."),
                    ));
                }
            }
        }
    }

    None
}

fn is_destructive_target(cleaned: &str) -> bool {
    let normalized = cleaned.replace('\\', "/");
    if matches!(
        normalized.as_str(),
        "/" | "~" | "~/" | "/*" | "$home" | "$home/" | "%userprofile%" | "%userprofile%/" | "*"
    ) {
        return true;
    }
    is_drive_root(cleaned) || is_broad_home_or_documents_root(cleaned)
}

fn check_unsafe_windows_rmdir(command: &str) -> Option<(&'static str, &'static str, String)> {
    if command.is_empty() {
        return None;
    }
    let lowered = command.to_ascii_lowercase();
    for segment in split_segments(&lowered) {
        let tokens: Vec<&str> = segment.split_whitespace().collect();
        let stripped = strip_command_prefixes(&tokens);
        let Some(first) = stripped.first() else {
            continue;
        };
        let first_base = command_basename(first);
        let is_rmdir = matches!(first_base, "rmdir" | "rd");
        let has_tree_flag = stripped.iter().any(|token| *token == "/s" || *token == "/s/q");
        if !is_rmdir || !has_tree_flag {
            continue;
        }

        for token in stripped.iter().skip(1) {
            if token.starts_with('/') {
                continue;
            }
            let cleaned = token.trim_matches(['"', '\'']);
            if is_drive_root(cleaned)
                || cleaned == "~"
                || cleaned == "~/"
                || cleaned == "%userprofile%"
                || cleaned == "$env:userprofile"
            {
                return Some((
                    "deny",
                    "unsafe_windows_rmdir",
                    format!("Blocked Windows rmdir /s targeting '{cleaned}'."),
                ));
            }
        }
    }
    None
}

fn check_kill_by_name(command: &str) -> Option<(&'static str, &'static str, String)> {
    if command.is_empty() {
        return None;
    }
    let lowered = command.to_ascii_lowercase();
    for segment in split_segments(&lowered) {
        let tokens: Vec<&str> = segment.split_whitespace().collect();
        let stripped = strip_command_prefixes(&tokens);
        let Some(first) = stripped.first() else {
            continue;
        };
        let first_base = command_basename(first);

        if first_base == "taskkill" || first_base == "taskkill.exe" {
            if stripped
                .iter()
                .any(|token| *token == "/im" || token.starts_with("/im:"))
            {
                return Some((
                    "deny",
                    "kill_by_name",
                    "Blocked `taskkill /IM`. Kill by explicit PID (`/PID`) instead.".to_string(),
                ));
            }
        }
        if first_base == "stop-process"
            && stripped
                .iter()
                .any(|token| *token == "-name" || *token == "-processname")
        {
            return Some((
                "deny",
                "kill_by_name",
                "Blocked `Stop-Process -Name`. Kill by explicit `-Id` instead.".to_string(),
            ));
        }
        if matches!(first_base, "pkill" | "killall") {
            return Some((
                "deny",
                "kill_by_name",
                format!("Blocked `{first_base}`. Terminate an explicit PID instead."),
            ));
        }
    }
    None
}

fn check_sleep_poll(command: &str) -> Option<(&'static str, &'static str, String)> {
    if command.is_empty() {
        return None;
    }
    let lowered = command.to_ascii_lowercase();
    for segment in split_segments(&lowered) {
        let tokens: Vec<&str> = segment.split_whitespace().collect();
        let stripped = strip_command_prefixes(&tokens);
        let Some(first) = stripped.first() else {
            continue;
        };
        let first_base = command_basename(first);
        let duration_seconds = match first_base {
            "sleep" => stripped.get(1).and_then(|raw| parse_seconds(raw)),
            "start-sleep" => {
                if let Some(flag_index) = stripped
                    .iter()
                    .position(|token| *token == "-milliseconds" || *token == "-ms")
                {
                    stripped
                        .get(flag_index + 1)
                        .and_then(|raw| raw.trim_matches(['"', '\'']).parse::<f64>().ok())
                        .map(|milliseconds| milliseconds / 1000.0)
                } else if let Some(flag_index) = stripped
                    .iter()
                    .position(|token| *token == "-seconds" || *token == "-s")
                {
                    stripped
                        .get(flag_index + 1)
                        .and_then(|raw| parse_seconds(raw))
                } else {
                    stripped.get(1).and_then(|raw| parse_seconds(raw))
                }
            }
            "timeout" | "timeout.exe" => stripped
                .iter()
                .position(|token| *token == "/t")
                .and_then(|flag_index| stripped.get(flag_index + 1))
                .and_then(|raw| parse_seconds(raw)),
            _ => None,
        };

        if let Some(seconds) = duration_seconds {
            if seconds >= 30.0 {
                return Some((
                    "deny",
                    "sleep_poll",
                    format!(
                        "Blocked long shell sleep ({seconds}s). Wait reactively or use a short bounded timeout."
                    ),
                ));
            }
        }
    }
    None
}

fn parse_seconds(raw: &str) -> Option<f64> {
    let cleaned = raw.trim_matches(['"', '\'']);
    if let Some(days) = cleaned.strip_suffix('d') {
        return days.parse::<f64>().ok().map(|value| value * 86400.0);
    }
    if let Some(hours) = cleaned.strip_suffix('h') {
        return hours.parse::<f64>().ok().map(|value| value * 3600.0);
    }
    if let Some(minutes) = cleaned.strip_suffix('m') {
        return minutes.parse::<f64>().ok().map(|value| value * 60.0);
    }
    let stripped = cleaned.strip_suffix('s').unwrap_or(cleaned);
    stripped.parse::<f64>().ok()
}

fn check_root_paths(command: &str) -> Option<(&'static str, &'static str, String)> {
    if command.is_empty() {
        return None;
    }
    let lowered = command.to_ascii_lowercase();
    for segment in split_segments(&lowered) {
        let tokens: Vec<&str> = segment.split_whitespace().collect();
        let stripped = strip_command_prefixes(&tokens);
        let Some(first) = stripped.first() else {
            continue;
        };
        let first_base = command_basename(first);
        let is_search_command = matches!(first_base, "rg" | "find")
            || ((first_base == "get-childitem" || first_base == "gci")
                && stripped.contains(&"-recurse"));
        if !is_search_command {
            continue;
        }
        for token in stripped.iter().skip(1) {
            if token.starts_with('-') {
                continue;
            }
            let cleaned = token.trim_matches(['"', '\'']);
            if is_broad_home_or_documents_root(cleaned) {
                return Some((
                    "deny",
                    "root_paths",
                    format!(
                        "Blocked broad search targeting '{cleaned}'. Scope searches to a specific project folder."
                    ),
                ));
            }
        }
    }
    None
}

fn is_broad_home_or_documents_root(raw: &str) -> bool {
    let normalized = raw.replace('\\', "/");
    let trimmed = normalized.trim_end_matches('/');
    if matches!(
        trimmed,
        "~" | "$home" | "%userprofile%" | "$env:userprofile" | "/users" | "/home"
    ) {
        return true;
    }
    for prefix in ["~/", "$home/", "%userprofile%/", "$env:userprofile/"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return rest.eq_ignore_ascii_case("documents");
        }
    }
    let parts: Vec<&str> = trimmed.split('/').collect();
    // Windows C:/Users/<name> or C:/Users/<name>/Documents
    if parts.len() >= 3
        && parts[0].len() == 2
        && parts[0].ends_with(':')
        && parts[1].eq_ignore_ascii_case("users")
    {
        if parts.len() == 3 {
            return true;
        }
        if parts.len() == 4 && parts[3].eq_ignore_ascii_case("documents") {
            return true;
        }
    }
    // macOS /Users/<name> or /Users/<name>/Documents; Linux /home/<name> or /home/<name>/Documents
    if parts.len() >= 3
        && parts[0].is_empty()
        && (parts[1].eq_ignore_ascii_case("users") || parts[1].eq_ignore_ascii_case("home"))
    {
        if parts.len() == 3 {
            return true;
        }
        if parts.len() == 4 && parts[3].eq_ignore_ascii_case("documents") {
            return true;
        }
    }
    false
}

fn collect_positional_tokens<'a>(tokens: &'a [&'a str]) -> Vec<&'a str> {
    let mut positionals: Vec<&'a str> = Vec::new();
    let mut index = 1;
    let flags_with_value = [
        "-c",
        "--prefix",
        "--workspace",
        "-w",
        "--registry",
        "--env",
        "-e",
        "--repo",
        "-r",
        "--config",
        "--cwd",
    ];
    while index < tokens.len() {
        let token = tokens[index];
        if token == "--" {
            break;
        }
        if token.starts_with('-') {
            if !token.contains('=') && flags_with_value.contains(&token) {
                index += 2;
            } else {
                index += 1;
            }
            continue;
        }
        positionals.push(token);
        index += 1;
    }
    positionals
}

fn check_one_way_publish(command: &str) -> Option<(&'static str, &'static str, String)> {
    if command.is_empty() {
        return None;
    }
    let lowered = command.to_ascii_lowercase();
    for segment in split_segments(&lowered) {
        let tokens: Vec<&str> = segment.split_whitespace().collect();
        let stripped = strip_command_prefixes(&tokens);
        let Some(first) = stripped.first() else {
            continue;
        };
        let first_base = command_basename(first);
        let positionals = collect_positional_tokens(stripped);
        let first_arg = positionals.first().copied().unwrap_or("");
        let second_arg = positionals.get(1).copied().unwrap_or("");

        let matched_phrase = if first_base == "git" && first_arg == "push" {
            Some("git push")
        } else if matches!(first_base, "npm" | "bun") && first_arg == "publish" {
            Some("package publish")
        } else if matches!(first_base, "wrangler" | "cf") && first_arg == "deploy" {
            Some("cloud deploy")
        } else if first_base == "gh" && first_arg == "pr" && second_arg == "merge" {
            Some("gh pr merge")
        } else if first_base == "gh" && first_arg == "release" && second_arg == "create" {
            Some("gh release create")
        } else {
            None
        };

        if let Some(phrase) = matched_phrase {
            return Some((
                "ask",
                "one_way_publish",
                format!("Irreversible external action `{phrase}` requires explicit approval."),
            ));
        }
    }
    None
}

fn is_drive_root(value: &str) -> bool {
    let bytes = value.as_bytes();
    matches!(bytes.len(), 2 | 3)
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes.len() == 2 || bytes[2] == b'\\' || bytes[2] == b'/')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn eval_command(command: &str) -> GuardDecision {
        evaluate_request(&GuardRequest {
            id: "test".to_string(),
            tool: "bash".to_string(),
            command: command.to_string(),
            paths: Vec::new(),
            disabled_rules: Vec::new(),
        })
    }

    #[test]
    fn exposes_eight_guard_names_and_honors_disabled_rules() {
        assert_eq!(GUARD_NAMES.len(), 8);
        let bypassed = evaluate_request(&GuardRequest {
            id: "disabled".to_string(),
            tool: "bash".to_string(),
            command: "python3 app.py".to_string(),
            paths: Vec::new(),
            disabled_rules: vec!["bare_python".to_string()],
        });
        assert_eq!(bypassed.action, "allow");
    }

    #[test]
    fn blocks_bare_python_bypasses_and_allows_uv_run() {
        assert_eq!(eval_command("python test.py").rule, Some("bare_python"));
        assert_eq!(
            eval_command("echo uv run; python evil.py").rule,
            Some("bare_python")
        );
        assert_eq!(
            eval_command("/usr/bin/python3 script.py").rule,
            Some("bare_python")
        );
        assert_eq!(
            eval_command("C:\\Python312\\python.exe script.py").rule,
            Some("bare_python")
        );
        assert_eq!(eval_command("FOO=1 python script.py").rule, Some("bare_python"));
        assert_eq!(eval_command("uv run --no-project python test.py").action, "allow");
    }

    #[test]
    fn asks_on_sensitive_paths_including_tight_redirect() {
        assert_eq!(
            eval_command("cat ~/.ssh/id_ed25519").rule,
            Some("sensitive_path")
        );
        assert_eq!(
            eval_command("echo SECRET=1>.env").rule,
            Some("sensitive_path")
        );
        assert_eq!(eval_command("cat .env.example").action, "allow");
    }

    #[test]
    fn blocks_chained_destructive_root_and_unsafe_rmdir() {
        assert_eq!(eval_command("rm -rf /").rule, Some("destructive_root"));
        assert_eq!(eval_command("rm -rf ~/").rule, Some("destructive_root"));
        assert_eq!(
            eval_command("echo ok; rm -rf /").rule,
            Some("destructive_root")
        );
        assert_eq!(
            eval_command("sudo rm -rf /").rule,
            Some("destructive_root")
        );
        assert_eq!(
            eval_command("echo ok & rmdir /s /q C:\\").rule,
            Some("unsafe_windows_rmdir")
        );
        assert_eq!(eval_command("rmdir /s /q dist").action, "allow");
    }

    #[test]
    fn blocks_sleep_milliseconds_and_days() {
        assert_eq!(
            eval_command("Start-Sleep -Milliseconds 60000").rule,
            Some("sleep_poll")
        );
        assert_eq!(eval_command("sleep 1d").rule, Some("sleep_poll"));
        assert_eq!(eval_command("Start-Sleep -Milliseconds 500").action, "allow");
    }

    #[test]
    fn blocks_broad_root_searches_on_windows_macos_and_linux() {
        assert_eq!(eval_command("rg TODO ~").rule, Some("root_paths"));
        assert_eq!(
            eval_command("rg TODO C:\\Users\\alice\\Documents").rule,
            Some("root_paths")
        );
        assert_eq!(eval_command("rg TODO /Users/alice").rule, Some("root_paths"));
        assert_eq!(
            eval_command("rg TODO /Users/alice/Documents").rule,
            Some("root_paths")
        );
        assert_eq!(eval_command("rg TODO /home/alice").rule, Some("root_paths"));
        assert_eq!(
            eval_command("rg TODO /Users/alice/Documents/batten").action,
            "allow"
        );
    }

    #[test]
    fn asks_on_one_way_publish_with_intermediate_flags() {
        assert_eq!(
            eval_command("git -C . push origin main").rule,
            Some("one_way_publish")
        );
        assert_eq!(
            eval_command("npm --prefix packages/core publish").rule,
            Some("one_way_publish")
        );
        assert_eq!(
            eval_command("wrangler --env prod deploy").rule,
            Some("one_way_publish")
        );
        assert_eq!(
            eval_command("gh --repo codepawl/batten pr merge 42").rule,
            Some("one_way_publish")
        );
        assert_eq!(eval_command("git status").action, "allow");
    }
}
