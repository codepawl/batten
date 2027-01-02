import { parseAuditSlashCommand } from "../lib/audit-ui";
import {
  parseGoalSlashCommand,
  parseLoopSlashCommand,
  parseSwarmSlashCommand,
} from "../lib/slash-parsers";
import type { AuditLens, AuditRunRecord, InspectorTab, SettingsTab, SwarmPreset } from "../lib/types";
import type { BattenState, ShowToastFn, StoreSetState } from "./types";

export interface SlashCommandsDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  openNewThread: (directory?: string) => void;
  openSettings: (tab?: SettingsTab) => void;
  openInspectorTab: (tabKind: Exclude<InspectorTab, "file" | "new-tab">) => void;
  openSchedulePanel: () => void;
  handleTimeTravelUndo: (threadId: string, targetUserNodeId?: string) => Promise<void>;
  handleTimeTravelRedo: (threadId: string) => Promise<void>;
  handleCompactThread: (threadId: string) => Promise<void>;
  createThreadSchedule: (input: {
    threadId: string;
    branchId?: string;
    durationSeconds?: number;
    cronExpression?: string;
    prompt: string;
    executionMode?: "in_thread" | "isolated";
    profileId?: string | null;
    model?: string | null;
    expiresInHours?: number | null;
  }) => Promise<boolean>;
  startSwarm: (
    threadId: string,
    goalText: string,
    options?: {
      preset?: SwarmPreset;
      maxParallelWorkers?: number;
      plannerProviderId?: string;
      plannerModel?: string;
      workerProviderId?: string;
      workerModel?: string;
      verifierProviderId?: string;
      verifierModel?: string;
    },
  ) => Promise<void>;
  startGoal: (
    threadId: string,
    goalText: string,
    options?: {
      maxRounds?: number;
      maxBudgetUsd?: number;
      maxDurationMinutes?: number;
      replayFork?: boolean;
    },
  ) => Promise<void>;
  triggerVerify: (threadId: string) => Promise<void>;
  triggerCritic: (threadId: string) => Promise<void>;
  startAudit: (options?: {
    lenses?: AuditLens[];
    hotspotLoc?: number;
    staticOnly?: boolean;
    architect?: boolean;
  }) => Promise<AuditRunRecord | null>;
  handleQuickFork: (input: {
    threadId: string;
    fromNodeId?: string;
    workspaceMode?: "current" | "auto-worktree";
    label?: string;
  }) => Promise<void>;
}

export function createSlashCommandHandler(deps: SlashCommandsDeps) {
  const {
    state,
    setState,
    showToast,
    openNewThread,
    openSettings,
    openInspectorTab,
    openSchedulePanel,
    handleTimeTravelUndo,
    handleTimeTravelRedo,
    handleCompactThread,
    createThreadSchedule,
    startSwarm,
    startGoal,
    triggerVerify,
    triggerCritic,
    startAudit,
    handleQuickFork,
  } = deps;

  return async (rawDraftText: string): Promise<boolean> => {
    if (rawDraftText === "/new") {
      setState("composerDraft", "");
      openNewThread();
      return true;
    }
    if (rawDraftText === "/settings") {
      setState("composerDraft", "");
      openSettings("general");
      return true;
    }
    if (rawDraftText === "/tasks") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        openInspectorTab("tasks");
      }
      return true;
    }
    if (rawDraftText === "/undo") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        await handleTimeTravelUndo(state.activeThreadId);
      }
      return true;
    }
    if (rawDraftText === "/redo") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        await handleTimeTravelRedo(state.activeThreadId);
      }
      return true;
    }
    if (rawDraftText === "/compact") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        await handleCompactThread(state.activeThreadId);
      }
      return true;
    }
    if (rawDraftText === "/schedule") {
      setState("composerDraft", "");
      openSchedulePanel();
      return true;
    }
    if (rawDraftText.startsWith("/loop ") || rawDraftText === "/loop") {
      const parsedLoop = parseLoopSlashCommand(rawDraftText);
      if (!parsedLoop.ok) {
        showToast(parsedLoop.error);
        return true;
      }
      if (!state.activeThreadId) {
        showToast("Open or create a thread first to run /loop");
        return true;
      }
      setState("composerDraft", "");
      await createThreadSchedule({
        threadId: state.activeThreadId,
        branchId: state.activeBranchId ?? "main",
        cronExpression: parsedLoop.cronExpression,
        prompt: parsedLoop.prompt,
        executionMode: parsedLoop.executionMode,
        expiresInHours: parsedLoop.expiresInHours,
      });
      openSchedulePanel();
      return true;
    }
    if (rawDraftText.startsWith("/swarm ") || rawDraftText === "/swarm") {
      const parsedSwarm = parseSwarmSlashCommand(rawDraftText);
      if (!parsedSwarm.ok) {
        showToast(parsedSwarm.error);
        return true;
      }
      setState("composerDraft", "");
      if (state.activeThreadId) {
        await startSwarm(state.activeThreadId, parsedSwarm.goal, {
          preset: parsedSwarm.preset,
          maxParallelWorkers: parsedSwarm.maxParallelWorkers,
          plannerProviderId: parsedSwarm.plannerProviderId,
          plannerModel: parsedSwarm.plannerModel,
          workerProviderId: parsedSwarm.workerProviderId,
          workerModel: parsedSwarm.workerModel,
          verifierProviderId: parsedSwarm.verifierProviderId,
          verifierModel: parsedSwarm.verifierModel,
        });
      } else {
        showToast("Open or create a thread first to run /swarm");
      }
      return true;
    }
    if (rawDraftText.startsWith("/goal ") || rawDraftText === "/goal") {
      const parsedGoal = parseGoalSlashCommand(rawDraftText);
      if (!parsedGoal.ok) {
        showToast(parsedGoal.error);
        return true;
      }
      setState("composerDraft", "");
      if (state.activeThreadId) {
        openInspectorTab("tasks");
        await startGoal(state.activeThreadId, parsedGoal.goal, {
          replayFork: parsedGoal.replayFork,
          maxRounds: parsedGoal.maxRounds,
          maxBudgetUsd: parsedGoal.maxBudgetUsd,
          maxDurationMinutes: parsedGoal.maxDurationMinutes,
        });
      } else {
        showToast("Open or create a thread first to run /goal");
      }
      return true;
    }
    if (rawDraftText === "/checks") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        openInspectorTab("diff");
        await triggerVerify(state.activeThreadId);
      }
      return true;
    }
    if (rawDraftText === "/review") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        openInspectorTab("diff");
        await triggerCritic(state.activeThreadId);
      }
      return true;
    }
    if (rawDraftText === "/audit" || rawDraftText.startsWith("/audit ")) {
      const parsedAudit = parseAuditSlashCommand(rawDraftText);
      if (!parsedAudit.ok) {
        showToast(parsedAudit.error);
        return true;
      }
      setState("composerDraft", "");
      if (state.activeThreadId) {
        openInspectorTab("audit");
        await startAudit({
          staticOnly: parsedAudit.staticOnly,
          architect: parsedAudit.architect,
          lenses: parsedAudit.lenses,
          hotspotLoc: parsedAudit.hotspotLoc,
        });
      } else {
        showToast("Open or create a thread first to run /audit");
      }
      return true;
    }
    if (rawDraftText === "/fork") {
      setState("composerDraft", "");
      if (state.activeThreadId) {
        void handleQuickFork({
          threadId: state.activeThreadId,
          workspaceMode: "current",
        });
      }
      return true;
    }
    return false;
  };
}
