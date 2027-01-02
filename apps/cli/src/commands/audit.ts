// house-lint-disable-file code/large-file -- Cohesive CLI audit command module constrained to single owned file apps/cli/src/commands/audit.ts
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  analyzeRepoGraph,
  buildArchitectPrompt,
  buildAuditShards,
  collectRepoInventoryFallback,
  estimateTokenCostUsd,
  loadProviderProfiles,
  parseArchitectJson,
  parseWorkerAuditJson,
  runStaticAuditChecks,
  SqliteSessionStore,
  synthesizeAuditFindings,
  TraceBus,
  verifyWorkerFindingOnDisk,
  type VerifiedWorkerFinding,
} from "@batten/core";
import { GuardClient } from "@batten/daemon";
import {
  AUDIT_LENSES,
  AuditFindingStatusSchema,
  AuditPrioritySchema,
  normalizeAuditLens,
  type AuditFindingRecord,
  type AuditFindingStatus,
  type AuditInventory,
  type AuditLens,
  type AuditPriority,
  type AuditRunRecord,
  type AuditShard,
  type AuditSnapshot,
  type RuntimeProfile,
  type SwarmPreset,
  type SwarmRunRecord,
  type TokenUsage,
} from "@batten/protocol";
import {
  defaultGuardBinaryPath,
  directoryExists,
  extractPositionalArgs,
  hasHelpFlag,
  readCheckedFlag,
  readFlagValue,
  resolveDaemonConnection,
  resolveDatabaseFromArgs,
  resolveDataDirFromArgs,
} from "../cli/flags";
import { printSubcommandHelp, SUBCOMMAND_HELP } from "../cli/help";
import { createCliDriverContext } from "../cli/runtime";

const PRIORITY_RANK: Record<AuditPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
const DEFAULT_WAIT_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 40;
const LENS_GUIDANCE: Record<AuditLens, string> = {
  bugs: "Focus on logic bugs, edge cases, race conditions, null dereferences, resource leaks, and error handling.",
  missing_features: "Focus on incomplete implementations, stubbed paths, missing validation/recovery, and partial wiring.",
  security: "Focus on security weaknesses: injection, path traversal, auth gaps, secret exposure, SSRF, and escalation.",
  perf_bloat: "Focus on performance bottlenecks, sync I/O on hot paths, unbounded caches, redundant work, and dead code.",
};

type ParsedBaseArgs =
  | { kind: "help" }
  | { kind: "error" }
  | {
      kind: "ok";
      asJson: boolean;
      positionals: string[];
      dataDirectory: string;
      explicitDataDir: boolean;
      databasePath: string;
      explicitDb: boolean;
    };

type DaemonHttpResult<T> =
  | { kind: "ok"; status: number; data: T }
  | { kind: "http_error"; status: number; error: string }
  | { kind: "unreachable"; error: string };

function emitError(asJson: boolean, message: string, exitCode = 1): void {
  console.error(asJson ? JSON.stringify({ error: message }) : message);
  process.exitCode = exitCode;
}

function getWaitTimeoutMs(): number {
  const raw = Number(process.env["BATTEN_AUDIT_WAIT_TIMEOUT_MS"] ?? "");
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_WAIT_TIMEOUT_MS;
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseSubcommandArgs(
  subcommand: string,
  args: string[],
  valueFlags: string[],
  booleanFlags: string[],
  positionalRule: { min: number; max: number; usage: string },
): ParsedBaseArgs {
  if (hasHelpFlag(args)) {
    printSubcommandHelp(`audit ${subcommand}`);
    return { kind: "help" };
  }
  const asJson = args.includes("--json");
  const posRes = extractPositionalArgs(
    args,
    new Set([...valueFlags, "--data-dir", "--db"]),
    new Set([...booleanFlags, "--json", "--help", "-h"]),
  );
  if (!posRes.ok) {
    emitError(asJson, posRes.error, 2);
    return { kind: "error" };
  }
  if (posRes.positionals.length < positionalRule.min || posRes.positionals.length > positionalRule.max) {
    emitError(asJson, positionalRule.usage, 2);
    return { kind: "error" };
  }
  const dataDirRes = resolveDataDirFromArgs(args);
  if (!dataDirRes.ok) {
    emitError(asJson, dataDirRes.error, 2);
    return { kind: "error" };
  }
  const dbRes = resolveDatabaseFromArgs(args, dataDirRes.dataDirectory);
  if (!dbRes.ok) {
    emitError(asJson, dbRes.error, 2);
    return { kind: "error" };
  }
  return {
    kind: "ok",
    asJson,
    positionals: posRes.positionals,
    dataDirectory: dataDirRes.dataDirectory,
    explicitDataDir: dataDirRes.explicit,
    databasePath: dbRes.databasePath,
    explicitDb: dbRes.explicitDb,
  };
}

function parsePositiveIntFlag(
  args: string[],
  flagName: string,
): { ok: true; value?: number } | { ok: false; error: string } {
  const checked = readCheckedFlag(args, flagName);
  if (!checked.ok) {
    return checked;
  }
  if (!checked.present || checked.value === undefined) {
    return { ok: true };
  }
  const trimmed = checked.value.trim();
  const parsed = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(parsed) || parsed <= 0) {
    return { ok: false, error: `Invalid ${flagName} '${checked.value}'. Expected a positive integer.` };
  }
  return { ok: true, value: parsed };
}

function parseLensesList(raw: string): { ok: true; lenses: AuditLens[] } | { ok: false; error: string } {
  const parts = parseCommaList(raw);
  if (parts.length === 0) {
    return { ok: false, error: "Flag '--lenses' requires at least one valid lens." };
  }
  const lenses: AuditLens[] = [];
  for (const part of parts) {
    const normalized = normalizeAuditLens(part);
    if (!normalized) {
      return { ok: false, error: `Invalid lens '${part}'. Allowed: bugs, missing_features, security, perf_bloat.` };
    }
    if (!lenses.includes(normalized)) {
      lenses.push(normalized);
    }
  }
  return { ok: true, lenses };
}

