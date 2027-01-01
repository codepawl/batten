import { describe, expect, test } from "bun:test";
import { AutoApprovalEngine } from "@batten/core";
import type { RuntimeProfile, ThreadEvent } from "@batten/protocol";
import type { JsonRpcNotification, JsonRpcServerRequest, JsonRpcStdioClient } from "../json-rpc-stdio";
import { AcpInstance } from "./instance";
import { dispatchAcpNotification } from "./notifications";
import { parseUsageRecord, pickOptionId } from "./protocol";

const TEST_PROFILE: RuntimeProfile = {
  id: "acp-test",
  label: "ACP Test",
  driver: "acp",
  command: ["mock"],
  envKeys: [],
  defaultModel: "gemini-helium",
  models: ["gemini-helium"],
  supportedEfforts: ["low", "medium", "high"],
  defaultMode: "auto",
  enabled: true,
  capabilities: {
    streaming: true,
    fork: false,
    hooks: false,
    mcpHttp: false,
    images: false,
    reasoningEffort: true,
    resume: true,
  },
};

function createFakeClient(
  onRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>,
) {
  let notificationHandler: ((n: JsonRpcNotification) => void) | null = null;
  let serverRequestHandler: ((r: JsonRpcServerRequest) => void) | null = null;
  const responses: Array<{ id: number | string; result: unknown }> = [];
  const client = {
    onNotification(handler: (n: JsonRpcNotification) => void) {
      notificationHandler = handler;
      return () => {
        notificationHandler = null;
      };
    },
    onServerRequest(handler: (r: JsonRpcServerRequest) => void) {
      serverRequestHandler = handler;
    },
    async request(method: string, params: Record<string, unknown>) {
      return await onRequest(method, params);
    },
    notify() {},
    respond(id: number | string, result: unknown) {
      responses.push({ id, result });
    },
    respondError() {},
    dispose() {},
  } as unknown as JsonRpcStdioClient;

  return {
    client,
    responses,
    emitNotification(n: JsonRpcNotification) {
      notificationHandler?.(n);
    },
    async emitServerRequest(r: JsonRpcServerRequest) {
      serverRequestHandler?.(r);
      await Bun.sleep(10);
    },
  };
}

