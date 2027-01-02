import type {
  AuditFindingRecord,
  AuditFindingStatus,
  AuditLens,
  AuditPriority,
  AuditRunRecord,
  SwarmPreset,
  SwarmRunRecord,
} from "../types";
import { requestJson } from "./client";

export interface StartAuditRunRequest {
  threadId?: string;
  workingDirectory?: string;
  profileId?: string;
  model?: string;
  lenses?: AuditLens[];
  hotspotLoc?: number;
  minShardFiles?: number;
  maxShardFiles?: number;
  maxShardLoc?: number;
  staticOnly?: boolean;
  architect?: boolean;
  workerTimeoutMs?: number;
  maxConcurrency?: number;
}

export interface AuditRemediationRequest {
  findingIds?: string[];
  threadId?: string;
  preset?: SwarmPreset;
  maxParallelWorkers?: number;
  plannerProviderId?: string;
  plannerModel?: string;
  workerProviderId?: string;
  workerModel?: string;
  verifierProviderId?: string;
  verifierModel?: string;
}

export function fetchAuditRuns(params?: {
  threadId?: string;
  workingDirectory?: string;
  scope?: "exact" | "project";
  limit?: number;
}): Promise<{ runs: AuditRunRecord[] }> {
  const search = new URLSearchParams();
  if (params?.threadId) {
    search.set("threadId", params.threadId);
  }
  if (params?.workingDirectory) {
    search.set("workingDirectory", params.workingDirectory);
  }
  if (params?.scope) {
    search.set("scope", params.scope);
  }
  if (typeof params?.limit === "number") {
    search.set("limit", String(params.limit));
  }
  const query = search.toString();
  return requestJson(`/api/audit${query ? `?${query}` : ""}`);
}

export function startAuditRunApi(
  input: StartAuditRunRequest,
): Promise<{ ok: boolean; run: AuditRunRecord }> {
  return requestJson("/api/audit", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function fetchAuditRunDetail(
  runId: string,
): Promise<{ run: AuditRunRecord; findings: AuditFindingRecord[] }> {
  return requestJson(`/api/audit/${encodeURIComponent(runId)}`);
}

export function cancelAuditRunApi(
  runId: string,
): Promise<{ ok: boolean; cancelled: boolean }> {
  return requestJson(`/api/audit/${encodeURIComponent(runId)}/cancel`, {
    method: "POST",
  });
}

export function fetchAuditFindingsApi(
  runId: string,
  filters?: {
    status?: AuditFindingStatus[];
    priority?: AuditPriority[];
    lens?: AuditLens[];
    selected?: boolean;
  },
): Promise<{ findings: AuditFindingRecord[] }> {
  const search = new URLSearchParams();
  if (filters?.status && filters.status.length > 0) {
    search.set("status", filters.status.join(","));
  }
  if (filters?.priority && filters.priority.length > 0) {
    search.set("priority", filters.priority.join(","));
  }
  if (filters?.lens && filters.lens.length > 0) {
    search.set("lens", filters.lens.join(","));
  }
  if (typeof filters?.selected === "boolean") {
    search.set("selected", String(filters.selected));
  }
  const query = search.toString();
  return requestJson(
    `/api/audit/${encodeURIComponent(runId)}/findings${query ? `?${query}` : ""}`,
  );
}

export function patchAuditFindingApi(
  runId: string,
  findingId: string,
  patch: {
    selected?: boolean;
    status?: AuditFindingStatus;
    priority?: AuditPriority;
    reopenedReason?: string | null;
  },
): Promise<{ ok: boolean; finding: AuditFindingRecord }> {
  return requestJson(
    `/api/audit/${encodeURIComponent(runId)}/findings/${encodeURIComponent(findingId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
}

export function bulkSelectAuditFindingsApi(
  runId: string,
  findingIds: string[],
  selected: boolean,
): Promise<{ ok: boolean; findings: AuditFindingRecord[] }> {
  return requestJson(`/api/audit/${encodeURIComponent(runId)}/findings/bulk`, {
    method: "POST",
    body: JSON.stringify({ findingIds, selected }),
  });
}

export function handoffAuditToSwarmApi(
  runId: string,
  input?: AuditRemediationRequest,
): Promise<{
  ok: boolean;
  swarm: SwarmRunRecord;
  findings: AuditFindingRecord[];
  threadId: string;
}> {
  return requestJson(`/api/audit/${encodeURIComponent(runId)}/handoff-swarm`, {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export function remediateAuditWavesApi(
  runId: string,
  input?: AuditRemediationRequest,
): Promise<{
  ok: boolean;
  run: AuditRunRecord;
  threadId: string;
}> {
  return requestJson(`/api/audit/${encodeURIComponent(runId)}/remediate`, {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}
