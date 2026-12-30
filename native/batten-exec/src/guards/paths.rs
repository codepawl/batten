const SENSITIVE_MARKERS: &[&str] = &[
    ".ssh/",
    ".ssh\\",
    "id_rsa",
    "id_ed25519",
    "credentials.json",
    ".aws/credentials",
    ".aws\\credentials",
    ".gnupg/",
    ".gnupg\\",
    ".npmrc",
    "secrets.env",
    ".secrets.key",
    "daemon.token",
    "/etc/shadow",
    "c:\\windows\\system32",
];

const EXEMPT_DOTENV_NAMES: &[&str] = &[
    ".env.example",
    ".env.sample",
    ".env.template",
    ".env.dist",
];

pub(super) fn check_sensitive_path(
    command: &str,
    paths: &[String],
) -> Option<(&'static str, &'static str, String)> {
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
        if base_name == ".env"
            || (base_name.starts_with(".env.") && !EXEMPT_DOTENV_NAMES.contains(&base_name))
        {
            return true;
        }
    }
    false
}

pub(super) fn is_destructive_target(cleaned: &str) -> bool {
    let normalized = cleaned.replace('\\', "/");
    if matches!(
        normalized.as_str(),
        "/" | "~" | "~/" | "/*" | "$home" | "$home/" | "%userprofile%" | "%userprofile%/" | "*"
    ) {
        return true;
    }
    is_drive_root(cleaned) || is_broad_home_or_documents_root(cleaned)
}

pub(super) fn is_broad_home_or_documents_root(raw: &str) -> bool {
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

pub(super) fn is_drive_root(value: &str) -> bool {
    let bytes = value.as_bytes();
    matches!(bytes.len(), 2 | 3)
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes.len() == 2 || bytes[2] == b'\\' || bytes[2] == b'/')
}
