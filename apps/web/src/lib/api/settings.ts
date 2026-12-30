import type {
  ActivitySnapshot,
  AppSettings,
  ApprovalDecisionAction,
  ApprovalRequest,
  BackgroundTaskRecord,
  EnvironmentReport,
  JudgeStatusReport,
  JudgeTestResult,
  PermissionRulesReport,
  ScheduleRecord,
} from "../types";
import { requestJson } from "./client";

export function fetchSettings(): Promise<{ settings: AppSettings }> {
  return requestJson<{ settings: AppSettings }>("/api/settings");
}

export function patchSettings(patch: Partial<AppSettings>): Promise<{ settings: AppSettings }> {
  return requestJson<{ settings: AppSettings }>("/api/settings", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function fetchApprovals(): Promise<{ approvals: ApprovalRequest[] }> {
  return requestJson("/api/approvals");
}

export function resolveApproval(
  approvalId: string,
  action: ApprovalDecisionAction,
  note?: string,
): Promise<{ ok: boolean }> {
  return requestJson(`/api/approvals/${encodeURIComponent(approvalId)}/resolve`, {
    method: "POST",
    body: JSON.stringify({ action, note }),
  });
}

export function fetchPermissionRules(): Promise<PermissionRulesReport> {
  return requestJson("/api/permissions/rules");
}

export function revokeAlwaysAllowRule(key?: string): Promise<{
  ok: boolean;
  alwaysAllowRules: PermissionRulesReport["alwaysAllowRules"];
}> {
  return requestJson("/api/permissions/always-allow", {
    method: "DELETE",
    body: JSON.stringify(key ? { key } : {}),
  });
}

export function addAlwaysAllowRule(key: string): Promise<{
  ok: boolean;
  key: string;
  alwaysAllowRules: PermissionRulesReport["alwaysAllowRules"];
}> {
  return requestJson("/api/permissions/always-allow", {
    method: "POST",
    body: JSON.stringify({ key }),
  });
}

export function updateAlwaysAllowRule(
  oldKey: string,
  newKey: string,
): Promise<{
  ok: boolean;
  key: string;
  alwaysAllowRules: PermissionRulesReport["alwaysAllowRules"];
}> {
  return requestJson("/api/permissions/always-allow", {
    method: "PATCH",
    body: JSON.stringify({ oldKey, newKey }),
  });
}

export function fetchEnvironments(): Promise<EnvironmentReport> {
  return requestJson("/api/environments");
}

export function fetchSafetyJudgeStatus(): Promise<JudgeStatusReport> {
  return requestJson("/api/permissions/judge");
}

export function downloadSafetyJudgeModel(modelId: string): Promise<JudgeStatusReport> {
  return requestJson("/api/permissions/judge/download", {
    method: "POST",
    body: JSON.stringify({ modelId }),
  });
}

export function cancelSafetyJudgeDownload(modelId: string): Promise<{
  ok: boolean;
  cancelled: boolean;
  status: JudgeStatusReport;
}> {
  return requestJson("/api/permissions/judge/cancel", {
    method: "POST",
    body: JSON.stringify({ modelId }),
  });
}

export function deleteSafetyJudgeModel(modelId: string): Promise<{
  ok: boolean;
  deleted: boolean;
  status: JudgeStatusReport;
  settings: AppSettings;
}> {
  return requestJson(`/api/permissions/judge/${encodeURIComponent(modelId)}`, {
    method: "DELETE",
  });
}

export function testSafetyJudge(command?: string): Promise<JudgeTestResult> {
  return requestJson("/api/permissions/judge/test", {
    method: "POST",
    body: JSON.stringify(command ? { command } : {}),
  });
}

export function clearSafetyJudgeCache(): Promise<{
  ok: boolean;
  cleared: number;
  status: JudgeStatusReport;
}> {
  return requestJson("/api/permissions/judge/cache", {
    method: "DELETE",
  });
}

export function fetchBackgroundTasks(): Promise<{
  tasks: BackgroundTaskRecord[];
  maxConcurrent?: number;
}> {
  return requestJson("/api/background-tasks");
}

export function fetchBackgroundTaskLogs(
  taskId: string,
  lines = 30,
): Promise<{ taskId: string; lines: string[] }> {
  return requestJson(
    `/api/background-tasks/${encodeURIComponent(taskId)}/logs?lines=${encodeURIComponent(String(lines))}`,
  );
}

export function killBackgroundTask(taskId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/background-tasks/${encodeURIComponent(taskId)}/kill`, {
    method: "POST",
  });
}

export function sendBackgroundTaskInputApi(
  taskId: string,
  input: string,
): Promise<{ ok: boolean; error?: string }> {
  return requestJson(`/api/background-tasks/${encodeURIComponent(taskId)}/input`, {
    method: "POST",
    body: JSON.stringify({ input }),
  });
}

export function createScheduleApi(input: {
  threadId: string;
  branchId?: string;
  durationSeconds?: number;
  cronExpression?: string;
  prompt: string;
  executionMode?: "in_thread" | "isolated";
  profileId?: string | null;
  model?: string | null;
  expiresInHours?: number | null;
}): Promise<{ schedule: ScheduleRecord }> {
  return requestJson<{ schedule: ScheduleRecord }>("/api/schedules", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function fetchActivity(): Promise<ActivitySnapshot> {
  return requestJson<ActivitySnapshot>("/api/activity");
}

export function cancelScheduleApi(scheduleId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/schedules/${encodeURIComponent(scheduleId)}`, {
    method: "DELETE",
  });
}

export function pauseScheduleApi(scheduleId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/schedules/${encodeURIComponent(scheduleId)}/pause`, {
    method: "POST",
  });
}

export function resumeScheduleApi(scheduleId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/schedules/${encodeURIComponent(scheduleId)}/resume`, {
    method: "POST",
  });
}
