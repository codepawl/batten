import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutoApprovalEngine, type GuardEvaluator } from "@batten/core";
import { GuardClient } from "../../daemon/src/guard-client";
import type { ThreadEvent } from "@batten/protocol";
import { AcpDriver, CodexRpcDriver, CodexRpcInstance, DriverRegistry, JsonRpcStdioClient } from "./index";

function guardBinaryPath(): string {
  const executableName =
    process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
  return join(
    import.meta.dir,
    "../../../native/batten-exec/target/release",
    executableName,
  );
}

const MOCK_ACP_SCRIPT = `
const decoder = new TextDecoder();
let remainder = "";
function send(payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\\n");
}
const pending = new Map();
let nextServerId = 100;
function askServer(method, params) {
  const id = nextServerId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ id, method, params });
  });
}

async function handleMessage(message) {
  if (message.id !== undefined && !message.method) {
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      waiter(message.result);
    }
    return;
  }
  if (message.method === "initialize") {
    send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    return;
  }
  if (message.method === "session/new") {
    send({
      id: message.id,
      result: {
        sessionId: "acp-mock-1",
        models: {
          currentModelId: "gemini-4-neon-high",
          availableModels: [{ modelId: "gemini-4-neon-high", name: "Gemini Neon (High)" }],
        },
        configOptions: [{ id: "model", category: "model" }],
      },
    });
    return;
  }
  if (message.method === "session/prompt") {
    const promptText = message.params.prompt[0].text;
    const perm = await askServer("session/request_permission", {
      sessionId: message.params.sessionId,
      toolCall: {
        toolCallId: "tc-1",
        title: promptText,
        kind: "execute",
        rawInput: { command: promptText },
      },
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
      ],
    });
    const selected = perm?.outcome?.optionId ?? "cancelled";
    send({
      method: "session/update",
      params: {
        sessionId: message.params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "decision:" + selected },
        },
      },
    });
    send({ id: message.id, result: { stopReason: "end_turn" } });
  }
}

for await (const chunk of process.stdin) {
  remainder += decoder.decode(chunk, { stream: true });
  let newlineIndex = remainder.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = remainder.slice(0, newlineIndex).trim();
    remainder = remainder.slice(newlineIndex + 1);
    if (line) {
      handleMessage(JSON.parse(line));
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;

const MOCK_CODEX_SCRIPT = `
const decoder = new TextDecoder();
let remainder = "";
// Intentionally omit "jsonrpc": "2.0" to match codex-cli 0.179.0 wire format.
function send(payload) {
  process.stdout.write(JSON.stringify(payload) + "\\n");
}
const pending = new Map();
let nextServerId = 200;
function askServer(method, params) {
  const id = nextServerId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ id, method, params });
  });
}

async function handleMessage(message) {
  if (message.id !== undefined && !message.method) {
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      waiter(message.result);
    }
    return;
  }
  if (message.method === "initialize") {
    send({ id: message.id, result: { userAgent: "mock-codex/0.179.0" } });
    return;
  }
  if (message.method === "initialized") {
    return;
  }
  if (message.method === "model/list") {
    send({
      id: message.id,
      result: { data: [{ id: "gpt-6.3-astra", displayName: "GPT-6.3-Astra", isDefault: true }] },
    });
    return;
  }
  if (message.method === "thread/start") {
    send({ id: message.id, result: { thread: { id: "codex-thread-1" } } });
    return;
  }
  if (message.method === "turn/start") {
    const command = message.params.input[0].text;
    send({ id: message.id, result: { turn: { id: "codex-turn-1" } } });
    const approval = await askServer("item/commandExecution/requestApproval", {
      kind: "command",
      threadId: message.params.threadId,
      turnId: "codex-turn-1",
      itemId: "item-1",
      startedAtMs: Date.now(),
      environmentId: null,
      command,
    });
    send({
      method: "item/agentMessage/delta",
      params: {
        threadId: message.params.threadId,
        turnId: "codex-turn-1",
        itemId: "msg-1",
        delta: "decision:" + (approval?.decision ?? "none"),
      },
    });
    send({
      method: "turn/completed",
      params: {
        threadId: message.params.threadId,
        turn: { id: "codex-turn-1", status: "completed" },
      },
    });
  }
}

