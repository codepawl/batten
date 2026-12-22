import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  captureGitDiffSnapshot,
  forkThreadWithBridge,
  formatBridgePrompt,
} from "./context-bridge";
import { SqliteSessionStore } from "./sqlite-session-store";

function initTempGitRepo(): string {
  const repoDir = mkdtempSync(join(tmpdir(), "batten-bridge-git-"));
  const runGit = (args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", repoDir, ...args], {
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
  writeFileSync(join(repoDir, "app.ts"), "export const version = 1;\n", "utf8");
  runGit(["add", "app.ts"]);
  runGit(["commit", "-m", "init"]);
  return repoDir;
}

describe("ContextBridge", () => {
  test("captures live git diff, forks branch with handoff_checkpoint, formats prompt and markdown", () => {
    const repoDir = initTempGitRepo();
    const store = new SqliteSessionStore(":memory:");
    try {
      writeFileSync(join(repoDir, "app.ts"), "export const version = 2;\n", "utf8");
      const diffSnapshot = captureGitDiffSnapshot(repoDir);
      expect(diffSnapshot.isGitRepo).toBe(true);
      expect(diffSnapshot.changedFiles).toContain("app.ts");
      expect(diffSnapshot.gitDiff).toContain("export const version = 2;");

      const thread = store.createThread({
        title: "Bump version",
        workingDirectory: repoDir,
      });
      const userNode = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        kind: "user_message",
        profileId: "codex-personal",
        payload: { text: "Bump app version to 2 and verify." },
      });
      const toolResultNode = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        parentId: userNode.id,
        kind: "tool_result",
        profileId: "codex-personal",
        payload: { status: "ok", command: "bun test", summary: "42 pass" },
      });

      const forked = forkThreadWithBridge({
        store,
        threadId: thread.id,
        fromNodeId: toolResultNode.id,
        label: "handoff-agy",
        sourceBranchId: thread.activeBranchId,
        sourceProfileId: "codex-personal",
        targetProfileId: "agy-main",
        workingDirectory: repoDir,
        switchToNewBranch: true,
      });

      expect(forked.checkpointNode.kind).toBe("handoff_checkpoint");
      expect(forked.bridgePacket.sourceProfileId).toBe("codex-personal");
      expect(forked.bridgePacket.targetProfileId).toBe("agy-main");
      expect(forked.bridgePacket.goal).toBe("Bump app version to 2 and verify.");
      expect(forked.bridgePacket.changedFiles).toContain("app.ts");
      expect(forked.bridgePacket.commandOutcomes[0]?.command).toBe("bun test");

      const promptBlock = formatBridgePrompt(forked.bridgePacket);
      expect(promptBlock).toContain("[Batten Context Bridge]");
      expect(promptBlock).toContain("codex-personal -> agy-main");
      expect(promptBlock).toContain("export const version = 2;");

      const markdown = store.exportMarkdown(thread.id, forked.branch.id);
      expect(markdown).toContain("Handoff: `codex-personal` -> `agy-main`");
      expect(markdown).toContain("export const version = 2;");
    } finally {
      store.close();
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