function parseFixPreset(raw: string): { ok: true; preset: SwarmPreset } | { ok: false; error: string } {
  const lower = raw.trim().toLowerCase();
  if (lower === "guided" || lower === "guided_auto") {
    return { ok: true, preset: "guided_auto" };
  }
  if (lower === "balanced" || lower === "builder_balanced") {
    return { ok: true, preset: "builder_balanced" };
  }
  if (lower === "pro" || lower === "pro_custom") {
    return { ok: true, preset: "pro_custom" };
  }
  return { ok: false, error: `Invalid --preset '${raw}'. Expected guided, balanced, or pro.` };
}

function hasFailOnBreach(
  findings: ReadonlyArray<AuditFindingRecord>,
  failOn: AuditPriority | undefined,
): boolean {
  if (!failOn) {
    return false;
  }
  const maxRank = PRIORITY_RANK[failOn];
  return findings.some(
    (f) => (f.status === "open" || f.status === "reopened") && PRIORITY_RANK[f.priority] <= maxRank,
  );
}

async function callDaemonJson<T>(
  dataDirectory: string,
  path: string,
  init?: RequestInit,
): Promise<DaemonHttpResult<T>> {
  const connection = resolveDaemonConnection(dataDirectory);
  if (!connection.ok) {
    return { kind: "unreachable", error: connection.error };
  }
  try {
    const response = await fetch(`${connection.url}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${connection.token}`,
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) {
      const msg =
        typeof payload?.["message"] === "string"
          ? payload["message"]
          : typeof payload?.["error"] === "string"
            ? payload["error"]
            : response.statusText || `HTTP ${response.status}`;
      return { kind: "http_error", status: response.status, error: msg };
    }
    return { kind: "ok", status: response.status, data: payload as T };
  } catch (err) {
    return { kind: "unreachable", error: err instanceof Error ? err.message : String(err) };
  }
}

function printRunSummary(run: AuditRunRecord, findings?: AuditFindingRecord[]): void {
  console.log(`${run.id}  status=${run.status}  profile=${run.driverProfileId}  dir=${run.workingDirectory}`);
  console.log(
    `  counts: total=${run.counts.total} open=${run.counts.open} skipped=${run.counts.skipped} fixing=${run.counts.fixing} verified=${run.counts.verified} reopened=${run.counts.reopened} (P0=${run.counts.byPriority.P0} P1=${run.counts.byPriority.P1} P2=${run.counts.byPriority.P2} P3=${run.counts.byPriority.P3})`,
  );
  if (run.rejectedFindingsCount > 0) {
    console.log(`  rejected_evidence=${run.rejectedFindingsCount}`);
  }
  if (run.error) {
    console.log(`  error=${run.error}`);
  }
  for (const f of findings ?? []) {
    console.log(`  ${f.selected ? "[x]" : "[ ]"} ${f.id}  ${f.priority}  ${f.lens}  ${f.status}  ${f.file}:${f.line}  ${f.title}`);
  }
}

function buildStandaloneShardPrompt(shard: AuditShard, inventory: AuditInventory): string {
  const byPath = new Map(inventory.files.map((f) => [f.path, f]));
  const lines = shard.files.slice(0, 25).map((p) => {
    const info = byPath.get(p);
    if (!info) {
      return `- ${p}`;
    }
    const sym = info.symbols.slice(0, 10).map((s) => `${s.kind}:${s.name}@L${s.line}`).join(", ");
    return `- ${p} (${info.loc} LOC${info.isHotspot ? " [HOTSPOT]" : ""})${sym ? ` symbols: ${sym}` : ""}`;
  });
  return [
    `You are performing a READ-ONLY code audit on "${shard.moduleName}" (${shard.files.length} file(s), ${shard.totalLoc} LOC) through lens "${shard.lens}".`,
    LENS_GUIDANCE[shard.lens],
    "RULES:\n1. Do NOT modify files and do NOT run any shell/terminal commands (not even read-only commands like rg, grep, git, or ls; shell execution is denied in audit mode and terminates the turn). Use only built-in file reading tools on the listed shard files.\n2. Only report verified files and 1-based lines on disk.\n3. Return ONLY JSON: {\"findings\":[{\"title\":\"...\",\"description\":\"...\",\"file\":\"path.ts\",\"line\":1,\"priority\":\"P0|P1|P2|P3\",\"ownedPaths\":[\"path.ts\"]}]}\n4. If there are no genuine issues for this lens in these files, return {\"findings\":[]}.",
    `Shard files:\n${lines.join("\n")}`,
  ].join("\n\n");
}

