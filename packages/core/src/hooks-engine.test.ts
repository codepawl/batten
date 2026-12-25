import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  inspectProjectHooks,
  runLifecycleHooks,
  setProjectHooksTrust,
} from "./hooks-engine";

describe("hooks-engine", () => {
  test("requires SHA-256 trust for project hooks and executes allow/deny decisions", async () => {
    const repoDir = mkdtempSync(join(tmpdir(), "batten-hooks-repo-"));
    const dataDir = mkdtempSync(join(tmpdir(), "batten-hooks-data-"));
    const hookScript = join(repoDir, "deny-rm.ts");
    mkdirSync(join(repoDir, ".batten"), { recursive: true });
    writeFileSync(
      hookScript,
      `
const raw = await new Response(Bun.stdin.stream()).text();
const data = JSON.parse(raw);
if (String(data.command || "").includes("forbidden")) {
  console.log(JSON.stringify({ decision: "deny", message: "blocked by policy" }));
} else {
  console.log(JSON.stringify({ decision: "allow", extraContext: "hook-ok" }));
}
`,
      "utf8",
    );
    writeFileSync(
      join(repoDir, ".batten", "hooks.toml"),
      [
        "[[hooks]]",
        'name = "guard-cmd"',
        'event = "pre_tool"',
        'matcher = "bash"',
        `command = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(hookScript)}]`,
        "timeoutMs = 5000",
        "",
      ].join("\n"),
      "utf8",
    );

    try {
      const initial = inspectProjectHooks(repoDir, { dataDirectory: dataDir });
      expect(initial.projectExists).toBe(true);
      expect(initial.projectTrusted).toBe(false);
      expect(initial.projectHooks.length).toBe(1);

      // Untrusted hooks must NOT run.
      const beforeTrust = await runLifecycleHooks(
        repoDir,
        "pre_tool",
        { command: "forbidden command" },
        { dataDirectory: dataDir, targetLabel: "bash" },
      );
      expect(beforeTrust.allowed).toBe(true);
      expect(beforeTrust.results.length).toBe(0);

      // Trusting runs the hook cleanly.
      const trustedStatus = setProjectHooksTrust(repoDir, true, { dataDirectory: dataDir });
      expect(trustedStatus.projectTrusted).toBe(true);

      const denied = await runLifecycleHooks(
        repoDir,
        "pre_tool",
        { command: "forbidden command" },
        { dataDirectory: dataDir, targetLabel: "bash" },
      );
      expect(denied.allowed).toBe(false);
      expect(denied.denyMessage).toBe("blocked by policy");

      const allowed = await runLifecycleHooks(
        repoDir,
        "pre_tool",
        { command: "echo hi" },
        { dataDirectory: dataDir, targetLabel: "bash" },
      );
      expect(allowed.allowed).toBe(true);
      expect(allowed.extraContext).toEqual(["hook-ok"]);

      // Modifying hooks.toml invalidates previous SHA-256 trust.
      writeFileSync(
        join(repoDir, ".batten", "hooks.toml"),
        `${[
          "[[hooks]]",
          'name = "guard-cmd"',
          'event = "pre_tool"',
          'matcher = "bash"',
          `command = [${JSON.stringify(process.execPath)}, "run", ${JSON.stringify(hookScript)}]`,
          "timeoutMs = 4000",
        ].join("\n")}\n`,
        "utf8",
      );
      const afterTamper = inspectProjectHooks(repoDir, { dataDirectory: dataDir });
      expect(afterTamper.projectTrusted).toBe(false);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
