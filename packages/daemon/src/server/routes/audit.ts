import { existsSync, mkdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
  AUDIT_LENSES,
  AuditFindingStatusSchema,
  AuditPrioritySchema,
  normalizeAuditLens,
  type AuditFindingStatus,
  type AuditLens,
  type AuditPriority,
  type RuntimeProfile,
} from "@batten/protocol";
import { parseJsonBody, parseOptionalJsonBody } from "../http-utils";
import {
  AuditHandoffSwarmBodySchema,
  AuditRemediateBodySchema,
  BulkAuditFindingsBodySchema,
  PatchAuditFindingBodySchema,
  StartAuditBodySchema,
} from "../schemas";
import { handoffAuditToSwarm, startAuditWaveRemediation } from "../services/audit-remediation";
import { startAuditRun } from "../services/audit-runner";
import type { DaemonContext, RouteRequestContext } from "../types";

function parseListParam(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export async function handleAuditRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { config, state, services, ops } = ctx;
  const { request, requestUrl, pathname, reply } = req;

  if (pathname === "/api/audit" && request.method === "GET") {
    const threadId = requestUrl.searchParams.get("threadId")?.trim() || undefined;
    const rawWorkingDir = requestUrl.searchParams.get("workingDirectory")?.trim();
    const workingDirectory = rawWorkingDir ? resolve(rawWorkingDir) : undefined;
    const rawScope = requestUrl.searchParams.get("scope")?.trim();
    if (rawScope && rawScope !== "exact" && rawScope !== "project") {
      return reply({ error: `invalid_scope: ${rawScope}` }, 400);
    }
    const scope = rawScope === "exact" || rawScope === "project" ? rawScope : undefined;
    const rawLimit = Number(requestUrl.searchParams.get("limit") ?? "20");
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(100, Math.trunc(rawLimit)))
      : 20;
    const runs = services.store.listAuditRuns({
      threadId,
      workingDirectory,
      scope,
      limit,
    });
    return reply({ runs });
  }

  if ((pathname === "/api/audit" || pathname === "/api/audit/run") && request.method === "POST") {
    const bodyResult = await parseOptionalJsonBody(request, StartAuditBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const body = bodyResult.data;

    let thread = null;
    if (body.threadId) {
      thread = services.store.getThread(body.threadId);
      if (!thread) {
        return reply({ error: "thread_not_found" }, 404);
      }
    }

    const rawDir =
      body.workingDirectory ??
      thread?.workingDirectory ??
      state.currentSettings.defaultWorkingDirectory ??
      config.defaultScratchDirectory;
    const workingDirectory = resolve(rawDir);
    if (workingDirectory === config.defaultScratchDirectory) {
      mkdirSync(config.defaultScratchDirectory, { recursive: true });
    }
    if (!existsSync(workingDirectory) || !statSync(workingDirectory).isDirectory()) {
      return reply({ error: "directory_not_found" }, 400);
    }

    const catalog = ops.loadProviderSnapshot();
    const needsDriver = body.staticOnly !== true || body.architect === true;
    const requestedProfileId = body.profileId ?? body.driverProfileId;
    const requestedProfile = requestedProfileId
      ? catalog.profiles.find((entry) => entry.id === requestedProfileId)
      : undefined;
    if (requestedProfileId && !requestedProfile && needsDriver) {
      return reply({ error: "provider_not_found" }, 404);
    }
    const enabledProfiles = catalog.profiles.filter((entry) => entry.enabled);
    const resolvedProfile =
      requestedProfile ??
      (thread?.lastProfileId
        ? enabledProfiles.find((entry) => entry.id === thread.lastProfileId)
        : undefined) ??
      (state.currentSettings.defaultProfileId
        ? enabledProfiles.find((entry) => entry.id === state.currentSettings.defaultProfileId)
        : undefined) ??
      enabledProfiles[0];
    let chosenProfile: RuntimeProfile | undefined = resolvedProfile;
    if (!chosenProfile && !needsDriver) {
      chosenProfile = {
        id: requestedProfileId ?? "static-only",
        label: "Static Only",
        driver: "native-llm",
        envKeys: [],
        defaultModel: body.model ?? "static-only",
        models: [],
        supportedEfforts: [],
        defaultMode: "plan",
        enabled: false,
        capabilities: {
          streaming: false,
          fork: false,
          hooks: false,
          mcpHttp: false,
          images: false,
          reasoningEffort: false,
          resume: false,
        },
      };
    }
    if (!chosenProfile) {
      return reply({ error: "no_enabled_provider" }, 400);
    }

    const chosenModel =
      body.model ??
      (chosenProfile.id === thread?.lastProfileId && thread.lastModel
        ? thread.lastModel
        : chosenProfile.defaultModel);

    let lenses: AuditLens[] = [...AUDIT_LENSES];
    if (body.lenses && body.lenses.length > 0) {
      const normalized: AuditLens[] = [];
      const seen = new Set<AuditLens>();
      for (const rawLens of body.lenses) {
        const lens = normalizeAuditLens(rawLens);
        if (!lens) {
          return reply({ error: `invalid_lens: ${rawLens}` }, 400);
        }
        if (!seen.has(lens)) {
          seen.add(lens);
          normalized.push(lens);
        }
      }
      lenses = normalized;
    }

    const run = startAuditRun(ctx, {
      threadId: thread?.id ?? body.threadId ?? null,
      workingDirectory,
      profile: chosenProfile,
      model: chosenModel,
      lenses,
      hotspotLoc: body.hotspotLoc,
      minShardFiles: body.minShardFiles,
      maxShardFiles: body.maxShardFiles,
      maxShardLoc: body.maxShardLoc,
      staticOnly: body.staticOnly,
      architect: body.architect,
      workerTimeoutMs: body.workerTimeoutMs,
      maxConcurrency: body.maxConcurrency,
    });
    return reply({ ok: true, run }, 202);
  }

  const runDetailMatch = /^\/api\/audit\/([^/]+)$/.exec(pathname);
  if (runDetailMatch && request.method === "GET") {
    const runId = decodeURIComponent(runDetailMatch[1] ?? "");
    const run = services.store.getAuditRun(runId);
    if (!run) {
      return reply({ error: "audit_run_not_found" }, 404);
    }
    const findings = services.store.listAuditFindings(runId);
    return reply({ run, findings });
  }

  const runCancelMatch = /^\/api\/audit\/([^/]+)\/cancel$/.exec(pathname);
  if (runCancelMatch && request.method === "POST") {
    const runId = decodeURIComponent(runCancelMatch[1] ?? "");
    const run = services.store.getAuditRun(runId);
    if (!run) {
      return reply({ error: "audit_run_not_found" }, 404);
    }
    const controller = state.activeAuditControllers.get(runId);
    if (!controller) {
      return reply({ ok: true, cancelled: false });
    }
    controller.abort();
    state.activeAuditControllers.delete(runId);
    const pendingPromise = state.activeAuditPromises.get(runId);
    if (pendingPromise) {
      await Promise.race([
        pendingPromise.catch(() => {}),
        new Promise<void>((resolveWait) => setTimeout(resolveWait, 2000)),
      ]);
    }
    return reply({ ok: true, cancelled: true });
  }

  const findingsListMatch = /^\/api\/audit\/([^/]+)\/findings$/.exec(pathname);
  if (findingsListMatch && request.method === "GET") {
    const runId = decodeURIComponent(findingsListMatch[1] ?? "");
    const run = services.store.getAuditRun(runId);
    if (!run) {
      return reply({ error: "audit_run_not_found" }, 404);
    }

    const rawStatuses = parseListParam(requestUrl.searchParams.get("status"));
    const statuses: AuditFindingStatus[] = [];
    for (const s of rawStatuses) {
      const parsed = AuditFindingStatusSchema.safeParse(s);
      if (!parsed.success) {
        return reply({ error: `invalid_status: ${s}` }, 400);
      }
      statuses.push(parsed.data);
    }

    const rawPriorities = parseListParam(requestUrl.searchParams.get("priority"));
    const priorities: AuditPriority[] = [];
    for (const p of rawPriorities) {
      const parsed = AuditPrioritySchema.safeParse(p.toUpperCase());
      if (!parsed.success) {
        return reply({ error: `invalid_priority: ${p}` }, 400);
      }
      priorities.push(parsed.data);
    }

    const rawLenses = parseListParam(requestUrl.searchParams.get("lens"));
    const lenses: AuditLens[] = [];
    for (const l of rawLenses) {
      const normalized = normalizeAuditLens(l);
      if (!normalized) {
        return reply({ error: `invalid_lens: ${l}` }, 400);
      }
      lenses.push(normalized);
    }

    const selectedParam = requestUrl.searchParams.get("selected");
    let selected: boolean | undefined;
    if (selectedParam === "true") selected = true;
    else if (selectedParam === "false") selected = false;
    else if (selectedParam !== null) {
      return reply({ error: `invalid_selected: ${selectedParam}` }, 400);
    }

    const findings = services.store.listAuditFindings(runId, {
      ...(statuses.length > 0 ? { status: statuses } : {}),
      ...(priorities.length > 0 ? { priority: priorities } : {}),
      ...(lenses.length > 0 ? { lens: lenses } : {}),
      ...(selected !== undefined ? { selected } : {}),
    });
    return reply({ findings });
  }

  const bulkFindingsMatch = /^\/api\/audit\/([^/]+)\/findings\/bulk$/.exec(pathname);
  if (bulkFindingsMatch && request.method === "POST") {
    const runId = decodeURIComponent(bulkFindingsMatch[1] ?? "");
    const run = services.store.getAuditRun(runId);
    if (!run) {
      return reply({ error: "audit_run_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, BulkAuditFindingsBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const updated = services.store.bulkSelectAuditFindings(
      runId,
      bodyResult.data.findingIds,
      bodyResult.data.selected,
    );
    const updatedRun = services.store.getAuditRun(runId);
    ops.broadcast({
      type: "audit_findings_updated",
      runId,
      threadId: updatedRun?.threadId ?? run.threadId,
      findings: updated,
    });
    if (updatedRun) {
      ops.broadcast({
        type: "audit_updated",
        runId,
        threadId: updatedRun.threadId,
        run: updatedRun,
      });
    }
    return reply({ ok: true, findings: updated });
  }

  const findingPatchMatch = /^\/api\/audit\/([^/]+)\/findings\/([^/]+)$/.exec(pathname);
  if (findingPatchMatch && request.method === "PATCH") {
    const runId = decodeURIComponent(findingPatchMatch[1] ?? "");
    const findingId = decodeURIComponent(findingPatchMatch[2] ?? "");
    const run = services.store.getAuditRun(runId);
    if (!run) {
      return reply({ error: "audit_run_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, PatchAuditFindingBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const updated = services.store.updateAuditFinding(findingId, bodyResult.data, runId);
    if (!updated) {
      return reply({ error: "audit_finding_not_found" }, 404);
    }
    const updatedRun = services.store.getAuditRun(runId);
    ops.broadcast({
      type: "audit_findings_updated",
      runId,
      threadId: updatedRun?.threadId ?? run.threadId,
      findings: [updated],
    });
    if (updatedRun) {
      ops.broadcast({
        type: "audit_updated",
        runId,
        threadId: updatedRun.threadId,
        run: updatedRun,
      });
    }
    return reply({ ok: true, finding: updated });
  }

  const handoffMatch = /^\/api\/audit\/([^/]+)\/handoff-swarm$/.exec(pathname);
  if (handoffMatch && request.method === "POST") {
    const runId = decodeURIComponent(handoffMatch[1] ?? "");
    const run = services.store.getAuditRun(runId);
    if (!run) {
      return reply({ error: "audit_run_not_found" }, 404);
    }
    const bodyResult = await parseOptionalJsonBody(request, AuditHandoffSwarmBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const outcome = handoffAuditToSwarm(ctx, run, bodyResult.data);
    if (!outcome.ok) {
      return reply({ error: outcome.error, message: outcome.message }, outcome.status);
    }
    return reply({ ok: true, ...outcome.data }, 202);
  }

  const remediateMatch = /^\/api\/audit\/([^/]+)\/remediate$/.exec(pathname);
  if (remediateMatch && request.method === "POST") {
    const runId = decodeURIComponent(remediateMatch[1] ?? "");
    const run = services.store.getAuditRun(runId);
    if (!run) {
      return reply({ error: "audit_run_not_found" }, 404);
    }
    const bodyResult = await parseOptionalJsonBody(request, AuditRemediateBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const outcome = startAuditWaveRemediation(ctx, run, bodyResult.data);
    if (!outcome.ok) {
      return reply({ error: outcome.error, message: outcome.message }, outcome.status);
    }
    return reply({ ok: true, ...outcome.data }, 202);
  }

  return undefined;
}
