//! Deterministic Plane A command and path guards (cross-platform Windows/macOS/Linux).

mod paths;
mod rules;

#[cfg(test)]
mod tests;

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
    request.disabled_rules.iter().any(|entry| {
        if entry.eq_ignore_ascii_case(rule) {
            return true;
        }
        // Keep Settings UI umbrella rule ID `destructive_command` synced with Rust rules.
        entry.eq_ignore_ascii_case("destructive_command")
            && matches!(rule, "destructive_root" | "unsafe_windows_rmdir")
    })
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

pub fn evaluate_request(request: &GuardRequest) -> GuardDecision {
    let started = Instant::now();
    let trimmed_command = request.command.trim();

    let hit = check_rule(request, "bare_python", || {
        rules::check_bare_python(trimmed_command)
    })
    .or_else(|| {
        check_rule(request, "destructive_root", || {
            rules::check_destructive_root(trimmed_command)
        })
    })
    .or_else(|| {
        check_rule(request, "unsafe_windows_rmdir", || {
            rules::check_unsafe_windows_rmdir(trimmed_command)
        })
    })
    .or_else(|| {
        check_rule(request, "kill_by_name", || {
            rules::check_kill_by_name(trimmed_command)
        })
    })
    .or_else(|| {
        check_rule(request, "sleep_poll", || {
            rules::check_sleep_poll(trimmed_command)
        })
    })
    .or_else(|| {
        check_rule(request, "root_paths", || {
            rules::check_root_paths(trimmed_command)
        })
    })
    .or_else(|| {
        check_rule(request, "sensitive_path", || {
            paths::check_sensitive_path(trimmed_command, &request.paths)
        })
    })
    .or_else(|| {
        check_rule(request, "one_way_publish", || {
            rules::check_one_way_publish(trimmed_command)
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
