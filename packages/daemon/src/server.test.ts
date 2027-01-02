import { describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutoApprovalEngine, TraceBus } from "@batten/core";
import type { RuntimeDriver } from "@batten/protocol";
import { GuardClient } from "./guard-client";
import {
  buildInitialHistoryFromBranchNodes,
  buildTurnSystemPromptAppend,
  resolvePromptSkillDirectives,
  startBattenDaemon,
} from "./server";

async function removeTempDirectory(targetDirectory: string): Promise<void> {
  const maxAttempts = 20;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      rmSync(targetDirectory, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      const retryable = code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY";
      if (!retryable || attempt === maxAttempts) {
        throw error;
      }
      await Bun.sleep(100);
    }
  }
}

const MOCK_DAEMON_ACP = `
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
        send({ id: message.id, result: { sessionId: "daemon-acp-1", models: { availableModels: [] } } });
      } else if (message.method === "session/prompt") {
        send({
          method: "session/update",
          params: {
            sessionId: "daemon-acp-1",
            update: {
              sessionUpdate: "agent_thought_chunk",
              content: { type: "text", text: "Checking README first." },
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: "daemon-acp-1",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "call-1",
              name: "read_file",
              kind: "read",
              rawInput: { Path: "README.md" },
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: "daemon-acp-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "call-1",
              status: "completed",
              title: "README.md",
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: "daemon-acp-1",
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello from mock driver" } },
          },
        });
        send({
          id: message.id,
          result: {
            stopReason: "end_turn",
            usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50 },
          },
        });
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;

describe("@batten/daemon HTTP and WebSocket auth", () => {
  test("enforces CSWSH, CORS, 2-step auth, full turn persistence, CRUD, export, and FTS cleanup", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-"));
    const providersDirectory = join(tempDirectory, "providers");
    const mockScriptPath = join(tempDirectory, "mock-acp.ts");
    mkdirSync(providersDirectory, { recursive: true });
    writeFileSync(mockScriptPath, MOCK_DAEMON_ACP, "utf8");
    writeFileSync(
      join(providersDirectory, "mock-acp.toml"),
      [
        'id = "mock-acp"',
        'label = "Mock ACP"',
        'driver = "acp"',
        `command = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(mockScriptPath)}]`,
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [
        join(import.meta.dir, "../../../templates/providers"),
        providersDirectory,
      ],
      quotaCollector: async () => [],
    });

    try {
      const unauthHealthResponse = await fetch(`${daemon.url}/api/health`);
      expect(unauthHealthResponse.status).toBe(200);
      const unauthHealthJson = (await unauthHealthResponse.json()) as Record<string, unknown>;
      expect(unauthHealthJson).toEqual({
        ok: true,
        version: "0.1.0",
        authRequired: true,
      });
      expect("providersCount" in unauthHealthJson).toBe(false);
      expect("drivers" in unauthHealthJson).toBe(false);
      expect("defaultScratchDirectory" in unauthHealthJson).toBe(false);
      expect("buildId" in unauthHealthJson).toBe(false);

      const preflightOk = await fetch(`${daemon.url}/api/threads`, {
        method: "OPTIONS",
        headers: { Origin: daemon.url },
      });
      expect(preflightOk.status).toBe(204);
      expect(preflightOk.headers.get("access-control-allow-origin")).toBe(daemon.url);

      const evilOrigin = await fetch(`${daemon.url}/api/health`, {
        headers: { Origin: "https://evil.example" },
      });
      expect(evilOrigin.status).toBe(403);

      const unauthThreads = await fetch(`${daemon.url}/api/threads`);
      expect(unauthThreads.status).toBe(401);

      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${daemon.token}`,
          Origin: daemon.url,
        },
      });
      expect(sessionResponse.status).toBe(200);
      const setCookie = sessionResponse.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Strict");
      const cookiePair = setCookie.split(";")[0] ?? "";

      const healthResponse = await fetch(`${daemon.url}/api/health`, {
        headers: { Cookie: cookiePair },
      });
      expect(healthResponse.status).toBe(200);
      const healthJson = (await healthResponse.json()) as {
        ok: boolean;
        authRequired: boolean;
        providersCount: number;
        drivers: string[];
      };
      expect(healthJson.ok).toBe(true);
      expect(healthJson.authRequired).toBe(false);
      expect(healthJson.providersCount).toBeGreaterThanOrEqual(1);
      expect(healthJson.drivers).toContain("acp");
      expect(healthJson.drivers).toContain("codex-rpc");

      const providersResponse = await fetch(`${daemon.url}/api/providers`, {
        headers: { Cookie: cookiePair },
      });
      const providersJson = (await providersResponse.json()) as {
        templates: unknown[];
        statuses: Array<{ profile: { id: string }; ready: boolean }>;
      };
      expect(providersJson.templates).toHaveLength(9);
      expect(providersJson.statuses.length).toBe(healthJson.providersCount);
      expect(providersJson.statuses.some((entry) => entry.profile.id === "mock-acp")).toBe(true);
      expect(providersJson.statuses.some((entry) => entry.profile.id === "openai-api")).toBe(
        Boolean(process.env["OPENAI_API_KEY"]?.trim()),
      );

      const ticketResponse = await fetch(`${daemon.url}/api/auth/ws-ticket`, {
        method: "POST",
        headers: { Cookie: cookiePair, Origin: daemon.url },
      });
      const ticketJson = (await ticketResponse.json()) as {
        ticket: string;
        expiresInMs: number;
      };
      expect(ticketJson.expiresInMs).toBe(30000);

      const wsUrl = `${daemon.url.replace("http://", "ws://")}/ws?ticket=${ticketJson.ticket}`;
      const helloMessage = await new Promise<string>((resolve, reject) => {
        const socket = new WebSocket(wsUrl);
        socket.onmessage = (event) => {
          const text = String(event.data);
          socket.close();
          resolve(text);
        };
        socket.onerror = () => reject(new Error("WebSocket failed"));
      });
      expect(helloMessage).toContain("daemon_hello");

      const replayResponse = await fetch(`${daemon.url}/ws?ticket=${ticketJson.ticket}`);
      expect(replayResponse.status).toBe(401);

      const createThreadResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers: {
          Cookie: cookiePair,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Daemon API thread",
          workingDirectory: tempDirectory,
        }),
      });
      expect(createThreadResponse.status).toBe(201);
      const created = (await createThreadResponse.json()) as {
        thread: { id: string; activeBranchId: string };
      };

      const turnResponse = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}/turns?wait=true`,
        {
          method: "POST",
          headers: {
            Cookie: cookiePair,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            profileId: "mock-acp",
            prompt: "say hi",
          }),
        },
      );
      expect(turnResponse.status).toBe(200);
      const turnJson = (await turnResponse.json()) as {
        ok: boolean;
        assistantText: string;
        usage: { inputTokens: number };
      };
      expect(turnJson.ok).toBe(true);
      expect(turnJson.assistantText).toBe("Hello from mock driver");
      expect(turnJson.usage.inputTokens).toBe(100);

      // Verify full turn persistence: user_message, tool_call, tool_result, assistant_message.
      const nodesJson = (await (
        await fetch(`${daemon.url}/api/threads/${created.thread.id}/nodes`, {
          headers: { Cookie: cookiePair },
        })
      ).json()) as { nodes: Array<{ kind: string; payload: Record<string, unknown> }> };
      expect(nodesJson.nodes.map((node) => node.kind)).toEqual([
        "user_message",
        "tool_call",
        "tool_result",
        "assistant_message",
      ]);
      expect(nodesJson.nodes[3]?.payload["reasoning"]).toBe("Checking README first.");

      const detailResponse = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}`,
        { headers: { Cookie: cookiePair } },
      );
      expect(detailResponse.status).toBe(200);

      const renameResponse = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}`,
        {
          method: "PATCH",
          headers: { Cookie: cookiePair, "content-type": "application/json" },
          body: JSON.stringify({ title: "Renamed daemon thread" }),
        },
      );
      expect(renameResponse.status).toBe(200);
      const renamedJson = (await renameResponse.json()) as {
        thread: { title: string };
      };
      expect(renamedJson.thread.title).toBe("Renamed daemon thread");

      const missingRename = await fetch(`${daemon.url}/api/threads/nonexistent-id`, {
        method: "PATCH",
        headers: { Cookie: cookiePair, "content-type": "application/json" },
        body: JSON.stringify({ title: "Nope" }),
      });
      expect(missingRename.status).toBe(404);

      const metricsResponse = await fetch(`${daemon.url}/api/debug/metrics`, {
        headers: { Cookie: cookiePair },
      });
      expect(metricsResponse.status).toBe(200);
      const metricsJson = (await metricsResponse.json()) as {
        ok: boolean;
        guard: { totalChecks: number };
        traces: { totalEmitted: number; countsByKind: Record<string, number> };
      };
      expect(metricsJson.ok).toBe(true);
      expect(metricsJson.traces.countsByKind["driver_turn"]).toBeGreaterThanOrEqual(1);

      const tracesResponse = await fetch(
        `${daemon.url}/api/debug/traces?kind=driver_turn&threadId=${created.thread.id}`,
        { headers: { Cookie: cookiePair } },
      );
      expect(tracesResponse.status).toBe(200);
      const tracesJson = (await tracesResponse.json()) as {
        traces: Array<{ kind: string; outcome?: string }>;
      };
      expect(tracesJson.traces.length).toBeGreaterThanOrEqual(1);
      expect(tracesJson.traces[0]?.outcome).toBe("completed");

      const usageResponse = await fetch(`${daemon.url}/api/usage?window=7d`, {
        headers: { Cookie: cookiePair },
      });
      expect(usageResponse.status).toBe(200);
      const usageJson = (await usageResponse.json()) as {
        window: string;
        totals: { turns: number; inputTokens: number; outputTokens: number; cachedTokens: number; totalTokens: number };
        providers: Array<{ profileId: string; sharePercent: number; totalTokens: number }>;
        recent: Array<{ threadId: string; durationMs: number | null; totalTokens: number }>;
      };
      expect(usageJson.window).toBe("7d");
      expect(usageJson.totals.turns).toBe(1);
      expect(usageJson.totals.inputTokens).toBe(100);
      expect(usageJson.totals.outputTokens).toBe(20);
      expect(usageJson.totals.cachedTokens).toBe(50);
      expect(usageJson.totals.totalTokens).toBe(120);
      expect(usageJson.providers[0]?.profileId).toBe("mock-acp");
      expect(usageJson.providers[0]?.sharePercent).toBe(100);
      expect(usageJson.recent[0]?.threadId).toBe(created.thread.id);
      expect(typeof usageJson.recent[0]?.durationMs).toBe("number");

      const exportResponse = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}/export?format=md`,
        { headers: { Cookie: cookiePair } },
      );
      expect(exportResponse.status).toBe(200);
      const markdown = await exportResponse.text();
      expect(markdown).toContain("Tool: `read_file`");
      expect(markdown).toContain("<details><summary>Thinking</summary>");
      expect(markdown).toContain("_Tokens: 100in/20out (50 cached)_");

      const searchBefore = (await (
        await fetch(`${daemon.url}/api/search?q=mock`, {
          headers: { Cookie: cookiePair },
        })
      ).json()) as { hits: unknown[] };
      expect(searchBefore.hits.length).toBeGreaterThanOrEqual(1);

      const deleteResponse = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}`,
        { method: "DELETE", headers: { Cookie: cookiePair } },
      );
      expect(deleteResponse.status).toBe(200);

      const missingNodes = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}/nodes`,
        { headers: { Cookie: cookiePair } },
      );
      expect(missingNodes.status).toBe(404);

      const missingFork = await fetch(
        `${daemon.url}/api/threads/${created.thread.id}/fork`,
        {
          method: "POST",
          headers: { Cookie: cookiePair, "content-type": "application/json" },
          body: JSON.stringify({ fromNodeId: "x", label: "y" }),
        },
      );
      expect(missingFork.status).toBe(404);

      const searchAfter = (await (
        await fetch(`${daemon.url}/api/search?q=mock`, {
          headers: { Cookie: cookiePair },
        })
      ).json()) as { hits: unknown[] };
      expect(searchAfter.hits).toHaveLength(0);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("returns 409 Conflict when two turns overlap on the same thread branch", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-race-"));
    const providersDirectory = join(tempDirectory, "providers");
    const slowScriptPath = join(tempDirectory, "slow-acp.ts");
    mkdirSync(providersDirectory, { recursive: true });
    writeFileSync(
      slowScriptPath,
      `
const decoder = new TextDecoder();
let remainder = "";
function send(payload) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\\n"); }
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
        send({ id: message.id, result: { sessionId: "slow-1", models: { availableModels: [] } } });
      } else if (message.method === "session/prompt") {
        setTimeout(() => send({ id: message.id, result: { stopReason: "end_turn" } }), 250);
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`,
      "utf8",
    );
    writeFileSync(
      join(providersDirectory, "slow-acp.toml"),
      [
        'id = "slow-acp"',
        'label = "Slow ACP"',
        'driver = "acp"',
        `command = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(slowScriptPath)}]`,
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [
        join(import.meta.dir, "../../../templates/providers"),
        providersDirectory,
      ],
      quotaCollector: async () => [],
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookiePair = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const created = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: { Cookie: cookiePair, "content-type": "application/json" },
          body: JSON.stringify({ title: "Race test", workingDirectory: tempDirectory }),
        })
      ).json()) as { thread: { id: string } };

      const first = await fetch(`${daemon.url}/api/threads/${created.thread.id}/turns`, {
        method: "POST",
        headers: { Cookie: cookiePair, "content-type": "application/json" },
        body: JSON.stringify({ profileId: "slow-acp", prompt: "first" }),
      });
      expect(first.status).toBe(202);

      const second = await fetch(`${daemon.url}/api/threads/${created.thread.id}/turns`, {
        method: "POST",
        headers: { Cookie: cookiePair, "content-type": "application/json" },
        body: JSON.stringify({ profileId: "slow-acp", prompt: "second" }),
      });
      expect(second.status).toBe(409);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("GuardClient opens circuit after repeated crashes and fails closed", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-guard-cb-"));
    const fakeBinary = join(
      tempDirectory,
      process.platform === "win32" ? "crashing-guard.exe" : "crashing-guard",
    );
    try {
      try {
        linkSync(process.execPath, fakeBinary);
      } catch {
        copyFileSync(process.execPath, fakeBinary);
      }

      const traceBus = new TraceBus();
      const guardClient = new GuardClient(fakeBinary, {
        traceBus,
        requestTimeoutMs: 500,
        maxRespawnsPerWindow: 2,
        respawnWindowMs: 60_000,
      });
      const approvalEngine = new AutoApprovalEngine({ guardEvaluator: guardClient });

      // 1st spawn + 2 allowed respawns fail when bun exits on unknown "guard-server" file.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        let threw = false;
        try {
          await guardClient.check({ tool: "bash", command: "bun test" });
        } catch {
          threw = true;
        }
        expect(threw).toBe(true);
        await Bun.sleep(20);
      }

      // Next attempt hits open circuit breaker and AutoApprovalEngine fails closed to Layer 3.
      const decision = await approvalEngine.evaluate({
        threadId: "cb-thread",
        branchId: "main",
        toolName: "bash",
        command: "bun test",
        workingDirectory: tempDirectory,
      });
      expect(decision.layer).toBe(3);
      expect(decision.rule).toBe("guard_error");
      expect(decision.reason).toContain("circuit open");

      const metrics = guardClient.getMetrics();
      expect(metrics.circuitOpen).toBe(true);
      expect(metrics.respawnCount).toBe(2);
      expect(metrics.errorCount).toBeGreaterThanOrEqual(4);
      expect(
        traceBus.query({ kind: "guard_check" }).some((entry) => entry.outcome === "circuit_open"),
      ).toBe(true);

      await guardClient.dispose();
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("GuardClient serves persistent stdio glob and grep via batten-exec", async () => {
    const exeName = process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
    const nativeBinaryPath = join(
      import.meta.dir,
      "../../../native/batten-exec/target/release",
      exeName,
    );
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-guard-search-"));
    writeFileSync(join(tempDirectory, "alpha.ts"), "export const persistentNeedle = 123;\n", "utf8");
    writeFileSync(join(tempDirectory, ".gitignore"), "ignored.ts\n", "utf8");
    writeFileSync(join(tempDirectory, "ignored.ts"), "export const persistentNeedle = 999;\n", "utf8");

    const guardClient = new GuardClient(nativeBinaryPath, { requestTimeoutMs: 5000 });
    const binaryExists = existsSync(nativeBinaryPath);
    try {
      const globResult = await guardClient.glob({
        root: tempDirectory,
        pattern: "**/*.ts",
        limit: 50,
      });
      const grepResult = await guardClient.grep({
        root: tempDirectory,
        pattern: "persistentNeedle",
        limit: 50,
      });
      const checkResult = await guardClient.check({ tool: "bash", command: "git status" });

      if (binaryExists) {
        expect(globResult.available).toBe(true);
        expect(globResult.files).toEqual(["alpha.ts"]);
        expect(grepResult.available).toBe(true);
        expect(grepResult.matches).toHaveLength(1);
        expect(grepResult.matches[0]).toContain("alpha.ts:1:");
        // Guard check stays healthy over the same stdio subprocess.
        expect(checkResult.available).toBe(true);
        expect(checkResult.action).toBe("allow");
      } else {
        // CI bun-checks jobs without a compiled Rust binary must fall back cleanly.
        expect(globResult.available).toBe(false);
        expect(globResult.files).toEqual([]);
        expect(grepResult.available).toBe(false);
        expect(grepResult.matches).toEqual([]);
        expect(checkResult.available).toBe(false);
      }
    } finally {
      await guardClient.dispose();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("supports auto-worktree, undo-snapshot, bridged fork injection, verify, and critic routes", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-m3b-"));
    const repoDirectory = join(tempDirectory, "repo");
    const nonGitDirectory = join(tempDirectory, "plain");
    const providersDirectory = join(tempDirectory, "providers");
    mkdirSync(repoDirectory, { recursive: true });
    mkdirSync(nonGitDirectory, { recursive: true });
    mkdirSync(providersDirectory, { recursive: true });

    const runGit = (args: string[]) => {
      const result = Bun.spawnSync(["git", "-C", repoDirectory, ...args], {
        stdout: "pipe",
        stderr: "pipe",
      });
      if (result.exitCode !== 0) {
        throw new Error(`git ${args.join(" ")} failed`);
      }
    };
    runGit(["init"]);
    runGit(["config", "user.email", "test@example.com"]);
    runGit(["config", "user.name", "Test User"]);
    writeFileSync(join(repoDirectory, "file.ts"), "export const value = 1;\n", "utf8");
    runGit(["add", "file.ts"]);
    runGit(["commit", "-m", "init"]);

    const mockBridgeScript = join(tempDirectory, "mock-bridge-acp.mjs");
    writeFileSync(
      mockBridgeScript,
      `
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
        send({ id: message.id, result: { sessionId: "bridge-1", models: { availableModels: [] } } });
      } else if (message.method === "session/prompt") {
        const promptText = message.params?.prompt?.[0]?.text ?? "";
        const isCritic = promptText.includes("Static code review ONLY");
        const reply = isCritic
          ? JSON.stringify({ verdict: "bug", summary: "Found bad return.", findings: [{ file: "file.ts", line: 1, severity: "high", summary: "Bad value" }] })
          : promptText.includes("[Batten Context Bridge]") ? "BRIDGED_OK" : "NO_BRIDGE";
        send({ method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: reply } } } });
        send({ id: message.id, result: { stopReason: "end_turn" } });
      } else if (message.id !== undefined) {
        send({ id: message.id, result: {} });
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`,
      "utf8",
    );

    const escapedExec = JSON.stringify(process.execPath);
    const escapedScript = JSON.stringify(mockBridgeScript);
    writeFileSync(
      join(providersDirectory, "bridge-acp.toml"),
      `id = "bridge-acp"\nlabel = "Bridge ACP"\ndriver = "acp"\ncommand = [${escapedExec}, "run", ${escapedScript}]\ndefaultModel = ""\nenabled = true\n`,
      "utf8",
    );

    mkdirSync(join(repoDirectory, ".batten"), { recursive: true });
    writeFileSync(
      join(repoDirectory, ".batten", "verify.toml"),
      `[[checks]]\nname = "smoke"\ncommand = [${escapedExec}, "-e", "console.log('ok')"]\nrequired = true\n`,
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const firstGitThread = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({ title: "Git 1", workingDirectory: repoDirectory }),
        })
      ).json()) as { thread: { id: string; activeBranchId: string }; workspace: { mode: string } };
      expect(firstGitThread.workspace.mode).toBe("direct");

      const omittedModeThread = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({ title: "Git Direct Default", workingDirectory: repoDirectory }),
        })
      ).json()) as { thread: { id: string }; workspace: { mode: string; worktreePath: string | null } };
      expect(omittedModeThread.workspace.mode).toBe("direct");
      expect(omittedModeThread.workspace.worktreePath).toBeNull();

      const secondGitThread = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({
            title: "Git 2",
            workingDirectory: repoDirectory,
            workspaceMode: "auto-worktree",
          }),
        })
      ).json()) as { thread: { id: string }; workspace: { mode: string; worktreePath: string | null } };
      expect(secondGitThread.workspace.mode).toBe("auto-worktree");
      expect(secondGitThread.workspace.worktreePath).not.toBeNull();

      const plainThread = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({ title: "Plain", workingDirectory: nonGitDirectory }),
        })
      ).json()) as { thread: { id: string }; workspace: { mode: string } };
      expect(plainThread.workspace.mode).toBe("undo-snapshot");

      const plainFile = join(nonGitDirectory, "doc.txt");
      writeFileSync(plainFile, "before", "utf8");
      daemon.workspaceManager.captureFileSnapshot(plainThread.thread.id, plainFile);
      writeFileSync(plainFile, "after", "utf8");

      const undoJson = (await (
        await fetch(`${daemon.url}/api/threads/${plainThread.thread.id}/undo`, {
          method: "POST",
          headers: { Cookie: cookie },
        })
      ).json()) as { ok: boolean; restored: string[] };
      expect(undoJson.ok).toBe(true);
      expect(undoJson.restored).toEqual(["doc.txt"]);

      const wsJson = (await (
        await fetch(`${daemon.url}/api/threads/${secondGitThread.thread.id}/workspace`, {
          headers: { Cookie: cookie },
        })
      ).json()) as { workspace: { mode: string } };
      expect(wsJson.workspace.mode).toBe("auto-worktree");

      // Edit file in first Git repo thread, append node, fork with bridge, and verify next turn receives bridge.
      writeFileSync(join(repoDirectory, "file.ts"), "export const value = 999;\n", "utf8");
      const nodeRes = (await (
        await fetch(`${daemon.url}/api/threads/${firstGitThread.thread.id}/nodes`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({
            branchId: firstGitThread.thread.activeBranchId,
            kind: "user_message",
            profileId: "codex-personal",
            payload: { text: "Change value to 999" },
          }),
        })
      ).json()) as { node: { id: string } };

      const forkRes = await fetch(`${daemon.url}/api/threads/${firstGitThread.thread.id}/fork`, {
        method: "POST",
        headers: { Cookie: cookie, "content-type": "application/json" },
        body: JSON.stringify({
          fromNodeId: nodeRes.node.id,
          label: "to-bridge",
          targetProfileId: "bridge-acp",
          switchToNewBranch: true,
        }),
      });
      expect(forkRes.status).toBe(201);
      const forkJson = (await forkRes.json()) as {
        branch: { id: string };
        checkpointNode: { kind: string };
        bridgePacket: { changedFiles: string[] };
      };
      expect(forkJson.checkpointNode.kind).toBe("handoff_checkpoint");
      expect(forkJson.bridgePacket.changedFiles).toContain("file.ts");

      const worktreeForkResponse = await fetch(
        `${daemon.url}/api/threads/${firstGitThread.thread.id}/fork`,
        {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({
            fromNodeId: nodeRes.node.id,
            label: "wt-fork",
            workspaceMode: "auto-worktree",
          }),
        },
      );
      expect(worktreeForkResponse.status).toBe(201);
      const worktreeForkJson = (await worktreeForkResponse.json()) as {
        branch: { id: string };
        thread: { id: string; workingDirectory: string; workspaceMode: string };
        workspace: { mode: string; effectiveDirectory: string };
      };
      expect(worktreeForkJson.workspace.mode).toBe("auto-worktree");
      expect(worktreeForkJson.thread.workspaceMode).toBe("auto-worktree");
      expect(worktreeForkJson.thread.id).not.toBe(firstGitThread.thread.id);
      const clonedNodesResponse = await fetch(
        `${daemon.url}/api/threads/${worktreeForkJson.thread.id}/nodes`,
        { headers: { Cookie: cookie } },
      );
      expect(clonedNodesResponse.status).toBe(200);
      const clonedNodesJson = (await clonedNodesResponse.json()) as {
        nodes: Array<{ kind: string; payload: { text?: string } }>;
      };
      expect(
        clonedNodesJson.nodes.some(
          (entry) => entry.kind === "user_message" && entry.payload.text === "Change value to 999",
        ),
      ).toBe(true);

      const bridgedTurnJson = (await (
        await fetch(`${daemon.url}/api/threads/${firstGitThread.thread.id}/turns?wait=true`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({
            profileId: "bridge-acp",
            branchId: forkJson.branch.id,
            prompt: "continue please",
          }),
        })
      ).json()) as { ok: boolean; assistantText: string };
      expect(bridgedTurnJson.ok).toBe(true);
      expect(bridgedTurnJson.assistantText).toBe("BRIDGED_OK");

      const verifyJson = (await (
        await fetch(`${daemon.url}/api/threads/${firstGitThread.thread.id}/verify`, {
          method: "POST",
          headers: { Cookie: cookie },
        })
      ).json()) as { report: { passed: boolean; configFound: boolean } };
      expect(verifyJson.report.configFound).toBe(true);
      expect(verifyJson.report.passed).toBe(true);

      const criticJson = (await (
        await fetch(`${daemon.url}/api/threads/${firstGitThread.thread.id}/critic`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({ profileId: "bridge-acp", model: "mock", effort: "low" }),
        })
      ).json()) as { review: { verdict: string; findings: Array<{ severity: string }> } };
      expect(criticJson.review.verdict).toBe("bug");
      expect(criticJson.review.findings[0]?.severity).toBe("high");

      await fetch(`${daemon.url}/api/threads/${secondGitThread.thread.id}`, {
        method: "DELETE",
        headers: { Cookie: cookie },
      });
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("M3 Exit Gate: forks diff to native-llm, extends file via edit tool, and syncs MCP drift", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-m3-exit-"));
    const repoDirectory = join(tempDirectory, "repo");
    const providersDirectory = join(tempDirectory, "providers");
    const canonicalMcp = join(tempDirectory, "mcp.json");
    const targetMcp = join(tempDirectory, "target-mcp.json");
    mkdirSync(repoDirectory, { recursive: true });
    mkdirSync(providersDirectory, { recursive: true });

    const runGit = (args: string[]) => {
      const result = Bun.spawnSync(["git", "-C", repoDirectory, ...args], {
        stdout: "pipe",
        stderr: "pipe",
      });
      if (result.exitCode !== 0) {
        throw new Error(`git ${args.join(" ")} failed`);
      }
    };
    runGit(["init"]);
    runGit(["config", "user.email", "test@example.com"]);
    runGit(["config", "user.name", "Test User"]);
    writeFileSync(join(repoDirectory, "index.ts"), "export const step = 1;\n", "utf8");
    runGit(["add", "index.ts"]);
    runGit(["commit", "-m", "init"]);

    let capturedBridge = false;
    let sseCall = 0;
    const mockLlmServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { messages?: Array<{ content?: string }> };
        if (JSON.stringify(body.messages ?? []).includes("[Batten Context Bridge]")) {
          capturedBridge = true;
        }
        sseCall += 1;
        const payload =
          sseCall === 1
            ? [
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: "edit-1",
                            function: {
                              name: "edit",
                              arguments: '{"path":"index.ts","target":"step = 2","replacement":"step = 3"}',
                            },
                          },
                        ],
                      },
                    },
                  ],
                })}`,
                "",
                "data: [DONE]",
              ].join("\n") + "\n\n"
            : [
                `data: ${JSON.stringify({ choices: [{ delta: { content: "NATIVE_EXTENDED" } }] })}`,
                "",
                "data: [DONE]",
              ].join("\n") + "\n\n";
        return new Response(payload, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    writeFileSync(
      join(providersDirectory, "local-native.toml"),
      `id = "local-native"\nlabel = "Local Native"\ndriver = "native-llm"\napiFormat = "openai"\nbaseUrl = "http://127.0.0.1:${mockLlmServer.port}/v1"\ndefaultModel = "mock-local"\nenabled = true\n`,
      "utf8",
    );
    writeFileSync(
      canonicalMcp,
      JSON.stringify({ mcpServers: { alpha: { command: "bun", args: ["a.ts"] } } }),
      "utf8",
    );
    writeFileSync(targetMcp, JSON.stringify({ mcpServers: {} }), "utf8");

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
      mcpCanonicalPath: canonicalMcp,
      mcpTargets: [{ id: "demo", filePath: targetMcp }],
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const created = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({ title: "Advance step", workingDirectory: repoDirectory }),
        })
      ).json()) as { thread: { id: string; activeBranchId: string } };

      const nodeJson = (await (
        await fetch(`${daemon.url}/api/threads/${created.thread.id}/nodes`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({
            branchId: created.thread.activeBranchId,
            kind: "user_message",
            profileId: "codex-personal",
            payload: { text: "Move step from 1 to 2 then 3." },
          }),
        })
      ).json()) as { node: { id: string } };

      // Simulate uncommitted diff left by previous profile.
      writeFileSync(join(repoDirectory, "index.ts"), "export const step = 2;\n", "utf8");

      const forkJson = (await (
        await fetch(`${daemon.url}/api/threads/${created.thread.id}/fork`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({
            fromNodeId: nodeJson.node.id,
            label: "to-native",
            targetProfileId: "local-native",
            switchToNewBranch: true,
          }),
        })
      ).json()) as { branch: { id: string } };

      const turnJson = (await (
        await fetch(`${daemon.url}/api/threads/${created.thread.id}/turns?wait=true`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({
            profileId: "local-native",
            branchId: forkJson.branch.id,
            prompt: "Now change step from 2 to 3.",
          }),
        })
      ).json()) as { ok: boolean; assistantText: string };

      expect(turnJson.ok).toBe(true);
      expect(turnJson.assistantText).toBe("NATIVE_EXTENDED");
      expect(capturedBridge).toBe(true);
      expect(readFileSync(join(repoDirectory, "index.ts"), "utf8")).toBe("export const step = 3;\n");

      const driftBefore = (await (
        await fetch(`${daemon.url}/api/mcp/drift`, { headers: { Cookie: cookie } })
      ).json()) as { report: { allInSync: boolean } };
      expect(driftBefore.report.allInSync).toBe(false);

      const syncJson = (await (
        await fetch(`${daemon.url}/api/mcp/sync`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({ dryRun: false }),
        })
      ).json()) as { results: Array<{ applied: boolean }> };
      expect(syncJson.results[0]?.applied).toBe(true);

      const driftAfter = (await (
        await fetch(`${daemon.url}/api/mcp/drift`, { headers: { Cookie: cookie } })
      ).json()) as { report: { allInSync: boolean } };
      expect(driftAfter.report.allInSync).toBe(true);
    } finally {
      mockLlmServer.stop(true);
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("supports provider CRUD, node pagination, WS delta batching, and idle hibernation resume", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-perf-"));
    const providersDirectory = join(tempDirectory, "providers");
    mkdirSync(providersDirectory, { recursive: true });

    const seenVendorSessionIds: Array<string | undefined> = [];
    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      providerDirectories: [providersDirectory, providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
      wsBatchMs: 25,
      instanceIdleTimeoutMs: 60_000,
    });

    daemon.driverRegistry.register({
      kind: "stream-cli",
      async createInstance(profile, options) {
        seenVendorSessionIds.push(options.vendorSessionId);
        return {
          profile,
          vendorSessionId: options.vendorSessionId ?? "hibernated-sess-42",
          async startTurn(input, onEvent) {
            onEvent({
              type: "turn_started",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId: "t-hib",
              profileId: profile.id,
              model: "m",
              timestamp: new Date().toISOString(),
            });
            onEvent({
              type: "text_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId: "t-hib",
              delta: "ok",
              timestamp: new Date().toISOString(),
            });
            onEvent({
              type: "turn_completed",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId: "t-hib",
              status: "completed",
              timestamp: new Date().toISOString(),
            });
          },
          async cancel() {},
          async resolveApproval() {},
          async dispose() {},
        };
      },
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      // Provider CRUD: POST -> GET -> DELETE
      const createProviderRes = await fetch(`${daemon.url}/api/providers`, {
        method: "POST",
        headers: { Cookie: cookie, "content-type": "application/json" },
        body: JSON.stringify({
          id: "custom-stream",
          label: "Custom Stream",
          driver: "stream-cli",
          command: ["echo", "hi"],
          envKeys: [],
          defaultModel: "m",
          enabled: true,
        }),
      });
      expect(createProviderRes.status).toBe(201);

      const listProviders = (await (
        await fetch(`${daemon.url}/api/providers`, { headers: { Cookie: cookie } })
      ).json()) as { profiles: Array<{ id: string }> };
      expect(listProviders.profiles.some((profile) => profile.id === "custom-stream")).toBe(true);

      // Node pagination
      const created = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({ title: "Perf thread", workingDirectory: tempDirectory }),
        })
      ).json()) as { thread: { id: string; activeBranchId: string } };

      for (let index = 0; index < 4; index += 1) {
        await fetch(`${daemon.url}/api/threads/${created.thread.id}/nodes`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({
            branchId: created.thread.activeBranchId,
            kind: "user_message",
            payload: { text: `msg-${index}` },
          }),
        });
      }

      const paged = (await (
        await fetch(`${daemon.url}/api/threads/${created.thread.id}/nodes?limit=2&offset=1`, {
          headers: { Cookie: cookie },
        })
      ).json()) as { nodes: Array<{ payload: { text: string } }>; totalCount: number };
      expect(paged.totalCount).toBe(4);
      expect(paged.nodes.map((node) => node.payload.text)).toEqual(["msg-1", "msg-2"]);

      // WS delta batching: 5 rapid text_delta events collapse into 1 event_batch flushed by turn_completed
      const ticket = (await (
        await fetch(`${daemon.url}/api/auth/ws-ticket`, {
          method: "POST",
          headers: { Cookie: cookie, Origin: daemon.url },
        })
      ).json()) as { ticket: string };

      const receivedFrames: Array<Record<string, unknown>> = [];
      const socket = new WebSocket(`${daemon.url.replace("http://", "ws://")}/ws?ticket=${ticket.ticket}`);
      await new Promise<void>((resolveOpen, rejectOpen) => {
        socket.onopen = () => resolveOpen();
        socket.onerror = () => rejectOpen(new Error("ws open failed"));
      });
      socket.onmessage = (event) => {
        receivedFrames.push(JSON.parse(String(event.data)) as Record<string, unknown>);
      };
      await Bun.sleep(20);
      for (let index = 0; index < 5; index += 1) {
        daemon.broadcast({ type: "text_delta", delta: `c${index}` });
      }
      daemon.broadcast({ type: "turn_completed", status: "completed" });
      await Bun.sleep(50);
      socket.close();

      const batchFrame = receivedFrames.find((frame) => frame["type"] === "event_batch");
      expect(batchFrame).toBeDefined();
      expect((batchFrame?.["events"] as unknown[]).length).toBe(5);

      // Idle hibernation preserves vendorSessionId across sleep & wake
      await fetch(`${daemon.url}/api/threads/${created.thread.id}/turns?wait=true`, {
        method: "POST",
        headers: { Cookie: cookie, "content-type": "application/json" },
        body: JSON.stringify({ profileId: "custom-stream", prompt: "turn 1" }),
      });

      const hibernatedCount = await daemon.hibernateIdleInstances(Date.now() + 120_000);
      expect(hibernatedCount).toBe(1);

      const metricsAfterHibernate = (await (
        await fetch(`${daemon.url}/api/debug/metrics`, { headers: { Cookie: cookie } })
      ).json()) as { activeInstances: number; hibernatedSessions: number };
      expect(metricsAfterHibernate.activeInstances).toBe(0);
      expect(metricsAfterHibernate.hibernatedSessions).toBe(1);

      await fetch(`${daemon.url}/api/threads/${created.thread.id}/turns?wait=true`, {
        method: "POST",
        headers: { Cookie: cookie, "content-type": "application/json" },
        body: JSON.stringify({ profileId: "custom-stream", prompt: "turn 2" }),
      });
      expect(seenVendorSessionIds).toEqual([undefined, "hibernated-sess-42"]);

      const deleteProviderRes = await fetch(`${daemon.url}/api/providers/custom-stream`, {
        method: "DELETE",
        headers: { Cookie: cookie },
      });
      expect(deleteProviderRes.status).toBe(200);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("supports settings persistence, auto-verify after edit, silent auto-bridge on provider switch, diff, files, and terminal exec", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-m4a-"));
    const repoDirectory = join(tempDirectory, "project");
    const providersDirectory = join(tempDirectory, "providers");
    mkdirSync(join(repoDirectory, ".batten"), { recursive: true });
    mkdirSync(providersDirectory, { recursive: true });

    const runGit = (args: string[]) => {
      Bun.spawnSync(["git", "-C", repoDirectory, ...args], { stdout: "pipe", stderr: "pipe" });
    };
    runGit(["init"]);
    runGit(["config", "user.email", "test@example.com"]);
    runGit(["config", "user.name", "Test User"]);
    writeFileSync(join(repoDirectory, "hello.ts"), "export const answer = 1;\n", "utf8");
    writeFileSync(
      join(repoDirectory, ".batten", "verify.toml"),
      [
        "[[checks]]",
        'name = "smoke"',
        `command = [${JSON.stringify(process.execPath)}, "-e", "console.log('verify-ok')"]`,
        "",
      ].join("\n"),
      "utf8",
    );
    runGit(["add", "hello.ts", ".batten/verify.toml"]);
    runGit(["commit", "-m", "init"]);

    const mockMutateScript = join(tempDirectory, "mock-mutate.mjs");
    writeFileSync(
      mockMutateScript,
      `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const chunks = [];
