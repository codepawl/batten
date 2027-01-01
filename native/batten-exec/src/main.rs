mod guards;
mod inventory;
mod job;
mod sandbox;
mod search;

use guards::{evaluate_request, GuardRequest, GUARD_NAMES};
use inventory::{
    collect_inventory, run_inventory, InventoryOptions, DEFAULT_HOTSPOT_LOC, DEFAULT_MAX_FILES,
    DEFAULT_MAX_SYMBOLS_PER_FILE, DEFAULT_MAX_TODOS,
};
use job::{prepare_command, wait_for_parent_exit, JobObject, PriorityClass};
use sandbox::{detect_sandbox_capability, prepare_sandboxed_command, SandboxMode};
use search::{collect_glob, collect_grep, run_glob, run_grep};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::thread;
use std::time::Instant;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(subcommand) = args.first() else {
        eprintln!("usage: batten-exec <--version|guards|guard-server|sandbox-status|glob|grep|inventory|run ...>");
        return ExitCode::from(2);
    };

    match subcommand.as_str() {
        "--version" | "-V" => {
            println!("batten-exec {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        "guards" => {
            println!("{}", serde_json::to_string(GUARD_NAMES).unwrap_or_default());
            ExitCode::SUCCESS
        }
        "sandbox-status" => {
            println!(
                "{}",
                serde_json::to_string(&detect_sandbox_capability()).unwrap_or_default()
            );
            ExitCode::SUCCESS
        }
        "glob" => run_glob(&args[1..]),
        "grep" => run_grep(&args[1..]),
        "inventory" => run_inventory(&args[1..]),
        "guard-server" => run_guard_server(),
        "run" => run_contained(&args[1..]),
        other => {
            eprintln!("unknown subcommand: {other}");
            ExitCode::from(2)
        }
    }
}

