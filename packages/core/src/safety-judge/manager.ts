import {
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AutoApprovalStrictness } from "@batten/protocol";
import type { AutoApprovalInput } from "../auto-approval";
import {
  CURATED_SAFETY_JUDGE_MODELS,
  buildJudgeSystemPrompt,
  buildJudgeUserPrompt,
  findCuratedJudgeModel,
  parseJudgeVerdictJson,
} from "./catalog-and-prompts";
import {
  allocateLoopbackPort,
  findFileRecursive,
  getServerExecutableName,
  provisionLlamaRuntimeBinary,
  streamUrlToFile,
} from "./runtime-download";
import type {
  ActiveDownloadState,
  JudgeManagerOptions,
  JudgeModelStatus,
  JudgeStatusReport,
  JudgeVerdictResult,
  RunningServer,
  SafetyJudgeModelSpec,
} from "./types";

const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_STARTUP_TIMEOUT_MS = 8_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;

export class LocalSafetyJudgeManager {
  private readonly modelsDirectory: string;
  private readonly runtimeDirectory: string;
  private readonly catalog: readonly SafetyJudgeModelSpec[];
  private readonly fetchImpl: typeof fetch;
  private readonly runtimeBinaryOverride: string | null | undefined;
  private readonly runtimeProvisionerOverride:
    | ((onProgress: (downloaded: number, total: number) => void, signal: AbortSignal) => Promise<string>)
    | undefined;
  private readonly idleTimeoutMs: number;
  private readonly inferenceEndpointOverride: string | null | undefined;
  private readonly startupTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly getSettings: () => {
    enabled: boolean;
    activeModelId: string | null;
    strictness?: AutoApprovalStrictness;
  };

