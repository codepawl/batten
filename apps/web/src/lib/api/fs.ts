import type {
  ContextBudgetReport,
  ExecutionMode,
  ProjectConfig,
  ProjectInspection,
  ProjectListEntry,
  ReasoningEffort,
  WorkspaceEntry,
  WorkspaceFileView,
} from "../types";
import { requestJson } from "./client";

export interface ProjectHooksStatusResponse {
  projectPath: string;
  projectExists: boolean;
  projectHash: string | null;
  projectTrusted: boolean;
  projectHooks: Array<{ name: string; event: string; command: string[]; matcher?: string; timeoutMs?: number }>;
  globalHooks: Array<{ name: string; event: string; command: string[]; matcher?: string; timeoutMs?: number }>;
}

export function fetchProjectHooks(cwd: string): Promise<ProjectHooksStatusResponse> {
  return requestJson<ProjectHooksStatusResponse>(
    `/api/projects/hooks?cwd=${encodeURIComponent(cwd)}`,
  );
}

export function setProjectHooksTrustApi(
  cwd: string,
  trusted: boolean,
): Promise<ProjectHooksStatusResponse> {
  return requestJson<ProjectHooksStatusResponse>("/api/projects/hooks/trust", {
    method: "POST",
    body: JSON.stringify({ cwd, trusted }),
  });
}

export function searchFiles(threadId: string, query: string): Promise<{ files: string[] }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/files?q=${encodeURIComponent(query)}`);
}

export function execTerminalCommand(
  threadId: string,
  command: string,
): Promise<{ ok: boolean; execId: string }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/terminal/exec`, {
    method: "POST",
    body: JSON.stringify({ command }),
  });
}

export function killTerminalCommand(threadId: string, execId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/terminal/kill`, {
    method: "POST",
    body: JSON.stringify({ execId }),
  });
}

export function openExternal(
  threadId: string,
  target: "folder" | "terminal",
): Promise<{ ok: boolean; directory: string }> {
  return requestJson(`/api/threads/${encodeURIComponent(threadId)}/open-external`, {
    method: "POST",
    body: JSON.stringify({ target }),
  });
}

export function pickFolder(
  initialDirectory?: string,
): Promise<{ cancelled: boolean; path: string | null }> {
  return requestJson("/api/fs/pick-folder", {
    method: "POST",
    body: initialDirectory ? JSON.stringify({ initialDirectory }) : undefined,
  });
}

export function fetchProjects(): Promise<{ projects: ProjectListEntry[] }> {
  return requestJson<{ projects: ProjectListEntry[] }>("/api/projects");
}

export function inspectProject(directory: string): Promise<ProjectInspection> {
  return requestJson<ProjectInspection>(
    `/api/fs/inspect-project?directory=${encodeURIComponent(directory)}`,
  );
}

export function fetchWorkspaceEntries(
  directory: string,
  query: string,
): Promise<{ entries: WorkspaceEntry[] }> {
  const params = new URLSearchParams({ directory });
  if (query.trim()) {
    params.set("q", query.trim());
  }
  return requestJson<{ entries: WorkspaceEntry[] }>(`/api/fs/entries?${params.toString()}`);
}

export function stageAttachment(input: {
  name: string;
  mimeType: string;
  dataBase64: string;
}): Promise<{ path: string; name: string; mimeType: string; sizeBytes: number }> {
  return requestJson("/api/fs/stage-attachment", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function openFolder(
  directory: string,
): Promise<{ ok: boolean; directory: string }> {
  return requestJson("/api/fs/open-folder", {
    method: "POST",
    body: JSON.stringify({ directory }),
  });
}

export function fetchProjectConfig(directory: string): Promise<{ config: ProjectConfig }> {
  return requestJson(`/api/projects/config?directory=${encodeURIComponent(directory)}`);
}

export function updateProjectConfig(patch: {
  directory: string;
  displayName?: string | null;
  additionalDirectories?: string[];
  instructions?: string;
  readRepoAgentsMd?: boolean;
  defaultModel?: string | null;
  defaultEffort?: ReasoningEffort | null;
  defaultMode?: ExecutionMode | null;
}): Promise<{ config: ProjectConfig }> {
  return requestJson("/api/projects/config", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function fetchContextBudget(directory?: string): Promise<{ report: ContextBudgetReport }> {
  const query = directory && directory.trim().length > 0
    ? `?directory=${encodeURIComponent(directory.trim())}`
    : "";
  return requestJson(`/api/context/budget${query}`);
}

export function fetchWorkspaceFile(
  threadId: string,
  relativePath: string,
): Promise<WorkspaceFileView> {
  return requestJson(
    `/api/threads/${encodeURIComponent(threadId)}/file?path=${encodeURIComponent(relativePath)}`,
  );
}

export function readLocalFile(
  filePath: string,
  threadId?: string | null,
): Promise<WorkspaceFileView> {
  const params = new URLSearchParams({ path: filePath });
  if (threadId && threadId.trim()) {
    params.set("threadId", threadId.trim());
  }
  return requestJson(`/api/fs/read-file?${params.toString()}`);
}

export function writeLocalFile(input: {
  path: string;
  content: string;
  threadId?: string | null;
  expectedMtimeMs?: number;
  force?: boolean;
}): Promise<WorkspaceFileView> {
  return requestJson("/api/fs/write-file", {
    method: "POST",
    body: JSON.stringify({
      path: input.path,
      content: input.content,
      ...(input.threadId && input.threadId.trim() ? { threadId: input.threadId.trim() } : {}),
      ...(typeof input.expectedMtimeMs === "number" ? { expectedMtimeMs: input.expectedMtimeMs } : {}),
      ...(input.force ? { force: true } : {}),
    }),
  });
}

export function revealOrOpenFile(
  filePath: string,
  action: "reveal" | "open",
  threadId?: string | null,
): Promise<{ ok: boolean; path: string; action: "reveal" | "open" }> {
  return requestJson("/api/fs/reveal-file", {
    method: "POST",
    body: JSON.stringify({
      path: filePath,
      action,
      ...(threadId && threadId.trim() ? { threadId: threadId.trim() } : {}),
    }),
  });
}

export function buildRawFileUrl(
  filePath: string,
  threadId?: string | null,
): string {
  const params = new URLSearchParams({ path: filePath });
  if (threadId && threadId.trim()) {
    params.set("threadId", threadId.trim());
  }
  return `/api/fs/raw-file?${params.toString()}`;
}
