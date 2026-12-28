import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AutoApprovalEngine,
  buildReferencedSessionsPromptBlock,
  extractSessionMentions,
  formatSessionTranscript,
  MAX_CROSS_SESSION_DEPTH,
  MAX_REFERENCED_SESSION_CHARS,
  MAX_REFERENCED_SESSIONS_PER_TURN,
  SqliteSessionStore,
  validateCrossSessionHop,
} from "./index";

describe("cross-session helpers", () => {
  test("extracts deduplicated session mentions up to the per-turn cap", () => {
    const prompt =
      "Compare @session:thread-1 with @session:thread-2, @session:thread-1 again, @session:thread-3, @session:thread-4, @session:thread-5, and @session:thread-6";
    const extracted = extractSessionMentions(prompt, ["thread-2", "thread-7"]);
    expect(extracted).toEqual([
      "thread-1",
      "thread-2",
      "thread-3",
      "thread-4",
      "thread-5",
    ]);
    expect(extracted.length).toBe(MAX_REFERENCED_SESSIONS_PER_TURN);
  });

  test("validates self-target, depth limit, and waiting deadlock cycles", () => {
    expect(
      validateCrossSessionHop({
        sourceThreadId: "thread-a",
        targetThreadId: "thread-a",
        depth: 0,
        callChain: ["thread-a"],
        waitForReply: false,
      }).ok,
    ).toBe(false);

    expect(
      validateCrossSessionHop({
        sourceThreadId: "thread-a",
        targetThreadId: "thread-b",
        depth: MAX_CROSS_SESSION_DEPTH,
        callChain: ["thread-x", "thread-y", "thread-a"],
        waitForReply: false,
      }).ok,
    ).toBe(false);

    expect(
      validateCrossSessionHop({
        sourceThreadId: "thread-b",
        targetThreadId: "thread-a",
        depth: 1,
        callChain: ["thread-a", "thread-b"],
        waitForReply: true,
      }).ok,
    ).toBe(false);

    expect(
      validateCrossSessionHop({
        sourceThreadId: "thread-b",
        targetThreadId: "thread-a",
        depth: 1,
        callChain: ["thread-a", "thread-b"],
        waitForReply: false,
      }).ok,
    ).toBe(true);
  });

  test("builds bounded referenced sessions prompt block and paginates transcript", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-cross-session-"));
    const store = new SqliteSessionStore(join(tempDir, "sessions.sqlite"));
    try {
      const current = store.createThread({
        title: "Current thread",
        workingDirectory: tempDir,
      });
      const target = store.createThread({
        title: "Auth refactor",
        workingDirectory: tempDir,
      });
      store.appendNode({
        threadId: target.id,
        branchId: target.activeBranchId,
        kind: "user_message",
        payload: { text: "Please check token refresh flow." },
      });
      store.appendNode({
        threadId: target.id,
        branchId: target.activeBranchId,
        kind: "assistant_message",
        payload: { text: "Token refresh rotates properly on 401." },
      });
      store.appendNode({
        threadId: target.id,
        branchId: target.activeBranchId,
        kind: "file_diff",
        payload: { filePath: "src/auth.ts", additions: 12, deletions: 4, patch: "@@ -1,4 +1,12 @@\n+refresh()" },
      });
      store.appendNode({
        threadId: target.id,
        branchId: target.activeBranchId,
        kind: "user_message",
        payload: { text: "Hidden wakeup", hidden: true },
      });
      store.createThreadTask({
        threadId: target.id,
        title: "Verify session cookie flag",
      });

      const block = buildReferencedSessionsPromptBlock({
        store,
        currentThreadId: current.id,
        mentionedThreadIds: [current.id, target.id, "missing-thread"],
        cliBridgeCommand: "batten",
        includeCliBridgeHint: true,
        getLiveStatus: () => ({
          state: "running",
          pendingApprovalCount: 0,
          runningTaskCount: 1,
          activeGoalStatus: "running",
        }),
      });
      expect(block).toContain("[Referenced Sessions]");
      expect(block).toContain("Auth refactor");
      expect(block).toContain("src/auth.ts");
      expect(block).toContain("Token refresh rotates properly");
      expect(block).not.toContain("Hidden wakeup");
      expect(block).toContain("batten session read");
      expect(block).toContain(`--from ${current.id}`);

      const transcript = formatSessionTranscript(store, target.id, {
        include: "all",
        limit: 1,
      });
      expect(transcript.ok).toBe(true);
      if (transcript.ok) {
        expect(transcript.totalMessages).toBe(2);
        expect(transcript.returnedMessages).toBe(1);
        expect(transcript.nextBeforeIndex).toBe(1);
        expect(transcript.text).toContain("Token refresh rotates properly");
        expect(transcript.text).toContain("Verify session cookie flag");
        expect(transcript.text.length).toBeGreaterThan(0);
      }

      // Very long messages stay bounded per session section.
      for (let index = 0; index < 8; index += 1) {
        store.appendNode({
          threadId: target.id,
          branchId: target.activeBranchId,
          kind: "assistant_message",
          payload: { text: `Entry ${index} ` + "x".repeat(600) },
        });
      }
      const bounded = buildReferencedSessionsPromptBlock({
        store,
        currentThreadId: current.id,
        mentionedThreadIds: [target.id],
      });
      const sectionMatch = /--- Session: Auth refactor[\s\S]*?(?=\n\n\[\/Referenced Sessions\])/.exec(bounded);
      expect(sectionMatch).not.toBeNull();
      expect((sectionMatch?.[0] ?? "").length).toBeLessThanOrEqual(MAX_REFERENCED_SESSION_CHARS);
    } finally {
      store.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("cross-session auto-approval policy", () => {
  test("allows read tools and read-only operations in plan mode, guards cross-project writes", async () => {
    const engine = new AutoApprovalEngine({ guardEvaluator: null });
    const listOutcome = await engine.evaluate({
      threadId: "t1",
      branchId: "main",
      toolName: "list_sessions",
      workingDirectory: "/repo-a",
      mode: "plan",
    });
    expect(listOutcome.outcome).toBe("allow");

    const readOutcome = await engine.evaluate({
      threadId: "t1",
      branchId: "main",
      toolName: "read_session",
      workingDirectory: "/repo-a",
      mode: "plan",
    });
    expect(readOutcome.outcome).toBe("allow");

    const statusOutcome = await engine.evaluate({
      threadId: "t1",
      branchId: "main",
      toolName: "operate_session",
      workingDirectory: "/repo-a",
      mode: "plan",
      crossSessionContext: { action: "status", targetThreadId: "t2" },
    });
    expect(statusOutcome.outcome).toBe("allow");

    const planWrite = await engine.evaluate({
      threadId: "t1",
      branchId: "main",
      toolName: "message_session",
      workingDirectory: "/repo-a",
      mode: "plan",
      crossSessionContext: { targetThreadId: "t2", mentionedThreadIds: ["t2"] },
    });
    expect(planWrite.outcome).toBe("deny_and_continue");

    const mentionedAuto = await engine.evaluate({
      threadId: "t1",
      branchId: "main",
      toolName: "message_session",
      workingDirectory: "/repo-a",
      mode: "auto",
      crossSessionContext: {
        targetThreadId: "t2",
        targetWorkingDirectory: "/repo-b",
        mentionedThreadIds: ["t2"],
      },
    });
    expect(mentionedAuto.outcome).toBe("allow");

    const sameProjectAuto = await engine.evaluate({
      threadId: "t1",
      branchId: "main",
      toolName: "operate_session",
      workingDirectory: "/repo-a",
      mode: "auto",
      crossSessionContext: {
        action: "fork",
        targetThreadId: "t2",
        targetWorkingDirectory: "/repo-a",
        mentionedThreadIds: [],
      },
    });
    expect(sameProjectAuto.outcome).toBe("allow");

    const unmentionedOtherProject = await engine.evaluate({
      threadId: "t1",
      branchId: "main",
      toolName: "message_session",
      workingDirectory: "/repo-a",
      mode: "auto",
      crossSessionContext: {
        targetThreadId: "t2",
        targetWorkingDirectory: "/repo-b",
        mentionedThreadIds: [],
      },
    });
    expect(unmentionedOtherProject.outcome).toBe("ask_user");

    const askMode = await engine.evaluate({
      threadId: "t1",
      branchId: "main",
      toolName: "message_session",
      workingDirectory: "/repo-a",
      mode: "ask",
      crossSessionContext: {
        targetThreadId: "t2",
        targetWorkingDirectory: "/repo-a",
        mentionedThreadIds: ["t2"],
      },
    });
    expect(askMode.outcome).toBe("ask_user");
  });
});