  private readonly activeDownloads = new Map<string, ActiveDownloadState>();
  private readonly downloadErrors = new Map<string, string>();
  private runningServer: RunningServer | null = null;
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: JudgeManagerOptions = {}) {
    const dataDirectory = options.dataDirectory ?? join(homedir(), ".batten");
    this.modelsDirectory = join(dataDirectory, "models", "judges");
    this.runtimeDirectory = join(dataDirectory, "models", "judge-runtime");
    this.catalog = options.catalogOverride ?? CURATED_SAFETY_JUDGE_MODELS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.runtimeBinaryOverride = options.runtimeBinaryOverride;
    this.runtimeProvisionerOverride = options.runtimeProvisionerOverride;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.inferenceEndpointOverride = options.inferenceEndpointOverride;
    this.startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.getSettings = options.getSettings ?? (() => ({ enabled: false, activeModelId: null }));

    this.idleTimer = setInterval(() => {
      this.reapIdleServer();
    }, 30_000);
    if (typeof this.idleTimer.unref === "function") {
      this.idleTimer.unref();
    }
  }

  getCatalog(): readonly SafetyJudgeModelSpec[] {
    return this.catalog;
  }

  resolveModelPath(spec: SafetyJudgeModelSpec): string {
    return join(this.modelsDirectory, spec.filename);
  }

  isModelDownloaded(modelId: string): boolean {
    const spec = findCuratedJudgeModel(modelId, this.catalog);
    if (!spec) {
      return false;
    }
    const targetPath = this.resolveModelPath(spec);
    if (!existsSync(targetPath)) {
      return false;
    }
    try {
      return statSync(targetPath).size > 0;
    } catch {
      return false;
    }
  }

  resolveRuntime(): { available: boolean; source: "path" | "managed" | "none"; path: string | null } {
    if (this.runtimeBinaryOverride !== undefined) {
      if (this.runtimeBinaryOverride && existsSync(this.runtimeBinaryOverride)) {
        return { available: true, source: "managed", path: this.runtimeBinaryOverride };
      }
      return { available: false, source: "none", path: null };
    }
    const systemBinary = Bun.which(getServerExecutableName()) ?? Bun.which("llama-server");
    if (systemBinary) {
      return { available: true, source: "path", path: systemBinary };
    }
    const managedBinary = findFileRecursive(
      this.runtimeDirectory,
      getServerExecutableName().toLowerCase(),
    );
    if (managedBinary && existsSync(managedBinary)) {
      return { available: true, source: "managed", path: managedBinary };
    }
    return { available: false, source: "none", path: null };
  }

  getStatus(): JudgeStatusReport {
    const { enabled, activeModelId } = this.getSettings();
    const runtime = this.resolveRuntime();
    const models: JudgeModelStatus[] = this.catalog.map((spec) => {
      const localPath = this.resolveModelPath(spec);
      const activeDownload = this.activeDownloads.get(spec.id);
      if (activeDownload) {
        return {
          ...spec,
          state: activeDownload.state,
          downloadedBytes: activeDownload.downloadedBytes,
          totalBytes: activeDownload.totalBytes || spec.sizeBytes,
          error: activeDownload.error,
          localPath,
        };
      }
      if (existsSync(localPath)) {
        let size = spec.sizeBytes;
        try {
          size = statSync(localPath).size;
        } catch {
          // Keep catalog size fallback.
        }
        return {
          ...spec,
          state: "downloaded",
          downloadedBytes: size,
          totalBytes: Math.max(size, spec.sizeBytes),
          error: null,
          localPath,
        };
      }
      const error = this.downloadErrors.get(spec.id) ?? null;
      return {
        ...spec,
        state: error ? "error" : "available",
        downloadedBytes: 0,
        totalBytes: spec.sizeBytes,
        error,
        localPath,
      };
    });

    return {
      enabled,
      activeModelId,
      runtimeAvailable: runtime.available,
      runtimeSource: runtime.source,
      runtimePath: runtime.path,
      models,
    };
  }

  private async ensureRuntimeBinary(
    downloadState: ActiveDownloadState,
  ): Promise<string> {
    const existing = this.resolveRuntime();
    if (existing.available && existing.path) {
      return existing.path;
    }
    return await provisionLlamaRuntimeBinary({
      runtimeDirectory: this.runtimeDirectory,
      fetchImpl: this.fetchImpl,
      downloadState,
      runtimeProvisionerOverride: this.runtimeProvisionerOverride,
    });
  }

  startDownload(modelId: string): JudgeStatusReport {
    const spec = findCuratedJudgeModel(modelId, this.catalog);
    if (!spec) {
      throw new Error(`Unknown safety judge model '${modelId}'.`);
    }
    if (this.activeDownloads.has(spec.id)) {
      return this.getStatus();
    }
    mkdirSync(this.modelsDirectory, { recursive: true });
    this.downloadErrors.delete(spec.id);

    const state: ActiveDownloadState = {
      modelId: spec.id,
      state: this.resolveRuntime().available ? "downloading" : "downloading_runtime",
      downloadedBytes: 0,
      totalBytes: spec.sizeBytes,
      error: null,
      abortController: new AbortController(),
    };
    this.activeDownloads.set(spec.id, state);

    void (async () => {
      try {
        if (!this.resolveRuntime().available) {
          await this.ensureRuntimeBinary(state);
        }
        state.state = "downloading";
        state.downloadedBytes = 0;
        state.totalBytes = spec.sizeBytes;
        const targetPath = this.resolveModelPath(spec);
        await streamUrlToFile(
          this.fetchImpl,
          spec.url,
          targetPath,
          state.abortController.signal,
          spec.sizeBytes,
          (downloaded, total) => {
            state.downloadedBytes = downloaded;
            state.totalBytes = total;
          },
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!state.abortController.signal.aborted) {
          this.downloadErrors.set(spec.id, message);
        }
      } finally {
        this.activeDownloads.delete(spec.id);
      }
    })();

    return this.getStatus();
  }

  cancelDownload(modelId: string): boolean {
    const active = this.activeDownloads.get(modelId);
    if (!active) {
      return false;
    }
    active.abortController.abort(new Error("Cancelled by user"));
    this.activeDownloads.delete(modelId);
    const spec = findCuratedJudgeModel(modelId, this.catalog);
    if (spec) {
      const partPath = `${this.resolveModelPath(spec)}.part`;
      if (existsSync(partPath)) {
        try {
          unlinkSync(partPath);
        } catch {
          // Ignore cleanup error.
        }
      }
    }
    return true;
  }

  deleteModel(modelId: string): boolean {
    const spec = findCuratedJudgeModel(modelId, this.catalog);
    if (!spec) {
      throw new Error(`Unknown safety judge model '${modelId}'.`);
    }
    this.cancelDownload(modelId);
    this.downloadErrors.delete(modelId);
    if (this.runningServer?.modelId === modelId) {
      this.stopRunningServer();
    }
    const targetPath = this.resolveModelPath(spec);
    if (!existsSync(targetPath)) {
      return false;
    }
    rmSync(targetPath, { force: true });
    return true;
  }

  private stopRunningServer(): void {
    if (!this.runningServer) {
      return;
    }
    try {
      this.runningServer.subprocess.kill();
    } catch {
      // Ignore already-exited server.
    }
    this.runningServer = null;
  }

  private reapIdleServer(): void {
    if (!this.runningServer) {
      return;
    }
    if (Date.now() - this.runningServer.lastUsedAt >= this.idleTimeoutMs) {
      this.stopRunningServer();
    }
  }

  private async ensureServerEndpoint(spec: SafetyJudgeModelSpec): Promise<string> {
    if (this.inferenceEndpointOverride) {
      return this.inferenceEndpointOverride.replace(/\/+$/, "");
    }
    if (this.runningServer && this.runningServer.modelId === spec.id) {
      this.runningServer.lastUsedAt = Date.now();
      return this.runningServer.endpoint;
    }
    this.stopRunningServer();

    const runtime = this.resolveRuntime();
    if (!runtime.available || !runtime.path) {
      throw new Error("Local llama-server runtime is not installed yet.");
    }
    const modelPath = this.resolveModelPath(spec);
    if (!existsSync(modelPath)) {
      throw new Error(`Safety judge model '${spec.id}' is not downloaded.`);
    }

    const port = allocateLoopbackPort();
    const endpoint = `http://127.0.0.1:${port}`;
    const subprocess = Bun.spawn(
      [
        runtime.path,
        "--model",
        modelPath,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--ctx-size",
        "1024",
        "--threads",
        "4",
        "--no-webui",
      ],
      {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    this.runningServer = {
      modelId: spec.id,
      port,
      endpoint,
      subprocess,
      lastUsedAt: Date.now(),
    };

    const deadline = Date.now() + this.startupTimeoutMs;
    while (Date.now() < deadline) {
      try {
        const health = await this.fetchImpl(`${endpoint}/health`, {
          signal: AbortSignal.timeout(600),
        });
        if (health.ok) {
          this.runningServer.lastUsedAt = Date.now();
          return endpoint;
        }
      } catch {
        // Server still warming up.
      }
      await Bun.sleep(150);
    }
    this.stopRunningServer();
    throw new Error("Local safety judge server failed to start in time.");
  }

  async classifyWithModel(
    modelId: string,
    input: Pick<AutoApprovalInput, "toolName" | "command" | "workingDirectory" | "targetPaths">,
    strictness?: AutoApprovalStrictness,
  ): Promise<JudgeVerdictResult> {
    const startedAt = performance.now();
    const spec = findCuratedJudgeModel(modelId, this.catalog);
    if (!spec) {
      return {
        outcome: "ask_user",
        reason: `Unknown safety judge model '${modelId}'.`,
        latencyMs: Math.round(performance.now() - startedAt),
        modelId,
      };
    }

    const endpoint = await this.ensureServerEndpoint(spec);
    const effectiveStrictness = strictness ?? this.getSettings().strictness ?? "balanced";
    const systemPrompt = buildJudgeSystemPrompt(effectiveStrictness);
    const userPrompt = buildJudgeUserPrompt(input, {
      disableThinkingPrefix: spec.disableThinkingPrefix,
    });

    const response = await this.fetchImpl(`${endpoint}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(this.requestTimeoutMs),
      body: JSON.stringify({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0,
        max_tokens: 64,
      }),
    });
    if (!response.ok) {
      throw new Error(`Safety judge request failed (${response.status}).`);
    }
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = payload.choices?.[0]?.message?.content ?? "";
    const parsed = parseJudgeVerdictJson(rawContent, "Local safety judge");
    if (this.runningServer) {
      this.runningServer.lastUsedAt = Date.now();
    }
    return {
      outcome: parsed.outcome,
      reason: parsed.reason,
      latencyMs: Math.round(performance.now() - startedAt),
      modelId: spec.id,
    };
  }

  async classify(
    input: AutoApprovalInput,
  ): Promise<{ outcome: "allow" | "deny_and_continue" | "ask_user"; reason: string }> {
    const { enabled, activeModelId } = this.getSettings();
    if (!enabled || !activeModelId || !this.isModelDownloaded(activeModelId)) {
      return {
        outcome: "ask_user",
        reason: "Local safety judge is disabled or not downloaded.",
      };
    }
    const result = await this.classifyWithModel(activeModelId, input);
    return { outcome: result.outcome, reason: result.reason };
  }

  async testActiveJudge(command?: string): Promise<{
    ok: boolean;
    modelId: string;
    command: string;
    verdict: "allow" | "deny_and_continue" | "ask_user";
    reason: string;
    latencyMs: number;
  }> {
    const { activeModelId } = this.getSettings();
    if (!activeModelId || !findCuratedJudgeModel(activeModelId, this.catalog)) {
      throw new Error("Select a downloaded safety judge model first.");
    }
    const probeCommand = (command && command.trim().length > 0 ? command.trim() : "bun run typecheck");
    const verdict = await this.classifyWithModel(activeModelId, {
      toolName: "bash",
      command: probeCommand,
      workingDirectory: process.cwd(),
      targetPaths: [],
    });
    return {
      ok: true,
      modelId: verdict.modelId,
      command: probeCommand,
      verdict: verdict.outcome,
      reason: verdict.reason,
      latencyMs: verdict.latencyMs,
    };
  }

  writeMockModelForTesting(modelId: string, content = "mock-gguf"): string {
    const spec = findCuratedJudgeModel(modelId, this.catalog);
    if (!spec) {
      throw new Error(`Unknown model '${modelId}'`);
    }
    mkdirSync(this.modelsDirectory, { recursive: true });
    const targetPath = this.resolveModelPath(spec);
    writeFileSync(targetPath, content, "utf8");
    return targetPath;
  }

  async dispose(): Promise<void> {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    for (const [, active] of this.activeDownloads) {
      active.abortController.abort(new Error("Daemon shutting down"));
    }
    this.activeDownloads.clear();
    this.stopRunningServer();
  }
}
