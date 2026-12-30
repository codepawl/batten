import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LearningEngine, SkillManager, SqliteSessionStore } from "@batten/core";
import { buildTurnSystemPromptAppend, startBattenDaemon } from "./server";

describe("@batten/daemon learning and skill routes", () => {
  test("serves GET/POST learning, AutoDream, promote/archive/rollback, and skill rollback", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-learning-routes-"));
    const dbPath = join(tempDir, "sessions.sqlite");
    const projectDir = join(tempDir, "repo");
    mkdirSync(projectDir, { recursive: true });

    const seedStore = new SqliteSessionStore(dbPath);
    const seedEngine = new LearningEngine(seedStore);
    const candidateResult = seedEngine.recordVerifiedLesson({
      projectKey: projectDir,
      threadId: "seed-t1",
      kind: "episode",
      failureSignature: "sig:vitest-timeout",
      title: "Raise timeout for slow db init",
      content: "Pass timeoutMs=15000 when running cold migration tests.",
      provenance: "verified_run",
      verifyPassed: true,
      tamperedTests: false,
    });
    expect(candidateResult.ok).toBe(true);
    const candidateId = candidateResult.entry!.id;

    // Seed two harmful-feedback duplicate candidates to exercise AutoDream consolidation.
    const dupA = seedEngine.recordVerifiedLesson({
      projectKey: projectDir,
      threadId: "dup-t1",
      kind: "episode",
      failureSignature: "sig:bad-advice",
      title: "Bad advice A",
      content: "Short note",
      provenance: "verified_run",
      verifyPassed: true,
    });
    seedEngine.recordOutcomeFeedback([dupA.entry!.id], false, "regressed 1");
    seedEngine.recordOutcomeFeedback([dupA.entry!.id], false, "regressed 2");
    seedEngine.recordOutcomeFeedback([dupA.entry!.id], false, "regressed 3");
    seedStore.close();

    const skillManager = new SkillManager({ dataDirectory: tempDir });
    const createdSkill = skillManager.apply({
      slug: "check-api",
      scope: "project",
      action: "create",
      projectDirectory: projectDir,
      projectTrusted: true,
      content: "---\nname: check-api\ndescription: Check API health\n---\n\nRun curl /health.\n",
    });
    expect(createdSkill.ok).toBe(true);
    const patchedSkill = skillManager.apply({
      slug: "check-api",
      scope: "project",
      action: "patch",
      projectDirectory: projectDir,
      projectTrusted: true,
      oldText: "Run curl /health.",
      text: "Run curl /health and verify HTTP 200.",
    });
    expect(patchedSkill.ok).toBe(true);
    expect(readFileSync(patchedSkill.filePath!, "utf8")).toContain("verify HTTP 200");

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDir,
      databasePath: dbPath,
      providerDirectories: [join(import.meta.dir, "../../../templates/providers")],
      quotaCollector: async () => [],
    });

    const authHeaders = {
      Authorization: `Bearer ${daemon.token}`,
      Origin: daemon.url,
      "Content-Type": "application/json",
    };

    try {
      // 1. GET /api/learning
      const listRes = await fetch(`${daemon.url}/api/learning`, { headers: authHeaders });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        entries: Array<{ id: string; status: string }>;
        ledger: Array<{ id: string; entryId: string; action: string }>;
      };
      expect(listJson.entries.some((e) => e.id === candidateId && e.status === "candidate")).toBe(true);
      expect(listJson.ledger.length).toBeGreaterThanOrEqual(1);

      // 2. POST /api/learning/:id/promote (and 404 on unknown)
      const missingRes = await fetch(`${daemon.url}/api/learning/lrn-does-not-exist/promote`, {
        method: "POST",
        headers: authHeaders,
      });
      expect(missingRes.status).toBe(404);

      const promoteRes = await fetch(`${daemon.url}/api/learning/${candidateId}/promote`, {
        method: "POST",
        headers: authHeaders,
      });
      expect(promoteRes.status).toBe(200);
      const promotedJson = (await promoteRes.json()) as { entry: { id: string; status: string } };
      expect(promotedJson.entry.status).toBe("active");

      // 3. POST /api/learning/:id/archive
      const archiveRes = await fetch(`${daemon.url}/api/learning/${candidateId}/archive`, {
        method: "POST",
        headers: authHeaders,
      });
      expect(archiveRes.status).toBe(200);
      const archivedJson = (await archiveRes.json()) as { entry: { id: string; status: string } };
      expect(archivedJson.entry.status).toBe("archived");

      // 4. POST /api/learning/rollback/:ledgerId (restore prior active snapshot)
      const afterArchiveList = (await (
        await fetch(`${daemon.url}/api/learning`, { headers: authHeaders })
      ).json()) as { ledger: Array<{ id: string; entryId: string; action: string }> };
      const archiveLedger = afterArchiveList.ledger.find(
        (item) => item.entryId === candidateId && item.action === "archive",
      );
      expect(archiveLedger).toBeDefined();
      const rollbackRes = await fetch(
        `${daemon.url}/api/learning/rollback/${archiveLedger!.id}`,
        { method: "POST", headers: authHeaders },
      );
      expect(rollbackRes.status).toBe(200);
      const rolledBackJson = (await rollbackRes.json()) as { entry: { id: string; status: string } };
      expect(rolledBackJson.entry.status).toBe("active");

      // 5. POST /api/learning/dream
      const dreamRes = await fetch(`${daemon.url}/api/learning/dream`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ projectKey: projectDir }),
      });
      expect(dreamRes.status).toBe(200);
      const dreamJson = (await dreamRes.json()) as {
        mergedCount: number;
        archivedStaleCount: number;
        archivedHarmfulCount: number;
        archivedOverflowCount: number;
        activeRemaining: number;
        ledgerIds: string[];
      };
      expect(dreamJson.archivedHarmfulCount).toBe(1);
      expect(dreamJson.activeRemaining).toBe(1);
      expect(dreamJson.ledgerIds.length).toBeGreaterThanOrEqual(1);

      // 6. GET /api/skills/ledger
      const skillLedgerRes = await fetch(`${daemon.url}/api/skills/ledger`, { headers: authHeaders });
      expect(skillLedgerRes.status).toBe(200);
      const skillLedgerJson = (await skillLedgerRes.json()) as {
        entries: Array<{ slug: string; action: string }>;
      };
      expect(skillLedgerJson.entries.some((e) => e.slug === "check-api" && e.action === "patch")).toBe(
        true,
      );

      // 7. POST /api/skills/:slug/rollback
      const skillRollbackRes = await fetch(`${daemon.url}/api/skills/check-api/rollback`, {
        method: "POST",
        headers: authHeaders,
      });
      expect(skillRollbackRes.status).toBe(200);
      const skillRollbackJson = (await skillRollbackRes.json()) as { ok: boolean; filePath: string };
      expect(skillRollbackJson.ok).toBe(true);
      expect(existsSync(skillRollbackJson.filePath)).toBe(true);
      const restoredContent = readFileSync(skillRollbackJson.filePath, "utf8");
      expect(restoredContent).toContain("Run curl /health.");
      expect(restoredContent).not.toContain("verify HTTP 200");

      // 8. POST /api/skills/manage rejects untrusted project & global without explicit flag
      const untrustedRes = await fetch(`${daemon.url}/api/skills/manage`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          slug: "new-skill",
          scope: "project",
          action: "create",
          projectDirectory: projectDir,
          content: "# New skill",
        }),
      });
      expect(untrustedRes.status).toBe(400);

      // 9. POST /api/learning creates active user rule and PUT /api/learning/:id edits it
      const createRes = await fetch(`${daemon.url}/api/learning`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          projectKey: projectDir,
          kind: "rule",
          title: "Check typecheck",
          content: "Run bun run typecheck before merging.",
        }),
      });
      expect(createRes.status).toBe(200);
      const createdJson = (await createRes.json()) as {
        entry: { id: string; status: string; title: string };
      };
      expect(createdJson.entry.status).toBe("active");
      expect(createdJson.entry.title).toBe("Check typecheck");

      const editRes = await fetch(`${daemon.url}/api/learning/${createdJson.entry.id}`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          title: "Check full typecheck",
          content: "Run bun run typecheck across base, web, and desktop.",
        }),
      });
      expect(editRes.status).toBe(200);
      const editedJson = (await editRes.json()) as { entry: { title: string } };
      expect(editedJson.entry.title).toBe("Check full typecheck");

      const missingEditRes = await fetch(`${daemon.url}/api/learning/lrn-missing`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ title: "Nope" }),
      });
      expect(missingEditRes.status).toBe(404);
    } finally {
      await daemon.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("buildTurnSystemPromptAppend suggests matching playbooks when no slash command is used", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-suggest-append-"));
    const globalSkillsDir = join(tempDir, "global-skills");
    const skillDir = join(globalSkillsDir, "deploy-check");
    mkdirSync(skillDir, { recursive: true });
    const { writeFileSync } = require("node:fs") as typeof import("node:fs");
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: deploy-check\ndescription: Verify live deployment endpoints and health\n---\n\nCheck live URL.\n",
      "utf8",
    );
    try {
      const autoSuggested = buildTurnSystemPromptAppend({
        profileId: "openai-api",
        driver: "native-llm",
        prompt: "run deploy check on live endpoints",
        workingDirectory: tempDir,
        globalSkillsDir,
      });
      expect(autoSuggested).toContain("Suggested playbooks:");
      expect(autoSuggested).toContain("/deploy-check");

      const explicit = buildTurnSystemPromptAppend({
        profileId: "openai-api",
        driver: "native-llm",
        prompt: "/deploy-check verify now",
        workingDirectory: tempDir,
        globalSkillsDir,
      });
      expect(explicit).not.toContain("Suggested playbooks:");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("buildTurnSystemPromptAppend injects frozenMemoryBlock only for non-native drivers", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-frozen-all-drivers-"));
    const frozenBlock = "<frozen-memory>\n## Agent Memory (MEMORY.md)\n- Always use bun test.\n</frozen-memory>";
    try {
      const acpAppend = buildTurnSystemPromptAppend({
        profileId: "claude-acp",
        driver: "acp",
        prompt: "fix failing tests",
        workingDirectory: tempDir,
        frozenMemoryBlock: frozenBlock,
      });
      expect(acpAppend).toContain("Always use bun test.");

      const codexAppend = buildTurnSystemPromptAppend({
        profileId: "codex",
        driver: "codex-rpc",
        prompt: "fix failing tests",
        workingDirectory: tempDir,
        frozenMemoryBlock: frozenBlock,
      });
      expect(codexAppend).toContain("Always use bun test.");

      const nativeAppend = buildTurnSystemPromptAppend({
        profileId: "openai-api",
        driver: "native-llm",
        prompt: "fix failing tests",
        workingDirectory: tempDir,
        frozenMemoryBlock: frozenBlock,
      });
      expect(nativeAppend).not.toContain("Always use bun test.");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("POST /api/learning/:id/feedback updates helpful and harmful counters", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-feedback-route-"));
    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDir,
      databasePath: join(tempDir, "sessions.sqlite"),
      providerDirectories: [join(tempDir, "providers")],
    });
    const authHeaders = {
      Authorization: `Bearer ${daemon.token}`,
      "Content-Type": "application/json",
    };
    try {
      const createRes = await fetch(`${daemon.url}/api/learning`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          kind: "rule",
          title: "Prefer strict types",
          content: "Avoid any casts across protocol boundaries.",
        }),
      });
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as {
        entry: { id: string; helpfulCount: number; harmfulCount: number };
      };
      const startHelpful = created.entry.helpfulCount;
      const startHarmful = created.entry.harmfulCount;

      const helpfulRes = await fetch(`${daemon.url}/api/learning/${created.entry.id}/feedback`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ helpful: true }),
      });
      expect(helpfulRes.status).toBe(200);
      const helpfulJson = (await helpfulRes.json()) as {
        entry: { helpfulCount: number; harmfulCount: number };
      };
      expect(helpfulJson.entry.helpfulCount).toBe(startHelpful + 1);

      const wrongRes = await fetch(`${daemon.url}/api/learning/${created.entry.id}/feedback`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ helpful: false }),
      });
      expect(wrongRes.status).toBe(200);
      const wrongJson = (await wrongRes.json()) as {
        entry: { helpfulCount: number; harmfulCount: number };
      };
      expect(wrongJson.entry.harmfulCount).toBe(startHarmful + 1);

      const missingRes = await fetch(`${daemon.url}/api/learning/lrn-missing/feedback`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ helpful: true }),
      });
      expect(missingRes.status).toBe(404);
    } finally {
      await daemon.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("buildTurnSystemPromptAppend includes decision tracking hint by default and honors opt-out", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-decisions-hint-"));
    try {
      const enabled = buildTurnSystemPromptAppend({
        profileId: "openai-api",
        driver: "native-llm",
        prompt: "update settings layout",
        workingDirectory: tempDir,
      });
      expect(enabled).toContain("<batten-decisions>");

      const disabled = buildTurnSystemPromptAppend({
        profileId: "openai-api",
        driver: "native-llm",
        prompt: "update settings layout",
        workingDirectory: tempDir,
        trackDesignDecisions: false,
      });
      expect(disabled).not.toContain("<batten-decisions>");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
