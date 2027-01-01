import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type {
  AuditInventory,
  AuditStaticCheckResultSummary,
  StaticCheckFinding,
  StaticCheckSeverity,
} from "@batten/protocol";
import {
  GENERIC_SECRET_ASSIGNMENT_RE,
  PLACEHOLDER_HINT_RE,
  SECRET_VALUE_PATTERNS,
  isSecretEnvFilePath,
  scanGitRepoForSecretLeaks,
} from "../secret-leak-gate";
import type { TraceBus } from "../trace-bus";
import {
  detectDefaultVerifyChecks,
  loadVerifyConfig,
  runVerifyChecks,
  type VerifyCheckConfig,
  type VerifyCheckResult,
} from "../verify-gate";
import { collectRepoInventoryFallback } from "./inventory";

const ANSI_ESCAPE_RE = /\u001b\[[0-9;]*[A-Za-z]/g;
const TS_PAREN_RE = /^(.+?)\((\d+),(\d+)\):\s*(error|warning|info)\s+(TS\d+):\s*(.+)$/i;
const TS_COLON_RE = /^(.+?):(\d+):(\d+)\s*-\s*(error|warning|info)\s+(TS\d+):\s*(.+)$/i;
const RUST_HEADER_RE = /^(error|warning)(?:\[([^\]]+)\])?:\s*(.+)$/;
const RUST_LOC_RE = /^\s*-->\s+(.+?):(\d+):(\d+)\s*$/;
const COLON_DIAG_RE =
  /^((?:[A-Za-z]:[\\/])?[^:\s][^:]*?\.[A-Za-z0-9]{1,10}):(\d+)(?::(\d+))?(?::|\s+-)\s*(.+)$/;
const STACK_FRAME_RE =
  /^\s*at\s+(?:.+?\s+\()?((?:[A-Za-z]:[\\/])?[^():\s][^():]*?\.[A-Za-z0-9]{1,10}):(\d+):(\d+)\)?\s*$/;
const TEST_FAIL_HEADER_RE = /^(?:\(fail\)|FAIL\b|Error:|AssertionError:|TypeError:|ReferenceError:)\s*(.+)$/;
const ESLINT_FILE_HEADER_RE = /^((?:[A-Za-z]:[\\/])?[^\s:]+\.[A-Za-z0-9]{1,10})$/;
const ESLINT_STYLISH_LINE_RE = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)\s{2,}(\S+)\s*$/;

const TEST_FIXTURE_PATH_RE =
  /(?:^|\/)(?:__fixtures__|fixtures|testdata|__mocks__)(?:\/|$)|\.(?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+$/i;
const SAFE_ENV_TEMPLATE_NAMES = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.dist",
]);
const MAX_SECRET_SCAN_BYTES = 2 * 1024 * 1024;
const BINARY_PROBE_BYTES = 4096;

function makeFindingId(prefix: string, parts: Array<string | number | null>): string {
  const hash = createHash("sha1")
    .update(parts.map((part) => String(part ?? "")).join("\0"))
    .digest("hex")
    .slice(0, 12);
  return `${prefix}-${hash}`;
}

