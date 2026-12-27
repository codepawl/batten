import { createHash } from "node:crypto";
import { PLACEHOLDER_HINT_RE, SECRET_VALUE_PATTERNS } from "./secret-leak-gate";

export interface SecretEntry {
  name?: string;
  value: string;
}

export interface SecretScrubResult {
  text: string;
  redactedCount: number;
}

const RUNTIME_SECRET_KEY_PATTERN =
  /(?:API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|ACCESS_KEY)$/i;

const PEM_PRIVATE_KEY_BLOCK_PATTERN =
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END [^\n]*PRIVATE KEY-----/g;

const PEM_PRIVATE_KEY_HEADER_PATTERN =
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g;

const GENERIC_ASSIGNMENT_SCRUB_PATTERN =
  /(^|[\s,{])([A-Za-z0-9_]*(?:api[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|secret[_-]?key|private[_-]?key|password|token|secret)[A-Za-z0-9_]*)(\s*[:=]\s*)(["']?)([A-Za-z0-9_./+=-]{12,})(\4)/gi;

const REPEATED_CHAR_DUMMY_PATTERN = /^([A-Za-z0-9])\1+$/;

const GLOBAL_SECRET_RULES = SECRET_VALUE_PATTERNS.filter(
  (rule) => rule.kind !== "private_key",
).map((rule) => ({
  label: rule.kind.toUpperCase(),
  pattern: new RegExp(rule.pattern.source, "g"),
}));

export function hashSecretTag(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 6);
}

function normalizeSecretLabel(rawName: string | undefined): string {
  const cleaned = (rawName ?? "SECRET")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_");
  return cleaned.length > 0 ? cleaned : "SECRET";
}

function formatRedactionMarker(label: string, secretValue: string): string {
  return `[REDACTED:${label}#${hashSecretTag(secretValue)}]`;
}

export function scrubSecrets(
  text: string,
  options?: { exactSecrets?: readonly SecretEntry[] },
): SecretScrubResult {
  if (!text) {
    return { text, redactedCount: 0 };
  }

  let output = text;
  let redactedCount = 0;

  // Pass 1: exact runtime secrets (longest-first to avoid partial overlaps).
  const dedupedSecrets = new Map<string, string>();
  for (const entry of options?.exactSecrets ?? []) {
    const trimmed = entry.value.trim();
    if (trimmed.length < 8) {
      continue;
    }
    if (!dedupedSecrets.has(trimmed)) {
      dedupedSecrets.set(trimmed, normalizeSecretLabel(entry.name));
    }
  }
  const sortedExact = Array.from(dedupedSecrets.entries()).sort(
    (left, right) => right[0].length - left[0].length,
  );
  for (const [secretValue, label] of sortedExact) {
    const parts = output.split(secretValue);
    if (parts.length > 1) {
      redactedCount += parts.length - 1;
      output = parts.join(formatRedactionMarker(label, secretValue));
    }
  }

  // Pass 2: PEM private key blocks and lone unclosed headers.
  output = output.replace(PEM_PRIVATE_KEY_BLOCK_PATTERN, (matchedBlock) => {
    redactedCount += 1;
    return formatRedactionMarker("PRIVATE_KEY", matchedBlock);
  });
  output = output.replace(PEM_PRIVATE_KEY_HEADER_PATTERN, (matchedHeader) => {
    redactedCount += 1;
    return formatRedactionMarker("PRIVATE_KEY", matchedHeader);
  });

  // Pass 3: known provider API key and token formats.
  for (const rule of GLOBAL_SECRET_RULES) {
    rule.pattern.lastIndex = 0;
    output = output.replace(rule.pattern, (matchedSecret) => {
      redactedCount += 1;
      return formatRedactionMarker(rule.label, matchedSecret);
    });
  }

  // Pass 4: generic secret key=value assignments, keeping key name, separator, and quotes.
  const lines = output.split(/\r?\n/);
  const updatedLines = lines.map((line) => {
    if (
      line.length === 0 ||
      line.includes("[REDACTED:") ||
      PLACEHOLDER_HINT_RE.test(line)
    ) {
      return line;
    }
    GENERIC_ASSIGNMENT_SCRUB_PATTERN.lastIndex = 0;
    return line.replace(
      GENERIC_ASSIGNMENT_SCRUB_PATTERN,
      (
        fullMatch,
        leading: string,
        keyName: string,
        separator: string,
        quote: string,
        candidateValue: string,
      ) => {
        if (REPEATED_CHAR_DUMMY_PATTERN.test(candidateValue)) {
          return fullMatch;
        }
        redactedCount += 1;
        return `${leading}${keyName}${separator}${quote}${formatRedactionMarker("SECRET", candidateValue)}${quote}`;
      },
    );
  });

  return {
    text: updatedLines.join(output.includes("\r\n") ? "\r\n" : "\n"),
    redactedCount,
  };
}

export function collectRuntimeSecrets(
  env: Record<string, string | undefined>,
  extra?: Record<string, string>,
): SecretEntry[] {
  const entries: SecretEntry[] = [];
  const seenValues = new Set<string>();

  if (extra) {
    for (const [name, rawValue] of Object.entries(extra)) {
      const value = rawValue.trim();
      if (value.length >= 8 && !seenValues.has(value)) {
        seenValues.add(value);
        entries.push({ name, value });
      }
    }
  }

  for (const [name, rawValue] of Object.entries(env)) {
    if (!RUNTIME_SECRET_KEY_PATTERN.test(name)) {
      continue;
    }
    const value = (rawValue ?? "").trim();
    if (value.length >= 12 && !seenValues.has(value)) {
      seenValues.add(value);
      entries.push({ name, value });
    }
  }

  return entries;
}
