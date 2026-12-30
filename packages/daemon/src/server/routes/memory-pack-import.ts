import { resolve } from "node:path";
import {
  analyzeLearningHealth,
  applyImportSelections,
  applyMemoryPackImport,
  exportMemoryPack,
  inspectProjectHooks,
  previewMemoryPackImport,
  scanEcosystemBrain,
  type ApplyCandidateSelection,
  type BattenMemoryPack,
} from "@batten/core";
import { z } from "zod";
import { parseJsonBody } from "../http-utils";
import type { DaemonContext, RouteRequestContext } from "../types";

const ImportScanBodySchema = z.object({
  workingDirectory: z.string().optional(),
  includeGlobal: z.boolean().optional(),
  includeStack: z.boolean().optional(),
});

const ImportApplyBodySchema = z.object({
  workingDirectory: z.string().optional(),
  items: z
    .array(
      z.object({
        candidateId: z.string().min(1),
        target: z.enum(["learning", "memory", "user", "skill"]),
        title: z.string().max(180).optional(),
        content: z.string().max(65_536).optional(),
        slug: z.string().max(64).optional(),
      }),
    )
    .max(250),
});

const RollbackBatchBodySchema = z.object({
  ledgerIds: z.array(z.string().min(1)).max(200),
});

const PackExportBodySchema = z.object({
  projectKey: z.string().optional(),
  includeArchived: z.boolean().optional(),
});

const PackImportBodySchema = z.object({
  pack: z.unknown(),
  mode: z.enum(["preview", "apply"]).default("preview"),
  workingDirectory: z.string().optional(),
  overwriteConflicts: z.boolean().optional(),
});

