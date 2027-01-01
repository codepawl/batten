import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContextBridgePacket, RuntimeProfile, ThreadEvent } from "@batten/protocol";
import { normalizeStreamCliExecutableName, StreamCliDriver } from "./stream-cli-driver";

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

  test("normalizes claude executable names across OSes and injects read-only flags and BATTEN_READ_ONLY=1", async () => {
    expect(normalizeStreamCliExecutableName("claude")).toBe("claude");
    expect(normalizeStreamCliExecutableName("claude.exe")).toBe("claude");
    expect(normalizeStreamCliExecutableName("D:\\tools\\npm\\CLAUDE.CMD")).toBe(
      "claude",
    );
    expect(normalizeStreamCliExecutableName("/usr/local/bin/claude.bat")).toBe("claude");
    expect(normalizeStreamCliExecutableName("/usr/local/bin/codex")).toBe("codex");

    const tempDir = mkdtempSync(join(tmpdir(), "batten-stream-ro-"));
    const payloadScript = join(tempDir, "echo-ro.ts");
    writeFileSync(
      payloadScript,
      `
const payload = {
  argv: process.argv.slice(2),
  battenReadOnly: process.env.BATTEN_READ_ONLY ?? null,
};
console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: JSON.stringify(payload) }] } }));
console.log(JSON.stringify({ type: "result", session_id: "ro-sess", usage: { input_tokens: 1, output_tokens: 1 } }));
`,
      "utf8",
    );

    const isWin = process.platform === "win32";
    const claudeShimPath = join(tempDir, isWin ? "claude.cmd" : "claude");
    if (isWin) {
      writeFileSync(
        claudeShimPath,
        `@echo off\r\n"${process.execPath}" run "${payloadScript}" %*\r\n`,
        "utf8",
      );
    } else {
      writeFileSync(
        claudeShimPath,
        `#!/bin/sh\nexec "${process.execPath}" run "${payloadScript}" "$@"\n`,
        "utf8",
      );
      chmodSync(claudeShimPath, 0o755);
    }

    try {
      const driver = new StreamCliDriver();
      const claudeProfile: RuntimeProfile = {
        id: "claude-cli",
        label: "Claude CLI",
        driver: "stream-cli",
        command: [claudeShimPath, "-p", "--output-format", "stream-json"],
        envKeys: [],
        defaultModel: "claude-sonnet-5-5",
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
          resume: false,
        },
      };

      const roInstance = await driver.createInstance(claudeProfile, {
        workingDirectory: tempDir,
      });
      let roOutput = "";
      await roInstance.startTurn(
        {
          threadId: "t-ro",
          branchId: "main",
          prompt: "audit",
          readOnly: true,
          workingDirectory: tempDir,
        },
        (event) => {
          if (event.type === "text_delta") {
            roOutput += event.delta;
          }
        },
      );
      const roParsed = JSON.parse(roOutput) as { argv: string[]; battenReadOnly: string | null };
      expect(roParsed.battenReadOnly).toBe("1");
      const permIdx = roParsed.argv.indexOf("--permission-mode");
      expect(permIdx).toBeGreaterThanOrEqual(0);
      expect(roParsed.argv[permIdx + 1]).toBe("plan");
      const disallowIdx = roParsed.argv.indexOf("--disallowedTools");
      expect(disallowIdx).toBeGreaterThanOrEqual(0);
      expect(roParsed.argv[disallowIdx + 1]).toBe("Edit,Write,MultiEdit,NotebookEdit,Bash");
      await roInstance.dispose();

      // mode: "plan" without readOnly adds --permission-mode plan without --disallowedTools or BATTEN_READ_ONLY
      const planInstance = await driver.createInstance(claudeProfile, {
        workingDirectory: tempDir,
      });
      let planOutput = "";
      await planInstance.startTurn(
        {
          threadId: "t-plan",
          branchId: "main",
          prompt: "plan",
          mode: "plan",
          workingDirectory: tempDir,
        },
        (event) => {
          if (event.type === "text_delta") {
            planOutput += event.delta;
          }
        },
      );
      const planParsed = JSON.parse(planOutput) as { argv: string[]; battenReadOnly: string | null };
      expect(planParsed.battenReadOnly).toBeNull();
      expect(planParsed.argv).toContain("--permission-mode");
      expect(planParsed.argv).not.toContain("--disallowedTools");
      await planInstance.dispose();

      // Non-claude binary gets BATTEN_READ_ONLY=1 without claude-specific CLI flags
      const nonClaudeInstance = await driver.createInstance(
        {
          ...claudeProfile,
          id: "other-cli",
          command: [process.execPath, "run", payloadScript],
        },
        { workingDirectory: tempDir },
      );
      let otherOutput = "";
      await nonClaudeInstance.startTurn(
        {
          threadId: "t-other",
          branchId: "main",
          prompt: "audit",
          readOnly: true,
          workingDirectory: tempDir,
        },
        (event) => {
          if (event.type === "text_delta") {
            otherOutput += event.delta;
          }
        },
      );
      const otherParsed = JSON.parse(otherOutput) as { argv: string[]; battenReadOnly: string | null };
      expect(otherParsed.battenReadOnly).toBe("1");
      expect(otherParsed.argv).not.toContain("--permission-mode");
      expect(otherParsed.argv).not.toContain("--disallowedTools");
      await nonClaudeInstance.dispose();

      // Existing --permission-mode / --disallowedTools are not duplicated
      const preconfiguredInstance = await driver.createInstance(
        {
          ...claudeProfile,
          command: [
            claudeShimPath,
            "--permission-mode",
            "dontAsk",
            "--disallowedTools",
            "Bash",
          ],
        },
        { workingDirectory: tempDir },
      );
      let preOutput = "";
      await preconfiguredInstance.startTurn(
        {
          threadId: "t-pre",
          branchId: "main",
          prompt: "audit",
          readOnly: true,
          workingDirectory: tempDir,
        },
        (event) => {
          if (event.type === "text_delta") {
            preOutput += event.delta;
          }
        },
      );
      const preParsed = JSON.parse(preOutput) as { argv: string[]; battenReadOnly: string | null };
      expect(preParsed.battenReadOnly).toBe("1");
      expect(preParsed.argv.filter((flag) => flag === "--permission-mode")).toHaveLength(1);
      expect(preParsed.argv.filter((flag) => flag === "--disallowedTools")).toHaveLength(1);
      await preconfiguredInstance.dispose();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
