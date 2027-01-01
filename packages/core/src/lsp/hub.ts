import { extname, resolve } from "node:path";
import type { TraceBus } from "../trace-bus";
import {
  dedupeDiagnosticItems,
  filePathToCanonicalUri,
  flattenDocumentSymbols,
  formatDiagnosticItems,
  formatLocationItems,
  formatSymbolItems,
  parseRawDiagnostics,
  parseRawLocations,
} from "./protocol";
import { BUILTIN_LSP_SPECS, resolveCandidateExecutable } from "./specs";
import {
  consumeStdout,
  sendNotification,
  sendRequest,
  shutdownSession,
  syncDocument,
  waitForDiagnostics,
} from "./transport";
import {
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  type LspDiagnosticItem,
  type LspDiagnosticsResult,
  type LspHubOptions,
  type LspLocationsResult,
  type LspServerSession,
  type LspServerSpec,
  type LspServerStatus,
  type LspSessionStats,
  type LspSymbolsResult,
} from "./types";

interface FileQueryContext {
  spec: LspServerSpec;
  session: LspServerSession;
  resolvedFile: string;
  elapsedMs: () => number;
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

  private readonly recordRequestStats = (
    serverId: string,
    method: string,
    durationMs: number,
    outcome: "ok" | "error",
    errorMessage?: string,
  ): void => {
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
  };