async function runStandaloneAudit(opts: {
  dataDirectory: string;
  databasePath: string;
  workingDirectory: string;
  profileId?: string;
  model?: string;
  lenses: AuditLens[];
  hotspotLoc?: number;
  minShardFiles?: number;
  maxShardFiles?: number;
  maxShardLoc?: number;
  staticOnly: boolean;
  architect?: boolean;
}): Promise<{ ok: true; run: AuditRunRecord; findings: AuditFindingRecord[] } | { ok: false; error: string }> {
  let driverCtx: Extract<ReturnType<typeof createCliDriverContext>, { ok: true }> | null = null;
  let profile: RuntimeProfile | null = null;
  const needsDriver = !opts.staticOnly || Boolean(opts.architect);
  if (needsDriver) {
    const loaded = loadProviderProfiles([
      join(import.meta.dir, "../../../../templates/providers"),
      join(opts.dataDirectory, "providers"),
    ]);
    const chosenId = opts.profileId ?? loaded.profiles.find((p) => p.enabled)?.id ?? loaded.profiles[0]?.id ?? null;
    if (!chosenId) {
      return { ok: false, error: "No enabled provider profile found for standalone AI audit." };
    }
    const res = createCliDriverContext({ dataDirectory: opts.dataDirectory, profileId: chosenId, traceApprovals: true });
    if (!res.ok) {
      return { ok: false, error: `${res.error} Available: ${res.availableProfiles.join(", ")}` };
    }
    driverCtx = res;
    profile = res.profile;
  }

  const traceBus = driverCtx?.traceBus ?? new TraceBus({ filePath: join(opts.dataDirectory, "logs", "trace.jsonl") });
  const guardClient = driverCtx?.guardClient ?? new GuardClient(defaultGuardBinaryPath(), { traceBus });
  const chosenModel = opts.model ?? profile?.defaultModel ?? "";
  const chosenProfileId = profile?.id ?? opts.profileId ?? "static-only";
  const store = new SqliteSessionStore(opts.databasePath);
  const runId = `audit-${randomUUID().slice(0, 8)}`;

  try {
    store.createAuditRun({
      id: runId,
      threadId: null,
      workingDirectory: opts.workingDirectory,
      status: "snapshotting",
      lenses: opts.lenses,
      driverProfileId: chosenProfileId,
      model: chosenModel,
    });
    let source: "native" | "fallback" = "fallback";
    let inventory: AuditInventory | null = null;
    if (guardClient.isAvailable()) {
      const guardRes = await guardClient
        .inventory({ root: opts.workingDirectory, hotspotLoc: opts.hotspotLoc })
        .catch(() => null);
      if (guardRes?.available && guardRes.inventory) {
        inventory = guardRes.inventory;
        source = "native";
      }
    }
    inventory ??= collectRepoInventoryFallback(opts.workingDirectory, { hotspotLoc: opts.hotspotLoc });
    const repoGraph = analyzeRepoGraph(opts.workingDirectory, inventory);
    const staticChecks = await runStaticAuditChecks(opts.workingDirectory, { inventory, traceBus });
    const snapshot: AuditSnapshot = {
      capturedAt: new Date().toISOString(),
      workingDirectory: opts.workingDirectory.replaceAll("\\", "/"),
      source,
      inventory,
      staticChecks: {
        passed: staticChecks.passed,
        durationMs: staticChecks.durationMs,
        results: staticChecks.results,
        findings: staticChecks.findings,
      },
      repoGraph,
    };
    const shards: AuditShard[] = opts.staticOnly
      ? []
      : buildAuditShards(inventory, {
          lenses: opts.lenses,
          minShardFiles: opts.minShardFiles,
          maxShardFiles: opts.maxShardFiles,
          maxShardLoc: opts.maxShardLoc,
          workerProviderId: chosenProfileId,
          workerModel: chosenModel,
        });
    store.updateAuditRun(runId, {
      status: shards.length > 0 ? "auditing" : "synthesizing",
      snapshot,
      shards,
    });

    const workerFindings: Array<{ finding: VerifiedWorkerFinding; lens: AuditLens; reportedBy: string }> = [];
    let rejectedFindingsCount = 0;
    let totalCostUsd = 0;

    if (shards.length > 0 && driverCtx && profile) {
      const maxForDriver =
        profile.driver === "stream-cli"
          ? 1
          : profile.driver === "acp" || profile.driver === "codex-rpc"
            ? 2
            : 3;
      const concurrency = Math.min(maxForDriver, shards.length);
      let nextIdx = 0;

      const executeShard = async (shardIdx: number): Promise<void> => {
        const shard = shards[shardIdx]!;
        shard.status = "running";
        const basePrompt = buildStandaloneShardPrompt(shard, inventory);
        const maxAttempts = 2;
        let lastDeniedApprovalCount = 0;

        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
          let outputText = "";
          let usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheHitPercent: 0 };
          let turnStatus: "completed" | "cancelled" | "failed" | null = null;
          let turnError: string | null = null;
          let deniedApprovalCount = 0;
          const retrySuffix =
            lastDeniedApprovalCount > 0
              ? '\n\nIMPORTANT: Your previous attempt called a blocked tool or shell command which terminated the turn early. Do NOT call any shell/command tools (no rg, grep, git, or bash). Use ONLY file-reading tools on the listed shard files and return ONLY a single valid JSON object matching {"findings":[...]} with no extra prose.'
              : '\n\nIMPORTANT: Your previous attempt returned an empty or invalid JSON response. Do NOT call shell/command tools. Return ONLY a single valid JSON object matching {"findings":[...]} with no extra prose.';
          try {
            const instance = await driverCtx.registry.createInstance(profile, { workingDirectory: opts.workingDirectory });
            try {
              await instance.startTurn(
                {
                  threadId: attempt === 0 ? `${runId}-${shard.id}` : `${runId}-${shard.id}-retry${attempt}`,
                  branchId: "main",
                  prompt: attempt === 0 ? basePrompt : `${basePrompt}${retrySuffix}`,
                  workingDirectory: opts.workingDirectory,
                  model: chosenModel,
                  mode: "plan",
                  readOnly: true,
                  focus: true,
                  timeoutMs: 240_000,
                },
                (event) => {
                  if (event.type === "text_delta") {
                    outputText += event.delta;
                  } else if (event.type === "turn_completed") {
                    turnStatus = event.status;
                    if (event.usage) usage = event.usage;
                    if (event.errorMessage) turnError = event.errorMessage;
                  } else if (event.type === "approval_requested") {
                    deniedApprovalCount += 1;
                    void instance
                      .resolveApproval({
                        approvalId: event.request.approvalId,
                        action: "deny_and_continue",
                        decidedBy: "guard",
                        decidedAt: new Date().toISOString(),
                      })
                      .catch(() => {});
                  }
                },
              );
            } finally {
              await instance.dispose().catch(() => {});
            }
            const est = estimateTokenCostUsd({
              model: chosenModel,
              driver: profile.driver,
              profileId: profile.id,
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              cachedTokens: usage.cachedTokens,
            });
            totalCostUsd = Number((totalCostUsd + (est.costUsd ?? 0)).toFixed(6));
            if (turnStatus === "failed" || turnStatus === "cancelled") {
              shard.status = "failed";
              shard.error =
                turnError ||
                (turnStatus === "cancelled"
                  ? "Worker turn was cancelled or timed out."
                  : "Worker turn failed.");
              return;
            }
            const parsed = parseWorkerAuditJson(outputText);
            if (!parsed.ok) {
              if (attempt + 1 < maxAttempts) {
                lastDeniedApprovalCount = deniedApprovalCount;
                continue;
              }
              shard.status = "failed";
              shard.error = parsed.error ?? "Invalid worker JSON output.";
              return;
            }
            let verifiedCount = 0;
            for (const rawFinding of parsed.findings) {
              const verified = verifyWorkerFindingOnDisk(opts.workingDirectory, rawFinding);
              if (!verified.valid) {
                rejectedFindingsCount += 1;
                continue;
              }
              verifiedCount += 1;
              workerFindings.push({
                finding: verified.finding,
                lens: shard.lens,
                reportedBy: `${chosenProfileId}:${chosenModel}:${shard.lens}`,
              });
            }
            shard.status = "completed";
            shard.findingCount = verifiedCount;
            shard.error = null;
            return;
          } catch (err) {
            shard.status = "failed";
            shard.error = err instanceof Error ? err.message : String(err);
            return;
          }
        }
      };

      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (nextIdx < shards.length) {
            const idx = nextIdx;
            nextIdx += 1;
            await executeShard(idx);
          }
        }),
      );
      if (shards.every((s) => s.status === "failed") && snapshot.staticChecks.findings.length === 0) {
        const failedRun = store.updateAuditRun(runId, {
          status: "failed",
          shards,
          rejectedFindingsCount,
          totalCostUsd,
          error: `All ${shards.length} audit shard(s) failed.`,
          completedAt: new Date().toISOString(),
        })!;
        return { ok: true, run: failedRun, findings: [] };
      }
    }

    store.updateAuditRun(runId, { status: "synthesizing", shards, rejectedFindingsCount, totalCostUsd });
    const synthesized = synthesizeAuditFindings({
      runId,
      threadId: null,
      workingDirectory: opts.workingDirectory,
      staticFindings: snapshot.staticChecks.findings,
      workerFindings,
    });
    const findings = synthesized.length > 0 ? store.upsertAuditFindings(synthesized) : [];
    if (opts.architect && driverCtx && profile) {
      const baseArchPrompt = buildArchitectPrompt({
        workingDirectory: opts.workingDirectory,
        inventory,
        repoGraph,
        findings,
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        let archText = "";
        let archStatus: "completed" | "cancelled" | "failed" | null = null;
        let archError: string | null = null;
        let archUsage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheHitPercent: 0 };
        const archRetryNote =
          attempt === 0
            ? ""
            : '\n\nIMPORTANT: Your previous response was empty or invalid JSON. Do NOT call any shell/command tools. Return ONLY the single valid JSON object matching the schema.';
        try {
          const instance = await driverCtx.registry.createInstance(profile, { workingDirectory: opts.workingDirectory });
          try {
            await instance.startTurn(
              {
                threadId: attempt === 0 ? `${runId}-architect` : `${runId}-architect-retry${attempt}`,
                branchId: "main",
                prompt: `${baseArchPrompt}${archRetryNote}`,
                workingDirectory: opts.workingDirectory,
                model: chosenModel,
                mode: "plan",
                readOnly: true,
                focus: true,
                timeoutMs: 240_000,
              },
              (event) => {
                if (event.type === "text_delta") archText += event.delta;
                else if (event.type === "turn_completed") {
                  archStatus = event.status;
                  if (event.usage) archUsage = event.usage;
                  if (event.errorMessage) archError = event.errorMessage;
                } else if (event.type === "approval_requested") {
                  void instance
                    .resolveApproval({
                      approvalId: event.request.approvalId,
                      action: "deny_and_continue",
                      decidedBy: "guard",
                      decidedAt: new Date().toISOString(),
                    })
                    .catch(() => {});
                }
              },
            );
          } finally {
            await instance.dispose().catch(() => {});
          }
          const est = estimateTokenCostUsd({
            model: chosenModel,
            driver: profile.driver,
            profileId: profile.id,
            inputTokens: archUsage.inputTokens,
            outputTokens: archUsage.outputTokens,
            cachedTokens: archUsage.cachedTokens,
          });
          totalCostUsd = Number((totalCostUsd + (est.costUsd ?? 0)).toFixed(6));
          if (archStatus === "failed" || archStatus === "cancelled") {
            if (attempt === 1 || archError) break;
            continue;
          }
          const parsedArch = parseArchitectJson(archText, chosenModel);
          if (parsedArch.ok) {
            snapshot.architectureReport = parsedArch.report;
            break;
          }
        } catch {
          break;
        }
      }
    }
    const finalRun = store.updateAuditRun(runId, {
      status: "ready",
      snapshot,
      shards,
      rejectedFindingsCount,
      totalCostUsd,
      completedAt: new Date().toISOString(),
    })!;
    return { ok: true, run: finalRun, findings };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    store.updateAuditRun(runId, { status: "failed", error: message, completedAt: new Date().toISOString() });
    return { ok: false, error: message };
  } finally {
    await guardClient.dispose();
    store.checkpoint();
    store.close();
  }
}

