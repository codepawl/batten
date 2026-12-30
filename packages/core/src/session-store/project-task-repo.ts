import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import type {
  ExecutionMode,
  ProjectConfig,
  ReasoningEffort,
  ThreadTask,
  ThreadTaskStatus,
} from "@batten/protocol";
import { mapProjectConfigRow, mapThreadTaskRow } from "./codec";
import type { StoredProjectConfigRow, StoredThreadTaskRow } from "./types";

export class ProjectTaskRepo {
  constructor(private readonly database: Database) {}

  getProjectConfig(projectKey: string): ProjectConfig | null {
    const row = this.database
      .query(
        `SELECT project_key, display_name, additional_directories_json, instructions, read_repo_agents_md, default_model, default_effort, default_mode, updated_at
         FROM project_configs
         WHERE project_key = ?`,
      )
      .get(projectKey) as StoredProjectConfigRow | null;
    return row ? mapProjectConfigRow(row) : null;
  }

  upsertProjectConfig(
    projectKey: string,
    patch: {
      displayName?: string | null;
      additionalDirectories?: string[];
      instructions?: string;
      readRepoAgentsMd?: boolean;
      defaultModel?: string | null;
      defaultEffort?: ReasoningEffort | null;
      defaultMode?: ExecutionMode | null;
    },
  ): ProjectConfig {
    const existing = this.getProjectConfig(projectKey);
    const updatedAt = new Date().toISOString();
    const nextDisplayName =
      patch.displayName !== undefined
        ? patch.displayName?.trim() || null
        : (existing?.displayName ?? null);
    const nextAdditionalDirectories =
      patch.additionalDirectories !== undefined
        ? Array.from(
            new Set(
              patch.additionalDirectories
                .map((directory) => directory.trim())
                .filter((directory) => directory.length > 0),
            ),
          )
        : (existing?.additionalDirectories ?? []);
    const next: ProjectConfig = {
      projectKey,
      displayName: nextDisplayName,
      additionalDirectories: nextAdditionalDirectories,
      instructions: patch.instructions ?? existing?.instructions ?? "",
      readRepoAgentsMd: patch.readRepoAgentsMd ?? existing?.readRepoAgentsMd ?? false,
      defaultModel:
        patch.defaultModel !== undefined ? patch.defaultModel : (existing?.defaultModel ?? null),
      defaultEffort:
        patch.defaultEffort !== undefined ? patch.defaultEffort : (existing?.defaultEffort ?? null),
      defaultMode:
        patch.defaultMode !== undefined ? patch.defaultMode : (existing?.defaultMode ?? null),
      updatedAt,
    };
    this.database
      .query(
        `INSERT INTO project_configs (project_key, display_name, additional_directories_json, instructions, read_repo_agents_md, default_model, default_effort, default_mode, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_key) DO UPDATE SET
           display_name = excluded.display_name,
           additional_directories_json = excluded.additional_directories_json,
           instructions = excluded.instructions,
           read_repo_agents_md = excluded.read_repo_agents_md,
           default_model = excluded.default_model,
           default_effort = excluded.default_effort,
           default_mode = excluded.default_mode,
           updated_at = excluded.updated_at`,
      )
      .run(
        next.projectKey,
        next.displayName,
        JSON.stringify(next.additionalDirectories),
        next.instructions,
        next.readRepoAgentsMd ? 1 : 0,
        next.defaultModel,
        next.defaultEffort,
        next.defaultMode,
        next.updatedAt,
      );
    return next;
  }

  listProjectConfigs(): ProjectConfig[] {
    const rows = this.database
      .query(
        `SELECT project_key, display_name, additional_directories_json, instructions, read_repo_agents_md, default_model, default_effort, default_mode, updated_at
         FROM project_configs
         ORDER BY updated_at DESC`,
      )
      .all() as StoredProjectConfigRow[];
    return rows.map(mapProjectConfigRow);
  }

  listThreadTasks(threadId: string): ThreadTask[] {
    const rows = this.database
      .query(
        `SELECT id, thread_id, title, status, verify_command, last_evidence, created_at, updated_at
         FROM thread_tasks
         WHERE thread_id = ?
         ORDER BY created_at ASC`,
      )
      .all(threadId) as StoredThreadTaskRow[];
    return rows.map(mapThreadTaskRow);
  }

