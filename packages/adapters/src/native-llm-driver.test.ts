import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutoApprovalEngine } from "@batten/core";
import type { ContextBridgePacket, RuntimeProfile, ThreadEvent } from "@batten/protocol";
import { GuardClient } from "../../daemon/src/guard-client";
import { NativeLlmDriver } from "./native-llm-driver";

function sseResponse(lines: string[]): Response {
  const payload = lines.join("\n") + "\n\n";
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function defaultGuardBinaryPath(): string {
  const executableName = process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
  return join(import.meta.dir, "../../../native/batten-exec/target/release", executableName);
}

describe("NativeLlmDriver", () => {
  test("executes OpenAI SSE tool loop (read/write/edit/bash) with real guards, snapshot hook, and bridge injection", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-native-oai-"));
    writeFileSync(join(workDir, "target.txt"), "hello world\n", "utf8");
    const recordedBodies: Array<Record<string, unknown>> = [];
    let callStep = 0;

    const mockServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as Record<string, unknown>;
        recordedBodies.push(body);
        callStep += 1;

        if (callStep === 1) {
          return sseResponse([
            `data: ${JSON.stringify({
              choices: [{ delta: { reasoning_content: "Inspecting target." } }],
            })}`,
            "",
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "c1", function: { name: "read", arguments: '{"path":"target.txt"}' } },
                      { index: 1, id: "c2", function: { name: "edit", arguments: '{"path":"target.txt","target":"hello","replacement":"hi"}' } },
                      { index: 2, id: "c3", function: { name: "write", arguments: '{"path":"created.txt","content":"line1\\n"}' } },
                      { index: 3, id: "c4", function: { name: "bash", arguments: '{"command":"python bad.py"}' } },
                    ],
                  },
                },
              ],
            })}`,
            "",
            `data: ${JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: 40 } })}`,
            "",
            "data: [DONE]",
          ]);
        }

        if (callStep === 2) {
          return sseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "c5", function: { name: "bash", arguments: '{"command":"git push origin main"}' } },
                    ],
                  },
                },
              ],
            })}`,
            "",
            `data: ${JSON.stringify({ usage: { prompt_tokens: 50, completion_tokens: 10 } })}`,
            "",
            "data: [DONE]",
          ]);
        }

        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "All done safely." } }] })}`,
          "",
          `data: ${JSON.stringify({ usage: { prompt_tokens: 60, completion_tokens: 12 } })}`,
          "",
          "data: [DONE]",
        ]);
      },
    });

    const guardClient = new GuardClient(defaultGuardBinaryPath());
    const approvalEngine = new AutoApprovalEngine({ guardEvaluator: guardClient });
    const mutatedPaths: string[] = [];
    const driver = new NativeLlmDriver({
      approvalEngine,
      guardBinaryPath: defaultGuardBinaryPath(),
      onBeforeFileMutate: (_threadId, filePath) => {
        mutatedPaths.push(filePath);
      },
    });

    try {
      const profile: RuntimeProfile = {
        id: "local-test",
        label: "Local Test",
        driver: "native-llm",
        apiFormat: "openai",
        baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
        envKeys: [],
        defaultModel: "mock-model",
        models: ["mock-model"],
        supportedEfforts: ["low"],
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
      };

      const instance = await driver.createInstance(profile, { workingDirectory: workDir });
      const events: ThreadEvent[] = [];
      const bridgePacket: ContextBridgePacket = {
        sourceThreadId: "src-t",
        sourceBranchId: "main",
        sourceNodeId: "n1",
        sourceProfileId: "codex-personal",
        targetProfileId: "local-test",
        goal: "Update target.txt",
        gitDiff: "-old\n+new\n",
        changedFiles: ["target.txt"],
        commandOutcomes: [],
        openNotes: [],
        createdAt: new Date().toISOString(),
      };

      await instance.startTurn(
        {
          threadId: "t1",
          branchId: "main",
          prompt: "Proceed with edits",
          workingDirectory: workDir,
          bridgePacket,
        },
        (event) => {
          events.push(event);
          if (event.type === "approval_requested") {
            void instance.resolveApproval({
              approvalId: event.request.approvalId,
              action: "deny_and_continue",
              decidedBy: "user",
              decidedAt: new Date().toISOString(),
            });
          }
        },
      );

      expect(readFileSync(join(workDir, "target.txt"), "utf8")).toBe("hi world\n");
      expect(readFileSync(join(workDir, "created.txt"), "utf8")).toBe("line1\n");
      expect(mutatedPaths.length).toBe(2);

      const firstMessages = recordedBodies[0]?.["messages"] as Array<{ content?: string }>;
      expect(firstMessages?.[0]?.content).toContain("[Batten Context Bridge]");

      const toolFinishedEvents = events.filter((event) => event.type === "tool_finished");
      expect(toolFinishedEvents.find((event) => event.callId === "c4")?.status).toBe("blocked");
      expect(toolFinishedEvents.find((event) => event.callId === "c5")?.status).toBe("blocked");
      expect(events.some((event) => event.type === "file_diff")).toBe(true);
      expect(events.some((event) => event.type === "reasoning_delta")).toBe(true);
      expect(events.some((event) => event.type === "approval_resolved")).toBe(true);

      const completed = events.find((event) => event.type === "turn_completed");
      expect(completed?.status).toBe("completed");
      expect(completed?.usage?.inputTokens).toBe(210);
      expect(completed?.usage?.outputTokens).toBe(62);
      await instance.dispose();
    } finally {
      mockServer.stop(true);
      await guardClient.dispose();
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("parses Anthropic Messages SSE streaming with tool_use and usage", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-native-anth-"));
    writeFileSync(join(workDir, "hello.txt"), "anthropic-ok", "utf8");
    let step = 0;

    const mockServer = Bun.serve({
      port: 0,
      async fetch() {
        step += 1;
        if (step === 1) {
          return sseResponse([
            "event: message_start",
            `data: ${JSON.stringify({ message: { usage: { input_tokens: 80, cache_read_input_tokens: 20 } } })}`,
            "",
            "event: content_block_start",
            `data: ${JSON.stringify({ index: 0, content_block: { type: "tool_use", id: "tu_1", name: "read" } })}`,
            "",
            "event: content_block_delta",
            `data: ${JSON.stringify({ index: 0, delta: { type: "input_json_delta", partial_json: '{"path":"hello.txt"}' } })}`,
            "",
            "event: message_delta",
            `data: ${JSON.stringify({ usage: { output_tokens: 15 } })}`,
          ]);
        }

        return sseResponse([
          "event: message_start",
          `data: ${JSON.stringify({ message: { usage: { input_tokens: 120 } } })}`,
          "",
          "event: content_block_delta",
          `data: ${JSON.stringify({ index: 0, delta: { type: "text_delta", text: "Read ok!" } })}`,
          "",
          "event: message_delta",
          `data: ${JSON.stringify({ usage: { output_tokens: 8 } })}`,
        ]);
      },
    });

    const driver = new NativeLlmDriver({ approvalEngine: null });
    try {
      const profile: RuntimeProfile = {
        id: "anth-test",
        label: "Anthropic Test",
        driver: "native-llm",
        apiFormat: "anthropic",
        baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
        envKeys: [],
        defaultModel: "claude-sonnet-5-5",
        models: ["claude-sonnet-5-5"],
        supportedEfforts: [],
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: true,
          reasoningEffort: false,
          resume: true,
        },
      };
      const instance = await driver.createInstance(profile, { workingDirectory: workDir });
      const events: ThreadEvent[] = [];
      let text = "";
      await instance.startTurn(
        {
          threadId: "t-anth",
          branchId: "main",
          prompt: "Read hello.txt",
          workingDirectory: workDir,
        },
        (event) => {
          events.push(event);
          if (event.type === "text_delta") {
            text += event.delta;
          }
        },
      );
      expect(text).toBe("Read ok!");
      const completed = events.find((event) => event.type === "turn_completed");
      expect(completed?.status).toBe("completed");
      expect(completed?.usage?.inputTokens).toBe(200);
      expect(completed?.usage?.outputTokens).toBe(23);
      expect(completed?.usage?.cachedTokens).toBe(20);
      await instance.dispose();
    } finally {
      mockServer.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("streams delta.reasoning fallback and retries once when reasoning_effort returns HTTP 400", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-native-reason-"));
    const requestBodies: Array<Record<string, unknown>> = [];
    let attempt = 0;

    const mockServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as Record<string, unknown>;
        requestBodies.push(body);
        attempt += 1;
        if (attempt === 1) {
          return new Response(
            JSON.stringify({ error: { message: "Unsupported parameter: reasoning_effort" } }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        }
        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning: "Thinking via fallback." } }] })}`,
          "",
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Answer ready." } }] })}`,
          "",
          "data: [DONE]",
        ]);
      },
    });

    const driver = new NativeLlmDriver({ approvalEngine: null });
    try {
      const profile: RuntimeProfile = {
        id: "openmath-test",
        label: "Open Math OS Test",
        driver: "native-llm",
        apiFormat: "openai",
        baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
        envKeys: [],
        defaultModel: "deepseek/deepseek-v4.1-flash",
        models: ["deepseek/deepseek-v4.1-flash"],
        supportedEfforts: ["medium"],
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: true,
          hooks: true,
          mcpHttp: false,
          images: true,
          reasoningEffort: true,
          resume: true,
        },
      };
      const instance = await driver.createInstance(profile, { workingDirectory: workDir });
      let reasoningText = "";
      let answerText = "";
      await instance.startTurn(
        {
          threadId: "t-reason",
          branchId: "main",
          prompt: "Explain briefly",
          workingDirectory: workDir,
          reasoningEffort: "medium",
        },
        (event) => {
          if (event.type === "reasoning_delta") {
            reasoningText += event.delta;
          } else if (event.type === "text_delta") {
            answerText += event.delta;
          }
        },
      );
      expect(attempt).toBe(2);
      expect(requestBodies[0]?.["reasoning_effort"]).toBe("medium");
      expect(requestBodies[1]?.["reasoning_effort"]).toBeUndefined();
      expect(reasoningText).toBe("Thinking via fallback.");
      expect(answerText).toBe("Answer ready.");
      await instance.dispose();
    } finally {
      mockServer.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
