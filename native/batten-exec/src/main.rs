mod guards;
mod job;
mod sandbox;
mod search;

use guards::{evaluate_request, GuardRequest, GUARD_NAMES};
use job::{prepare_command, wait_for_parent_exit, JobObject, PriorityClass};
use sandbox::{detect_sandbox_capability, prepare_sandboxed_command, SandboxMode};
use search::{run_glob, run_grep};
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::thread;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(subcommand) = args.first() else {
        eprintln!("usage: batten-exec <--version|guards|guard-server|sandbox-status|glob|grep|run ...>");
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
        "guard-server" => run_guard_server(),
        "run" => run_contained(&args[1..]),
        other => {
            eprintln!("unknown subcommand: {other}");
            ExitCode::from(2)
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
        let response_json = match serde_json::from_str::<GuardRequest>(trimmed) {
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
        };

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
        Ok(created) => Arc::new(created),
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
