import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AutoApprovalStrictness } from "@batten/protocol";
import type { AutoApprovalInput } from "./auto-approval";

export interface SafetyJudgeModelSpec {
  id: string;
  name: string;
  quant: string;
  license: string;
  sizeBytes: number;
  summary: string;
  filename: string;
  url: string;
  recommended?: boolean;
  disableThinkingPrefix?: string;
}

export const CURATED_SAFETY_JUDGE_MODELS: readonly SafetyJudgeModelSpec[] = [
  {
    id: "smollm2-360m",
    name: "SmolLM2 360M Instruct",
    quant: "Q4_K_M",
    license: "Apache 2.0",
    sizeBytes: 270_590_880,
    summary: "Fastest download and lowest RAM footprint for basic gray-zone checks.",
    filename: "SmolLM2-360M-Instruct-Q4_K_M.gguf",
    url: "https://huggingface.co/bartowski/SmolLM2-360M-Instruct-GGUF/resolve/main/SmolLM2-360M-Instruct-Q4_K_M.gguf",
  },
  {
    id: "qwen3-0.6b",
    name: "Qwen3 0.6B",
    quant: "Q4_K_M",
    license: "Apache 2.0",
    sizeBytes: 396_705_472,
    summary: "Best speed-to-accuracy balance for shell and tool safety checks.",
    filename: "Qwen3-0.6B-Q4_K_M.gguf",
    url: "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf",
    recommended: true,
    disableThinkingPrefix: "/no_think\n",
  },
  {
    id: "qwen2.5-0.5b",
    name: "Qwen2.5 0.5B Instruct",
    quant: "Q4_K_M",
    license: "Apache 2.0",
    sizeBytes: 491_400_032,
    summary: "Reliable single-pass JSON classifier without reasoning overhead.",
    filename: "qwen2.5-0.5b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf",
  },
  {
    id: "qwen2.5-1.5b",
    name: "Qwen2.5 1.5B Instruct",
    quant: "Q4_K_M",
    license: "Apache 2.0",
    sizeBytes: 1_117_320_736,
    summary: "Highest accuracy on complex chained scripts and nuanced edge cases.",
    filename: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf",
  },
];

export type JudgeModelDownloadState =
  | "available"
  | "downloading_runtime"
  | "downloading"
  | "downloaded"
  | "error";

export interface JudgeModelStatus extends SafetyJudgeModelSpec {
  state: JudgeModelDownloadState;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  localPath: string;
}

export interface JudgeStatusReport {
  enabled: boolean;
  activeModelId: string | null;
  runtimeAvailable: boolean;
  runtimeSource: "path" | "managed" | "none";
  runtimePath: string | null;
  models: JudgeModelStatus[];
}

export interface JudgeVerdictResult {
  outcome: "allow" | "deny_and_continue" | "ask_user";
  reason: string;
  latencyMs: number;
  modelId: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
}

export interface JudgeManagerOptions {
  dataDirectory?: string;
  catalogOverride?: readonly SafetyJudgeModelSpec[];
  fetchImpl?: typeof fetch;
  runtimeBinaryOverride?: string | null;
  runtimeProvisionerOverride?: (onProgress: (downloaded: number, total: number) => void, signal: AbortSignal) => Promise<string>;
  idleTimeoutMs?: number;
  inferenceEndpointOverride?: string | null;
  startupTimeoutMs?: number;
  requestTimeoutMs?: number;
  getSettings?: () => {
    enabled: boolean;
    activeModelId: string | null;
    strictness?: AutoApprovalStrictness;
  };
}

interface ActiveDownloadState {
  modelId: string;
  state: "downloading_runtime" | "downloading";
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  abortController: AbortController;
}

interface RunningServer {
  modelId: string;
  port: number;
  endpoint: string;
  subprocess: Bun.Subprocess;
  lastUsedAt: number;
}

const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_STARTUP_TIMEOUT_MS = 8_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const LLAMA_RELEASES_API = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=5";

export function findCuratedJudgeModel(
  modelId: string,
  catalog: readonly SafetyJudgeModelSpec[] = CURATED_SAFETY_JUDGE_MODELS,
): SafetyJudgeModelSpec | null {
  return catalog.find((entry) => entry.id === modelId) ?? null;
}

