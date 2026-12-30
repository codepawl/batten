import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { TraceBus } from "./trace-bus";
import { isWindowsStoreAliasStub } from "./shared/executable-resolver";

export interface LspServerCandidate {
  command: string;
  args: string[];
  workspaceRelativePaths?: string[];
  extraAbsolutePaths?: string[];
}

export interface LspServerSpec {
  id: string;
  label: string;
  extensions: string[];
  languageIdByExt: Record<string, string>;
  candidates: LspServerCandidate[];
  installHint: string;
}

export interface LspServerStatus {
  id: string;
  label: string;
  extensions: string[];
  available: boolean;
  executablePath: string | null;
  installHint: string;
  running: boolean;
  workspaceRoot: string | null;
  requestCount: number;
  avgLatencyMs: number;
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface LspDiagnosticItem {
  filePath: string;
  line: number;
  character: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source?: string;
  code?: string | number;
}

export interface LspDiagnosticsResult {
  available: boolean;
  serverId: string | null;
  diagnostics: LspDiagnosticItem[];
  formatted: string;
  durationMs: number;
}

export interface LspLocationItem {
  filePath: string;
  line: number;
  character: number;
  endLine?: number;
  endCharacter?: number;
}

export interface LspLocationsResult {
  available: boolean;
  serverId: string | null;
  locations: LspLocationItem[];
  formatted: string;
  durationMs: number;
}

export interface LspSymbolItem {
  name: string;
  kind: string;
  filePath: string;
  line: number;
  character: number;
  containerName?: string;
}

export interface LspSymbolsResult {
  available: boolean;
  serverId: string | null;
  symbols: LspSymbolItem[];
  formatted: string;
  durationMs: number;
}

export interface LspHubOptions {
  traceBus?: TraceBus | null;
  specs?: LspServerSpec[];
  idleTimeoutMs?: number;
  requestTimeoutMs?: number;
  env?: Record<string, string>;
}

interface PendingRpcRequest {
  method: string;
  startedAt: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

interface OpenDocumentState {
  version: number;
  text: string;
}

interface LspSessionStats {
  requestCount: number;
  totalLatencyMs: number;
  lastLatencyMs: number | null;
  lastError: string | null;
}

interface LspServerSession {
  spec: LspServerSpec;
  workspaceRoot: string;
  executablePath: string;
  args: string[];
  subprocess: Bun.Subprocess<"pipe", "pipe", "pipe">;
  nextId: number;
  pending: Map<number, PendingRpcRequest>;
  openDocuments: Map<string, OpenDocumentState>;
  diagnosticsByUri: Map<string, LspDiagnosticItem[]>;
  diagnosticWaiters: Map<string, Array<(items: LspDiagnosticItem[]) => void>>;
  diagnosticSeq: Map<string, number>;
  readLoopPromise: Promise<void>;
  capabilities: Record<string, unknown>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  initialized: boolean;
  disposed: boolean;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string };
}

const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const HEADER_SEPARATOR = Buffer.from("\r\n\r\n", "ascii");

const SYMBOL_KIND_NAMES: Record<number, string> = {
  1: "File",
  2: "Module",
  3: "Namespace",
  4: "Package",
  5: "Class",
  6: "Method",
  7: "Property",
  8: "Field",
  9: "Constructor",
  10: "Enum",
  11: "Interface",
  12: "Function",
  13: "Variable",
  14: "Constant",
  15: "String",
  16: "Number",
  17: "Boolean",
  18: "Array",
  19: "Object",
  20: "Key",
  21: "Null",
  22: "EnumMember",
  23: "Struct",
  24: "Event",
  25: "Operator",
  26: "TypeParameter",
};

function cargoBinCandidates(binaryName: string): string[] {
  const exeName = process.platform === "win32" ? `${binaryName}.exe` : binaryName;
  return [join(homedir(), ".cargo", "bin", exeName)];
}

export const BUILTIN_LSP_SPECS: LspServerSpec[] = [
  {
    id: "typescript",
    label: "TypeScript",
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    languageIdByExt: {
      ".ts": "typescript",
      ".mts": "typescript",
      ".cts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".jsx": "javascriptreact",
    },
    candidates: [
      {
        command: "typescript-language-server",
        args: ["--stdio"],
        workspaceRelativePaths: [
          "node_modules/.bin/typescript-language-server.cmd",
          "node_modules/.bin/typescript-language-server",
        ],
      },
    ],
    installHint: "npm i -g typescript-language-server typescript",
  },
  {
    id: "python",
    label: "Python",
    extensions: [".py", ".pyi"],
    languageIdByExt: {
      ".py": "python",
      ".pyi": "python",
    },
    candidates: [
      { command: "basedpyright-langserver", args: ["--stdio"] },
      { command: "pyright-langserver", args: ["--stdio"] },
    ],
    installHint: "uv tool install basedpyright",
  },
  {
    id: "rust",
    label: "Rust",
    extensions: [".rs"],
    languageIdByExt: { ".rs": "rust" },
    candidates: [
      {
        command: "rust-analyzer",
        args: [],
        extraAbsolutePaths: cargoBinCandidates("rust-analyzer"),
      },
    ],
    installHint: "rustup component add rust-analyzer",
  },
  {
    id: "go",
    label: "Go",
    extensions: [".go"],
    languageIdByExt: { ".go": "go" },
    candidates: [{ command: "gopls", args: ["serve"] }],
    installHint: "go install golang.org/x/tools/gopls@latest",
  },
];

function canonicalizeUri(uri: string): string {
  if (process.platform !== "win32") {
    return uri;
  }
  const normalized = uri.replace(/^file:\/\/\/([A-Z]):/i, (_match, drive: string) => {
    return `file:///${drive.toLowerCase()}:`;
  });
  return normalized.replace(/%3A/gi, ":");
}

function filePathToCanonicalUri(filePath: string): string {
  return canonicalizeUri(pathToFileURL(resolve(filePath)).href);
}

function uriToRelativePath(workspaceRoot: string, uri: string): string {
  try {
    const filePath = fileURLToPath(uri);
    const rel = relative(workspaceRoot, filePath);
    if (!rel || rel.startsWith("..")) {
      return filePath.replace(/\\/g, "/");
    }
    return rel.replace(/\\/g, "/");
  } catch {
    return uri;
  }
}

function severityLabel(severityCode: unknown): LspDiagnosticItem["severity"] {
  switch (severityCode) {
    case 1:
      return "error";
    case 2:
      return "warning";
    case 3:
      return "info";
    case 4:
      return "hint";
    default:
      return "warning";
  }
}

function encodeJsonRpcFrame(payload: Record<string, unknown>): Buffer {
  const bodyBuffer = Buffer.from(JSON.stringify(payload), "utf8");
  const headerBuffer = Buffer.from(`Content-Length: ${bodyBuffer.byteLength}\r\n\r\n`, "ascii");
  return Buffer.concat([headerBuffer, bodyBuffer]);
}

function resolveExecutableOnPath(
  candidate: string,
  env: Record<string, string | undefined>,
): string | null {
  if (isAbsolute(candidate) || candidate.includes("/") || candidate.includes("\\")) {
    return existsSync(candidate) ? candidate : null;
  }
  const pathValue = env["PATH"] ?? env["Path"] ?? "";
  const pathEntries = pathValue.split(delimiter).filter(Boolean);
  const pathExts =
    process.platform === "win32"
      ? (env["PATHEXT"] ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .map((entry) => entry.trim().toLowerCase())
          .filter(Boolean)
      : [""];
  for (const folder of pathEntries) {
    if (process.platform === "win32") {
      const lowerCandidate = candidate.toLowerCase();
      const hasKnownExt = pathExts.some((ext) => lowerCandidate.endsWith(ext));
      if (hasKnownExt) {
        const direct = join(folder, candidate);
        if (existsSync(direct) && !isWindowsStoreAliasStub(direct)) {
          return direct;
        }
      }
      for (const ext of pathExts) {
        const withExt = join(folder, `${candidate}${ext}`);
        if (existsSync(withExt) && !isWindowsStoreAliasStub(withExt)) {
          return withExt;
        }
      }
    } else {
      const fullPath = join(folder, candidate);
      if (existsSync(fullPath)) {
        return fullPath;
      }
    }
  }
  return null;
}

function resolveCandidateExecutable(
  spec: LspServerSpec,
  workingDirectory: string | undefined,
  env: Record<string, string | undefined>,
): { executablePath: string; args: string[] } | null {
  for (const candidate of spec.candidates) {
    if (workingDirectory && candidate.workspaceRelativePaths) {
      for (const relPath of candidate.workspaceRelativePaths) {
        const fullPath = join(workingDirectory, relPath);
        if (existsSync(fullPath)) {
          return { executablePath: fullPath, args: candidate.args };
        }
      }
    }
    const onPath = resolveExecutableOnPath(candidate.command, env);
    if (onPath) {
      return { executablePath: onPath, args: candidate.args };
    }
    if (candidate.extraAbsolutePaths) {
      for (const absPath of candidate.extraAbsolutePaths) {
        if (existsSync(absPath)) {
          return { executablePath: absPath, args: candidate.args };
        }
      }
    }
  }
  return null;
}

function formatDiagnosticItems(items: LspDiagnosticItem[], limit = 25): string {
  if (items.length === 0) {
    return "";
  }
  const capped = items.slice(0, limit);
  const lines = capped.map((item) => {
    const codePart = item.code !== undefined ? ` (${item.code})` : "";
    const sourcePart = item.source ? `${item.source}: ` : "";
    return `${item.filePath}:${item.line}:${item.character} [${item.severity}] ${sourcePart}${item.message}${codePart}`;
  });
  const remaining = items.length - capped.length;
  if (remaining > 0) {
    lines.push(`... (${remaining} more diagnostics)`);
  }
  return lines.join("\n");
}

function formatLocationItems(items: LspLocationItem[], limit = 40): string {
  if (items.length === 0) {
    return "(no locations found)";
  }
  const capped = items.slice(0, limit);
  const lines = capped.map((item) => `${item.filePath}:${item.line}:${item.character}`);
  const remaining = items.length - capped.length;
  if (remaining > 0) {
    lines.push(`... (${remaining} more locations)`);
  }
  return lines.join("\n");
}

function formatSymbolItems(items: LspSymbolItem[], limit = 60): string {
  if (items.length === 0) {
    return "(no symbols found)";
  }
  const capped = items.slice(0, limit);
  const lines = capped.map((item) => {
    const container = item.containerName ? ` (${item.containerName})` : "";
    return `${item.filePath}:${item.line}:${item.character} ${item.kind} ${item.name}${container}`;
  });
  const remaining = items.length - capped.length;
  if (remaining > 0) {
    lines.push(`... (${remaining} more symbols)`);
  }
  return lines.join("\n");
}

function parseRawDiagnostics(
  workspaceRoot: string,
  fallbackUri: string,
  rawItems: unknown,
): LspDiagnosticItem[] {
  if (!Array.isArray(rawItems)) {
    return [];
  }
  const parsed: LspDiagnosticItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const range = record["range"] as { start?: { line?: number; character?: number } } | undefined;
    const message = typeof record["message"] === "string" ? record["message"].trim() : "";
    if (!message) {
      continue;
    }
    const line = typeof range?.start?.line === "number" ? range.start.line + 1 : 1;
    const character = typeof range?.start?.character === "number" ? range.start.character + 1 : 1;
    parsed.push({
      filePath: uriToRelativePath(workspaceRoot, fallbackUri),
      line,
      character,
      severity: severityLabel(record["severity"]),
      message,
      source: typeof record["source"] === "string" ? record["source"] : undefined,
      code:
        typeof record["code"] === "string" || typeof record["code"] === "number"
          ? record["code"]
          : undefined,
    });
  }
  return parsed;
}

function parseRawLocations(workspaceRoot: string, rawResult: unknown): LspLocationItem[] {
  if (!rawResult) {
    return [];
  }
  const entries = Array.isArray(rawResult) ? rawResult : [rawResult];
  const parsed: LspLocationItem[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const uri =
      typeof record["targetUri"] === "string"
        ? record["targetUri"]
        : typeof record["uri"] === "string"
          ? record["uri"]
          : "";
    const rangeRecord = (record["targetSelectionRange"] ??
      record["targetRange"] ??
      record["range"]) as
      | {
          start?: { line?: number; character?: number };
          end?: { line?: number; character?: number };
        }
      | undefined;
    if (!uri || !rangeRecord?.start) {
      continue;
    }
    parsed.push({
      filePath: uriToRelativePath(workspaceRoot, uri),
      line: typeof rangeRecord.start.line === "number" ? rangeRecord.start.line + 1 : 1,
      character:
        typeof rangeRecord.start.character === "number" ? rangeRecord.start.character + 1 : 1,
      endLine: typeof rangeRecord.end?.line === "number" ? rangeRecord.end.line + 1 : undefined,
      endCharacter:
        typeof rangeRecord.end?.character === "number" ? rangeRecord.end.character + 1 : undefined,
    });
  }
  return parsed;
}

function flattenDocumentSymbols(
  workspaceRoot: string,
  fileUri: string,
  rawSymbols: unknown,
  parentName?: string,
  out: LspSymbolItem[] = [],
): LspSymbolItem[] {
  if (!Array.isArray(rawSymbols)) {
    return out;
  }
  for (const entry of rawSymbols) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const name = typeof record["name"] === "string" ? record["name"] : "";
    if (!name) {
      continue;
    }
    const kindCode = typeof record["kind"] === "number" ? record["kind"] : 0;
    const kind = SYMBOL_KIND_NAMES[kindCode] ?? "Symbol";
    const location = record["location"] as
      | { uri?: string; range?: { start?: { line?: number; character?: number } } }
      | undefined;
    const range = (record["selectionRange"] ?? record["range"] ?? location?.range) as
      | { start?: { line?: number; character?: number } }
      | undefined;
    const targetUri = typeof location?.uri === "string" ? location.uri : fileUri;
    const line = typeof range?.start?.line === "number" ? range.start.line + 1 : 1;
    const character = typeof range?.start?.character === "number" ? range.start.character + 1 : 1;
    const containerName =
      typeof record["containerName"] === "string" && record["containerName"].length > 0
        ? record["containerName"]
        : parentName;
    out.push({
      name,
      kind,
      filePath: uriToRelativePath(workspaceRoot, targetUri),
      line,
      character,
      containerName,
    });
    if (Array.isArray(record["children"])) {
      flattenDocumentSymbols(workspaceRoot, targetUri, record["children"], name, out);
    }
  }
  return out;
}