fn dispatch_server_line(trimmed: &str) -> String {
    let parsed: serde_json::Value = match serde_json::from_str(trimmed) {
        Ok(value) => value,
        Err(parse_error) => {
            return serde_json::json!({
                "id": "",
                "action": "deny",
                "rule": "protocol_error",
                "reason": parse_error.to_string(),
                "duration_us": 0
            })
            .to_string();
        }
    };

    let op = parsed.get("op").and_then(|value| value.as_str());
    match op {
        Some("glob") => {
            let started = Instant::now();
            let id = parsed
                .get("id")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .to_string();
            let root = parsed
                .get("root")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            let pattern = parsed
                .get("pattern")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            let limit = parsed
                .get("limit")
                .and_then(|value| value.as_u64())
                .map(|value| value as usize)
                .unwrap_or(200);
            if root.is_empty() || pattern.is_empty() {
                return serde_json::json!({
                    "id": id,
                    "ok": false,
                    "error": "missing root or pattern",
                    "duration_us": started.elapsed().as_micros() as u64
                })
                .to_string();
            }
            match collect_glob(Path::new(root), pattern, limit) {
                Ok((files, truncated)) => serde_json::json!({
                    "id": id,
                    "ok": true,
                    "files": files,
                    "truncated": truncated,
                    "duration_us": started.elapsed().as_micros() as u64
                })
                .to_string(),
                Err(error_message) => serde_json::json!({
                    "id": id,
                    "ok": false,
                    "error": error_message,
                    "duration_us": started.elapsed().as_micros() as u64
                })
                .to_string(),
            }
        }
        Some("grep") => {
            let started = Instant::now();
            let id = parsed
                .get("id")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .to_string();
            let root = parsed
                .get("root")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            let pattern = parsed
                .get("pattern")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            let subpath = parsed
                .get("path")
                .and_then(|value| value.as_str())
                .filter(|value| !value.is_empty());
            let case_sensitive = parsed
                .get("case_sensitive")
                .and_then(|value| value.as_bool())
                .unwrap_or(false);
            let limit = parsed
                .get("limit")
                .and_then(|value| value.as_u64())
                .map(|value| value as usize)
                .unwrap_or(200);
            if root.is_empty() || pattern.is_empty() {
                return serde_json::json!({
                    "id": id,
                    "ok": false,
                    "error": "missing root or pattern",
                    "duration_us": started.elapsed().as_micros() as u64
                })
                .to_string();
            }
            let root_path = Path::new(root);
            let target_path = match subpath {
                Some(rel_or_abs) => {
                    let candidate = Path::new(rel_or_abs);
                    if candidate.is_absolute() {
                        candidate.to_path_buf()
                    } else {
                        root_path.join(candidate)
                    }
                }
                None => root_path.to_path_buf(),
            };
            match collect_grep(root_path, &target_path, pattern, case_sensitive, limit) {
                Ok((matches, truncated)) => serde_json::json!({
                    "id": id,
                    "ok": true,
                    "matches": matches,
                    "truncated": truncated,
                    "duration_us": started.elapsed().as_micros() as u64
                })
                .to_string(),
                Err(error_message) => serde_json::json!({
                    "id": id,
                    "ok": false,
                    "error": error_message,
                    "duration_us": started.elapsed().as_micros() as u64
                })
                .to_string(),
            }
        }
        Some("inventory") => {
            let started = Instant::now();
            let id = parsed
                .get("id")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .to_string();
            let root = parsed
                .get("root")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            if root.is_empty() {
                return serde_json::json!({
                    "id": id,
                    "ok": false,
                    "error": "missing root",
                    "duration_us": started.elapsed().as_micros() as u64
                })
                .to_string();
            }
            let options = InventoryOptions {
                hotspot_loc: parsed
                    .get("hotspot_loc")
                    .and_then(|v| v.as_u64())
                    .map(|v| (v as usize).max(1))
                    .unwrap_or(DEFAULT_HOTSPOT_LOC),
                max_files: parsed
                    .get("max_files")
                    .and_then(|v| v.as_u64())
                    .map(|v| (v as usize).max(1))
                    .unwrap_or(DEFAULT_MAX_FILES),
                max_symbols_per_file: parsed
                    .get("max_symbols_per_file")
                    .or_else(|| parsed.get("max_symbols"))
                    .and_then(|v| v.as_u64())
                    .map(|v| v as usize)
                    .unwrap_or(DEFAULT_MAX_SYMBOLS_PER_FILE),
                max_todos: parsed
                    .get("max_todos")
                    .and_then(|v| v.as_u64())
                    .map(|v| v as usize)
                    .unwrap_or(DEFAULT_MAX_TODOS),
            };
            match collect_inventory(Path::new(root), options) {
                Ok(inventory_data) => serde_json::json!({
                    "id": id,
                    "ok": true,
                    "inventory": inventory_data,
                    "duration_us": started.elapsed().as_micros() as u64
                })
                .to_string(),
                Err(error_message) => serde_json::json!({
                    "id": id,
                    "ok": false,
                    "error": error_message,
                    "duration_us": started.elapsed().as_micros() as u64
                })
                .to_string(),
            }
        }
        None | Some("guard") => match serde_json::from_value::<GuardRequest>(parsed) {
            Ok(request) => {
                let decision = evaluate_request(&request);
                serde_json::to_string(&decision).unwrap_or_else(|_| {
                    r#"{"id":"","action":"allow","rule":null,"reason":"serialize_error","duration_us":0}"#
                        .to_string()
                })
            }
            Err(parse_error) => serde_json::json!({
                "id": "",
                "action": "deny",
                "rule": "protocol_error",
                "reason": parse_error.to_string(),
                "duration_us": 0
            })
            .to_string(),
        },
        Some(other_op) => {
            let id = parsed
                .get("id")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            serde_json::json!({
                "id": id,
                "ok": false,
                "error": format!("unknown op: {other_op}"),
                "duration_us": 0
            })
            .to_string()
        }
    }
}

fn run_guard_server() -> ExitCode {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut writer = io::BufWriter::new(stdout.lock());

    for line_result in stdin.lock().lines() {
        let Ok(line) = line_result else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let response_json = dispatch_server_line(trimmed);

        if writeln!(writer, "{response_json}").is_err() || writer.flush().is_err() {
            break;
        }
    }

    ExitCode::SUCCESS
}

