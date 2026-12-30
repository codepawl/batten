import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deleteUserProviderProfile,
  inspectProviderStatus,
  loadProviderCatalog,
  loadProviderProfiles,
  saveUserProviderProfile,
  SqliteSessionStore,
} from "./index";

describe("SqliteSessionStore", () => {
  test("applies strict WAL, busy_timeout, and memory PRAGMAs", () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-store-"));
    const databasePath = join(tempDirectory, "sessions.sqlite");
    const store = new SqliteSessionStore(databasePath);

    try {
      expect(String(store.getPragmaValue("journal_mode")).toLowerCase()).toBe("wal");
      expect(Number(store.getPragmaValue("synchronous"))).toBe(1);
      expect(Number(store.getPragmaValue("temp_store"))).toBe(2);
      expect(Number(store.getPragmaValue("cache_size"))).toBe(-8000);
      expect(Number(store.getPragmaValue("mmap_size"))).toBe(67108864);
      expect(Number(store.getPragmaValue("busy_timeout"))).toBe(5000);
      expect(Number(store.getPragmaValue("foreign_keys"))).toBe(1);
      store.checkpoint();
    } finally {
      store.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("round-trips compressed payloads over 4096 bytes with zstd", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      const thread = store.createThread({
        title: "Compression test",
        workingDirectory: "C:/repo",
      });
      const smallNode = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        kind: "user_message",
        payload: { text: "short prompt" },
      });
      const largeContent = "batten-zstd-payload-".repeat(400);
      const largeNode = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        kind: "assistant_message",
        payload: { text: largeContent },
      });

      expect(store.getNodePayloadCodec(smallNode.id)).toBe("json");
      expect(store.getNodePayloadCodec(largeNode.id)).toBe("zstd");
      expect(store.getNode(largeNode.id)?.payload["text"]).toBe(largeContent);
    } finally {
      store.close();
    }
  });

  test("supports DAG fork, branch switch, title update, delete with FTS cleanup, and rich markdown export", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      const thread = store.createThread({
        title: "Forking workflow",
        workingDirectory: "C:/workspace/batten",
      });
      const rootNode = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        kind: "user_message",
        profileId: "codex-personal",
        model: "gpt-6.3-astra",
        payload: { text: "Design the SQLite storage layer with zstd" },
      });
      const secondNode = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        kind: "assistant_message",
        profileId: "codex-personal",
        model: "gpt-6.3-astra",
        payload: { text: "Created WAL schema and FTS5 index" },
      });

      const forkedBranch = store.forkBranch({
        threadId: thread.id,
        fromNodeId: rootNode.id,
        label: "agy-alternative",
      });
      store.appendNode({
        threadId: thread.id,
        branchId: forkedBranch.id,
        kind: "tool_call",
        payload: { toolName: "read_file", arguments: { Path: "README.md" } },
      });
      store.appendNode({
        threadId: thread.id,
        branchId: forkedBranch.id,
        kind: "tool_result",
        payload: { status: "ok", exitCode: 0, summary: "README.md" },
      });
      store.appendNode({
        threadId: thread.id,
        branchId: forkedBranch.id,
        kind: "file_diff",
        payload: { filePath: "README.md", patch: "+hello" },
      });
      store.appendNode({
        threadId: thread.id,
        branchId: forkedBranch.id,
        kind: "approval",
        payload: { action: "allow_once", decidedBy: "user" },
      });
      const forkedReply = store.appendNode({
        threadId: thread.id,
        branchId: forkedBranch.id,
        kind: "assistant_message",
        profileId: "agy-main",
        model: "gemini-helium",
        payload: {
          text: "Alternative fork using recursive CTE lineage",
          reasoning: "Checked SQLite page size constraints",
          usage: { inputTokens: 120, outputTokens: 30, cachedTokens: 60 },
        },
      });

      const mainBranchId = store
        .listBranches(thread.id)
        .find((branch) => branch.label === "main")?.id;
      expect(mainBranchId).toBeDefined();

      const updated = store.updateThreadTitle(thread.id, "Renamed workflow");
      expect(updated?.title).toBe("Renamed workflow");

      const pinned = store.updateThreadMetadata(thread.id, { pinned: true });
      expect(pinned?.pinned).toBe(true);
      expect(pinned?.archived).toBe(false);

      const secondThread = store.createThread({
        title: "Newer unpinned",
        workingDirectory: "C:/workspace/batten",
      });
      const listed = store.listThreads();
      expect(listed[0]?.id).toBe(thread.id);
      expect(listed[1]?.id).toBe(secondThread.id);
      const archived = store.updateThreadMetadata(secondThread.id, { archived: true });
      expect(archived?.archived).toBe(true);

      const switched = store.switchBranch(thread.id, mainBranchId as string);
      expect(switched.activeBranchId).toBe(mainBranchId as string);

      const mainPath = store.getBranchNodes(thread.id, mainBranchId);
      const forkPath = store.getBranchNodes(thread.id, forkedBranch.id);

      expect(mainPath.map((node) => node.id)).toEqual([rootNode.id, secondNode.id]);
      expect(forkPath).toHaveLength(6);

      const searchHits = store.searchText("recursive lineage");
      expect(searchHits).toHaveLength(1);
      expect(searchHits[0]?.nodeId).toBe(forkedReply.id);

      const jsonlLines = store.exportJsonl(thread.id, forkedBranch.id).split("\n");
      expect(jsonlLines).toHaveLength(6);
      expect(JSON.parse(jsonlLines[5] ?? "{}").id).toBe(forkedReply.id);

      const markdown = store.exportMarkdown(thread.id, forkedBranch.id);
      expect(markdown).toContain("# Renamed workflow");
      expect(markdown).toContain("Tool: `read_file`");
      expect(markdown).toContain("Status: `ok` (exit 0) README.md");
      expect(markdown).toContain("```diff");
      expect(markdown).toContain("Decision: `allow_once` by `user`");
      expect(markdown).toContain("<details><summary>Thinking</summary>");
      expect(markdown).toContain("_Tokens: 120in/30out (60 cached)_");

      expect(store.deleteThread(thread.id)).toBe(true);
      expect(store.getThread(thread.id)).toBeNull();
      expect(store.searchText("recursive lineage")).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  test("summarizeUsage aggregates multi-provider tokens, cached variants, window filtering, and recent order", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      const firstThread = store.createThread({
        title: "First usage thread",
        workingDirectory: "C:/workspace/batten",
      });
      const secondThread = store.createThread({
        title: "Second usage thread",
        workingDirectory: "C:/workspace/batten",
      });
      store.appendNode({
        threadId: firstThread.id,
        branchId: firstThread.activeBranchId,
        kind: "assistant_message",
        profileId: "agy-main",
        model: "gemini-helium",
        payload: {
          text: "First reply",
          durationMs: 1200,
          usage: { inputTokens: 1000, outputTokens: 200, cachedTokens: 400 },
        },
      });
      store.appendNode({
        threadId: secondThread.id,
        branchId: secondThread.activeBranchId,
        kind: "assistant_message",
        profileId: "codex-personal",
        model: "gpt-6.3-astra",
        payload: {
          text: "Second reply",
          durationMs: 800,
          usage: { inputTokens: 500, outputTokens: 100, cachedReadTokens: 150 },
        },
      });
      store.appendNode({
        threadId: firstThread.id,
        branchId: firstThread.activeBranchId,
        kind: "assistant_message",
        profileId: "agy-main",
        model: "gemini-helium",
        payload: {
          text: "Third reply",
          durationMs: 1600,
          usage: { inputTokens: 300, outputTokens: 50 },
        },
      });

      const allSummary = store.summarizeUsage({ recentLimit: 10 });
      expect(allSummary.totals).toEqual({
        turns: 3,
        inputTokens: 1800,
        outputTokens: 350,
        cachedTokens: 550,
        totalTokens: 2150,
        threadsCount: 2,
        estimatedCostUsd: 0,
        cacheSavingsUsd: 0,
        pricedTurns: 0,
        unpricedTurns: 3,
      });
      expect(allSummary.byProvider).toHaveLength(2);
      expect(allSummary.byProvider[0]).toMatchObject({
        profileId: "agy-main",
        turns: 2,
        inputTokens: 1300,
        outputTokens: 250,
        cachedTokens: 400,
        totalTokens: 1550,
        avgDurationMs: 1400,
      });
      expect(allSummary.byProvider[1]).toMatchObject({
        profileId: "codex-personal",
        turns: 1,
        inputTokens: 500,
        outputTokens: 100,
        cachedTokens: 150,
        totalTokens: 600,
        avgDurationMs: 800,
      });
      expect(allSummary.recent).toHaveLength(3);
      expect(allSummary.recent[0]?.model).toBe("gemini-helium");
      expect(allSummary.recent[0]?.totalTokens).toBe(350);

      // Verify priced model cost estimation and cache savings.
      store.appendNode({
        threadId: firstThread.id,
        branchId: firstThread.activeBranchId,
        kind: "assistant_message",
        profileId: "openmath-os",
        model: "deepseek/deepseek-v4.1-flash",
        payload: {
          text: "Priced reply",
          durationMs: 500,
          usage: { inputTokens: 1_000_000, outputTokens: 500_000, cachedTokens: 600_000 },
        },
      });
      const pricedSummary = store.summarizeUsage({ recentLimit: 10 });
      expect(pricedSummary.totals.pricedTurns).toBe(1);
      expect(pricedSummary.totals.unpricedTurns).toBe(3);
      expect(pricedSummary.totals.estimatedCostUsd).toBeCloseTo(0.7, 6);
      expect(pricedSummary.totals.cacheSavingsUsd).toBeCloseTo(0.12, 6);
      const pricedProvider = pricedSummary.byProvider.find((entry) => entry.profileId === "openmath-os");
      expect(pricedProvider?.estimatedCostUsd).toBeCloseTo(0.7, 6);
      const firstThreadTop = pricedSummary.topThreads.find((entry) => entry.threadId === firstThread.id);
      expect(firstThreadTop?.estimatedCostUsd).toBeCloseTo(0.7, 6);

      const futureSummary = store.summarizeUsage({
        sinceIso: new Date(Date.now() + 60_000).toISOString(),
      });
      expect(futureSummary.totals.turns).toBe(0);
      expect(futureSummary.byProvider).toHaveLength(0);
      expect(futureSummary.recent).toHaveLength(0);

      const hourlySummary = store.summarizeUsage({
        bucketGranularity: "hour",
        bucketCount: 24,
      });
      expect(hourlySummary.series).toHaveLength(24);
      const latestHourly = hourlySummary.series[hourlySummary.series.length - 1]!;
      expect(latestHourly.turns).toBe(4);
      expect(latestHourly.totalTokens).toBe(1_502_150);
      expect(latestHourly.avgDurationMs).toBe(1025);
      expect(hourlySummary.series[0]?.turns).toBe(0);

      const dailySummary = store.summarizeUsage({
        bucketGranularity: "day",
        bucketCount: 7,
      });
      expect(dailySummary.series).toHaveLength(7);
      const latestDaily = dailySummary.series[dailySummary.series.length - 1]!;
      expect(latestDaily.turns).toBe(4);
      expect(latestDaily.byProvider["agy-main"]?.tokens).toBe(1550);
      expect(latestDaily.byProvider["codex-personal"]?.tokens).toBe(600);
      expect(latestDaily.byModel["gemini-helium"]?.turns).toBe(2);
      expect(dailySummary.topThreads).toHaveLength(2);
      expect(dailySummary.topThreads[0]?.title).toBe("First usage thread");
      expect(dailySummary.topThreads[0]?.totalTokens).toBe(1_501_550);

      store.appendNode({
        threadId: firstThread.id,
        branchId: firstThread.activeBranchId,
        kind: "tool_call",
        profileId: "agy-main",
        model: "gemini-helium",
        payload: { toolName: "read_file", target: "README.md" },
      });
      store.appendNode({
        threadId: firstThread.id,
        branchId: firstThread.activeBranchId,
        kind: "tool_call",
        profileId: "agy-main",
        model: "gemini-helium",
        payload: { toolName: "read_file", target: "package.json" },
      });
      store.appendNode({
        threadId: secondThread.id,
        branchId: secondThread.activeBranchId,
        kind: "tool_call",
        profileId: "codex-personal",
        model: "gpt-6.3-astra",
        payload: { toolName: "run_command", target: "bun test" },
      });
      const withTools = store.summarizeUsage({
        bucketGranularity: "day",
        bucketCount: 7,
      });
      expect(withTools.toolActivity.totalCalls).toBe(3);
      expect(withTools.toolActivity.topTools[0]).toEqual({ name: "read_file", calls: 2 });
      expect(withTools.toolActivity.series[6]?.byTool["read_file"]).toBe(2);
      expect(withTools.toolActivity.series[6]?.byTool["run_command"]).toBe(1);
    } finally {
      store.close();
    }
  });

  test("listRecentUserPrompts prioritizes thread then project then global and filters slash/undone/prefix", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      const threadA = store.createThread({ title: "A", workingDirectory: "/repo-a" });
      const threadB = store.createThread({ title: "B", workingDirectory: "/repo-a" });
      const threadC = store.createThread({ title: "C", workingDirectory: "/repo-b" });

      store.appendNode({
        threadId: threadC.id,
        branchId: threadC.activeBranchId,
        kind: "user_message",
        searchText: "run full test suite globally",
        payload: { text: "run full test suite globally" },
      });
      store.appendNode({
        threadId: threadB.id,
        branchId: threadB.activeBranchId,
        kind: "user_message",
        searchText: "run unit tests in repo A",
        payload: { text: "run unit tests in repo A" },
      });
      store.appendNode({
        threadId: threadA.id,
        branchId: threadA.activeBranchId,
        kind: "user_message",
        searchText: "run quick smoke check",
        payload: { text: "run quick smoke check" },
      });
      store.appendNode({
        threadId: threadA.id,
        branchId: threadA.activeBranchId,
        kind: "user_message",
        searchText: "/compact",
        payload: { text: "/compact" },
      });

      store.createTurnCheckpoint({
        threadId: threadA.id,
        branchId: threadA.activeBranchId,
        turnId: "turn-undo",
        userNodeId: store.appendNode({
          threadId: threadA.id,
          branchId: threadA.activeBranchId,
          kind: "user_message",
          searchText: "run undone prompt",
          payload: { text: "run undone prompt" },
        }).id,
        preSnapshotRef: null,
        promptText: "run undone prompt",
      });
      store.undoLatestTurnCheckpoint(threadA.id, threadA.activeBranchId);

      const prefixed = store.listRecentUserPrompts({
        threadId: threadA.id,
        workingDirectory: "/repo-a",
        prefix: "run ",
        limit: 5,
      });
      expect(prefixed).toEqual([
        "run quick smoke check",
        "run unit tests in repo A",
        "run full test suite globally",
      ]);

      const exactSkipped = store.listRecentUserPrompts({
        threadId: threadA.id,
        workingDirectory: "/repo-a",
        prefix: "run quick smoke check",
        limit: 5,
      });
      expect(exactSkipped).toEqual([]);
    } finally {
      store.close();
    }
  });
});

