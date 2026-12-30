import {
  clampEffortToSupported,
  resolveModelSupportedEfforts,
} from "@batten/protocol";
import { produce } from "solid-js/store";
import { patchThread } from "../lib/api";
import {
  loadLastGlobalModel,
  pushRecentModel,
  resolveThreadModelSelection,
  saveLastGlobalModel,
  saveRecentModels,
  type SessionModelChoice,
} from "../lib/session-model";
import type {
  AppSettings,
  ProviderCatalogResponse,
  ReasoningEffort,
  RuntimeProfile,
} from "../lib/types";
import type { BattenState, StoreSetState } from "./types";

export interface ModelSelectionDeps {
  state: BattenState;
  setState: StoreSetState;
}

export function createModelSelectionSlice(deps: ModelSelectionDeps) {
  const { state, setState } = deps;
  let lastGlobalSelection: SessionModelChoice | null = loadLastGlobalModel();
  let pendingThreadModelRestoreId: string | null = null;

  const applySelectionLocally = (choice: SessionModelChoice): void => {
    setState("selectedProfileId", choice.profileId);
    setState("selectedModel", choice.model);
    setState("selectedEffort", choice.effort);
  };

  const recordRecentSelection = (choice: SessionModelChoice): void => {
    lastGlobalSelection = choice;
    saveLastGlobalModel(choice);
    const nextRecent = pushRecentModel(state.recentModels, choice);
    setState("recentModels", nextRecent);
    saveRecentModels(nextRecent);
  };

  const updateLocalThreadModelFields = (
    threadId: string,
    profileId: string,
    model: string,
    effort: ReasoningEffort,
  ): void => {
    setState(
      produce((draft) => {
        const target = draft.threads.find((entry) => entry.id === threadId);
        if (!target) {
          return;
        }
        const pairChanged =
          Boolean(target.lastProfileId) &&
          (target.lastProfileId !== profileId || (target.lastModel ?? "") !== model);
        if (pairChanged) {
          target.previousProfileId = target.lastProfileId ?? null;
          target.previousModel = target.lastModel ?? null;
          target.previousEffort = target.lastEffort ?? null;
        }
        target.lastProfileId = profileId;
        target.lastModel = model;
        target.lastEffort = effort;
      }),
    );
  };

  const selectSessionModel = (
    profileId: string,
    model: string,
    effort?: ReasoningEffort,
  ): void => {
    const profile = (state.providers?.profiles ?? []).find((entry) => entry.id === profileId);
    const supported = profile ? resolveModelSupportedEfforts(profile, model) : [];
    const nextEffort =
      clampEffortToSupported(effort ?? state.selectedEffort, supported) ??
      profile?.defaultEffort ??
      state.selectedEffort;
    const choice: SessionModelChoice = {
      profileId,
      model,
      effort: nextEffort,
    };
    applySelectionLocally(choice);
    recordRecentSelection(choice);
    if (state.activeThreadId) {
      const threadId = state.activeThreadId;
      updateLocalThreadModelFields(threadId, profileId, model, nextEffort);
      void patchThread(threadId, {
        lastProfileId: profileId,
        lastModel: model,
        lastEffort: nextEffort,
      }).catch(() => {
        // Ignore transient persistence errors; turn start also records selection server-side.
      });
    }
  };

  const selectSessionEffort = (effort: ReasoningEffort): void => {
    const profileId = state.selectedProfileId;
    const model = state.selectedModel;
    setState("selectedEffort", effort);
    if (!profileId) {
      return;
    }
    const choice: SessionModelChoice = { profileId, model, effort };
    recordRecentSelection(choice);
    if (state.activeThreadId) {
      const threadId = state.activeThreadId;
      updateLocalThreadModelFields(threadId, profileId, model, effort);
      void patchThread(threadId, {
        lastProfileId: profileId,
        lastModel: model,
        lastEffort: effort,
      }).catch(() => {
        // Ignore transient persistence errors.
      });
    }
  };

  const resolvedDefaultProfileId = (
    catalog: ProviderCatalogResponse | null = state.providers,
    settings: AppSettings = state.settings,
  ): string | null => {
    if (!catalog) {
      return settings.defaultProfileId;
    }
    const ready = catalog.statuses.filter((entry) => entry.ready);
    if (
      settings.defaultProfileId &&
      catalog.profiles.some((profile) => profile.id === settings.defaultProfileId)
    ) {
      return settings.defaultProfileId;
    }
    return ready[0]?.profile.id ?? catalog.profiles[0]?.id ?? null;
  };

  const pickDefaultProvider = (catalog: ProviderCatalogResponse, settings: AppSettings): void => {
    if (state.activeThreadId && pendingThreadModelRestoreId === state.activeThreadId) {
      const pendingThread =
        state.threads.find((entry) => entry.id === state.activeThreadId) ?? null;
      const restored = resolveThreadModelSelection({
        thread: pendingThread,
        nodes: state.nodes,
        profiles: catalog.profiles,
        fallbackEffort: settings.defaultEffort ?? state.selectedEffort,
      });
      if (restored) {
        applySelectionLocally(restored);
        pendingThreadModelRestoreId = null;
        return;
      }
      pendingThreadModelRestoreId = null;
    }
    const chosenId = resolvedDefaultProfileId(catalog, settings);
    const chosen = catalog.profiles.find((profile) => profile.id === chosenId) ?? null;
    if (!chosen) {
      return;
    }
    if (
      !state.selectedProfileId ||
      !catalog.profiles.some((profile) => profile.id === state.selectedProfileId)
    ) {
      if (
        lastGlobalSelection &&
        catalog.profiles.some((profile) => profile.id === lastGlobalSelection!.profileId)
      ) {
        const profile = catalog.profiles.find(
          (entry) => entry.id === lastGlobalSelection!.profileId,
        )!;
        const model = lastGlobalSelection.model || profile.defaultModel || "";
        const effort =
          clampEffortToSupported(
            lastGlobalSelection.effort,
            resolveModelSupportedEfforts(profile, model),
          ) ??
          profile.defaultEffort ??
          settings.defaultEffort ??
          "medium";
        applySelectionLocally({ profileId: profile.id, model, effort });
      } else {
        setState("selectedProfileId", chosen.id);
        setState("selectedModel", settings.defaultModel ?? chosen.defaultModel ?? "");
        setState("selectedEffort", settings.defaultEffort ?? chosen.defaultEffort ?? "medium");
      }
      setState("selectedMode", settings.defaultMode ?? chosen.defaultMode ?? "auto");
    }
  };

  const setPendingThreadModelRestoreId = (threadId: string | null): void => {
    pendingThreadModelRestoreId = threadId;
  };

  const applyLastGlobalSelectionIfAvailable = (profiles: RuntimeProfile[]): void => {
    if (
      lastGlobalSelection &&
      profiles.some((entry) => entry.id === lastGlobalSelection!.profileId)
    ) {
      applySelectionLocally(lastGlobalSelection);
    }
  };

  return {
    applySelectionLocally,
    recordRecentSelection,
    updateLocalThreadModelFields,
    selectSessionModel,
    selectSessionEffort,
    resolvedDefaultProfileId,
    pickDefaultProvider,
    setPendingThreadModelRestoreId,
    applyLastGlobalSelectionIfAvailable,
  };
}