describe("ACP adapter hardening", () => {
  test("parseUsageRecord rejects NaN/Infinity and clamps negative finite counts to 0", () => {
    expect(parseUsageRecord({ inputTokens: Number.NaN, outputTokens: Number.POSITIVE_INFINITY })).toBeNull();
    expect(parseUsageRecord({ inputTokens: Number.NEGATIVE_INFINITY, outputTokens: 10 })).toEqual({
      inputTokens: 0,
      outputTokens: 10,
      cachedTokens: 0,
    });
    expect(
      parseUsageRecord({ inputTokens: -5, outputTokens: 12.9, cachedReadTokens: Number.NaN }),
    ).toEqual({
      inputTokens: 0,
      outputTokens: 12,
      cachedTokens: 0,
    });
    expect(parseUsageRecord({ inputTokens: 100, outputTokens: 20, cachedTokens: 40 })).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cachedTokens: 40,
    });
  });

  test("pickOptionId never escalates allow_once to allow_always", () => {
    expect(
      pickOptionId([{ optionId: "perm", kind: "allow_always" }], "allow", "allow_once"),
    ).toBeNull();
    expect(
      pickOptionId(
        [
          { optionId: "perm", kind: "allow_always" },
          { optionId: "once", kind: "allow_once" },
        ],
        "allow",
        "allow_once",
      ),
    ).toBe("once");
    expect(
      pickOptionId([{ optionId: "once", kind: "allow_once" }], "allow", "allow_always"),
    ).toBe("once");
    expect(
      pickOptionId([{ optionId: "deny", kind: "reject_once" }], "reject", "reject_once"),
    ).toBe("deny");
  });

  test("dispatchAcpNotification applies config_option_update even when no turn is active", () => {
    let applied: Array<Record<string, unknown>> | undefined;
    dispatchAcpNotification(
      {
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "config_option_update",
            configOptions: [{ id: "model", currentValue: "gemini-4-neon" }],
          },
        },
      },
      {
        activeTurn: null,
        lastTurnMeta: null,
        applyConfigOptions(configOptions) {
          applied = configOptions;
        },
      },
    );
    expect(applied).toEqual([{ id: "model", currentValue: "gemini-4-neon" }]);
  });

  test("handleServerRequest fails closed with reject_once when no turn is active", async () => {
    const fake = createFakeClient(async (method) => {
      if (method === "session/new") return { sessionId: "s-1" };
      return {};
    });
    const instance = new AcpInstance(TEST_PROFILE, fake.client, new AutoApprovalEngine());
    await instance.initializeSession("/repo");
    await fake.emitServerRequest({
      id: 99,
      method: "session/request_permission",
      params: {
        sessionId: "s-1",
        toolCall: { toolCallId: "tc-stray", name: "bash", rawInput: { command: "echo hi" } },
        options: [
          { optionId: "allow-id", kind: "allow_once" },
          { optionId: "reject-id", kind: "reject_once" },
        ],
      },
    });
    expect(fake.responses).toEqual([
      { id: 99, result: { outcome: { outcome: "selected", optionId: "reject-id" } } },
    ]);
  });

  test("startTurn rejects concurrent turns without clobbering active turn", async () => {
    let releasePrompt!: () => void;
    const promptGate = new Promise<void>((resolve) => {
      releasePrompt = resolve;
    });
    const fake = createFakeClient(async (method) => {
      if (method === "session/new") return { sessionId: "s-1" };
      if (method === "session/prompt") {
        await promptGate;
        return { stopReason: "end_turn" };
      }
      return {};
    });
    const instance = new AcpInstance(TEST_PROFILE, fake.client, new AutoApprovalEngine());
    await instance.initializeSession("/repo");

    const events: ThreadEvent[] = [];
    const firstTurn = instance.startTurn(
      { threadId: "t1", branchId: "main", prompt: "first", workingDirectory: "/repo" },
      (ev) => events.push(ev),
    );
    await Bun.sleep(10);
    await expect(
      instance.startTurn(
        { threadId: "t2", branchId: "main", prompt: "second", workingDirectory: "/repo" },
        () => {},
      ),
    ).rejects.toThrow("ACP turn already in progress");

    releasePrompt();
    await firstTurn;
    expect(events.some((ev) => ev.type === "turn_completed" && ev.status === "completed")).toBe(true);
  });

  test("startTurn does not commit lastSystemPromptAppend until session/prompt succeeds", async () => {
    const prompts: string[] = [];
    let attempt = 0;
    const fake = createFakeClient(async (method, params) => {
      if (method === "session/new") return { sessionId: "s-1" };
      if (method === "session/prompt") {
        attempt += 1;
        const blocks = params["prompt"] as Array<{ text: string }>;
        prompts.push(blocks[0]?.text ?? "");
        if (attempt === 1) {
          throw new Error("transient failure");
        }
        return { stopReason: "end_turn" };
      }
      return {};
    });
    const instance = new AcpInstance(TEST_PROFILE, fake.client, new AutoApprovalEngine());
    await instance.initializeSession("/repo");

    await instance.startTurn(
      {
        threadId: "t1",
        branchId: "main",
        prompt: "hello 1",
        systemPromptAppend: "Extra system guidance",
        workingDirectory: "/repo",
      },
      () => {},
    );
    await instance.startTurn(
      {
        threadId: "t1",
        branchId: "main",
        prompt: "hello 2",
        systemPromptAppend: "Extra system guidance",
        workingDirectory: "/repo",
      },
      () => {},
    );
    await instance.startTurn(
      {
        threadId: "t1",
        branchId: "main",
        prompt: "hello 3",
        systemPromptAppend: "Extra system guidance",
        workingDirectory: "/repo",
      },
      () => {},
    );

    expect(prompts[0]).toContain("[System note]\nExtra system guidance");
    expect(prompts[1]).toContain("[System note]\nExtra system guidance");
    expect(prompts[2]).not.toContain("[System note]");
  });
});
