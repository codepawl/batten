import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import type { SessionNode } from "@batten/protocol";
import { mapTurnCheckpointRow } from "./codec";
import type { StoredTurnCheckpointRow, TurnCheckpointRecord } from "./types";

export type BranchNodesReader = (
  threadId: string,
  branchId?: string,
  includeUndone?: boolean,
) => SessionNode[];

export class CheckpointRepo {
  constructor(
    private readonly database: Database,
    private readonly getBranchNodes: BranchNodesReader,
  ) {}

  createTurnCheckpoint(input: {
    threadId: string;
    branchId: string;
    turnId: string;
    userNodeId: string;
    preSnapshotRef: string | null;
    promptText: string;
  }): TurnCheckpointRecord {
    const id = `ckpt-${randomUUID()}`;
    const createdAt = new Date().toISOString();
    const runCreate = this.database.transaction(() => {
      // Starting a new turn branches off the timeline, so drop stale undone checkpoints and their nodes.
      const undoneRows = this.database
        .query("SELECT id FROM turn_checkpoints WHERE thread_id = ? AND branch_id = ? AND state = 'undone'")
        .all(input.threadId, input.branchId) as Array<{ id: string }>;
      for (const undone of undoneRows) {
        const taggedNodes = this.database
          .query("SELECT id FROM nodes WHERE undone_by_checkpoint_id = ?")
          .all(undone.id) as Array<{ id: string }>;
        for (const node of taggedNodes) {
          this.database.query("DELETE FROM nodes_fts WHERE node_id = ?").run(node.id);
          this.database.query("DELETE FROM nodes WHERE id = ?").run(node.id);
        }
        this.database.query("DELETE FROM turn_checkpoints WHERE id = ?").run(undone.id);
      }
      // Replace any previous checkpoint tied to the same user node (e.g. retryFromUserNodeId).
      this.database
        .query("DELETE FROM turn_checkpoints WHERE thread_id = ? AND branch_id = ? AND user_node_id = ?")
        .run(input.threadId, input.branchId, input.userNodeId);
      this.database
        .query(
          `INSERT INTO turn_checkpoints
           (id, thread_id, branch_id, turn_id, user_node_id, assistant_node_id, pre_snapshot_ref, post_snapshot_ref, prompt_text, state, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, 'active', ?)`,
        )
        .run(
          id,
          input.threadId,
          input.branchId,
          input.turnId,
          input.userNodeId,
          input.preSnapshotRef,
          input.promptText,
          createdAt,
        );
    });
    runCreate();
    return {
      id,
      threadId: input.threadId,
      branchId: input.branchId,
      turnId: input.turnId,
      userNodeId: input.userNodeId,
      assistantNodeId: null,
      preSnapshotRef: input.preSnapshotRef,
      postSnapshotRef: null,
      promptText: input.promptText,
      state: "active",
      createdAt,
    };
  }

  completeTurnCheckpoint(
    checkpointId: string,
    input: { assistantNodeId: string | null; postSnapshotRef: string | null },
  ): void {
    this.database
      .query(
        `UPDATE turn_checkpoints
         SET assistant_node_id = ?, post_snapshot_ref = ?
         WHERE id = ?`,
      )
      .run(input.assistantNodeId, input.postSnapshotRef, checkpointId);
  }

  listTurnCheckpoints(threadId: string, branchId: string): TurnCheckpointRecord[] {
    const rows = this.database
      .query(
        `SELECT * FROM turn_checkpoints
         WHERE thread_id = ? AND branch_id = ?
         ORDER BY created_at ASC`,
      )
      .all(threadId, branchId) as StoredTurnCheckpointRow[];
    return rows.map(mapTurnCheckpointRow);
  }

  undoLatestTurnCheckpoint(
    threadId: string,
    branchId: string,
    targetUserNodeId?: string,
  ): { checkpoint: TurnCheckpointRecord; undoneCount: number } | null {
    const checkpoints = this.listTurnCheckpoints(threadId, branchId);
    const active = checkpoints.filter((entry) => entry.state === "active");
    if (active.length === 0) {
      return null;
    }
    const targetIndex = targetUserNodeId
      ? active.findIndex((entry) => entry.userNodeId === targetUserNodeId)
      : active.length - 1;
    if (targetIndex < 0) {
      return null;
    }
    const targetCheckpoint = active[targetIndex]!;
    const allNodes = this.getBranchNodes(threadId, branchId, true);
    const startNodeIndex = allNodes.findIndex((node) => node.id === targetCheckpoint.userNodeId);
    const affectedNodeIds =
      startNodeIndex >= 0 ? allNodes.slice(startNodeIndex).map((node) => node.id) : [];

    const runUndo = this.database.transaction(() => {
      for (let index = targetIndex; index < active.length; index += 1) {
        const entry = active[index]!;
        this.database
          .query("UPDATE turn_checkpoints SET state = 'undone' WHERE id = ?")
          .run(entry.id);
      }
      for (const nodeId of affectedNodeIds) {
        this.database
          .query(
            "UPDATE nodes SET undone_by_checkpoint_id = ? WHERE id = ? AND undone_by_checkpoint_id IS NULL",
          )
          .run(targetCheckpoint.id, nodeId);
        this.database.query("DELETE FROM nodes_fts WHERE node_id = ?").run(nodeId);
      }
    });
    runUndo();
    return {
      checkpoint: { ...targetCheckpoint, state: "undone" },
      undoneCount: affectedNodeIds.length,
    };
  }

  redoLatestTurnCheckpoint(
    threadId: string,
    branchId: string,
  ): { checkpoint: TurnCheckpointRecord; restoredCount: number } | null {
    const checkpoints = this.listTurnCheckpoints(threadId, branchId);
    const undone = checkpoints.filter((entry) => entry.state === "undone");
    if (undone.length === 0) {
      return null;
    }
    const targetCheckpoint = undone[0]!;
    let restoredCount = 0;
    const runRedo = this.database.transaction(() => {
      const restoredRows = this.database
        .query(
          "SELECT id, thread_id, branch_id, search_text FROM nodes WHERE undone_by_checkpoint_id = ?",
        )
        .all(targetCheckpoint.id) as Array<{
        id: string;
        thread_id: string;
        branch_id: string;
        search_text: string;
      }>;
      this.database
        .query("UPDATE turn_checkpoints SET state = 'active' WHERE id = ?")
        .run(targetCheckpoint.id);
      const updateResult = this.database
        .query("UPDATE nodes SET undone_by_checkpoint_id = NULL WHERE undone_by_checkpoint_id = ?")
        .run(targetCheckpoint.id);
      restoredCount = updateResult.changes;
      for (const row of restoredRows) {
        if (row.search_text && row.search_text.trim().length > 0) {
          this.database.query("DELETE FROM nodes_fts WHERE node_id = ?").run(row.id);
          this.database
            .query(
              `INSERT INTO nodes_fts (node_id, thread_id, branch_id, search_text)
               VALUES (?, ?, ?, ?)`,
            )
            .run(row.id, row.thread_id, row.branch_id, row.search_text);
        }
      }
    });
    runRedo();
    return { checkpoint: { ...targetCheckpoint, state: "active" }, restoredCount };
  }
}