describe("loadProviderProfiles and catalog", () => {
  test("loads all 9 starter TOML templates and inspects env readiness without leaking secrets", () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-providers-"));
    try {
      const templatesDirectory = join(import.meta.dir, "../../../templates/providers");
      writeFileSync(join(tempDirectory, "broken.toml"), 'id = "broken"\ndriver = "acp"\n');

      const result = loadProviderProfiles([templatesDirectory, tempDirectory]);
      expect(result.profiles.length).toBe(9);
      expect(result.profiles.map((profile) => profile.id).sort()).toEqual([
        "agy-main",
        "anthropic-api",
        "claude-cli",
        "codex-personal",
        "local-llamacpp",
        "local-ollama",
        "local-swage",
        "openai-api",
        "openmath-os",
      ]);
      expect(result.errors).toHaveLength(1);

      const catalog = loadProviderCatalog(templatesDirectory, tempDirectory);
      expect(catalog.templates).toHaveLength(9);
      const openaiStatus = catalog.statuses.find(
        (entry) => entry.profile.id === "openai-api",
      );
      if (process.env["OPENAI_API_KEY"]?.trim()) {
        expect(openaiStatus?.ready).toBe(true);
      } else {
        expect(openaiStatus).toBeUndefined();
      }

      const syntheticStatus = inspectProviderStatus(
        {
          id: "custom-api",
          label: "Custom API",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: "http://127.0.0.1:9999/v1",
          apiKeyEnv: "BATTEN_NONEXISTENT_TEST_KEY_99",
          envKeys: [],
          defaultModel: "m1",
          models: [],
          supportedEfforts: [],
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: false,
            hooks: false,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: true,
          },
        },
        "user",
      );
      expect(syntheticStatus.missingEnvKey).toBe("BATTEN_NONEXISTENT_TEST_KEY_99");
      expect(syntheticStatus.ready).toBe(false);
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("round-trips saveUserProviderProfile, deletes safely, and rejects traversal ids", () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-provider-crud-"));
    try {
      const saved = saveUserProviderProfile(tempDirectory, {
        id: "my-local-qwen",
        label: "My Local Qwen",
        driver: "native-llm",
        apiFormat: "openai",
        baseUrl: "http://127.0.0.1:11434/v1",
        envKeys: [],
        defaultModel: "qwen3-coder",
        models: ["qwen3-coder"],
        supportedEfforts: ["low", "high"],
        defaultEffort: "low",
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: false,
          reasoningEffort: true,
          resume: true,
        },
      });
      expect(saved.profile.id).toBe("my-local-qwen");

      const loaded = loadProviderProfiles([tempDirectory]);
      expect(loaded.errors).toHaveLength(0);
      expect(loaded.profiles).toHaveLength(1);
      expect(loaded.profiles[0]?.defaultEffort).toBe("low");
      expect(loaded.profiles[0]?.models).toEqual(["qwen3-coder"]);

      expect(() => deleteUserProviderProfile(tempDirectory, "../escape")).toThrow();
      expect(deleteUserProviderProfile(tempDirectory, "my-local-qwen")).toBe(true);
      expect(deleteUserProviderProfile(tempDirectory, "my-local-qwen")).toBe(false);
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("truncates branch after node, persists project configs, and enforces default-FAIL tasks", () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-v5-store-"));
    const dbPath = join(tempDirectory, "sessions.sqlite");
    const store = new SqliteSessionStore(dbPath);
    try {
      const created = store.createThread({
        title: "Retry and tasks",
        workingDirectory: tempDirectory,
      });
      const userNode = store.appendNode({
        threadId: created.id,
        branchId: created.activeBranchId,
        kind: "user_message",
        payload: { text: "testing" },
      });
      store.appendNode({
        threadId: created.id,
        branchId: created.activeBranchId,
        kind: "assistant_message",
        payload: { status: "error", text: "HTTP 404" },
      });
      const truncated = store.truncateBranchAfterNode(
        created.id,
        created.activeBranchId,
        userNode.id,
      );
      expect(truncated.removedCount).toBe(1);
      expect(truncated.nodes).toHaveLength(1);
      expect(truncated.nodes[0]?.id).toBe(userNode.id);

      const savedConfig = store.upsertProjectConfig(tempDirectory, {
        displayName: "My Workspace",
        additionalDirectories: ["/extra/one", "/extra/two", "/extra/one"],
        instructions: "Always run bun test",
        readRepoAgentsMd: true,
        defaultMode: "auto",
      });
      expect(savedConfig.displayName).toBe("My Workspace");
      expect(savedConfig.additionalDirectories).toEqual(["/extra/one", "/extra/two"]);
      expect(savedConfig.readRepoAgentsMd).toBe(true);
      const reloadedConfig = store.getProjectConfig(tempDirectory);
      expect(reloadedConfig?.instructions).toBe("Always run bun test");
      expect(reloadedConfig?.displayName).toBe("My Workspace");
      expect(reloadedConfig?.additionalDirectories).toEqual(["/extra/one", "/extra/two"]);
      expect(store.listProjectConfigs()).toHaveLength(1);

      const task = store.createThreadTask({
        threadId: created.id,
        title: "Pass typecheck",
        verifyCommand: "bun run typecheck",
      });
      expect(task.status).toBe("pending");
      expect(() =>
        store.updateThreadTask(created.id, task.id, { status: "passed" }),
      ).toThrow();
      const passed = store.updateThreadTask(created.id, task.id, {
        status: "passed",
        lastEvidence: "exit 0 (0 errors)",
      });
      expect(passed?.status).toBe("passed");
      expect(store.deleteThreadTask(created.id, task.id)).toBe(true);
      expect(store.listThreadTasks(created.id)).toHaveLength(0);

      // replaceThreadTasks preserves order, defaults evidence on passed, and replaces prior rows
      const firstBatch = store.replaceThreadTasks(created.id, [
        { title: "Step 1", status: "passed" },
        { title: "Step 2", status: "in_progress", evidence: "Running checks" },
        { title: "Step 3", status: "pending" },
        { title: "   ", status: "pending" },
      ]);
      expect(firstBatch).toHaveLength(3);
      expect(firstBatch.map((entry) => entry.title)).toEqual(["Step 1", "Step 2", "Step 3"]);
      expect(firstBatch[0]?.lastEvidence).toBe("Completed");
      expect(firstBatch[1]?.lastEvidence).toBe("Running checks");
      expect(store.listThreadTasks(created.id).map((entry) => entry.title)).toEqual([
        "Step 1",
        "Step 2",
        "Step 3",
      ]);

      const secondBatch = store.replaceThreadTasks(created.id, [
        { title: "Fresh step", status: "pending" },
      ]);
      expect(secondBatch).toHaveLength(1);
      expect(store.listThreadTasks(created.id).map((entry) => entry.title)).toEqual(["Fresh step"]);
    } finally {
      store.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("reconciles orphaned turns idempotently and repairs dangling tool calls", () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-reconcile-test-"));
    const store = new SqliteSessionStore(join(tempDirectory, "sessions.db"));
    try {
      const completedThread = store.createThread({
        title: "Completed",
        workingDirectory: tempDirectory,
      });
      store.appendNode({
        threadId: completedThread.id,
        branchId: completedThread.activeBranchId,
        kind: "user_message",
        payload: { text: "hello" },
      });
      store.appendNode({
        threadId: completedThread.id,
        branchId: completedThread.activeBranchId,
        kind: "assistant_message",
        payload: { text: "hi there", status: "completed" },
      });

      const orphanThread = store.createThread({
        title: "Orphan",
        workingDirectory: tempDirectory,
      });
      store.appendNode({
        threadId: orphanThread.id,
        branchId: orphanThread.activeBranchId,
        kind: "user_message",
        payload: { text: "run tests" },
      });
      store.appendNode({
        threadId: orphanThread.id,
        branchId: orphanThread.activeBranchId,
        kind: "tool_call",
        payload: { callId: "call-1", toolName: "shell", arguments: { command: "ls" } },
      });
      store.appendNode({
        threadId: orphanThread.id,
        branchId: orphanThread.activeBranchId,
        kind: "tool_result",
        payload: { callId: "call-1", toolName: "shell", status: "ok", summary: "ok" },
      });
      store.appendNode({
        threadId: orphanThread.id,
        branchId: orphanThread.activeBranchId,
        kind: "tool_call",
        payload: { callId: "call-dangling", toolName: "shell", arguments: { command: "bun test" } },
      });

      expect(store.reconcileInterruptedTurns("daemon_restarted")).toBe(1);
      expect(store.reconcileInterruptedTurns("daemon_restarted")).toBe(0);

      const completedNodes = store.getBranchNodes(completedThread.id);
      expect(completedNodes).toHaveLength(2);

      const orphanNodes = store.getBranchNodes(orphanThread.id);
      const syntheticResult = orphanNodes.find(
        (node) => node.kind === "tool_result" && node.payload["callId"] === "call-dangling",
      );
      expect(syntheticResult).toBeDefined();
      expect(syntheticResult?.payload["status"]).toBe("error");
      expect(syntheticResult?.payload["isError"]).toBe(true);

      const interruptedNote = orphanNodes[orphanNodes.length - 1];
      expect(interruptedNote?.kind).toBe("system_note");
      expect(interruptedNote?.payload["subtype"]).toBe("turn_interrupted");
      expect(interruptedNote?.payload["reason"]).toBe("daemon_restarted");
      expect(interruptedNote?.payload["repairedToolCalls"]).toBe(1);
    } finally {
      store.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("compactStorage checkpoints WAL and vacuums database size", () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-compact-test-"));
    const dbPath = join(tempDirectory, "sessions.sqlite");
    const store = new SqliteSessionStore(dbPath);
    try {
      const created = store.createThread({
        title: "Compact target",
        workingDirectory: tempDirectory,
      });
      const bigText = "compact-test-payload-".repeat(600);
      for (let i = 0; i < 8; i += 1) {
        store.appendNode({
          threadId: created.id,
          branchId: created.activeBranchId,
          kind: "assistant_message",
          payload: { text: `${i}:${bigText}` },
        });
      }
      store.deleteThread(created.id);
      const result = store.compactStorage();
      expect(result.beforeBytes).toBeGreaterThan(0);
      expect(result.afterBytes).toBeGreaterThan(0);
      expect(result.afterBytes).toBeLessThanOrEqual(result.beforeBytes);
    } finally {
      store.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("persists per-thread model selection, rotates previous model, and preserves updatedAt", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      const created = store.createThread({
        title: "Model memory thread",
        workingDirectory: "/tmp/model-memory",
        lastProfileId: "antigravity",
        lastModel: "gemini-helium",
        lastEffort: "medium",
      });
      expect(created.lastProfileId).toBe("antigravity");
      expect(created.lastModel).toBe("gemini-helium");
      expect(created.lastEffort).toBe("medium");
      expect(created.previousProfileId).toBeNull();
      expect(created.previousModel).toBeNull();
      expect(created.previousEffort).toBeNull();

      // Changing only effort does not rotate previous* and does not bump updatedAt.
      const effortOnly = store.updateThreadMetadata(created.id, {
        lastEffort: "high",
      });
      expect(effortOnly?.lastEffort).toBe("high");
      expect(effortOnly?.previousProfileId).toBeNull();
      expect(effortOnly?.updatedAt).toBe(created.updatedAt);

      // Switching to a different model rotates the previous selection and preserves updatedAt.
      const rotated = store.recordThreadModelSelection(created.id, {
        profileId: "codex",
        model: "gpt-6.3-astra",
        effort: "xhigh",
      });
      expect(rotated?.lastProfileId).toBe("codex");
      expect(rotated?.lastModel).toBe("gpt-6.3-astra");
      expect(rotated?.lastEffort).toBe("xhigh");
      expect(rotated?.previousProfileId).toBe("antigravity");
      expect(rotated?.previousModel).toBe("gemini-helium");
      expect(rotated?.previousEffort).toBe("high");
      expect(rotated?.updatedAt).toBe(created.updatedAt);

      // Reloading from SQLite returns exact persisted values.
      const reloaded = store.getThread(created.id);
      expect(reloaded?.lastProfileId).toBe("codex");
      expect(reloaded?.previousProfileId).toBe("antigravity");
      expect(reloaded?.previousModel).toBe("gemini-helium");
      expect(reloaded?.previousEffort).toBe("high");
    } finally {
      store.close();
    }
  });

  test("persists pending_wakeups, background_tasks, and reconciles interrupted goals and tasks", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      store.enqueuePendingWakeup({
        id: "wk-1",
        threadId: "t-bg",
        branchId: "main",
        sourceLabel: "sched-1",
        message: "check build",
        createdAt: "2026-12-28T00:00:01.000Z",
      });
      store.enqueuePendingWakeup({
        id: "wk-2",
        threadId: "t-bg",
        branchId: "main",
        sourceLabel: "task-1",
        message: "build done",
        createdAt: "2026-12-28T00:00:02.000Z",
      });
      expect(store.listPendingWakeupScopes()).toEqual([
        { threadId: "t-bg", branchId: "main" },
      ]);
      const taken = store.takePendingWakeups("t-bg", "main");
      expect(taken.map((entry) => entry.id)).toEqual(["wk-1", "wk-2"]);
      expect(store.takePendingWakeups("t-bg", "main")).toEqual([]);

      store.upsertBackgroundTask({
        id: "bg-1",
        kind: "shell_bg",
        label: "Long build",
        command: "cargo build",
        threadId: "t-bg",
        branchId: "main",
        status: "running",
        isDaemon: false,
        logPath: "/tmp/bg-1.log",
        watchPattern: "error:",
        exitCode: null,
        error: null,
        createdAt: "2026-12-28T00:00:00.000Z",
        startedAt: "2026-12-28T00:00:01.000Z",
        finishedAt: null,
      });
      expect(store.reconcileInterruptedBackgroundTasks()).toBe(1);
      const allTasks = store.listBackgroundTasks({ threadId: "t-bg", includeFinished: true });
      expect(allTasks[0]?.status).toBe("killed");
      expect(allTasks[0]?.error).toBe("Interrupted when daemon restarted");

      store.upsertGoalRun({
        id: "goal-1",
        threadId: "t-bg",
        branchId: "main",
        goal: "Ship feature",
        status: "running",
        maxRounds: 5,
        maxDurationMinutes: 30,
        maxBudgetUsd: 1.5,
        spentUsd: 0.25,
        ledgerJson: JSON.stringify({
          goal: "Ship feature",
          status: "running",
          maxRounds: 5,
          roundsRun: 1,
          rounds: [],
        }),
        createdAt: "2026-12-28T00:00:00.000Z",
        updatedAt: "2026-12-28T00:01:00.000Z",
      });
      expect(store.reconcileInterruptedGoalRuns()).toBe(1);
      const paused = store.listRunningOrPausedGoalRuns();
      expect(paused).toHaveLength(1);
      expect(paused[0]?.status).toBe("paused");
      expect(JSON.parse(paused[0]!.ledgerJson).status).toBe("paused");
    } finally {
      store.close();
    }
  });

  test("syncs nodes_fts on undo/redo checkpoints, scopes by workingDirectory, and ranks via bm25", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      const threadA = store.createThread({ title: "A", workingDirectory: "/repo-alpha" });
      const threadB = store.createThread({ title: "B", workingDirectory: "/repo-beta" });

      const userNodeA = store.appendNode({
        threadId: threadA.id,
        branchId: threadA.activeBranchId,
        kind: "user_message",
        searchText: "nebula cache invalidation nebula nebula",
        payload: { text: "nebula cache invalidation nebula nebula" },
      });
      store.appendNode({
        threadId: threadA.id,
        branchId: threadA.activeBranchId,
        kind: "assistant_message",
        searchText: "short overview mentioning nebula once in a very long sentence about unrelated database tables and migrations and indexes",
        payload: { text: "short overview mentioning nebula once" },
      });
      store.appendNode({
        threadId: threadB.id,
        branchId: threadB.activeBranchId,
        kind: "user_message",
        searchText: "nebula in other project",
        payload: { text: "nebula in other project" },
      });

      const scopedA = store.searchText("nebula", 10, { workingDirectory: "/repo-alpha" });
      expect(scopedA).toHaveLength(2);
      expect(scopedA[0]?.nodeId).toBe(userNodeA.id);

      const scopedB = store.searchText("nebula", 10, { workingDirectory: "/repo-beta" });
      expect(scopedB).toHaveLength(1);
      expect(scopedB[0]?.threadId).toBe(threadB.id);

      const undoNode = store.appendNode({
        threadId: threadA.id,
        branchId: threadA.activeBranchId,
        kind: "user_message",
        searchText: "zephyrcheckpointtoken",
        payload: { text: "zephyrcheckpointtoken" },
      });
      store.createTurnCheckpoint({
        threadId: threadA.id,
        branchId: threadA.activeBranchId,
        turnId: "turn-fts-undo",
        userNodeId: undoNode.id,
        preSnapshotRef: null,
        promptText: "zephyrcheckpointtoken",
      });
      expect(store.searchText("zephyrcheckpointtoken")).toHaveLength(1);

      const undone = store.undoLatestTurnCheckpoint(threadA.id, threadA.activeBranchId);
      expect(undone).not.toBeNull();
      expect(store.searchText("zephyrcheckpointtoken")).toHaveLength(0);

      const redone = store.redoLatestTurnCheckpoint(threadA.id, threadA.activeBranchId);
      expect(redone).not.toBeNull();
      expect(store.searchText("zephyrcheckpointtoken")).toHaveLength(1);
    } finally {
      store.close();
    }
  });
});
