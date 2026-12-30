import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContextBridgePacket, RuntimeProfile, ThreadEvent } from "@batten/protocol";
import { StreamCliDriver } from "./stream-cli-driver";

describe("StreamCliDriver", () => {
  test("parses Claude stream-json NDJSON fixture, preserves session_id, and injects bridge prompt", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-stream-cli-"));
    const fixtureScript = join(tempDir, "fake-claude.mjs");
    writeFileSync(
      fixtureScript,
      `
const chunks = [];
for await (const chunk of process.stdin) {
  chunks.push(chunk);
}
const promptText = Buffer.concat(chunks).toString("utf8");
const hasBridge = promptText.includes("[Batten Context Bridge]");
const hasResume = process.argv.includes("--resume");
const emit = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");

emit({ type: "system", subtype: "init", session_id: "claude-sess-123" });
emit({ type: "stream_event", event: { delta: { type: "thinking_delta", thinking: "Checking prompt." } } });
emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "tool_1", name: "Read", input: { file_path: "README.md" } }] } });
emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tool_1", is_error: false, content: "# batten" }] } });
emit({ type: "stream_event", event: { delta: { type: "text_delta", text: hasResume ? "RESUMED" : (hasBridge ? "BRIDGED" : "PLAIN") } } });
emit({ type: "result", subtype: "success", session_id: "claude-sess-123", usage: { input_tokens: 90, output_tokens: 14, cache_read_input_tokens: 30 } });
`,
      "utf8",
    );

    try {
      const profile: RuntimeProfile = {
        id: "claude-fixture",
        label: "Claude Fixture",
        driver: "stream-cli",
        command: [process.execPath, "run", fixtureScript],
        envKeys: [],
        defaultModel: "claude-sonnet-5-5",
        models: [],
        supportedEfforts: [],
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: false,
          hooks: true,
          mcpHttp: false,
          images: true,
          reasoningEffort: false,
          resume: true,
        },
      };

      const driver = new StreamCliDriver();
      const instance = await driver.createInstance(profile, { workingDirectory: tempDir });
      const bridgePacket: ContextBridgePacket = {
        sourceThreadId: "t0",
        sourceBranchId: "main",
        sourceNodeId: "n0",
        sourceProfileId: "codex-personal",
        targetProfileId: "claude-fixture",
        goal: "Test stream-cli bridge",
        gitDiff: "",
        changedFiles: [],
        commandOutcomes: [],
        openNotes: [],
        recentTurns: [],
        createdAt: new Date().toISOString(),
      };

      const firstEvents: ThreadEvent[] = [];
      let firstText = "";
      await instance.startTurn(
        {
          threadId: "t1",
          branchId: "main",
          prompt: "hello",
          workingDirectory: tempDir,
          bridgePacket,
        },
        (event) => {
          firstEvents.push(event);
          if (event.type === "text_delta") {
            firstText += event.delta;
          }
        },
      );

      expect(instance.vendorSessionId).toBe("claude-sess-123");
      expect(firstText).toBe("BRIDGED");
      expect(firstEvents.some((event) => event.type === "reasoning_delta")).toBe(true);
      expect(firstEvents.some((event) => event.type === "tool_started")).toBe(true);
      expect(firstEvents.some((event) => event.type === "tool_output")).toBe(true);
      const finished = firstEvents.find((event) => event.type === "tool_finished");
      expect(finished?.type).toBe("tool_finished");
      if (finished?.type === "tool_finished") {
        expect(finished.output).toBe("# batten");
      }
      const completed = firstEvents.find((event) => event.type === "turn_completed");
      expect(completed?.status).toBe("completed");
      expect(completed?.usage?.inputTokens).toBe(90);
      expect(completed?.usage?.cachedTokens).toBe(30);

      let secondText = "";
      await instance.startTurn(
        {
          threadId: "t1",
          branchId: "main",
          prompt: "follow up",
          workingDirectory: tempDir,
        },
        (event) => {
          if (event.type === "text_delta") {
            secondText += event.delta;
          }
        },
      );
      expect(secondText).toBe("RESUMED");
      await instance.dispose();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("forwards clamped --effort flag when reasoningEffort capability is enabled", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-stream-effort-"));
    const fixtureScript = join(tempDir, "echo-argv.ts");
    writeFileSync(
      fixtureScript,
      `
const args = process.argv.slice(2);
console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: JSON.stringify(args) }] } }));
console.log(JSON.stringify({ type: "result", session_id: "effort-sess", usage: { input_tokens: 1, output_tokens: 1 } }));
`,
      "utf8",
    );
    try {
      const driver = new StreamCliDriver();
      const instance = await driver.createInstance(
        {
          id: "claude-effort",
          label: "Claude Effort",
          driver: "stream-cli",
          command: [process.execPath, "run", fixtureScript],
          envKeys: [],
          defaultModel: "claude-sonnet-5-5",
          models: ["claude-sonnet-5-5"],
          supportedEfforts: ["low", "medium", "high"],
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: false,
            hooks: true,
            mcpHttp: false,
            images: true,
            reasoningEffort: true,
            resume: true,
          },
        },
        { workingDirectory: tempDir },
      );
      let output = "";
      await instance.startTurn(
        {
          threadId: "t-eff",
          branchId: "main",
          prompt: "check effort",
          reasoningEffort: "xhigh",
          workingDirectory: tempDir,
        },
        (event) => {
          if (event.type === "text_delta") {
            output += event.delta;
          }
        },
      );
      const argv = JSON.parse(output) as string[];
      const effortFlagIndex = argv.indexOf("--effort");
      expect(effortFlagIndex).toBeGreaterThanOrEqual(0);
      expect(argv[effortFlagIndex + 1]).toBe("high");
      await instance.dispose();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
