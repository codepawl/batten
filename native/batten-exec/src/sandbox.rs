//! OS-aware workspace sandbox wrapping and capability probing.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SandboxMode {
    Off,
    ReadOnly,
    WorkspaceWrite,
    NetworkOff,
}

impl SandboxMode {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim().to_ascii_lowercase().as_str() {
            "off" | "none" => Ok(Self::Off),
            "read-only" | "readonly" | "read_only" => Ok(Self::ReadOnly),
            "workspace-write" | "workspace_write" | "workspace" => Ok(Self::WorkspaceWrite),
            "network-off" | "network_off" | "offline" => Ok(Self::NetworkOff),
            other => Err(format!(
                "invalid --sandbox '{other}', expected off|read-only|workspace-write|network-off"
            )),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::ReadOnly => "read-only",
            Self::WorkspaceWrite => "workspace-write",
            Self::NetworkOff => "network-off",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxCapability {
    pub backend: &'static str,
    pub kernel_enforced: bool,
    pub supports_network_off: bool,
}

pub fn detect_sandbox_capability() -> SandboxCapability {
    #[cfg(target_os = "macos")]
    {
        if Path::new("/usr/bin/sandbox-exec").exists() {
            return SandboxCapability {
                backend: "macos-seatbelt",
                kernel_enforced: true,
                supports_network_off: true,
            };
        }
        return SandboxCapability {
            backend: "env-only",
            kernel_enforced: false,
            supports_network_off: false,
        };
    }

    #[cfg(target_os = "linux")]
    {
        if command_exists("bwrap") {
            return SandboxCapability {
                backend: "linux-bwrap",
                kernel_enforced: true,
                supports_network_off: true,
            };
        }
        return SandboxCapability {
            backend: "env-only",
            kernel_enforced: false,
            supports_network_off: false,
        };
    }

    #[cfg(windows)]
    {
        SandboxCapability {
            backend: "windows-restricted-job",
            kernel_enforced: false,
            supports_network_off: true,
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        SandboxCapability {
            backend: "env-only",
            kernel_enforced: false,
            supports_network_off: false,
        }
    }
}

#[cfg(target_os = "linux")]
fn command_exists(binary: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|paths| {
        std::env::split_paths(&paths).any(|folder| folder.join(binary).is_file())
    })
}

pub struct PreparedSandboxCommand {
    pub command: Command,
    cleanup_profile: Option<PathBuf>,
}

impl Drop for PreparedSandboxCommand {
    fn drop(&mut self) {
        if let Some(profile_path) = self.cleanup_profile.take() {
            let _ = std::fs::remove_file(profile_path);
        }
    }
}

#[allow(dead_code)]
pub fn build_seatbelt_profile(
    mode: SandboxMode,
    workspace: &Path,
    allow_dirs: &[PathBuf],
) -> String {
    let mut lines = vec![
        "(version 1)".to_string(),
        "(allow default)".to_string(),
        "(deny file-write*)".to_string(),
    ];
    let escape = |path: &Path| {
        path.to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
    };
    if matches!(mode, SandboxMode::WorkspaceWrite | SandboxMode::NetworkOff) {
        let canonical = std::fs::canonicalize(workspace).unwrap_or_else(|_| workspace.to_path_buf());
        lines.push(format!(
            "(allow file-write* (subpath \"{}\"))",
            escape(&canonical)
        ));
        for extra_dir in allow_dirs {
            let resolved = std::fs::canonicalize(extra_dir).unwrap_or_else(|_| extra_dir.clone());
            lines.push(format!(
                "(allow file-write* (subpath \"{}\"))",
                escape(&resolved)
            ));
        }
        lines.push("(allow file-write* (subpath \"/tmp\") (subpath \"/private/tmp\"))".to_string());
        if let Ok(temp_dir) = std::env::var("TMPDIR") {
            let trimmed = temp_dir.trim();
            if !trimmed.is_empty() {
                lines.push(format!(
                    "(allow file-write* (subpath \"{}\"))",
                    escape(Path::new(trimmed))
                ));
            }
        }
    }
    if mode == SandboxMode::NetworkOff {
        lines.push("(deny network*)".to_string());
    }
    lines.join("\n")
}

pub fn prepare_sandboxed_command(
    program: &str,
    program_args: &[String],
    mode: SandboxMode,
    workspace: Option<&Path>,
    allow_dirs: &[PathBuf],
) -> PreparedSandboxCommand {
    #[allow(unused_mut)]
    let mut cleanup_profile: Option<PathBuf> = None;

    #[cfg(target_os = "macos")]
    let mut command = {
        if mode != SandboxMode::Off && Path::new("/usr/bin/sandbox-exec").exists() {
            let root = workspace
                .map(Path::to_path_buf)
                .or_else(|| std::env::current_dir().ok())
                .unwrap_or_else(|| PathBuf::from("."));
            let profile = build_seatbelt_profile(mode, &root, allow_dirs);
            let profile_path = std::env::temp_dir().join(format!(
                "batten-seatbelt-{}-{}.sb",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            if std::fs::write(&profile_path, profile).is_ok() {
                let mut wrapped = Command::new("/usr/bin/sandbox-exec");
                wrapped.arg("-f").arg(&profile_path).arg("--").arg(program);
                wrapped.args(program_args);
                cleanup_profile = Some(profile_path);
                wrapped
            } else {
                let mut plain = Command::new(program);
                plain.args(program_args);
                plain
            }
        } else {
            let mut plain = Command::new(program);
            plain.args(program_args);
            plain
        }
    };

    #[cfg(target_os = "linux")]
    let mut command = {
        if mode != SandboxMode::Off && command_exists("bwrap") {
            let root = workspace
                .map(Path::to_path_buf)
                .or_else(|| std::env::current_dir().ok())
                .unwrap_or_else(|| PathBuf::from("."));
            let mut wrapped = Command::new("bwrap");
            wrapped.args(["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]);
            if matches!(mode, SandboxMode::WorkspaceWrite | SandboxMode::NetworkOff) {
                wrapped.arg("--bind").arg(&root).arg(&root);
                for extra_dir in allow_dirs {
                    wrapped.arg("--bind").arg(extra_dir).arg(extra_dir);
                }
            }
            if mode == SandboxMode::NetworkOff {
                wrapped.arg("--unshare-net");
            }
            wrapped.arg("--").arg(program);
            wrapped.args(program_args);
            wrapped
        } else {
            let mut plain = Command::new(program);
            plain.args(program_args);
            plain
        }
    };

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let mut command = {
        let _ = allow_dirs;
        let mut plain = Command::new(program);
        plain.args(program_args);
        plain
    };

    if mode != SandboxMode::Off {
        command.env("BATTEN_SANDBOX_MODE", mode.as_str());
        if let Some(root) = workspace {
            command.env("BATTEN_SANDBOX_WORKSPACE", root);
        }
        #[cfg(windows)]
        {
            if let Some(root) = workspace {
                if matches!(mode, SandboxMode::WorkspaceWrite | SandboxMode::NetworkOff) {
                    let scoped_temp = root.join(".batten").join("tmp");
                    if std::fs::create_dir_all(&scoped_temp).is_ok() {
                        command.env("TEMP", &scoped_temp);
                        command.env("TMP", &scoped_temp);
                    }
                }
            }
            if mode == SandboxMode::NetworkOff {
                command.env("HTTP_PROXY", "http://127.0.0.1:0");
                command.env("HTTPS_PROXY", "http://127.0.0.1:0");
                command.env("ALL_PROXY", "http://127.0.0.1:0");
                command.env("NO_PROXY", "");
            }
        }
    }

    PreparedSandboxCommand {
        command,
        cleanup_profile,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sandbox_modes() {
        assert_eq!(SandboxMode::parse("off").unwrap(), SandboxMode::Off);
        assert_eq!(SandboxMode::parse("read-only").unwrap(), SandboxMode::ReadOnly);
        assert_eq!(SandboxMode::parse("workspace-write").unwrap(), SandboxMode::WorkspaceWrite);
        assert_eq!(SandboxMode::parse("network-off").unwrap(), SandboxMode::NetworkOff);
        assert!(SandboxMode::parse("bogus").is_err());
    }

    #[test]
    fn builds_seatbelt_profile_with_write_and_network_rules() {
        let workspace = PathBuf::from("/tmp/batten-sb-test");
        let readonly = build_seatbelt_profile(SandboxMode::ReadOnly, &workspace, &[]);
        assert!(readonly.contains("(deny file-write*)"));
        assert!(!readonly.contains("(allow file-write*"));

        let offline = build_seatbelt_profile(
            SandboxMode::NetworkOff,
            &workspace,
            &[PathBuf::from("/tmp/batten-extra")],
        );
        assert!(offline.contains("(allow file-write*"));
        assert!(offline.contains("batten-extra"));
        assert!(offline.contains("(deny network*)"));
    }

    #[test]
    fn detects_sandbox_capability_json() {
        let cap = detect_sandbox_capability();
        assert!(!cap.backend.is_empty());
        let json = serde_json::to_string(&cap).unwrap();
        assert!(json.contains("kernelEnforced"));
    }
}