async function waitForDaemonAuditRun(
  dataDirectory: string,
  runId: string,
  isDone: (run: AuditRunRecord, findings: AuditFindingRecord[]) => boolean,
): Promise<DaemonHttpResult<{ run: AuditRunRecord; findings: AuditFindingRecord[] }>> {
  const deadline = Date.now() + getWaitTimeoutMs();
  while (true) {
    const res = await callDaemonJson<{ run: AuditRunRecord; findings: AuditFindingRecord[] }>(
      dataDirectory,
      `/api/audit/${encodeURIComponent(runId)}`,
    );
    if (res.kind !== "ok") {
      return res;
    }
    if (isDone(res.data.run, res.data.findings)) {
      return res;
    }
    if (Date.now() >= deadline) {
      return {
        kind: "http_error",
        status: 504,
        error: `Timed out waiting for audit run '${runId}' (status=${res.data.run.status}).`,
      };
    }
    await Bun.sleep(POLL_INTERVAL_MS);
  }
}

async function handleAuditRun(args: string[]): Promise<void> {
  const base = parseSubcommandArgs(
    "run",
    args,
    [
      "--cwd",
      "--profile",
      "--model",
      "--lenses",
      "--hotspot-loc",
      "--min-shard-files",
      "--max-shard-files",
      "--max-shard-loc",
      "--fail-on",
    ],
    ["--static-only", "--architect", "--wait", "--standalone"],
    { min: 0, max: 0, usage: SUBCOMMAND_HELP["audit run"] ?? "Usage: batten audit run" },
  );
  if (base.kind !== "ok") {
    return;
  }
  const workingDirectory = resolve(readFlagValue(args, "--cwd") ?? process.cwd());
  if (!directoryExists(workingDirectory)) {
    emitError(base.asJson, `Directory not found: ${workingDirectory}`, 1);
    return;
  }

  let lenses: AuditLens[] = [...AUDIT_LENSES];
  const rawLenses = readFlagValue(args, "--lenses");
  if (rawLenses !== undefined) {
    const parsed = parseLensesList(rawLenses);
    if (!parsed.ok) {
      emitError(base.asJson, parsed.error, 2);
      return;
    }
    lenses = parsed.lenses;
  }

  const hotspotFlag = parsePositiveIntFlag(args, "--hotspot-loc");
  if (!hotspotFlag.ok) {
    emitError(base.asJson, hotspotFlag.error, 2);
    return;
  }
  const minShardFlag = parsePositiveIntFlag(args, "--min-shard-files");
  if (!minShardFlag.ok) {
    emitError(base.asJson, minShardFlag.error, 2);
    return;
  }
  const maxShardFlag = parsePositiveIntFlag(args, "--max-shard-files");
  if (!maxShardFlag.ok) {
    emitError(base.asJson, maxShardFlag.error, 2);
    return;
  }
  const maxLocFlag = parsePositiveIntFlag(args, "--max-shard-loc");
  if (!maxLocFlag.ok) {
    emitError(base.asJson, maxLocFlag.error, 2);
    return;
  }

  let failOn: AuditPriority | undefined;
  const rawFailOn = readFlagValue(args, "--fail-on");
  if (rawFailOn !== undefined) {
    const parsed = AuditPrioritySchema.safeParse(rawFailOn.trim().toUpperCase());
    if (!parsed.success) {
      emitError(base.asJson, `Invalid --fail-on '${rawFailOn}'. Expected P0, P1, P2, or P3.`, 2);
      return;
    }
    failOn = parsed.data;
  }

  const profileId = readFlagValue(args, "--profile");
  const model = readFlagValue(args, "--model");
  const staticOnly = args.includes("--static-only");
  const architect = args.includes("--architect");
  const wait = args.includes("--wait");

  if (args.includes("--standalone")) {
    const outcome = await runStandaloneAudit({
      dataDirectory: base.dataDirectory,
      databasePath: base.databasePath,
      workingDirectory,
      profileId,
      model,
      lenses,
      hotspotLoc: hotspotFlag.value,
      minShardFiles: minShardFlag.value,
      maxShardFiles: maxShardFlag.value,
      maxShardLoc: maxLocFlag.value,
      staticOnly,
      architect,
    });
    if (!outcome.ok) {
      emitError(base.asJson, outcome.error, 1);
      return;
    }
    if (base.asJson) {
      console.log(JSON.stringify({ run: outcome.run, findings: outcome.findings }, null, 2));
    } else {
      printRunSummary(outcome.run, outcome.findings);
      const report = outcome.run.snapshot?.architectureReport;
      if (report) {
        console.log(`\nArchitecture Report (${report.model}): ${report.summary}`);
        console.log(
          `  wiringGaps=${report.wiringGaps.length} pruneAndOffload=${report.pruneAndOffload.length} systemOptimizations=${report.systemOptimizations.length} featureProposals=${report.featureProposals.length}`,
        );
      }
    }
    if (
      outcome.run.status === "failed" ||
      outcome.run.status === "cancelled" ||
      hasFailOnBreach(outcome.findings, failOn)
    ) {
      process.exitCode = 1;
    }
    return;
  }

  const startRes = await callDaemonJson<{ ok: boolean; run: AuditRunRecord }>(base.dataDirectory, "/api/audit", {
    method: "POST",
    body: JSON.stringify({
      workingDirectory,
      lenses,
      ...(profileId ? { profileId } : {}),
      ...(model ? { model } : {}),
      ...(hotspotFlag.value ? { hotspotLoc: hotspotFlag.value } : {}),
      ...(minShardFlag.value ? { minShardFiles: minShardFlag.value } : {}),
      ...(maxShardFlag.value ? { maxShardFiles: maxShardFlag.value } : {}),
      ...(maxLocFlag.value ? { maxShardLoc: maxLocFlag.value } : {}),
      ...(staticOnly ? { staticOnly: true } : {}),
    }),
  });
  if (startRes.kind === "unreachable") {
    emitError(
      base.asJson,
      `Daemon is not reachable (${startRes.error}). Start 'batten daemon start' or pass --standalone.`,
      1,
    );
    return;
  }
  if (startRes.kind === "http_error") {
    emitError(base.asJson, startRes.error, 1);
    return;
  }

  let finalRun = startRes.data.run;
  let findings: AuditFindingRecord[] = [];
  if (wait) {
    const waitRes = await waitForDaemonAuditRun(
      base.dataDirectory,
      finalRun.id,
      (r) =>
        r.status === "ready" ||
        r.status === "completed" ||
        r.status === "failed" ||
        r.status === "cancelled",
    );
    if (waitRes.kind !== "ok") {
      emitError(base.asJson, waitRes.error, 1);
      return;
    }
    finalRun = waitRes.data.run;
    findings = waitRes.data.findings;
  }

  if (base.asJson) {
    console.log(JSON.stringify({ run: finalRun, findings }, null, 2));
  } else {
    printRunSummary(finalRun, findings);
  }
  if (
    finalRun.status === "failed" ||
    finalRun.status === "cancelled" ||
    hasFailOnBreach(findings, failOn)
  ) {
    process.exitCode = 1;
  }
}