  private request(
    session: LspServerSession,
    method: string,
    params: Record<string, unknown>,
    timeoutMs = this.requestTimeoutMs,
  ): Promise<unknown> {
    return sendRequest(session, method, params, timeoutMs, this.recordRequestStats);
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

  private resetIdleTimer(session: LspServerSession): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
    }
    session.idleTimer = setTimeout(() => {
      void shutdownSession(session);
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

    session.readLoopPromise = consumeStdout(session, this.recordRequestStats, () => {
      if (this.sessions.get(key) === session) {
        this.sessions.delete(key);
      }
    });
    this.sessions.set(key, session);
    this.resetIdleTimer(session);

    try {
      const rootUri = filePathToCanonicalUri(normalizedRoot);
      const initResult = (await this.request(session, "initialize", {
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
      sendNotification(session, "initialized", {});
      session.initialized = true;
      return session;
    } catch (initError) {
      const message = initError instanceof Error ? initError.message : String(initError);
      this.getOrCreateStats(spec.id).lastError = message;
      await shutdownSession(session);
      this.sessions.delete(key);
      return null;
    }
  }

  private async runFileLspQuery<
    TResult extends { available: boolean; serverId: string | null; formatted: string; durationMs: number },
  >(
    workingDirectory: string,
    filePath: string,
    emptyResult: (serverId: string | null, durationMs: number) => TResult,
    executor: (context: FileQueryContext) => Promise<TResult>,
    startedAt = performance.now(),
  ): Promise<TResult> {
    const elapsedMs = () => Number((performance.now() - startedAt).toFixed(2));
    const resolvedFile = resolve(workingDirectory, filePath);
    const spec = this.findSpecForFile(resolvedFile);
    if (!spec) {
      return emptyResult(null, elapsedMs());
    }
    const session = await this.ensureSession(spec, workingDirectory);
    if (!session) {
      return emptyResult(spec.id, elapsedMs());
    }
    return executor({ spec, session, resolvedFile, elapsedMs });
  }

  async getDiagnostics(
    workingDirectory: string,
    filePath: string,
    options?: { syncContent?: string; waitMs?: number },
  ): Promise<LspDiagnosticsResult> {
    return this.runFileLspQuery<LspDiagnosticsResult>(
      workingDirectory,
      filePath,
      (serverId, durationMs) => ({
        available: false,
        serverId,
        diagnostics: [],
        formatted: "",
        durationMs,
      }),
      async ({ spec, session, resolvedFile, elapsedMs }) => {
        const waitMs = Math.max(100, options?.waitMs ?? 1200);
        const resolvedUri = filePathToCanonicalUri(resolvedFile);
        const seqBefore = session.diagnosticSeq.get(resolvedUri) ?? 0;
        const { uri, changed } = syncDocument(session, resolvedFile, options?.syncContent);
        const pullSupported = Boolean(session.capabilities["diagnosticProvider"]);

        let diagnostics: LspDiagnosticItem[] | null = null;

        if (pullSupported) {
          try {
            const pulled = (await this.request(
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
          if ((!changed && currentSeq > 0) || currentSeq > seqBefore) {
            diagnostics = session.diagnosticsByUri.get(uri) ?? [];
          } else {
            diagnostics = await waitForDiagnostics(session, uri, waitMs);
          }
        }

        return {
          available: true,
          serverId: spec.id,
          diagnostics,
          formatted: formatDiagnosticItems(diagnostics),
          durationMs: elapsedMs(),
        };
      },
    );
  }

  async getWorkspaceDiagnostics(
    workingDirectory: string,
    options?: { filePaths?: string[]; maxItems?: number },
  ): Promise<LspDiagnosticsResult> {
    const startedAt = performance.now();
    const elapsedMs = () => Number((performance.now() - startedAt).toFixed(2));
    const maxItems = Math.max(1, Math.min(200, Math.trunc(options?.maxItems ?? 40)));
    const normalizedRoot = resolve(workingDirectory).toLowerCase();
    const matchingSessions = [...this.sessions.values()].filter(
      (session) =>
        !session.disposed &&
        session.subprocess.exitCode === null &&
        resolve(session.workspaceRoot).toLowerCase() === normalizedRoot,
    );
    const collected: LspDiagnosticItem[] = [];
    const serverIds = new Set<string>();
    for (const session of matchingSessions) {
      serverIds.add(session.spec.id);
      for (const items of session.diagnosticsByUri.values()) {
        collected.push(...items);
      }
    }
    const targetFiles = (options?.filePaths ?? []).slice(0, 12);
    for (const filePath of targetFiles) {
      const fileResult = await this.getDiagnostics(workingDirectory, filePath, { waitMs: 800 });
      if (fileResult.available) {
        if (fileResult.serverId) {
          serverIds.add(fileResult.serverId);
        }
        collected.push(...fileResult.diagnostics);
      }
    }
    const deduped = dedupeDiagnosticItems(collected, maxItems);
    const hasAvailable = serverIds.size > 0;
    return {
      available: hasAvailable,
      serverId: hasAvailable ? Array.from(serverIds).join(",") : null,
      diagnostics: deduped,
      formatted: formatDiagnosticItems(deduped, maxItems),
      durationMs: elapsedMs(),
    };
  }

  async getDefinition(
    workingDirectory: string,
    filePath: string,
    line: number,
    character: number,
  ): Promise<LspLocationsResult> {
    return this.runLocationQuery(
      workingDirectory,
      filePath,
      "textDocument/definition",
      "definition",
      {
        line: Math.max(0, Math.trunc(line) - 1),
        character: Math.max(0, Math.trunc(character) - 1),
      },
    );
  }

  async getReferences(
    workingDirectory: string,
    filePath: string,
    line: number,
    character: number,
    includeDeclaration = true,
    limit = 40,
  ): Promise<LspLocationsResult> {
    return this.runLocationQuery(
      workingDirectory,
      filePath,
      "textDocument/references",
      "references",
      {
        line: Math.max(0, Math.trunc(line) - 1),
        character: Math.max(0, Math.trunc(character) - 1),
      },
      { context: { includeDeclaration }, limit },
    );
  }

  private async runLocationQuery(
    workingDirectory: string,
    filePath: string,
    method: string,
    errorLabel: string,
    position: { line: number; character: number },
    options?: { context?: Record<string, unknown>; limit?: number },
  ): Promise<LspLocationsResult> {
    return this.runFileLspQuery<LspLocationsResult>(
      workingDirectory,
      filePath,
      (serverId, durationMs) => ({
        available: false,
        serverId,
        locations: [],
        formatted: "",
        durationMs,
      }),
      async ({ spec, session, resolvedFile, elapsedMs }) => {
        try {
          const { uri } = syncDocument(session, resolvedFile);
          const params: Record<string, unknown> = {
            textDocument: { uri },
            position,
          };
          if (options?.context) {
            params["context"] = options.context;
          }
          const rawResult = await this.request(session, method, params);
          const locations = parseRawLocations(session.workspaceRoot, rawResult);
          const limit = options?.limit;
          return {
            available: true,
            serverId: spec.id,
            locations: limit !== undefined ? locations.slice(0, limit) : locations,
            formatted: formatLocationItems(locations, limit),
            durationMs: elapsedMs(),
          };
        } catch (error) {
          return {
            available: true,
            serverId: spec.id,
            locations: [],
            formatted: `LSP ${errorLabel} error: ${error instanceof Error ? error.message : String(error)}`,
            durationMs: elapsedMs(),
          };
        }
      },
    );
  }

  private async executeSymbolRequest(
    session: LspServerSession,
    serverId: string,
    method: string,
    params: Record<string, unknown>,
    fileUri: string,
    limit: number,
    errorLabel: string,
    elapsedMs: () => number,
  ): Promise<LspSymbolsResult> {
    try {
      const rawResult = await this.request(session, method, params);
      const symbols = flattenDocumentSymbols(session.workspaceRoot, fileUri, rawResult);
      return {
        available: true,
        serverId,
        symbols: symbols.slice(0, limit),
        formatted: formatSymbolItems(symbols, limit),
        durationMs: elapsedMs(),
      };
    } catch (error) {
      return {
        available: true,
        serverId,
        symbols: [],
        formatted: `LSP ${errorLabel} error: ${error instanceof Error ? error.message : String(error)}`,
        durationMs: elapsedMs(),
      };
    }
  }

  async getSymbols(
    workingDirectory: string,
    options: { filePath?: string; query?: string; limit?: number },
  ): Promise<LspSymbolsResult> {
    const startedAt = performance.now();
    const elapsed = () => Number((performance.now() - startedAt).toFixed(2));
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 60)));
    const filePath = options.filePath?.trim() ?? "";

    if (filePath.length > 0) {
      return this.runFileLspQuery<LspSymbolsResult>(
        workingDirectory,
        filePath,
        (serverId, durationMs) => ({
          available: false,
          serverId,
          symbols: [],
          formatted: "",
          durationMs,
        }),
        async ({ spec, session, resolvedFile, elapsedMs }) => {
          const { uri } = syncDocument(session, resolvedFile);
          return this.executeSymbolRequest(
            session,
            spec.id,
            "textDocument/documentSymbol",
            { textDocument: { uri } },
            uri,
            limit,
            "symbols",
            elapsedMs,
          );
        },
        startedAt,
      );
    }

    // Workspace symbol query: pick any running or first available spec.
    const env = this.effectiveEnv();
    const candidateSpec =
      this.specs.find((spec) =>
        [...this.sessions.values()].some((session) => session.spec.id === spec.id && !session.disposed),
      ) ??
      this.specs.find((spec) => Boolean(resolveCandidateExecutable(spec, workingDirectory, env)));
    if (!candidateSpec) {
      return { available: false, serverId: null, symbols: [], formatted: "", durationMs: elapsed() };
    }
    const session = await this.ensureSession(candidateSpec, workingDirectory);
    if (!session) {
      return {
        available: false,
        serverId: candidateSpec.id,
        symbols: [],
        formatted: "",
        durationMs: elapsed(),
      };
    }
    return this.executeSymbolRequest(
      session,
      candidateSpec.id,
      "workspace/symbol",
      { query: options.query ?? "" },
      "",
      limit,
      "workspace/symbol",
      elapsed,
    );
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const activeSessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(activeSessions.map((session) => shutdownSession(session)));
  }
}
