import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBattenDaemon } from "./server";

interface LlmCallLog {
  provider: "provider-fast" | "provider-strong";
  model: string;
  serialized: string;
  hasAdvisorTool: boolean;
}

function buildSseTextResponse(text: string): Response {
  const chunks = [
    `data: ${JSON.stringify({
      id: "chatcmpl-mm",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "mock",
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "chatcmpl-mm",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "mock",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
    })}\n\n`,
    "data: [DONE]\n\n",
  ];
  return new Response(chunks.join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function buildSseToolCallResponse(callId: string, name: string, args: Record<string, unknown>): Response {
  const chunks = [
    `data: ${JSON.stringify({
      id: "chatcmpl-tool",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "mock",
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "chatcmpl-tool",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "mock",
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 },
    })}\n\n`,
    "data: [DONE]\n\n",
  ];
  return new Response(chunks.join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function writeTomlProfile(dir: string, id: string, baseUrl: string, model: string): void {
  writeFileSync(
    join(dir, `${id}.toml`),
    [
      `id = ${JSON.stringify(id)}`,
      `label = ${JSON.stringify(id)}`,
      `driver = "native-llm"`,
      `apiFormat = "openai"`,
      `baseUrl = ${JSON.stringify(baseUrl)}`,
      `defaultModel = ${JSON.stringify(model)}`,
      `models = [${JSON.stringify(model)}]`,
      `supportedEfforts = ["low", "medium", "high"]`,
      `enabled = true`,
      "",
      "[capabilities]",
      "reasoningEffort = true",
      "",
    ].join("\n"),
    "utf8",
  );
}

describe("2-axis multi-model modes (Smart + independent Cross-Check)", () => {
  test("Smart happy path uses 0 backup calls, exposes consult_advisor, escalates on verify fail, and Cross-Check skips Q&A then reviews+fixes edits", async () => {
    const calls: LlmCallLog[] = [];
    let scenario: "smart-happy" | "smart-advisor" | "smart-escalate" | "cc-qa" | "cc-edit" = "smart-happy";
    let stepCounter = 0;

    const mockLlm = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.endsWith("/models")) {
          return Response.json({ data: [] });
        }
        const provider: "provider-fast" | "provider-strong" = url.pathname.startsWith("/strong/")
          ? "provider-strong"
          : "provider-fast";
        const body = (await req.json()) as {
          model?: string;
          max_tokens?: number;
          messages?: Array<{ role?: string; content?: unknown }>;
          tools?: Array<{ function?: { name?: string } }>;
        };
        if (body.max_tokens === 64) {
          return buildSseTextResponse("");
        }
        const tools = Array.isArray(body.tools) ? body.tools : [];
        const hasAdvisorTool = tools.some((t) => t.function?.name === "consult_advisor");
        const serialized = JSON.stringify(body.messages ?? []);
        calls.push({ provider, model: String(body.model ?? ""), serialized, hasAdvisorTool });
        stepCounter += 1;

        if (scenario === "smart-happy") {
          return buildSseTextResponse("Fast answer completed cleanly.");
        }
        if (scenario === "smart-advisor") {
          if (provider === "provider-fast" && stepCounter === 1) {
            return buildSseToolCallResponse("call-adv-1", "consult_advisor", {
              question: "Where should I guard against negative retries?",
            });
          }
          if (provider === "provider-strong") {
            return buildSseTextResponse("Clamp retryCount >= 0 in runner.ts.");
          }
          return buildSseTextResponse("Applied advisor tip: clamp retryCount >= 0.");
        }
        if (scenario === "smart-escalate") {
          if (provider === "provider-fast" && stepCounter === 1) {
            return buildSseToolCallResponse("call-w-1", "write", {
              path: "app.ts",
              content: "export const value = -1;\n",
            });
          }
          if (provider === "provider-strong") {
            return buildSseTextResponse("Escalated fix applied by strong model.");
          }
          return buildSseTextResponse("Wrote initial app.ts.");
        }
        if (scenario === "cc-qa") {
          return buildSseTextResponse("Pure Q&A reply with zero edits.");
        }
        // cc-edit
        if (provider === "provider-strong") {
          return buildSseTextResponse(
            JSON.stringify({
              verdict: "bug",
              summary: "Off-by-one boundary defect.",
              findings: [
                { file: "calc.ts", line: 1, severity: "high", summary: "Returns wrong value." },
              ],
            }),
          );
        }
        if (serialized.includes("Cross-Check high-severity findings")) {
          return buildSseTextResponse("Fixed the high-severity finding.");
        }
        if (serialized.includes("Create calc.ts returning 42") && !serialized.includes("call-w-2")) {
          return buildSseToolCallResponse("call-w-2", "write", {
            path: "calc.ts",
            content: "export const ans = 41;\n",
          });
        }
        return buildSseTextResponse("Wrote calc.ts.");
      },
    });

    const dataDir = mkdtempSync(join(tmpdir(), "batten-mm-data-"));
    const workDir = mkdtempSync(join(tmpdir(), "batten-mm-work-"));
    const providersDir = join(dataDir, "providers");
    mkdirSync(providersDir, { recursive: true });
    writeTomlProfile(providersDir, "provider-fast", `${mockLlm.url}fast/v1`, "deepseek/deepseek-v4.1-flash");
    writeTomlProfile(providersDir, "provider-strong", `${mockLlm.url}strong/v1`, "gpt-6.3-astra");

    // Initialize a git repo with a failing verify check so Smart escalation fires deterministically.
    Bun.spawnSync(["git", "-C", workDir, "init"]);
    Bun.spawnSync(["git", "-C", workDir, "config", "user.email", "test@example.com"]);
    Bun.spawnSync(["git", "-C", workDir, "config", "user.name", "Test"]);
    writeFileSync(join(workDir, "README.md"), "# test\n", "utf8");
    Bun.spawnSync(["git", "-C", workDir, "add", "."]);
    Bun.spawnSync(["git", "-C", workDir, "commit", "-m", "init"]);

    const daemon = await startBattenDaemon({
      port: 0,
      hostname: "127.0.0.1",
      dataDirectory: dataDir,
      isolated: true,
      providerDirectories: [providersDir],
      databasePath: join(dataDir, "sessions.sqlite"),
      classifier: () => Promise.resolve(null),
    });

    const headers = { Authorization: `Bearer ${daemon.token}`, "Content-Type": "application/json" };
    const makeThread = async (title: string) => {
      const res = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title, workingDirectory: workDir }),
      });
      const json = (await res.json()) as { thread: { id: string } };
      return json.thread.id;
    };
    const runTurn = async (threadId: string, body: Record<string, unknown>) => {
      const res = await fetch(`${daemon.url}/api/threads/${threadId}/turns?wait=true`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown>;
    };
    const getNodes = async (threadId: string) => {
      const res = await fetch(`${daemon.url}/api/threads/${threadId}/nodes`, { headers });
      return ((await res.json()) as { nodes: Array<{ kind: string; payload: Record<string, unknown> }> }).nodes;
    };

    try {
      // 1) Smart happy path: 0 backup calls, consult_advisor schema present
      scenario = "smart-happy";
      stepCounter = 0;
      calls.length = 0;
      const t1 = await makeThread("Smart happy");
      await runTurn(t1, {
        profileId: "provider-fast",
        model: "deepseek/deepseek-v4.1-flash",
        prompt: "What is 2 + 2?",
        smartMode: true,
      });
      expect(calls.every((c) => c.provider === "provider-fast")).toBe(true);
      expect(calls[0]?.hasAdvisorTool).toBe(true);

      // 2) Single mode keeps consult_advisor OUT of CORE_TOOLS for stable KV cache
      stepCounter = 0;
      calls.length = 0;
      await runTurn(t1, {
        profileId: "provider-fast",
        model: "deepseek/deepseek-v4.1-flash",
        prompt: "Follow up question",
        smartMode: false,
      });
      expect(calls[0]?.hasAdvisorTool).toBe(false);

      // 3) Smart consult_advisor tool invokes backup read-only
      scenario = "smart-advisor";
      stepCounter = 0;
      calls.length = 0;
      const t2 = await makeThread("Smart advisor");
      await runTurn(t2, {
        profileId: "provider-fast",
        model: "deepseek/deepseek-v4.1-flash",
        prompt: "Check retry handling",
        smartMode: true,
      });
      expect(calls.some((c) => c.provider === "provider-strong")).toBe(true);

      // 4) Smart verify-failure escalation fires one-way to provider-strong
      mkdirSync(join(workDir, ".batten"), { recursive: true });
      writeFileSync(
        join(workDir, ".batten", "verify.toml"),
        `[[checks]]\nname = "check-val"\ncommand = [${JSON.stringify(process.execPath)}, "-e", "process.exit(1)"]\nrequired = true\n`,
        "utf8",
      );
      scenario = "smart-escalate";
      stepCounter = 0;
      calls.length = 0;
      const t3 = await makeThread("Smart escalate");
      await runTurn(t3, {
        profileId: "provider-fast",
        model: "deepseek/deepseek-v4.1-flash",
        prompt: "Write app.ts",
        smartMode: true,
      });
      expect(calls.some((c) => c.provider === "provider-strong")).toBe(true);
      const t3Nodes = await getNodes(t3);
      const escalatedAssistant = [...t3Nodes].reverse().find((n) => {
        const receipt = n.payload["receipt"] as { escalation?: { toModel: string } } | undefined;
        return Boolean(receipt?.escalation);
      });
      expect(escalatedAssistant).toBeTruthy();

      // 5) Cross-Check skips pure Q&A (0 checker calls)
      scenario = "cc-qa";
      stepCounter = 0;
      calls.length = 0;
      const t4 = await makeThread("CC QA");
      await runTurn(t4, {
        profileId: "provider-fast",
        model: "deepseek/deepseek-v4.1-flash",
        prompt: "Explain closures",
        crossCheck: true,
        smartMode: false,
      });
      expect(calls.every((c) => c.provider === "provider-fast")).toBe(true);

      // 6) Cross-Check reviews edited diff blindly + triggers 1 targeted auto-fix round
      scenario = "cc-edit";
      stepCounter = 0;
      calls.length = 0;
      const t5 = await makeThread("CC Edit");
      await runTurn(t5, {
        profileId: "provider-fast",
        model: "deepseek/deepseek-v4.1-flash",
        prompt: "Create calc.ts returning 42",
        crossCheck: true,
        smartMode: false,
      });
      const checkerCall = calls.find((c) => c.provider === "provider-strong");
      expect(checkerCall).toBeTruthy();
      expect(checkerCall?.serialized).toContain("Static code review ONLY (blinded)");
      expect(checkerCall?.serialized).not.toContain("Wrote calc.ts.");
      expect(calls.some((c) => c.provider === "provider-fast" && c.serialized.includes("Cross-Check high-severity findings"))).toBe(true);
      const t5Nodes = await getNodes(t5);
      const checkedAssistant = [...t5Nodes].reverse().find((n) => {
        const receipt = n.payload["receipt"] as { crossCheck?: { autoFixed?: boolean } } | undefined;
        return Boolean(receipt?.crossCheck);
      });
      expect((checkedAssistant?.payload["receipt"] as { crossCheck?: { autoFixed?: boolean } })?.crossCheck?.autoFixed).toBe(true);
    } finally {
      await daemon.close();
      mockLlm.stop(true);
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