async function handleAuditList(args: string[]): Promise<void> {
  const base = parseSubcommandArgs("list", args, ["--cwd", "--limit"], [], {
    min: 0,
    max: 0,
    usage: SUBCOMMAND_HELP["audit list"] ?? "Usage: batten audit list",
  });
  if (base.kind !== "ok") {
    return;
  }
  const limitFlag = parsePositiveIntFlag(args, "--limit");
  if (!limitFlag.ok) {
    emitError(base.asJson, limitFlag.error, 2);
    return;
  }
  const limit = Math.min(100, limitFlag.value ?? 20);
  const rawCwd = readFlagValue(args, "--cwd");
  const workingDirectory = rawCwd ? resolve(rawCwd) : undefined;
  const outputRuns = (runs: AuditRunRecord[]) => {
    if (base.asJson) {
      console.log(JSON.stringify({ count: runs.length, runs }, null, 2));
    } else if (runs.length === 0) {
      console.log("No audit runs.");
    } else {
      runs.forEach((run) => printRunSummary(run));
    }
  };

  if (!base.explicitDb) {
    const q = new URLSearchParams({ limit: String(limit) });
    if (workingDirectory) {
      q.set("workingDirectory", workingDirectory);
    }
    const online = await callDaemonJson<{ runs: AuditRunRecord[] }>(base.dataDirectory, `/api/audit?${q.toString()}`);
    if (online.kind === "http_error") {
      emitError(base.asJson, online.error, 1);
      return;
    }
    if (online.kind === "ok") {
      outputRuns(online.data.runs ?? []);
      return;
    }
  }
  if (!existsSync(base.databasePath)) {
    if (base.explicitDb || base.explicitDataDir) {
      emitError(base.asJson, `Database file not found: ${base.databasePath}`, 1);
      return;
    }
    outputRuns([]);
    return;
  }
  const store = new SqliteSessionStore(base.databasePath);
  try {
    outputRuns(store.listAuditRuns({ workingDirectory, limit }));
  } finally {
    store.close();
  }
}

