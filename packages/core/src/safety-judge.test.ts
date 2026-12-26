import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildJudgeSystemPrompt,
  buildJudgeUserPrompt,
  CURATED_SAFETY_JUDGE_MODELS,
  findCuratedJudgeModel,
  LocalSafetyJudgeManager,
  parseJudgeVerdictJson,
  type SafetyJudgeModelSpec,
} from "./safety-judge";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "batten-judge-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("safety-judge", () => {
  test("curated catalog exposes only un-gated preset models", () => {
    expect(CURATED_SAFETY_JUDGE_MODELS.length).toBe(4);
    expect(findCuratedJudgeModel("qwen3-0.6b")?.recommended).toBe(true);
    expect(findCuratedJudgeModel("evil/custom-model")).toBeNull();
  });

  test("parseJudgeVerdictJson handles allow, ask, think tags, and malformed outputs fail-closed", () => {
    expect(parseJudgeVerdictJson('{"verdict":"allow","reason":"read-only"}')).toEqual({
      outcome: "allow",
      reason: "read-only",
    });
    expect(
      parseJudgeVerdictJson('<think>checking safety</think>\n{"verdict":"ask","reason":"writes outside"}'),
    ).toEqual({
      outcome: "ask_user",
      reason: "writes outside",
    });
    expect(parseJudgeVerdictJson("not json at all").outcome).toBe("ask_user");
    expect(parseJudgeVerdictJson('{"verdict":"maybe"}').outcome).toBe("ask_user");
    expect(parseJudgeVerdictJson("{broken").outcome).toBe("ask_user");
  });

  test("buildJudgeSystemPrompt adapts to strictness and buildJudgeUserPrompt preserves prefix", () => {
    const cautious = buildJudgeSystemPrompt("cautious");
    const balanced = buildJudgeSystemPrompt("balanced");
    const autonomous = buildJudgeSystemPrompt("autonomous");
    expect(cautious).toContain("strictly read-only");
    expect(balanced).toContain("safe local dev work");
    expect(autonomous).toContain("package installs");
    for (const prompt of [cautious, balanced, autonomous]) {
      expect(prompt).toContain("destructive deletes");
      expect(prompt).toContain("git push/publish/deploy");
    }
    const userPrompt = buildJudgeUserPrompt(
      {
        toolName: "bash",
        command: "bun run scripts/check.ts",
        workingDirectory: "/repo",
        targetPaths: [],
      },
      { disableThinkingPrefix: "/no_think\n" },
    );
    expect(userPrompt.startsWith("/no_think\n")).toBe(true);
    expect(userPrompt).toContain("bun run scripts/check.ts");
  });

  test("downloads, reports status, rejects unknown models, and deletes cleanly", async () => {
    const dir = makeTempDir();
    const modelServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response("fake-gguf-payload", {
          headers: { "content-length": "17" },
        }),
    });

    const catalog: SafetyJudgeModelSpec[] = [
      {
        id: "test-tiny",
        name: "Test Tiny",
        quant: "Q4_K_M",
        license: "Apache 2.0",
        sizeBytes: 17,
        summary: "Unit test model.",
        filename: "test-tiny.gguf",
        url: `http://127.0.0.1:${modelServer.port}/model.gguf`,
      },
    ];

    const manager = new LocalSafetyJudgeManager({
      dataDirectory: dir,
      catalogOverride: catalog,
      runtimeProvisionerOverride: async () => "fake-llama-server",
    });

    try {
      expect(() => manager.startDownload("unlisted-model")).toThrow();
      manager.startDownload("test-tiny");

      let downloaded = false;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const status = manager.getStatus();
        const item = status.models.find((entry) => entry.id === "test-tiny");
        if (item?.state === "downloaded") {
          downloaded = true;
          expect(item.downloadedBytes).toBe(17);
          expect(existsSync(item.localPath)).toBe(true);
          break;
        }
        await Bun.sleep(25);
      }
      expect(downloaded).toBe(true);
      expect(manager.deleteModel("test-tiny")).toBe(true);
      expect(manager.isModelDownloaded("test-tiny")).toBe(false);
    } finally {
      await manager.dispose();
      modelServer.stop(true);
    }
  });

  test("classifies via OpenAI-compatible judge endpoint and fails closed on errors", async () => {
    const dir = makeTempDir();
    let replyContent = '{"verdict":"allow","reason":"Safe local typecheck"}';
    let replyStatus = 200;

    const judgeServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: replyContent } }],
          }),
          {
            status: replyStatus,
            headers: { "content-type": "application/json" },
          },
        ),
    });

    const manager = new LocalSafetyJudgeManager({
      dataDirectory: dir,
      inferenceEndpointOverride: `http://127.0.0.1:${judgeServer.port}`,
      getSettings: () => ({ enabled: true, activeModelId: "qwen3-0.6b" }),
    });

    try {
      manager.writeMockModelForTesting("qwen3-0.6b");
      const allowed = await manager.classify({
        threadId: "t1",
        branchId: "b1",
        toolName: "bash",
        command: "bun run custom-check",
        workingDirectory: dir,
      });
      expect(allowed.outcome).toBe("allow");
      expect(allowed.reason).toContain("Safe local typecheck");

      replyContent = "I cannot decide";
      const malformed = await manager.classify({
        threadId: "t1",
        branchId: "b1",
        toolName: "bash",
        command: "mystery-cli",
        workingDirectory: dir,
      });
      expect(malformed.outcome).toBe("ask_user");

      replyStatus = 500;
      await expect(
        manager.classify({
          threadId: "t1",
          branchId: "b1",
          toolName: "bash",
          command: "mystery-cli",
          workingDirectory: dir,
        }),
      ).rejects.toThrow();
    } finally {
      await manager.dispose();
      judgeServer.stop(true);
    }
  });
});
