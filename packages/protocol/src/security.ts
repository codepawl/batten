import { z } from "zod";

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const ABSOLUTE_PATH_PATTERN = /^(?:[\\/]|[A-Za-z]:)/;
const EXPLICIT_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const STRICT_LOOPBACK_IPV4_PATTERN =
  /^127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV4_MAPPED_LOOPBACK_DOTTED_PATTERN =
  /^::ffff:127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV4_MAPPED_LOOPBACK_HEX_PATTERN =
  /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/;
const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const ENV_VAR_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const AUDIO_DATA_URL_PATTERN =
  /^data:audio\/[a-z0-9.+-]+(?:;[a-z0-9=.-]+)*;base64,[A-Za-z0-9+/=\s]+$/i;

const CLOUD_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "metadata.google.internal",
  "metadata.goog",
  "fd00:ec2::254",
  "::ffff:169.254.169.254",
  "::ffff:a9fe:a9fe",
  "::ffff:a9fe:aa02",
]);

const DANGEROUS_ENV_VAR_NAMES = new Set([
  "PATH",
  "PATHEXT",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "NODE_OPTIONS",
  "NODE_EXTRA_CA_CERTS",
  "BUN_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "RUBYOPT",
  "PERL5OPT",
  "BASH_ENV",
  "ENV",
  "IFS",
  "PROMPT_COMMAND",
  "ZDOTDIR",
  "COMSPEC",
  "SHELL",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "GIT_SSH_COMMAND",
  "GIT_EXEC_PATH",
]);

function stripIpv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

export function isSafeRelativeAuditPath(value: string): boolean {
  if (value.length === 0 || value.length > 1024 || value !== value.trim()) {
    return false;
  }
  if (CONTROL_CHAR_PATTERN.test(value) || ABSOLUTE_PATH_PATTERN.test(value)) {
    return false;
  }
  const segments = value.replaceAll("\\", "/").split("/");
  return !segments.includes("..");
}

export const SafeRelativeAuditPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    isSafeRelativeAuditPath,
    "Audit path must be a relative path without control characters, drive prefixes, or '..' traversal segments",
  );

export function extractUrlHostname(rawUrl?: string | null): string {
  const trimmed = (rawUrl ?? "").trim();
  if (trimmed.length === 0) {
    return "";
  }
  const candidate = EXPLICIT_SCHEME_PATTERN.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    return new URL(candidate).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function isLoopbackHostname(host: string): boolean {
  const normalized = stripIpv6Brackets(host.trim().toLowerCase()).replace(/\.+$/, "");
  if (normalized.length === 0) {
    return false;
  }
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "0.0.0.0" ||
    normalized === "::1" ||
    normalized === "::"
  ) {
    return true;
  }
  return (
    STRICT_LOOPBACK_IPV4_PATTERN.test(normalized) ||
    IPV4_MAPPED_LOOPBACK_DOTTED_PATTERN.test(normalized) ||
    IPV4_MAPPED_LOOPBACK_HEX_PATTERN.test(normalized)
  );
}

export function isLoopbackBaseUrl(baseUrl?: string | null): boolean {
  const host = extractUrlHostname(baseUrl);
  return isLoopbackHostname(host);
}

function isValidHttpUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return false;
  }
  const normalizedHost = stripIpv6Brackets(parsed.hostname.toLowerCase()).replace(/\.+$/, "");
  if (normalizedHost.length === 0) {
    return false;
  }
  return !CLOUD_METADATA_HOSTS.has(normalizedHost);
}

export const HttpUrlSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine(
    isValidHttpUrl,
    "URL must use http:// or https:// without embedded credentials or cloud metadata hosts",
  );

export const EnvVarNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(ENV_VAR_NAME_PATTERN, "Environment variable name must match /^[A-Za-z_][A-Za-z0-9_]*$/")
  .refine(
    (name) => !DANGEROUS_ENV_VAR_NAMES.has(name.toUpperCase()),
    "Environment variable name is restricted for security",
  );

function hasTraversalSegment(pathname: string): boolean {
  return pathname.replaceAll("\\", "/").split("/").includes("..");
}

export const AudioDataUrlSchema = z
  .string()
  .min(1)
  .max(400_000)
  .refine(
    (value) => AUDIO_DATA_URL_PATTERN.test(value),
    "Custom audio must be a valid base64 data:audio/* URI",
  );

function decodeIterative(input: string, maxPasses = 3): string | null {
  let current = input;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (decoded === current) {
      break;
    }
    current = decoded;
  }
  return current;
}

function hasUnsafeUriPart(value: string): boolean {
  if (/[\s\u0000-\u001f\u007f\\]/.test(value) || hasTraversalSegment(value)) {
    return true;
  }
  const decoded = decodeIterative(value);
  if (decoded === null) {
    return true;
  }
  return /[\s\u0000-\u001f\u007f\\]/.test(decoded) || hasTraversalSegment(decoded);
}

export function isValidMcpUiResourceUri(uri: string): boolean {
  if (uri.length === 0 || /[\s\u0000-\u001f\u007f\\]/.test(uri)) {
    return false;
  }
  if (!uri.toLowerCase().startsWith("ui://")) {
    return false;
  }
  const rawAfterScheme = uri.slice("ui://".length).split(/[?#]/, 1)[0] ?? "";
  if (hasUnsafeUriPart(rawAfterScheme)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  if (parsed.protocol !== "ui:") {
    return false;
  }
  if (parsed.hostname.length === 0) {
    return false;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return false;
  }
  return !hasUnsafeUriPart(parsed.pathname);
}

export function isValidMcpServerName(name: string): boolean {
  return MCP_SERVER_NAME_PATTERN.test(name) && !name.includes("..");
}

export const SafeRelativeAuditDirSchema = z
  .string()
  .max(1024)
  .refine(
    (value) => value === "" || isSafeRelativeAuditPath(value),
    "Audit directory must be empty or a relative path without control characters, drive prefixes, or '..' traversal segments",
  );

function isValidHttpSourceUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:";
}

export const SafeSourceUrlSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine(isValidHttpSourceUrl, "Source URL must use http:// or https://");

const GIT_REF_FORBIDDEN_CHARS_PATTERN = /[~^:?*[\]\\]/;
const GIT_REF_WS_OR_CTRL_PATTERN = /[\s\u0000-\u001f\u007f]/;

export function isValidGitBranchName(value: string): boolean {
  if (value.length === 0 || value.length > 255 || value === "@") {
    return false;
  }
  if (GIT_REF_WS_OR_CTRL_PATTERN.test(value) || GIT_REF_FORBIDDEN_CHARS_PATTERN.test(value)) {
    return false;
  }
  if (
    value.startsWith("-") ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.endsWith(".") ||
    value.endsWith(".lock")
  ) {
    return false;
  }
  if (value.includes("..") || value.includes("@{") || value.includes("//")) {
    return false;
  }
  return true;
}

export const SafeGitBranchNameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(isValidGitBranchName, "Invalid git branch or ref name");
