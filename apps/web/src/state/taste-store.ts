import { createRoot } from "solid-js";
import { createStore } from "solid-js/store";
import {
  exportTasteBrief,
  fetchTasteStatus,
  requestTasteNextPair,
  scoreTasteRender,
  submitTasteChoice,
} from "../lib/api";
import type {
  TasteBriefResponse,
  TasteDials,
  TastePairResponse,
  TasteScoreResponse,
  TasteScoringMode,
  TasteStatusResponse,
} from "../lib/types";

export const TASTE_SESSION_STORAGE_KEY = "batten-taste-session-v1";
const TASTE_DIALS_STORAGE_KEY = "batten-taste-dials-v2";

export const DEFAULT_TASTE_DIALS: TasteDials = {
  density: 0.0,
  warmth: 0.0,
  maya_kappa: 0.45,
  anti_slop_eta: 0.8,
};

export interface TasteWorkspaceSession {
  scoringMode: TasteScoringMode;
  currentPair: TastePairResponse | null;
  pairLoading: boolean;
  choiceSubmitting: boolean;
  choiceNote: string;
  picksCount: number;
  confidence: number | null;
  brief: TasteBriefResponse | null;
  briefLoading: boolean;
  scoreTarget: string;
  scoreResult: TasteScoreResponse | null;
  scoreLoading: boolean;
  actionError: string | null;
}

export function createEmptyWorkspaceSession(): TasteWorkspaceSession {
  return {
    scoringMode: "fast",
    currentPair: null,
    pairLoading: false,
    choiceSubmitting: false,
    choiceNote: "",
    picksCount: 0,
    confidence: null,
    brief: null,
    briefLoading: false,
    scoreTarget: "http://127.0.0.1:4710",
    scoreResult: null,
    scoreLoading: false,
    actionError: null,
  };
}

interface PersistedTasteWorkspace {
  scoringMode?: TasteScoringMode;
  picksCount?: number;
  confidence?: number | null;
  brief?: TasteBriefResponse | null;
  scoreTarget?: string;
  scoreResult?: TasteScoreResponse | null;
}

