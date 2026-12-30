import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import type { ReasoningEffort, SessionNode, WorkspaceMode } from "@batten/protocol";
import { deriveSearchText, encodePayload, mapBranchRow, mapNodeRow, mapThreadRow } from "./codec";
import type {
  AppendNodeInput,
  BranchRecord,
  CreateThreadInput,
  ForkBranchInput,
  StoredBranchRow,
  StoredNodeRow,
  StoredThreadRow,
  ThreadRecord,
  UpdateThreadPatch,
} from "./types";

interface RotatedModelFields {
  lastProfileId: string | null;
  lastModel: string | null;
  lastEffort: ReasoningEffort | null;
  previousProfileId: string | null;
  previousModel: string | null;
  previousEffort: ReasoningEffort | null;
}

const INTERRUPT_SUMMARY = {
  user_stopped: "Response stopped",
  redirect: "Stopped because user sent a new message",
  daemon_restarted: "Response interrupted when batten restarted",
} as const;

const INTERRUPT_TOOL_ERROR = {
  user_stopped: "Stopped before completion",
  redirect: "Stopped because user sent a new message",
  daemon_restarted: "Interrupted when batten restarted",
} as const;

function currentModelFields(existing: ThreadRecord): RotatedModelFields {
  return {
    lastProfileId: existing.lastProfileId,
    lastModel: existing.lastModel,
    lastEffort: existing.lastEffort,
    previousProfileId: existing.previousProfileId,
    previousModel: existing.previousModel,
    previousEffort: existing.previousEffort,
  };
}

export class ThreadNodeRepo {
  constructor(private readonly database: Database) {}

  getNodePayloadCodec(nodeId: string): string | null {
    const row = this.database
      .query("SELECT payload_codec FROM nodes WHERE id = ?")
      .get(nodeId) as { payload_codec: string } | null;
    return row ? row.payload_codec : null;
  }

