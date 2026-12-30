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

    let destructive_alias = evaluate_request(&GuardRequest {
        id: "disabled-umbrella".to_string(),
        tool: "bash".to_string(),
        command: "rm -rf /".to_string(),
        paths: Vec::new(),
        disabled_rules: vec!["destructive_command".to_string()],
    });
    assert_eq!(destructive_alias.action, "allow");
}

#[test]
fn splits_segments_respecting_quotes() {
    assert_eq!(
        rules::split_segments("rg \"foo|bar\" src; echo \"a & b\""),
        vec!["rg \"foo|bar\" src", "echo \"a & b\""]
    );
    assert_eq!(
        eval_command("rg \"rm -rf /|python evil.py\" src").action,
        "allow"
    );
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
    assert_eq!(
        eval_command("uv run --no-project python test.py").action,
        "allow"
    );
}

#[test]
fn asks_on_sensitive_paths_and_exempts_dotenv_templates() {
    assert_eq!(
        eval_command("cat ~/.ssh/id_ed25519").rule,
        Some("sensitive_path")
    );
    assert_eq!(
        eval_command("echo SECRET=1>.env").rule,
        Some("sensitive_path")
    );
    assert_eq!(
        eval_command("cat secrets.env").rule,
        Some("sensitive_path")
    );
    assert_eq!(
        eval_command("cat daemon.token").rule,
        Some("sensitive_path")
    );
    assert_eq!(
        eval_command("cat ~/.gnupg/secring.gpg").rule,
        Some("sensitive_path")
    );
    assert_eq!(eval_command("cat .env.example").action, "allow");
    assert_eq!(eval_command("cat .env.sample").action, "allow");
    assert_eq!(eval_command("cat .env.template").action, "allow");
    assert_eq!(eval_command("cat .env.dist").action, "allow");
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
    let win_docs = concat!("rg TODO C:\\", "Users", "\\alice\\Documents");
    let unix_home = concat!("rg TODO /", "Users", "/alice");
    let unix_docs = concat!("rg TODO /", "Users", "/alice/Documents");
    let unix_repo = concat!("rg TODO /", "Users", "/alice/Documents/batten");
    let linux_home = concat!("rg TODO /", "home", "/alice");
    assert_eq!(eval_command("rg TODO ~").rule, Some("root_paths"));
    assert_eq!(eval_command(win_docs).rule, Some("root_paths"));
    assert_eq!(eval_command(unix_home).rule, Some("root_paths"));
    assert_eq!(eval_command(unix_docs).rule, Some("root_paths"));
    assert_eq!(eval_command(linux_home).rule, Some("root_paths"));
    assert_eq!(eval_command(unix_repo).action, "allow");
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