async function handleAuditShow(args: string[]): Promise<void> {
  const base = parseSubcommandArgs("show", args, ["--status", "--priority", "--lens"], [], {
    min: 1,
    max: 1,
    usage: "Usage: batten audit show <runId> [--status <s>] [--priority <p>] [--lens <l>]",
  });
  if (base.kind !== "ok") {
    return;
  }
  const runId = base.positionals[0]!;

  const statuses: AuditFindingStatus[] = [];
  const rawStatus = readFlagValue(args, "--status");
  if (rawStatus !== undefined) {
    const parts = parseCommaList(rawStatus);
    if (parts.length === 0) {
      emitError(base.asJson, "Flag '--status' requires at least one status.", 2);
      return;
    }
    for (const part of parts) {
      const parsed = AuditFindingStatusSchema.safeParse(part.toLowerCase());
      if (!parsed.success) {
        emitError(base.asJson, `Invalid --status '${part}'.`, 2);
        return;
      }
      statuses.push(parsed.data);
    }
  }
  const priorities: AuditPriority[] = [];
  const rawPriority = readFlagValue(args, "--priority");
  if (rawPriority !== undefined) {
    const parts = parseCommaList(rawPriority);
    if (parts.length === 0) {
      emitError(base.asJson, "Flag '--priority' requires at least one priority.", 2);
      return;
    }
    for (const part of parts) {
      const parsed = AuditPrioritySchema.safeParse(part.toUpperCase());
      if (!parsed.success) {
        emitError(base.asJson, `Invalid --priority '${part}'. Expected P0, P1, P2, or P3.`, 2);
        return;
      }
      priorities.push(parsed.data);
    }
  }
  const lenses: AuditLens[] = [];
  const rawLens = readFlagValue(args, "--lens");
  if (rawLens !== undefined) {
    const parsed = parseLensesList(rawLens);
    if (!parsed.ok) {
      emitError(base.asJson, parsed.error, 2);
      return;
    }
    lenses.push(...parsed.lenses);
  }

  const hasFilters = statuses.length > 0 || priorities.length > 0 || lenses.length > 0;
  if (!base.explicitDb) {
    const runRes = await callDaemonJson<{ run: AuditRunRecord; findings: AuditFindingRecord[] }>(
      base.dataDirectory,
      `/api/audit/${encodeURIComponent(runId)}`,
    );
    if (runRes.kind === "http_error") {
      emitError(base.asJson, runRes.error, 1);
      return;
    }
    if (runRes.kind === "ok") {
      let findings = runRes.data.findings;
      if (hasFilters) {
        const q = new URLSearchParams();
        if (statuses.length > 0) q.set("status", statuses.join(","));
        if (priorities.length > 0) q.set("priority", priorities.join(","));
        if (lenses.length > 0) q.set("lens", lenses.join(","));
        const filteredRes = await callDaemonJson<{ findings: AuditFindingRecord[] }>(
          base.dataDirectory,
          `/api/audit/${encodeURIComponent(runId)}/findings?${q.toString()}`,
        );
        if (filteredRes.kind !== "ok") {
          emitError(base.asJson, filteredRes.error, 1);
          return;
        }
        findings = filteredRes.data.findings;
      }
      if (base.asJson) {
        console.log(JSON.stringify({ run: runRes.data.run, findings }, null, 2));
      } else {
        printRunSummary(runRes.data.run, findings);
      }
      return;
    }
  }

  if (!existsSync(base.databasePath)) {
    emitError(base.asJson, `Database file not found: ${base.databasePath}`, 1);
    return;
  }
  const store = new SqliteSessionStore(base.databasePath);
  try {
    const run = store.getAuditRun(runId);
    if (!run) {
      emitError(base.asJson, `Audit run '${runId}' not found.`, 1);
      return;
    }
    const findings = store.listAuditFindings(runId, {
      ...(statuses.length > 0 ? { status: statuses } : {}),
      ...(priorities.length > 0 ? { priority: priorities } : {}),
      ...(lenses.length > 0 ? { lens: lenses } : {}),
    });
    if (base.asJson) {
      console.log(JSON.stringify({ run, findings }, null, 2));
    } else {
      printRunSummary(run, findings);
    }
  } finally {
    store.close();
  }
}