export function loadTasteSessionsFromStorage(
  storage: Pick<Storage, "getItem"> | null | undefined,
): Record<string, TasteWorkspaceSession> {
  if (!storage) {
    return {};
  }
  try {
    const raw = storage.getItem(TASTE_SESSION_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const restored: Record<string, TasteWorkspaceSession> = {};
    for (const [workspaceId, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const value = entry as PersistedTasteWorkspace;
      restored[workspaceId] = {
        ...createEmptyWorkspaceSession(),
        scoringMode: value.scoringMode === "deep" ? "deep" : "fast",
        picksCount: typeof value.picksCount === "number" ? value.picksCount : 0,
        confidence: typeof value.confidence === "number" ? value.confidence : null,
        brief: value.brief ?? null,
        scoreTarget:
          typeof value.scoreTarget === "string" && value.scoreTarget.length > 0
            ? value.scoreTarget
            : "http://127.0.0.1:4710",
        scoreResult: value.scoreResult ?? null,
      };
    }
    return restored;
  } catch {
    return {};
  }
}

export function saveTasteSessionsToStorage(
  storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined,
  sessions: Record<string, TasteWorkspaceSession>,
): void {
  if (!storage) {
    return;
  }
  try {
    const serializable: Record<string, PersistedTasteWorkspace> = {};
    for (const [workspaceId, session] of Object.entries(sessions)) {
      serializable[workspaceId] = {
        scoringMode: session.scoringMode,
        picksCount: session.picksCount,
        confidence: session.confidence,
        brief: session.brief,
        scoreTarget: session.scoreTarget,
        scoreResult: session.scoreResult,
      };
    }
    if (Object.keys(serializable).length === 0) {
      storage.removeItem(TASTE_SESSION_STORAGE_KEY);
      return;
    }
    storage.setItem(TASTE_SESSION_STORAGE_KEY, JSON.stringify(serializable));
  } catch {
    // Ignore storage quota or private mode errors.
  }
}

function loadSavedDials(): TasteDials {
  try {
    if (typeof localStorage === "undefined") {
      return DEFAULT_TASTE_DIALS;
    }
    const raw = localStorage.getItem(TASTE_DIALS_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_TASTE_DIALS;
    }
    const parsed = JSON.parse(raw) as Partial<TasteDials>;
    const clampRange = (value: unknown, min: number, max: number, fallback: number): number => {
      if (typeof value !== "number" || Number.isNaN(value)) {
        return fallback;
      }
      return Math.max(min, Math.min(max, value));
    };
    return {
      density: clampRange(parsed.density, -1, 1, DEFAULT_TASTE_DIALS.density),
      warmth: clampRange(parsed.warmth, -1, 1, DEFAULT_TASTE_DIALS.warmth),
      maya_kappa: clampRange(parsed.maya_kappa, 0, 1, DEFAULT_TASTE_DIALS.maya_kappa),
      anti_slop_eta: clampRange(parsed.anti_slop_eta, 0, 1, DEFAULT_TASTE_DIALS.anti_slop_eta),
    };
  } catch {
    return DEFAULT_TASTE_DIALS;
  }
}

interface TasteStoreState {
  status: TasteStatusResponse | null;
  statusLoading: boolean;
  statusError: string | null;
  dials: TasteDials;
  sessions: Record<string, TasteWorkspaceSession>;
}

function createTasteStore() {
  const safeStorage = () => (typeof sessionStorage !== "undefined" ? sessionStorage : null);
  const [state, setState] = createStore<TasteStoreState>({
    status: null,
    statusLoading: false,
    statusError: null,
    dials: loadSavedDials(),
    sessions: loadTasteSessionsFromStorage(safeStorage()),
  });

  const persistSessions = () => {
    saveTasteSessionsToStorage(safeStorage(), state.sessions);
  };

  const ensureSession = (workspaceId: string): TasteWorkspaceSession => {
    const existing = state.sessions[workspaceId];
    if (existing) {
      return existing;
    }
    const created = createEmptyWorkspaceSession();
    setState("sessions", workspaceId, created);
    return state.sessions[workspaceId]!;
  };

  const getSession = (workspaceId: string): TasteWorkspaceSession =>
    state.sessions[workspaceId] ?? createEmptyWorkspaceSession();

  const patchSession = (
    workspaceId: string,
    patch: Partial<TasteWorkspaceSession>,
    shouldPersist = false,
  ) => {
    ensureSession(workspaceId);
    setState("sessions", workspaceId, patch);
    if (shouldPersist) {
      persistSessions();
    }
  };

  const refreshStatus = async (force = false): Promise<void> => {
    if (!force && state.statusLoading) {
      return;
    }
    setState("statusLoading", true);
    setState("statusError", null);
    try {
      const response = await fetchTasteStatus();
      setState("status", response);
    } catch (error) {
      setState(
        "statusError",
        error instanceof Error ? error.message : "Failed to load taste status",
      );
    } finally {
      setState("statusLoading", false);
    }
  };

  const loadNextPair = async (workspaceId: string): Promise<void> => {
    patchSession(workspaceId, { pairLoading: true, actionError: null });
    try {
      const response = await requestTasteNextPair({ workspaceId, context: "ui" });
      const patch: Partial<TasteWorkspaceSession> = { currentPair: response.pair };
      if (typeof response.pair.confidence === "number") {
        patch.confidence = response.pair.confidence;
      }
      if (typeof response.pair.picks === "number") {
        patch.picksCount = response.pair.picks;
      } else if (typeof response.pair.step === "number") {
        patch.picksCount = Math.max(0, response.pair.step - 1);
      }
      patchSession(workspaceId, patch, true);
      await refreshStatus(true);
    } catch (error) {
      patchSession(workspaceId, {
        actionError: error instanceof Error ? error.message : "Could not load next pair",
      });
    } finally {
      patchSession(workspaceId, { pairLoading: false });
    }
  };

  const submitChoice = async (
    workspaceId: string,
    pairId: string,
    winner: "a" | "b" | string,
    note: string,
  ): Promise<boolean> => {
    const current = getSession(workspaceId);
    if (!pairId || current.choiceSubmitting) {
      return false;
    }
    patchSession(workspaceId, { choiceSubmitting: true, actionError: null });
    try {
      const response = await submitTasteChoice({
        workspaceId,
        context: "ui",
        pairId,
        winner,
        note: note.trim() || undefined,
      });
      const latest = getSession(workspaceId);
      const nextPicks =
        typeof response.result.step === "number"
          ? response.result.step
          : typeof response.result.picks === "number"
            ? response.result.picks
            : latest.picksCount + 1;
      patchSession(
        workspaceId,
        {
          picksCount: nextPicks,
          confidence:
            typeof response.result.confidence === "number"
              ? response.result.confidence
              : latest.confidence,
          choiceNote: "",
        },
        true,
      );
      await loadNextPair(workspaceId);
      return true;
    } catch (error) {
      patchSession(workspaceId, {
        actionError: error instanceof Error ? error.message : "Failed to record choice",
      });
      return false;
    } finally {
      patchSession(workspaceId, { choiceSubmitting: false });
    }
  };

  const updateDial = (key: keyof TasteDials, value: number) => {
    const nextDials = { ...state.dials, [key]: value };
    setState("dials", nextDials);
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(TASTE_DIALS_STORAGE_KEY, JSON.stringify(nextDials));
      }
    } catch {
      // Ignore storage errors.
    }
  };

  const loadBrief = async (workspaceId: string): Promise<void> => {
    const current = getSession(workspaceId);
    patchSession(workspaceId, { briefLoading: true, actionError: null });
    try {
      const response = await exportTasteBrief({
        workspaceId,
        context: "ui",
        dials: state.dials,
        mode: current.scoringMode,
      });
      patchSession(workspaceId, { brief: response.brief }, true);
    } catch (error) {
      patchSession(workspaceId, {
        actionError: error instanceof Error ? error.message : "Failed to export brief",
      });
    } finally {
      patchSession(workspaceId, { briefLoading: false });
    }
  };

  const runScore = async (workspaceId: string): Promise<void> => {
    const current = getSession(workspaceId);
    const target = current.scoreTarget.trim();
    if (!target) {
      return;
    }
    patchSession(workspaceId, { scoreLoading: true, actionError: null });
    try {
      const response = await scoreTasteRender({
        workspaceId,
        context: "ui",
        htmlOrUrl: target,
        mode: current.scoringMode,
      });
      if (response.score.error) {
        patchSession(workspaceId, { actionError: response.score.error });
      } else {
        patchSession(workspaceId, { scoreResult: response.score }, true);
      }
      await refreshStatus(true);
    } catch (error) {
      patchSession(workspaceId, {
        actionError: error instanceof Error ? error.message : "Failed to score render",
      });
    } finally {
      patchSession(workspaceId, { scoreLoading: false });
    }
  };

  return {
    state,
    getSession,
    patchSession,
    refreshStatus,
    loadNextPair,
    submitChoice,
    updateDial,
    loadBrief,
    runScore,
  };
}

export const tasteStore = createRoot(() => createTasteStore());