export async function handleMemoryPackImportRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { config, state, services } = ctx;
  const { request, requestUrl, pathname, reply } = req;

  if (pathname === "/api/learning/health" && request.method === "GET") {
    const cwdParam = requestUrl.searchParams.get("cwd")?.trim() || undefined;
    const resolvedCwd = cwdParam ? resolve(cwdParam) : undefined;
    const memoryState = services.memoryStore.getState();
    const entries = services.learningEngine.listEntries({ limit: 500 });
    const report = analyzeLearningHealth({
      entries,
      memoryText: memoryState.memoryText,
      workingDirectory: resolvedCwd,
    });
    return reply(report);
  }

  if (pathname === "/api/learning/rollback-batch" && request.method === "POST") {
    const parsedBody = await parseJsonBody(request, RollbackBatchBodySchema);
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const entries = services.learningEngine.rollbackLedgerBatch(parsedBody.data.ledgerIds);
    return reply({ entries, rolledBackCount: entries.length });
  }

  if (pathname === "/api/memory/import/scan" && request.method === "POST") {
    const parsedBody = await parseJsonBody(request, ImportScanBodySchema.optional());
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const body = parsedBody.data ?? {};
    const resolvedCwd = body.workingDirectory?.trim()
      ? resolve(body.workingDirectory.trim())
      : undefined;
    const result = scanEcosystemBrain({
      projectDir: resolvedCwd,
      includeProject: Boolean(resolvedCwd),
      includeGlobal: body.includeGlobal ?? true,
      includeStack: body.includeStack ?? Boolean(resolvedCwd),
    });
    return reply(result);
  }

  if (pathname === "/api/memory/import/apply" && request.method === "POST") {
    const parsedBody = await parseJsonBody(request, ImportApplyBodySchema);
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const resolvedCwd = parsedBody.data.workingDirectory?.trim()
      ? resolve(parsedBody.data.workingDirectory.trim())
      : undefined;
    const scanResult = scanEcosystemBrain({
      projectDir: resolvedCwd,
      includeProject: Boolean(resolvedCwd),
      includeGlobal: true,
      includeStack: Boolean(resolvedCwd),
    });
    const projectTrusted = resolvedCwd
      ? inspectProjectHooks(resolvedCwd, { dataDirectory: config.dataDirectory }).projectTrusted
      : false;
    const selections: ApplyCandidateSelection[] = parsedBody.data.items.map((item) => ({
      candidateId: item.candidateId,
      target: item.target,
      title: item.title,
      content: item.content,
      slug: item.slug,
    }));
    const applyResult = applyImportSelections({
      candidates: scanResult.candidates,
      selections,
      projectKey: resolvedCwd ?? "global",
      threadId: "brain-importer",
      projectDirectory: resolvedCwd,
      projectTrusted,
      allowGlobalSkillWrite: false,
      frozenMemoryStore: services.memoryStore,
      learningEngine: services.learningEngine,
      skillManager: services.skillManager,
    });
    if (applyResult.counts.applied > 0) {
      state.frozenMemorySnapshots.clear();
    }
    return reply(applyResult);
  }

  if (pathname === "/api/memory/pack/export" && request.method === "POST") {
    const parsedBody = await parseJsonBody(request, PackExportBodySchema.optional());
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const body = parsedBody.data ?? {};
    const memoryState = services.memoryStore.getState();
    const entries = services.learningEngine.listEntries({
      projectKey: body.projectKey?.trim() ? resolve(body.projectKey.trim()) : undefined,
      limit: 500,
    });
    const skillsLedger = services.skillManager.listLedger(200);
    const latestSkillBySlug = new Map<string, (typeof skillsLedger)[number]>();
    for (const item of skillsLedger) {
      const existing = latestSkillBySlug.get(item.slug);
      if (!existing || item.createdAt > existing.createdAt) {
        latestSkillBySlug.set(item.slug, item);
      }
    }
    const pack = exportMemoryPack({
      projectKey: body.projectKey?.trim() ? resolve(body.projectKey.trim()) : undefined,
      memoryText: memoryState.memoryText,
      userText: memoryState.userText,
      entries,
      skills: Array.from(latestSkillBySlug.values()).map((s) => ({
        slug: s.slug,
        scope: s.scope,
        content: s.nextContent,
      })),
      includeArchived: body.includeArchived ?? false,
    });
    return reply({ pack, redactedCount: pack.redactedCount });
  }

  if (pathname === "/api/memory/pack/import" && request.method === "POST") {
    const parsedBody = await parseJsonBody(request, PackImportBodySchema);
    if (!parsedBody.ok) {
      return reply({ error: parsedBody.error }, 400);
    }
    const resolvedCwd = parsedBody.data.workingDirectory?.trim()
      ? resolve(parsedBody.data.workingDirectory.trim())
      : undefined;
    const memoryState = services.memoryStore.getState();
    const existingEntries = services.learningEngine.listEntries({ limit: 500 });
    const existingSkillsLedger = services.skillManager.listLedger(200);
    const latestSkillBySlug = new Map<string, (typeof existingSkillsLedger)[number]>();
    for (const item of existingSkillsLedger) {
      const existing = latestSkillBySlug.get(item.slug);
      if (!existing || item.createdAt > existing.createdAt) {
        latestSkillBySlug.set(item.slug, item);
      }
    }
    const pack = parsedBody.data.pack as BattenMemoryPack;
    const existingSkills = Array.from(latestSkillBySlug.values()).map((s) => ({
      slug: s.slug,
      scope: s.scope,
      content: s.nextContent,
    }));

    if (parsedBody.data.mode === "preview") {
      const preview = previewMemoryPackImport({
        pack,
        currentMemoryText: memoryState.memoryText,
        currentUserText: memoryState.userText,
        existingEntries,
        existingSkills,
      });
      return reply(preview, preview.ok ? 200 : 400);
    }

    const projectTrusted = resolvedCwd
      ? inspectProjectHooks(resolvedCwd, { dataDirectory: config.dataDirectory }).projectTrusted
      : false;
    const projectKey = resolvedCwd ?? "global";
    const applied = applyMemoryPackImport({
      pack,
      conflictPolicy: parsedBody.data.overwriteConflicts ? "overwrite" : "skip",
      currentMemoryText: memoryState.memoryText,
      currentUserText: memoryState.userText,
      existingEntries,
      existingSkills,
      onApplyMemory: (text) => {
        const res = services.memoryStore.replaceAll("memory", text);
        return { ok: res.ok, message: res.message };
      },
      onApplyUser: (text) => {
        const res = services.memoryStore.replaceAll("user", text);
        return { ok: res.ok, message: res.message };
      },
      onApplyEntry: (entryInput) => {
        const res = services.learningEngine.recordVerifiedLesson({
          projectKey: entryInput.projectKey || projectKey,
          threadId: "memory-pack-import",
          kind: entryInput.kind,
          title: entryInput.title,
          content: entryInput.content,
          failureSignature: entryInput.failureSignature,
          provenance: "user",
          verifyPassed: true,
          tamperedTests: false,
        });
        return { ok: res.ok, reason: res.reason };
      },
      onApplySkill: (skillInput) => {
        const res = services.skillManager.apply({
          slug: skillInput.slug,
          scope: skillInput.scope,
          action: "create",
          projectDirectory: resolvedCwd,
          projectTrusted,
          allowGlobalWrite: false,
          content: skillInput.content,
        });
        return { ok: res.ok, reason: res.reason };
      },
    });
    if (applied.ok) {
      state.frozenMemorySnapshots.clear();
    }
    return reply(applied, applied.ok ? 200 : 400);
  }

  return undefined;
}