async function handleAuditSelectOrSkip(subcommand: "select" | "skip", args: string[]): Promise<void> {
  const base = parseSubcommandArgs(subcommand, args, [], [], {
    min: 2,
    max: Number.POSITIVE_INFINITY,
    usage: `Usage: batten audit ${subcommand} <runId> <findingId...>`,
  });
  if (base.kind !== "ok") {
    return;
  }
  const runId = base.positionals[0]!;
  const findingIds = Array.from(new Set(base.positionals.slice(1)));
  const selected = subcommand === "select";
  const printUpdated = (findings: AuditFindingRecord[]) => {
    if (base.asJson) {
      console.log(JSON.stringify({ ok: true, runId, selected, findings }, null, 2));
    } else {
      console.log(`${selected ? "Selected" : "Skipped"} ${findings.length} finding(s) in ${runId}.`);
    }
  };

  if (!base.explicitDb) {
    const online = await callDaemonJson<{ ok: boolean; findings: AuditFindingRecord[] }>(
      base.dataDirectory,
      `/api/audit/${encodeURIComponent(runId)}/findings/bulk`,
      { method: "POST", body: JSON.stringify({ findingIds, selected }) },
    );
    if (online.kind === "http_error") {
      emitError(base.asJson, online.error, 1);
      return;
    }
    if (online.kind === "ok") {
      const updated = online.data.findings ?? [];
      const returnedIds = new Set(updated.map((f) => f.id));
      const missing = findingIds.filter((id) => !returnedIds.has(id));
      if (missing.length > 0) {
        emitError(base.asJson, `Audit finding(s) not found in '${runId}': ${missing.join(", ")}`, 1);
        return;
      }
      printUpdated(updated);
      return;
    }
  }
  if (!existsSync(base.databasePath)) {
    emitError(base.asJson, `Database file not found: ${base.databasePath}`, 1);
    return;
  }
  const store = new SqliteSessionStore(base.databasePath);
  try {
    if (!store.getAuditRun(runId)) {
      emitError(base.asJson, `Audit run '${runId}' not found.`, 1);
      return;
    }
    const missing = findingIds.filter((id) => !store.getAuditFinding(id, runId));
    if (missing.length > 0) {
      emitError(base.asJson, `Audit finding(s) not found in '${runId}': ${missing.join(", ")}`, 1);
      return;
    }
    printUpdated(store.bulkSelectAuditFindings(runId, findingIds, selected));
  } finally {
    store.checkpoint();
    store.close();
  }
}