  createThreadTask(input: {
    threadId: string;
    title: string;
    verifyCommand?: string | null;
  }): ThreadTask {
    const trimmedTitle = input.title.trim();
    if (trimmedTitle.length === 0) {
      throw new Error("Task title is required");
    }
    const id = `task-${randomUUID()}`;
    const now = new Date().toISOString();
    const verifyCommand =
      input.verifyCommand && input.verifyCommand.trim().length > 0
        ? input.verifyCommand.trim()
        : null;
    this.database
      .query(
        `INSERT INTO thread_tasks (id, thread_id, title, status, verify_command, last_evidence, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, NULL, ?, ?)`,
      )
      .run(id, input.threadId, trimmedTitle, verifyCommand, now, now);
    return {
      id,
      threadId: input.threadId,
      title: trimmedTitle,
      status: "pending",
      verifyCommand,
      lastEvidence: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  updateThreadTask(
    threadId: string,
    taskId: string,
    patch: {
      title?: string;
      status?: ThreadTaskStatus;
      verifyCommand?: string | null;
      lastEvidence?: string | null;
    },
  ): ThreadTask | null {
    const existing = this.listThreadTasks(threadId).find((task) => task.id === taskId);
    if (!existing) {
      return null;
    }
    const nextEvidence =
      patch.lastEvidence !== undefined
        ? (patch.lastEvidence && patch.lastEvidence.trim().length > 0
          ? patch.lastEvidence.trim()
          : null)
        : existing.lastEvidence;
    const nextStatus = patch.status ?? existing.status;
    if (nextStatus === "passed" && (!nextEvidence || nextEvidence.length === 0)) {
      throw new Error("Marking a task as passed requires non-empty verification evidence");
    }
    const nextTitle =
      patch.title !== undefined && patch.title.trim().length > 0
        ? patch.title.trim()
        : existing.title;
    const nextVerifyCommand =
      patch.verifyCommand !== undefined
        ? (patch.verifyCommand && patch.verifyCommand.trim().length > 0
          ? patch.verifyCommand.trim()
          : null)
        : existing.verifyCommand;
    const updatedAt = new Date().toISOString();
    this.database
      .query(
        `UPDATE thread_tasks
         SET title = ?, status = ?, verify_command = ?, last_evidence = ?, updated_at = ?
         WHERE id = ? AND thread_id = ?`,
      )
      .run(nextTitle, nextStatus, nextVerifyCommand, nextEvidence, updatedAt, taskId, threadId);
    return {
      id: existing.id,
      threadId: existing.threadId,
      title: nextTitle,
      status: nextStatus,
      verifyCommand: nextVerifyCommand,
      lastEvidence: nextEvidence,
      createdAt: existing.createdAt,
      updatedAt,
    };
  }

  deleteThreadTask(threadId: string, taskId: string): boolean {
    const result = this.database
      .query("DELETE FROM thread_tasks WHERE id = ? AND thread_id = ?")
      .run(taskId, threadId);
    return result.changes > 0;
  }

  replaceThreadTasks(
    threadId: string,
    items: Array<{
      title: string;
      status: ThreadTaskStatus;
      evidence?: string | null;
    }>,
  ): ThreadTask[] {
    const cleaned = items
      .map((item) => ({
        title: item.title.trim(),
        status: item.status,
        evidence: item.evidence && item.evidence.trim().length > 0 ? item.evidence.trim() : null,
      }))
      .filter((item) => item.title.length > 0)
      .slice(0, 12);
    const baseMs = Date.now();
    const persisted: ThreadTask[] = [];
    const transaction = this.database.transaction(() => {
      this.database.query("DELETE FROM thread_tasks WHERE thread_id = ?").run(threadId);
      const insertStatement = this.database.query(
        `INSERT INTO thread_tasks (id, thread_id, title, status, verify_command, last_evidence, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
      );
      cleaned.forEach((item, index) => {
        const id = `task-${randomUUID()}`;
        const timestamp = new Date(baseMs + index).toISOString();
        const storedEvidence =
          item.status === "passed" && !item.evidence ? "Completed" : item.evidence;
        insertStatement.run(id, threadId, item.title, item.status, storedEvidence, timestamp, timestamp);
        persisted.push({
          id,
          threadId,
          title: item.title,
          status: item.status,
          verifyCommand: null,
          lastEvidence: storedEvidence,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
      });
    });
    transaction();
    return persisted;
  }
}
