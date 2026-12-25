import { describe, expect, test } from "bun:test";
import type { SessionNode } from "@batten/protocol";
import {
  buildDeterministicCompactionCheckpoint,
  planContextCompaction,
  shouldTriggerBackgroundCompaction,
} from "./context-compaction";

function makeNode(id: string, kind: SessionNode["kind"], payload: Record<string, unknown>): SessionNode {
  return {
    id,
    threadId: "t1",
    branchId: "main",
    parentId: null,
    kind,
    profileId: "p1",
    model: "m1",
    createdAt: "2026-12-25T16:00:00.000Z",
    searchText: "",
    payload,
  };
}

describe("context-compaction", () => {
  test("triggers background compaction at configured ratio", () => {
    expect(shouldTriggerBackgroundCompaction(74, 100, 0.75)).toBe(false);
    expect(shouldTriggerBackgroundCompaction(75, 100, 0.75)).toBe(true);
    expect(shouldTriggerBackgroundCompaction(0, 100, 0.75)).toBe(false);
    expect(shouldTriggerBackgroundCompaction(10, 0, 0.75)).toBe(false);
  });

  test("splits older nodes while keeping recent token window verbatim", () => {
    const nodes: SessionNode[] = [
      makeNode("n1", "user_message", { text: "Goal text " + "A".repeat(4000) }),
      makeNode("n2", "assistant_message", { text: "Decision " + "B".repeat(4000) }),
      makeNode("n3", "file_diff", { filePath: "src/app.ts", additions: 5, deletions: 2 }),
      makeNode("n4", "system_note", {
        subtype: "verify_report",
        report: { passed: true, results: [{ passed: true }, { passed: true }] },
      }),
      makeNode("n5", "user_message", { text: "Recent follow up " + "C".repeat(4000) }),
      makeNode("n6", "assistant_message", { text: "Recent reply" }),
    ];

    const plan = planContextCompaction(nodes, { keepRecentTokens: 1_000, minOlderNodes: 2 });
    expect(plan.shouldCompact).toBe(true);
    expect(plan.olderNodes.length).toBeGreaterThanOrEqual(2);
    expect(plan.recentNodes.some((node) => node.id === "n6")).toBe(true);

    const checkpoint = buildDeterministicCompactionCheckpoint(plan.olderNodes, {
      tokensBefore: plan.tokensBefore,
    });
    expect(checkpoint.summary).toContain("Goal:");
    expect(checkpoint.editedFiles).toContain("src/app.ts");
    expect(checkpoint.verificationState).toBe("2/2 checks passed");
    expect(checkpoint.tokensAfter).toBeLessThan(checkpoint.tokensBefore);
  });
});