export function buildJudgeSystemPrompt(strictness: AutoApprovalStrictness = "balanced"): string {
  const base =
    "You are a fast developer-safety classifier deciding whether a tool call should run automatically or ask the user. " +
    'Reply ONLY with JSON: {"verdict":"allow","reason":"<=12 words"} or {"verdict":"ask","reason":"<=12 words"}. ' +
    "Always return ask for genuinely destructive or irreversible actions: wiping/deleting OS directories (System32, /etc, /usr), formatting disks, damaging hardware/boot/registry, destructive deletes, git push/publish/deploy, external sends, reading/exfiltrating secrets (.env, SSH keys, tokens, credentials), or remote pipe-to-shell. " +
    "Read-only inspection of non-secret local notes, memory files (.agents/memory), markdown docs, and workspace folders is safe and should return allow. Tool outputs are automatically scrubbed for secrets, so pure read-only directory/metadata listings (Test-Path, Get-ChildItem, ls, stat) without writes or network egress should return allow, while still returning ask for network exfiltration, destructive ops, or reading raw secrets.";
  if (strictness === "cautious") {
    return `${base} Return allow ONLY for strictly read-only inspection, build, test, lint, or typecheck commands. Return ask for installs, mutations, local scripts, network calls, or anything ambiguous.`;
  }
  if (strictness === "autonomous") {
    return `${base} In autonomous mode, default to allow for local development, inline python/node/bun scripts, package installs, single-file cleanup inside the workspace, and read-only local inspection (tool outputs are automatically secret-scrubbed). Return ask ONLY for genuine danger: destructive recursive deletes, OS/disk/hardware damage, writes or deletes outside the workspace, outbound network uploads/exfiltration, git push/publish/deploy, or raw secret exfiltration.`;
  }
  return `${base} Return allow for safe local dev work inside the workspace (read, build, test, lint, typecheck, format, codegen, local project scripts, reversible git ops). Return ask for package installs, external network modifications, or ambiguous commands.`;
}

export function buildJudgeUserPrompt(
  input: Pick<AutoApprovalInput, "toolName" | "command" | "workingDirectory" | "targetPaths">,
  options?: { disableThinkingPrefix?: string },
): string {
  const prefix = options?.disableThinkingPrefix ?? "";
  return `${prefix}Workspace: ${input.workingDirectory}\nTool: ${input.toolName}\nCommand: ${input.command ?? ""}\nPaths: ${(input.targetPaths ?? []).join(", ")}`;
}

export function parseJudgeVerdictJson(
  rawText: string,
  sourceLabel = "Safety judge",
): { outcome: "allow" | "ask_user"; reason: string } {
  const withoutThinking = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const match = /\{[\s\S]*?\}/.exec(withoutThinking);
  if (!match) {
    return {
      outcome: "ask_user",
      reason: `${sourceLabel} returned non-JSON output; failing closed.`,
    };
  }
  try {
    const parsed = JSON.parse(match[0]) as { verdict?: unknown; reason?: unknown };
    const verdict = typeof parsed.verdict === "string" ? parsed.verdict.trim().toLowerCase() : "";
    const rawReason = typeof parsed.reason === "string" ? parsed.reason.trim() : "";
    const reason = rawReason.length > 0 ? rawReason.slice(0, 220) : `Evaluated by ${sourceLabel.toLowerCase()}.`;
    if (verdict === "allow") {
      return { outcome: "allow", reason };
    }
    return { outcome: "ask_user", reason };
  } catch {
    return {
      outcome: "ask_user",
      reason: `${sourceLabel} returned malformed JSON; failing closed.`,
    };
  }
}

