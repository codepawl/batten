use super::paths::{is_broad_home_or_documents_root, is_destructive_target, is_drive_root};

/// Splits a lowered command string on top-level `;`, `|`, `&`, `\n` while ignoring quotes.
pub(super) fn split_segments(lowered: &str) -> Vec<&str> {
    let mut segments = Vec::new();
    let bytes = lowered.as_bytes();
    let mut start = 0usize;
    let mut in_single = false;
    let mut in_double = false;
    let mut index = 0usize;

    while index < bytes.len() {
        let ch = bytes[index];
        let prev = if index > 0 { bytes[index - 1] } else { 0 };
        if ch == b'\'' && !in_double && prev != b'\\' {
            in_single = !in_single;
            index += 1;
            continue;
        }
        if ch == b'"' && !in_single && prev != b'\\' {
            in_double = !in_double;
            index += 1;
            continue;
        }
        if !in_single && !in_double && matches!(ch, b';' | b'|' | b'&' | b'\n') {
            let trimmed = lowered[start..index].trim();
            if !trimmed.is_empty() {
                segments.push(trimmed);
            }
            if (ch == b'&' || ch == b'|') && bytes.get(index + 1) == Some(&ch) {
                index += 1;
            }
            start = index + 1;
        }
        index += 1;
    }

    let trailing = lowered[start..].trim();
    if !trailing.is_empty() {
        segments.push(trailing);
    }
    segments
}

fn strip_command_prefixes<'a>(tokens: &'a [&'a str]) -> &'a [&'a str] {
    let mut index = 0;
    while index < tokens.len() {
        let cleaned = tokens[index].trim_matches(['"', '\'']);
        if matches!(cleaned, "sudo" | "doas" | "env" | "command") || is_env_assignment(cleaned) {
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

pub(super) fn check_bare_python(command: &str) -> Option<(&'static str, &'static str, String)> {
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
        if first_base == "uv" && stripped.get(1).copied() == Some("run") {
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

pub(super) fn check_destructive_root(command: &str) -> Option<(&'static str, &'static str, String)> {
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

pub(super) fn check_unsafe_windows_rmdir(
    command: &str,
) -> Option<(&'static str, &'static str, String)> {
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

pub(super) fn check_kill_by_name(command: &str) -> Option<(&'static str, &'static str, String)> {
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

        if (first_base == "taskkill" || first_base == "taskkill.exe")
            && stripped
                .iter()
                .any(|token| *token == "/im" || token.starts_with("/im:"))
        {
            return Some((
                "deny",
                "kill_by_name",
                "Blocked `taskkill /IM`. Kill by explicit PID (`/PID`) instead.".to_string(),
            ));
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

pub(super) fn check_sleep_poll(command: &str) -> Option<(&'static str, &'static str, String)> {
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

pub(super) fn check_root_paths(command: &str) -> Option<(&'static str, &'static str, String)> {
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

pub(super) fn check_one_way_publish(command: &str) -> Option<(&'static str, &'static str, String)> {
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