for await (const chunk of process.stdin) {
  chunks.push(Buffer.from(chunk));
}
const prompt = Buffer.concat(chunks).toString("utf8");
const targetFile = join(process.cwd(), "hello.ts");
writeFileSync(targetFile, "export const answer = 42;\\n", "utf8");
const hasBridge = prompt.includes("[Batten Context Bridge]");
const events = [
  { type: "system", subtype: "init", session_id: "sess-mut-1", model: "mock-m" },
  { type: "assistant", message: { content: [
    { type: "tool_use", id: "c1", name: "edit", input: { file_path: "hello.ts" } },
    { type: "text", text: hasBridge ? "switched-with-bridge" : "edited-initial" }
  ] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", is_error: false, content: "ok" }] } },
  { type: "result", subtype: "success", result: hasBridge ? "switched-with-bridge" : "edited-initial", session_id: "sess-mut-1" }
];
for (const entry of events) {
  process.stdout.write(JSON.stringify(entry) + "\\n");
}
`,
      "utf8",
    );

    for (const providerId of ["mock-alpha", "mock-beta"]) {
      writeFileSync(
        join(providersDirectory, `${providerId}.toml`),
        [
          `id = "${providerId}"`,
          `label = "Mock ${providerId}"`,
          'driver = "stream-cli"',
          `command = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(mockMutateScript)}]`,
          "",
        ].join("\n"),
        "utf8",
      );
    }

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [
        join(import.meta.dir, "../../../templates/providers"),
        providersDirectory,
      ],
      quotaCollector: async () => [],
    });

    try {
      const authRes = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (authRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const getSettings = (await (
        await fetch(`${daemon.url}/api/settings`, { headers: { Cookie: cookie } })
      ).json()) as {
        settings: {
          autoVerifyAfterEdit: boolean;
          theme: string;
          defaultWorkingDirectory: string | null;
        };
      };
      expect(getSettings.settings.autoVerifyAfterEdit).toBe(true);
      expect(getSettings.settings.defaultWorkingDirectory).toBeNull();

      const patchedSettings = (await (
        await fetch(`${daemon.url}/api/settings`, {
          method: "PATCH",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({
            theme: "dark",
            defaultWorkingDirectory: repoDirectory,
            keybindings: { commandPalette: "Mod+Shift+P" },
          }),
        })
      ).json()) as {
        settings: {
          theme: string;
          autoVerifyAfterEdit: boolean;
          defaultWorkingDirectory: string | null;
          keybindings: Record<string, string>;
        };
      };
      expect(patchedSettings.settings.theme).toBe("dark");
      expect(patchedSettings.settings.autoVerifyAfterEdit).toBe(true);
      expect(patchedSettings.settings.defaultWorkingDirectory).toBe(repoDirectory);
      expect(patchedSettings.settings.keybindings).toEqual({ commandPalette: "Mod+Shift+P" });

      const reloadedSettings = (await (
        await fetch(`${daemon.url}/api/settings`, { headers: { Cookie: cookie } })
      ).json()) as {
        settings: {
          defaultWorkingDirectory: string | null;
          keybindings: Record<string, string>;
        };
      };
      expect(reloadedSettings.settings.defaultWorkingDirectory).toBe(repoDirectory);
      expect(reloadedSettings.settings.keybindings).toEqual({ commandPalette: "Mod+Shift+P" });

      const openFolderUnauth = await fetch(`${daemon.url}/api/fs/open-folder`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ directory: repoDirectory }),
      });
      expect(openFolderUnauth.status).toBe(401);

      const openFolderMissing = await fetch(`${daemon.url}/api/fs/open-folder`, {
        method: "POST",
        headers: { Cookie: cookie, "content-type": "application/json" },
        body: JSON.stringify({ directory: join(tempDirectory, "does-not-exist") }),
      });
      expect(openFolderMissing.status).toBe(404);

      const created = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: { Cookie: cookie, "content-type": "application/json" },
          body: JSON.stringify({ title: "M4A live", workingDirectory: repoDirectory }),
        })
      ).json()) as { thread: { id: string } };

      const listRes = (await (
        await fetch(`${daemon.url}/api/threads`, { headers: { Cookie: cookie } })
      ).json()) as { threads: unknown[]; branchesByThread: Record<string, unknown[]> };
      expect(listRes.branchesByThread[created.thread.id]?.length).toBe(1);

      const filesRes = (await (
        await fetch(`${daemon.url}/api/threads/${created.thread.id}/files?q=hello`, {
          headers: { Cookie: cookie },
        })
      ).json()) as { files: string[] };
      expect(filesRes.files).toEqual(["hello.ts"]);

      const ticket = (await (
        await fetch(`${daemon.url}/api/auth/ws-ticket`, {
          method: "POST",
          headers: { Cookie: cookie, Origin: daemon.url },
        })
      ).json()) as { ticket: string };
      const wsEvents: Array<Record<string, unknown>> = [];
      const socket = new WebSocket(`${daemon.url.replace("http://", "ws://")}/ws?ticket=${ticket.ticket}`);
      await new Promise<void>((resolveOpen, rejectOpen) => {
        socket.onopen = () => resolveOpen();
        socket.onerror = () => rejectOpen(new Error("ws failed"));
      });
      socket.onmessage = (event) => {
        wsEvents.push(JSON.parse(String(event.data)) as Record<string, unknown>);
      };

      const turn1 = await fetch(`${daemon.url}/api/threads/${created.thread.id}/turns?wait=true`, {
        method: "POST",
        headers: { Cookie: cookie, "content-type": "application/json" },
        body: JSON.stringify({ profileId: "mock-alpha", prompt: "update answer" }),
      });
      expect(turn1.status).toBe(200);
      const verifyDeadlineMs = Date.now() + 2_500;
      while (
        Date.now() < verifyDeadlineMs &&
        !wsEvents.some((entry) => entry["type"] === "verify_completed")
      ) {
        await Bun.sleep(25);
      }
      expect(wsEvents.some((entry) => entry["type"] === "verify_completed")).toBe(true);

      const diffRes = (await (
        await fetch(`${daemon.url}/api/threads/${created.thread.id}/diff`, {
          headers: { Cookie: cookie },
        })
      ).json()) as { files: Array<{ filePath: string; additions: number }> };
      expect(diffRes.files.some((file) => file.filePath === "hello.ts")).toBe(true);

      const turn2 = await fetch(`${daemon.url}/api/threads/${created.thread.id}/turns?wait=true`, {
        method: "POST",
        headers: { Cookie: cookie, "content-type": "application/json" },
        body: JSON.stringify({ profileId: "mock-beta", prompt: "double check" }),
      });
      expect(turn2.status).toBe(200);
      const turn2Json = (await turn2.json()) as { assistantText: string };
      expect(turn2Json.assistantText).toContain("switched-with-bridge");
      expect(wsEvents.some((entry) => entry["type"] === "handoff_created")).toBe(true);

      const termRes = await fetch(`${daemon.url}/api/threads/${created.thread.id}/terminal/exec`, {
        method: "POST",
        headers: { Cookie: cookie, "content-type": "application/json" },
        body: JSON.stringify({ command: "echo batten-term-ok" }),
      });
      expect(termRes.status).toBe(202);
      const deadlineMs = Date.now() + 5_000;
      let termText = "";
      while (Date.now() < deadlineMs) {
        termText = wsEvents
          .filter((entry) => entry["type"] === "terminal_output")
          .map((entry) => String(entry["chunk"] ?? ""))
          .join("");
        if (termText.includes("batten-term-ok")) {
          break;
        }
        await Bun.sleep(50);
      }
      expect(termText).toContain("batten-term-ok");

      const patchRes = await fetch(`${daemon.url}/api/threads/${created.thread.id}`, {
        method: "PATCH",
        headers: { Cookie: cookie, "content-type": "application/json" },
        body: JSON.stringify({ pinned: true, archived: false }),
      });
      expect(patchRes.status).toBe(200);

      socket.close();
    } finally {
      await daemon.close();
      await removeTempDirectory(tempDirectory);
    }
  }, 15_000);

  test("picks folders via loopback-only POST /api/fs/pick-folder", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-pick-"));
    const providersDirectory = join(tempDirectory, "providers");
    mkdirSync(providersDirectory, { recursive: true });

    let nextPick: string | null = join(tempDirectory, "demo-project");
    let receivedInitial: string | undefined;
    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
      pickFolder: async (initialDirectory) => {
        receivedInitial = initialDirectory;
        return nextPick;
      },
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const unauthResponse = await fetch(`${daemon.url}/api/fs/pick-folder`, {
        method: "POST",
      });
      expect(unauthResponse.status).toBe(401);

      const pickedResponse = await fetch(`${daemon.url}/api/fs/pick-folder`, {
        method: "POST",
        headers: { Cookie: cookie, "content-type": "application/json" },
        body: JSON.stringify({ initialDirectory: tempDirectory }),
      });
      expect(pickedResponse.status).toBe(200);
      const pickedJson = (await pickedResponse.json()) as {
        cancelled: boolean;
        path: string | null;
      };
      expect(receivedInitial).toBe(tempDirectory);
      expect(pickedJson).toEqual({
        cancelled: false,
        path: join(tempDirectory, "demo-project"),
      });

      nextPick = null;
      const cancelledResponse = await fetch(`${daemon.url}/api/fs/pick-folder`, {
        method: "POST",
        headers: { Cookie: cookie },
      });
      expect(cancelledResponse.status).toBe(200);
      const cancelledJson = (await cancelledResponse.json()) as {
        cancelled: boolean;
        path: string | null;
      };
      expect(cancelledJson).toEqual({ cancelled: true, path: null });
      expect(receivedInitial).toBeUndefined();
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("persists signed session cookie across daemon restart and rejects tampering", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-auth-restart-"));
    const otherDirectory = mkdtempSync(join(tmpdir(), "batten-auth-other-"));
    const providersDirectory = join(tempDirectory, "providers");
    mkdirSync(providersDirectory, { recursive: true });

    let cookie = "";
    const daemonOne = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });
    try {
      const sessionResponse = await fetch(`${daemonOne.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemonOne.token}`, Origin: daemonOne.url },
      });
      expect(sessionResponse.status).toBe(200);
      cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      expect(cookie.startsWith("batten_session=v1.")).toBe(true);
    } finally {
      await daemonOne.close();
    }

    const daemonTwo = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });
    const daemonThree = startBattenDaemon({
      port: 0,
      dataDirectory: otherDirectory,
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(otherDirectory, "missing-guard"),
    });
    try {
      const persistedResponse = await fetch(`${daemonTwo.url}/api/threads`, {
        headers: { Cookie: cookie },
      });
      expect(persistedResponse.status).toBe(200);

      const tamperedCookie = `${cookie.slice(0, -1)}${cookie.endsWith("a") ? "b" : "a"}`;
      const tamperedResponse = await fetch(`${daemonTwo.url}/api/threads`, {
        headers: { Cookie: tamperedCookie },
      });
      expect(tamperedResponse.status).toBe(401);

      const wrongDaemonResponse = await fetch(`${daemonThree.url}/api/threads`, {
        headers: { Cookie: cookie },
      });
      expect(wrongDaemonResponse.status).toBe(401);
    } finally {
      await daemonTwo.close();
      await daemonThree.close();
      rmSync(tempDirectory, { recursive: true, force: true });
      rmSync(otherDirectory, { recursive: true, force: true });
    }
  });

  test("creates General scratch workspace when workingDirectory is omitted and appends handoff on folder re-attach", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-general-ws-"));
    const providersDirectory = join(tempDirectory, "providers");
    const targetProjectDir = join(tempDirectory, "attached-project");
    mkdirSync(providersDirectory, { recursive: true });
    mkdirSync(targetProjectDir, { recursive: true });

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });

    try {
      const unauthHealth = await fetch(`${daemon.url}/api/health`);
      expect(unauthHealth.status).toBe(200);
      const unauthHealthJson = (await unauthHealth.json()) as Record<string, unknown>;
      expect(unauthHealthJson["authRequired"]).toBe(true);
      expect(unauthHealthJson["defaultScratchDirectory"]).toBeUndefined();

      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const healthResponse = await fetch(`${daemon.url}/api/health`, {
        headers: { Cookie: cookie },
      });
      expect(healthResponse.status).toBe(200);
      const healthJson = (await healthResponse.json()) as {
        ok: boolean;
        authRequired?: boolean;
        defaultScratchDirectory?: string;
      };
      expect(healthJson.authRequired).toBe(false);
      expect(healthJson.defaultScratchDirectory).toBe(
        join(tempDirectory, "workspaces", "default"),
      );

      const createResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ title: "Quick general chat" }),
      });
      expect(createResponse.status).toBe(201);
      const createdJson = (await createResponse.json()) as {
        thread: { id: string; workingDirectory: string; activeBranchId: string };
      };
      const expectedScratchPath = join(
        realpathSync(tempDirectory),
        "workspaces",
        "default",
      );
      expect(realpathSync(createdJson.thread.workingDirectory)).toBe(
        expectedScratchPath,
      );

      const appendResponse = await fetch(
        `${daemon.url}/api/threads/${createdJson.thread.id}/nodes`,
        {
          method: "POST",
          headers: {
            Cookie: cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            branchId: createdJson.thread.activeBranchId,
            kind: "user_message",
            profileId: "mock-acp",
            payload: { text: "Draft notes before picking a repo" },
          }),
        },
      );
      expect(appendResponse.status).toBe(201);

      const patchResponse = await fetch(
        `${daemon.url}/api/threads/${createdJson.thread.id}`,
        {
          method: "PATCH",
          headers: {
            Cookie: cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({ workingDirectory: targetProjectDir }),
        },
      );
      expect(patchResponse.status).toBe(200);
      const patchedJson = (await patchResponse.json()) as {
        thread: { workingDirectory: string };
      };
      expect(realpathSync(patchedJson.thread.workingDirectory)).toBe(
        realpathSync(targetProjectDir),
      );

      const nodesResponse = await fetch(
        `${daemon.url}/api/threads/${createdJson.thread.id}/nodes`,
        { headers: { Cookie: cookie } },
      );
      expect(nodesResponse.status).toBe(200);
      const nodesJson = (await nodesResponse.json()) as {
        nodes: Array<{ kind: string; payload: Record<string, unknown> }>;
      };
      const handoff = nodesJson.nodes.find((node) => node.kind === "handoff_checkpoint");
      expect(handoff).toBeDefined();
      expect(handoff?.payload["directoryChanged"]).toBe(true);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("returns cached provider plan quotas on /api/usage and bypasses cache on refresh=true", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-usage-quota-"));
    const providersDirectory = join(tempDirectory, "providers");
    mkdirSync(providersDirectory, { recursive: true });
    let collectorCalls = 0;

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
      quotaCollector: async () => {
        collectorCalls += 1;
        return [
          {
            profileId: "agy-main",
            displayName: "Antigravity",
            driver: "acp",
            ready: true,
            status: "available",
            planLabel: null,
            reason: null,
            fetchedAt: new Date().toISOString(),
            buckets: [
              {
                id: "gemini-5h",
                groupLabel: "Gemini Models",
                label: "5-hour limit",
                remainingPercent: collectorCalls === 1 ? 82 : 79,
                resetAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
                disabled: false,
                note: null,
              },
            ],
          },
          {
            profileId: "openai-api",
            displayName: "OpenAI API",
            driver: "native-llm",
            ready: false,
            status: "not_configured",
            planLabel: null,
            reason: "Missing OPENAI_API_KEY",
            fetchedAt: new Date().toISOString(),
            buckets: [],
          },
        ];
      },
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const firstResponse = await fetch(`${daemon.url}/api/usage?window=7d`, {
        headers: { Cookie: cookie },
      });
      expect(firstResponse.status).toBe(200);
      const firstJson = (await firstResponse.json()) as {
        quotas: Array<{ profileId: string; status: string; buckets: Array<{ remainingPercent: number }> }>;
      };
      expect(collectorCalls).toBe(1);
      expect(firstJson.quotas[0]?.buckets[0]?.remainingPercent).toBe(82);
      expect(firstJson.quotas[1]?.status).toBe("not_configured");

      const cachedResponse = await fetch(`${daemon.url}/api/usage?window=7d`, {
        headers: { Cookie: cookie },
      });
      expect(cachedResponse.status).toBe(200);
      expect(collectorCalls).toBe(1);

      const refreshedResponse = await fetch(`${daemon.url}/api/usage?window=7d&refresh=true`, {
        headers: { Cookie: cookie },
      });
      expect(refreshedResponse.status).toBe(200);
      const refreshedJson = (await refreshedResponse.json()) as {
        quotas: Array<{ buckets: Array<{ remainingPercent: number }> }>;
      };
      expect(collectorCalls).toBe(2);
      expect(refreshedJson.quotas[0]?.buckets[0]?.remainingPercent).toBe(79);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("lists known projects excluding scratch dir and inspects git vs non-git folders", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-projects-"));
    const providersDirectory = join(tempDirectory, "providers");
    const gitDirectory = join(tempDirectory, "sample-git-project");
    const plainDirectory = join(tempDirectory, "sample-plain-folder");
    mkdirSync(providersDirectory, { recursive: true });
    mkdirSync(gitDirectory, { recursive: true });
    mkdirSync(plainDirectory, { recursive: true });

    Bun.spawnSync(["git", "-C", gitDirectory, "init", "-b", "main"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    Bun.spawnSync(["git", "-C", gitDirectory, "config", "user.email", "test@example.com"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    Bun.spawnSync(["git", "-C", gitDirectory, "config", "user.name", "Test User"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    writeFileSync(join(gitDirectory, "README.md"), "# sample\n", "utf8");
    Bun.spawnSync(["git", "-C", gitDirectory, "add", "README.md"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    Bun.spawnSync(["git", "-C", gitDirectory, "commit", "-m", "initial commit"], {
      stdout: "pipe",
      stderr: "pipe",
    });

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
      quotaCollector: async () => [],
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const scratchCreate = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json", Origin: daemon.url },
        body: JSON.stringify({ title: "General scratch" }),
      });
      expect(scratchCreate.status).toBe(201);

      const gitThreadCreate = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json", Origin: daemon.url },
        body: JSON.stringify({ title: "Git project thread", workingDirectory: gitDirectory }),
      });
      expect(gitThreadCreate.status).toBe(201);

      const projectsResponse = await fetch(`${daemon.url}/api/projects`, {
        headers: { Cookie: cookie },
      });
      expect(projectsResponse.status).toBe(200);
      const projectsJson = (await projectsResponse.json()) as {
        projects: Array<{ path: string; name: string; isGitRepo: boolean; source: string }>;
      };
      const scratchPath = join(
        realpathSync(tempDirectory),
        "workspaces",
        "default",
      ).toLowerCase();
      const canonicalGitPath = realpathSync(gitDirectory).toLowerCase();
      expect(
        projectsJson.projects.some((entry) => {
          try {
            return realpathSync(entry.path).toLowerCase() === scratchPath;
          } catch {
            return entry.path.toLowerCase() === scratchPath;
          }
        }),
      ).toBe(false);
      const gitEntry = projectsJson.projects.find((entry) => {
        try {
          return realpathSync(entry.path).toLowerCase() === canonicalGitPath;
        } catch {
          return entry.path.toLowerCase() === canonicalGitPath;
        }
      });
      expect(gitEntry?.name).toBe("sample-git-project");
      expect(gitEntry?.isGitRepo).toBe(true);
      expect(gitEntry?.source).toBe("recent");

      const inspectGitResponse = await fetch(
        `${daemon.url}/api/fs/inspect-project?directory=${encodeURIComponent(gitDirectory)}`,
        { headers: { Cookie: cookie } },
      );
      expect(inspectGitResponse.status).toBe(200);
      const inspectGit = (await inspectGitResponse.json()) as {
        exists: boolean;
        isGitRepo: boolean;
        branch: string | null;
        canWorktree: boolean;
      };
      expect(inspectGit.exists).toBe(true);
      expect(inspectGit.isGitRepo).toBe(true);
      expect(inspectGit.branch).toBe("main");
      expect(inspectGit.canWorktree).toBe(true);

      const inspectPlainResponse = await fetch(
        `${daemon.url}/api/fs/inspect-project?directory=${encodeURIComponent(plainDirectory)}`,
        { headers: { Cookie: cookie } },
      );
      expect(inspectPlainResponse.status).toBe(200);
      const inspectPlain = (await inspectPlainResponse.json()) as {
        exists: boolean;
        isGitRepo: boolean;
        canWorktree: boolean;
      };
      expect(inspectPlain.exists).toBe(true);
      expect(inspectPlain.isGitRepo).toBe(false);
      expect(inspectPlain.canWorktree).toBe(false);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("lists workspace entries, parses workspace skills, and stages attachments", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-composer-"));
    const providersDirectory = join(tempDirectory, "providers");
    const projectDirectory = join(tempDirectory, "demo-project");
    const skillDirectory = join(projectDirectory, ".batten", "skills", "custom-audit");
    mkdirSync(providersDirectory, { recursive: true });
    mkdirSync(join(projectDirectory, "src", "components"), { recursive: true });
    mkdirSync(skillDirectory, { recursive: true });
    writeFileSync(join(projectDirectory, "src", "components", "Button.tsx"), "export {};\n", "utf8");
    writeFileSync(join(projectDirectory, "README.md"), "# Demo\n", "utf8");
    writeFileSync(
      join(skillDirectory, "SKILL.md"),
      [
        "---",
        "name: custom-audit",
        "description: Run a focused UI audit in the demo project.",
        "---",
        "# Custom Audit",
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
      quotaCollector: async () => [],
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const entriesResponse = await fetch(
        `${daemon.url}/api/fs/entries?directory=${encodeURIComponent(projectDirectory)}&q=comp`,
        { headers: { Cookie: cookie } },
      );
      expect(entriesResponse.status).toBe(200);
      const entriesJson = (await entriesResponse.json()) as {
        entries: Array<{ path: string; name: string; kind: string }>;
      };
      expect(entriesJson.entries.some((entry) => entry.kind === "folder" && entry.path === "src/components")).toBe(true);
      expect(entriesJson.entries.some((entry) => entry.kind === "file" && entry.path === "src/components/Button.tsx")).toBe(true);

      const skillsResponse = await fetch(
        `${daemon.url}/api/skills?directory=${encodeURIComponent(projectDirectory)}`,
        { headers: { Cookie: cookie } },
      );
      expect(skillsResponse.status).toBe(200);
      const skillsJson = (await skillsResponse.json()) as {
        skills: Array<{ name: string; description: string; source: string }>;
      };
      const customSkill = skillsJson.skills.find((entry) => entry.name === "custom-audit");
      expect(customSkill?.source).toBe("Workspace");
      expect(customSkill?.description).toBe("Run a focused UI audit in the demo project.");

      const payloadBytes = Buffer.from("hello-attachment", "utf8");
      const stageResponse = await fetch(`${daemon.url}/api/fs/stage-attachment`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json", Origin: daemon.url },
        body: JSON.stringify({
          name: "notes sample.txt",
          mimeType: "text/plain",
          dataBase64: payloadBytes.toString("base64"),
        }),
      });
      expect(stageResponse.status).toBe(201);
      const staged = (await stageResponse.json()) as {
        path: string;
        sizeBytes: number;
      };
      expect(staged.sizeBytes).toBe(payloadBytes.byteLength);
      expect(readFileSync(staged.path, "utf8")).toBe("hello-attachment");
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("routes /skill-name directives cleanly by driver with workspace precedence", () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-skills-routing-"));
    const workspaceDir = join(tempDirectory, "project");
    const globalSkillsDir = join(tempDirectory, "global-skills");

    try {
      mkdirSync(join(workspaceDir, ".batten", "skills", "shared-skill"), { recursive: true });
      mkdirSync(join(globalSkillsDir, "shared-skill"), { recursive: true });
      mkdirSync(join(globalSkillsDir, "global-only"), { recursive: true });
      // Verify foreign .agents/skills is ignored by batten native context.
      mkdirSync(join(workspaceDir, ".agents", "skills", "foreign-skill"), { recursive: true });
      writeFileSync(
        join(workspaceDir, ".agents", "skills", "foreign-skill", "SKILL.md"),
        "Foreign skill body",
        "utf8",
      );

      writeFileSync(
        join(workspaceDir, ".batten", "skills", "shared-skill", "SKILL.md"),
        "Workspace skill body",
        "utf8",
      );
      writeFileSync(
        join(globalSkillsDir, "shared-skill", "SKILL.md"),
        "Global skill body",
        "utf8",
      );
      writeFileSync(
        join(globalSkillsDir, "global-only", "SKILL.md"),
        "Global only body",
        "utf8",
      );

      // ACP / Codex receive compact pointer only (no duplicate dump) and ignore .agents/skills.
      const acpResolved = resolvePromptSkillDirectives(
        "Use /shared-skill and /global-only plus /foreign-skill plus /nonexistent",
        workspaceDir,
        { driver: "acp", globalSkillsDir },
      );
      expect(acpResolved.matchedSkills.map((entry) => `${entry.name}:${entry.source}`)).toEqual([
        "shared-skill:Workspace",
        "global-only:Global",
      ]);
      expect(acpResolved.injectedBlock).toContain("Follow the playbook instructions at");
      expect(acpResolved.injectedBlock).not.toContain("Workspace skill body");

      // Native LLM / Stream CLI inline the playbook body directly inside <batten-reminder>.
      const nativeAppend = buildTurnSystemPromptAppend({
        profileId: "ollama-local",
        driver: "native-llm",
        prompt: "Run /shared-skill",
        workingDirectory: workspaceDir,
        userSystemPromptAppend: "Be concise.",
        globalSkillsDir,
      });
      expect(nativeAppend).toContain("<batten-reminder>");
      expect(nativeAppend).toContain('driver "native-llm"');
      expect(nativeAppend).toContain("Workspace skill body");
      expect(nativeAppend).not.toContain("Global skill body");
      expect(nativeAppend).toContain("Be concise.");
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("persists tool_output, interleaved assistant_step, compaction, subagent_run, health.buildId, and verify/init", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-rich-"));
    const providerDir = join(tempDirectory, "providers");
    const workDir = join(tempDirectory, "repo");
    mkdirSync(providerDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });
    writeFileSync(join(workDir, "bun.lock"), "", "utf8");
    writeFileSync(
      join(workDir, "package.json"),
      JSON.stringify({ name: "demo", scripts: { test: "bun -e \"console.log('ok')\"" } }),
      "utf8",
    );

    const richDriver: RuntimeDriver = {
      kind: "native-llm",
      async createInstance(profile) {
        return {
          profile,
          vendorSessionId: "rich-1",
          async startTurn(input, onEvent) {
            const turnId = "turn-rich";
            const ts = () => new Date().toISOString();
            onEvent({
              type: "turn_started",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              profileId: profile.id,
              model: "demo-model",
              timestamp: ts(),
            });
            onEvent({
              type: "text_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta: "Step one narrative.",
              timestamp: ts(),
            });
            onEvent({
              type: "tool_started",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId: "c1",
              toolName: "bash",
              arguments: { command: "echo hi" },
              timestamp: ts(),
            });
            onEvent({
              type: "tool_output",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId: "c1",
              stream: "stdout",
              chunk: "hi\nthere\n",
              timestamp: ts(),
            });
            onEvent({
              type: "tool_finished",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId: "c1",
              status: "ok",
              exitCode: 0,
              summary: "echo hi",
              timestamp: ts(),
            });
            onEvent({
              type: "context_compacted",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              summary: "Context automatically compacted",
              timestamp: ts(),
            });
            onEvent({
              type: "subagent_event",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              subagentId: "sub-93",
              role: "V93",
              model: "gpt-6.3-astra",
              effort: "medium",
              status: "started",
              timestamp: ts(),
            });
            onEvent({
              type: "subagent_event",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              subagentId: "sub-93",
              role: "V93",
              model: "gpt-6.3-astra",
              effort: "medium",
              status: "completed",
              finalText: "Subagent report body.",
              durationMs: 1200,
              timestamp: ts(),
            });
            onEvent({
              type: "text_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta: "Final answer.",
              timestamp: ts(),
            });
            onEvent({
              type: "turn_completed",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              status: "completed",
              timestamp: ts(),
            });
          },
          async resolveApproval() {},
          async cancel() {},
          async dispose() {},
        };
      },
    };

    writeFileSync(
      join(providerDir, "rich.toml"),
      `id = "rich-demo"\nlabel = "Rich Demo"\ndriver = "native-llm"\nbaseUrl = "http://127.0.0.1:11434/v1"\napiFormat = "openai"\ndefaultModel = "demo-model"\n`,
      "utf8",
    );

    const daemon = startBattenDaemon({
      dataDirectory: tempDirectory,
      providerDirectories: [providerDir],
      port: 0,
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });
    daemon.driverRegistry.register(richDriver);
    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const healthResponse = await fetch(`${daemon.url}/api/health`, {
        headers: { Cookie: cookie },
      });
      const healthJson = (await healthResponse.json()) as { ok: boolean; buildId?: string };
      expect(healthJson.ok).toBe(true);
      expect(typeof healthJson.buildId).toBe("string");
      expect((healthJson.buildId ?? "").length).toBeGreaterThan(0);

      const createResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json", Origin: daemon.url },
        body: JSON.stringify({ title: "Rich timeline test", workingDirectory: workDir }),
      });
      const { thread } = (await createResponse.json()) as { thread: { id: string } };

      const turnResponse = await fetch(`${daemon.url}/api/threads/${thread.id}/turns?wait=true`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json", Origin: daemon.url },
        body: JSON.stringify({ profileId: "rich-demo", prompt: "run rich" }),
      });
      expect(turnResponse.status).toBe(200);

      const nodesResponse = await fetch(`${daemon.url}/api/threads/${thread.id}/nodes`, {
        headers: { Cookie: cookie },
      });
      const { nodes } = (await nodesResponse.json()) as {
        nodes: Array<{ kind: string; payload: Record<string, unknown> }>;
      };

      const stepNode = nodes.find(
        (node) => node.kind === "system_note" && node.payload["subtype"] === "assistant_step",
      );
      expect(stepNode?.payload["text"]).toBe("Step one narrative.");

      const toolResult = nodes.find((node) => node.kind === "tool_result");
      expect(toolResult?.payload["output"]).toBe("hi\nthere\n");

      const compaction = nodes.find(
        (node) => node.kind === "system_note" && node.payload["subtype"] === "context_compacted",
      );
      expect(Boolean(compaction)).toBe(true);

      const subagent = nodes.find(
        (node) => node.kind === "system_note" && node.payload["subtype"] === "subagent_run",
      );
      expect(subagent?.payload["role"]).toBe("V93");
      expect(subagent?.payload["text"]).toBe("Subagent report body.");

      const assistant = nodes.find((node) => node.kind === "assistant_message");
      expect(assistant?.payload["text"]).toBe("Final answer.");

      const initVerifyResponse = await fetch(`${daemon.url}/api/threads/${thread.id}/verify/init`, {
        method: "POST",
        headers: { Cookie: cookie, Origin: daemon.url },
      });
      expect(initVerifyResponse.status).toBe(200);
      expect(existsSync(join(workDir, ".batten", "verify.toml"))).toBe(true);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("saves local provider secrets without echoing values and discovers live /v1/models with Bearer auth", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-openmath-daemon-"));
    const providersDirectory = join(tempDirectory, "providers");
    mkdirSync(providersDirectory, { recursive: true });
    const envKey = "BATTEN_TEST_OPENMATH_DAEMON_KEY";
    const previousValue = process.env[envKey];
    delete process.env[envKey];

    let receivedAuth = "";
    const mockOpenAiServer = Bun.serve({
      port: 0,
      fetch(request) {
        receivedAuth = request.headers.get("authorization") ?? "";
        const url = new URL(request.url);
        if (url.pathname === "/v1/models") {
          if (receivedAuth !== "Bearer nuc_ak_secret_test") {
            return new Response(JSON.stringify({ error: { message: "Unauthorized" } }), {
              status: 401,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(
            JSON.stringify({
              data: [
                { id: "deepseek/deepseek-v4.1-flash" },
                { id: "moonshot/kimi-k2.5" },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      },
    });

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const secretResponse = await fetch(`${daemon.url}/api/providers/secret`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: daemon.url,
          "content-type": "application/json",
        },
        body: JSON.stringify({ envKey, value: "nuc_ak_secret_test" }),
      });
      expect(secretResponse.status).toBe(200);
      const secretText = await secretResponse.text();
      expect(secretText).not.toContain("nuc_ak_secret_test");
      expect(JSON.parse(secretText)).toEqual({
        ok: true,
        envKey,
        configured: true,
      });
      const storedSecrets = readFileSync(join(tempDirectory, "secrets.env"), "utf8");
      expect(storedSecrets.startsWith("# batten-secrets-v1:")).toBe(true);
      expect(storedSecrets).not.toContain("nuc_ak_secret_test");

      const testResponse = await fetch(`${daemon.url}/api/providers/test`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: daemon.url,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: "openmath-mock",
          label: "Open Math OS Mock",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: `http://127.0.0.1:${mockOpenAiServer.port}/v1`,
          apiKeyEnv: envKey,
          envKeys: [envKey],
          defaultModel: "deepseek/deepseek-v4.1-flash",
          models: ["deepseek/deepseek-v4.1-flash"],
        }),
      });
      expect(testResponse.status).toBe(200);
      const testJson = (await testResponse.json()) as {
        ok: boolean;
        ready: boolean;
        discoveredModels?: string[];
      };
      expect(receivedAuth).toBe("Bearer nuc_ak_secret_test");
      expect(testJson.ok).toBe(true);
      expect(testJson.ready).toBe(true);
      expect(testJson.discoveredModels).toEqual([
        "deepseek/deepseek-v4.1-flash",
        "moonshot/kimi-k2.5",
      ]);
    } finally {
      if (previousValue === undefined) {
        delete process.env[envKey];
      } else {
        process.env[envKey] = previousValue;
      }
      mockOpenAiServer.stop(true);
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("serves project configs, default-FAIL tasks, background tasks, and safe workspace file reads", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-v5-daemon-"));
    const workDirectory = join(tempDirectory, "workspace");
    mkdirSync(workDirectory, { recursive: true });
    writeFileSync(join(workDirectory, "README.md"), "# Hello batten", "utf8");
    const outsideFile = join(tempDirectory, "secret.txt");
    writeFileSync(outsideFile, "nope", "utf8");

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: join(tempDirectory, "data"),
      databasePath: ":memory:",
      providerDirectories: [],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });

    try {
      const headers = {
        authorization: `Bearer ${daemon.token}`,
        origin: daemon.url,
        "content-type": "application/json",
      };
      const threadResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "Phase 2 test", workingDirectory: workDirectory }),
      });
      const { thread } = (await threadResponse.json()) as { thread: { id: string } };

      // Project config round-trip
      const patchConfigRes = await fetch(`${daemon.url}/api/projects/config`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          directory: workDirectory,
          instructions: "Keep diffs minimal",
          readRepoAgentsMd: true,
        }),
      });
      expect(patchConfigRes.status).toBe(200);
      const getConfigRes = await fetch(
        `${daemon.url}/api/projects/config?directory=${encodeURIComponent(workDirectory)}`,
        { headers },
      );
      const getConfigJson = (await getConfigRes.json()) as {
        config: { instructions: string; readRepoAgentsMd: boolean };
      };
      expect(getConfigJson.config.instructions).toBe("Keep diffs minimal");
      expect(getConfigJson.config.readRepoAgentsMd).toBe(true);

      // Thread tasks default-FAIL enforcement
      const createTaskRes = await fetch(`${daemon.url}/api/threads/${thread.id}/tasks`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "Verify build", verifyCommand: "bun run typecheck" }),
      });
      expect(createTaskRes.status).toBe(201);
      const { task } = (await createTaskRes.json()) as { task: { id: string; status: string } };
      expect(task.status).toBe("pending");

      const failPassRes = await fetch(
        `${daemon.url}/api/threads/${thread.id}/tasks/${task.id}`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({ status: "passed" }),
        },
      );
      expect(failPassRes.status).toBe(400);

      const okPassRes = await fetch(
        `${daemon.url}/api/threads/${thread.id}/tasks/${task.id}`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({ status: "passed", lastEvidence: "exit 0" }),
        },
      );
      expect(okPassRes.status).toBe(200);

      // Background tasks endpoint
      const bgRes = await fetch(`${daemon.url}/api/background-tasks`, { headers });
      expect(bgRes.status).toBe(200);

      // Safe file viewer allows inside workspace, blocks traversal outside
      const fileOkRes = await fetch(
        `${daemon.url}/api/threads/${thread.id}/file?path=README.md`,
        { headers },
      );
      expect(fileOkRes.status).toBe(200);
      const fileOkJson = (await fileOkRes.json()) as { content: string };
      expect(fileOkJson.content).toBe("# Hello batten");

      const fileBlockedRes = await fetch(
        `${daemon.url}/api/threads/${thread.id}/file?path=${encodeURIComponent("../secret.txt")}`,
        { headers },
      );
      expect(fileBlockedRes.status).toBe(403);

      // Local file endpoints: read-file (relative, absolute outside workspace, markdown, binary, 404, 401)
      const outsideNotePath = join(tempDirectory, "outside.md");
      writeFileSync(outsideNotePath, "# Outside note\n", "utf8");
      const binaryPath = join(workDirectory, "sample.bin");
      writeFileSync(binaryPath, Buffer.from([0x01, 0x00, 0x02, 0x03]));
      const imagePath = join(workDirectory, "pixel.png");
      const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      writeFileSync(imagePath, pngHeader);

      const unauthReadRes = await fetch(
        `${daemon.url}/api/fs/read-file?path=${encodeURIComponent("README.md")}`,
      );
      expect(unauthReadRes.status).toBe(401);

      const relReadRes = await fetch(
        `${daemon.url}/api/fs/read-file?path=${encodeURIComponent("README.md")}&threadId=${encodeURIComponent(thread.id)}`,
        { headers },
      );
      expect(relReadRes.status).toBe(200);
      const relReadJson = (await relReadRes.json()) as {
        path: string;
        content: string;
        isMarkdown: boolean;
        isBinary: boolean;
        isImage: boolean;
      };
      expect(relReadJson.path).toBe("README.md");
      expect(relReadJson.content).toBe("# Hello batten");
      expect(relReadJson.isMarkdown).toBe(true);
      expect(relReadJson.isBinary).toBe(false);
      expect(relReadJson.isImage).toBe(false);

      const absReadRes = await fetch(
        `${daemon.url}/api/fs/read-file?path=${encodeURIComponent(outsideNotePath)}&threadId=${encodeURIComponent(thread.id)}`,
        { headers },
      );
      expect(absReadRes.status).toBe(200);
      const absReadJson = (await absReadRes.json()) as { content: string; isMarkdown: boolean };
      expect(absReadJson.content).toBe("# Outside note\n");
      expect(absReadJson.isMarkdown).toBe(true);

      const binReadRes = await fetch(
        `${daemon.url}/api/fs/read-file?path=${encodeURIComponent("sample.bin")}&threadId=${encodeURIComponent(thread.id)}`,
        { headers },
      );
      expect(binReadRes.status).toBe(200);
      const binReadJson = (await binReadRes.json()) as { isBinary: boolean; content: string };
      expect(binReadJson.isBinary).toBe(true);
      expect(binReadJson.content).toBe("");

      const missingReadRes = await fetch(
        `${daemon.url}/api/fs/read-file?path=${encodeURIComponent("does-not-exist.md")}&threadId=${encodeURIComponent(thread.id)}`,
        { headers },
      );
      expect(missingReadRes.status).toBe(404);

      const rawImgRes = await fetch(
        `${daemon.url}/api/fs/raw-file?path=${encodeURIComponent("pixel.png")}&threadId=${encodeURIComponent(thread.id)}`,
        { headers },
      );
      expect(rawImgRes.status).toBe(200);
      expect(rawImgRes.headers.get("content-type")).toBe("image/png");
      expect(rawImgRes.headers.get("x-content-type-options")).toBe("nosniff");

      const rawNonImgRes = await fetch(
        `${daemon.url}/api/fs/raw-file?path=${encodeURIComponent("README.md")}&threadId=${encodeURIComponent(thread.id)}`,
        { headers },
      );
      expect(rawNonImgRes.status).toBe(415);

      const unauthRevealRes = await fetch(`${daemon.url}/api/fs/reveal-file`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "README.md", threadId: thread.id }),
      });
      expect(unauthRevealRes.status).toBe(401);

      const missingRevealRes = await fetch(`${daemon.url}/api/fs/reveal-file`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "no-such-file.txt", threadId: thread.id }),
      });
      expect(missingRevealRes.status).toBe(404);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("retryFromUserNodeId truncates failed turn, reuses user node, and suppresses bogus handoff", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-retry-inplace-"));
    const providersDirectory = join(tempDirectory, "providers");
    const workDirectory = join(tempDirectory, "workspace");
    mkdirSync(providersDirectory, { recursive: true });
    mkdirSync(workDirectory, { recursive: true });

    const serverFail = Bun.serve({
      port: 0,
      fetch() {
        return new Response("Not Found", { status: 404 });
      },
    });
    const serverOk = Bun.serve({
      port: 0,
      fetch() {
        const sse = [
          'data: {"choices":[{"delta":{"content":"Recovered!"}}]}\n\n',
          "data: [DONE]\n\n",
        ].join("");
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
      },
    });

    writeFileSync(
      join(providersDirectory, "fail-provider.toml"),
      [
        'id = "fail-provider"',
        'label = "Fail Provider"',
        'driver = "native-llm"',
        'apiFormat = "openai"',
        `baseUrl = "http://127.0.0.1:${serverFail.port}/v1"`,
        'defaultModel = "bad-model"',
        'models = ["bad-model"]',
        "enabled = true",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(providersDirectory, "ok-provider.toml"),
      [
        'id = "ok-provider"',
        'label = "OK Provider"',
        'driver = "native-llm"',
        'apiFormat = "openai"',
        `baseUrl = "http://127.0.0.1:${serverOk.port}/v1"`,
        'defaultModel = "good-model"',
        'models = ["good-model"]',
        "enabled = true",
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: join(tempDirectory, "data"),
      databasePath: ":memory:",
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });

    try {
      const headers = {
        authorization: `Bearer ${daemon.token}`,
        origin: daemon.url,
        "content-type": "application/json",
      };
      const createdRes = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "Retry test", workingDirectory: workDirectory }),
      });
      const { thread } = (await createdRes.json()) as { thread: { id: string } };

      const firstTurn = await fetch(`${daemon.url}/api/threads/${thread.id}/turns?wait=true`, {
        method: "POST",
        headers,
        body: JSON.stringify({ profileId: "fail-provider", prompt: "testing" }),
      });
      const firstJson = (await firstTurn.json()) as { userNodeId: string };
      expect(firstJson.userNodeId).toBeTruthy();

      const retryTurn = await fetch(`${daemon.url}/api/threads/${thread.id}/turns?wait=true`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          profileId: "ok-provider",
          prompt: "testing",
          retryFromUserNodeId: firstJson.userNodeId,
        }),
      });
      expect(retryTurn.status).toBe(200);

      const nodesRes = await fetch(`${daemon.url}/api/threads/${thread.id}/nodes`, { headers });
      const { nodes } = (await nodesRes.json()) as {
        nodes: Array<{ id: string; kind: string; payload: Record<string, unknown> }>;
      };
      const userNodes = nodes.filter((node) => node.kind === "user_message");
      const handoffNodes = nodes.filter((node) => node.kind === "handoff_checkpoint");
      const assistantNodes = nodes.filter((node) => node.kind === "assistant_message");

      expect(userNodes).toHaveLength(1);
      expect(userNodes[0]?.id).toBe(firstJson.userNodeId);
      expect(handoffNodes).toHaveLength(0);
      expect(assistantNodes).toHaveLength(1);
      expect(assistantNodes[0]?.payload["text"]).toBe("Recovered!");
    } finally {
      serverFail.stop(true);
      serverOk.stop(true);
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("supports MCP server CRUD, toggle, reload, and clean removal", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-mcp-crud-"));
    const dataDirectory = join(tempDirectory, "data");
    const providersDirectory = join(tempDirectory, "providers");
    mkdirSync(dataDirectory, { recursive: true });
    mkdirSync(providersDirectory, { recursive: true });

    let seenAuth: string | null = null;
    const mockMcpHttp = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        if (req.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        seenAuth = req.headers.get("authorization");
        const body = (await req.json()) as { id?: number; method: string };
        if (body.method === "initialize") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2024-11-05", serverInfo: { name: "mock-docs" } },
          });
        }
        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (body.method === "tools/list") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { tools: [{ name: "ping_docs", description: "Ping docs" }] },
          });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
      },
    });

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory,
      databasePath: ":memory:",
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });

    try {
      const headers = {
        authorization: `Bearer ${daemon.token}`,
        origin: daemon.url,
        "content-type": "application/json",
      };

      const addResponse = await fetch(`${daemon.url}/api/mcp/servers`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "docs-http",
          url: `http://127.0.0.1:${mockMcpHttp.port}/mcp`,
          headers: { Authorization: "Bearer demo-mcp-secret" },
          enabled: true,
        }),
      });
      expect(addResponse.status).toBe(200);
      const addJson = (await addResponse.json()) as {
        report: {
          canonicalCount: number;
          unifiedServers: Array<{
            serverName: string;
            enabled: boolean;
            transport: string;
            headerKeys?: string[];
          }>;
        };
      };
      expect(addJson.report.canonicalCount).toBe(1);
      expect(addJson.report.unifiedServers[0]?.serverName).toBe("docs-http");
      expect(addJson.report.unifiedServers[0]?.enabled).toBe(true);
      expect(addJson.report.unifiedServers[0]?.transport).toBe("http");
      expect(addJson.report.unifiedServers[0]?.headerKeys).toEqual(["Authorization"]);

      const patchResponse = await fetch(`${daemon.url}/api/mcp/servers/docs-http`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ enabled: false }),
      });
      expect(patchResponse.status).toBe(200);
      const patchJson = (await patchResponse.json()) as {
        report: { unifiedServers: Array<{ serverName: string; enabled: boolean }> };
      };
      expect(patchJson.report.unifiedServers[0]?.enabled).toBe(false);

      const reloadResponse = await fetch(`${daemon.url}/api/mcp/reload`, {
        method: "POST",
        headers,
        body: JSON.stringify({ serverName: "docs-http", probe: true }),
      });
      expect(reloadResponse.status).toBe(200);
      const reloadJson = (await reloadResponse.json()) as {
        ok: boolean;
        probe: { ok: boolean; toolCount: number; tools: string[] } | null;
      };
      expect(reloadJson.ok).toBe(true);
      expect(reloadJson.probe?.ok).toBe(true);
      expect(reloadJson.probe?.toolCount).toBe(1);
      expect(reloadJson.probe?.tools).toEqual(["ping_docs"]);
      expect(seenAuth as string | null).toBe("Bearer demo-mcp-secret");

      const deleteResponse = await fetch(`${daemon.url}/api/mcp/servers/docs-http`, {
        method: "DELETE",
        headers,
      });
      expect(deleteResponse.status).toBe(200);
      const deleteJson = (await deleteResponse.json()) as {
        removed: boolean;
        report: { canonicalCount: number };
      };
      expect(deleteJson.removed).toBe(true);
      expect(deleteJson.report.canonicalCount).toBe(0);
    } finally {
      mockMcpHttp.stop(true);
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("serves curated safety judge routes and customizable environment settings", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-judge-env-"));
    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: join(tempDirectory, "data"),
      databasePath: ":memory:",
      providerDirectories: [],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });
    const headers = {
      authorization: `Bearer ${daemon.token}`,
      origin: daemon.url,
      "content-type": "application/json",
    };

    try {
      const judgeRes = await fetch(`${daemon.url}/api/permissions/judge`, { headers });
      expect(judgeRes.status).toBe(200);
      const judgeJson = (await judgeRes.json()) as {
        enabled: boolean;
        models: Array<{ id: string }>;
      };
      expect(judgeJson.enabled).toBe(true);
      expect(judgeJson.models.length).toBe(4);

      const badDownload = await fetch(`${daemon.url}/api/permissions/judge/download`, {
        method: "POST",
        headers,
        body: JSON.stringify({ modelId: "user-arbitrary/model" }),
      });
      expect(badDownload.status).toBe(400);

      const badPatch = await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ autoJudgeModelId: "user-arbitrary/model" }),
      });
      expect(badPatch.status).toBe(400);

      const patchRes = await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          agentSoundPreset: "marimba",
          defaultShell: process.platform === "win32" ? "cmd" : "sh",
          useNativeGuard: false,
          toolPathOverrides: { node: process.execPath },
          customEnvVars: { BATTEN_TEST_ENV: "yes" },
        }),
      });
      expect(patchRes.status).toBe(200);

      const envRes = await fetch(`${daemon.url}/api/environments`, { headers });
      expect(envRes.status).toBe(200);
      const envJson = (await envRes.json()) as {
        defaultShell: string;
        guardEnabled: boolean;
        availableShells: Array<{ id: string }>;
        tools: Array<{ name: string; overridePath: string | null }>;
        customEnvVars: Record<string, string>;
      };
      expect(envJson.defaultShell).toBe(process.platform === "win32" ? "cmd" : "sh");
      expect(envJson.guardEnabled).toBe(false);
      expect(envJson.availableShells.length).toBeGreaterThan(1);
      expect(envJson.tools.find((entry) => entry.name === "node")?.overridePath).toBe(process.execPath);
      expect(envJson.customEnvVars["BATTEN_TEST_ENV"]).toBe("yes");
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("routes Auto-mode judge to fastest ready API model, caches allow verdicts, and invalidates on settings change", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-api-judge-"));
    const providersDirectory = join(tempDirectory, "providers");
    mkdirSync(providersDirectory, { recursive: true });
    let judgeCalls = 0;
    const judgeServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        judgeCalls += 1;
        return Response.json({
          choices: [{ message: { content: '{"verdict":"allow","reason":"Safe workspace script"}' } }],
        });
      },
    });
    writeFileSync(
      join(providersDirectory, "judge-provider.toml"),
      [
        'id = "fast-test"',
        'label = "Fast Test"',
        'driver = "native-llm"',
        'apiFormat = "openai"',
        `baseUrl = "http://127.0.0.1:${judgeServer.port}/v1"`,
        'defaultModel = "big-pro-model"',
        'models = ["big-pro-model", "mini-fast-model"]',
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: join(tempDirectory, "data"),
      databasePath: ":memory:",
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });
    const headers = {
      authorization: `Bearer ${daemon.token}`,
      origin: daemon.url,
      "content-type": "application/json",
    };

    try {
      const enableRes = await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          autoJudgeEnabled: true,
          autoJudgeBackend: "auto",
          autoApprovalStrictness: "balanced",
          autoJudgeCacheEnabled: true,
        }),
      });
      expect(enableRes.status).toBe(200);

      const statusRes = await fetch(`${daemon.url}/api/permissions/judge`, { headers });
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as {
        backend: string;
        strictness: string;
        cacheEnabled: boolean;
        cacheSize: number;
        resolvedBackend: string;
        resolvedSource: string;
        resolvedModelId: string;
      };
      expect(statusJson.backend).toBe("auto");
      expect(statusJson.strictness).toBe("balanced");
      expect(statusJson.cacheEnabled).toBe(true);
      expect(statusJson.resolvedBackend).toBe("api");
      expect(statusJson.resolvedSource).toBe("auto");
      expect(statusJson.resolvedModelId).toBe("fast-test:mini-fast-model");

      const first = await daemon.approvalEngine.evaluate({
        threadId: "t-judge",
        branchId: "main",
        toolName: "bash",
        command: "bun run scripts/custom-verify.ts",
        workingDirectory: tempDirectory,
        mode: "auto",
      });
      expect(first.outcome).toBe("allow");
      expect(first.decidedBy).toBe("classifier");
      expect(judgeCalls).toBe(1);

      // Identical command hits the verdict cache without calling the API again.
      const second = await daemon.approvalEngine.evaluate({
        threadId: "t-judge",
        branchId: "main",
        toolName: "bash",
        command: "bun run scripts/custom-verify.ts",
        workingDirectory: tempDirectory,
        mode: "auto",
      });
      expect(second.outcome).toBe("allow");
      expect(second.reason).toContain("(cached)");
      expect(judgeCalls).toBe(1);

      // Test judge endpoint routes to API judge.
      const testRes = await fetch(`${daemon.url}/api/permissions/judge/test`, {
        method: "POST",
        headers,
        body: JSON.stringify({ command: "bun run scripts/check.ts" }),
      });
      expect(testRes.status).toBe(200);
      const testJson = (await testRes.json()) as { ok: boolean; backend: string; verdict: string };
      expect(testJson.ok).toBe(true);
      expect(testJson.backend).toBe("api");
      expect(testJson.verdict).toBe("allow");
      expect(judgeCalls).toBe(2);

      // Strictness change clears the verdict cache automatically.
      await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ autoApprovalStrictness: "autonomous" }),
      });
      const afterStrictness = await fetch(`${daemon.url}/api/permissions/judge`, { headers });
      expect(((await afterStrictness.json()) as { cacheSize: number }).cacheSize).toBe(0);

      // Populate cache again and clear explicitly via DELETE /api/permissions/judge/cache.
      await daemon.approvalEngine.evaluate({
        threadId: "t-judge",
        branchId: "main",
        toolName: "bash",
        command: "my-custom-judge-probe --verify",
        workingDirectory: tempDirectory,
        mode: "auto",
      });
      const clearRes = await fetch(`${daemon.url}/api/permissions/judge/cache`, {
        method: "DELETE",
        headers,
      });
      expect(clearRes.status).toBe(200);
      const clearJson = (await clearRes.json()) as { ok: boolean; cleared: number; status: { cacheSize: number } };
      expect(clearJson.ok).toBe(true);
      expect(clearJson.cleared).toBe(1);
      expect(clearJson.status.cacheSize).toBe(0);

      // In auto mode, API failure falls back to a downloaded local GGUF model if present.
      const modelsDirectory = join(tempDirectory, "data", "models", "judges");
      mkdirSync(modelsDirectory, { recursive: true });
      writeFileSync(join(modelsDirectory, "Qwen3-0.6B-Q4_K_M.gguf"), "mock-gguf", "utf8");
      await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ autoJudgeModelId: "qwen3-0.6b", autoJudgeBackend: "auto" }),
      });
      const fallbackStatus = await fetch(`${daemon.url}/api/permissions/judge`, { headers });
      const fallbackStatusJson = (await fallbackStatus.json()) as { localFallbackReady: boolean };
      expect(fallbackStatusJson.localFallbackReady).toBe(true);

      const originalServerFetch = judgeServer.fetch;
      judgeServer.reload({
        fetch: () => new Response("server down", { status: 500 }),
      });
      const autoFallbackResult = await daemon.approvalEngine.evaluate({
        threadId: "t-judge",
        branchId: "main",
        toolName: "bash",
        command: "my-custom-fallback-probe --verify",
        workingDirectory: tempDirectory,
        mode: "auto",
      });
      expect(autoFallbackResult.outcome).toBe("ask_user");
      // Without llama-server installed, fallback throws local runtime error rather than API 500.
      expect(autoFallbackResult.reason).toContain("llama-server");

      // In explicit api mode, API failure must NOT attempt local fallback.
      await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ autoJudgeBackend: "api" }),
      });
      const apiOnlyResult = await daemon.approvalEngine.evaluate({
        threadId: "t-judge",
        branchId: "main",
        toolName: "bash",
        command: "my-custom-fallback-probe --verify",
        workingDirectory: tempDirectory,
        mode: "auto",
      });
      expect(apiOnlyResult.outcome).toBe("ask_user");
      expect(apiOnlyResult.reason).toContain("500");
      expect(originalServerFetch).toBeDefined();
    } finally {
      await daemon.close();
      judgeServer.stop(true);
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("registers and clears loopback desktop bridge and exposes web-search status booleans", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-daemon-bridge-"));
    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: join(tempDirectory, "data"),
      databasePath: ":memory:",
      providerDirectories: [],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });

    try {
      const sessionResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (sessionResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const headers = { Cookie: cookie, "content-type": "application/json" };

      const beforeStatus = (await (
        await fetch(`${daemon.url}/api/web-search/status`, { headers: { Cookie: cookie } })
      ).json()) as {
        resolvedProvider: string;
        desktopBridgeConnected: boolean;
        configuredKeys: Record<string, unknown>;
      };
      expect(beforeStatus.resolvedProvider).toBe("free_router");
      expect(beforeStatus.desktopBridgeConnected).toBe(false);
      expect(
        Object.values(beforeStatus.configuredKeys).every((entry) => typeof entry === "boolean"),
      ).toBe(true);

      const testBridgeSecret = "a".repeat(32);
      const nonLoopback = await fetch(`${daemon.url}/api/desktop/bridge`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: "http://evil.example:9000",
          secret: testBridgeSecret,
        }),
      });
      expect(nonLoopback.status).toBe(400);

      const register = await fetch(`${daemon.url}/api/desktop/bridge`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: "http://127.0.0.1:54321",
          secret: testBridgeSecret,
        }),
      });
      expect(register.status).toBe(200);

      const afterRegister = (await (
        await fetch(`${daemon.url}/api/web-search/status`, { headers: { Cookie: cookie } })
      ).json()) as { desktopBridgeConnected: boolean };
      expect(afterRegister.desktopBridgeConnected).toBe(true);

      const clearBridge = await fetch(`${daemon.url}/api/desktop/bridge`, {
        method: "DELETE",
        headers: { Cookie: cookie },
      });
      expect(clearBridge.status).toBe(200);

      const afterClear = (await (
        await fetch(`${daemon.url}/api/web-search/status`, { headers: { Cookie: cookie } })
      ).json()) as { desktopBridgeConnected: boolean };
      expect(afterClear.desktopBridgeConnected).toBe(false);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("persists turn_receipt on assistant messages and supports goal/run, goal/cancel, and question answer routes", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-phase1-"));
    const providersDirectory = join(tempDirectory, "providers");
    const mockScriptPath = join(tempDirectory, "mock-acp.ts");
    mkdirSync(providersDirectory, { recursive: true });
    writeFileSync(mockScriptPath, MOCK_DAEMON_ACP, "utf8");
    writeFileSync(
      join(providersDirectory, "mock-acp.toml"),
      [
        'id = "mock-acp"',
        'label = "Mock ACP"',
        'driver = "acp"',
        `command = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(mockScriptPath)}]`,
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDirectory,
      databasePath: ":memory:",
      providerDirectories: [
        join(import.meta.dir, "../../../templates/providers"),
        providersDirectory,
      ],
      quotaCollector: async () => [],
    });

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = (authResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const headers = { "Content-Type": "application/json", Cookie: cookie };

      const missingQuestion = await fetch(
        `${daemon.url}/api/threads/missing/questions/q-none/answer`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ answer: "yes" }),
        },
      );
      expect(missingQuestion.status).toBe(404);

      const createThreadResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Phase 1 check",
          workingDirectory: tempDirectory,
        }),
      });
      const created = (await createThreadResponse.json()) as {
        thread: { id: string; activeBranchId: string };
      };
      const threadId = created.thread.id;

      const turnResponse = await fetch(
        `${daemon.url}/api/threads/${encodeURIComponent(threadId)}/turns?wait=true`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            profileId: "mock-acp",
            prompt: "Inspect README",
          }),
        },
      );
      expect(turnResponse.status).toBe(200);

      const nodes = daemon.store.getBranchNodes(threadId, created.thread.activeBranchId);
      const assistantNode = [...nodes].reverse().find((node) => node.kind === "assistant_message");
      expect(assistantNode).toBeDefined();
      const receipt = assistantNode?.payload["receipt"] as { filesRead?: string[]; totalActions?: number } | undefined;
      expect(receipt?.totalActions).toBeGreaterThanOrEqual(1);

      const goalRun = await fetch(
        `${daemon.url}/api/threads/${encodeURIComponent(threadId)}/goal/run`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            profileId: "mock-acp",
            goal: "Verify phase 1 goal ledger",
            maxRounds: 1,
          }),
        },
      );
      expect(goalRun.status).toBe(202);

      const cancelGoal = await fetch(
        `${daemon.url}/api/threads/${encodeURIComponent(threadId)}/goal/cancel`,
        { method: "POST", headers },
      );
      expect(cancelGoal.status).toBe(200);

      const afterGoalNodes = daemon.store.getBranchNodes(threadId, created.thread.activeBranchId);
      const goalLedgerNode = afterGoalNodes.find((node) => node.kind === "goal_ledger");
      expect(goalLedgerNode).toBeDefined();
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("supports Git Ship status/commit, hunk revert, time-travel undo/redo, and /compact", async () => {
    const dataDirectory = mkdtempSync(join(tmpdir(), "batten-phase2-data-"));
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-phase2-repo-"));
    const initGit = Bun.spawnSync(["git", "init"], { cwd: tempDirectory, stdout: "pipe", stderr: "pipe" });
    expect(initGit.exitCode).toBe(0);
    Bun.spawnSync(["git", "config", "user.email", "test@example.com"], { cwd: tempDirectory });
    Bun.spawnSync(["git", "config", "user.name", "Test User"], { cwd: tempDirectory });
    writeFileSync(join(tempDirectory, "app.txt"), "line1\nline2\nline3\n", "utf8");
    Bun.spawnSync(["git", "add", "app.txt"], { cwd: tempDirectory });
    Bun.spawnSync(["git", "commit", "-m", "initial"], { cwd: tempDirectory });

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory,
      databasePath: ":memory:",
      providerDirectories: [join(import.meta.dir, "../../../templates/providers")],
      quotaCollector: async () => [],
    });

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = (authResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const headers = { "Content-Type": "application/json", Cookie: cookie };

      const createThreadResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Phase 2 workflow",
          workingDirectory: tempDirectory,
        }),
      });
      const created = (await createThreadResponse.json()) as {
        thread: { id: string; activeBranchId: string };
      };
      const threadId = created.thread.id;
      const branchId = created.thread.activeBranchId;

      // Capture pre-edit snapshot, edit file, capture post-edit snapshot, create checkpoint
      const { captureTurnSnapshot } = await import("@batten/core");
      const preSnap = captureTurnSnapshot(tempDirectory, threadId);
      expect(preSnap?.ref.startsWith("git-tree:")).toBe(true);

      const userNode = daemon.store.appendNode({
        threadId,
        branchId,
        kind: "user_message",
        payload: { text: "Change line2" },
      });
      const checkpoint = daemon.store.createTurnCheckpoint({
        threadId,
        branchId,
        turnId: "turn-p2",
        userNodeId: userNode.id,
        preSnapshotRef: preSnap?.ref ?? null,
        promptText: "Change line2",
      });

      writeFileSync(join(tempDirectory, "app.txt"), "line1\nline2-edited\nline3\n", "utf8");
      const assistantNode = daemon.store.appendNode({
        threadId,
        branchId,
        kind: "assistant_message",
        payload: { text: "Edited line2" },
      });
      const postSnap = captureTurnSnapshot(tempDirectory, threadId);
      daemon.store.completeTurnCheckpoint(checkpoint.id, {
        assistantNodeId: assistantNode.id,
        postSnapshotRef: postSnap?.ref ?? null,
      });

      const gitStatus = (await (
        await fetch(`${daemon.url}/api/threads/${encodeURIComponent(threadId)}/git/status`, {
          headers: { Cookie: cookie },
        })
      ).json()) as { isGitRepo: boolean; changedCount: number; suggestedMessage: string };
      expect(gitStatus.isGitRepo).toBe(true);
      expect(gitStatus.changedCount).toBe(1);
      expect(gitStatus.suggestedMessage).toContain("app.txt");

      // Time-travel undo restores file & prompt and hides turn nodes
      const undoResponse = (await (
        await fetch(`${daemon.url}/api/threads/${encodeURIComponent(threadId)}/time-travel/undo`, {
          method: "POST",
          headers,
          body: JSON.stringify({}),
        })
      ).json()) as { ok: boolean; promptText: string; filesRestored: boolean; nodes: unknown[] };
      expect(undoResponse.ok).toBe(true);
      expect(undoResponse.promptText).toBe("Change line2");
      expect(undoResponse.filesRestored).toBe(true);
      expect(readFileSync(join(tempDirectory, "app.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("line1\nline2\nline3\n");
      expect(undoResponse.nodes.length).toBe(0);

      // Time-travel redo restores file & nodes
      const redoResponse = (await (
        await fetch(`${daemon.url}/api/threads/${encodeURIComponent(threadId)}/time-travel/redo`, {
          method: "POST",
          headers,
          body: JSON.stringify({}),
        })
      ).json()) as { ok: boolean; filesRestored: boolean; nodes: unknown[] };
      expect(redoResponse.ok).toBe(true);
      expect(redoResponse.filesRestored).toBe(true);
      expect(readFileSync(join(tempDirectory, "app.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("line1\nline2-edited\nline3\n");
      expect(redoResponse.nodes.length).toBe(2);

      // Commit via Git Ship
      const commitResponse = await fetch(
        `${daemon.url}/api/threads/${encodeURIComponent(threadId)}/git/commit`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ message: "feat: edit line2" }),
        },
      );
      expect(commitResponse.status).toBe(200);
      const commitPayload = (await commitResponse.json()) as { committed: boolean; sha: string | null };
      expect(commitPayload.committed).toBe(true);
      expect(commitPayload.sha).toBeTruthy();

      // Compact endpoint creates compaction_checkpoint node
      daemon.store.appendNode({
        threadId,
        branchId,
        kind: "user_message",
        payload: { text: "A".repeat(8000) },
      });
      daemon.store.appendNode({
        threadId,
        branchId,
        kind: "assistant_message",
        payload: { text: "B".repeat(8000) },
      });
      const compactResponse = (await (
        await fetch(`${daemon.url}/api/threads/${encodeURIComponent(threadId)}/compact`, {
          method: "POST",
          headers,
          body: JSON.stringify({ keepRecentTokens: 1000 }),
        })
      ).json()) as { ok: boolean; compacted: boolean; node?: { kind: string } };
      expect(compactResponse.ok).toBe(true);
      expect(compactResponse.compacted).toBe(true);
      expect(compactResponse.node?.kind).toBe("compaction_checkpoint");
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  });

  test("delegates manual /compact to external harness drivers and forwards active native-llm model", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-compact-delegate-"));
    const dataDirectory = mkdtempSync(join(tmpdir(), "batten-compact-delegate-data-"));
    const providersDirectory = join(tempDirectory, "providers");
    mkdirSync(providersDirectory, { recursive: true });
    let capturedCompactModel = "";
    const compactServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const payload = (await request.json()) as { model?: string };
        capturedCompactModel = payload.model ?? "";
        return Response.json({
          choices: [{ message: { content: "Goal: Active model summary" } }],
        });
      },
    });
    writeFileSync(
      join(providersDirectory, "local-llm.toml"),
      [
        'id = "local-llm"',
        'label = "Local LLM"',
        'driver = "native-llm"',
        'apiFormat = "openai"',
        `baseUrl = "http://127.0.0.1:${compactServer.port}/v1"`,
        'defaultModel = "default-model"',
        'models = ["default-model", "active-model"]',
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(providersDirectory, "external-codex.toml"),
      [
        'id = "external-codex"',
        'label = "External Codex"',
        'driver = "codex-rpc"',
        `command = ["${process.execPath.replaceAll("\\", "\\\\")}", "-e", "process.exit(0)"]`,
        'defaultModel = "codex-model"',
        'models = ["codex-model"]',
      ].join("\n"),
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory,
      databasePath: ":memory:",
      providerDirectories: [providersDirectory],
      guardBinaryPath: join(tempDirectory, "missing-guard"),
    });
    const headers = {
      authorization: `Bearer ${daemon.token}`,
      origin: daemon.url,
      "content-type": "application/json",
    };

    try {
      const externalThread = daemon.store.createThread({
        title: "External Thread",
        workingDirectory: tempDirectory,
      });
      daemon.store.appendNode({
        threadId: externalThread.id,
        branchId: externalThread.activeBranchId,
        kind: "user_message",
        profileId: "external-codex",
        model: "codex-model",
        payload: { text: "Hello codex" },
      });
      const delegatedResponse = (await (
        await fetch(`${daemon.url}/api/threads/${encodeURIComponent(externalThread.id)}/compact`, {
          method: "POST",
          headers,
          body: JSON.stringify({ profileId: "external-codex", model: "codex-model" }),
        })
      ).json()) as { ok: boolean; compacted: boolean; delegated?: boolean; reason?: string };
      expect(delegatedResponse.ok).toBe(true);
      expect(delegatedResponse.compacted).toBe(false);
      expect(delegatedResponse.delegated).toBe(true);
      expect(delegatedResponse.reason).toContain("External Codex");

      const nativeThread = daemon.store.createThread({
        title: "Native Thread",
        workingDirectory: tempDirectory,
      });
      daemon.store.appendNode({
        threadId: nativeThread.id,
        branchId: nativeThread.activeBranchId,
        kind: "user_message",
        profileId: "local-llm",
        model: "active-model",
        payload: { text: "A".repeat(6000) },
      });
      daemon.store.appendNode({
        threadId: nativeThread.id,
        branchId: nativeThread.activeBranchId,
        kind: "assistant_message",
        profileId: "local-llm",
        model: "active-model",
        payload: { text: "B".repeat(6000) },
      });
      daemon.store.appendNode({
        threadId: nativeThread.id,
        branchId: nativeThread.activeBranchId,
        kind: "user_message",
        profileId: "local-llm",
        model: "active-model",
        payload: { text: "C".repeat(6000) },
      });
      daemon.store.appendNode({
        threadId: nativeThread.id,
        branchId: nativeThread.activeBranchId,
        kind: "assistant_message",
        profileId: "local-llm",
        model: "active-model",
        payload: { text: "D".repeat(6000) },
      });
      const nativeCompactResponse = (await (
        await fetch(`${daemon.url}/api/threads/${encodeURIComponent(nativeThread.id)}/compact`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            keepRecentTokens: 1000,
            profileId: "local-llm",
            model: "active-model",
          }),
        })
      ).json()) as {
        ok: boolean;
        compacted: boolean;
        checkpoint?: { modelUsed?: string | null; goal?: string };
      };
      expect(nativeCompactResponse.ok).toBe(true);
      expect(nativeCompactResponse.compacted).toBe(true);
      expect(capturedCompactModel).toBe("active-model");
      expect(nativeCompactResponse.checkpoint?.modelUsed).toBe("local-llm:active-model");
      expect(nativeCompactResponse.checkpoint?.goal).toBe("Active model summary");
    } finally {
      await daemon.close();
      compactServer.stop(true);
      rmSync(tempDirectory, { recursive: true, force: true });
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  });

  test("supports LAN single-use pairing code auth and project hooks trust endpoints", async () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), "batten-phase3-"));
    const dataDirectory = mkdtempSync(join(tmpdir(), "batten-phase3-data-"));
    mkdirSync(join(tempDirectory, ".batten"), { recursive: true });
    writeFileSync(
      join(tempDirectory, ".batten", "hooks.toml"),
      '[[hooks]]\nname = "noop"\nevent = "turn_end"\ncommand = ["echo", "ok"]\n',
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory,
      databasePath: ":memory:",
      allowLanOrigins: true,
      providerDirectories: [join(import.meta.dir, "../../../templates/providers")],
      quotaCollector: async () => [],
    });

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = (authResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const headers = { "Content-Type": "application/json", Cookie: cookie };

      // Pairing endpoints require auth to mint code, allow unauthenticated redeem once
      const unauthMint = await fetch(`${daemon.url}/api/auth/pairing-code`, { method: "POST" });
      expect(unauthMint.status).toBe(401);

      const minted = (await (
        await fetch(`${daemon.url}/api/auth/pairing-code`, {
          method: "POST",
          headers,
          body: JSON.stringify({}),
        })
      ).json()) as { code: string; expiresAt: string; urls: string[] };
      expect(minted.code.length).toBe(8);

      const firstPair = await fetch(`${daemon.url}/api/auth/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: minted.code }),
      });
      expect(firstPair.status).toBe(200);
      expect(firstPair.headers.get("set-cookie")).toContain("batten_session=");

      // Single-use: second attempt must fail
      const secondPair = await fetch(`${daemon.url}/api/auth/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: minted.code }),
      });
      expect(secondPair.status).toBe(401);

      // Project hooks inspect & trust toggle
      const initialHooks = (await (
        await fetch(
          `${daemon.url}/api/projects/hooks?cwd=${encodeURIComponent(tempDirectory)}`,
          { headers: { Cookie: cookie } },
        )
      ).json()) as { projectExists: boolean; projectTrusted: boolean };
      expect(initialHooks.projectExists).toBe(true);
      expect(initialHooks.projectTrusted).toBe(false);

      const trustedHooks = (await (
        await fetch(`${daemon.url}/api/projects/hooks/trust`, {
          method: "POST",
          headers,
          body: JSON.stringify({ cwd: tempDirectory, trusted: true }),
        })
      ).json()) as { projectTrusted: boolean };
      expect(trustedHooks.projectTrusted).toBe(true);
    } finally {
      await daemon.close();
      rmSync(tempDirectory, { recursive: true, force: true });
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  });

  test("enforces strict thread schemas, normalized malformed JSON errors, and LAN pairing code guard", async () => {
    const dataDirectory = mkdtempSync(join(tmpdir(), "batten-m2-validation-"));
    const repoDirectory = join(dataDirectory, "repo");
    mkdirSync(repoDirectory, { recursive: true });
    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory,
      databasePath: ":memory:",
      allowLanOrigins: false,
      providerDirectories: [],
      guardBinaryPath: join(dataDirectory, "missing-guard"),
    });

    try {
      // Malformed JSON on /api/auth/session returns 400 invalid_json, while missing/wrong token returns 401 invalid_token.
      const malformedAuth = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      });
      expect(malformedAuth.status).toBe(400);
      expect(await malformedAuth.json()).toEqual({ error: "invalid_json" });

      const wrongTokenAuth = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "wrong-token" }),
      });
      expect(wrongTokenAuth.status).toBe(401);
      expect(await wrongTokenAuth.json()).toEqual({ error: "invalid_token" });

      const validAuth = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = (validAuth.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const headers = { "Content-Type": "application/json", Cookie: cookie };

      // Strict CreateThreadBodySchema rejects `cwd` with explicit message mentioning `workingDirectory`.
      const badCwdRes = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "Bad cwd", cwd: repoDirectory }),
      });
      expect(badCwdRes.status).toBe(400);
      const badCwdJson = (await badCwdRes.json()) as { error: string };
      expect(badCwdJson.error).toContain("cwd");
      expect(badCwdJson.error).toContain("workingDirectory");

      // Normalized invalid_json error on malformed JSON body.
      const malformedThreadRes = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: "{not-json",
      });
      expect(malformedThreadRes.status).toBe(400);
      const malformedThreadJson = (await malformedThreadRes.json()) as { error: string };
      expect(malformedThreadJson.error.startsWith("invalid_json:")).toBe(true);

      const okThreadRes = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "Valid", workingDirectory: repoDirectory }),
      });
      expect(okThreadRes.status).toBe(201);
      const { thread } = (await okThreadRes.json()) as { thread: { id: string } };

      const badPatchRes = await fetch(`${daemon.url}/api/threads/${thread.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ cwd: repoDirectory }),
      });
      expect(badPatchRes.status).toBe(400);
      const badPatchJson = (await badPatchRes.json()) as { error: string };
      expect(badPatchJson.error).toContain("workingDirectory");

      // LAN disabled guards POST /api/auth/pairing-code and surfaces lanEnabled: false.
      const netStatus = (await (
        await fetch(`${daemon.url}/api/network/status`, { headers: { Cookie: cookie } })
      ).json()) as { lanEnabled: boolean };
      expect(netStatus.lanEnabled).toBe(false);

      const pairingRes = await fetch(`${daemon.url}/api/auth/pairing-code`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      expect(pairingRes.status).toBe(400);
      const pairingJson = (await pairingRes.json()) as { error: string; message: string };
      expect(pairingJson.error).toBe("lan_disabled");
      expect(pairingJson.message).toContain("--lan");
    } finally {
      await daemon.close();
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  });

  test("toggles remote access live without restart and persists across daemon restarts", async () => {
    const dataDirectory = mkdtempSync(join(tmpdir(), "batten-remote-toggle-"));
    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory,
      isolated: true,
    });
    let restartedDaemon: ReturnType<typeof startBattenDaemon> | null = null;
    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = (authResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const headers = { "Content-Type": "application/json", Cookie: cookie };

      const initialStatus = (await (
        await fetch(`${daemon.url}/api/network/status`, { headers: { Cookie: cookie } })
      ).json()) as { lanEnabled: boolean; lanLockedByCli: boolean; urls: string[] };
      expect(initialStatus.lanEnabled).toBe(false);
      expect(initialStatus.lanLockedByCli).toBe(false);

      const blockedPair = await fetch(`${daemon.url}/api/auth/pairing-code`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      expect(blockedPair.status).toBe(400);

      const enabledResponse = await fetch(`${daemon.url}/api/network/remote-access`, {
        method: "POST",
        headers,
        body: JSON.stringify({ enabled: true }),
      });
      expect(enabledResponse.status).toBe(200);
      const enabledPayload = (await enabledResponse.json()) as {
        lanEnabled: boolean;
        urls: string[];
        settings: { remoteAccessEnabled: boolean };
      };
      expect(enabledPayload.lanEnabled).toBe(true);
      expect(enabledPayload.settings.remoteAccessEnabled).toBe(true);
      expect(enabledPayload.urls.length).toBeGreaterThanOrEqual(1);

      const lanHealth = await fetch(`${enabledPayload.urls[0]}/api/health`);
      expect(lanHealth.status).toBe(200);

      const pairingResponse = await fetch(`${daemon.url}/api/auth/pairing-code`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      expect(pairingResponse.status).toBe(200);
      const pairingJson = (await pairingResponse.json()) as { code: string; urls: string[] };
      expect(pairingJson.code.length).toBe(8);
      expect(pairingJson.urls.length).toBeGreaterThanOrEqual(1);

      const disabledResponse = await fetch(`${daemon.url}/api/network/remote-access`, {
        method: "POST",
        headers,
        body: JSON.stringify({ enabled: false }),
      });
      expect(disabledResponse.status).toBe(200);
      const disabledPayload = (await disabledResponse.json()) as {
        lanEnabled: boolean;
        settings: { remoteAccessEnabled: boolean };
      };
      expect(disabledPayload.lanEnabled).toBe(false);
      expect(disabledPayload.settings.remoteAccessEnabled).toBe(false);

      const blockedAgain = await fetch(`${daemon.url}/api/auth/pairing-code`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      expect(blockedAgain.status).toBe(400);

      const reenableResponse = await fetch(`${daemon.url}/api/network/remote-access`, {
        method: "POST",
        headers,
        body: JSON.stringify({ enabled: true }),
      });
      expect(reenableResponse.status).toBe(200);
      await daemon.close();

      restartedDaemon = startBattenDaemon({
        port: 0,
        dataDirectory,
        isolated: true,
      });
      const restartAuth = await fetch(`${restartedDaemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: restartedDaemon.token }),
      });
      const restartCookie = (restartAuth.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const restartStatus = (await (
        await fetch(`${restartedDaemon.url}/api/network/status`, {
          headers: { Cookie: restartCookie },
        })
      ).json()) as { lanEnabled: boolean; urls: string[] };
      expect(restartStatus.lanEnabled).toBe(true);
      expect(restartStatus.urls.length).toBeGreaterThanOrEqual(1);
    } finally {
      if (restartedDaemon) {
        await restartedDaemon.close();
      } else {
        await daemon.close();
      }
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  });

  test("isolates non-default --data-dir, strips worktree slugs from projects, manages always-allow rules, compacts/exports storage, and settles guard warmup on close", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-m2-iso-"));
    const dataDirectory = join(tempRoot, "isolated-data");
    const repoDirectory = join(tempRoot, "clean-repo-name");
    mkdirSync(repoDirectory, { recursive: true });
    Bun.spawnSync(["git", "-C", repoDirectory, "init", "-b", "main"], { stdout: "pipe" });
    Bun.spawnSync(["git", "-C", repoDirectory, "config", "user.email", "test@example.com"], {
      stdout: "pipe",
    });
    Bun.spawnSync(["git", "-C", repoDirectory, "config", "user.name", "Test User"], {
      stdout: "pipe",
    });
    writeFileSync(join(repoDirectory, "index.ts"), "export const x = 1;\n", "utf8");
    Bun.spawnSync(["git", "-C", repoDirectory, "add", "index.ts"], { stdout: "pipe" });
    Bun.spawnSync(["git", "-C", repoDirectory, "commit", "-m", "init"], { stdout: "pipe" });

    // Create a fake crashing/slow guard binary so daemon.close() settles warmup promise cleanly.
    const fakeGuard = join(
      tempRoot,
      process.platform === "win32" ? "fake-guard.exe" : "fake-guard",
    );
    try {
      linkSync(process.execPath, fakeGuard);
    } catch {
      copyFileSync(process.execPath, fakeGuard);
    }

    // Save 1 user provider inside isolated dataDirectory to verify user providers load while host templates stay isolated.
    mkdirSync(join(dataDirectory, "providers"), { recursive: true });
    writeFileSync(
      join(dataDirectory, "providers", "iso-local.toml"),
      'id = "iso-local"\nlabel = "Iso Local"\ndriver = "native-llm"\napiFormat = "openai"\nbaseUrl = "http://127.0.0.1:11434/v1"\ndefaultModel = "qwen3"\nenabled = true\n',
      "utf8",
    );

    const savedOpenAiKey = process.env["OPENAI_API_KEY"];
    process.env["OPENAI_API_KEY"] = "host-openai-key-should-be-ignored";
    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory,
      guardBinaryPath: fakeGuard,
    });

    try {
      const authRes = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = (authRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const headers = { "Content-Type": "application/json", Cookie: cookie };

      // Isolated --data-dir ignores host OPENAI_API_KEY/CLIs while keeping templates & user providers.
      const providersJson = (await (
        await fetch(`${daemon.url}/api/providers`, { headers: { Cookie: cookie } })
      ).json()) as {
        templates: unknown[];
        statuses: Array<{ profile: { id: string } }>;
      };
      expect(providersJson.templates.length).toBeGreaterThanOrEqual(9);
      expect(providersJson.statuses.map((entry) => entry.profile.id)).toEqual(["iso-local"]);

      // Isolated --data-dir skips process.cwd() and ~/Documents/ until a thread uses a project.
      const emptyProjects = (await (
        await fetch(`${daemon.url}/api/projects`, { headers: { Cookie: cookie } })
      ).json()) as { projects: unknown[] };
      expect(emptyProjects.projects).toHaveLength(0);

      // Creating an explicit worktree thread strips the worktree subdir from knownProjects & inspect-project name.
      const wtThreadRes = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "WT slug check",
          workingDirectory: repoDirectory,
          workspaceMode: "auto-worktree",
        }),
      });
      expect(wtThreadRes.status).toBe(201);
      const wtJson = (await wtThreadRes.json()) as {
        thread: { id: string; activeBranchId: string; workingDirectory: string };
      };
      expect(wtJson.thread.workingDirectory).toContain(".worktrees");

      const projectsAfterWt = (await (
        await fetch(`${daemon.url}/api/projects`, { headers: { Cookie: cookie } })
      ).json()) as { projects: Array<{ name: string; path: string }> };
      expect(projectsAfterWt.projects).toHaveLength(1);
      expect(projectsAfterWt.projects[0]?.name).toBe("clean-repo-name");
      expect(projectsAfterWt.projects[0]?.path).not.toContain(".worktrees");

      const inspectedWt = (await (
        await fetch(
          `${daemon.url}/api/fs/inspect-project?directory=${encodeURIComponent(wtJson.thread.workingDirectory)}`,
          { headers: { Cookie: cookie } },
        )
      ).json()) as { name: string };
      expect(inspectedWt.name).toBe("clean-repo-name");

      // P2 #5: Always-allow POST + atomic PATCH.
      const addRuleRes = await fetch(`${daemon.url}/api/permissions/always-allow`, {
        method: "POST",
        headers,
        body: JSON.stringify({ key: "git push origin main" }),
      });
      expect(addRuleRes.status).toBe(201);
      const addedRuleJson = (await addRuleRes.json()) as {
        ok: boolean;
        key: string;
        alwaysAllowRules: Array<{ key: string; label: string }>;
      };
      expect(addedRuleJson.key).toBe("prefix:git push");
      expect(addedRuleJson.alwaysAllowRules.some((rule) => rule.key === "prefix:git push")).toBe(
        true,
      );

      // Invalid newKey preserves oldKey.
      const badPatchRule = await fetch(`${daemon.url}/api/permissions/always-allow`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ oldKey: "prefix:git push", newKey: "prefix:" }),
      });
      expect(badPatchRule.status).toBe(400);

      // Missing oldKey returns 404.
      const missingPatchRule = await fetch(`${daemon.url}/api/permissions/always-allow`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ oldKey: "prefix:nonexistent", newKey: "bun test" }),
      });
      expect(missingPatchRule.status).toBe(404);

      const okPatchRule = await fetch(`${daemon.url}/api/permissions/always-allow`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ oldKey: "prefix:git push", newKey: "bun test" }),
      });
      expect(okPatchRule.status).toBe(200);
      const patchedRuleJson = (await okPatchRule.json()) as {
        key: string;
        alwaysAllowRules: Array<{ key: string }>;
      };
      expect(patchedRuleJson.key).toBe("prefix:bun test");
      expect(patchedRuleJson.alwaysAllowRules.map((rule) => rule.key)).toEqual(["prefix:bun test"]);
      expect(readFileSync(join(dataDirectory, "always-allow.json"), "utf8")).toContain(
        "prefix:bun test",
      );

      // P1 #28: Storage export & compact.
      await fetch(`${daemon.url}/api/threads/${wtJson.thread.id}/nodes`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          branchId: wtJson.thread.activeBranchId,
          kind: "user_message",
          payload: { text: "Export check" },
        }),
      });

      const exportRes = await fetch(`${daemon.url}/api/storage/export`, {
        headers: { Cookie: cookie },
      });
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers.get("content-disposition")).toContain("batten-export.json");
      const exportJson = (await exportRes.json()) as {
        exportedAt: string;
        threads: Array<{ id: string; branches: unknown[]; nodesByBranch: Record<string, unknown[]> }>;
      };
      expect(exportJson.threads).toHaveLength(1);
      expect(exportJson.threads[0]?.nodesByBranch[wtJson.thread.activeBranchId]?.length).toBe(1);

      const compactRes = await fetch(`${daemon.url}/api/storage/compact`, {
        method: "POST",
        headers,
      });
      expect(compactRes.status).toBe(200);
      const compactJson = (await compactRes.json()) as {
        ok: boolean;
        databaseBytesBefore: number;
        databaseBytesAfter: number;
      };
      expect(compactJson.ok).toBe(true);
      expect(compactJson.databaseBytesBefore).toBeGreaterThan(0);
      expect(compactJson.databaseBytesAfter).toBeGreaterThan(0);
    } finally {
      if (savedOpenAiKey === undefined) {
        delete process.env["OPENAI_API_KEY"];
      } else {
        process.env["OPENAI_API_KEY"] = savedOpenAiKey;
      }
      await daemon.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("persists per-thread model selection across create, patch, and turn start", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-thread-model-"));
    const providerDir = join(tempRoot, "providers");
    const workDir = join(tempRoot, "work");
    const dataDir = join(tempRoot, "data");
    mkdirSync(providerDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    const daemon = await startBattenDaemon({
      port: 0,
      dataDirectory: dataDir,
      providerDirectories: [providerDir],
      databasePath: ":memory:",
      token: "model-test-token",
    });
    const headers = {
      Authorization: "Bearer model-test-token",
      "Content-Type": "application/json",
    };

    try {
      const createRes = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Model tracking",
          workingDirectory: workDir,
          lastProfileId: "antigravity",
          lastModel: "gemini-helium",
          lastEffort: "medium",
        }),
      });
      expect(createRes.status).toBe(201);
      const createdJson = (await createRes.json()) as {
        thread: {
          id: string;
          updatedAt: string;
          lastProfileId: string | null;
          lastModel: string | null;
          lastEffort: string | null;
          previousProfileId: string | null;
          previousModel: string | null;
          previousEffort: string | null;
        };
      };
      expect(createdJson.thread.lastProfileId).toBe("antigravity");
      expect(createdJson.thread.lastModel).toBe("gemini-helium");
      expect(createdJson.thread.lastEffort).toBe("medium");
      expect(createdJson.thread.previousProfileId).toBeNull();

      const patchRes = await fetch(`${daemon.url}/api/threads/${createdJson.thread.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          lastProfileId: "codex",
          lastModel: "gpt-6.3-astra",
          lastEffort: "high",
        }),
      });
      expect(patchRes.status).toBe(200);
      const patchedJson = (await patchRes.json()) as {
        thread: {
          updatedAt: string;
          lastProfileId: string | null;
          lastModel: string | null;
          lastEffort: string | null;
          previousProfileId: string | null;
          previousModel: string | null;
          previousEffort: string | null;
        };
      };
      expect(patchedJson.thread.lastProfileId).toBe("codex");
      expect(patchedJson.thread.lastModel).toBe("gpt-6.3-astra");
      expect(patchedJson.thread.lastEffort).toBe("high");
      expect(patchedJson.thread.previousProfileId).toBe("antigravity");
      expect(patchedJson.thread.previousModel).toBe("gemini-helium");
      expect(patchedJson.thread.previousEffort).toBe("medium");
      expect(patchedJson.thread.updatedAt).toBe(createdJson.thread.updatedAt);

      const getRes = await fetch(`${daemon.url}/api/threads/${createdJson.thread.id}`, {
        headers,
      });
      expect(getRes.status).toBe(200);
      const fetchedJson = (await getRes.json()) as {
        thread: { lastProfileId: string | null; previousProfileId: string | null };
      };
      expect(fetchedJson.thread.lastProfileId).toBe("codex");
      expect(fetchedJson.thread.previousProfileId).toBe("antigravity");
    } finally {
      await daemon.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("persists chat_widget and asking_submission nodes, enforces non-native Tier-1 prompt gating, and serves /api/mcp/ui-resource", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-daemon-widgets-"));
    const providerDirectory = join(tempRoot, "providers");
    const workDirectory = join(tempRoot, "work");
    const mcpCanonicalPath = join(tempRoot, "mcp.json");
    const mcpScriptPath = join(tempRoot, "ui-mcp.mjs");
    mkdirSync(providerDirectory, { recursive: true });
    mkdirSync(workDirectory, { recursive: true });

    writeFileSync(
      mcpScriptPath,
      [
        'import readline from "node:readline";',
        'const reader = readline.createInterface({ input: process.stdin });',
        'const send = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");',
        'reader.on("line", (line) => {',
        '  const trimmed = line.trim();',
        '  if (!trimmed) return;',
        '  const request = JSON.parse(trimmed);',
        '  if (request.method === "initialize") {',
        '    send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", serverInfo: { name: "ui-mcp", version: "0.1.0" }, capabilities: { tools: {}, resources: {} } } });',
        '    return;',
        '  }',
        '  if (request.method === "notifications/initialized") return;',
        '  if (request.method === "tools/list") {',
        '    send({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "open_view", description: "Open UI" }] } });',
        '    return;',
        '  }',
        '  if (request.method === "resources/read") {',
        '    if (request.params?.uri === "ui://panel/status") {',
        '      send({ jsonrpc: "2.0", id: request.id, result: { contents: [{ uri: "ui://panel/status", mimeType: "text/html;profile=mcp-app", text: "<div>Status UI</div>", _meta: { ui: { csp: { connectDomains: ["https://api.example.com"] } } } }] } });',
        '      return;',
        '    }',
        '    send({ jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "Not found" } });',
        '  }',
        '});',
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      mcpCanonicalPath,
      JSON.stringify({
        mcpServers: {
          "ui-mcp": {
            command: process.execPath,
            args: [mcpScriptPath],
            enabled: true,
          },
        },
      }),
      "utf8",
    );
    writeFileSync(
      join(providerDirectory, "widget-driver.toml"),
      [
        'id = "widget-driver"',
        'label = "Widget Driver"',
        'driver = "acp"',
        'command = ["mock-widget-acp"]',
        'defaultModel = "gpt-6.3-astra"',
        "",
      ].join("\n"),
      "utf8",
    );

    const mockLlmServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        const hasToolMessage = (body.messages ?? []).some((entry) => entry.role === "tool");
        const sseChunk = hasToolMessage
          ? [
              `data: ${JSON.stringify({ choices: [{ delta: { content: "Thanks for answering." } }] })}`,
              "",
              "data: [DONE]",
              "",
            ].join("\n")
          : [
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call-ask-batch",
                          function: {
                            name: "ask_user",
                            arguments: JSON.stringify({
                              questions: [
                                { id: "q1", question: "Pick target?", options: ["Web", "CLI"], allowFreeText: false },
                                { id: "q2", question: "Confirm deploy?", options: ["Yes", "No"] },
                              ],
                            }),
                          },
                        },
                      ],
                    },
                  },
                ],
              })}`,
              "",
              "data: [DONE]",
              "",
            ].join("\n");
        return new Response(sseChunk, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    writeFileSync(
      join(providerDirectory, "ask-driver.toml"),
      [
        'id = "ask-driver"',
        'label = "Ask Driver"',
        'driver = "native-llm"',
        `baseUrl = "http://127.0.0.1:${mockLlmServer.port}/v1"`,
        'apiFormat = "openai"',
        'defaultModel = "local-model"',
        "",
      ].join("\n"),
      "utf8",
    );

    const smallNonNativePrompt = buildTurnSystemPromptAppend({
      profileId: "agy-main",
      driver: "acp",
      prompt: "Show a table",
      workingDirectory: workDirectory,
      model: "gemini-4-hydrogen",
    });
    expect(smallNonNativePrompt).toContain("Tier 1 native structured outputs only");

    const frontierNonNativePrompt = buildTurnSystemPromptAppend({
      profileId: "agy-main",
      driver: "acp",
      prompt: "Show a table",
      workingDirectory: workDirectory,
      model: "gemini-helium",
    });
    expect(frontierNonNativePrompt).not.toContain("Tier 1 native structured outputs only");

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempRoot,
      databasePath: ":memory:",
      providerDirectories: [providerDirectory],
      mcpCanonicalPath,
      guardBinaryPath: join(tempRoot, "missing-guard"),
      quotaCollector: async () => [],
    });

    const widgetTestDriver: RuntimeDriver = {
      kind: "acp",
      async createInstance(profile) {
        return {
          profile,
          vendorSessionId: "widget-session-1",
          async startTurn(input, onEvent) {
            const turnId = "turn-widget-1";
            const now = () => new Date().toISOString();
            onEvent({
              type: "turn_started",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              profileId: profile.id,
              model: "gpt-6.3-astra",
              timestamp: now(),
            });
            onEvent({
              type: "tool_started",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId: "call-w1",
              toolName: "show_native_widget",
              arguments: { kind: "kpi_strip" },
              timestamp: now(),
            });
            onEvent({
              type: "tool_finished",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              callId: "call-w1",
              status: "ok",
              summary: "show_native_widget kpi_strip",
              widget: {
                widgetId: "widget-kpi-1",
                tier: 1,
                title: "Build Metrics",
                primitive: {
                  kind: "kpi_strip",
                  title: "Build Metrics",
                  items: [{ label: "Tests", value: 42, tone: "ok" }],
                },
              },
              timestamp: now(),
            });
            onEvent({
              type: "text_delta",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              delta: "Summary ready.",
              timestamp: now(),
            });
            onEvent({
              type: "turn_completed",
              threadId: input.threadId,
              branchId: input.branchId,
              turnId,
              status: "completed",
              timestamp: now(),
            });
          },
          async resolveApproval() {},
          async cancel() {},
          async dispose() {},
        };
      },
    };
    daemon.driverRegistry.register(widgetTestDriver);

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
      });
      const cookie = (authResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const headers = { "Content-Type": "application/json", Cookie: cookie };

      const ticketJson = (await (
        await fetch(`${daemon.url}/api/auth/ws-ticket`, {
          method: "POST",
          headers: { Cookie: cookie, Origin: daemon.url },
        })
      ).json()) as { ticket: string };

      const broadcastEvents: Array<Record<string, unknown>> = [];
      const socket = new WebSocket(
        `${daemon.url.replace("http://", "ws://")}/ws?ticket=${ticketJson.ticket}`,
      );
      await new Promise<void>((resolveOpen) => {
        socket.onopen = () => resolveOpen();
      });
      socket.onmessage = (messageEvent) => {
        try {
          const parsed = JSON.parse(String(messageEvent.data)) as Record<string, unknown>;
          if (parsed["type"] === "event_batch" && Array.isArray(parsed["events"])) {
            for (const entry of parsed["events"]) {
              broadcastEvents.push(entry as Record<string, unknown>);
            }
          } else {
            broadcastEvents.push(parsed);
          }
        } catch {
          // Ignore non-JSON frames.
        }
      };

      const threadResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "Widget persistence", workingDirectory: workDirectory }),
      });
      expect(threadResponse.status).toBe(201);
      const { thread } = (await threadResponse.json()) as {
        thread: { id: string; activeBranchId: string };
      };

      const turnResponse = await fetch(`${daemon.url}/api/threads/${thread.id}/turns?wait=true`, {
        method: "POST",
        headers,
        body: JSON.stringify({ profileId: "widget-driver", prompt: "Show metrics" }),
      });
      expect(turnResponse.status).toBe(200);

      await new Promise((resolveDelay) => setTimeout(resolveDelay, 40));

      const nodesJson = (await (
        await fetch(`${daemon.url}/api/threads/${thread.id}/nodes`, { headers: { Cookie: cookie } })
      ).json()) as {
        nodes: Array<{ kind: string; payload: Record<string, unknown> }>;
      };
      const widgetNode = nodesJson.nodes.find(
        (node) => node.kind === "system_note" && node.payload["subtype"] === "chat_widget",
      );
      expect(widgetNode).toBeDefined();
      expect((widgetNode?.payload["widget"] as { widgetId?: string })?.widgetId).toBe(
        "widget-kpi-1",
      );
      expect(
        broadcastEvents.some(
          (event) =>
            event["type"] === "node_appended" &&
            ((event["node"] as { payload?: { subtype?: string } })?.payload?.subtype ===
              "chat_widget"),
        ),
      ).toBe(true);

      // Verify /api/mcp/ui-resource validation and happy path.
      const invalidSchemeResponse = await fetch(
        `${daemon.url}/api/mcp/ui-resource?server=ui-mcp&uri=${encodeURIComponent("https://bad")}`,
        { headers: { Cookie: cookie } },
      );
      expect(invalidSchemeResponse.status).toBe(400);

      const missingServerResponse = await fetch(
        `${daemon.url}/api/mcp/ui-resource?server=missing&uri=${encodeURIComponent("ui://panel/status")}`,
        { headers: { Cookie: cookie } },
      );
      expect(missingServerResponse.status).toBe(404);

      const validResourceResponse = await fetch(
        `${daemon.url}/api/mcp/ui-resource?server=ui-mcp&uri=${encodeURIComponent("ui://panel/status")}`,
        { headers: { Cookie: cookie } },
      );
      expect(validResourceResponse.status).toBe(200);
      const resourceJson = (await validResourceResponse.json()) as {
        uri: string;
        mimeType: string;
        html: string;
        cspMeta?: { connectDomains?: string[] };
      };
      expect(resourceJson.uri).toBe("ui://panel/status");
      expect(resourceJson.html).toBe("<div>Status UI</div>");
      expect(resourceJson.cspMeta?.connectDomains).toEqual(["https://api.example.com"]);

      // Verify multi-question ask_user -> POST /questions/:questionId/answer persists asking_submission + node_appended.
      const askTurnPromise = fetch(`${daemon.url}/api/threads/${thread.id}/turns?wait=true`, {
        method: "POST",
        headers,
        body: JSON.stringify({ profileId: "ask-driver", prompt: "Ask me two questions" }),
      });

      const questionRequested = await new Promise<{
        questionId: string;
        questions: Array<{ id: string; allowFreeText: boolean }>;
      }>((resolveQuestion, rejectQuestion) => {
        const deadline = setTimeout(
          () => rejectQuestion(new Error("Timed out waiting for user_question_requested")),
          5_000,
        );
        const checkInterval = setInterval(() => {
          const found = broadcastEvents.find(
            (event) => event["type"] === "user_question_requested",
          );
          if (found && found["request"] && typeof found["request"] === "object") {
            clearTimeout(deadline);
            clearInterval(checkInterval);
            resolveQuestion(
              found["request"] as {
                questionId: string;
                questions: Array<{ id: string; allowFreeText: boolean }>;
              },
            );
          }
        }, 20);
      });

      expect(questionRequested.questions).toHaveLength(2);
      expect(questionRequested.questions[0]?.allowFreeText).toBe(true);
      expect(questionRequested.questions[1]?.allowFreeText).toBe(true);

      const pendingQuestionsBeforeAnswer = (await (
        await fetch(`${daemon.url}/api/threads/${thread.id}/questions`, {
          headers: { Cookie: cookie },
        })
      ).json()) as { questions: Array<{ questionId: string }> };
      expect(pendingQuestionsBeforeAnswer.questions.map((entry) => entry.questionId)).toEqual([
        questionRequested.questionId,
      ]);
      const pendingQuestionsOtherBranch = (await (
        await fetch(`${daemon.url}/api/threads/${thread.id}/questions?branchId=other`, {
          headers: { Cookie: cookie },
        })
      ).json()) as { questions: Array<{ questionId: string }> };
      expect(pendingQuestionsOtherBranch.questions).toEqual([]);

      const answerResponse = await fetch(
        `${daemon.url}/api/threads/${thread.id}/questions/${encodeURIComponent(questionRequested.questionId)}/answer`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ answer: "1) Web\n2) Yes" }),
        },
      );
      expect(answerResponse.status).toBe(200);

      const pendingQuestionsAfterAnswer = (await (
        await fetch(`${daemon.url}/api/threads/${thread.id}/questions`, {
          headers: { Cookie: cookie },
        })
      ).json()) as { questions: Array<{ questionId: string }> };
      expect(pendingQuestionsAfterAnswer.questions).toEqual([]);

      const askTurnResponse = await askTurnPromise;
      expect(askTurnResponse.status).toBe(200);
      const askTurnJson = (await askTurnResponse.json()) as { assistantText: string };
      expect(askTurnJson.assistantText).toBe("Thanks for answering.");

      await new Promise((resolveDelay) => setTimeout(resolveDelay, 40));

      const afterAskNodes = (await (
        await fetch(`${daemon.url}/api/threads/${thread.id}/nodes`, { headers: { Cookie: cookie } })
      ).json()) as {
        nodes: Array<{ kind: string; payload: Record<string, unknown> }>;
      };
      const submissionNode = afterAskNodes.nodes.find(
        (node) => node.kind === "system_note" && node.payload["subtype"] === "asking_submission",
      );
      expect(submissionNode).toBeDefined();
      expect(submissionNode?.payload["questionId"]).toBe(questionRequested.questionId);
      expect(submissionNode?.payload["status"]).toBe("submitted");
      expect(submissionNode?.payload["answer"]).toBe("1) Web\n2) Yes");
      expect(
        broadcastEvents.some(
          (event) =>
            event["type"] === "node_appended" &&
            ((event["node"] as { payload?: { subtype?: string } })?.payload?.subtype ===
              "asking_submission"),
        ),
      ).toBe(true);

      socket.close();
    } finally {
      mockLlmServer.stop(true);
      await daemon.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("buildInitialHistoryFromBranchNodes recovers prior context and respects compaction checkpoints", () => {
    const history = buildInitialHistoryFromBranchNodes([
      { kind: "user_message", payload: { text: "old question" } },
      { kind: "assistant_message", payload: { text: "old answer" } },
      { kind: "compaction_checkpoint", payload: { summary: "compacted summary" } },
      { kind: "user_message", payload: { text: "Pick a project idea" } },
      { kind: "tool_call", payload: { callId: "call-1", toolName: "bash" } },
      { kind: "tool_result", payload: { callId: "call-1", summary: "exit 0", status: "ok" } },
      { kind: "system_note", payload: { subtype: "assistant_step", text: "Workspace is empty." } },
      { kind: "tool_call", payload: { callId: "call-2", toolName: "ask_user" } },
      { kind: "tool_result", payload: { callId: "call-2", summary: "Interrupted", status: "error" } },
      { kind: "system_note", payload: { subtype: "turn_interrupted" } },
      { kind: "user_message", payload: { text: "Continue seamlessly...", hidden: true } },
    ]);

    expect(history).toEqual([
      { role: "user", content: "Pick a project idea" },
      {
        role: "assistant",
        content:
          "[Prior tools: bash (exit 0)]\n\nWorkspace is empty.\n\n[Prior tools: ask_user (Interrupted)]\n\n[Previous turn was interrupted by an app restart while waiting for the user to answer your ask_user question. The user never saw or skipped your question. Do NOT guess or build ahead on your own; ask your clarifying question again with ask_user.]",
      },
    ]);
  });

  test("exposes approval and cost telemetry across judge, traces, and usage endpoints", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-telemetry-api-"));
    const daemon = await startBattenDaemon({
      dataDirectory: tempRoot,
      isolated: true,
      port: 0,
    });

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = authResponse.headers.get("set-cookie")?.split(";")[0] ?? "";

      const thread = daemon.store.createThread({
        title: "Telemetry Thread",
        workingDirectory: tempRoot,
      });
      daemon.store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        kind: "assistant_message",
        profileId: "openmath-os",
        model: "deepseek/deepseek-v4.1-flash",
        payload: {
          text: "Done",
          durationMs: 420,
          usage: { inputTokens: 1_000_000, outputTokens: 500_000, cachedTokens: 600_000 },
        },
      });

      const judgePayload = (await (
        await fetch(`${daemon.url}/api/permissions/judge`, {
          headers: { Cookie: cookie },
        })
      ).json()) as { telemetry?: { totalDecisions: number; judge: { calls: number } } };
      expect(judgePayload.telemetry).toBeDefined();
      expect(typeof judgePayload.telemetry?.totalDecisions).toBe("number");
      expect(typeof judgePayload.telemetry?.judge.calls).toBe("number");

      const tracesPayload = (await (
        await fetch(`${daemon.url}/api/debug/traces?limit=20`, {
          headers: { Cookie: cookie },
        })
      ).json()) as { traces: unknown[]; summary?: { autoHandledPercent: number } };
      expect(Array.isArray(tracesPayload.traces)).toBe(true);
      expect(tracesPayload.summary).toBeDefined();
      expect(typeof tracesPayload.summary?.autoHandledPercent).toBe("number");

      const usagePayload = (await (
        await fetch(`${daemon.url}/api/usage?window=7d`, {
          headers: { Cookie: cookie },
        })
      ).json()) as {
        totals: { estimatedCostUsd: number; cacheSavingsUsd: number; pricedTurns: number };
        approvalTelemetry?: { totalDecisions: number };
      };
      expect(usagePayload.totals.pricedTurns).toBe(1);
      expect(usagePayload.totals.estimatedCostUsd).toBeCloseTo(0.7, 6);
      expect(usagePayload.totals.cacheSavingsUsd).toBeCloseTo(0.12, 6);
      expect(usagePayload.approvalTelemetry).toBeDefined();
    } finally {
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });

  test("manages schedules, background execution settings, and /api/activity snapshot", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-bg-activity-"));
    const daemon = await startBattenDaemon({
      dataDirectory: tempRoot,
      isolated: true,
      port: 0,
    });

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = authResponse.headers.get("set-cookie")?.split(";")[0] ?? "";
      const headers = { "content-type": "application/json", Cookie: cookie };

      const patchSettings = await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          backgroundCronWhenClosed: true,
          maxConcurrentBackgroundTasks: 2,
        }),
      });
      expect(patchSettings.status).toBe(200);
      const patchedJson = (await patchSettings.json()) as {
        settings: { backgroundCronWhenClosed: boolean; maxConcurrentBackgroundTasks: number };
      };
      expect(patchedJson.settings.backgroundCronWhenClosed).toBe(true);
      expect(patchedJson.settings.maxConcurrentBackgroundTasks).toBe(2);

      const createSched = await fetch(`${daemon.url}/api/schedules`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          threadId: "thread-sched",
          branchId: "main",
          cronExpression: "*/10 * * * *",
          prompt: "Check CI",
          exactTiming: true,
        }),
      });
      expect(createSched.status).toBe(201);
      const createdJson = (await createSched.json()) as { schedule: { id: string; status: string } };
      expect(createdJson.schedule.status).toBe("active");

      const pauseRes = await fetch(
        `${daemon.url}/api/schedules/${encodeURIComponent(createdJson.schedule.id)}/pause`,
        { method: "POST", headers },
      );
      expect(pauseRes.status).toBe(200);

      const resumeRes = await fetch(
        `${daemon.url}/api/schedules/${encodeURIComponent(createdJson.schedule.id)}/resume`,
        { method: "POST", headers },
      );
      expect(resumeRes.status).toBe(200);

      const activity = (await (
        await fetch(`${daemon.url}/api/activity`, { headers: { Cookie: cookie } })
      ).json()) as {
        schedules: Array<{ id: string }>;
        tasks: unknown[];
        maxConcurrent: number;
        activeGoals: unknown[];
      };
      expect(activity.maxConcurrent).toBe(2);
      expect(activity.schedules.some((entry) => entry.id === createdJson.schedule.id)).toBe(true);

      const deleteRes = await fetch(
        `${daemon.url}/api/schedules/${encodeURIComponent(createdJson.schedule.id)}`,
        { method: "DELETE", headers },
      );
      expect(deleteRes.status).toBe(200);
    } finally {
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });

  test("cancel during pending approval broadcasts approval_resolved, clears pendingApprovals, and allows immediate follow-up turn", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-cancel-approval-"));
    const workDirectory = join(tempRoot, "workspace");
    const providersDirectory = join(tempRoot, "providers");
    const mockScriptPath = join(tempRoot, "mock-acp-approval.ts");
    mkdirSync(workDirectory, { recursive: true });
    mkdirSync(providersDirectory, { recursive: true });

    const mockAcpScript = `
const decoder = new TextDecoder();
let remainder = "";
let turnNumber = 0;
let activePromptId = null;
function send(payload) {
  process.stdout.write(JSON.stringify(payload) + "\\n");
}
for await (const chunk of process.stdin) {
  remainder += decoder.decode(chunk, { stream: true });
  let newlineIndex = remainder.indexOf("\\n");
  while (newlineIndex >= 0) {
    const line = remainder.slice(0, newlineIndex).trim();
    remainder = remainder.slice(newlineIndex + 1);
    if (line.length > 0) {
      const message = JSON.parse(line);
      if (message.method === "initialize") {
        send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      } else if (message.method === "session/new") {
        send({ id: message.id, result: { sessionId: "acp-cancel-session" } });
      } else if (message.method === "session/prompt") {
        turnNumber += 1;
        if (turnNumber === 1) {
          activePromptId = message.id;
          send({
            id: 901,
            method: "session/request_permission",
            params: {
              sessionId: "acp-cancel-session",
              toolCall: { toolCallId: "tc-rm-1", title: "rm -rf scratch", kind: "execute" },
              options: [
                { optionId: "allow", name: "Allow once", kind: "allow_once" },
                { optionId: "reject", name: "Reject", kind: "reject_once" },
              ],
            },
          });
        } else {
          send({
            method: "session/update",
            params: {
              sessionId: "acp-cancel-session",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "follow-up-ok" },
              },
            },
          });
          send({ id: message.id, result: { stopReason: "end_turn" } });
        }
      } else if (message.method === "session/cancel" && activePromptId !== null) {
        const promptId = activePromptId;
        activePromptId = null;
        send({ id: promptId, result: { stopReason: "cancelled" } });
      }
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;
    writeFileSync(mockScriptPath, mockAcpScript, "utf8");
    writeFileSync(
      join(providersDirectory, "mock-cancel-approval.toml"),
      [
        'id = "mock-cancel-approval"',
        'label = "Mock Cancel Approval"',
        'driver = "acp"',
        `command = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(mockScriptPath)}]`,
        'auth_kind = "none"',
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = await startBattenDaemon({
      dataDirectory: tempRoot,
      databasePath: ":memory:",
      isolated: true,
      port: 0,
      providerDirectories: [providersDirectory],
      quotaCollector: async () => [],
    });

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = authResponse.headers.get("set-cookie")?.split(";")[0] ?? "";
      const headers = { "content-type": "application/json", Cookie: cookie };

      const ticket = (await (
        await fetch(`${daemon.url}/api/auth/ws-ticket`, {
          method: "POST",
          headers: { Cookie: cookie, Origin: daemon.url },
        })
      ).json()) as { ticket: string };
      const wsEvents: Array<Record<string, unknown>> = [];
      const socket = new WebSocket(`${daemon.url.replace("http://", "ws://")}/ws?ticket=${ticket.ticket}`);
      await new Promise<void>((resolveOpen, rejectOpen) => {
        socket.onopen = () => resolveOpen();
        socket.onerror = () => rejectOpen(new Error("ws failed"));
      });
      socket.onmessage = (event) => {
        wsEvents.push(JSON.parse(String(event.data)) as Record<string, unknown>);
      };

      const created = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers,
          body: JSON.stringify({ title: "Cancel approval", workingDirectory: workDirectory }),
        })
      ).json()) as { thread: { id: string } };
      const threadId = created.thread.id;

      const firstTurn = await fetch(`${daemon.url}/api/threads/${threadId}/turns`, {
        method: "POST",
        headers,
        body: JSON.stringify({ profileId: "mock-cancel-approval", prompt: "first" }),
      });
      expect(firstTurn.status).toBe(202);

      const approvalDeadlineMs = Date.now() + 5000;
      while (
        Date.now() < approvalDeadlineMs &&
        !wsEvents.some((entry) => entry["type"] === "approval_requested")
      ) {
        await Bun.sleep(20);
      }
      const approvalRequested = wsEvents.find((entry) => entry["type"] === "approval_requested");
      expect(approvalRequested).toBeDefined();
      const requestedId = (
        approvalRequested?.["request"] as { approvalId?: string } | undefined
      )?.approvalId;
      expect(typeof requestedId).toBe("string");

      const cancelResponse = await fetch(`${daemon.url}/api/threads/${threadId}/cancel`, {
        method: "POST",
        headers,
      });
      expect(cancelResponse.status).toBe(200);

      const pendingAfter = (await (
        await fetch(`${daemon.url}/api/approvals`, { headers: { Cookie: cookie } })
      ).json()) as { approvals: unknown[] };
      expect(pendingAfter.approvals).toHaveLength(0);
      expect(
        wsEvents.some(
          (entry) =>
            entry["type"] === "approval_resolved" &&
            (entry["decision"] as { approvalId?: string } | undefined)?.approvalId === requestedId,
        ),
      ).toBe(true);

      const followUpTurn = await fetch(`${daemon.url}/api/threads/${threadId}/turns`, {
        method: "POST",
        headers,
        body: JSON.stringify({ profileId: "mock-cancel-approval", prompt: "send now" }),
      });
      expect(followUpTurn.status).toBe(202);

      socket.close();
    } finally {
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });

  test("cancel with reason=redirect repairs dangling tool calls without inserting a visible turn_interrupted note", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-redirect-cancel-"));
    const workDirectory = join(tempRoot, "workspace");
    mkdirSync(workDirectory, { recursive: true });
    const daemon = await startBattenDaemon({
      dataDirectory: tempRoot,
      databasePath: ":memory:",
      isolated: true,
      port: 0,
      quotaCollector: async () => [],
    });

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = authResponse.headers.get("set-cookie")?.split(";")[0] ?? "";
      const headers = { "content-type": "application/json", Cookie: cookie };

      const created = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers,
          body: JSON.stringify({ title: "Redirect cancel", workingDirectory: workDirectory }),
        })
      ).json()) as { thread: { id: string; activeBranchId: string } };
      const threadId = created.thread.id;
      const branchId = created.thread.activeBranchId;

      daemon.store.appendNode({
        threadId,
        branchId,
        kind: "user_message",
        searchText: "run check",
        payload: { text: "run check" },
      });
      daemon.store.appendNode({
        threadId,
        branchId,
        kind: "tool_call",
        searchText: "bash",
        payload: { callId: "call-redirect-1", toolName: "bash", arguments: { command: "ls" } },
      });

      const cancelResponse = await fetch(`${daemon.url}/api/threads/${threadId}/cancel`, {
        method: "POST",
        headers,
        body: JSON.stringify({ reason: "redirect" }),
      });
      expect(cancelResponse.status).toBe(200);

      const branchNodes = daemon.store.getBranchNodes(threadId, branchId);
      const repairedResult = branchNodes.find(
        (node) => node.kind === "tool_result" && node.payload["callId"] === "call-redirect-1",
      );
      expect(repairedResult).toBeDefined();
      expect(repairedResult?.payload["summary"]).toBe("Stopped because user sent a new message");
      expect(
        branchNodes.some(
          (node) =>
            node.kind === "system_note" && node.payload["subtype"] === "turn_interrupted",
        ),
      ).toBe(false);
    } finally {
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });

  test("wakeup turns suppress NO_REPLY, trigger circuit breaker after 6 rapid triggers, and goal pause/resume + real spentUsd budget work", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-bg-v2-daemon-"));
    const workDirectory = join(tempRoot, "workspace");
    const providersDirectory = join(tempRoot, "providers");
    mkdirSync(workDirectory, { recursive: true });
    mkdirSync(providersDirectory, { recursive: true });

    let callIndex = 0;
    const mockLlm = Bun.serve({
      port: 0,
      async fetch() {
        callIndex += 1;
        // Calls 1..6 return NO_REPLY (silent cron/heartbeat checks)
        const payloadText = callIndex <= 6 ? "NO_REPLY" : "Round done";
        const body = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: payloadText } }] })}`,
          "",
          `data: ${JSON.stringify({
            choices: [{ finish_reason: "stop" }],
            usage: { prompt_tokens: 100_000, completion_tokens: 10_000 },
          })}`,
          "",
          "data: [DONE]",
          "",
          "",
        ].join("\n");
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    writeFileSync(
      join(providersDirectory, "mock-bg-llm.toml"),
      [
        'id = "mock-bg-llm"',
        'label = "Mock BG LLM"',
        'driver = "native-llm"',
        'apiFormat = "openai"',
        `baseUrl = "http://127.0.0.1:${mockLlm.port}/v1"`,
        'defaultModel = "gpt-4o"',
        'models = ["gpt-4o"]',
        'envKeys = []',
        'enabled = true',
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = await startBattenDaemon({
      dataDirectory: tempRoot,
      databasePath: ":memory:",
      isolated: true,
      port: 0,
      providerDirectories: [providersDirectory],
      quotaCollector: async () => [],
    });

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = authResponse.headers.get("set-cookie")?.split(";")[0] ?? "";
      const headers = { "content-type": "application/json", Cookie: cookie };

      const created = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers,
          body: JSON.stringify({ title: "BG v2", workingDirectory: workDirectory }),
        })
      ).json()) as { thread: { id: string; activeBranchId: string } };
      const threadId = created.thread.id;
      const branchId = created.thread.activeBranchId;

      // Seed 7 rapid timers to verify NO_REPLY suppression (1..6) and circuit breaker (7).
      for (let i = 1; i <= 7; i += 1) {
        await fetch(`${daemon.url}/api/schedules`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            threadId,
            branchId,
            durationSeconds: 0.06 * i,
            prompt: `Ping ${i}`,
          }),
        });
        await Bun.sleep(160);
      }

      const deadlineMs = Date.now() + 5000;
      while (Date.now() < deadlineMs) {
        const nodes = daemon.store.getBranchNodes(threadId, branchId);
        if (nodes.some((node) => node.kind === "system_note" && node.payload["subtype"] === "wakeup_paused")) {
          break;
        }
        await Bun.sleep(40);
      }

      const nodesAfterWakeups = daemon.store.getBranchNodes(threadId, branchId);
      expect(callIndex).toBe(6);
      expect(
        nodesAfterWakeups.filter((node) => node.kind === "assistant_message"),
      ).toHaveLength(0);
      expect(
        nodesAfterWakeups.some(
          (node) =>
            node.kind === "system_note" && node.payload["subtype"] === "wakeup_paused",
        ),
      ).toBe(true);

      // Verify goal resume from a paused SQLite record preserves rounds and hits budget_exceeded using real gpt-4o usage.
      daemon.store.upsertGoalRun({
        id: "goal-budget-test",
        threadId,
        branchId,
        goal: "Improve tests",
        status: "paused",
        maxRounds: 5,
        maxDurationMinutes: 30,
        maxBudgetUsd: 0.25,
        spentUsd: 0.1,
        ledgerJson: JSON.stringify({
          goal: "Improve tests",
          status: "paused",
          maxRounds: 5,
          maxBudgetUsd: 0.25,
          spentUsd: 0.1,
          roundsRun: 1,
          rounds: [
            {
              round: 1,
              escalated: false,
              editedFiles: [],
              tamperedTests: [],
              verifyPassed: false,
              passedCount: 0,
              failedCount: 1,
              failureSignature: "sig-1",
              rolledBack: false,
              skeptic: null,
              workerSummary: "Round 1",
            },
          ],
          reason: "Paused after daemon restart",
          updatedAt: new Date().toISOString(),
        }),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      const activityBefore = (await (
        await fetch(`${daemon.url}/api/activity`, { headers: { Cookie: cookie } })
      ).json()) as { activeGoals: Array<{ threadId: string; ledger: { status: string } }> };
      expect(activityBefore.activeGoals.some((entry) => entry.threadId === threadId && entry.ledger.status === "paused")).toBe(true);

      const resumeResponse = await fetch(`${daemon.url}/api/threads/${threadId}/goal/resume`, {
        method: "POST",
        headers,
      });
      expect(resumeResponse.status).toBe(202);
      const resumeJson = (await resumeResponse.json()) as { startRound: number };
      expect(resumeJson.startRound).toBe(2);

      const goalDeadlineMs = Date.now() + 5000;
      let latestGoal = daemon.store.getLatestGoalRun(threadId);
      while (Date.now() < goalDeadlineMs && latestGoal?.status === "running") {
        await Bun.sleep(40);
        latestGoal = daemon.store.getLatestGoalRun(threadId);
      }
      expect(latestGoal?.spentUsd).toBeGreaterThan(0.25);
      expect(["budget_exceeded", "verified", "failed"]).toContain(latestGoal?.status ?? "");
    } finally {
      mockLlm.stop(true);
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });

  test("isolated schedules honor backgroundModel override, suppress NO_REPLY as silent, and post schedule_report on alerts", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-isolated-sched-"));
    const workDirectory = join(tempRoot, "workspace");
    const providersDirectory = join(tempRoot, "providers");
    mkdirSync(workDirectory, { recursive: true });
    mkdirSync(providersDirectory, { recursive: true });

    const seenModels: string[] = [];
    let callNumber = 0;
    const mockLlm = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { model?: string };
        seenModels.push(String(body.model ?? ""));
        callNumber += 1;
        const replyText = callNumber === 1 ? "NO_REPLY" : "CI failed on main";
        const stream = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: replyText } }] })}`,
          "",
          `data: ${JSON.stringify({ choices: [{ finish_reason: "stop" }] })}`,
          "",
          "data: [DONE]",
          "",
          "",
        ].join("\n");
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    writeFileSync(
      join(providersDirectory, "mock-util.toml"),
      [
        'id = "mock-util"',
        'label = "Mock Utility"',
        'driver = "native-llm"',
        'apiFormat = "openai"',
        `baseUrl = "http://127.0.0.1:${mockLlm.port}/v1"`,
        'defaultModel = "main-model"',
        'models = ["main-model", "cheap-flash"]',
        'envKeys = []',
        'enabled = true',
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = await startBattenDaemon({
      dataDirectory: tempRoot,
      databasePath: ":memory:",
      isolated: true,
      port: 0,
      providerDirectories: [providersDirectory],
      quotaCollector: async () => [],
    });

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = authResponse.headers.get("set-cookie")?.split(";")[0] ?? "";
      const headers = { "content-type": "application/json", Cookie: cookie };

      const patchRes = await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          backgroundModelProfileId: "mock-util",
          backgroundModel: "cheap-flash",
        }),
      });
      expect(patchRes.status).toBe(200);

      const created = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            title: "Isolated sched",
            workingDirectory: workDirectory,
            lastProfileId: "mock-util",
            lastModel: "main-model",
          }),
        })
      ).json()) as { thread: { id: string; activeBranchId: string } };
      const threadId = created.thread.id;
      const branchId = created.thread.activeBranchId;

      const silentSched = (await (
        await fetch(`${daemon.url}/api/schedules`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            threadId,
            branchId,
            durationSeconds: 0.05,
            prompt: "Silent health check",
            executionMode: "isolated",
          }),
        })
      ).json()) as { schedule: { id: string } };

      const alertSched = (await (
        await fetch(`${daemon.url}/api/schedules`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            threadId,
            branchId,
            durationSeconds: 0.25,
            prompt: "Check CI",
            executionMode: "isolated",
          }),
        })
      ).json()) as { schedule: { id: string } };

      const deadlineMs = Date.now() + 4000;
      while (Date.now() < deadlineMs) {
        const nodes = daemon.store.getBranchNodes(threadId, branchId);
        if (
          nodes.some(
            (node) => node.kind === "system_note" && node.payload["subtype"] === "schedule_report",
          )
        ) {
          break;
        }
        await Bun.sleep(40);
      }

      expect(seenModels).toEqual(["cheap-flash", "cheap-flash"]);
      const reportNodes = daemon.store
        .getBranchNodes(threadId, branchId)
        .filter(
          (node) => node.kind === "system_note" && node.payload["subtype"] === "schedule_report",
        );
      expect(reportNodes).toHaveLength(1);
      expect(reportNodes[0]?.payload["text"]).toBe("CI failed on main");
      expect(daemon.store.getSchedule(silentSched.schedule.id)?.lastOutcome).toBe("silent");
      expect(daemon.store.getSchedule(alertSched.schedule.id)?.lastOutcome).toBe("ok");
    } finally {
      mockLlm.stop(true);
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });

  test("non-git diff endpoint omits deleted scratch files that were only added", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-nongit-diff-"));
    const workDirectory = join(tempRoot, "workspace");
    mkdirSync(workDirectory, { recursive: true });
    writeFileSync(join(workDirectory, "kept.py"), "print('ok')\n", "utf8");

    const daemon = await startBattenDaemon({
      dataDirectory: tempRoot,
      isolated: true,
      port: 0,
    });

    try {
      const authResponse = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: daemon.token }),
      });
      const cookie = authResponse.headers.get("set-cookie")?.split(";")[0] ?? "";
      const headers = { "content-type": "application/json", Cookie: cookie };

      const created = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers,
          body: JSON.stringify({ title: "Non-git diff", workingDirectory: workDirectory }),
        })
      ).json()) as { thread: { id: string; activeBranchId: string } };

      daemon.store.appendNode({
        threadId: created.thread.id,
        branchId: created.thread.activeBranchId,
        kind: "file_diff",
        searchText: "_probe.py",
        payload: {
          filePath: "_probe.py",
          patch: "@@ -0,0 +1,1 @@\n+print('temp')",
          additions: 1,
          deletions: 0,
        },
      });
      daemon.store.appendNode({
        threadId: created.thread.id,
        branchId: created.thread.activeBranchId,
        kind: "file_diff",
        searchText: "kept.py",
        payload: {
          filePath: "kept.py",
          patch: "@@ -0,0 +1,1 @@\n+print('ok')",
          additions: 1,
          deletions: 0,
        },
      });

      const diffPayload = (await (
        await fetch(`${daemon.url}/api/threads/${created.thread.id}/diff`, {
          headers: { Cookie: cookie },
        })
      ).json()) as {
        files: Array<{ filePath: string; additions: number; deletions: number }>;
        totalAdditions: number;
        totalDeletions: number;
      };
      expect(diffPayload.files.map((file) => file.filePath)).toEqual(["kept.py"]);
      expect(diffPayload.totalAdditions).toBe(1);
      expect(diffPayload.totalDeletions).toBe(0);
    } finally {
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });

  test("supports cross-session snapshot, message (note/waitForReply), operate, prompt injection, and CLI bridge", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-cross-daemon-"));
    const providerDirectory = join(tempRoot, "providers");
    const workDirectory = join(tempRoot, "workspace");
    mkdirSync(providerDirectory, { recursive: true });
    mkdirSync(workDirectory, { recursive: true });

    const seenSystemPrompts: string[] = [];
    const mockServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const payload = (await request.json()) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        const joinedUserText = (payload.messages ?? [])
          .filter((entry) => entry.role === "user")
          .map((entry) => String(entry.content ?? ""))
          .join("\n");
        seenSystemPrompts.push(joinedUserText);
        const reply = joinedUserText.includes("Ping from session A")
          ? "Pong from session B"
          : "Context received.";
        const sse = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}`,
          "",
          "data: [DONE]",
          "",
        ].join("\n");
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    writeFileSync(
      join(providerDirectory, "mock-cross.toml"),
      [
        'id = "mock-cross"',
        'label = "Mock Cross"',
        'driver = "native-llm"',
        'apiFormat = "openai"',
        `baseUrl = "http://127.0.0.1:${mockServer.port}/v1"`,
        'defaultModel = "mock-model"',
        'envKeys = []',
        "",
      ].join("\n"),
      "utf8",
    );

    const daemon = await startBattenDaemon({
      dataDirectory: tempRoot,
      providerDirectories: [providerDirectory],
      isolated: false,
      port: 0,
    });

    try {
      const infoPath = join(tempRoot, "daemon.info.json");
      expect(existsSync(infoPath)).toBe(true);
      const infoRaw = readFileSync(infoPath, "utf8");
      expect(infoRaw).not.toContain(daemon.token);
      const infoJson = JSON.parse(infoRaw) as { url: string; pid: number };
      expect(infoJson.url).toBe(daemon.url);
      expect(infoJson.pid).toBe(process.pid);

      const authHeaders = {
        Authorization: `Bearer ${daemon.token}`,
        "Content-Type": "application/json",
      };

      const threadA = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            title: "Session Alpha",
            workingDirectory: workDirectory,
            lastProfileId: "mock-cross",
            lastModel: "mock-model",
          }),
        })
      ).json()) as { thread: { id: string; activeBranchId: string } };

      const threadB = (await (
        await fetch(`${daemon.url}/api/threads`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            title: "Session Beta",
            workingDirectory: workDirectory,
            lastProfileId: "mock-cross",
            lastModel: "mock-model",
          }),
        })
      ).json()) as { thread: { id: string; activeBranchId: string } };

      daemon.store.appendNode({
        threadId: threadB.thread.id,
        branchId: threadB.thread.activeBranchId,
        kind: "assistant_message",
        profileId: "mock-cross",
        model: "mock-model",
        payload: { text: "Beta discovered a bug in cache invalidation." },
      });
      daemon.store.createThreadTask({
        threadId: threadB.thread.id,
        title: "Fix cache TTL reset",
      });

      // 1. Mentioning @session:<B> in Session A injects [Referenced Sessions] block.
      const turnResponse = await fetch(`${daemon.url}/api/threads/${threadA.thread.id}/turns`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          profileId: "mock-cross",
          model: "mock-model",
          prompt: `Summarize @session:${threadB.thread.id}`,
        }),
      });
      expect(turnResponse.status).toBe(202);
      const waitDeadline = Date.now() + 5_000;
      while (Date.now() < waitDeadline && seenSystemPrompts.length === 0) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 40));
      }
      expect(seenSystemPrompts[0] ?? "").toContain("[Referenced Sessions]");
      expect(seenSystemPrompts[0] ?? "").toContain("Session Beta");
      expect(seenSystemPrompts[0] ?? "").toContain("cache invalidation");

      // 2. Snapshot endpoint returns messages and tasks.
      const snapshotResponse = await fetch(
        `${daemon.url}/api/threads/${threadB.thread.id}/snapshot?include=all&limit=10`,
        { headers: authHeaders },
      );
      expect(snapshotResponse.status).toBe(200);
      const snapshotJson = (await snapshotResponse.json()) as { ok: boolean; text: string };
      expect(snapshotJson.ok).toBe(true);
      expect(snapshotJson.text).toContain("Fix cache TTL reset");

      // 3. Cross-message passive note appends node with crossSession metadata.
      const noteResponse = await fetch(
        `${daemon.url}/api/threads/${threadB.thread.id}/cross-message`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            fromThreadId: threadA.thread.id,
            message: "Heads up from Alpha",
            mode: "note",
          }),
        },
      );
      expect(noteResponse.status).toBe(200);
      const betaNodesAfterNote = daemon.store.getBranchNodes(
        threadB.thread.id,
        threadB.thread.activeBranchId,
      );
      const noteNode = betaNodesAfterNote.find(
        (node) => node.payload["text"] === "Heads up from Alpha",
      );
      expect(noteNode?.payload["crossSession"]).toMatchObject({
        fromThreadId: threadA.thread.id,
        fromTitle: "Session Alpha",
        mode: "note",
      });

      // 4. Cross-message send with waitForReply returns Session B's live reply.
      const sendResponse = await fetch(
        `${daemon.url}/api/threads/${threadB.thread.id}/cross-message`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            fromThreadId: threadA.thread.id,
            message: "Ping from session A",
            mode: "send",
            waitForReply: true,
            timeoutSeconds: 15,
          }),
        },
      );
      expect(sendResponse.status).toBe(200);
      const sendJson = (await sendResponse.json()) as { ok: boolean; replyText?: string };
      expect(sendJson.ok).toBe(true);
      expect(sendJson.replyText).toContain("Pong from session B");

      // 5. Cross-operate status, fork, sync_context, copy_tasks.
      const statusResponse = await fetch(
        `${daemon.url}/api/threads/${threadB.thread.id}/cross-operate`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ action: "status" }),
        },
      );
      expect(statusResponse.status).toBe(200);
      expect(((await statusResponse.json()) as { ok: boolean }).ok).toBe(true);

      const copyResponse = await fetch(
        `${daemon.url}/api/threads/${threadB.thread.id}/cross-operate`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            fromThreadId: threadA.thread.id,
            action: "copy_tasks",
            direction: "pull",
          }),
        },
      );
      expect(copyResponse.status).toBe(200);
      expect(daemon.store.listThreadTasks(threadA.thread.id).map((task) => task.title)).toContain(
        "Fix cache TTL reset",
      );

      const forkResponse = await fetch(
        `${daemon.url}/api/threads/${threadB.thread.id}/cross-operate`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            fromThreadId: threadA.thread.id,
            action: "fork",
            label: "Alpha experiment",
          }),
        },
      );
      expect(forkResponse.status).toBe(200);
      expect(((await forkResponse.json()) as { content: string }).content).toContain(
        "Alpha experiment",
      );

      // 6. CLI bridge subcommand (`batten session read`) works against live daemon.
      const cliProcess = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, "../../../apps/cli/src/main.ts"),
          "session",
          "read",
          threadB.thread.id,
          "--data-dir",
          tempRoot,
          "--include",
          "tasks",
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      const [cliStdout, cliStderr, cliExit] = await Promise.all([
        new Response(cliProcess.stdout).text(),
        new Response(cliProcess.stderr).text(),
        cliProcess.exited,
      ]);
      expect(cliExit).toBe(0);
      expect(cliStderr).toBe("");
      expect(cliStdout).toContain("Fix cache TTL reset");
    } finally {
      await daemon.close();
      expect(existsSync(join(tempRoot, "daemon.info.json"))).toBe(false);
      mockServer.stop(true);
      await removeTempDirectory(tempRoot);
    }
  });

  test("persists experienceProfile and onboardingCompleted and adjusts prompt tone", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-experience-profile-"));
    const daemon = await startBattenDaemon({
      dataDirectory: tempRoot,
      isolated: true,
      port: 0,
    });
    try {
      const authHeaders = {
        Authorization: `Bearer ${daemon.token}`,
        "Content-Type": "application/json",
      };
      const initialResponse = await fetch(`${daemon.url}/api/settings`, { headers: authHeaders });
      expect(initialResponse.status).toBe(200);
      const initialJson = (await initialResponse.json()) as {
        settings: { experienceProfile: string; onboardingCompleted: boolean };
      };
      expect(initialJson.settings.experienceProfile).toBe("builder");
      expect(initialJson.settings.onboardingCompleted).toBe(false);

      const patchResponse = await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ experienceProfile: "guided", onboardingCompleted: true }),
      });
      expect(patchResponse.status).toBe(200);
      const patchJson = (await patchResponse.json()) as {
        settings: { experienceProfile: string; onboardingCompleted: boolean };
      };
      expect(patchJson.settings.experienceProfile).toBe("guided");
      expect(patchJson.settings.onboardingCompleted).toBe(true);

      const guidedPrompt = buildTurnSystemPromptAppend({
        profileId: "mock",
        driver: "native-llm",
        prompt: "hi",
        workingDirectory: tempRoot,
        experienceProfile: "guided",
      });
      expect(guidedPrompt).toContain("User profile: Guided.");

      const builderPrompt = buildTurnSystemPromptAppend({
        profileId: "mock",
        driver: "native-llm",
        prompt: "hi",
        workingDirectory: tempRoot,
        experienceProfile: "builder",
      });
      expect(builderPrompt).not.toContain("User profile:");

      const proPrompt = buildTurnSystemPromptAppend({
        profileId: "mock",
        driver: "native-llm",
        prompt: "hi",
        workingDirectory: tempRoot,
        experienceProfile: "pro",
      });
      expect(proPrompt).toContain("User profile: Pro.");
    } finally {
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });

  test("serves swarm routes, validates git requirement, and cancels missing runs cleanly", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-daemon-swarm-"));
    const nonGitDir = join(tempRoot, "plain");
    mkdirSync(nonGitDir, { recursive: true });
    const daemon = await startBattenDaemon({
      port: 0,
      dataDirectory: join(tempRoot, "data"),
      providerDirectories: [join(tempRoot, "providers")],
    });

    try {
      const headers = {
        authorization: `Bearer ${daemon.token}`,
        "content-type": "application/json",
      };
      const createResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Swarm route test",
          workingDirectory: nonGitDir,
        }),
      });
      expect(createResponse.status).toBe(201);
      const createdPayload = (await createResponse.json()) as {
        id?: string;
        thread?: { id: string };
      };
      const threadId = createdPayload.thread?.id ?? createdPayload.id ?? "";
      expect(threadId.length).toBeGreaterThan(0);

      const listResponse = await fetch(
        `${daemon.url}/api/threads/${encodeURIComponent(threadId)}/swarm`,
        { headers },
      );
      expect(listResponse.status).toBe(200);
      const listed = (await listResponse.json()) as { runs: unknown[] };
      expect(listed.runs).toEqual([]);

      const runResponse = await fetch(
        `${daemon.url}/api/threads/${encodeURIComponent(threadId)}/swarm/run`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ goal: "Split work" }),
        },
      );
      expect(runResponse.status).toBe(400);
      const runError = (await runResponse.json()) as { error: string };
      expect(runError.error).toBe("swarm_requires_git_repo");

      const cancelResponse = await fetch(
        `${daemon.url}/api/threads/${encodeURIComponent(threadId)}/swarm/swarm-missing/cancel`,
        { method: "POST", headers },
      );
      expect(cancelResponse.status).toBe(200);
      const cancelled = (await cancelResponse.json()) as { ok: boolean; cancelled: boolean };
      expect(cancelled).toEqual({ ok: true, cancelled: false });
    } finally {
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });

  test("serves prompt-suggestion endpoint, prompt-history prefix matching, and settings toggle", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-prompt-suggest-"));
    const workspaceDir = join(tempRoot, "repo");
    mkdirSync(workspaceDir, { recursive: true });
    const daemon = await startBattenDaemon({
      port: 0,
      dataDirectory: join(tempRoot, "data"),
      providerDirectories: [join(tempRoot, "providers")],
    });

    try {
      const headers = {
        authorization: `Bearer ${daemon.token}`,
        "content-type": "application/json",
      };
      const createResponse = await fetch(`${daemon.url}/api/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Suggestion route test",
          workingDirectory: workspaceDir,
        }),
      });
      expect(createResponse.status).toBe(201);
      const created = (await createResponse.json()) as {
        id?: string;
        thread?: { id: string; activeBranchId: string };
      };
      const threadId = created.thread?.id ?? created.id ?? "";

      const suggestionRes = await fetch(
        `${daemon.url}/api/threads/${encodeURIComponent(threadId)}/prompt-suggestion`,
        { headers },
      );
      expect(suggestionRes.status).toBe(200);
      expect(await suggestionRes.json()).toEqual({
        suggestion: null,
        branchId: null,
        turnId: null,
      });

      const historyRes = await fetch(
        `${daemon.url}/api/prompt-history?prefix=run&threadId=${encodeURIComponent(threadId)}&cwd=${encodeURIComponent(workspaceDir)}`,
        { headers },
      );
      expect(historyRes.status).toBe(200);
      expect(await historyRes.json()).toEqual({ items: [] });

      const patchRes = await fetch(`${daemon.url}/api/settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ promptSuggestionsEnabled: false }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        settings: { promptSuggestionsEnabled: boolean };
      };
      expect(patched.settings.promptSuggestionsEnabled).toBe(false);
    } finally {
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });

  test("PATCH /api/mcp/servers/:name persists disabledMcpServers to settings.json", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "batten-mcp-patch-"));
    const dataDirectory = join(tempRoot, "data");
    const databasePath = join(dataDirectory, "sessions.sqlite");
    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory,
      databasePath,
      providerDirectories: [],
      quotaCollector: async () => [],
    });
    const headers = {
      authorization: `Bearer ${daemon.token}`,
      "content-type": "application/json",
    };
    try {
      const patchRes = await fetch(`${daemon.url}/api/mcp/servers/external-demo-mcp`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ enabled: false }),
      });
      expect(patchRes.status).toBe(200);

      const settingsRes = await fetch(`${daemon.url}/api/settings`, { headers });
      expect(settingsRes.status).toBe(200);
      const settingsJson = (await settingsRes.json()) as {
        settings: { disabledMcpServers: string[] };
      };
      expect(settingsJson.settings.disabledMcpServers).toContain("external-demo-mcp");
    } finally {
      await daemon.close();
      await removeTempDirectory(tempRoot);
    }
  });
});
