import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function runMockCli(mode: "timeout" | "cancel" | "failed"): Promise<number> {
  const tempDir = mkdtempSync(join(tmpdir(), "batten-run-exit-"));
  const dataDir = join(tempDir, "data");
  const providersDir = join(dataDir, "providers");
  const workDir = join(tempDir, "work");
  mkdirSync(providersDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const mockScript = join(tempDir, "mock-acp.ts");
  const promptBody =
    mode === "timeout"
      ? `send({ id: m.id, error: { code: -32000, message: "Request session/prompt timed out after 50ms" } });`
      : mode === "cancel"
        ? `send({ id: m.id, result: { stopReason: "cancelled" } });`
        : `send({ id: m.id, error: { code: -32001, message: "Simulated failure" } });`;
  writeFileSync(
    mockScript,
    `
const decoder = new TextDecoder();
let buf = "";
const send = (p: Record<string, unknown>) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...p }) + "\\n");
for await (const chunk of process.stdin) {
  buf += decoder.decode(chunk, { stream: true });
  for (let i = buf.indexOf("\\n"); i >= 0; i = buf.indexOf("\\n")) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1 } });
    else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s-exit" } });
    else if (m.method === "session/prompt") { ${promptBody} }
    else if (m.id !== undefined) send({ id: m.id, result: {} });
  }
}
`,
    "utf8",
  );
  const cmd = JSON.stringify([process.execPath, "run", mockScript]);
  writeFileSync(
    join(providersDir, "mock-exit.toml"),
    `id = "mock-exit"\nlabel = "Mock Exit"\ndriver = "acp"\ncommand = ${cmd}\ndefaultModel = "m"\nenabled = true\n`,
    "utf8",
  );
  try {
    const proc = Bun.spawn(
      [
        process.execPath,
        "run",
        join(import.meta.dir, "../main.ts"),
        "run",
        "--profile",
        "mock-exit",
        "--data-dir",
        dataDir,
        "--cwd",
        workDir,
        "--no-save",
        "--non-interactive",
        "hi",
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    const [, , exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return exitCode;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("batten run exit codes", () => {
  test("returns 124 on timeout and 1 on non-timeout cancelled or failed turns", async () => {
    expect(await runMockCli("timeout")).toBe(124);
    expect(await runMockCli("cancel")).toBe(1);
    expect(await runMockCli("failed")).toBe(1);
  }, 30_000);
});
