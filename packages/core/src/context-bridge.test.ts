import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildContextBridgePacket,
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

  test("preserves mid-thread turns in recentTurns and supports compactWithHistory mode", () => {
    const repoDir = initTempGitRepo();
    const store = new SqliteSessionStore(":memory:");
    try {
      const thread = store.createThread({
        title: "Rate limit proxy",
        workingDirectory: repoDir,
      });
      const u1 = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        kind: "user_message",
        profileId: "provider-a",
        payload: { text: "Build a rate-limit proxy service" },
      });
      const a1 = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        parentId: u1.id,
        kind: "assistant_message",
        profileId: "provider-a",
        payload: { text: "Scaffolded proxy entrypoint." },
      });
      const u2 = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        parentId: a1.id,
        kind: "user_message",
        profileId: "provider-a",
        payload: { text: "Add secret header rule ZEBRA99" },
      });
      const a2 = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        parentId: u2.id,
        kind: "assistant_message",
        profileId: "provider-a",
        payload: { text: "Added ZEBRA99 header guard." },
      });
      const u3 = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        parentId: a2.id,
        kind: "user_message",
        profileId: "provider-a",
        payload: { text: "Set rate limit to 60/min" },
      });
      const a3 = store.appendNode({
        threadId: thread.id,
        branchId: thread.activeBranchId,
        parentId: u3.id,
        kind: "assistant_message",
        profileId: "provider-a",
        payload: { text: "Configured 60/min window." },
      });

      const packet = buildContextBridgePacket({
        store,
        threadId: thread.id,
        sourceBranchId: thread.activeBranchId,
        sourceNodeId: a3.id,
        sourceProfileId: "provider-a",
        targetProfileId: "provider-b",
        workingDirectory: repoDir,
        includeGitDiff: false,
      });

      expect(packet.recentTurns.some((turn) => turn.text.includes("ZEBRA99"))).toBe(true);
      expect(packet.recentTurns.some((turn) => turn.text.includes("60/min"))).toBe(true);

      const fullPrompt = formatBridgePrompt(packet);
      expect(fullPrompt).toContain("Recent conversation:");
      expect(fullPrompt).toContain("ZEBRA99");
      expect(fullPrompt).toContain("60/min");

      const compactPrompt = formatBridgePrompt(packet, { compactWithHistory: true });
      expect(compactPrompt).toContain("[Batten Context Bridge]");
      expect(compactPrompt).toContain("provider-a -> provider-b");
      expect(compactPrompt).not.toContain("Recent conversation:");
      expect(compactPrompt).not.toContain("Goal:");
      expect(compactPrompt).not.toContain("ZEBRA99");
    } finally {
      store.close();
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