async function handleAuditFix(args: string[]): Promise<void> {
  const base = parseSubcommandArgs(
    "fix",
    args,
    ["--findings", "--thread", "--preset"],
    ["--waves", "--wait"],
    {
      min: 1,
      max: 1,
      usage:
        "Usage: batten audit fix <runId> [--findings <id1,id2>] [--thread <threadId>] [--preset guided|balanced|pro] [--waves] [--wait]",
    },
  );
  if (base.kind !== "ok") {
    return;
  }
  const runId = base.positionals[0]!;
  let findingIds: string[] | undefined;
  const rawFindings = readFlagValue(args, "--findings");
  if (rawFindings !== undefined) {
    findingIds = parseCommaList(rawFindings);
    if (findingIds.length === 0) {
      emitError(base.asJson, "Flag '--findings' requires at least one finding ID.", 2);
      return;
    }
  }
  let preset: SwarmPreset | undefined;
  const rawPreset = readFlagValue(args, "--preset");
  if (rawPreset !== undefined) {
    const parsed = parseFixPreset(rawPreset);
    if (!parsed.ok) {
      emitError(base.asJson, parsed.error, 2);
      return;
    }
    preset = parsed.preset;
  }
  const threadId = readFlagValue(args, "--thread");
  const useWaves = args.includes("--waves");
  const wait = args.includes("--wait");
  const body = JSON.stringify({
    ...(findingIds ? { findingIds } : {}),
    ...(threadId ? { threadId } : {}),
    ...(preset ? { preset } : {}),
  });

  if (useWaves) {
    const startRes = await callDaemonJson<{ ok: boolean; run: AuditRunRecord; threadId: string }>(
      base.dataDirectory,
      `/api/audit/${encodeURIComponent(runId)}/remediate`,
      { method: "POST", body },
    );
    if (startRes.kind === "unreachable") {
      emitError(
        base.asJson,
        `Audit remediation requires a running batten daemon (${startRes.error}). Start 'batten daemon start' first.`,
        1,
      );
      return;
    }
    if (startRes.kind === "http_error") {
      emitError(base.asJson, startRes.error, 1);
      return;
    }
    let finalRun = startRes.data.run;
    let findings: AuditFindingRecord[] = [];
    if (wait) {
      const waitRes = await waitForDaemonAuditRun(
        base.dataDirectory,
        runId,
        (r) => r.status === "completed" || r.status === "failed" || r.status === "cancelled",
      );
      if (waitRes.kind !== "ok") {
        emitError(base.asJson, waitRes.error, 1);
        return;
      }
      finalRun = waitRes.data.run;
      findings = waitRes.data.findings;
    }
    if (base.asJson) {
      console.log(
        JSON.stringify({ ok: true, mode: "waves", threadId: startRes.data.threadId, run: finalRun, findings }, null, 2),
      );
    } else {
      printRunSummary(finalRun, findings);
    }
    if (
      wait &&
      (finalRun.status === "failed" ||
        finalRun.status === "cancelled" ||
        finalRun.counts.reopened > 0 ||
        findings.some((f) => f.status === "reopened"))
    ) {
      process.exitCode = 1;
    }
    return;
  }

  const handoffRes = await callDaemonJson<{
    ok: boolean;
    swarm: SwarmRunRecord;
    findings: AuditFindingRecord[];
    threadId: string;
  }>(base.dataDirectory, `/api/audit/${encodeURIComponent(runId)}/handoff-swarm`, { method: "POST", body });
  if (handoffRes.kind === "unreachable") {
    emitError(
      base.asJson,
      `Audit remediation requires a running batten daemon (${handoffRes.error}). Start 'batten daemon start' first.`,
      1,
    );
    return;
  }
  if (handoffRes.kind === "http_error") {
    emitError(base.asJson, handoffRes.error, 1);
    return;
  }

  let finalSwarm = handoffRes.data.swarm;
  let finalFindings = handoffRes.data.findings;
  const resolvedThreadId = handoffRes.data.threadId;
  const handedOffIds = new Set(finalFindings.map((f) => f.id));

  if (wait) {
    const deadline = Date.now() + getWaitTimeoutMs();
    while (true) {
      const [auditRes, swarmRes] = await Promise.all([
        callDaemonJson<{ run: AuditRunRecord; findings: AuditFindingRecord[] }>(
          base.dataDirectory,
          `/api/audit/${encodeURIComponent(runId)}`,
        ),
        callDaemonJson<{ runs: SwarmRunRecord[] }>(
          base.dataDirectory,
          `/api/threads/${encodeURIComponent(resolvedThreadId)}/swarm`,
        ),
      ]);
      if (auditRes.kind !== "ok") {
        emitError(base.asJson, auditRes.error, 1);
        return;
      }
      if (swarmRes.kind !== "ok") {
        emitError(base.asJson, swarmRes.error, 1);
        return;
      }
      const matched = swarmRes.data.runs.find((entry) => entry.id === finalSwarm.id);
      if (matched) {
        finalSwarm = matched;
      }
      const tracked = auditRes.data.findings.filter((f) => handedOffIds.has(f.id));
      const swarmTerminal =
        finalSwarm.status === "completed" ||
        finalSwarm.status === "failed" ||
        finalSwarm.status === "cancelled";
      if (swarmTerminal && !tracked.some((f) => f.status === "fixing")) {
        finalFindings = tracked;
        break;
      }
      if (Date.now() >= deadline) {
        emitError(base.asJson, `Timed out waiting for swarm '${finalSwarm.id}' on audit '${runId}'.`, 1);
        return;
      }
      await Bun.sleep(POLL_INTERVAL_MS);
    }
  }

  if (base.asJson) {
    console.log(
      JSON.stringify(
        { ok: true, mode: "swarm", threadId: resolvedThreadId, swarm: finalSwarm, findings: finalFindings },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `Audit ${runId} -> swarm=${finalSwarm.id} status=${finalSwarm.status} thread=${resolvedThreadId} findings=${finalFindings.length}`,
    );
    for (const f of finalFindings) {
      console.log(`  ${f.id}  ${f.priority}  ${f.status}  ${f.file}:${f.line}  ${f.title}`);
    }
  }
  if (
    wait &&
    (finalSwarm.status === "failed" ||
      finalSwarm.status === "cancelled" ||
      finalFindings.some((f) => f.status === "reopened"))
  ) {
    process.exitCode = 1;
  }
}

async function handleAuditGraph(args: string[]): Promise<void> {
  const base = parseSubcommandArgs(
    "graph",
    args,
    ["--cwd", "--hotspot-loc"],
    [],
    { min: 0, max: 0, usage: SUBCOMMAND_HELP["audit graph"] ?? "Usage: batten audit graph" },
  );
  if (base.kind !== "ok") {
    return;
  }
  const workingDirectory = resolve(readFlagValue(args, "--cwd") ?? process.cwd());
  if (!directoryExists(workingDirectory)) {
    emitError(base.asJson, `Directory not found: ${workingDirectory}`, 1);
    return;
  }
  const hotspotFlag = parsePositiveIntFlag(args, "--hotspot-loc");
  if (!hotspotFlag.ok) {
    emitError(base.asJson, hotspotFlag.error, 2);
    return;
  }
  const traceBus = new TraceBus({ filePath: join(base.dataDirectory, "logs", "trace.jsonl") });
  const guardClient = new GuardClient(defaultGuardBinaryPath(), { traceBus });
  let source: "native" | "fallback" = "fallback";
  let inventory: AuditInventory | null = null;
  try {
    if (guardClient.isAvailable()) {
      const guardRes = await guardClient
        .inventory({ root: workingDirectory, hotspotLoc: hotspotFlag.value })
        .catch(() => null);
      if (guardRes?.available && guardRes.inventory) {
        inventory = guardRes.inventory;
        source = "native";
      }
    }
  } finally {
    await guardClient.dispose().catch(() => {});
  }
  inventory ??= collectRepoInventoryFallback(workingDirectory, { hotspotLoc: hotspotFlag.value });
  const repoGraph = analyzeRepoGraph(workingDirectory, inventory);
  if (base.asJson) {
    console.log(JSON.stringify({ ok: true, source, workingDirectory, repoGraph }, null, 2));
    return;
  }
  console.log(
    `Repo graph (${source}, ${repoGraph.scannedFiles} files, ${repoGraph.durationMs}ms): orphans=${repoGraph.orphanFiles.length} unusedExports=${repoGraph.unusedExports.length} unusedDeps=${repoGraph.unusedDependencies.length} wiringGaps=${repoGraph.wiringGaps.length}`,
  );
  if (repoGraph.orphanFiles.length > 0) {
    console.log("Orphan files:");
    for (const o of repoGraph.orphanFiles.slice(0, 15)) console.log(`  ${o.path} (${o.loc} LOC)`);
  }
  if (repoGraph.unusedExports.length > 0) {
    console.log("Unused exports:");
    for (const e of repoGraph.unusedExports.slice(0, 15)) console.log(`  ${e.file}:${e.line} ${e.kind} ${e.symbol}`);
  }
  if (repoGraph.unusedDependencies.length > 0) {
    console.log("Unused dependencies:");
    for (const d of repoGraph.unusedDependencies.slice(0, 15)) console.log(`  ${d.manifest}: ${d.name}`);
  }
  if (repoGraph.wiringGaps.length > 0) {
    console.log("Wiring gaps:");
    for (const g of repoGraph.wiringGaps.slice(0, 15)) console.log(`  [${g.kind}] ${g.target} (${g.definedIn})`);
  }
}

export async function runAuditCommand(args: string[]): Promise<void> {
  const subcommand = args[0];
  if (subcommand === "--help" || subcommand === "-h") {
    printSubcommandHelp("audit");
    return;
  }
  if (!subcommand) {
    if (hasHelpFlag(args)) {
      printSubcommandHelp("audit");
      return;
    }
    console.error(SUBCOMMAND_HELP["audit"]);
    process.exitCode = 2;
    return;
  }
  const subArgs = args.slice(1);
  if (subcommand === "run") return handleAuditRun(subArgs);
  if (subcommand === "graph") return handleAuditGraph(subArgs);
  if (subcommand === "list") return handleAuditList(subArgs);
  if (subcommand === "show") return handleAuditShow(subArgs);
  if (subcommand === "select") return handleAuditSelectOrSkip("select", subArgs);
  if (subcommand === "skip") return handleAuditSelectOrSkip("skip", subArgs);
  if (subcommand === "fix") return handleAuditFix(subArgs);
  if (hasHelpFlag(args)) {
    printSubcommandHelp("audit");
    return;
  }
  console.error(`Unknown audit subcommand '${subcommand}'.`);
  console.error(SUBCOMMAND_HELP["audit"]);
  process.exitCode = 2;
}