export function normalizeAuditFilePath(
  rawFile: string,
  checkCwd: string,
  workspaceRoot?: string,
): string | null {
  const trimmed = rawFile.trim().replace(/^["']|["']$/g, "");
  if (!trimmed || trimmed.startsWith("<") || /^(?:node|bun|internal):/i.test(trimmed)) {
    return null;
  }
  const baseCwd = resolve(checkCwd);
  const root = resolve(workspaceRoot ?? checkCwd);
  const absTarget = isAbsolute(trimmed) ? resolve(trimmed) : resolve(baseCwd, trimmed);
  const rel = relative(root, absTarget).replaceAll("\\", "/").replace(/^\.\//, "");
  if (!rel || rel === "." || rel.startsWith("../") || rel === ".." || isAbsolute(rel)) {
    return trimmed.replaceAll("\\", "/").replace(/^\.\//, "");
  }
  return rel;
}

function parseSeverity(raw: string | undefined): StaticCheckSeverity {
  const lower = (raw ?? "").toLowerCase();
  if (lower === "warning" || lower === "warn") return "warning";
  if (lower === "info" || lower === "note" || lower === "hint") return "info";
  return "error";
}

function parseTrailingSeverityAndCode(tail: string): {
  severity: StaticCheckSeverity;
  code: string | null;
  message: string;
} {
  let rest = tail.trim();
  let severity: StaticCheckSeverity = "error";
  let code: string | null = null;

  const sevMatch = /^(error|warning|warn|info)\b(?:\s*\[([^\]]+)\])?:?\s*(.*)$/i.exec(rest);
  if (sevMatch) {
    severity = parseSeverity(sevMatch[1]);
    code = sevMatch[2]?.trim() || null;
    rest = (sevMatch[3] ?? "").trim();
  }

  if (!code) {
    const codePrefix = /^([A-Z]{1,6}\d{2,5}|TS\d+|E\d{3,5}|[a-z]+(?:\/[a-z0-9-]+)+)\s+(.*)$/.exec(rest);
    if (codePrefix?.[1] && codePrefix[2]) {
      code = codePrefix[1];
      rest = codePrefix[2].trim();
    }
  }

  if (!code) {
    const trailingBracket = /^(.*?)\s+\[([a-zA-Z0-9_/-]+)\]$/.exec(rest);
    if (trailingBracket?.[1] && trailingBracket[2]) {
      rest = trailingBracket[1].trim();
      code = trailingBracket[2].trim();
    }
  }

  return { severity, code, message: rest || tail.trim() };
}

export function parseStaticCheckOutput(
  tool: string,
  output: string,
  checkCwd: string,
  workspaceRoot?: string,
): StaticCheckFinding[] {
  const cleaned = output.replace(ANSI_ESCAPE_RE, "");
  const lines = cleaned.split(/\r?\n/);
  const findings: StaticCheckFinding[] = [];
  const seen = new Set<string>();

  const pushFinding = (entry: Omit<StaticCheckFinding, "id">) => {
    const msg = entry.message.trim();
    if (!msg) return;
    const dedupeKey = `${entry.tool}\0${entry.file ?? ""}\0${entry.line ?? ""}\0${entry.code ?? ""}\0${msg}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    findings.push({
      id: makeFindingId("sc", [entry.tool, entry.file, entry.line, entry.code, msg]),
      ...entry,
      message: msg,
    });
  };

  let pendingRust: { severity: StaticCheckSeverity; code: string | null; message: string } | null = null;
  let lastTestFailure = "";
  let eslintFileHeader: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      eslintFileHeader = null;
      continue;
    }

    const tsMatch = TS_PAREN_RE.exec(line) ?? TS_COLON_RE.exec(line);
    if (tsMatch) {
      const file = normalizeAuditFilePath(tsMatch[1]!, checkCwd, workspaceRoot);
      const lineNum = Number.parseInt(tsMatch[2]!, 10);
      const colNum = Number.parseInt(tsMatch[3]!, 10);
      pushFinding({
        tool,
        file,
        line: lineNum > 0 ? lineNum : null,
        column: colNum > 0 ? colNum : null,
        severity: parseSeverity(tsMatch[4]),
        code: tsMatch[5] ?? null,
        message: tsMatch[6] ?? "",
      });
      pendingRust = null;
      continue;
    }

    const rustLoc = RUST_LOC_RE.exec(line);
    if (rustLoc && pendingRust) {
      const file = normalizeAuditFilePath(rustLoc[1]!, checkCwd, workspaceRoot);
      const lineNum = Number.parseInt(rustLoc[2]!, 10);
      const colNum = Number.parseInt(rustLoc[3]!, 10);
      pushFinding({
        tool,
        file,
        line: lineNum > 0 ? lineNum : null,
        column: colNum > 0 ? colNum : null,
        severity: pendingRust.severity,
        code: pendingRust.code,
        message: pendingRust.message,
      });
      pendingRust = null;
      continue;
    }

    const rustHeader = RUST_HEADER_RE.exec(line.trim());
    if (rustHeader && !line.trim().startsWith("error: could not compile") && !line.trim().startsWith("warning: `")) {
      pendingRust = {
        severity: parseSeverity(rustHeader[1]),
        code: rustHeader[2]?.trim() || null,
        message: rustHeader[3]?.trim() ?? "",
      };
      continue;
    }

    const stackFrame = STACK_FRAME_RE.exec(line);
    if (stackFrame) {
      const rawPath = stackFrame[1]!;
      const file = normalizeAuditFilePath(rawPath, checkCwd, workspaceRoot);
      if (file && !file.includes("node_modules/")) {
        const lineNum = Number.parseInt(stackFrame[2]!, 10);
        const colNum = Number.parseInt(stackFrame[3]!, 10);
        pushFinding({
          tool,
          file,
          line: lineNum > 0 ? lineNum : null,
          column: colNum > 0 ? colNum : null,
          severity: "error",
          code: "test_failure",
          message: lastTestFailure || line.trim(),
        });
        lastTestFailure = "";
      }
      continue;
    }

    const colonDiag = COLON_DIAG_RE.exec(line.trim());
    if (colonDiag) {
      const file = normalizeAuditFilePath(colonDiag[1]!, checkCwd, workspaceRoot);
      const lineNum = Number.parseInt(colonDiag[2]!, 10);
      const colNum = colonDiag[3] ? Number.parseInt(colonDiag[3], 10) : null;
      const parsedTail = parseTrailingSeverityAndCode(colonDiag[4]!);
      pushFinding({
        tool,
        file,
        line: lineNum > 0 ? lineNum : null,
        column: colNum && colNum > 0 ? colNum : null,
        severity: parsedTail.severity,
        code: parsedTail.code,
        message: parsedTail.message,
      });
      pendingRust = null;
      continue;
    }

    const eslintLine = ESLINT_STYLISH_LINE_RE.exec(line);
    if (eslintLine && eslintFileHeader) {
      const file = normalizeAuditFilePath(eslintFileHeader, checkCwd, workspaceRoot);
      const lineNum = Number.parseInt(eslintLine[1]!, 10);
      const colNum = Number.parseInt(eslintLine[2]!, 10);
      pushFinding({
        tool,
        file,
        line: lineNum > 0 ? lineNum : null,
        column: colNum > 0 ? colNum : null,
        severity: parseSeverity(eslintLine[3]),
        code: eslintLine[5] ?? null,
        message: eslintLine[4] ?? "",
      });
      continue;
    }

    const testFail = TEST_FAIL_HEADER_RE.exec(line.trim());
    if (testFail?.[1]) {
      lastTestFailure = testFail[1].trim();
      continue;
    }

    const trimmed = line.trim();
    if (ESLINT_FILE_HEADER_RE.test(trimmed) && !trimmed.includes(" ")) {
      eslintFileHeader = trimmed;
    } else if (!trimmed.startsWith("|") && !/^\d+\s*\|/.test(trimmed)) {
      pendingRust = null;
    }
  }

  return findings;
}

export function discoverAuditStaticChecks(workingDirectory: string): {
  source: "config" | "polyglot";
  checks: VerifyCheckConfig[];
} {
  const rootDir = resolve(workingDirectory);
  const loaded = loadVerifyConfig(rootDir);
  if (loaded.found) {
    return { source: "config", checks: loaded.config.checks };
  }

  const checks: VerifyCheckConfig[] = [...detectDefaultVerifyChecks(rootDir)];
  const existingKeys = new Set(
    checks.map((c) => `${resolve(rootDir, c.cwd ?? ".")}::${c.command.join(" ")}`),
  );
  const existingNames = new Set(checks.map((c) => c.name));

  const appendUnique = (check: VerifyCheckConfig) => {
    const key = `${resolve(rootDir, check.cwd ?? ".")}::${check.command.join(" ")}`;
    if (existingKeys.has(key)) return;
    let name = check.name;
    let suffix = 2;
    while (existingNames.has(name)) {
      name = `${check.name}-${suffix}`;
      suffix += 1;
    }
    existingKeys.add(key);
    existingNames.add(name);
    checks.push({ ...check, name });
  };

  if (existsSync(join(rootDir, "Cargo.toml"))) {
    appendUnique({
      name: "cargo-check",
      command: ["cargo", "check", "--message-format=short"],
      timeoutMs: 120_000,
      required: true,
    });
    appendUnique({
      name: "cargo-test",
      command: ["cargo", "test"],
      timeoutMs: 120_000,
      required: true,
    });
  }

  if (existsSync(join(rootDir, "native", "batten-exec", "Cargo.toml"))) {
    appendUnique({
      name: "batten-exec-check",
      command: ["cargo", "check", "--message-format=short"],
      cwd: "native/batten-exec",
      timeoutMs: 120_000,
      required: true,
    });
    appendUnique({
      name: "batten-exec-test",
      command: ["cargo", "test"],
      cwd: "native/batten-exec",
      timeoutMs: 120_000,
      required: true,
    });
  }

  const pyprojectPath = join(rootDir, "pyproject.toml");
  if (existsSync(pyprojectPath)) {
    let rawPyproject = "";
    try {
      rawPyproject = readFileSync(pyprojectPath, "utf8");
    } catch {
      rawPyproject = "";
    }
    if (/\bruff\b/i.test(rawPyproject)) {
      appendUnique({
        name: "ruff",
        command: ["uv", "run", "--no-project", "ruff", "check", "."],
        timeoutMs: 60_000,
        required: false,
      });
    }
    if (/\bpytest\b/i.test(rawPyproject)) {
      appendUnique({
        name: "pytest",
        command: ["uv", "run", "--no-project", "pytest"],
        timeoutMs: 120_000,
        required: true,
      });
    }
  }

  return { source: "polyglot", checks };
}

function redactSecretPreview(rawValue: string): string {
  const trimmed = rawValue.trim();
  return trimmed.length <= 6 ? "***" : `${trimmed.slice(0, 4)}***`;
}

export interface ScanWorkspaceSecretsOptions {
  includeTestFixtures?: boolean;
}

export function scanWorkspaceSecretsForAudit(
  workingDirectory: string,
  inventory: AuditInventory,
  options: ScanWorkspaceSecretsOptions = {},
): StaticCheckFinding[] {
  const rootDir = resolve(workingDirectory);
  const includeTestFixtures = options.includeTestFixtures ?? false;
  const findings: StaticCheckFinding[] = [];
  const seen = new Set<string>();

  for (const fileEntry of inventory.files) {
    const relPath = fileEntry.path.replaceAll("\\", "/");
    const baseName = (relPath.split("/").pop() ?? relPath).toLowerCase();
    if (SAFE_ENV_TEMPLATE_NAMES.has(baseName)) {
      continue;
    }
    if (!includeTestFixtures && TEST_FIXTURE_PATH_RE.test(relPath)) {
      continue;
    }

    if (isSecretEnvFilePath(relPath)) {
      const key = `secret_file:${relPath}:1`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push({
          id: makeFindingId("sec", ["secret-scan", relPath, 1, "secret_file"]),
          tool: "secret-scan",
          file: relPath,
          line: 1,
          column: null,
          severity: "error",
          code: "secret_file",
          message: `Sensitive secret or .env file present in workspace (${relPath}).`,
        });
      }
    }

    const fullPath = join(rootDir, relPath);
    let buffer: Buffer;
    try {
      const st = statSync(fullPath);
      if (!st.isFile() || st.size > MAX_SECRET_SCAN_BYTES) continue;
      buffer = readFileSync(fullPath);
    } catch {
      continue;
    }
    if (buffer.subarray(0, Math.min(buffer.length, BINARY_PROBE_BYTES)).includes(0)) {
      continue;
    }

    const lines = buffer.toString("utf8").split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx]!;
      if (!line) {
        continue;
      }
      const lineNumber = idx + 1;
      let matchedSpecific = false;

      for (const rule of SECRET_VALUE_PATTERNS) {
        const match = rule.pattern.exec(line);
        if (!match?.[0]) continue;
        matchedSpecific = true;
        const preview = rule.kind === "private_key" ? "BEGIN PRIVATE KEY" : redactSecretPreview(match[0]);
        const key = `${rule.kind}:${relPath}:${lineNumber}`;
        if (!seen.has(key)) {
          seen.add(key);
          findings.push({
            id: makeFindingId("sec", ["secret-scan", relPath, lineNumber, rule.kind]),
            tool: "secret-scan",
            file: relPath,
            line: lineNumber,
            column: (match.index ?? 0) + 1,
            severity: "error",
            code: rule.kind,
            message: `${rule.label} detected (${preview}).`,
          });
        }
      }

      if (matchedSpecific || PLACEHOLDER_HINT_RE.test(line)) continue;
      const generic = GENERIC_SECRET_ASSIGNMENT_RE.exec(line);
      if (generic?.[1] && !/^([A-Za-z])\1+$/.test(generic[1])) {
        const key = `generic_secret:${relPath}:${lineNumber}`;
        if (!seen.has(key)) {
          seen.add(key);
          findings.push({
            id: makeFindingId("sec", ["secret-scan", relPath, lineNumber, "generic_secret"]),
            tool: "secret-scan",
            file: relPath,
            line: lineNumber,
            column: (generic.index ?? 0) + 1,
            severity: "error",
            code: "generic_secret",
            message: `Hardcoded secret assignment detected (${redactSecretPreview(generic[1])}).`,
          });
        }
      }
    }
  }

  return findings;
}