export class LspHub {
  private readonly traceBus: TraceBus | null;
  private readonly specs: LspServerSpec[];
  private readonly idleTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly envOverrides?: Record<string, string>;
  private readonly sessions = new Map<string, LspServerSession>();
  private readonly statsByServerId = new Map<string, LspSessionStats>();
  private disposed = false;

  constructor(options: LspHubOptions = {}) {
    this.traceBus = options.traceBus ?? null;
    this.specs = options.specs ?? BUILTIN_LSP_SPECS;
    this.idleTimeoutMs = Math.max(1000, options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS);
    this.requestTimeoutMs = Math.max(500, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    this.envOverrides = options.env;
  }

  private effectiveEnv(): Record<string, string | undefined> {
    if (!this.envOverrides) {
      return process.env;
    }
    return { ...process.env, ...this.envOverrides };
  }

  private getOrCreateStats(serverId: string): LspSessionStats {
    let existing = this.statsByServerId.get(serverId);
    if (!existing) {
      existing = {
        requestCount: 0,
        totalLatencyMs: 0,
        lastLatencyMs: null,
        lastError: null,
      };
      this.statsByServerId.set(serverId, existing);
    }
    return existing;
  }

  private findSpecForFile(filePath: string): LspServerSpec | null {
    const extension = extname(filePath).toLowerCase();
    if (!extension) {
      return null;
    }
    return this.specs.find((spec) => spec.extensions.includes(extension)) ?? null;
  }

  private sessionKey(specId: string, workspaceRoot: string): string {
    const normalizedRoot =
      process.platform === "win32"
        ? resolve(workspaceRoot).toLowerCase()
        : resolve(workspaceRoot);
    return `${specId}::${normalizedRoot}`;
  }

  detectServers(workingDirectory?: string): LspServerStatus[] {
    const env = this.effectiveEnv();
    return this.specs.map((spec) => {
      const resolved = resolveCandidateExecutable(spec, workingDirectory, env);
      const activeSession = [...this.sessions.values()].find(
        (session) => session.spec.id === spec.id && !session.disposed && session.subprocess.exitCode === null,
      );
      const stats = this.statsByServerId.get(spec.id);
      const avgLatencyMs =
        stats && stats.requestCount > 0
          ? Number((stats.totalLatencyMs / stats.requestCount).toFixed(1))
          : 0;
      return {
        id: spec.id,
        label: spec.label,
        extensions: [...spec.extensions],
        available: Boolean(resolved),
        executablePath: resolved?.executablePath ?? null,
        installHint: spec.installHint,
        running: Boolean(activeSession),
        workspaceRoot: activeSession?.workspaceRoot ?? null,
        requestCount: stats?.requestCount ?? 0,
        avgLatencyMs,
        lastLatencyMs: stats?.lastLatencyMs ?? null,
        lastError: stats?.lastError ?? null,
      };
    });
  }

  private recordRequestStats(
    serverId: string,
    method: string,
    durationMs: number,
    outcome: "ok" | "error",
    errorMessage?: string,
  ): void {
    const stats = this.getOrCreateStats(serverId);
    stats.requestCount += 1;
    stats.totalLatencyMs += durationMs;
    stats.lastLatencyMs = Number(durationMs.toFixed(1));
    if (errorMessage) {
      stats.lastError = errorMessage;
    } else if (outcome === "ok") {
      stats.lastError = null;
    }
    this.traceBus?.emit({
      kind: "workspace_op",
      detail: `lsp:${method}`,
      durationMs: Number(durationMs.toFixed(2)),
      outcome,
      error: errorMessage,
      meta: { serverId },
    });
  }

  private resetIdleTimer(session: LspServerSession): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
    }
    session.idleTimer = setTimeout(() => {
      void this.shutdownSession(session);
    }, this.idleTimeoutMs);
  }

  private async ensureSession(
    spec: LspServerSpec,
    workspaceRoot: string,
  ): Promise<LspServerSession | null> {
    if (this.disposed) {
      return null;
    }
    const normalizedRoot = resolve(workspaceRoot);
    const key = this.sessionKey(spec.id, normalizedRoot);
    const existing = this.sessions.get(key);
    if (existing && !existing.disposed && existing.subprocess.exitCode === null) {
      this.resetIdleTimer(existing);
      return existing;
    }

    const resolved = resolveCandidateExecutable(spec, normalizedRoot, this.effectiveEnv());
    if (!resolved) {
      return null;
    }

    const isWindowsBatch =
      process.platform === "win32" && /\.(cmd|bat)$/i.test(resolved.executablePath);
    const argv = isWindowsBatch
      ? ["cmd.exe", "/c", resolved.executablePath, ...resolved.args]
      : [resolved.executablePath, ...resolved.args];

    const subprocess = Bun.spawn(argv, {
      cwd: normalizedRoot,
      env: this.envOverrides ? { ...process.env, ...this.envOverrides } : undefined,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const session: LspServerSession = {
      spec,
      workspaceRoot: normalizedRoot,
      executablePath: resolved.executablePath,
      args: resolved.args,
      subprocess,
      nextId: 1,
      pending: new Map(),
      openDocuments: new Map(),
      diagnosticsByUri: new Map(),
      diagnosticWaiters: new Map(),
      diagnosticSeq: new Map(),
      readLoopPromise: Promise.resolve(),
      capabilities: {},
      idleTimer: null,
      initialized: false,
      disposed: false,
    };

    session.readLoopPromise = this.consumeStdout(session, key);
    this.sessions.set(key, session);
    this.resetIdleTimer(session);

    try {
      const rootUri = filePathToCanonicalUri(normalizedRoot);
      const initResult = (await this.sendRequest(session, "initialize", {
        processId: process.pid,
        rootUri,
        rootPath: normalizedRoot,
        workspaceFolders: [{ uri: rootUri, name: normalizedRoot.split(/[\\/]/).pop() ?? "workspace" }],
        capabilities: {
          textDocument: {
            publishDiagnostics: { relatedInformation: false },
            diagnostic: { dynamicRegistration: false },
            definition: { linkSupport: true },
            references: {},
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          },
          workspace: {
            symbol: {},
          },
        },
      })) as { capabilities?: Record<string, unknown> } | null;
      session.capabilities = initResult?.capabilities ?? {};
      this.sendNotification(session, "initialized", {});
      session.initialized = true;
      return session;
    } catch (initError) {
      const message = initError instanceof Error ? initError.message : String(initError);
      this.getOrCreateStats(spec.id).lastError = message;
      await this.shutdownSession(session);
      this.sessions.delete(key);
      return null;
    }
  }

  private async consumeStdout(session: LspServerSession, key: string): Promise<void> {
    const reader = session.subprocess.stdout.getReader();
    let buffer: Buffer = Buffer.alloc(0);

    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        buffer = Buffer.concat([buffer, Buffer.from(chunk.value)]);

        while (true) {
          const headerEnd = buffer.indexOf(HEADER_SEPARATOR);
          if (headerEnd === -1) {
            break;
          }
          const headerText = buffer.subarray(0, headerEnd).toString("ascii");
          const lengthMatch = /content-length:\s*(\d+)/i.exec(headerText);
          if (!lengthMatch) {
            buffer = buffer.subarray(headerEnd + HEADER_SEPARATOR.byteLength);
            continue;
          }
          const contentLength = Number.parseInt(lengthMatch[1] ?? "0", 10);
          const messageStart = headerEnd + HEADER_SEPARATOR.byteLength;
          const messageEnd = messageStart + contentLength;
          if (buffer.byteLength < messageEnd) {
            break;
          }
          const bodyBuffer = buffer.subarray(messageStart, messageEnd);
          buffer = buffer.subarray(messageEnd);
          try {
            const message = JSON.parse(bodyBuffer.toString("utf8")) as JsonRpcMessage;
            this.handleIncomingMessage(session, message);
          } catch {
            // Skip malformed JSON-RPC frame.
          }
        }
      }
    } finally {
      reader.releaseLock();
      session.disposed = true;
      if (this.sessions.get(key) === session) {
        this.sessions.delete(key);
      }
      this.failPendingRequests(session, new Error(`LSP server '${session.spec.id}' closed stdout`));
    }
  }

  private handleIncomingMessage(session: LspServerSession, message: JsonRpcMessage): void {
    // Server notification (no id, has method)
    if (message.method && (message.id === undefined || message.id === null)) {
      if (message.method === "textDocument/publishDiagnostics" && message.params) {
        const rawUri = typeof message.params["uri"] === "string" ? message.params["uri"] : "";
        if (!rawUri) {
          return;
        }
        const keyUri = canonicalizeUri(rawUri);
        const parsed = parseRawDiagnostics(
          session.workspaceRoot,
          rawUri,
          message.params["diagnostics"],
        );
        session.diagnosticsByUri.set(keyUri, parsed);
        session.diagnosticSeq.set(keyUri, (session.diagnosticSeq.get(keyUri) ?? 0) + 1);
        const waiters = session.diagnosticWaiters.get(keyUri);
        if (waiters && waiters.length > 0) {
          session.diagnosticWaiters.delete(keyUri);
          for (const resolveWaiter of waiters) {
            resolveWaiter(parsed);
          }
        }
      }
      return;
    }

    // Server-to-client request (has both method and id)
    if (message.method && message.id !== undefined && message.id !== null) {
      const responseFrame = encodeJsonRpcFrame({
        jsonrpc: "2.0",
        id: message.id,
        result: null,
      });
      try {
        session.subprocess.stdin.write(responseFrame);
        session.subprocess.stdin.flush();
      } catch {
        // Ignore broken pipe during shutdown.
      }
      return;
    }

    // Response to client request
    if (typeof message.id === "number") {
      const waiter = session.pending.get(message.id);
      if (!waiter) {
        return;
      }
      session.pending.delete(message.id);
      clearTimeout(waiter.timer);
      const durationMs = performance.now() - waiter.startedAt;
      if (message.error) {
        const errorMessage = message.error.message ?? `LSP error ${message.error.code ?? -1}`;
        this.recordRequestStats(session.spec.id, waiter.method, durationMs, "error", errorMessage);
        waiter.reject(new Error(errorMessage));
      } else {
        this.recordRequestStats(session.spec.id, waiter.method, durationMs, "ok");
        waiter.resolve(message.result);
      }
    }
  }

  private failPendingRequests(session: LspServerSession, error: Error): void {
    for (const [, waiter] of session.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    session.pending.clear();
    for (const [uri, waiters] of session.diagnosticWaiters) {
      const cached = session.diagnosticsByUri.get(uri) ?? [];
      for (const resolveWaiter of waiters) {
        resolveWaiter(cached);
      }
    }
    session.diagnosticWaiters.clear();
  }

  private sendNotification(
    session: LspServerSession,
    method: string,
    params: Record<string, unknown>,
  ): void {
    if (session.disposed || session.subprocess.exitCode !== null) {
      return;
    }
    const frame = encodeJsonRpcFrame({
      jsonrpc: "2.0",
      method,
      params,
    });
    try {
      session.subprocess.stdin.write(frame);
      session.subprocess.stdin.flush();
    } catch {
      // Ignore write errors during shutdown.
    }
  }

  private sendRequest(
    session: LspServerSession,
    method: string,
    params: Record<string, unknown>,
    timeoutMs = this.requestTimeoutMs,
  ): Promise<unknown> {
    if (session.disposed || session.subprocess.exitCode !== null) {
      return Promise.reject(new Error(`LSP server '${session.spec.id}' is not running`));
    }
    const requestId = session.nextId;
    session.nextId += 1;
    const frame = encodeJsonRpcFrame({
      jsonrpc: "2.0",
      id: requestId,
      method,
      params,
    });
    return new Promise((resolvePromise, rejectPromise) => {
      const startedAt = performance.now();
      const timer = setTimeout(() => {
        session.pending.delete(requestId);
        const errorMessage = `LSP '${session.spec.id}' ${method} timed out after ${timeoutMs}ms`;
        this.recordRequestStats(
          session.spec.id,
          method,
          performance.now() - startedAt,
          "error",
          errorMessage,
        );
        rejectPromise(new Error(errorMessage));
      }, timeoutMs);

      session.pending.set(requestId, {
        method,
        startedAt,
        timer,
        resolve: resolvePromise,
        reject: rejectPromise,
      });
      try {
        session.subprocess.stdin.write(frame);
        session.subprocess.stdin.flush();
      } catch (writeError) {
        clearTimeout(timer);
        session.pending.delete(requestId);
        rejectPromise(writeError instanceof Error ? writeError : new Error(String(writeError)));
      }
    });
  }

  private syncDocument(
    session: LspServerSession,
    filePath: string,
    overrideContent?: string,
  ): { uri: string; version: number; changed: boolean } {
    const resolvedFile = resolve(filePath);
    const uri = filePathToCanonicalUri(resolvedFile);
    const content =
      overrideContent !== undefined
        ? overrideContent
        : existsSync(resolvedFile)
          ? readFileSync(resolvedFile, "utf8")
          : "";
    const extension = extname(resolvedFile).toLowerCase();
    const languageId = session.spec.languageIdByExt[extension] ?? "plaintext";
    const existing = session.openDocuments.get(uri);

    if (!existing) {
      session.openDocuments.set(uri, { version: 1, text: content });
      this.sendNotification(session, "textDocument/didOpen", {
        textDocument: {
          uri,
          languageId,
          version: 1,
          text: content,
        },
      });
      return { uri, version: 1, changed: true };
    }
    if (existing.text !== content) {
      const nextVersion = existing.version + 1;
      session.openDocuments.set(uri, { version: nextVersion, text: content });
      this.sendNotification(session, "textDocument/didChange", {
        textDocument: { uri, version: nextVersion },
        contentChanges: [{ text: content }],
      });
      return { uri, version: nextVersion, changed: true };
    }
    return { uri, version: existing.version, changed: false };
  }

  async getDiagnostics(
    workingDirectory: string,
    filePath: string,
    options?: { syncContent?: string; waitMs?: number },
  ): Promise<LspDiagnosticsResult> {
    const startedAt = performance.now();
    const resolvedFile = resolve(workingDirectory, filePath);
    const spec = this.findSpecForFile(resolvedFile);
    if (!spec) {
      return {
        available: false,
        serverId: null,
        diagnostics: [],
        formatted: "",
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }
    const session = await this.ensureSession(spec, workingDirectory);
    if (!session) {
      return {
        available: false,
        serverId: spec.id,
        diagnostics: [],
        formatted: "",
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }

    const waitMs = Math.max(100, options?.waitMs ?? 1200);
    const resolvedUri = filePathToCanonicalUri(resolvedFile);
    const seqBefore = session.diagnosticSeq.get(resolvedUri) ?? 0;
    const { uri, changed } = this.syncDocument(session, resolvedFile, options?.syncContent);
    const pullSupported = Boolean(session.capabilities["diagnosticProvider"]);

    let diagnostics: LspDiagnosticItem[] | null = null;

    if (pullSupported) {
      try {
        const pulled = (await this.sendRequest(
          session,
          "textDocument/diagnostic",
          { textDocument: { uri } },
          waitMs,
        )) as { items?: unknown } | null;
        if (pulled && Array.isArray(pulled.items)) {
          diagnostics = parseRawDiagnostics(session.workspaceRoot, uri, pulled.items);
          session.diagnosticsByUri.set(uri, diagnostics);
          session.diagnosticSeq.set(uri, (session.diagnosticSeq.get(uri) ?? 0) + 1);
        }
      } catch {
        // Fall through to publishDiagnostics waiter.
      }
    }

    if (diagnostics === null) {
      const currentSeq = session.diagnosticSeq.get(uri) ?? 0;
      if (!changed && currentSeq > 0) {
        diagnostics = session.diagnosticsByUri.get(uri) ?? [];
      } else if (currentSeq > seqBefore) {
        diagnostics = session.diagnosticsByUri.get(uri) ?? [];
      } else {
        diagnostics = await new Promise<LspDiagnosticItem[]>((resolveWaiter) => {
          const timer = setTimeout(() => {
            const list = session.diagnosticWaiters.get(uri) ?? [];
            const filtered = list.filter((entry) => entry !== finish);
            if (filtered.length > 0) {
              session.diagnosticWaiters.set(uri, filtered);
            } else {
              session.diagnosticWaiters.delete(uri);
            }
            resolveWaiter(session.diagnosticsByUri.get(uri) ?? []);
          }, waitMs);

          const finish = (items: LspDiagnosticItem[]) => {
            clearTimeout(timer);
            resolveWaiter(items);
          };

          const list = session.diagnosticWaiters.get(uri) ?? [];
          list.push(finish);
          session.diagnosticWaiters.set(uri, list);
        });
      }
    }

    return {
      available: true,
      serverId: spec.id,
      diagnostics,
      formatted: formatDiagnosticItems(diagnostics),
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
    };
  }

  async getDefinition(
    workingDirectory: string,
    filePath: string,
    line: number,
    character: number,
  ): Promise<LspLocationsResult> {
    const startedAt = performance.now();
    const resolvedFile = resolve(workingDirectory, filePath);
    const spec = this.findSpecForFile(resolvedFile);
    if (!spec) {
      return {
        available: false,
        serverId: null,
        locations: [],
        formatted: "",
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }
    const session = await this.ensureSession(spec, workingDirectory);
    if (!session) {
      return {
        available: false,
        serverId: spec.id,
        locations: [],
        formatted: "",
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }

    try {
      const { uri } = this.syncDocument(session, resolvedFile);
      const rawResult = await this.sendRequest(session, "textDocument/definition", {
        textDocument: { uri },
        position: { line: Math.max(0, Math.trunc(line) - 1), character: Math.max(0, Math.trunc(character) - 1) },
      });
      const locations = parseRawLocations(session.workspaceRoot, rawResult);
      return {
        available: true,
        serverId: spec.id,
        locations,
        formatted: formatLocationItems(locations),
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    } catch (error) {
      return {
        available: true,
        serverId: spec.id,
        locations: [],
        formatted: `LSP definition error: ${error instanceof Error ? error.message : String(error)}`,
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }
  }

  async getReferences(
    workingDirectory: string,
    filePath: string,
    line: number,
    character: number,
    includeDeclaration = true,
    limit = 40,
  ): Promise<LspLocationsResult> {
    const startedAt = performance.now();
    const resolvedFile = resolve(workingDirectory, filePath);
    const spec = this.findSpecForFile(resolvedFile);
    if (!spec) {
      return {
        available: false,
        serverId: null,
        locations: [],
        formatted: "",
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }
    const session = await this.ensureSession(spec, workingDirectory);
    if (!session) {
      return {
        available: false,
        serverId: spec.id,
        locations: [],
        formatted: "",
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }

    try {
      const { uri } = this.syncDocument(session, resolvedFile);
      const rawResult = await this.sendRequest(session, "textDocument/references", {
        textDocument: { uri },
        position: { line: Math.max(0, Math.trunc(line) - 1), character: Math.max(0, Math.trunc(character) - 1) },
        context: { includeDeclaration },
      });
      const locations = parseRawLocations(session.workspaceRoot, rawResult);
      return {
        available: true,
        serverId: spec.id,
        locations: locations.slice(0, limit),
        formatted: formatLocationItems(locations, limit),
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    } catch (error) {
      return {
        available: true,
        serverId: spec.id,
        locations: [],
        formatted: `LSP references error: ${error instanceof Error ? error.message : String(error)}`,
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }
  }

  async getSymbols(
    workingDirectory: string,
    options: { filePath?: string; query?: string; limit?: number },
  ): Promise<LspSymbolsResult> {
    const startedAt = performance.now();
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 60)));
    const filePath = options.filePath?.trim() ?? "";

    if (filePath.length > 0) {
      const resolvedFile = resolve(workingDirectory, filePath);
      const spec = this.findSpecForFile(resolvedFile);
      if (!spec) {
        return {
          available: false,
          serverId: null,
          symbols: [],
          formatted: "",
          durationMs: Number((performance.now() - startedAt).toFixed(2)),
        };
      }
      const session = await this.ensureSession(spec, workingDirectory);
      if (!session) {
        return {
          available: false,
          serverId: spec.id,
          symbols: [],
          formatted: "",
          durationMs: Number((performance.now() - startedAt).toFixed(2)),
        };
      }
      try {
        const { uri } = this.syncDocument(session, resolvedFile);
        const rawResult = await this.sendRequest(session, "textDocument/documentSymbol", {
          textDocument: { uri },
        });
        const symbols = flattenDocumentSymbols(session.workspaceRoot, uri, rawResult);
        return {
          available: true,
          serverId: spec.id,
          symbols: symbols.slice(0, limit),
          formatted: formatSymbolItems(symbols, limit),
          durationMs: Number((performance.now() - startedAt).toFixed(2)),
        };
      } catch (error) {
        return {
          available: true,
          serverId: spec.id,
          symbols: [],
          formatted: `LSP symbols error: ${error instanceof Error ? error.message : String(error)}`,
          durationMs: Number((performance.now() - startedAt).toFixed(2)),
        };
      }
    }

    // Workspace symbol query: pick any running or first available spec.
    const env = this.effectiveEnv();
    const candidateSpec =
      this.specs.find((spec) =>
        [...this.sessions.values()].some((session) => session.spec.id === spec.id && !session.disposed),
      ) ??
      this.specs.find((spec) => Boolean(resolveCandidateExecutable(spec, workingDirectory, env)));
    if (!candidateSpec) {
      return {
        available: false,
        serverId: null,
        symbols: [],
        formatted: "",
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }
    const session = await this.ensureSession(candidateSpec, workingDirectory);
    if (!session) {
      return {
        available: false,
        serverId: candidateSpec.id,
        symbols: [],
        formatted: "",
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }
    try {
      const rawResult = await this.sendRequest(session, "workspace/symbol", {
        query: options.query ?? "",
      });
      const symbols = flattenDocumentSymbols(session.workspaceRoot, "", rawResult);
      return {
        available: true,
        serverId: candidateSpec.id,
        symbols: symbols.slice(0, limit),
        formatted: formatSymbolItems(symbols, limit),
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    } catch (error) {
      return {
        available: true,
        serverId: candidateSpec.id,
        symbols: [],
        formatted: `LSP workspace/symbol error: ${error instanceof Error ? error.message : String(error)}`,
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }
  }

  private async shutdownSession(session: LspServerSession): Promise<void> {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    if (session.disposed) {
      return;
    }
    session.disposed = true;
    try {
      if (session.initialized && session.subprocess.exitCode === null) {
        await Promise.race([
          this.sendRequestRawShutdown(session),
          new Promise<void>((resolveWait) => setTimeout(resolveWait, 400)),
        ]);
        session.subprocess.stdin.write(encodeJsonRpcFrame({ jsonrpc: "2.0", method: "exit" }));
        session.subprocess.stdin.flush();
      }
    } catch {
      // Ignore shutdown send failures.
    }
    try {
      session.subprocess.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
    try {
      session.subprocess.kill();
    } catch {
      // Ignore already-exited subprocess.
    }
    await session.readLoopPromise.catch(() => {});
  }

  private sendRequestRawShutdown(session: LspServerSession): Promise<void> {
    return new Promise((resolvePromise) => {
      const frame = encodeJsonRpcFrame({
        jsonrpc: "2.0",
        id: session.nextId,
        method: "shutdown",
        params: null,
      });
      session.nextId += 1;
      try {
        session.subprocess.stdin.write(frame);
        session.subprocess.stdin.flush();
      } catch {
        // Ignore write error.
      }
      resolvePromise();
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const activeSessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(activeSessions.map((session) => this.shutdownSession(session)));
  }
}