  createThread(input: CreateThreadInput): ThreadRecord {
    const threadId = input.id ?? `thread-${randomUUID()}`;
    const branchId = input.initialBranchId ?? `branch-${randomUUID()}`;
    const workspaceMode: WorkspaceMode = input.workspaceMode ?? "direct";
    const now = new Date().toISOString();
    const lastProfileId = input.lastProfileId ?? null;
    const lastModel = input.lastModel ?? null;
    const lastEffort = input.lastEffort ?? null;

    const transaction = this.database.transaction(() => {
      this.database
        .query(
          `INSERT INTO threads (id, title, working_directory, workspace_mode, active_branch_id, last_profile_id, last_model, last_effort, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(threadId, input.title, input.workingDirectory, workspaceMode, branchId, lastProfileId, lastModel, lastEffort, now, now);
      this.database
        .query(
          `INSERT INTO branches (id, thread_id, label, head_node_id, fork_from_node_id, created_at)
           VALUES (?, ?, ?, NULL, NULL, ?)`,
        )
        .run(branchId, threadId, "main", now);
    });
    transaction();

    return {
      id: threadId,
      title: input.title,
      workingDirectory: input.workingDirectory,
      workspaceMode,
      activeBranchId: branchId,
      pinned: false,
      archived: false,
      lastProfileId,
      lastModel,
      lastEffort,
      previousProfileId: null,
      previousModel: null,
      previousEffort: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  listThreads(): ThreadRecord[] {
    const rows = this.database
      .query("SELECT * FROM threads ORDER BY pinned DESC, updated_at DESC")
      .all() as StoredThreadRow[];
    return rows.map(mapThreadRow);
  }

  getThread(threadId: string): ThreadRecord | null {
    const row = this.database.query("SELECT * FROM threads WHERE id = ?").get(threadId) as StoredThreadRow | null;
    return row ? mapThreadRow(row) : null;
  }

  listBranches(threadId: string): BranchRecord[] {
    const rows = this.database
      .query("SELECT * FROM branches WHERE thread_id = ? ORDER BY created_at ASC")
      .all(threadId) as StoredBranchRow[];
    return rows.map(mapBranchRow);
  }

  private resolveRotatedModelFields(
    existing: ThreadRecord,
    selection: { profileId?: string | null; model?: string | null; effort?: ReasoningEffort | null },
  ): RotatedModelFields {
    const nextProfileId = selection.profileId !== undefined ? selection.profileId : existing.lastProfileId;
    const nextModel = selection.model !== undefined ? selection.model : existing.lastModel;
    const nextEffort = selection.effort !== undefined ? selection.effort : existing.lastEffort;
    const hasExisting = Boolean(existing.lastProfileId && existing.lastProfileId.length > 0);
    const pairChanged = nextProfileId !== existing.lastProfileId || nextModel !== existing.lastModel;
    if (hasExisting && pairChanged) {
      return {
        lastProfileId: nextProfileId,
        lastModel: nextModel,
        lastEffort: nextEffort,
        previousProfileId: existing.lastProfileId,
        previousModel: existing.lastModel,
        previousEffort: existing.lastEffort,
      };
    }
    return {
      ...currentModelFields(existing),
      lastProfileId: nextProfileId,
      lastModel: nextModel,
      lastEffort: nextEffort,
    };
  }

  recordThreadModelSelection(
    threadId: string,
    selection: { profileId: string | null; model?: string | null; effort?: ReasoningEffort | null },
  ): ThreadRecord | null {
    const existing = this.getThread(threadId);
    if (!existing) {
      return null;
    }
    const nextModels = this.resolveRotatedModelFields(existing, selection);
    this.database
      .query(
        `UPDATE threads
         SET last_profile_id = ?, last_model = ?, last_effort = ?,
             previous_profile_id = ?, previous_model = ?, previous_effort = ?
         WHERE id = ?`,
      )
      .run(
        nextModels.lastProfileId,
        nextModels.lastModel,
        nextModels.lastEffort,
        nextModels.previousProfileId,
        nextModels.previousModel,
        nextModels.previousEffort,
        threadId,
      );
    return { ...existing, ...nextModels };
  }

  updateThreadMetadata(threadId: string, patch: UpdateThreadPatch): ThreadRecord | null {
    const existing = this.getThread(threadId);
    if (!existing) {
      return null;
    }
    const nextTitle = patch.title ?? existing.title;
    const nextPinned = patch.pinned ?? existing.pinned;
    const nextArchived = patch.archived ?? existing.archived;
    const nextWorkingDirectory = patch.workingDirectory ?? existing.workingDirectory;
    const hasNonModelPatch =
      patch.title !== undefined ||
      patch.pinned !== undefined ||
      patch.archived !== undefined ||
      patch.workingDirectory !== undefined;
    const hasModelPatch =
      patch.lastProfileId !== undefined || patch.lastModel !== undefined || patch.lastEffort !== undefined;
    const nextModels = hasModelPatch
      ? this.resolveRotatedModelFields(existing, {
          profileId: patch.lastProfileId,
          model: patch.lastModel,
          effort: patch.lastEffort,
        })
      : currentModelFields(existing);
    const nextUpdatedAt = hasNonModelPatch ? new Date().toISOString() : existing.updatedAt;
    this.database
      .query(
        `UPDATE threads
         SET title = ?, pinned = ?, archived = ?, working_directory = ?,
             last_profile_id = ?, last_model = ?, last_effort = ?,
             previous_profile_id = ?, previous_model = ?, previous_effort = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextTitle,
        nextPinned ? 1 : 0,
        nextArchived ? 1 : 0,
        nextWorkingDirectory,
        nextModels.lastProfileId,
        nextModels.lastModel,
        nextModels.lastEffort,
        nextModels.previousProfileId,
        nextModels.previousModel,
        nextModels.previousEffort,
        nextUpdatedAt,
        threadId,
      );
    return {
      ...existing,
      title: nextTitle,
      pinned: nextPinned,
      archived: nextArchived,
      workingDirectory: nextWorkingDirectory,
      ...nextModels,
      updatedAt: nextUpdatedAt,
    };
  }

  updateThreadTitle(threadId: string, title: string): ThreadRecord | null {
    return this.updateThreadMetadata(threadId, { title });
  }

  switchBranch(threadId: string, branchId: string): ThreadRecord {
    const existing = this.getThread(threadId);
    if (!existing) {
      throw new Error(`Thread not found: ${threadId}`);
    }
    const branchRow = this.database
      .query("SELECT id FROM branches WHERE id = ? AND thread_id = ?")
      .get(branchId, threadId) as { id: string } | null;
    if (!branchRow) {
      throw new Error(`Branch ${branchId} does not exist in thread ${threadId}`);
    }
    const now = new Date().toISOString();
    this.database.query("UPDATE threads SET active_branch_id = ?, updated_at = ? WHERE id = ?").run(branchId, now, threadId);
    return { ...existing, activeBranchId: branchId, updatedAt: now };
  }

  deleteThread(threadId: string): boolean {
    let deleted = false;
    const transaction = this.database.transaction(() => {
      this.database.query("DELETE FROM nodes_fts WHERE thread_id = ?").run(threadId);
      this.database.query("DELETE FROM schedules WHERE thread_id = ?").run(threadId);
      this.database.query("DELETE FROM goal_runs WHERE thread_id = ?").run(threadId);
      this.database.query("DELETE FROM pending_wakeups WHERE thread_id = ?").run(threadId);
      this.database.query("DELETE FROM background_tasks WHERE thread_id = ?").run(threadId);
      const outcome = this.database.query("DELETE FROM threads WHERE id = ?").run(threadId);
      deleted = outcome.changes > 0;
    });
    transaction();
    return deleted;
  }

  appendNode(input: AppendNodeInput): SessionNode {
    const nodeId = input.id ?? `node-${randomUUID()}`;
    const now = new Date().toISOString();
    const searchText = deriveSearchText(input.searchText, input.payload);
    const encoded = encodePayload(input.payload);
    let resolvedParentId: string | null = input.parentId ?? null;

    const transaction = this.database.transaction(() => {
      if (input.parentId === undefined) {
        const branchRow = this.database
          .query("SELECT head_node_id FROM branches WHERE id = ? AND thread_id = ?")
          .get(input.branchId, input.threadId) as { head_node_id: string | null } | null;
        if (!branchRow) {
          throw new Error(`Branch ${input.branchId} does not exist in thread ${input.threadId}`);
        }
        resolvedParentId = branchRow.head_node_id;
      }
      this.database
        .query(
          `INSERT INTO nodes (
             id, thread_id, branch_id, parent_id, kind, profile_id, model,
             created_at, search_text, payload_codec, payload_data
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          nodeId,
          input.threadId,
          input.branchId,
          resolvedParentId,
          input.kind,
          input.profileId ?? null,
          input.model ?? null,
          now,
          searchText,
          encoded.codec,
          encoded.bytes,
        );
      if (searchText.length > 0) {
        this.database
          .query("INSERT INTO nodes_fts (node_id, thread_id, branch_id, search_text) VALUES (?, ?, ?, ?)")
          .run(nodeId, input.threadId, input.branchId, searchText);
      }
      this.database.query("UPDATE branches SET head_node_id = ? WHERE id = ? AND thread_id = ?").run(nodeId, input.branchId, input.threadId);
      this.database.query("UPDATE threads SET updated_at = ? WHERE id = ?").run(now, input.threadId);
    });
    transaction();

    return {
      id: nodeId,
      threadId: input.threadId,
      branchId: input.branchId,
      parentId: resolvedParentId,
      kind: input.kind,
      profileId: input.profileId ?? null,
      model: input.model ?? null,
      createdAt: now,
      searchText,
      payload: input.payload,
    };
  }

  getNode(nodeId: string): SessionNode | null {
    const row = this.database.query("SELECT * FROM nodes WHERE id = ?").get(nodeId) as StoredNodeRow | null;
    return row ? mapNodeRow(row) : null;
  }

  getBranchPath(nodeId: string, includeUndone = false): SessionNode[] {
    const filterClause = includeUndone ? "" : "WHERE undone_by_checkpoint_id IS NULL";
    const rows = this.database
      .query(
        `WITH RECURSIVE lineage AS (
           SELECT *, 0 AS depth FROM nodes WHERE id = ?
           UNION ALL
           SELECT nodes.*, lineage.depth + 1
           FROM nodes
           INNER JOIN lineage ON nodes.id = lineage.parent_id
         )
         SELECT id, thread_id, branch_id, parent_id, kind, profile_id, model,
                created_at, search_text, payload_codec, payload_data
         FROM lineage
         ${filterClause}
         ORDER BY depth DESC`,
      )
      .all(nodeId) as StoredNodeRow[];
    return rows.map(mapNodeRow);
  }

  getBranchNodes(threadId: string, branchId?: string, includeUndone = false): SessionNode[] {
    const targetBranchId = branchId ?? this.getThread(threadId)?.activeBranchId;
    if (!targetBranchId) {
      return [];
    }
    const branchRow = this.database
      .query("SELECT head_node_id FROM branches WHERE id = ? AND thread_id = ?")
      .get(targetBranchId, threadId) as { head_node_id: string | null } | null;
    if (!branchRow || !branchRow.head_node_id) {
      return [];
    }
    return this.getBranchPath(branchRow.head_node_id, includeUndone);
  }

  updateNodePayload(nodeId: string, payload: Record<string, unknown>): boolean {
    const existing = this.database.query("SELECT id FROM nodes WHERE id = ?").get(nodeId) as { id: string } | null;
    if (!existing) {
      return false;
    }
    const encoded = encodePayload(payload);
    this.database.query("UPDATE nodes SET payload_codec = ?, payload_data = ? WHERE id = ?").run(encoded.codec, encoded.bytes, nodeId);
    return true;
  }

  forkBranch(input: ForkBranchInput): BranchRecord {
    const sourceNode = this.getNode(input.fromNodeId);
    if (!sourceNode || sourceNode.threadId !== input.threadId) {
      throw new Error(`Source node ${input.fromNodeId} not found in thread ${input.threadId}`);
    }
    const branchId = input.id ?? `branch-${randomUUID()}`;
    const now = new Date().toISOString();
    const transaction = this.database.transaction(() => {
      this.database
        .query(
          `INSERT INTO branches (id, thread_id, label, head_node_id, fork_from_node_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(branchId, input.threadId, input.label, input.fromNodeId, input.fromNodeId, now);
      this.database.query("UPDATE threads SET active_branch_id = ?, updated_at = ? WHERE id = ?").run(branchId, now, input.threadId);
    });
    transaction();

    return {
      id: branchId,
      threadId: input.threadId,
      label: input.label,
      headNodeId: input.fromNodeId,
      forkFromNodeId: input.fromNodeId,
      createdAt: now,
    };
  }

  truncateBranchAfterNode(
    threadId: string,
    branchId: string,
    keepThroughNodeId: string,
  ): { removedCount: number; nodes: SessionNode[] } {
    const anchorRow = this.database
      .query("SELECT rowid AS row_id FROM nodes WHERE id = ? AND thread_id = ? AND branch_id = ?")
      .get(keepThroughNodeId, threadId, branchId) as { row_id: number } | null;
    if (!anchorRow) {
      throw new Error(`Node '${keepThroughNodeId}' not found in branch '${branchId}' of thread '${threadId}'`);
    }
    const toDeleteRows = this.database
      .query("SELECT id FROM nodes WHERE thread_id = ? AND branch_id = ? AND rowid > ? ORDER BY rowid ASC")
      .all(threadId, branchId, anchorRow.row_id) as Array<{ id: string }>;

    const transaction = this.database.transaction(() => {
      for (const row of toDeleteRows) {
        this.database.query("DELETE FROM nodes_fts WHERE node_id = ?").run(row.id);
        this.database
          .query("DELETE FROM turn_checkpoints WHERE thread_id = ? AND branch_id = ? AND user_node_id = ?")
          .run(threadId, branchId, row.id);
        this.database.query("DELETE FROM nodes WHERE id = ?").run(row.id);
      }
      this.database
        .query("DELETE FROM turn_checkpoints WHERE thread_id = ? AND branch_id = ? AND state = 'undone'")
        .run(threadId, branchId);
      this.database.query("UPDATE branches SET head_node_id = ? WHERE id = ? AND thread_id = ?").run(keepThroughNodeId, branchId, threadId);
      this.database.query("UPDATE threads SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), threadId);
    });
    transaction();

    return { removedCount: toDeleteRows.length, nodes: this.getBranchNodes(threadId, branchId) };
  }

  updateUserNodeText(
    threadId: string,
    branchId: string,
    nodeId: string,
    text: string,
  ): SessionNode | null {
    const row = this.database
      .query(
        "SELECT * FROM nodes WHERE id = ? AND thread_id = ? AND branch_id = ? AND kind = 'user_message'",
      )
      .get(nodeId, threadId, branchId) as StoredNodeRow | null;
    if (!row) {
      return null;
    }
    const existing = mapNodeRow(row);
    const nextPayload: Record<string, unknown> = { ...existing.payload, text };
    const encoded = encodePayload(nextPayload);
    const nextSearchText = Boolean(nextPayload["hidden"]) ? "" : deriveSearchText("user_message", nextPayload);
    const transaction = this.database.transaction(() => {
      this.database
        .query(
          "UPDATE nodes SET payload_codec = ?, payload_data = ?, search_text = ? WHERE id = ? AND thread_id = ? AND branch_id = ?",
        )
        .run(encoded.codec, encoded.bytes, nextSearchText, nodeId, threadId, branchId);
      this.database.query("DELETE FROM nodes_fts WHERE node_id = ?").run(nodeId);
      if (nextSearchText.trim().length > 0) {
        this.database
          .query("INSERT INTO nodes_fts (node_id, thread_id, branch_id, search_text) VALUES (?, ?, ?, ?)")
          .run(nodeId, threadId, branchId, nextSearchText);
      }
      this.database.query("UPDATE threads SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), threadId);
    });
    transaction();
    return { ...existing, payload: nextPayload, searchText: nextSearchText };
  }

  reconcileInterruptedTurns(
    reason: "daemon_restarted" | "user_stopped" | "redirect" = "daemon_restarted",
    onlyThreadId?: string,
  ): number {
    const branchRows = onlyThreadId
      ? (this.database
          .query("SELECT id, thread_id, head_node_id FROM branches WHERE thread_id = ? AND head_node_id IS NOT NULL")
          .all(onlyThreadId) as Array<{ id: string; thread_id: string; head_node_id: string }>)
      : (this.database
          .query("SELECT id, thread_id, head_node_id FROM branches WHERE head_node_id IS NOT NULL")
          .all() as Array<{ id: string; thread_id: string; head_node_id: string }>);

    const summaryText = INTERRUPT_SUMMARY[reason];
    const toolErrorText = INTERRUPT_TOOL_ERROR[reason];
    let reconciledCount = 0;

    for (const branch of branchRows) {
      const path = this.getBranchPath(branch.head_node_id);
      const lastUserIndex = path.findLastIndex((node) => node.kind === "user_message");
      if (lastUserIndex < 0) {
        continue;
      }
      const tail = path.slice(lastUserIndex + 1);
      const alreadySettled = tail.some(
        (node) =>
          node.kind === "assistant_message" ||
          (node.kind === "system_note" && node.payload["subtype"] === "turn_interrupted"),
      );
      if (alreadySettled) {
        continue;
      }
      const completedCallIds = new Set(
        tail
          .filter((node) => node.kind === "tool_result")
          .map((node) => String(node.payload["callId"] ?? ""))
          .filter(Boolean),
      );
      const seenCallIds = new Set<string>();
      const danglingCalls = tail.filter((node) => {
        if (node.kind !== "tool_call") {
          return false;
        }
        const callId = String(node.payload["callId"] ?? node.id);
        if (!callId || completedCallIds.has(callId) || seenCallIds.has(callId)) {
          return false;
        }
        seenCallIds.add(callId);
        return true;
      });
      for (const dangling of danglingCalls) {
        const callId = String(dangling.payload["callId"] ?? dangling.id);
        const toolName = String(dangling.payload["toolName"] ?? "tool");
        this.appendNode({
          threadId: branch.thread_id,
          branchId: branch.id,
          kind: "tool_result",
          profileId: dangling.profileId,
          model: dangling.model,
          searchText: toolErrorText,
          payload: { callId, toolName, status: "error", isError: true, summary: toolErrorText, output: "", synthetic: true },
        });
      }
      if (reason !== "redirect") {
        this.appendNode({
          threadId: branch.thread_id,
          branchId: branch.id,
          kind: "system_note",
          profileId: null,
          model: null,
          searchText: summaryText,
          payload: { subtype: "turn_interrupted", reason, message: summaryText, repairedToolCalls: danglingCalls.length },
        });
      }
      reconciledCount += 1;
    }

    return reconciledCount;
  }
}