export interface RunStaticAuditChecksOptions {
  inventory?: AuditInventory;
  checks?: VerifyCheckConfig[];
  skipVerifyChecks?: boolean;
  includeTestFixtures?: boolean;
  includeGitScan?: boolean;
  traceBus?: TraceBus | null;
  threadId?: string;
  branchId?: string;
}

export interface StaticAuditChecksReport {
  passed: boolean;
  durationMs: number;
  results: AuditStaticCheckResultSummary[];
  findings: StaticCheckFinding[];
}

export async function runStaticAuditChecks(
  workingDirectory: string,
  options: RunStaticAuditChecksOptions = {},
): Promise<StaticAuditChecksReport> {
  const startedAt = performance.now();
  const rootDir = resolve(workingDirectory);
  const inventory = options.inventory ?? collectRepoInventoryFallback(rootDir);

  const summaryResults: AuditStaticCheckResultSummary[] = [];
  const allFindings: StaticCheckFinding[] = [];
  let verifyPassed = true;

  if (!options.skipVerifyChecks) {
    const checks = options.checks ?? discoverAuditStaticChecks(rootDir).checks;
    const verifyResults: VerifyCheckResult[] = await runVerifyChecks(checks, rootDir);
    for (const res of verifyResults) {
      const checkFindings = res.findings ?? [];
      summaryResults.push({
        name: res.name,
        passed: res.passed,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        findingCount: checkFindings.length,
      });
      allFindings.push(...checkFindings);
      if (res.required && !res.passed) {
        verifyPassed = false;
      }
    }
  }

  const secretStartedAt = performance.now();
  const workspaceSecrets = scanWorkspaceSecretsForAudit(rootDir, inventory, {
    includeTestFixtures: options.includeTestFixtures,
  });
  const seenFileKinds = new Set(
    workspaceSecrets.map((f) => `${f.code ?? ""}::${f.file ?? ""}`),
  );

  if (options.includeGitScan !== false) {
    for (const mode of ["staged", "outgoing"] as const) {
      const gitScan = scanGitRepoForSecretLeaks(rootDir, mode);
      for (const gitFinding of gitScan.findings) {
        const rel = normalizeAuditFilePath(gitFinding.filePath, rootDir, rootDir) ?? gitFinding.filePath;
        if (!options.includeTestFixtures && TEST_FIXTURE_PATH_RE.test(rel)) {
          continue;
        }
        const fileKindKey = `${gitFinding.kind}::${rel}`;
        if (seenFileKinds.has(fileKindKey)) continue;
        seenFileKinds.add(fileKindKey);
        workspaceSecrets.push({
          id: makeFindingId("sec", ["secret-scan", rel, 1, gitFinding.kind, mode]),
          tool: "secret-scan",
          file: rel,
          line: 1,
          column: null,
          severity: "error",
          code: gitFinding.kind,
          message: `${gitFinding.label} detected in git ${mode} (${gitFinding.redactedPreview}).`,
        });
      }
    }
  }

  const secretDurationMs = Number((performance.now() - secretStartedAt).toFixed(3));
  summaryResults.push({
    name: "secret-scan",
    passed: workspaceSecrets.length === 0,
    exitCode: workspaceSecrets.length === 0 ? 0 : 1,
    durationMs: secretDurationMs,
    findingCount: workspaceSecrets.length,
  });
  allFindings.push(...workspaceSecrets);

  const totalDurationMs = Number((performance.now() - startedAt).toFixed(3));
  const passed = verifyPassed && workspaceSecrets.length === 0;

  options.traceBus?.emit({
    kind: "verify_gate",
    threadId: options.threadId,
    branchId: options.branchId,
    durationMs: totalDurationMs,
    outcome: passed ? "pass" : "fail",
    detail: `static-audit checks=${summaryResults.length} findings=${allFindings.length}`,
  });

  return {
    passed,
    durationMs: totalDurationMs,
    results: summaryResults,
    findings: allFindings,
  };
}