fn run_contained(args: &[String]) -> ExitCode {
    let mut priority = PriorityClass::Normal;
    let mut parent_pid: Option<u32> = None;
    let mut sandbox_mode = SandboxMode::Off;
    let mut workspace: Option<PathBuf> = None;
    let mut allow_dirs: Vec<PathBuf> = Vec::new();
    let mut cursor = 0;

    while cursor < args.len() {
        match args[cursor].as_str() {
            "--" => {
                cursor += 1;
                break;
            }
            "--priority" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --priority");
                    return ExitCode::from(2);
                };
                match PriorityClass::parse(value) {
                    Ok(parsed) => priority = parsed,
                    Err(message) => {
                        eprintln!("{message}");
                        return ExitCode::from(2);
                    }
                }
                cursor += 2;
            }
            "--parent-pid" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --parent-pid");
                    return ExitCode::from(2);
                };
                match value.parse::<u32>() {
                    Ok(parsed) => parent_pid = Some(parsed),
                    Err(_) => {
                        eprintln!("invalid --parent-pid '{value}'");
                        return ExitCode::from(2);
                    }
                }
                cursor += 2;
            }
            "--sandbox" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --sandbox");
                    return ExitCode::from(2);
                };
                match SandboxMode::parse(value) {
                    Ok(parsed) => sandbox_mode = parsed,
                    Err(message) => {
                        eprintln!("{message}");
                        return ExitCode::from(2);
                    }
                }
                cursor += 2;
            }
            "--workspace" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --workspace");
                    return ExitCode::from(2);
                };
                workspace = Some(PathBuf::from(value));
                cursor += 2;
            }
            "--allow-dir" => {
                let Some(value) = args.get(cursor + 1) else {
                    eprintln!("missing value for --allow-dir");
                    return ExitCode::from(2);
                };
                allow_dirs.push(PathBuf::from(value));
                cursor += 2;
            }
            flag => {
                eprintln!("unknown option for run: {flag}");
                return ExitCode::from(2);
            }
        }
    }

    let Some(program) = args.get(cursor) else {
        eprintln!("missing command after --");
        return ExitCode::from(2);
    };
    let program_args = &args[cursor + 1..];

    let job = match JobObject::new() {
        Ok(created) => {
            if sandbox_mode != SandboxMode::Off {
                if let Err(ui_error) = created.apply_ui_restrictions() {
                    eprintln!("warning: could not apply job UI restrictions: {ui_error}");
                }
            }
            Arc::new(created)
        }
        Err(create_error) => {
            eprintln!("failed to create job object: {create_error}");
            return ExitCode::from(1);
        }
    };

    let mut prepared = prepare_sandboxed_command(
        program,
        program_args,
        sandbox_mode,
        workspace.as_deref(),
        &allow_dirs,
    );
    prepare_command(&mut prepared.command, priority);

    let mut child = match prepared.command.spawn() {
        Ok(spawned) => spawned,
        Err(spawn_error) => {
            eprintln!("failed to spawn '{program}': {spawn_error}");
            return ExitCode::from(1);
        }
    };

    if let Err(assign_error) = job.assign(&child) {
        eprintln!("failed to assign process to job object: {assign_error}");
        let _ = child.kill();
        return ExitCode::from(1);
    }

    if let Some(pid) = parent_pid {
        let watched_job = Arc::clone(&job);
        thread::spawn(move || {
            wait_for_parent_exit(pid);
            watched_job.terminate(1);
        });
    }

    let wait_result = child.wait();
    job.mark_exited();
    match wait_result {
        Ok(status) => ExitCode::from(status.code().unwrap_or(1).clamp(0, 255) as u8),
        Err(wait_error) => {
            eprintln!("failed waiting for child: {wait_error}");
            ExitCode::from(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("batten-server-{label}-{nanos}"));
        fs::create_dir_all(&path).expect("create temp dir");
        path
    }

    #[test]
    fn dispatch_handles_guard_glob_grep_and_invalid_json() {
        let invalid: serde_json::Value =
            serde_json::from_str(&dispatch_server_line("{not-json")).expect("parse invalid");
        assert_eq!(invalid["action"], "deny");
        assert_eq!(invalid["rule"], "protocol_error");

        let guard_line = serde_json::json!({
            "id": "g-1",
            "tool": "bash",
            "command": "git status",
            "paths": [],
            "disabled_rules": []
        })
        .to_string();
        let guard_reply: serde_json::Value =
            serde_json::from_str(&dispatch_server_line(&guard_line)).expect("parse guard");
        assert_eq!(guard_reply["id"], "g-1");
        assert_eq!(guard_reply["action"], "allow");

        let root = make_temp_dir("dispatch");
        fs::write(root.join("alpha.ts"), "export const token = 7;\n").unwrap();
        let root_str = root.to_string_lossy().to_string();

        let glob_line = serde_json::json!({
            "op": "glob",
            "id": "gl-1",
            "root": root_str,
            "pattern": "**/*.ts",
            "limit": 50
        })
        .to_string();
        let glob_reply: serde_json::Value =
            serde_json::from_str(&dispatch_server_line(&glob_line)).expect("parse glob");
        assert_eq!(glob_reply["id"], "gl-1");
        assert_eq!(glob_reply["ok"], true);
        assert_eq!(glob_reply["files"], serde_json::json!(["alpha.ts"]));

        let grep_line = serde_json::json!({
            "op": "grep",
            "id": "gr-1",
            "root": root_str,
            "pattern": "TOKEN",
            "case_sensitive": false,
            "limit": 50
        })
        .to_string();
        let grep_reply: serde_json::Value =
            serde_json::from_str(&dispatch_server_line(&grep_line)).expect("parse grep");
        assert_eq!(grep_reply["id"], "gr-1");
        assert_eq!(grep_reply["ok"], true);
        assert_eq!(grep_reply["matches"].as_array().map(|items| items.len()), Some(1));

        let unknown_reply: serde_json::Value = serde_json::from_str(&dispatch_server_line(
            r#"{"op":"bogus","id":"u-1"}"#,
        ))
        .expect("parse unknown");
        assert_eq!(unknown_reply["ok"], false);
        assert_eq!(unknown_reply["id"], "u-1");

        let inv_line = serde_json::json!({
            "op": "inventory",
            "id": "inv-1",
            "root": root_str,
            "hotspot_loc": 1,
            "max_files": 100,
            "max_symbols_per_file": 16,
            "max_todos": 50
        })
        .to_string();
        let inv_reply: serde_json::Value =
            serde_json::from_str(&dispatch_server_line(&inv_line)).expect("parse inventory");
        assert_eq!(inv_reply["id"], "inv-1");
        assert_eq!(inv_reply["ok"], true);
        assert_eq!(inv_reply["inventory"]["summary"]["totalFiles"], 1);
        assert_eq!(inv_reply["inventory"]["summary"]["hotspotCount"], 1);
        assert_eq!(inv_reply["inventory"]["files"][0]["symbols"][0]["name"], "token");

        let inv_zero_line = serde_json::json!({
            "op": "inventory",
            "id": "inv-zero",
            "root": root_str,
            "hotspot_loc": 0,
            "max_files": 0
        })
        .to_string();
        let inv_zero_reply: serde_json::Value =
            serde_json::from_str(&dispatch_server_line(&inv_zero_line)).expect("parse inv zero");
        assert_eq!(inv_zero_reply["id"], "inv-zero");
        assert_eq!(inv_zero_reply["ok"], true);
        assert_eq!(inv_zero_reply["inventory"]["hotspotThresholdLoc"], 1);
        assert_eq!(inv_zero_reply["inventory"]["summary"]["totalFiles"], 1);

        let inv_err_line = serde_json::json!({
            "op": "inventory",
            "id": "inv-err",
            "root": ""
        })
        .to_string();
        let inv_err_reply: serde_json::Value =
            serde_json::from_str(&dispatch_server_line(&inv_err_line)).expect("parse inv err");
        assert_eq!(inv_err_reply["id"], "inv-err");
        assert_eq!(inv_err_reply["ok"], false);

        let _ = fs::remove_dir_all(&root);
    }
}
