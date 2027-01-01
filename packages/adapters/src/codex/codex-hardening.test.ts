import { describe, expect, test } from "bun:test";
import { AutoApprovalEngine } from "@batten/core";
import type { RuntimeProfile, ThreadEvent } from "@batten/protocol";
import type { JsonRpcNotification, JsonRpcServerRequest, JsonRpcStdioClient } from "../json-rpc-stdio";
import { CodexRpcInstance } from "./instance";
import { dispatchCodexNotification } from "./notifications";
import { countPatchDiffStats, extractCodexApprovalContext } from "./protocol";

const TEST_PROFILE: RuntimeProfile = {
  id: "codex-test",
  label: "Codex Test",
  driver: "codex-rpc",
  command: ["mock"],
  envKeys: [],
  defaultModel: "gpt-6.3-astra",
  models: ["gpt-6.3-astra"],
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
      await Bun.sleep(15);
    },
  };
}

describe("Codex RPC adapter hardening", () => {
  test("countPatchDiffStats counts +++/-- content lines while skipping diff headers", () => {
    const patch = [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,3 +1,3 @@",
      "---count;",
      "+++count;",
      "-oldLine();",
      "+newLine();",
    ].join("\n");
    expect(countPatchDiffStats(patch)).toEqual({ additions: 2, deletions: 2 });
  });

  test("extractCodexApprovalContext parses MCP elicitation tool names and command paths", () => {
    expect(
      extractCodexApprovalContext("mcpServer/elicitation/request", {
        serverName: "workspace-fast",
        message: 'Allow the workspace-fast MCP server to run tool "ws_search"?',
      }),
    ).toEqual({
      toolName: "workspace-fast.ws_search",
      mcpToolName: "ws_search",
      command: "",
      cwd: null,
      targetPaths: [],
    });

    expect(
      extractCodexApprovalContext("item/fileChange/requestApproval", {
        grantRoot: "/repo",
        fileChanges: { "/repo/src/a.ts": {} },
      }).targetPaths,
    ).toEqual(["/repo", "/repo/src/a.ts"]);
  });

  test("mcpServer/elicitation/request allows read-only MCP in plan mode and declines mutating MCP", async () => {
    let releaseTurn!: () => void;
    const fake = createFakeClient(async (method) => {
      if (method === "thread/start") return { thread: { id: "thr-1" } };
      if (method === "turn/start") return { turn: { id: "ct-1" } };
      return {};
    });
    const instance = new CodexRpcInstance(TEST_PROFILE, fake.client, new AutoApprovalEngine());
    await instance.initializeSession("/repo");
    const turnPromise = instance.startTurn(
      {
        threadId: "t1",
        branchId: "main",
        prompt: "search",
        workingDirectory: "/repo",
        mode: "plan",
        readOnly: true,
      },
      () => {},
    );
    await Bun.sleep(10);

    await fake.emitServerRequest({
      id: 10,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: "thr-1",
        turnId: "ct-1",
        serverName: "workspace-fast",
        mode: "form",
        message: 'Allow the workspace-fast MCP server to run tool "ws_search"?',
        requestedSchema: { type: "object", properties: {} },
      },
    });
    await fake.emitServerRequest({
      id: 11,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: "thr-1",
        turnId: "ct-1",
        serverName: "ops",
        mode: "form",
        message: 'Allow the ops MCP server to run tool "deploy_prod"?',
        requestedSchema: { type: "object", properties: {} },
      },
    });

    releaseTurn = () =>
      fake.emitNotification({
        method: "turn/completed",
        params: { threadId: "thr-1", turn: { id: "ct-1", status: "completed" } },
      });
    releaseTurn();
    await turnPromise;

    expect(fake.responses).toEqual([
      { id: 10, result: { action: "accept", content: {} } },
      { id: 11, result: { action: "decline", content: null } },
    ]);
  });

  test("fails closed on missing turn or mismatched threadId/turnId and rejects concurrent turns", async () => {
    const fake = createFakeClient(async (method) => {
      if (method === "thread/start") return { thread: { id: "thr-1" } };
      if (method === "turn/start") return { turn: { id: "ct-1" } };
      return {};
    });
    const instance = new CodexRpcInstance(TEST_PROFILE, fake.client, new AutoApprovalEngine());
    await instance.initializeSession("/repo");

    await fake.emitServerRequest({
      id: 1,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thr-1", command: "rm -rf /" },
    });
    expect(fake.responses[0]).toEqual({ id: 1, result: { decision: "decline" } });

    const turnPromise = instance.startTurn(
      { threadId: "t1", branchId: "main", prompt: "go", workingDirectory: "/repo" },
      () => {},
    );
    await Bun.sleep(10);

    await expect(
      instance.startTurn(
        { threadId: "t2", branchId: "main", prompt: "overlap", workingDirectory: "/repo" },
        () => {},
      ),
    ).rejects.toThrow("Codex turn already in progress");

    await fake.emitServerRequest({
      id: 2,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "wrong-thr", turnId: "ct-1", command: "ls" },
    });
    await fake.emitServerRequest({
      id: 3,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thr-1", turnId: "wrong-turn", command: "ls" },
    });
    expect(fake.responses[1]).toEqual({ id: 2, result: { decision: "decline" } });
    expect(fake.responses[2]).toEqual({ id: 3, result: { decision: "decline" } });

    fake.emitNotification({
      method: "turn/completed",
      params: { threadId: "thr-1", turn: { id: "ct-1", status: "completed" } },
    });
    await turnPromise;
  });

  test("allow_task responds with single-use accept and never escalates to acceptForSession", async () => {
    const fake = createFakeClient(async (method) => {
      if (method === "thread/start") return { thread: { id: "thr-1" } };
      if (method === "turn/start") return { turn: { id: "ct-1" } };
      return {};
    });
    const instance = new CodexRpcInstance(TEST_PROFILE, fake.client, new AutoApprovalEngine());
    await instance.initializeSession("/repo");

    let approvalId = "";
    const turnPromise = instance.startTurn(
      { threadId: "t1", branchId: "main", prompt: "push", workingDirectory: "/repo", mode: "ask" },
      (ev) => {
        if (ev.type === "approval_requested") {
          approvalId = ev.request.approvalId;
        }
      },
    );
    await Bun.sleep(10);

    const reqPromise = fake.emitServerRequest({
      id: 20,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thr-1", turnId: "ct-1", command: "git push origin main" },
    });
    await Bun.sleep(20);
    expect(approvalId.length).toBeGreaterThan(0);
    await instance.resolveApproval({
      approvalId,
      action: "allow_task",
      decidedBy: "user",
      decidedAt: new Date().toISOString(),
    });
    await reqPromise;

    fake.emitNotification({
      method: "turn/completed",
      params: { threadId: "thr-1", turn: { id: "ct-1", status: "completed" } },
    });
    await turnPromise;

    expect(fake.responses).toEqual([{ id: 20, result: { decision: "accept" } }]);
  });

  test("ignores mismatched turn/completed and prevents duplicate turn_completed events", () => {
    const events: ThreadEvent[] = [];
    const activeTurn = {
      threadId: "t1",
      branchId: "main",
      turnId: "local-1",
      codexTurnId: "ct-1",
      workingDirectory: "/repo",
      mode: "auto" as const,
      additionalDirectories: [],
      onEvent: (ev: ThreadEvent) => events.push(ev),
      resolveDone: () => {},
      completedEmitted: false,
      latestUsage: null,
      subagentStarts: new Map(),
    };
    dispatchCodexNotification(
      {
        method: "turn/completed",
        params: { threadId: "thr-1", turn: { id: "ct-other", status: "completed" } },
      },
      { vendorSessionId: "thr-1", activeTurn, onCompletedTurnId: () => {} },
    );
    expect(events).toHaveLength(0);

    dispatchCodexNotification(
      {
        method: "turn/completed",
        params: { threadId: "thr-1", turn: { id: "ct-1", status: "completed" } },
      },
      { vendorSessionId: "thr-1", activeTurn, onCompletedTurnId: () => {} },
    );
    dispatchCodexNotification(
      {
        method: "turn/completed",
        params: { threadId: "thr-1", turn: { id: "ct-1", status: "completed" } },
      },
      { vendorSessionId: "thr-1", activeTurn, onCompletedTurnId: () => {} },
    );
    expect(events.filter((e) => e.type === "turn_completed")).toHaveLength(1);
  });
});