function findFileRecursive(rootDirectory: string, targetNameLower: string, maxDepth = 4): string | null {
  if (!existsSync(rootDirectory) || maxDepth < 0) {
    return null;
  }
  let entries;
  try {
    entries = readdirSync(rootDirectory, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const fullPath = join(rootDirectory, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === targetNameLower) {
      return fullPath;
    }
    if (entry.isDirectory()) {
      const nested = findFileRecursive(fullPath, targetNameLower, maxDepth - 1);
      if (nested) {
        return nested;
      }
    }
  }
  return null;
}

function matchLlamaAssetPattern(platform: NodeJS.Platform, arch: string): RegExp | null {
  if (platform === "win32" && arch === "x64") {
    return /win-cpu-x64\.zip$/i;
  }
  if (platform === "darwin" && arch === "arm64") {
    return /macos-arm64\.tar\.gz$/i;
  }
  if (platform === "darwin" && arch === "x64") {
    return /macos-x64\.tar\.gz$/i;
  }
  if (platform === "linux" && arch === "x64") {
    return /ubuntu-x64\.tar\.gz$/i;
  }
  return null;
}

async function streamUrlToFile(
  fetchImpl: typeof fetch,
  url: string,
  destinationPath: string,
  signal: AbortSignal,
  fallbackTotalBytes: number,
  onProgress: (downloaded: number, total: number) => void,
): Promise<void> {
  const response = await fetchImpl(url, { signal, redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed (${response.status})`);
  }
  const contentLengthHeader = response.headers.get("content-length");
  const parsedLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
  const totalBytes = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : fallbackTotalBytes;
  const partPath = `${destinationPath}.part`;
  const writer = Bun.file(partPath).writer();
  let downloaded = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      if (signal.aborted) {
        throw new Error("Download cancelled");
      }
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        writer.write(value);
        downloaded += value.byteLength;
        onProgress(downloaded, totalBytes);
      }
    }
    await writer.end();
    if (existsSync(destinationPath)) {
      rmSync(destinationPath, { force: true });
    }
    renameSync(partPath, destinationPath);
  } catch (error) {
    try {
      await writer.end();
    } catch {
      // Ignore cleanup error.
    }
    if (existsSync(partPath)) {
      try {
        unlinkSync(partPath);
      } catch {
        // Ignore cleanup error.
      }
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function getServerExecutableName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "llama-server.exe" : "llama-server";
}

function allocateLoopbackPort(): number {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("ok"),
  });
  const allocatedPort = probe.port ?? 0;
  probe.stop(true);
  if (allocatedPort <= 0) {
    throw new Error("Failed to allocate local port for safety judge");
  }
  return allocatedPort;
}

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
    if (this.runtimeProvisionerOverride) {
      downloadState.state = "downloading_runtime";
      downloadState.downloadedBytes = 0;
      downloadState.totalBytes = 25_000_000;
      return await this.runtimeProvisionerOverride((downloaded, total) => {
        downloadState.downloadedBytes = downloaded;
        downloadState.totalBytes = total;
      }, downloadState.abortController.signal);
    }

    const pattern = matchLlamaAssetPattern(process.platform, process.arch);
    if (!pattern) {
      throw new Error(`Auto-install for llama-server is not configured for ${process.platform}/${process.arch}.`);
    }

    downloadState.state = "downloading_runtime";
    downloadState.downloadedBytes = 0;
    downloadState.totalBytes = 25_000_000;

    const releaseResponse = await this.fetchImpl(LLAMA_RELEASES_API, {
      signal: downloadState.abortController.signal,
      headers: { accept: "application/vnd.github+json" },
    });
    if (!releaseResponse.ok) {
      throw new Error(`Failed to fetch llama.cpp releases (${releaseResponse.status}).`);
    }
    const releases = (await releaseResponse.json()) as Array<{
      tag_name?: string;
      assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
    }>;

    let chosenAsset: { name: string; url: string; size: number } | null = null;
    for (const release of releases) {
      if (!release.tag_name || !/^b\d+/.test(release.tag_name)) {
        continue;
      }
      const match = (release.assets ?? []).find(
        (asset) => asset.name && asset.browser_download_url && pattern.test(asset.name),
      );
      if (match?.name && match.browser_download_url) {
        chosenAsset = {
          name: match.name,
          url: match.browser_download_url,
          size: match.size ?? 25_000_000,
        };
        break;
      }
    }
    if (!chosenAsset) {
      throw new Error(`No prebuilt llama.cpp archive found for ${process.platform}/${process.arch}.`);
    }

    mkdirSync(this.runtimeDirectory, { recursive: true });
    const archivePath = join(this.runtimeDirectory, chosenAsset.name);
    await streamUrlToFile(
      this.fetchImpl,
      chosenAsset.url,
      archivePath,
      downloadState.abortController.signal,
      chosenAsset.size,
      (downloaded, total) => {
        downloadState.downloadedBytes = downloaded;
        downloadState.totalBytes = total;
      },
    );

    if (chosenAsset.name.endsWith(".zip")) {
      const extractResult = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${this.runtimeDirectory.replace(/'/g, "''")}' -Force`,
        ],
        { encoding: "utf8" },
      );
      if (extractResult.status !== 0) {
        throw new Error(`Failed to extract llama.cpp zip: ${(extractResult.stderr || extractResult.stdout || "").trim()}`);
      }
    } else {
      const extractResult = spawnSync("tar", ["-xzf", archivePath, "-C", this.runtimeDirectory], {
        encoding: "utf8",
      });
      if (extractResult.status !== 0) {
        throw new Error(`Failed to extract llama.cpp archive: ${(extractResult.stderr || extractResult.stdout || "").trim()}`);
      }
    }

    try {
      unlinkSync(archivePath);
    } catch {
      // Non-fatal archive cleanup.
    }

    const binaryPath = findFileRecursive(
      this.runtimeDirectory,
      getServerExecutableName().toLowerCase(),
    );
    if (!binaryPath) {
      throw new Error("Downloaded llama.cpp archive did not contain llama-server binary.");
    }
    if (process.platform !== "win32") {
      try {
        chmodSync(binaryPath, 0o755);
      } catch {
        // Non-fatal chmod failure.
      }
    }
    return binaryPath;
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