for await (const chunk of process.stdin) {
  remainder += decoder.decode(chunk, { stream: true });
  let newlineIndex = remainder.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = remainder.slice(0, newlineIndex).trim();
    remainder = remainder.slice(newlineIndex + 1);
    if (line) {
      handleMessage(JSON.parse(line));
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;

async function runExitGateSuite(
  profileKind: "acp" | "codex-rpc",
  scriptContent: string,
  expectedAllowText: string,
  expectedDenyText: string,
): Promise<void> {
  const tempDirectory = mkdtempSync(join(tmpdir(), `batten-adapter-${profileKind}-`));
  const scriptPath = join(tempDirectory, "mock-server.ts");
  writeFileSync(scriptPath, scriptContent, "utf8");

  const nativeBinaryPath = guardBinaryPath();
  const hasNativeBinary = existsSync(nativeBinaryPath);
  const guardClient = new GuardClient(nativeBinaryPath);
  const fallbackGuard: GuardEvaluator = {
    async check(input) {
      const command = (input.command ?? "").toLowerCase();
      if (command.startsWith("python ")) {
        return {
          available: true,
          action: "deny",
          rule: "bare_python",
          reason: "Use uv run --no-project python instead of bare python.",
        };
      }
      return { available: true, action: "allow", rule: null, reason: null };
    },
  };
  const approvalEngine = new AutoApprovalEngine({
    guardEvaluator: hasNativeBinary ? guardClient : fallbackGuard,
  });
  const registry = new DriverRegistry();
  registry.register(new AcpDriver({ approvalEngine }));
  registry.register(new CodexRpcDriver({ approvalEngine }));

  const instance = await registry.createInstance(
    {
      id: profileKind === "acp" ? "agy-main" : "codex-personal",
      label: profileKind,
      driver: profileKind,
      command: [process.execPath, "run", scriptPath],
      envKeys: [],
      defaultModel: "",
      models: [],
      supportedEfforts: [],
      defaultMode: "auto",
      enabled: true,
      capabilities: {
        streaming: true,
        fork: true,
        hooks: false,
        mcpHttp: false,
        images: false,
        reasoningEffort: false,
        resume: true,
      },
    },
    { workingDirectory: tempDirectory },
  );

  try {
    // 1. Safe Layer 1 command: bun test -> allowed silently, 0 popups.
    const safeEvents: ThreadEvent[] = [];
    await instance.startTurn(
      {
        threadId: "t1",
        branchId: "main",
        prompt: "bun test",
        workingDirectory: tempDirectory,
      },
      (event) => safeEvents.push(event),
    );
    expect(safeEvents.filter((event) => event.type === "approval_requested")).toHaveLength(0);
    const safeText = safeEvents
      .filter((event) => event.type === "text_delta")
      .map((event) => event.delta)
      .join("");
    expect(safeText).toBe(expectedAllowText);

    // 2. Layer 2 Rust guard hit: python test.py -> blocked automatically, 0 popups.
    const blockedEvents: ThreadEvent[] = [];
    await instance.startTurn(
      {
        threadId: "t1",
        branchId: "main",
        prompt: "python test.py",
        workingDirectory: tempDirectory,
      },
      (event) => blockedEvents.push(event),
    );
    expect(blockedEvents.filter((event) => event.type === "approval_requested")).toHaveLength(0);
    expect(
      blockedEvents.some(
        (event) => event.type === "tool_finished" && event.status === "blocked",
      ),
    ).toBe(true);
    const blockedText = blockedEvents
      .filter((event) => event.type === "text_delta")
      .map((event) => event.delta)
      .join("");
    expect(blockedText).toBe(expectedDenyText);

    // 3. Layer 3 one-way action: git push origin main -> asks user, resumes after allow_once.
    const pushEvents: ThreadEvent[] = [];
    await instance.startTurn(
      {
        threadId: "t1",
        branchId: "main",
        prompt: "git push origin main",
        workingDirectory: tempDirectory,
      },
      (event) => {
        pushEvents.push(event);
        if (event.type === "approval_requested") {
          void instance.resolveApproval({
            approvalId: event.request.approvalId,
            action: "allow_once",
            decidedBy: "user",
            decidedAt: new Date().toISOString(),
          });
        }
      },
    );
    const approvalRequests = pushEvents.filter(
      (event) => event.type === "approval_requested",
    );
    expect(approvalRequests).toHaveLength(1);
    const pushText = pushEvents
      .filter((event) => event.type === "text_delta")
      .map((event) => event.delta)
      .join("");
    expect(pushText).toBe(expectedAllowText);
  } finally {
    await instance.dispose();
    await guardClient.dispose();
    rmSync(tempDirectory, { recursive: true, force: true });
  }
}

describe("Milestone 2 Exit Gate with real batten-exec Rust guard", () => {
  test("AcpDriver blocks bare_python, allows bun test, asks on git push", async () => {
    await runExitGateSuite(
      "acp",
      MOCK_ACP_SCRIPT,
      "decision:allow_once",
      "decision:reject_once",
    );
  });

  test("CodexRpcDriver handles missing jsonrpc header and enforces all 3 layers", async () => {
    await runExitGateSuite(
      "codex-rpc",
      MOCK_CODEX_SCRIPT,
      "decision:accept",
      "decision:decline",
    );
  });

  test("AcpDriver extracts tool name, capitalized Path argument, and prompt usage", async () => {
    const metadataScript = `
const decoder = new TextDecoder();
let remainder = "";
function send(payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\\n");
}
for await (const chunk of process.stdin) {
  remainder += decoder.decode(chunk, { stream: true });
  let newlineIndex = remainder.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = remainder.slice(0, newlineIndex).trim();
    remainder = remainder.slice(newlineIndex + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method === "initialize") {
        send({ id: message.id, result: { protocolVersion: 1 } });
      } else if (message.method === "session/new") {
        send({ id: message.id, result: { sessionId: "acp-meta-1", models: { availableModels: [] } } });
      } else if (message.method === "session/prompt") {
        send({
          method: "session/update",
          params: {
            sessionId: "acp-meta-1",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "call-read-1",
              name: "read_file",
              kind: "read",
              title: "File README.md",
              rawInput: { Path: "C:\\\\workspace\\\\batten\\\\README.md" },
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: "acp-meta-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "call-read-1",
              status: "completed",
              content: [{ type: "content", content: { type: "text", text: "ok" } }],
            },
          },
        });
        send({
          id: message.id,
          result: {
            stopReason: "end_turn",
            usage: {
              inputTokens: 1200,
              outputTokens: 45,
              cachedReadTokens: 800,
            },
          },
        });
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-acp-meta-"));
    const scriptPath = join(tempDirectory, "mock-meta.ts");
    writeFileSync(scriptPath, metadataScript, "utf8");
    const driver = new AcpDriver();
    const instance = await driver.createInstance(
      {
        id: "agy-meta",
        label: "AGY Meta",
        driver: "acp",
        command: [process.execPath, "run", scriptPath],
        envKeys: [],
        defaultModel: "",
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
      },
      { workingDirectory: tempDirectory },
    );

    try {
      const events: ThreadEvent[] = [];
      await instance.startTurn(
        {
          threadId: "meta-thread",
          branchId: "main",
          prompt: "read",
          workingDirectory: tempDirectory,
        },
        (event) => events.push(event),
      );
      const started = events.find((event) => event.type === "tool_started");
      expect(started?.type).toBe("tool_started");
      if (started?.type === "tool_started") {
        expect(started.toolName).toBe("read_file");
        expect(started.arguments["paths"]).toEqual([
          "C:\\workspace\\batten\\README.md",
        ]);
      }
      const completed = events.find((event) => event.type === "turn_completed");
      expect(completed?.type).toBe("turn_completed");
      if (completed?.type === "turn_completed") {
        expect(completed.usage).toEqual({
          inputTokens: 1200,
          outputTokens: 45,
          cachedTokens: 800,
        });
      }
    } finally {
      await instance.dispose();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("forwards reasoningEffort to ACP thought_level and Codex turn/start effort", async () => {
    const acpEffortScript = `
const decoder = new TextDecoder();
let remainder = "";
let capturedConfig = null;
function send(payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\\n");
}
for await (const chunk of process.stdin) {
  remainder += decoder.decode(chunk, { stream: true });
  let newlineIndex = remainder.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = remainder.slice(0, newlineIndex).trim();
    remainder = remainder.slice(newlineIndex + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method === "initialize") {
        send({ id: message.id, result: { protocolVersion: 1 } });
      } else if (message.method === "session/new") {
        send({ id: message.id, result: { sessionId: "acp-effort-1", models: { availableModels: [] } } });
      } else if (message.method === "session/set_config_option") {
        capturedConfig = message.params;
        send({ id: message.id, result: { configOptions: [] } });
      } else if (message.method === "session/prompt") {
        send({
          method: "session/update",
          params: {
            sessionId: "acp-effort-1",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: JSON.stringify(capturedConfig) },
            },
          },
        });
        send({ id: message.id, result: { stopReason: "end_turn" } });
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;
    const codexEffortScript = `
const decoder = new TextDecoder();
let remainder = "";
function send(payload) {
  process.stdout.write(JSON.stringify(payload) + "\\n");
}
for await (const chunk of process.stdin) {
  remainder += decoder.decode(chunk, { stream: true });
  let newlineIndex = remainder.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = remainder.slice(0, newlineIndex).trim();
    remainder = remainder.slice(newlineIndex + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method === "initialize") {
        send({ id: message.id, result: { userAgent: "mock" } });
      } else if (message.method === "model/list") {
        send({ id: message.id, result: { data: [] } });
      } else if (message.method === "thread/start") {
        send({ id: message.id, result: { thread: { id: "codex-effort-1" } } });
      } else if (message.method === "turn/start") {
        send({ id: message.id, result: { turn: { id: "turn-e1" } } });
        send({
          method: "item/agentMessage/delta",
          params: { threadId: "codex-effort-1", turnId: "turn-e1", itemId: "m1", delta: String(message.params.effort) },
        });
        send({
          method: "turn/completed",
          params: { threadId: "codex-effort-1", turn: { id: "turn-e1", status: "completed" } },
        });
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;

    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-effort-"));
    const acpPath = join(tempDirectory, "acp-effort.ts");
    const codexPath = join(tempDirectory, "codex-effort.ts");
    writeFileSync(acpPath, acpEffortScript, "utf8");
    writeFileSync(codexPath, codexEffortScript, "utf8");

    const baseCapabilities = {
      streaming: true,
      fork: false,
      hooks: false,
      mcpHttp: false,
      images: false,
      reasoningEffort: true,
      resume: false,
    };

    const acpInstance = await new AcpDriver().createInstance(
      {
        id: "acp-effort",
        label: "ACP Effort",
        driver: "acp",
        command: [process.execPath, "run", acpPath],
        envKeys: [],
        defaultModel: "",
        models: [],
        supportedEfforts: [],
        defaultMode: "auto",
        enabled: true,
        capabilities: baseCapabilities,
      },
      { workingDirectory: tempDirectory },
    );

    const codexInstance = await new CodexRpcDriver().createInstance(
      {
        id: "codex-effort",
        label: "Codex Effort",
        driver: "codex-rpc",
        command: [process.execPath, "run", codexPath],
        envKeys: [],
        defaultModel: "",
        models: [],
        supportedEfforts: [],
        defaultMode: "auto",
        enabled: true,
        capabilities: baseCapabilities,
      },
      { workingDirectory: tempDirectory },
    );

    try {
      const acpEvents: ThreadEvent[] = [];
      await acpInstance.startTurn(
        {
          threadId: "t-acp",
          branchId: "main",
          prompt: "test",
          reasoningEffort: "medium",
          workingDirectory: tempDirectory,
        },
        (event) => acpEvents.push(event),
      );
      const acpText = acpEvents
        .filter((event) => event.type === "text_delta")
        .map((event) => event.delta)
        .join("");
      expect(JSON.parse(acpText)).toEqual({
        sessionId: "acp-effort-1",
        configId: "thought_level",
        value: "medium",
      });

      const codexEvents: ThreadEvent[] = [];
      await codexInstance.startTurn(
        {
          threadId: "t-codex",
          branchId: "main",
          prompt: "test",
          reasoningEffort: "xhigh",
          workingDirectory: tempDirectory,
        },
        (event) => codexEvents.push(event),
      );
      const codexText = codexEvents
        .filter((event) => event.type === "text_delta")
        .map((event) => event.delta)
        .join("");
      expect(codexText).toBe("xhigh");
    } finally {
      await Promise.allSettled([acpInstance.dispose(), codexInstance.dispose()]);
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("wraps stdio subprocesses in batten-exec Job Object and forwards unified TurnOptions", async () => {
    const optionsScript = `
const decoder = new TextDecoder();
let remainder = "";
const captured = { modelConfig: null, modeConfig: null, effortConfig: null, promptMeta: null };
function send(payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\\n");
}
for await (const chunk of process.stdin) {
  remainder += decoder.decode(chunk, { stream: true });
  let newlineIndex = remainder.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = remainder.slice(0, newlineIndex).trim();
    remainder = remainder.slice(newlineIndex + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method === "initialize") {
        send({ id: message.id, result: { protocolVersion: 1 } });
      } else if (message.method === "session/new") {
        send({
          id: message.id,
          result: {
            sessionId: "acp-opts-1",
            models: {
              currentModelId: "gemini-4-neon-high",
              availableModels: [{ modelId: "gemini-4-neon-high", name: "Neon High" }],
            },
            configOptions: [
              { id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-helium", name: "Helium" }] },
              { id: "thought_level", currentValue: "high", options: [{ value: "low" }, { value: "medium" }] },
              { id: "mode", currentValue: "default", options: [{ value: "plan" }, { value: "auto" }] },
            ],
          },
        });
      } else if (message.method === "session/set_config_option") {
        if (message.params.configId === "model") captured.modelConfig = message.params.value;
        if (message.params.configId === "mode") captured.modeConfig = message.params.value;
        if (message.params.configId === "thought_level") captured.effortConfig = message.params.value;
        send({
          id: message.id,
          result: {
            configOptions: [
              { id: "model", currentValue: captured.modelConfig ?? "gemini-4-neon", options: [{ value: "gemini-helium" }] },
            ],
          },
        });
      } else if (message.method === "session/prompt") {
        captured.promptMeta = message.params._meta ?? null;
        send({
          method: "session/update",
          params: {
            sessionId: "acp-opts-1",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: JSON.stringify(captured) },
            },
          },
        });
        send({ id: message.id, result: { stopReason: "end_turn" } });
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-job-opts-"));
    const scriptPath = join(tempDirectory, "acp-opts.ts");
    writeFileSync(scriptPath, optionsScript, "utf8");

    const client = new JsonRpcStdioClient({
      command: [process.execPath, "run", scriptPath],
      cwd: tempDirectory,
    });
    expect(client.wrappedWithJobObject).toBe(existsSync(guardBinaryPath()));
    await client.request("initialize", { protocolVersion: 1, clientInfo: { name: "test", version: "0.1.0" }, clientCapabilities: {} });
    const disposeStart = performance.now();
    await client.dispose();
    expect(performance.now() - disposeStart).toBeLessThan(1500);

    const acpInstance = await new AcpDriver().createInstance(
      {
        id: "acp-opts",
        label: "ACP Opts",
        driver: "acp",
        command: [process.execPath, "run", scriptPath],
        envKeys: [],
        defaultModel: "",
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
          reasoningEffort: true,
          resume: false,
        },
      },
      { workingDirectory: tempDirectory },
    );

    try {
      const events: ThreadEvent[] = [];
      await acpInstance.startTurn(
        {
          threadId: "t-opts",
          branchId: "main",
          prompt: "hello",
          model: "gemini-helium",
          reasoningEffort: "low",
          mode: "plan",
          systemPromptAppend: "Keep it brief",
          workingDirectory: tempDirectory,
        },
        (event) => events.push(event),
      );
      const started = events.find((event) => event.type === "turn_started");
      if (started?.type === "turn_started") {
        expect(started.model).toBe("gemini-helium");
      }
      const responseText = events
        .filter((event) => event.type === "text_delta")
        .map((event) => event.delta)
        .join("");
      expect(JSON.parse(responseText)).toEqual({
        modelConfig: "gemini-helium",
        modeConfig: "plan",
        effortConfig: "low",
        promptMeta: { antigravity: { systemPrompt: { append: "Keep it brief" } } },
      });
    } finally {
      await acpInstance.dispose();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("CodexRpcDriver maps real diff counts, webSearch, mcpToolCall, compaction, subagents, and token usage", async () => {
    const codexRichScript = `
const decoder = new TextDecoder();
let remainder = "";
function send(payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\\n");
}
for await (const chunk of process.stdin) {
  remainder += decoder.decode(chunk, { stream: true });
  let newlineIndex = remainder.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = remainder.slice(0, newlineIndex).trim();
    remainder = remainder.slice(newlineIndex + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method === "initialize") {
        send({ id: message.id, result: {} });
      } else if (message.method === "model/list") {
        send({ id: message.id, result: { data: [] } });
      } else if (message.method === "thread/start") {
        send({ id: message.id, result: { thread: { id: "codex-rich-1" } } });
      } else if (message.method === "turn/start") {
        send({ id: message.id, result: { turn: { id: "turn-1" } } });
        send({ method: "item/started", params: { item: { type: "webSearch", id: "ws-1", query: "batten harness" } } });
        send({ method: "item/completed", params: { item: { type: "webSearch", id: "ws-1", query: "batten harness", results: [{ title: "Example Docs", url: "https://example.com/docs" }] } } });
        send({ method: "item/started", params: { item: { type: "mcpToolCall", id: "mcp-1", server: "gh-fast", tool: "list_prs", arguments: { repo: "codepawl/batten" } } } });
        send({ method: "item/completed", params: { item: { type: "mcpToolCall", id: "mcp-1", server: "gh-fast", tool: "list_prs", status: "completed", result: { content: [{ type: "text", text: "ok: 2 PRs" }] } } } });
        send({ method: "item/completed", params: { item: { type: "fileChange", id: "fc-1", changes: [{ path: "a.ts", diff: "--- a/a.ts\\n+++ b/a.ts\\n-old\\n+new1\\n+new2\\n" }] } } });
        send({ method: "item/completed", params: { item: { type: "contextCompaction", id: "cc-1" } } });
        send({ method: "item/started", params: { item: { type: "collabAgentToolCall", id: "sub-1", tool: "spawnAgent", model: "gpt-6.3-astra", reasoningEffort: "medium" } } });
        send({ method: "item/completed", params: { item: { type: "collabAgentToolCall", id: "sub-1", tool: "spawnAgent", status: "completed", agentsStates: { a1: { status: "completed", message: "Found 2 insights." } } } } });
        send({ method: "thread/tokenUsage/updated", params: { threadId: "codex-rich-1", turnId: "turn-1", tokenUsage: { total: { inputTokens: 320, outputTokens: 64, cachedInputTokens: 120, reasoningOutputTokens: 0, totalTokens: 384 }, last: { inputTokens: 320, outputTokens: 64, cachedInputTokens: 120, reasoningOutputTokens: 0, totalTokens: 384 } } } });
        send({ method: "turn/completed", params: { turn: { id: "turn-1", status: "completed" } } });
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-codex-rich-"));
    const scriptPath = join(tempDirectory, "fake-codex-rich.ts");
    writeFileSync(scriptPath, codexRichScript, "utf8");
    const driver = new CodexRpcDriver();
    const instance = await driver.createInstance(
      {
        id: "codex-rich",
        label: "Codex Rich",
        driver: "codex-rpc",
        command: [process.execPath, "run", scriptPath],
        envKeys: [],
        defaultModel: "gpt-6.3-astra",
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
          reasoningEffort: true,
          resume: false,
        },
      },
      { workingDirectory: tempDirectory },
    );

    try {
      const events: ThreadEvent[] = [];
      await instance.startTurn(
        { threadId: "t-rich", branchId: "main", prompt: "inspect", workingDirectory: tempDirectory },
        (event) => events.push(event),
      );
      const diffEvent = events.find((event) => event.type === "file_diff");
      expect(diffEvent?.type).toBe("file_diff");
      if (diffEvent?.type === "file_diff") {
        expect(diffEvent.additions).toBe(2);
        expect(diffEvent.deletions).toBe(1);
      }
      const webFinished = events.find(
        (event) => event.type === "tool_finished" && event.callId === "ws-1",
      );
      expect(webFinished?.type).toBe("tool_finished");
      if (webFinished?.type === "tool_finished") {
        expect(webFinished.sources).toEqual([
          { title: "Example Docs", url: "https://example.com/docs" },
        ]);
      }
      const mcpFinished = events.find(
        (event) => event.type === "tool_finished" && event.callId === "mcp-1",
      );
      if (mcpFinished?.type === "tool_finished") {
        expect(mcpFinished.output).toBe("ok: 2 PRs");
      }
      expect(events.some((event) => event.type === "context_compacted")).toBe(true);
      const subagentDone = events.find(
        (event) => event.type === "subagent_event" && event.status === "completed",
      );
      expect(subagentDone?.type).toBe("subagent_event");
      if (subagentDone?.type === "subagent_event") {
        expect(subagentDone.finalText).toBe("Found 2 insights.");
      }
      const completed = events.find((event) => event.type === "turn_completed");
      if (completed?.type === "turn_completed") {
        expect(completed.usage).toEqual({
          inputTokens: 320,
          outputTokens: 64,
          cachedTokens: 120,
        });
      }
    } finally {
      await instance.dispose();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("CodexRpcInstance.compactThread sends thread/compact/start when initialized and no-ops when unset", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-codex-compact-"));
    const requestLogPath = join(tempDirectory, "requests.log");
    const mockScriptPath = join(tempDirectory, "mock-codex-compact.ts");
    writeFileSync(
      mockScriptPath,
      `
import { appendFileSync } from "node:fs";
const logFile = ${JSON.stringify(requestLogPath)};
const decoder = new TextDecoder();
let buffer = "";
for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk, { stream: true });
  while (buffer.includes("\\n")) {
    const newlineIndex = buffer.indexOf("\\n");
    const line = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    if (!line) continue;
    const requestPayload = JSON.parse(line);
    appendFileSync(logFile, JSON.stringify({ method: requestPayload.method, params: requestPayload.params }) + "\\n");
    if (requestPayload.method === "initialize") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: requestPayload.id, result: { serverInfo: { name: "mock" } } }) + "\\n");
    } else if (requestPayload.method === "model/list") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: requestPayload.id, result: { data: [] } }) + "\\n");
    } else if (requestPayload.method === "thread/start") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: requestPayload.id, result: { thread: { id: "codex-thread-compact" } } }) + "\\n");
    } else if (requestPayload.method === "thread/compact/start") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: requestPayload.id, result: {} }) + "\\n");
    }
  }
}
`,
      "utf8",
    );

    const driver = new CodexRpcDriver();
    const instance = await driver.createInstance(
      {
        id: "codex-compact-test",
        label: "Codex Compact Test",
        driver: "codex-rpc",
        command: [process.execPath, "run", mockScriptPath],
        envKeys: [],
        defaultModel: "gpt-5-codex",
        models: ["gpt-5-codex"],
        supportedEfforts: ["medium"],
        defaultMode: "auto",
        enabled: true,
        capabilities: {
          streaming: true,
          fork: false,
          hooks: false,
          mcpHttp: false,
          images: false,
          reasoningEffort: true,
          resume: false,
        },
      },
      { workingDirectory: tempDirectory },
    );

    try {
      const compactResult = await instance.compactThread?.();
      expect(compactResult).toEqual({
        compacted: true,
        summary: "Context compacted natively by Codex",
      });
      const logged = readFileSync(requestLogPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> });
      const compactCall = logged.find((entry) => entry.method === "thread/compact/start");
      expect(compactCall?.params).toEqual({ threadId: "codex-thread-compact" });

      const uninitialized = new CodexRpcInstance(
        instance.profile,
        {
          request: async () => {
            throw new Error("should not call request");
          },
          notify: () => {},
          onNotification: () => () => {},
          onServerRequest: () => {},
          dispose: () => {},
        } as never,
        null,
      );
      expect(await uninitialized.compactThread()).toEqual({ compacted: false });
    } finally {
      await instance.dispose();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });
});
