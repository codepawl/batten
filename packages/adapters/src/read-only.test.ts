import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutoApprovalEngine } from "@batten/core";
import type { RuntimeProfile, ThreadEvent } from "@batten/protocol";
import {
  AcpDriver,
  CodexRpcDriver,
  NativeLlmDriver,
  type NativeLlmTransport,
} from "./index";

const MOCK_ACP_READ_ONLY_SCRIPT = `
const decoder = new TextDecoder();
let remainder = "";
let capturedMode = null;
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
        sessionId: "acp-ro-1",
        models: { currentModelId: "gemini-4-neon", availableModels: [] },
        configOptions: [{ id: "mode", currentValue: "auto", options: [{ value: "plan" }, { value: "auto" }] }],
      },
    });
    return;
  }
  if (message.method === "session/set_config_option") {
    if (message.params.configId === "mode") {
      capturedMode = message.params.value;
    }
    send({ id: message.id, result: { configOptions: [] } });
    return;
  }
  if (message.method === "session/prompt") {
    const readPerm = await askServer("session/request_permission", {
      sessionId: message.params.sessionId,
      toolCall: {
        toolCallId: "tc-read",
        name: "read_file",
        kind: "read",
        rawInput: { path: "src/index.ts" },
      },
      options: [
        { optionId: "allow_once", kind: "allow_once" },
        { optionId: "reject_once", kind: "reject_once" },
      ],
    });
    const bashPerm = await askServer("session/request_permission", {
      sessionId: message.params.sessionId,
      toolCall: {
        toolCallId: "tc-bash",
        name: "bash",
        kind: "execute",
        rawInput: { command: "bun test" },
      },
      options: [
        { optionId: "allow_once", kind: "allow_once" },
        { optionId: "reject_once", kind: "reject_once" },
      ],
    });
    const editPerm = await askServer("session/request_permission", {
      sessionId: message.params.sessionId,
      toolCall: {
        toolCallId: "tc-edit",
        name: "edit_file",
        kind: "edit",
        rawInput: { path: "src/index.ts" },
      },
      options: [
        { optionId: "allow_once", kind: "allow_once" },
        { optionId: "reject_once", kind: "reject_once" },
      ],
    });
    send({
      method: "session/update",
      params: {
        sessionId: message.params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: JSON.stringify({
              mode: capturedMode,
              read: readPerm?.outcome?.optionId,
              bash: bashPerm?.outcome?.optionId,
              edit: editPerm?.outcome?.optionId,
            }),
          },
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

const MOCK_CODEX_READ_ONLY_SCRIPT = `
const decoder = new TextDecoder();
let remainder = "";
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
    send({ id: message.id, result: { userAgent: "mock-codex" } });
    return;
  }
  if (message.method === "model/list") {
    send({ id: message.id, result: { data: [] } });
    return;
  }
  if (message.method === "thread/start") {
    send({ id: message.id, result: { thread: { id: "codex-ro-1" } } });
    return;
  }
  if (message.method === "turn/start") {
    send({ id: message.id, result: { turn: { id: "codex-turn-ro" } } });
    const cmdApproval = await askServer("item/commandExecution/requestApproval", {
      threadId: message.params.threadId,
      turnId: "codex-turn-ro",
      itemId: "item-cmd",
      command: "bun test",
    });
    const fileApproval = await askServer("item/fileChange/requestApproval", {
      threadId: message.params.threadId,
      turnId: "codex-turn-ro",
      itemId: "item-file",
      grantRoot: "src/index.ts",
    });
    send({
      method: "item/agentMessage/delta",
      params: {
        threadId: message.params.threadId,
        turnId: "codex-turn-ro",
        itemId: "msg-1",
        delta: JSON.stringify({
          approvalPolicy: message.params.approvalPolicy,
          cmd: cmdApproval?.decision,
          file: fileApproval?.decision,
        }),
      },
    });
    send({
      method: "turn/completed",
      params: {
        threadId: message.params.threadId,
        turn: { id: "codex-turn-ro", status: "completed" },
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

describe("Cross-driver readOnly enforcement", () => {
  test("AcpDriver sets plan mode and hard-denies bash/edit even with alwaysAllow", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-ro-acp-"));
    const scriptPath = join(tempDir, "acp-ro.ts");
    writeFileSync(scriptPath, MOCK_ACP_READ_ONLY_SCRIPT, "utf8");

    const approvalEngine = new AutoApprovalEngine({
      initialAlwaysAllowedKeys: ["prefix:bun test", "tool:edit_file"],
    });
    const driver = new AcpDriver({ approvalEngine });
    const instance = await driver.createInstance(
      {
        id: "agy-ro",
        label: "ACP RO",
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
      { workingDirectory: tempDir },
    );

    try {
      const events: ThreadEvent[] = [];
      await instance.startTurn(
        {
          threadId: "t-acp-ro",
          branchId: "main",
          prompt: "audit",
          mode: "auto",
          readOnly: true,
          workingDirectory: tempDir,
        },
        (event) => events.push(event),
      );
      expect(events.filter((e) => e.type === "approval_requested")).toHaveLength(0);
      const text = events
        .filter((e) => e.type === "text_delta")
        .map((e) => e.delta)
        .join("");
      expect(JSON.parse(text)).toEqual({
        mode: "plan",
        read: "allow_once",
        bash: "reject_once",
        edit: "reject_once",
      });
    } finally {
      await instance.dispose();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("CodexRpcDriver sets approvalPolicy untrusted and declines bash/fileChange even with alwaysAllow", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-ro-codex-"));
    const scriptPath = join(tempDir, "codex-ro.ts");
    writeFileSync(scriptPath, MOCK_CODEX_READ_ONLY_SCRIPT, "utf8");

    const approvalEngine = new AutoApprovalEngine({
      initialAlwaysAllowedKeys: ["prefix:bun test", "tool:file_change"],
    });
    const driver = new CodexRpcDriver({ approvalEngine });
    const instance = await driver.createInstance(
      {
        id: "codex-ro",
        label: "Codex RO",
        driver: "codex-rpc",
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
      { workingDirectory: tempDir },
    );

    try {
      const events: ThreadEvent[] = [];
      await instance.startTurn(
        {
          threadId: "t-codex-ro",
          branchId: "main",
          prompt: "audit",
          mode: "auto",
          readOnly: true,
          workingDirectory: tempDir,
        },
        (event) => events.push(event),
      );
      expect(events.filter((e) => e.type === "approval_requested")).toHaveLength(0);
      const text = events
        .filter((e) => e.type === "text_delta")
        .map((e) => e.delta)
        .join("");
      expect(JSON.parse(text)).toEqual({
        approvalPolicy: "untrusted",
        cmd: "decline",
        file: "decline",
      });
    } finally {
      await instance.dispose();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("NativeLlmDriver restricts tools with focus+readOnly and blocks hallucinated bash/write calls", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-ro-native-"));
    writeFileSync(join(tempDir, "sample.ts"), "export const x = 1;\n", "utf8");

    let step = 0;
    const seenToolNames: string[][] = [];
    const transport: NativeLlmTransport = {
      async complete(request) {
        seenToolNames.push(request.tools.map((tool) => tool.name));
        step += 1;
        if (step === 1) {
          return {
            text: "",
            reasoning: "",
            toolCalls: [
              { id: "call-read", name: "read", arguments: { path: "sample.ts" } },
              { id: "call-bash", name: "bash", arguments: { command: "bun test" } },
              {
                id: "call-write",
                name: "write",
                arguments: { path: "evil.ts", content: "bad" },
              },
            ],
            usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
          };
        }
        return {
          text: "done",
          reasoning: "",
          toolCalls: [],
          usage: { inputTokens: 5, outputTokens: 2, cachedTokens: 0 },
        };
      },
    };

    const approvalEngine = new AutoApprovalEngine({
      initialAlwaysAllowedKeys: ["prefix:bun test", "tool:write"],
    });
    const profile: RuntimeProfile = {
      id: "native-ro",
      label: "Native RO",
      driver: "native-llm",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiFormat: "openai",
      envKeys: [],
      defaultModel: "test-model",
      models: ["test-model"],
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
    };

    const driver = new NativeLlmDriver({ transport, approvalEngine });
    const instance = await driver.createInstance(profile, { workingDirectory: tempDir });

    try {
      const events: ThreadEvent[] = [];
      await instance.startTurn(
        {
          threadId: "t-native-ro",
          branchId: "main",
          prompt: "audit",
          mode: "auto",
          readOnly: true,
          focus: true,
          workingDirectory: tempDir,
        },
        (event) => events.push(event),
      );
      expect(seenToolNames[0]).toEqual(["glob", "grep", "read"]);
      expect(events.filter((e) => e.type === "approval_requested")).toHaveLength(0);
      const finished = events.filter((e) => e.type === "tool_finished");
      expect(finished).toHaveLength(3);
      expect(finished.find((e) => e.type === "tool_finished" && e.callId === "call-read")?.status).toBe("ok");
      expect(finished.find((e) => e.type === "tool_finished" && e.callId === "call-bash")?.status).toBe("blocked");
      expect(finished.find((e) => e.type === "tool_finished" && e.callId === "call-write")?.status).toBe("blocked");
    } finally {
      await instance.dispose();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("NativeLlmDriver enforces readOnly even when approvalEngine is omitted", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-ro-native-no-engine-"));
    writeFileSync(join(tempDir, "sample.ts"), "export const y = 2;\n", "utf8");

    let step = 0;
    const transport: NativeLlmTransport = {
      async complete() {
        step += 1;
        if (step === 1) {
          return {
            text: "",
            reasoning: "",
            toolCalls: [
              { id: "c1", name: "read", arguments: { path: "sample.ts" } },
              { id: "c2", name: "bash", arguments: { command: "echo hi" } },
            ],
            usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 },
          };
        }
        return {
          text: "done",
          reasoning: "",
          toolCalls: [],
          usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 },
        };
      },
    };

    const driver = new NativeLlmDriver({ transport });
    const instance = await driver.createInstance(
      {
        id: "native-ro-no-engine",
        label: "Native RO No Engine",
        driver: "native-llm",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiFormat: "openai",
        envKeys: [],
        defaultModel: "test-model",
        models: ["test-model"],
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
      { workingDirectory: tempDir },
    );

    try {
      const events: ThreadEvent[] = [];
      await instance.startTurn(
        {
          threadId: "t-ro-no-eng",
          branchId: "main",
          prompt: "audit",
          readOnly: true,
          workingDirectory: tempDir,
        },
        (event) => events.push(event),
      );
      const finished = events.filter((e) => e.type === "tool_finished");
      expect(finished.find((e) => e.type === "tool_finished" && e.callId === "c1")?.status).toBe("ok");
      expect(finished.find((e) => e.type === "tool_finished" && e.callId === "c2")?.status).toBe("blocked");
    } finally {
      await instance.dispose();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
