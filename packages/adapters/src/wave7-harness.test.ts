import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuntimeProfile, ThreadEvent } from "@batten/protocol";
import { NativeLlmInstance } from "./native-llm/instance";
import type { NativeLlmTransport, NativeTransportRequest } from "./native-llm/types";
import { maskOldToolObservations } from "./native-llm/utils/context";

const mockProfile: RuntimeProfile = {
  id: "mock-wave7",
  label: "Mock Wave 7",
  driver: "native-llm",
  apiFormat: "openai",
  baseUrl: "http://127.0.0.1:11434/v1",
  envKeys: [],
  defaultModel: "mock-model",
  defaultMode: "auto",
  models: ["mock-model"],
  supportedEfforts: [],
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

describe("Wave 7 harness upgrades", () => {
  test("maskOldToolObservations preserves compact distilled outline for read, grep, and bash", () => {
    const readContent = [
      "export function alphaHelper() { return 1; }",
      "export class BetaRunner {}",
      ...Array.from({ length: 80 }, (_, idx) => `const padding_${idx} = "${"x".repeat(30)}";`),
    ].join("\n");
    const grepContent = Array.from(
      { length: 40 },
      (_, idx) => `src/mod${idx % 5}.ts:${idx + 1}:needle match padding ${"y".repeat(30)}`,
    ).join("\n");
    const bashContent = [
      ...Array.from({ length: 60 }, (_, idx) => `log line ${idx} ${"z".repeat(25)}`),
      "error: TS2322 Type string is not assignable to number",
      "exit 2",
    ].join("\n");

    const masked = maskOldToolObservations(
      [
        { role: "tool", toolCallId: "t1", toolName: "read", content: readContent },
        { role: "tool", toolCallId: "t2", toolName: "grep", content: grepContent },
        { role: "tool", toolCallId: "t3", toolName: "bash", content: bashContent },
        { role: "tool", toolCallId: "t4", toolName: "read", content: "recent file" },
      ],
      1,
      { triggerChars: 1000 },
    );

    expect(masked[0]?.role === "tool" && masked[0].content).toContain("export function alphaHelper()");
    expect(masked[0]?.role === "tool" && masked[0].content).toContain("export class BetaRunner");
    expect(masked[1]?.role === "tool" && masked[1].content).toContain("src/mod0.ts");
    expect(masked[2]?.role === "tool" && masked[2].content).toContain("TS2322");
    expect(masked[3]?.role === "tool" && masked[3].content).toBe("recent file");
  });

  test("active-window read dedup prevents blind re-reads, respects force: true, and invalidates after edit", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-wave7-read-"));
    try {
      const target = join(workDir, "sample.ts");
      writeFileSync(target, "export const value = 1;\nexport const extra = 2;\n", "utf8");
      const seenToolResults: string[] = [];
      let step = 0;

      const transport: NativeLlmTransport = {
        async complete(req: NativeTransportRequest) {
          const lastTool = [...req.messages].reverse().find((msg) => msg.role === "tool");
          if (lastTool && lastTool.role === "tool") {
            seenToolResults.push(lastTool.content);
          }
          step += 1;
          if (step === 1) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [{ id: "r1", name: "read", arguments: { path: "sample.ts" } }],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          }
          if (step === 2) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [{ id: "r2", name: "read", arguments: { path: "sample.ts" } }],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          }
          if (step === 3) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [{ id: "r3", name: "read", arguments: { path: "sample.ts", force: true } }],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          }
          if (step === 4) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [
                {
                  id: "e1",
                  name: "edit",
                  arguments: { path: "sample.ts", target: "value = 1", replacement: "value = 99" },
                },
              ],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          }
          if (step === 5) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [{ id: "r4", name: "read", arguments: { path: "sample.ts" } }],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          }
          return {
            text: "done",
            reasoning: "",
            toolCalls: [],
            usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
          };
        },
      };

      const instance = new NativeLlmInstance(mockProfile, {
        transport,
        enablePostEditDiagnostics: false,
        maskKeepRecent: 10,
      });
      await instance.startTurn(
        {
          threadId: "t-read",
          branchId: "main",
          prompt: "inspect sample",
          workingDirectory: workDir,
          mode: "auto",
        },
        () => {},
      );
      await instance.dispose();

      expect(seenToolResults[0]).toContain("value = 1");
      expect(seenToolResults[1]).toContain("Already read sample.ts");
      expect(seenToolResults[2]).toContain("value = 1");
      expect(seenToolResults[4]).toContain("value = 99");
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("failure-signature oscillation breaker nudges at 3 and stops at 6 distinct failing calls", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-wave7-osc-"));
    try {
      let step = 0;
      let sawNudge = false;
      const transport: NativeLlmTransport = {
        async complete(req: NativeTransportRequest) {
          if (req.messages.some((msg) => msg.role === "user" && msg.content.includes("same tool error has recurred 3 steps"))) {
            sawNudge = true;
          }
          step += 1;
          return {
            text: "",
            reasoning: "",
            toolCalls: [
              {
                id: `m-${step}`,
                name: "read",
                arguments: { path: `missing-${step}.ts` },
              },
            ],
            usage: { inputTokens: 5, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
          };
        },
      };
      const events: ThreadEvent[] = [];
      const instance = new NativeLlmInstance(mockProfile, { transport, maxToolSteps: 20 });
      await instance.startTurn(
        {
          threadId: "t-osc",
          branchId: "main",
          prompt: "loop",
          workingDirectory: workDir,
          mode: "auto",
        },
        (event) => events.push(event),
      );
      await instance.dispose();

      expect(sawNudge).toBe(true);
      const completed = events.find((event) => event.type === "turn_completed");
      expect(completed?.status).toBe("failed");
      expect(completed?.errorMessage).toContain("oscillating loop");
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("repo_inventory returns compact structure summary and spawn_reader blocks nested recursion", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-wave7-research-"));
    try {
      writeFileSync(join(workDir, "alpha.ts"), "export function alpha() { return 42; }\n", "utf8");
      const toolResults = new Map<string, string>();
      const seenSubagentTools: string[] = [];
      let mainStep = 0;
      let subStep = 0;

      const transport: NativeLlmTransport = {
        async complete(req: NativeTransportRequest) {
          const isSubagent = req.systemPrompt?.includes("focused read-only code reader subagent");
          if (isSubagent) {
            if (seenSubagentTools.length === 0) {
              seenSubagentTools.push(...req.tools.map((tool) => tool.name));
            }
            subStep += 1;
            if (subStep === 1) {
              return {
                text: "",
                reasoning: "",
                toolCalls: [{ id: "sr-inv", name: "repo_inventory", arguments: {} }],
                usage: { inputTokens: 5, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
              };
            }
            req.onTextDelta("Found alpha.ts:1 exporting alpha().");
            return {
              text: "Found alpha.ts:1 exporting alpha().",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 5, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          }
          for (const msg of req.messages) {
            if (msg.role === "tool") {
              toolResults.set(msg.toolCallId, msg.content);
            }
          }
          mainStep += 1;
          if (mainStep === 1) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [
                { id: "m-inv", name: "repo_inventory", arguments: {} },
                { id: "m-sr", name: "spawn_reader", arguments: { prompt: "Find alpha export" } },
              ],
              usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
            };
          }
          return {
            text: "all done",
            reasoning: "",
            toolCalls: [],
            usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheHitPercent: 0 },
          };
        },
      };

      const instance = new NativeLlmInstance(mockProfile, { transport });
      await instance.startTurn(
        {
          threadId: "t-res",
          branchId: "main",
          prompt: "map and read",
          workingDirectory: workDir,
          mode: "auto",
        },
        () => {},
      );
      await instance.dispose();

      expect(toolResults.get("m-inv")).toContain("files:");
      expect(toolResults.get("m-sr")).toContain("alpha.ts:1");
      expect(seenSubagentTools).toContain("repo_inventory");
      expect(seenSubagentTools).not.toContain("spawn_reader");
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
