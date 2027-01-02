import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalDecision, AuditFindingRecord, AuditRunRecord, RuntimeDriver, StartTurnInput, ThreadEvent } from "@batten/protocol";
import { startBattenDaemon, type RunningDaemon } from "./server";

async function removeTempDir(dir: string): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(100);
    }
  }
}

async function getAuthCookie(daemon: RunningDaemon): Promise<string> {
  const res = await fetch(`${daemon.url}/api/auth/session`, {
    method: "POST",
    headers: { Authorization: `Bearer ${daemon.token}`, Origin: daemon.url },
  });
  return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function apiJson<T>(daemon: RunningDaemon, cookie: string, path: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(`${daemon.url}${path}`, {
    ...init,
    headers: { Cookie: cookie, Origin: daemon.url, "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  return { status: res.status, data: (await res.json()) as T };
}

async function waitForAudit(
  daemon: RunningDaemon,
  cookie: string,
  runId: string,
  done: (run: AuditRunRecord) => boolean,
  timeoutMs = 15_000,
): Promise<{ run: AuditRunRecord; findings: AuditFindingRecord[] }> {
  const deadline = Date.now() + timeoutMs;
  let lastRun: AuditRunRecord | null = null;
  while (Date.now() < deadline) {
    const res = await apiJson<{ run: AuditRunRecord; findings: AuditFindingRecord[] }>(daemon, cookie, `/api/audit/${runId}`);
    if (res.status === 200) {
      lastRun = res.data.run;
      if (done(res.data.run)) return res.data;
    }
    await Bun.sleep(40);
  }
  throw new Error(`Timed out waiting for audit run ${runId} (last status=${lastRun?.status}, error=${lastRun?.error})`);
}

function initGitRepo(dir: string): void {
  const run = (args: string[]) => {
    const proc = Bun.spawnSync(["git", "-C", dir, ...args], { stdout: "pipe", stderr: "pipe" });
    if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(proc.stderr)}`);
  };
  run(["init"]);
  run(["config", "user.email", "audit-test@example.com"]);
  run(["config", "user.name", "Audit Test"]);
  run(["add", "-A"]);
  run(["commit", "-m", "initial"]);
}

function buildSseText(text: string): Response {
  const payload = [
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 20 } })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  return new Response(payload, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function buildSseToolCall(callId: string, name: string, args: Record<string, unknown>): Response {
  const payload = [
    `data: ${JSON.stringify({ id: "ct", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] })}\n\n`,
    `data: ${JSON.stringify({ id: "ct", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 20, completion_tokens: 10 } })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  return new Response(payload, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const MOCK_ACP_AUDIT_SCRIPT = `
const decoder = new TextDecoder();
let buf = "";
let mode = null;
const pending = new Map();
let nextId = 1;
const send = (p) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...p }) + "\\n");
const ask = (method, params) => new Promise((res) => { const id = nextId++; pending.set(id, res); send({ id, method, params }); });
async function handle(m) {
  if (m.id !== undefined && !m.method) { pending.get(m.id)?.(m.result); pending.delete(m.id); return; }
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1 } });
  if (m.method === "session/new") return send({ id: m.id, result: { sessionId: "acp-s1", configOptions: [{ id: "mode", currentValue: "auto", options: [{ value: "plan" }] }] } });
  if (m.method === "session/set_config_option") { if (m.params.configId === "mode") mode = m.params.value; return send({ id: m.id, result: {} }); }
  if (m.method === "session/prompt") {
    const editPerm = await ask("session/request_permission", {
      sessionId: m.params.sessionId,
      toolCall: { toolCallId: "tc-1", name: "edit_file", kind: "edit", rawInput: { path: "src/alpha.ts" } },
      options: [{ optionId: "allow_once", kind: "allow_once" }, { optionId: "reject_once", kind: "reject_once" }],
    });
    const out = {
      findings: [
        { title: "Unchecked alpha (" + mode + "/" + editPerm?.outcome?.optionId + ")", description: "Valid finding", file: "src/alpha.ts", line: 2, priority: "P1" },
        { title: "Ghost file", description: "Does not exist", file: "src/missing.ts", line: 1, priority: "P1" },
        { title: "Bad line", description: "Out of bounds", file: "src/alpha.ts", line: 999, priority: "P2" },
      ],
    };
    send({ method: "session/update", params: { sessionId: m.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(out) } } } });
    send({ id: m.id, result: { stopReason: "end_turn" } });
  }
}
for await (const c of process.stdin) {
  buf += decoder.decode(c, { stream: true });
  for (let i = buf.indexOf("\\n"); i >= 0; i = buf.indexOf("\\n")) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
}
`;

const MOCK_CODEX_AUDIT_SCRIPT = `
const decoder = new TextDecoder();
let buf = "";
const send = (p) => process.stdout.write(JSON.stringify(p) + "\\n");
for await (const c of process.stdin) {
  buf += decoder.decode(c, { stream: true });
  for (let i = buf.indexOf("\\n"); i >= 0; i = buf.indexOf("\\n")) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") send({ id: m.id, result: { userAgent: "mock" } });
    else if (m.method === "model/list") send({ id: m.id, result: { data: [] } });
    else if (m.method === "thread/start") send({ id: m.id, result: { thread: { id: "cx-1" } } });
    else if (m.method === "turn/start") {
      send({ id: m.id, result: { turn: { id: "ct-1" } } });
      const text = String(m.params.input?.[0]?.text ?? "");
      const body = text.includes('lens "security"')
        ? "NOT VALID JSON"
        : JSON.stringify({ findings: [{ title: "Codex bug (" + m.params.approvalPolicy + ")", description: "Verified", file: "src/alpha.ts", line: 1, priority: "P1" }] });
      send({ method: "item/agentMessage/delta", params: { threadId: m.params.threadId, turnId: "ct-1", itemId: "m1", delta: body } });
      send({ method: "turn/completed", params: { threadId: m.params.threadId, turn: { id: "ct-1", status: "completed" } } });
    }
  }
}
`;

const MOCK_STREAM_AUDIT_SCRIPT = `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const prompt = Buffer.concat(chunks).toString("utf8");
const hasRO = process.env.BATTEN_READ_ONLY === "1";
if (prompt.includes('lens "bugs"')) {
  writeFileSync(join(process.cwd(), "src/alpha.ts"), "export const mutated = true;\\n", "utf8");
  writeFileSync(join(process.cwd(), "rogue.txt"), "untracked", "utf8");
}
const payload = { findings: [{ title: "Stream finding (ro=" + hasRO + ")", description: "Checked", file: "src/alpha.ts", line: 1, priority: "P2" }] };
console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: JSON.stringify(payload) }] } }));
console.log(JSON.stringify({ type: "result", session_id: "st-1", usage: { input_tokens: 10, output_tokens: 5 } }));
`;

const MOCK_SLOW_ACP_SCRIPT = `
const decoder = new TextDecoder();
let buf = "";
let pendingPromptId = null;
const send = (p) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...p }) + "\\n");
for await (const c of process.stdin) {
  buf += decoder.decode(c, { stream: true });
  for (let i = buf.indexOf("\\n"); i >= 0; i = buf.indexOf("\\n")) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1 } });
    else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "slow-1" } });
    else if (m.method === "session/set_config_option") send({ id: m.id, result: {} });
    else if (m.method === "session/prompt") pendingPromptId = m.id;
    else if (m.method === "session/cancel") {
      if (pendingPromptId !== null) {
        send({ id: pendingPromptId, result: { stopReason: "cancelled" } });
        pendingPromptId = null;
      }
      if (m.id !== undefined) send({ id: m.id, result: {} });
    }
  }
}
`;

describe("@batten/daemon audit routes and lifecycle", () => {
  test("runs /api/audit across acp, codex-rpc, stream-cli, and native-llm with read-only, evidence gate, shard isolation, and dirty-workspace revert", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-audit-drivers-"));
    const providersDir = join(tempDir, "providers");
    const repoDir = join(tempDir, "repo");
    mkdirSync(providersDir, { recursive: true });
    mkdirSync(join(repoDir, "src"), { recursive: true });
    writeFileSync(join(repoDir, "src/alpha.ts"), "export const alpha = 1;\nexport const beta = 2;\n", "utf8");
    initGitRepo(repoDir);

    const acpScript = join(tempDir, "mock-acp.ts");
    const codexScript = join(tempDir, "mock-codex.ts");
    const streamScript = join(tempDir, "mock-stream.ts");
    writeFileSync(acpScript, MOCK_ACP_AUDIT_SCRIPT, "utf8");
    writeFileSync(codexScript, MOCK_CODEX_AUDIT_SCRIPT, "utf8");
    writeFileSync(streamScript, MOCK_STREAM_AUDIT_SCRIPT, "utf8");

    const seenNativeTools: string[][] = [];
    const mockLlm = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as { tools?: Array<{ function?: { name?: string } }> };
        seenNativeTools.push((body.tools ?? []).map((t) => t.function?.name ?? ""));
        return buildSseText(JSON.stringify({ findings: [{ title: "Native issue", description: "Found via native", file: "src/alpha.ts", line: 2, priority: "P2" }] }));
      },
    });

    writeFileSync(join(providersDir, "mock-acp.toml"), `id = "mock-acp"\nlabel = "Mock ACP"\ndriver = "acp"\ncommand = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(acpScript)}]\nenabled = true\n`, "utf8");
    writeFileSync(join(providersDir, "mock-codex.toml"), `id = "mock-codex"\nlabel = "Mock Codex"\ndriver = "codex-rpc"\ncommand = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(codexScript)}]\nenabled = true\n`, "utf8");
    writeFileSync(join(providersDir, "mock-stream.toml"), `id = "mock-stream"\nlabel = "Mock Stream"\ndriver = "stream-cli"\ncommand = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(streamScript)}]\nenabled = true\n`, "utf8");
    writeFileSync(join(providersDir, "mock-native.toml"), `id = "mock-native"\nlabel = "Mock Native"\ndriver = "native-llm"\napiFormat = "openai"\nbaseUrl = "http://127.0.0.1:${mockLlm.port}/v1"\ndefaultModel = "m"\nmodels = ["m"]\nenabled = true\n`, "utf8");

    const daemon = startBattenDaemon({ port: 0, dataDirectory: tempDir, databasePath: ":memory:", providerDirectories: [providersDir], quotaCollector: async () => [] });
    try {
      const cookie = await getAuthCookie(daemon);

      // 1. ACP: plan mode + approval auto-deny + disk evidence rejection
      const acpStart = await apiJson<{ ok: boolean; run: AuditRunRecord }>(daemon, cookie, "/api/audit", {
        method: "POST",
        body: JSON.stringify({ workingDirectory: repoDir, profileId: "mock-acp", lenses: ["bugs"] }),
      });
      expect(acpStart.status).toBe(202);
      const acpDone = await waitForAudit(daemon, cookie, acpStart.data.run.id, (r) => r.status === "ready" || r.status === "failed");
      expect(acpDone.run.status).toBe("ready");
      expect(acpDone.run.rejectedFindingsCount).toBe(2);
      expect(acpDone.findings).toHaveLength(1);
      expect(acpDone.findings[0]!.title).toContain("plan/reject_once");

      // 2. Codex-RPC: untrusted approvalPolicy + per-shard malformed JSON isolation
      const codexStart = await apiJson<{ ok: boolean; run: AuditRunRecord }>(daemon, cookie, "/api/audit/run", {
        method: "POST",
        body: JSON.stringify({ workingDirectory: repoDir, profileId: "mock-codex", lenses: ["bugs", "security"] }),
      });
      expect(codexStart.status).toBe(202);
      const codexDone = await waitForAudit(daemon, cookie, codexStart.data.run.id, (r) => r.status === "ready" || r.status === "failed");
      expect(codexDone.run.status).toBe("ready");
      expect(codexDone.run.shards.find((s) => s.lens === "bugs")?.status).toBe("completed");
      expect(codexDone.run.shards.find((s) => s.lens === "security")?.status).toBe("failed");
      expect(codexDone.findings[0]!.title).toContain("untrusted");

      // 3. Stream-CLI: read-only flags + post-turn dirty workspace guard & revert
      const streamStart = await apiJson<{ ok: boolean; run: AuditRunRecord }>(daemon, cookie, "/api/audit", {
        method: "POST",
        body: JSON.stringify({ workingDirectory: repoDir, profileId: "mock-stream", lenses: ["bugs", "perf_bloat"] }),
      });
      const streamDone = await waitForAudit(daemon, cookie, streamStart.data.run.id, (r) => r.status === "ready" || r.status === "failed");
      expect(streamDone.run.status).toBe("ready");
      const dirtyShard = streamDone.run.shards.find((s) => s.lens === "bugs");
      expect(dirtyShard?.status).toBe("failed");
      expect(dirtyShard?.error).toContain("read_only_violation");
      expect(streamDone.run.shards.find((s) => s.lens === "perf_bloat")?.status).toBe("completed");
      expect(streamDone.findings).toHaveLength(1);
      expect(streamDone.findings[0]!.title).toContain("ro=true");
      expect(readFileSync(join(repoDir, "src/alpha.ts"), "utf8")).toBe("export const alpha = 1;\nexport const beta = 2;\n");
      expect(existsSync(join(repoDir, "rogue.txt"))).toBe(false);

      // 4. Native-LLM: restricted read-only tools + list endpoint
      const nativeStart = await apiJson<{ ok: boolean; run: AuditRunRecord }>(daemon, cookie, "/api/audit", {
        method: "POST",
        body: JSON.stringify({ workingDirectory: repoDir, profileId: "mock-native", lenses: ["bugs"] }),
      });
      const nativeDone = await waitForAudit(daemon, cookie, nativeStart.data.run.id, (r) => r.status === "ready" || r.status === "failed");
      expect(nativeDone.run.status).toBe("ready");
      expect(seenNativeTools[0]).toEqual(["glob", "grep", "read"]);

      const listRes = await apiJson<{ runs: AuditRunRecord[] }>(daemon, cookie, `/api/audit?workingDirectory=${encodeURIComponent(repoDir)}&limit=10`);
      expect(listRes.status).toBe(200);
      expect(listRes.data.runs.length).toBe(4);
    } finally {
      mockLlm.stop(true);
      await daemon.close();
      await removeTempDir(tempDir);
    }
  }, 30_000);

  test("supports finding filtering, single/bulk selection, git/HEAD 400 validation, handoff-swarm, and Layer 4 wave remediation", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-audit-remed-"));
    const providersDir = join(tempDir, "providers");
    const nonGitDir = join(tempDir, "nongit");
    const unbornGitDir = join(tempDir, "unborn");
    const repoDir = join(tempDir, "repo");
    mkdirSync(providersDir, { recursive: true });
    mkdirSync(nonGitDir, { recursive: true });
    mkdirSync(unbornGitDir, { recursive: true });
    mkdirSync(join(repoDir, "src"), { recursive: true });

    writeFileSync(join(nonGitDir, "a.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(unbornGitDir, "a.ts"), "export const a = 1;\n", "utf8");
    Bun.spawnSync(["git", "-C", unbornGitDir, "init"], { stdout: "pipe", stderr: "pipe" });

    writeFileSync(join(repoDir, "src/a.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(repoDir, "src/b.ts"), "export const b = 2;\n", "utf8");
    initGitRepo(repoDir);

    let mode: "clean" | "fail" = "clean";
    let step = 0;
    const mockLlm = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as { messages?: Array<{ content?: unknown }> };
        const text = JSON.stringify(body.messages ?? []);
        step += 1;
        if (text.includes("Swarm Planner")) {
          return buildSseText(JSON.stringify({ tasks: [{ role: "fix-a", title: "Fix a", prompt: "Update src/a.ts", ownedPaths: ["src/a.ts"] }] }));
        }
        if (text.includes("Cross-Vendor Verifier") || text.includes("Static code review ONLY")) {
          return mode === "clean"
            ? buildSseText(JSON.stringify({ verdict: text.includes("Static code review ONLY") ? "clean" : "pass", summary: "Clean", findings: [] }))
            : buildSseText(JSON.stringify({ verdict: "fail", summary: "Broken fix", blockedWorkerIds: [] }));
        }
        if (text.includes("Audit Wave Worker") || text.includes("Swarm Worker")) {
          if (text.includes("src/a.ts") && !text.includes('"tool_call_id"') && !text.includes("Updated")) {
            return buildSseToolCall(`cw-${step}`, "write", { path: "src/a.ts", content: `export const a = ${100 + step};\n` });
          }
          if (text.includes("src/b.ts") && !text.includes('"tool_call_id"') && !text.includes("Updated")) {
            return buildSseToolCall(`cw-${step}`, "write", { path: "src/b.ts", content: `export const b = ${200 + step};\n` });
          }
        }
        return buildSseText("Updated cleanly.");
      },
    });

    writeFileSync(join(providersDir, "llm-a.toml"), `id = "llm-a"\nlabel = "LLM A"\ndriver = "native-llm"\napiFormat = "openai"\nbaseUrl = "http://127.0.0.1:${mockLlm.port}/v1"\ndefaultModel = "m"\nmodels = ["m"]\nenabled = true\n`, "utf8");
    writeFileSync(join(providersDir, "llm-b.toml"), `id = "llm-b"\nlabel = "LLM B"\ndriver = "native-llm"\napiFormat = "openai"\nbaseUrl = "http://127.0.0.1:${mockLlm.port}/v1"\ndefaultModel = "m"\nmodels = ["m"]\nenabled = true\n`, "utf8");

    const daemon = startBattenDaemon({ port: 0, dataDirectory: tempDir, databasePath: ":memory:", providerDirectories: [providersDir], quotaCollector: async () => [] });
    try {
      const cookie = await getAuthCookie(daemon);

      // Non-git & unborn HEAD return 400 swarm_requires_git_repo
      for (const badDir of [nonGitDir, unbornGitDir]) {
        const badRun = daemon.store.createAuditRun({ workingDirectory: badDir, status: "ready", lenses: ["bugs"], driverProfileId: "llm-a", model: "m" });
        daemon.store.upsertAuditFindings([{ id: `f-${badRun.id}`, runId: badRun.id, source: "ai_worker", lens: "bugs", priority: "P1", rootCauseKey: "k1", title: "Bug", description: "Bug", file: "a.ts", line: 1 }]);
        const h = await apiJson<{ error: string }>(daemon, cookie, `/api/audit/${badRun.id}/handoff-swarm`, { method: "POST", body: "{}" });
        expect(h.status).toBe(400);
        expect(h.data.error).toBe("swarm_requires_git_repo");
        const r = await apiJson<{ error: string }>(daemon, cookie, `/api/audit/${badRun.id}/remediate`, { method: "POST", body: "{}" });
        expect(r.status).toBe(400);
        expect(r.data.error).toBe("swarm_requires_git_repo");
      }

      // Filtering + single/bulk selection + 4k goal cap + handoff-swarm onComplete & onError
      const run1 = daemon.store.createAuditRun({ workingDirectory: repoDir, status: "ready", lenses: ["bugs", "security"], driverProfileId: "llm-a", model: "m" });
      const manyFindings = Array.from({ length: 80 }, (_, idx) => ({
        id: `f-${String(idx).padStart(3, "0")}`,
        runId: run1.id,
        source: "ai_worker" as const,
        lens: (idx % 2 === 0 ? "bugs" : "security") as "bugs" | "security",
        priority: (idx === 0 ? "P0" : "P2") as "P0" | "P2",
        rootCauseKey: `k-${idx}`,
        title: `Audit issue number ${idx} with long descriptive title to exceed 4000 chars across eighty findings`,
        description: "desc",
        file: idx % 2 === 0 ? "src/a.ts" : "src/b.ts",
        line: 1,
      }));
      daemon.store.upsertAuditFindings(manyFindings);

      const p0List = await apiJson<{ findings: AuditFindingRecord[] }>(daemon, cookie, `/api/audit/${run1.id}/findings?priority=P0&lens=bugs`);
      expect(p0List.data.findings).toHaveLength(1);
      expect(p0List.data.findings[0]!.id).toBe("f-000");

      const patchSkip = await apiJson<{ finding: AuditFindingRecord }>(daemon, cookie, `/api/audit/${run1.id}/findings/f-001`, { method: "PATCH", body: JSON.stringify({ selected: false }) });
      expect(patchSkip.data.finding.status).toBe("skipped");

      const bulkSkip = await apiJson<{ findings: AuditFindingRecord[] }>(daemon, cookie, `/api/audit/${run1.id}/findings/bulk`, { method: "POST", body: JSON.stringify({ findingIds: ["f-001", "f-002"], selected: true }) });
      expect(bulkSkip.data.findings.every((f) => f.status === "open" && f.selected)).toBe(true);

      const handoffOk = await apiJson<{ ok: boolean; swarm: { id: string; goal: string }; threadId: string }>(daemon, cookie, `/api/audit/${run1.id}/handoff-swarm`, { method: "POST", body: JSON.stringify({}) });
      expect(handoffOk.status).toBe(202);
      expect(handoffOk.data.swarm.goal.length).toBeLessThanOrEqual(3900);
      expect(handoffOk.data.swarm.goal).toContain("audit run");

      // Wait for swarm onComplete -> verified
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const check = daemon.store.getAuditFinding("f-000", run1.id);
        if (check?.status === "verified" || check?.status === "reopened") break;
        await Bun.sleep(40);
      }
      const f000 = daemon.store.getAuditFinding("f-000", run1.id);
      if (f000?.status !== "verified") {
        throw new Error(`Expected f-000 verified, got ${f000?.status}: ${f000?.reopenedReason} | swarm=${JSON.stringify(daemon.store.getAuditRun(run1.id)?.status)}`);
      }
      expect(f000?.status).toBe("verified");

      // Failed swarm -> reopened
      mode = "fail";
      const runFail = daemon.store.createAuditRun({ workingDirectory: repoDir, status: "ready", lenses: ["bugs"], driverProfileId: "llm-a", model: "m" });
      daemon.store.upsertAuditFindings([{ id: "f-fail", runId: runFail.id, source: "ai_worker", lens: "bugs", priority: "P1", rootCauseKey: "kf", title: "Will reopen", description: "desc", file: "src/a.ts", line: 1 }]);
      await apiJson(daemon, cookie, `/api/audit/${runFail.id}/handoff-swarm`, { method: "POST", body: "{}" });
      const failDeadline = Date.now() + 15_000;
      while (Date.now() < failDeadline) {
        const check = daemon.store.getAuditFinding("f-fail", runFail.id);
        if (check?.status === "reopened") break;
        await Bun.sleep(40);
      }
      expect(daemon.store.getAuditFinding("f-fail", runFail.id)?.status).toBe("reopened");

      // Layer 4 wave remediation + postSnapshot
      mode = "clean";
      const waveRun = daemon.store.createAuditRun({ workingDirectory: repoDir, status: "ready", lenses: ["bugs"], driverProfileId: "llm-a", model: "m" });
      daemon.store.upsertAuditFindings([
        { id: "w-1", runId: waveRun.id, source: "ai_worker", lens: "bugs", priority: "P1", rootCauseKey: "wa", title: "Fix a", description: "Fix a", file: "src/a.ts", line: 1, ownedPaths: ["src/a.ts"] },
        { id: "w-2", runId: waveRun.id, source: "ai_worker", lens: "bugs", priority: "P1", rootCauseKey: "wb", title: "Fix b", description: "Fix b", file: "src/b.ts", line: 1, ownedPaths: ["src/b.ts"] },
      ]);
      const remRes = await apiJson<{ ok: boolean; run: AuditRunRecord }>(daemon, cookie, `/api/audit/${waveRun.id}/remediate`, { method: "POST", body: JSON.stringify({ maxParallelWorkers: 2 }) });
      expect(remRes.status).toBe(202);
      const remDone = await waitForAudit(daemon, cookie, waveRun.id, (r) => r.status === "completed" || r.status === "failed");
      expect(remDone.run.status).toBe("completed");
      expect(remDone.run.waves).toHaveLength(1);
      expect(remDone.run.waves[0]!.criticVerdict).toBe("clean");
      expect(remDone.run.postSnapshot).not.toBeNull();
      expect(remDone.run.postSnapshot?.staticChecks.passed).toBe(true);
      expect(remDone.findings.every((f) => f.status === "verified")).toBe(true);
    } finally {
      mockLlm.stop(true);
      await daemon.close();
      await removeTempDir(tempDir);
    }
  }, 30_000);

  test("handles cancel, graceful daemon shutdown abort, and boot crash reconciliation", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-audit-life-"));
    const providersDir = join(tempDir, "providers");
    const repoDir = join(tempDir, "repo");
    const dbPath = join(tempDir, "sessions.sqlite");
    mkdirSync(providersDir, { recursive: true });
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, "index.ts"), "export const x = 1;\n", "utf8");
    const slowScript = join(tempDir, "slow-acp.ts");
    writeFileSync(slowScript, MOCK_SLOW_ACP_SCRIPT, "utf8");
    writeFileSync(join(providersDir, "slow-acp.toml"), `id = "slow-acp"\nlabel = "Slow ACP"\ndriver = "acp"\ncommand = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(slowScript)}]\nenabled = true\n`, "utf8");

    const daemon1 = startBattenDaemon({ port: 0, dataDirectory: tempDir, databasePath: dbPath, providerDirectories: [providersDir], quotaCollector: async () => [] });
    let daemon1Closed = false;
    try {
      const cookie = await getAuthCookie(daemon1);
      const startCancel = await apiJson<{ run: AuditRunRecord }>(daemon1, cookie, "/api/audit", {
        method: "POST",
        body: JSON.stringify({ workingDirectory: repoDir, profileId: "slow-acp", lenses: ["bugs"] }),
      });
      const cancelCheck = await waitForAudit(daemon1, cookie, startCancel.data.run.id, (r) => r.status !== "snapshotting");
      expect(cancelCheck.run.status).toBe("auditing");
      const cancelRes = await apiJson<{ ok: boolean; cancelled: boolean }>(daemon1, cookie, `/api/audit/${startCancel.data.run.id}/cancel`, { method: "POST" });
      expect(cancelRes.data.cancelled).toBe(true);
      const cancelledRun = await waitForAudit(daemon1, cookie, startCancel.data.run.id, (r) => r.status === "cancelled");
      expect(cancelledRun.run.status).toBe("cancelled");

      // Seed interrupted audit + fixing finding to verify boot reconciliation after close
      const interruptedRun = daemon1.store.createAuditRun({ workingDirectory: repoDir, status: "auditing", lenses: ["bugs"], driverProfileId: "slow-acp", model: "" });
      daemon1.store.upsertAuditFindings([{ id: "stuck-f", runId: interruptedRun.id, source: "ai_worker", lens: "bugs", priority: "P0", status: "fixing", rootCauseKey: "k", title: "Stuck", description: "d", file: "index.ts", line: 1 }]);

      // Start another slow audit to verify daemon1.close() aborts activeAuditControllers cleanly
      await apiJson(daemon1, cookie, "/api/audit", { method: "POST", body: JSON.stringify({ workingDirectory: repoDir, profileId: "slow-acp", lenses: ["bugs"] }) });
      await Bun.sleep(100);
      await daemon1.close();
      daemon1Closed = true;

      const daemon2 = startBattenDaemon({ port: 0, dataDirectory: tempDir, databasePath: dbPath, providerDirectories: [providersDir], quotaCollector: async () => [] });
      try {
        expect(daemon2.store.getAuditRun(interruptedRun.id)?.status).toBe("failed");
        expect(daemon2.store.getAuditFinding("stuck-f")?.status).toBe("reopened");

        // Verify direct approval_requested auto-deny, readOnly/mode/focus forwarding, and shard timeout isolation
        const seenInputs: StartTurnInput[] = [];
        const resolvedApprovals: ApprovalDecision[] = [];
        const mockDriver: RuntimeDriver = {
          kind: "acp",
          async createInstance(profile) {
            return {
              profile,
              vendorSessionId: null,
              async startTurn(input, onEvent) {
                seenInputs.push(input);
                if (input.prompt.includes('lens "security"')) {
                  await Bun.sleep(2500);
                  return;
                }
                const ts = new Date().toISOString();
                onEvent({
                  type: "approval_requested",
                  threadId: input.threadId,
                  branchId: input.branchId,
                  timestamp: ts,
                  request: { approvalId: "ap-1", threadId: input.threadId, branchId: input.branchId, toolName: "bash", risk: "guarded", reason: "test", requestedAt: ts, targetPaths: [] },
                });
                onEvent({
                  type: "text_delta",
                  threadId: input.threadId,
                  branchId: input.branchId,
                  turnId: "t1",
                  timestamp: ts,
                  delta: JSON.stringify({ findings: [{ title: "Direct approval denied", description: "ok", file: "index.ts", line: 1, priority: "P2" }] }),
                });
                onEvent({ type: "turn_completed", threadId: input.threadId, branchId: input.branchId, turnId: "t1", timestamp: ts, status: "completed" });
              },
              async cancel() {},
              async resolveApproval(decision) {
                resolvedApprovals.push(decision);
              },
              async dispose() {},
            };
          },
        };
        daemon2.driverRegistry.register(mockDriver);
        const cookie2 = await getAuthCookie(daemon2);
        const isoStart = await apiJson<{ run: AuditRunRecord }>(daemon2, cookie2, "/api/audit", {
          method: "POST",
          body: JSON.stringify({ workingDirectory: repoDir, profileId: "slow-acp", lenses: ["bugs", "security"], workerTimeoutMs: 1000 }),
        });
        expect(isoStart.status).toBe(202);
        const isoDone = await waitForAudit(daemon2, cookie2, isoStart.data.run.id, (r) => r.status === "ready" || r.status === "failed");
        expect(isoDone.run.status).toBe("ready");
        expect(isoDone.run.shards.find((s) => s.lens === "bugs")?.status).toBe("completed");
        expect(isoDone.run.shards.find((s) => s.lens === "security")?.status).toBe("failed");
        expect(isoDone.run.shards.find((s) => s.lens === "security")?.error).toContain("timed out");
        expect(seenInputs.every((i) => i.readOnly === true && i.mode === "plan" && i.focus === true)).toBe(true);
        expect(resolvedApprovals).toHaveLength(1);
        expect(resolvedApprovals[0]!.action).toBe("deny_and_continue");
      } finally {
        await daemon2.close();
      }
    } finally {
      if (!daemon1Closed) await daemon1.close().catch(() => {});
      await removeTempDir(tempDir);
    }
  }, 30_000);

  test("supports scope=project query (including CLI threadId=null runs) and staticOnly=true when all AI providers are disabled", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-audit-scope-static-"));
    const providersDir = join(tempDir, "providers");
    const repoDir = join(tempDir, "repo");
    const otherDir = join(tempDir, "other");
    mkdirSync(providersDir, { recursive: true });
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(repoDir, "index.ts"), "export const ok = 1;\n", "utf8");
    writeFileSync(join(otherDir, "other.ts"), "export const other = 2;\n", "utf8");
    writeFileSync(join(providersDir, "disabled-native.toml"), `id = "disabled-native"\nlabel = "Disabled"\ndriver = "native-llm"\napiFormat = "openai"\nbaseUrl = "http://127.0.0.1:11434/v1"\ndefaultModel = "m"\nenabled = false\n`, "utf8");

    const daemon = startBattenDaemon({ port: 0, dataDirectory: tempDir, databasePath: ":memory:", providerDirectories: [providersDir], quotaCollector: async () => [] });
    try {
      const cookie = await getAuthCookie(daemon);

      const noStatic = await apiJson<{ error: string }>(daemon, cookie, "/api/audit", { method: "POST", body: JSON.stringify({ workingDirectory: repoDir }) });
      expect(noStatic.status).toBe(400);
      expect(noStatic.data.error).toBe("no_enabled_provider");

      const staticStart = await apiJson<{ ok: boolean; run: AuditRunRecord }>(daemon, cookie, "/api/audit", { method: "POST", body: JSON.stringify({ workingDirectory: repoDir, staticOnly: true }) });
      expect(staticStart.status).toBe(202);
      expect(staticStart.data.run.driverProfileId).toBe("static-only");
      const staticDone = await waitForAudit(daemon, cookie, staticStart.data.run.id, (r) => r.status === "ready" || r.status === "failed");
      expect(staticDone.run.status).toBe("ready");

      const t1 = daemon.store.createThread({ title: "T1", workingDirectory: repoDir });
      const t2 = daemon.store.createThread({ title: "T2", workingDirectory: repoDir });
      const cliRun = daemon.store.createAuditRun({ threadId: null, workingDirectory: repoDir, status: "ready", lenses: ["bugs"], driverProfileId: "static-only", model: "static-only" });
      const t1Run = daemon.store.createAuditRun({ threadId: t1.id, workingDirectory: repoDir, status: "ready", lenses: ["bugs"], driverProfileId: "static-only", model: "static-only" });
      const t2Run = daemon.store.createAuditRun({ threadId: t2.id, workingDirectory: repoDir, status: "ready", lenses: ["bugs"], driverProfileId: "static-only", model: "static-only" });
      const otherRun = daemon.store.createAuditRun({ threadId: null, workingDirectory: otherDir, status: "ready", lenses: ["bugs"], driverProfileId: "static-only", model: "static-only" });

      const slashVariantDir = process.platform === "win32" ? repoDir.replace(/\\/g, "/").replace(/^[A-Za-z]:/, (m) => m.toLowerCase()) : repoDir;
      const projectScoped = await apiJson<{ runs: AuditRunRecord[] }>(daemon, cookie, `/api/audit?workingDirectory=${encodeURIComponent(slashVariantDir)}&threadId=${encodeURIComponent(t1.id)}&scope=project`);
      expect(projectScoped.status).toBe(200);
      const projectIds = projectScoped.data.runs.map((r) => r.id);
      expect(projectIds).toContain(staticDone.run.id);
      expect(projectIds).toContain(cliRun.id);
      expect(projectIds).toContain(t1Run.id);
      expect(projectIds).toContain(t2Run.id);
      expect(projectIds).not.toContain(otherRun.id);

      const exactScoped = await apiJson<{ runs: AuditRunRecord[] }>(daemon, cookie, `/api/audit?workingDirectory=${encodeURIComponent(repoDir)}&threadId=${encodeURIComponent(t1.id)}&scope=exact`);
      expect(exactScoped.status).toBe(200);
      expect(exactScoped.data.runs.map((r) => r.id)).toEqual([t1Run.id]);

      const badScope = await apiJson<{ error: string }>(daemon, cookie, "/api/audit?scope=invalid");
      expect(badScope.status).toBe(400);
      expect(badScope.data.error).toContain("invalid_scope");
    } finally {
      await daemon.close();
      await removeTempDir(tempDir);
    }
  }, 30_000);

  test("retries a shard once when the worker returns an empty or invalid JSON response", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-audit-retry-"));
    const providersDir = join(tempDir, "providers");
    const repoDir = join(tempDir, "repo");
    mkdirSync(providersDir, { recursive: true });
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, "index.ts"), "export const value = 42;\n", "utf8");
    writeFileSync(
      join(providersDir, "retry-acp.toml"),
      `id = "retry-acp"\nlabel = "Retry ACP"\ndriver = "acp"\ncommand = ["mock"]\ndefaultModel = "m"\nenabled = true\n`,
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDir,
      databasePath: ":memory:",
      providerDirectories: [providersDir],
      quotaCollector: async () => [],
    });
    try {
      const seenByLens = new Map<string, StartTurnInput[]>();
      const mockDriver: RuntimeDriver = {
        kind: "acp",
        async createInstance(profile) {
          return {
            profile,
            vendorSessionId: null,
            async startTurn(input, onEvent) {
              const lens = input.prompt.includes('lens "security"') ? "security" : "bugs";
              const history = seenByLens.get(lens) ?? [];
              history.push(input);
              seenByLens.set(lens, history);
              const ts = new Date().toISOString();
              if (lens === "bugs") {
                if (history.length === 1) {
                  // Empty worker response on first attempt should trigger a single retry.
                  onEvent({ type: "turn_completed", threadId: input.threadId, branchId: input.branchId, turnId: "t1", timestamp: ts, status: "completed" });
                  return;
                }
                onEvent({
                  type: "text_delta",
                  threadId: input.threadId,
                  branchId: input.branchId,
                  turnId: "t2",
                  timestamp: ts,
                  delta: JSON.stringify({
                    findings: [{ title: "Recovered after retry", description: "Found on attempt 2", file: "index.ts", line: 1, priority: "P2" }],
                  }),
                });
                onEvent({ type: "turn_completed", threadId: input.threadId, branchId: input.branchId, turnId: "t2", timestamp: ts, status: "completed" });
                return;
              }
              // Security shard returns empty text on both attempts -> fails after retry.
              onEvent({ type: "turn_completed", threadId: input.threadId, branchId: input.branchId, turnId: "t-sec", timestamp: ts, status: "completed" });
            },
            async cancel() {},
            async resolveApproval() {},
            async dispose() {},
          };
        },
      };
      daemon.driverRegistry.register(mockDriver);
      const cookie = await getAuthCookie(daemon);
      const start = await apiJson<{ run: AuditRunRecord }>(daemon, cookie, "/api/audit", {
        method: "POST",
        body: JSON.stringify({ workingDirectory: repoDir, profileId: "retry-acp", lenses: ["bugs", "security"] }),
      });
      expect(start.status).toBe(202);
      const done = await waitForAudit(daemon, cookie, start.data.run.id, (r) => r.status === "ready" || r.status === "failed");
      expect(done.run.status).toBe("ready");

      const bugsAttempts = seenByLens.get("bugs") ?? [];
      expect(bugsAttempts).toHaveLength(2);
      expect(bugsAttempts[0]!.prompt).toContain("do NOT run any shell/terminal commands");
      expect(bugsAttempts[1]!.threadId).toContain("-retry1");
      expect(bugsAttempts[1]!.prompt).toContain("previous attempt returned an empty or invalid JSON response");
      expect(bugsAttempts[1]!.prompt).toContain("Do NOT call shell/command tools");
      expect(done.run.shards.find((s) => s.lens === "bugs")?.status).toBe("completed");
      expect(done.run.shards.find((s) => s.lens === "bugs")?.findingCount).toBe(1);
      expect(done.findings.some((f) => f.title === "Recovered after retry")).toBe(true);

      const securityAttempts = seenByLens.get("security") ?? [];
      expect(securityAttempts).toHaveLength(2);
      expect(done.run.shards.find((s) => s.lens === "security")?.status).toBe("failed");
      expect(done.run.shards.find((s) => s.lens === "security")?.error).toBe("Empty worker audit response.");
    } finally {
      await daemon.close();
      await removeTempDir(tempDir);
    }
  }, 30_000);

  test("does not retry or mislabel cancelled/timed-out shards as empty worker responses", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-audit-cancelled-"));
    const providersDir = join(tempDir, "providers");
    const repoDir = join(tempDir, "repo");
    mkdirSync(providersDir, { recursive: true });
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, "index.ts"), "export const value = 1;\n", "utf8");
    writeFileSync(
      join(providersDir, "cancel-acp.toml"),
      `id = "cancel-acp"\nlabel = "Cancel ACP"\ndriver = "acp"\ncommand = ["mock"]\ndefaultModel = "m"\nenabled = true\n`,
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDir,
      databasePath: ":memory:",
      providerDirectories: [providersDir],
      quotaCollector: async () => [],
    });
    try {
      let calls = 0;
      const mockDriver: RuntimeDriver = {
        kind: "acp",
        async createInstance(profile) {
          return {
            profile,
            vendorSessionId: null,
            async startTurn(input, onEvent) {
              calls += 1;
              onEvent({
                type: "turn_completed",
                threadId: input.threadId,
                branchId: input.branchId,
                turnId: "t-cancel",
                timestamp: new Date().toISOString(),
                status: "cancelled",
                errorMessage: "Request session/prompt timed out after 120000ms",
              });
            },
            async cancel() {},
            async resolveApproval() {},
            async dispose() {},
          };
        },
      };
      daemon.driverRegistry.register(mockDriver);
      const cookie = await getAuthCookie(daemon);
      const start = await apiJson<{ run: AuditRunRecord }>(daemon, cookie, "/api/audit", {
        method: "POST",
        body: JSON.stringify({ workingDirectory: repoDir, profileId: "cancel-acp", lenses: ["bugs"] }),
      });
      expect(start.status).toBe(202);
      const done = await waitForAudit(daemon, cookie, start.data.run.id, (r) => r.status === "ready" || r.status === "failed");
      expect(calls).toBe(1);
      expect(done.run.shards[0]?.status).toBe("failed");
      expect(done.run.shards[0]?.error).toBe("Request session/prompt timed out after 120000ms");
    } finally {
      await daemon.close();
      await removeTempDir(tempDir);
    }
  }, 30_000);

  test("runs ACP shards concurrently (up to 2) and reverts workspace mutations at run level", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-audit-par-acp-"));
    const providersDir = join(tempDir, "providers");
    const repoDir = join(tempDir, "repo");
    mkdirSync(providersDir, { recursive: true });
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, "index.ts"), "export const clean = 1;\n", "utf8");
    writeFileSync(join(repoDir, "other.ts"), "export const second = 2;\n", "utf8");
    initGitRepo(repoDir);
    writeFileSync(
      join(providersDir, "par-acp.toml"),
      `id = "par-acp"\nlabel = "Parallel ACP"\ndriver = "acp"\ncommand = ["mock"]\ndefaultModel = "m"\nenabled = true\n`,
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDir,
      databasePath: ":memory:",
      providerDirectories: [providersDir],
      quotaCollector: async () => [],
    });
    try {
      let inFlight = 0;
      let maxInFlight = 0;
      let mutateOnRun = false;
      const mockDriver: RuntimeDriver = {
        kind: "acp",
        async createInstance(profile) {
          return {
            profile,
            vendorSessionId: null,
            async startTurn(input, onEvent) {
              inFlight += 1;
              maxInFlight = Math.max(maxInFlight, inFlight);
              const ts = new Date().toISOString();
              try {
                await Bun.sleep(120);
                const lens = input.prompt.includes('lens "security"') ? "security" : "bugs";
                if (mutateOnRun && lens === "security") {
                  writeFileSync(join(repoDir, "index.ts"), "export const dirty = true;\n", "utf8");
                }
                onEvent({
                  type: "text_delta",
                  threadId: input.threadId,
                  branchId: input.branchId,
                  turnId: "t-par",
                  timestamp: ts,
                  delta: JSON.stringify({
                    findings: [{ title: `Finding ${lens}`, description: "ok", file: lens === "security" ? "other.ts" : "index.ts", line: 1, priority: "P2" }],
                  }),
                });
                onEvent({ type: "turn_completed", threadId: input.threadId, branchId: input.branchId, turnId: "t-par", timestamp: ts, status: "completed" });
              } finally {
                inFlight -= 1;
              }
            },
            async cancel() {},
            async resolveApproval() {},
            async dispose() {},
          };
        },
      };
      daemon.driverRegistry.register(mockDriver);
      const cookie = await getAuthCookie(daemon);

      const cleanStart = await apiJson<{ run: AuditRunRecord }>(daemon, cookie, "/api/audit", {
        method: "POST",
        body: JSON.stringify({ workingDirectory: repoDir, profileId: "par-acp", lenses: ["bugs", "security"] }),
      });
      expect(cleanStart.status).toBe(202);
      const cleanDone = await waitForAudit(daemon, cookie, cleanStart.data.run.id, (r) => r.status === "ready" || r.status === "failed");
      expect(cleanDone.run.status).toBe("ready");
      expect(maxInFlight).toBe(2);
      expect(cleanDone.findings).toHaveLength(2);
      expect(cleanDone.run.shards.every((s) => s.status === "completed")).toBe(true);

      mutateOnRun = true;
      const dirtyStart = await apiJson<{ run: AuditRunRecord }>(daemon, cookie, "/api/audit", {
        method: "POST",
        body: JSON.stringify({ workingDirectory: repoDir, profileId: "par-acp", lenses: ["bugs", "security"] }),
      });
      expect(dirtyStart.status).toBe(202);
      const dirtyDone = await waitForAudit(daemon, cookie, dirtyStart.data.run.id, (r) => r.status === "ready" || r.status === "failed");
      expect(dirtyDone.run.status).toBe("failed");
      expect(dirtyDone.findings).toHaveLength(0);
      expect(dirtyDone.run.shards.every((s) => s.status === "failed" && s.error?.includes("read_only_violation"))).toBe(true);
      expect(readFileSync(join(repoDir, "index.ts"), "utf8")).toBe("export const clean = 1;\n");
    } finally {
      await daemon.close();
      await removeTempDir(tempDir);
    }
  }, 30_000);

  test("runs cross-shard architect pass through daemon POST /api/audit with staticOnly + architect", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-audit-arch-"));
    const providersDir = join(tempDir, "providers");
    const repoDir = join(tempDir, "repo");
    mkdirSync(providersDir, { recursive: true });
    mkdirSync(join(repoDir, "src"), { recursive: true });
    writeFileSync(join(repoDir, "README.md"), "# Demo Repo\n", "utf8");
    writeFileSync(join(repoDir, "src/index.ts"), "export const main = 1;\n", "utf8");
    writeFileSync(join(repoDir, "src/orphan.ts"), "export const dead = 2;\n", "utf8");

    const mockReport = {
      generatedAt: "2027-01-02T00:00:00.000Z",
      model: "arch-model",
      summary: "One orphan module detected with no inbound imports.",
      wiringGaps: [
        {
          title: "Unwired module src/orphan.ts",
          severity: "medium",
          modules: ["src/orphan.ts"],
          evidence: "0 inbound imports in repoGraph",
          recommendation: "Remove dead file or wire into src/index.ts.",
        },
      ],
      pruneAndOffload: [
        {
          title: "Delete unused orphan.ts",
          impact: "low",
          targets: ["src/orphan.ts"],
          evidence: "Export dead has 0 callers.",
          action: "delete",
        },
      ],
      systemOptimizations: [],
      featureProposals: [],
    };

    const mockLlm = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return buildSseText(JSON.stringify(mockReport));
      },
    });

    writeFileSync(
      join(providersDir, "mock-arch.toml"),
      `id = "mock-arch"\nlabel = "Mock Arch"\ndriver = "native-llm"\napiFormat = "openai"\nbaseUrl = "http://127.0.0.1:${mockLlm.port}/v1"\ndefaultModel = "arch-model"\nmodels = ["arch-model"]\nenabled = true\n`,
      "utf8",
    );

    const daemon = startBattenDaemon({
      port: 0,
      dataDirectory: tempDir,
      databasePath: ":memory:",
      providerDirectories: [providersDir],
      quotaCollector: async () => [],
    });
    try {
      const cookie = await getAuthCookie(daemon);
      const startRes = await apiJson<{ ok: boolean; run: AuditRunRecord }>(daemon, cookie, "/api/audit", {
        method: "POST",
        body: JSON.stringify({
          workingDirectory: repoDir,
          profileId: "mock-arch",
          staticOnly: true,
          architect: true,
        }),
      });
      expect(startRes.status).toBe(202);
      const done = await waitForAudit(daemon, cookie, startRes.data.run.id, (r) => r.status === "ready" || r.status === "failed");
      expect(done.run.status).toBe("ready");
      expect(done.run.snapshot?.repoGraph).toBeDefined();
      expect(done.run.snapshot?.architectureReport?.summary).toContain("orphan module");
      expect(done.run.snapshot?.architectureReport?.wiringGaps).toHaveLength(1);
      expect(done.run.snapshot?.architectureReport?.pruneAndOffload[0]?.action).toBe("delete");
    } finally {
      mockLlm.stop(true);
      await daemon.close();
      await removeTempDir(tempDir);
    }
  }, 20_000);
});
