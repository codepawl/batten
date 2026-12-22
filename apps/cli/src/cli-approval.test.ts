import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MOCK_PUSH_ACP = `
const decoder = new TextDecoder();
let remainder = "";
const pending = new Map();
let nextServerId = 300;
function send(payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\\n");
}
function ask(method, params) {
  const id = nextServerId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ id, method, params });
  });
}
async function handle(message) {
  if (message.id !== undefined && !message.method) {
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      waiter(message.result);
    }
    return;
  }
  if (message.method === "initialize") {
    send({ id: message.id, result: { protocolVersion: 1 } });
  } else if (message.method === "session/new") {
    send({ id: message.id, result: { sessionId: "cli-int-1", models: { availableModels: [] } } });
  } else if (message.method === "session/prompt") {
    const perm = await ask("session/request_permission", {
      sessionId: "cli-int-1",
      toolCall: {
        toolCallId: "tc-push",
        kind: "execute",
        title: "git push origin main",
        rawInput: { command: "git push origin main" },
      },
      options: [
        { optionId: "allow_once", kind: "allow_once" },
        { optionId: "reject_once", kind: "reject_once" },
      ],
    });
    send({
      method: "session/update",
      params: {
        sessionId: "cli-int-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "decision:" + (perm?.outcome?.optionId ?? "cancelled") },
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
      handle(JSON.parse(line));
    }
    newlineIndex = remainder.indexOf("\\n");
  }
}
`;

describe("batten run interactive Layer 3 approval", () => {
  test("prompts on Layer 3 and resumes when user enters y", async () => {
    const tempHome = mkdtempSync(join(tmpdir(), "batten-cli-approve-"));
    const providersDirectory = join(tempHome, ".batten", "providers");
    const mockScriptPath = join(tempHome, "mock-push.ts");
    mkdirSync(providersDirectory, { recursive: true });
    writeFileSync(mockScriptPath, MOCK_PUSH_ACP, "utf8");
    writeFileSync(
      join(providersDirectory, "mock-push.toml"),
      [
        'id = "mock-push"',
        'label = "Mock Push"',
        'driver = "acp"',
        `command = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(mockScriptPath)}]`,
        "",
      ].join("\n"),
      "utf8",
    );

    const cliEntry = join(import.meta.dir, "main.ts");
    const subprocess = Bun.spawn(
      [process.execPath, "run", cliEntry, "run", "--profile", "mock-push", "--cwd", tempHome, "push now"],
      {
        env: {
          ...process.env,
          HOME: tempHome,
          USERPROFILE: tempHome,
          BATTEN_INTERACTIVE_APPROVAL: "1",
        },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      },
    );

    try {
      subprocess.stdin.write("y\n");
      subprocess.stdin.flush();
      subprocess.stdin.end();
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(subprocess.stdout).text(),
        new Response(subprocess.stderr).text(),
        subprocess.exited,
      ]);
      expect(exitCode).toBe(0);
      expect(stderr).toContain("[approval]");
      expect(stdout.trim()).toBe("decision:allow_once");
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  });
});
