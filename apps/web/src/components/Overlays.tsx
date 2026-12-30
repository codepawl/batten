import {
  clampEffortToSupported,
  formatEffortDisplayLabel,
  formatModelDisplayName,
  formatProviderDisplayName,
  resolveModelSupportedEfforts,
  type ExperienceProfile,
} from "@batten/protocol";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack } from "solid-js";
import { exportThread, searchNodes, upsertMcpServer } from "../lib/api";
import {
  acquireOverlayDragLock,
  attachDialogBackdropDismiss,
  attachDismissHandlers,
} from "../lib/dismiss";
import {
  buildDitherCosmos,
  getEffortDitherProfile,
  resolveEffortDitherLevel,
} from "../lib/effort-dither";
import {
  EXPERIENCE_PROFILE_ORDER,
  getExperienceProfileMeta,
} from "../lib/experience-profile";
import {
  resolveLowQuotaIndicator,
  resolveProviderQuotaSummary,
  type QuotaTone,
} from "../lib/quota-indicator";
import { resolveThreadPreviousModel } from "../lib/session-model";
import { formatBindingForDisplay, resolveShortcut } from "../lib/shortcuts";
import { summarizeMarkdownPreview } from "../lib/turn-rail";
import {
  resolveProjectDisplayDirectory,
  type ExecutionMode,
  type ReasoningEffort,
  type RuntimeProfile,
  type SearchHit,
  type SettingsTab,
} from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import { ProviderLogo, resolveBrandFromId } from "./ProviderLogo";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ArchiveIcon,
  BookmarkIcon,
  ChatIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  CornerDownRightIcon,
  EditIcon,
  ExportIcon,
  ExternalIcon,
  EyeIcon,
  FileIcon,
  FolderIcon,
  ForkIcon,
  GaugeIcon,
  GlobeIcon,
  MoveFolderIcon,
  PinIcon,
  PlusIcon,
  QuestionMarkIcon,
  RetryIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  SlidersIcon,
  SparkleIcon,
  StopCircleIcon,
  TerminalIcon,
  TrashIcon,
  UndoIcon,
} from "./Icons";

function QuotaRing(props: { percent: number; tone: QuotaTone; size?: number }) {
  const clamped = () => Math.max(0, Math.min(100, props.percent));
  const size = () => props.size ?? 16;
  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = () => circumference * (1 - clamped() / 100);
  const strokeClass = () =>
    props.tone === "bad"
      ? "stroke-bad"
      : props.tone === "warn"
        ? "stroke-warn"
        : "stroke-ok";
  return (
    <svg
      width={size()}
      height={size()}
      viewBox="0 0 18 18"
      class="-rotate-90 shrink-0"
      aria-hidden="true"
    >
      <circle
        cx="9"
        cy="9"
        r={radius}
        fill="none"
        stroke-width="2"
        class="stroke-line"
      />
      <circle
        cx="9"
        cy="9"
        r={radius}
        fill="none"
        stroke-width="2"
        stroke-linecap="round"
        stroke-dasharray={`${circumference}`}
        stroke-dashoffset={`${dashOffset()}`}
        class={strokeClass()}
      />
    </svg>
  );
}

function formatCompactCount(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1).replace(/\.0$/, "")}k`;
  }
  return value.toLocaleString();
}

const PERMISSION_OPTIONS: Array<{
  mode: ExecutionMode;
  label: string;
  description: string;
  danger?: boolean;
}> = [
  { mode: "plan", label: "Plan", description: "Read-only inspection" },
  { mode: "ask", label: "Ask", description: "Confirm edits & commands" },
  { mode: "auto", label: "Auto", description: "Safe reversible actions" },
  {
    mode: "accept-edits",
    label: "Full access",
    description: "Skip prompts, guards stay on",
    danger: true,
  },
];

function isLocalProfile(profile: RuntimeProfile): boolean {
  if (profile.driver !== "native-llm" || !profile.baseUrl) {
    return false;
  }
  try {
    const parsed = new URL(profile.baseUrl);
    const hostname = parsed.hostname.toLowerCase();
    return (
      hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

function formatShortProviderLabel(fullName: string): string {
  return fullName
    .replace(/\s*\(Local\)\s*$/i, "")
    .replace(/\s+Server$/i, "")
    .replace(/\s+API$/i, "")
    .trim();
}

export function ModelEffortPopover(props: {
  anchorEl?: () => HTMLElement | undefined;
  placement?: "top" | "bottom";
}) {
  let popoverRef: HTMLDivElement | undefined;
  let modelSearchRef: HTMLInputElement | undefined;
  let modelListRef: HTMLDivElement | undefined;
  let usageTabsContainer: HTMLDivElement | undefined;
  let providerTabsContainer: HTMLDivElement | undefined;
  const [panel, setPanel] = createSignal<"main" | "models" | "permissions" | "usage">("main");
  const [usageReturnPanel, setUsageReturnPanel] = createSignal<"main" | "models">("main");
  const [usageFocusProfileId, setUsageFocusProfileId] = createSignal<string>("all");
  const [usageTabsFadeLeft, setUsageTabsFadeLeft] = createSignal(false);
  const [usageTabsFadeRight, setUsageTabsFadeRight] = createSignal(false);
  const [providerTabsFadeLeft, setProviderTabsFadeLeft] = createSignal(false);
  const [providerTabsFadeRight, setProviderTabsFadeRight] = createSignal(false);

  const syncScrollStripFade = (
    strip: HTMLDivElement | undefined,
    setLeft: (value: boolean) => void,
    setRight: (value: boolean) => void,
  ) => {
    if (!strip) {
      setLeft(false);
      setRight(false);
      return;
    }
    const maxScroll = strip.scrollWidth - strip.clientWidth;
    setLeft(strip.scrollLeft > 2);
    setRight(maxScroll - strip.scrollLeft > 2);
  };

  const syncUsageTabsFade = () => {
    syncScrollStripFade(usageTabsContainer, setUsageTabsFadeLeft, setUsageTabsFadeRight);
  };

  const syncProviderTabsFade = () => {
    syncScrollStripFade(providerTabsContainer, setProviderTabsFadeLeft, setProviderTabsFadeRight);
  };

  const handleStripWheel = (event: WheelEvent) => {
    const strip = event.currentTarget as HTMLDivElement;
    if (strip.scrollWidth <= strip.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
      return;
    }
    strip.scrollLeft += event.deltaY;
    event.preventDefault();
  };
  const [modelQuery, setModelQuery] = createSignal("");
  const [selectedProviderFilter, setSelectedProviderFilter] = createSignal<string>("all");
  const [filtersOpen, setFiltersOpen] = createSignal(false);
  const [filterReasoning, setFilterReasoning] = createSignal(false);
  const [filterImages, setFilterImages] = createSignal(false);
  const [filterLocal, setFilterLocal] = createSignal(false);
  const [maxPopoverHeight, setMaxPopoverHeight] = createSignal<number>(420);

  const updateMaxPopoverHeight = () => {
    const anchorRect = props.anchorEl?.()?.getBoundingClientRect();
    if (!anchorRect) {
      return;
    }
    const rawZoom =
      typeof document !== "undefined"
        ? Number.parseFloat(document.documentElement.style.zoom || "1")
        : 1;
    const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
    const boundaryRect = popoverRef?.closest("main")?.getBoundingClientRect();
    if (props.placement === "bottom") {
      const popoverTop = popoverRef?.getBoundingClientRect().top ?? anchorRect.bottom + 19 * zoom;
      const bottomLimit = Math.min(boundaryRect?.bottom ?? window.innerHeight, window.innerHeight) - 16 * zoom;
      const availableCssHeight = (bottomLimit - popoverTop) / zoom;
      setMaxPopoverHeight(Math.max(180, Math.min(480, Math.floor(availableCssHeight))));
    } else {
      const popoverBottom = popoverRef?.getBoundingClientRect().bottom ?? anchorRect.top - 19 * zoom;
      const topLimit = Math.max(boundaryRect?.top ?? 44 * zoom, 44 * zoom) + 16 * zoom;
      const availableCssHeight = (popoverBottom - topLimit) / zoom;
      setMaxPopoverHeight(Math.max(180, Math.min(480, Math.floor(availableCssHeight))));
    }
  };

  onMount(() => {
    queueMicrotask(updateMaxPopoverHeight);
    window.addEventListener("resize", updateMaxPopoverHeight);
    const cleanup = attachDismissHandlers(
      () => [popoverRef, props.anchorEl?.()],
      () => battenStore.setState("modelPopoverOpen", false),
    );
    onCleanup(() => {
      window.removeEventListener("resize", updateMaxPopoverHeight);
      cleanup();
    });
  });

  createEffect(() => {
    const activePanel = panel();
    queueMicrotask(updateMaxPopoverHeight);
    if (activePanel === "models") {
      const scrollTimer = setTimeout(() => {
        updateMaxPopoverHeight();
        modelSearchRef?.focus({ preventScroll: true });
        if (!modelListRef) {
          return;
        }
        const selected = modelListRef.querySelector<HTMLElement>('[data-selected-model="true"]');
        if (!selected) {
          return;
        }
        const rawZoom = Number.parseFloat(document.documentElement.style.zoom || "1");
        const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
        const listRect = modelListRef.getBoundingClientRect();
        const selectedRect = selected.getBoundingClientRect();
        const delta =
          (selectedRect.top - listRect.top - (listRect.height - selectedRect.height) / 2) / zoom;
        modelListRef.scrollTop = Math.max(0, Math.round(modelListRef.scrollTop + delta));
      }, 0);
      onCleanup(() => clearTimeout(scrollTimer));
    } else if (activePanel === "main") {
      setModelQuery("");
      setFiltersOpen(false);
    } else if (activePanel === "usage") {
      queueMicrotask(syncUsageTabsFade);
    }
  });

  const activeProfile = createMemo(
    () =>
      (battenStore.state.providers?.profiles ?? []).find(
        (entry) => entry.id === battenStore.state.selectedProfileId,
      ) ?? null,
  );

  const readyStatuses = createMemo(() =>
    (battenStore.state.providers?.statuses ?? []).filter((entry) => entry.ready),
  );

  const providerFilterOptions = createMemo(() =>
    readyStatuses().map((status) => ({
      id: status.profile.id,
      name: formatShortProviderLabel(formatProviderDisplayName(status.profile)),
      profile: status.profile,
    })),
  );

  createEffect(() => {
    const isOpen = filtersOpen();
    void providerFilterOptions().length;
    if (isOpen) {
      queueMicrotask(syncProviderTabsFade);
    }
  });

  const activeCapabilityCount = createMemo(
    () =>
      (filterReasoning() ? 1 : 0) +
      (filterImages() ? 1 : 0) +
      (filterLocal() ? 1 : 0),
  );

  const activeFilterCount = createMemo(
    () =>
      (selectedProviderFilter() !== "all" ? 1 : 0) + activeCapabilityCount(),
  );

  const hasActiveModelFilter = createMemo(
    () =>
      modelQuery().trim().length > 0 ||
      selectedProviderFilter() !== "all" ||
      activeCapabilityCount() > 0,
  );

  const resetModelFilters = () => {
    setModelQuery("");
    setSelectedProviderFilter("all");
    setFilterReasoning(false);
    setFilterImages(false);
    setFilterLocal(false);
  };

  const modelChoices = createMemo(() => {
    const rows: Array<{
      key: string;
      profile: RuntimeProfile;
      profileId: string;
      providerName: string;
      model: string;
      modelName: string;
      supportedEfforts: ReasoningEffort[];
    }> = [];
    for (const status of readyStatuses()) {
      const profile = status.profile;
      const candidateModels =
        profile.models.length > 0
          ? [...profile.models]
          : profile.defaultModel
            ? [profile.defaultModel]
            : [""];
      if (profile.defaultModel && !candidateModels.includes(profile.defaultModel)) {
        candidateModels.unshift(profile.defaultModel);
      }
      const uniqueModels = Array.from(new Set(candidateModels));
      const providerName = formatProviderDisplayName(profile);
      for (const model of uniqueModels) {
        rows.push({
          key: `${profile.id}:${model}`,
          profile,
          profileId: profile.id,
          providerName,
          model,
          modelName: model ? formatModelDisplayName(model) : providerName,
          supportedEfforts: resolveModelSupportedEfforts(profile, model),
        });
      }
    }
    return rows;
  });

  const filteredModelGroups = createMemo(() => {
    const normalizedQuery = modelQuery().trim().toLowerCase();
    const providerFilter = selectedProviderFilter();
    const requireReasoning = filterReasoning();
    const requireImages = filterImages();
    const requireLocal = filterLocal();

    const groups = new Map<
      string,
      {
        profileId: string;
        providerName: string;
        profile: RuntimeProfile;
        models: typeof modelChoices extends () => infer T ? T : never;
      }
    >();

    for (const choice of modelChoices()) {
      if (providerFilter !== "all" && choice.profileId !== providerFilter) {
        continue;
      }
      if (
        requireReasoning &&
        !choice.profile.capabilities.reasoningEffort &&
        choice.supportedEfforts.length === 0
      ) {
        continue;
      }
      if (requireImages && !choice.profile.capabilities.images) {
        continue;
      }
      if (requireLocal && !isLocalProfile(choice.profile)) {
        continue;
      }
      if (
        normalizedQuery.length > 0 &&
        !choice.modelName.toLowerCase().includes(normalizedQuery) &&
        !choice.model.toLowerCase().includes(normalizedQuery) &&
        !choice.providerName.toLowerCase().includes(normalizedQuery)
      ) {
        continue;
      }
      const existing = groups.get(choice.profileId);
      if (existing) {
        existing.models.push(choice);
      } else {
        groups.set(choice.profileId, {
          profileId: choice.profileId,
          providerName: choice.providerName,
          profile: choice.profile,
          models: [choice],
        });
      }
    }

    return Array.from(groups.values());
  });

  const activeSupportedEfforts = createMemo(() => {
    const activeProfile = (battenStore.state.providers?.profiles ?? []).find(
      (entry) => entry.id === battenStore.state.selectedProfileId,
    );
    if (!activeProfile) {
      return [];
    }
    return resolveModelSupportedEfforts(activeProfile, battenStore.state.selectedModel);
  });

  const effortOptions = activeSupportedEfforts;
  const maxEffortIndex = createMemo(() => Math.max(0, effortOptions().length - 1));
  const hasEffortSlider = createMemo(() => effortOptions().length >= 2);
  const ditherCosmos = buildDitherCosmos(2026);

  const activeModelLabel = createMemo(() => {
    const model = battenStore.state.selectedModel;
    return model ? formatModelDisplayName(model) : "Select AI";
  });

  const activeEffortValue = createMemo<ReasoningEffort | null>(() =>
    clampEffortToSupported(battenStore.state.selectedEffort, effortOptions()),
  );

  const activeEffortIndex = createMemo(() => {
    const options = effortOptions();
    const resolved = activeEffortValue();
    if (!resolved || options.length === 0) {
      return 0;
    }
    const foundIndex = options.indexOf(resolved);
    return foundIndex >= 0 ? foundIndex : 0;
  });

  const activeEffortLabel = createMemo(() => {
    const resolved = activeEffortValue();
    return resolved ? formatEffortDisplayLabel(resolved) : "";
  });

  const activePermissionLabel = createMemo(
    () =>
      PERMISSION_OPTIONS.find((option) => option.mode === battenStore.state.selectedMode)?.label ??
      "Auto",
  );

  const [dragRatio, setDragRatio] = createSignal<number | null>(null);
  let sliderTrackRef: HTMLDivElement | undefined;

  const displayRatio = createMemo(() => {
    const dragging = dragRatio();
    if (dragging !== null) {
      return dragging;
    }
    const maxIndex = maxEffortIndex();
    return maxIndex > 0 ? activeEffortIndex() / maxIndex : 0;
  });

  const cosmosEnergyLevel = createMemo(() => resolveEffortDitherLevel(displayRatio()));
  const cosmosProfile = createMemo(() => getEffortDitherProfile(cosmosEnergyLevel()));

  let deepStreamRef: SVGGElement | undefined;
  let fastTrailStreamRef: SVGGElement | undefined;
  let fastHeadStreamRef: SVGGElement | undefined;
  const orbiterRefs: Array<SVGGElement | undefined> = [];

  // Drive stream and orbiter motion with phase-continuous velocity damping so switching
  // effort smoothly accelerates/decelerates without teleporting stars or orbiters.
  createEffect(() => {
    if (panel() !== "main" || !hasEffortSlider()) {
      return;
    }
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      return;
    }

    let rafId = 0;
    let lastTimestampMs: number | null = null;
    let isPaused = typeof document !== "undefined" && document.hidden;
    let fastOffsetPx = 0;
    let deepOffsetPx = 0;
    let orbitAngleDeg = 0;

    const initialProfile = untrack(cosmosProfile);
    let fastSpeedPxPerSec = ditherCosmos.width / initialProfile.fastDurationSec;
    let deepSpeedPxPerSec = ditherCosmos.width / initialProfile.deepDurationSec;
    let orbitSpeedDegPerSec = 360 / initialProfile.orbitPeriodSec;

    const applyTransforms = () => {
      const fastTransform = `translate3d(${-fastOffsetPx}px, 0, 0)`;
      const deepTransform = `translate3d(${-deepOffsetPx}px, 0, 0)`;
      if (deepStreamRef) {
        deepStreamRef.style.transform = deepTransform;
      }
      if (fastTrailStreamRef) {
        fastTrailStreamRef.style.transform = fastTransform;
      }
      if (fastHeadStreamRef) {
        fastHeadStreamRef.style.transform = fastTransform;
      }
      for (let index = 0; index < ditherCosmos.orbiters.length; index += 1) {
        const orbiter = ditherCosmos.orbiters[index];
        const orbiterNode = orbiterRefs[index];
        if (!orbiter || !orbiterNode) {
          continue;
        }
        const angleDeg = orbiter.phaseFraction * 360 + orbitAngleDeg;
        orbiterNode.style.transform = `rotate(${angleDeg}deg) translate3d(${orbiter.orbitRadius}px, 0, 0) rotate(${-angleDeg}deg)`;
      }
    };

    applyTransforms();

    const tick = (timestampMs: number) => {
      if (isPaused) {
        rafId = 0;
        return;
      }
      if (lastTimestampMs === null) {
        lastTimestampMs = timestampMs;
      }
      const deltaSec = Math.min(0.05, Math.max(0, (timestampMs - lastTimestampMs) / 1000));
      lastTimestampMs = timestampMs;

      const targetProfile = untrack(cosmosProfile);
      const targetFastSpeed = ditherCosmos.width / targetProfile.fastDurationSec;
      const targetDeepSpeed = ditherCosmos.width / targetProfile.deepDurationSec;
      const targetOrbitSpeed = 360 / targetProfile.orbitPeriodSec;
      const damping = 1 - Math.exp(-deltaSec * 6.5);

      fastSpeedPxPerSec += (targetFastSpeed - fastSpeedPxPerSec) * damping;
      deepSpeedPxPerSec += (targetDeepSpeed - deepSpeedPxPerSec) * damping;
      orbitSpeedDegPerSec += (targetOrbitSpeed - orbitSpeedDegPerSec) * damping;

      fastOffsetPx = (fastOffsetPx + fastSpeedPxPerSec * deltaSec) % ditherCosmos.width;
      deepOffsetPx = (deepOffsetPx + deepSpeedPxPerSec * deltaSec) % ditherCosmos.width;
      orbitAngleDeg = (orbitAngleDeg - orbitSpeedDegPerSec * deltaSec) % 360;

      applyTransforms();
      rafId = requestAnimationFrame(tick);
    };

    const handleVisibilityChange = () => {
      if (typeof document === "undefined") {
        return;
      }
      isPaused = document.hidden;
      if (isPaused) {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        lastTimestampMs = null;
      } else if (rafId === 0) {
        lastTimestampMs = null;
        rafId = requestAnimationFrame(tick);
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    if (!isPaused) {
      rafId = requestAnimationFrame(tick);
    }
    onCleanup(() => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
      }
    });
  });

  const ratioFromClientX = (clientX: number): number => {
    const rect = sliderTrackRef?.getBoundingClientRect();
    if (!rect || rect.width <= 28) {
      return 0;
    }
    const raw = (clientX - (rect.left + 14)) / (rect.width - 28);
    return Math.max(0, Math.min(1, raw));
  };

  const applyEffortIndex = (indexValue: number) => {
    const options = effortOptions();
    const maxIndex = options.length - 1;
    if (maxIndex < 0) {
      return;
    }
    const clampedIndex = Math.max(0, Math.min(maxIndex, Math.round(indexValue)));
    const nextEffort = options[clampedIndex];
    if (!nextEffort) {
      return;
    }
    battenStore.selectSessionEffort(nextEffort);
  };

  const handleEffortIndex = (indexValue: number) => {
    applyEffortIndex(indexValue);
  };

  const handleSliderPointerDown = (event: PointerEvent & { currentTarget: HTMLDivElement }) => {
    if (event.button !== 0 || !hasEffortSlider()) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const maxIndex = maxEffortIndex();
    const ratio = ratioFromClientX(event.clientX);
    setDragRatio(ratio);
    applyEffortIndex(Math.round(ratio * maxIndex));
  };

  const handleSliderPointerMove = (event: PointerEvent) => {
    if (dragRatio() === null || !hasEffortSlider()) {
      return;
    }
    const maxIndex = maxEffortIndex();
    const ratio = ratioFromClientX(event.clientX);
    setDragRatio(ratio);
    applyEffortIndex(Math.round(ratio * maxIndex));
  };

  const handleSliderPointerEnd = () => {
    const currentRatio = dragRatio();
    if (currentRatio === null) {
      return;
    }
    const maxIndex = maxEffortIndex();
    applyEffortIndex(Math.round(currentRatio * maxIndex));
    setDragRatio(null);
  };

  const handleSelectModel = (choice: {
    profileId: string;
    model: string;
    supportedEfforts: ReasoningEffort[];
  }) => {
    const clampedEffort = clampEffortToSupported(
      battenStore.state.selectedEffort,
      choice.supportedEfforts,
    );
    battenStore.selectSessionModel(choice.profileId, choice.model, clampedEffort ?? undefined);
    setPanel("main");
  };

  const quickSwitchModels = createMemo(() => {
    if (
      modelQuery().trim().length > 0 ||
      selectedProviderFilter() !== "all" ||
      filterReasoning() ||
      filterImages() ||
      filterLocal()
    ) {
      return [];
    }
    const choices = modelChoices();
    const byKey = new Map(choices.map((entry) => [entry.key, entry]));
    const currentKey = `${battenStore.state.selectedProfileId}:${battenStore.state.selectedModel}`;
    const results: Array<(typeof choices)[number] & { label: string }> = [];
    const seen = new Set<string>([currentKey]);

    const activeThread = battenStore.state.activeThreadId
      ? battenStore.state.threads.find((entry) => entry.id === battenStore.state.activeThreadId) ?? null
      : null;
    const profiles = battenStore.state.providers?.profiles ?? [];
    const previousRef = resolveThreadPreviousModel({
      thread: activeThread,
      nodes: battenStore.state.nodes,
      profiles,
      currentProfileId: battenStore.state.selectedProfileId,
      currentModel: battenStore.state.selectedModel,
    });
    if (previousRef) {
      const prevKey = `${previousRef.profileId}:${previousRef.model}`;
      const prevChoice = byKey.get(prevKey);
      if (prevChoice && !seen.has(prevKey)) {
        seen.add(prevKey);
        results.push({ ...prevChoice, label: "Previous" });
      }
    }

    for (const recent of battenStore.state.recentModels) {
      if (results.length >= 3) {
        break;
      }
      const key = `${recent.profileId}:${recent.model}`;
      if (seen.has(key)) {
        continue;
      }
      const choice = byKey.get(key);
      if (!choice) {
        continue;
      }
      seen.add(key);
      results.push({ ...choice, label: choice.providerName });
    }

    return results;
  });

  const renderPermissionIcon = (mode: ExecutionMode) => (
    <>
      <Show when={mode === "plan"}>
        <EyeIcon class="w-3.5 h-3.5 shrink-0" />
      </Show>
      <Show when={mode === "ask"}>
        <QuestionMarkIcon class="w-3.5 h-3.5 shrink-0" />
      </Show>
      <Show when={mode === "auto"}>
        <CheckIcon class="w-3.5 h-3.5 shrink-0" />
      </Show>
      <Show when={mode === "accept-edits"}>
        <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0" />
      </Show>
    </>
  );

  const openUsagePanel = (returnTo: "main" | "models", focusProfileId = "all") => {
    setUsageReturnPanel(returnTo);
    setUsageFocusProfileId(focusProfileId);
    setPanel("usage");
    if (!battenStore.state.usageReport) {
      void battenStore.refreshUsage();
    }
  };

  const activeQuotaIndicator = createMemo(() =>
    resolveLowQuotaIndicator(
      battenStore.state.usageReport,
      battenStore.state.selectedProfileId,
      battenStore.state.selectedModel,
    ),
  );

  const activeUsageSummary = createMemo(() =>
    resolveProviderQuotaSummary(
      battenStore.state.usageReport,
      battenStore.state.selectedProfileId,
    ),
  );

  const usageSummaries = createMemo(() => {
    const report = battenStore.state.usageReport;
    if (!report) {
      return [];
    }
    const orderedIds = new Set<string>();
    for (const quota of report.quotas ?? []) {
      orderedIds.add(quota.profileId);
    }
    for (const provider of report.providers) {
      if (provider.turns > 0) {
        orderedIds.add(provider.profileId);
      }
    }
    const summaries = Array.from(orderedIds)
      .map((profileId) => resolveProviderQuotaSummary(report, profileId))
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    summaries.sort((left, right) => {
      const leftAvail = left.status === "available" ? 0 : 1;
      const rightAvail = right.status === "available" ? 0 : 1;
      if (leftAvail !== rightAvail) {
        return leftAvail - rightAvail;
      }
      return left.displayName.localeCompare(right.displayName);
    });
    return summaries;
  });

  const visibleUsageSummaries = createMemo(() => {
    const focus = usageFocusProfileId();
    const all = usageSummaries();
    if (focus === "all") {
      return all.filter((entry) => entry.status === "available" || entry.turns > 0);
    }
    return all.filter((entry) => entry.profileId === focus);
  });

  const formatAverageDuration = (durationMs: number): string => {
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
      return "n/a";
    }
    if (durationMs < 1000) {
      return `${Math.round(durationMs)}ms`;
    }
    return `${(durationMs / 1000).toFixed(1).replace(/\.0$/, "")}s`;
  };

  const usageButtonTooltip = createMemo(() => {
    const low = activeQuotaIndicator();
    if (low) {
      return `Usage: ${low.tooltip}`;
    }
    const summary = activeUsageSummary();
    if (summary?.status === "available" && summary.lowestPercent !== null) {
      return `Usage: ${summary.lowestPercent}% left (${summary.displayName})`;
    }
    return "View usage";
  });

  return (
    <div
      ref={popoverRef}
      data-popover="model-effort"
      style={{
        "max-height": `${Math.min(panel() === "usage" ? 440 : maxPopoverHeight(), maxPopoverHeight())}px`,
      }}
      class={`absolute right-0 z-40 rounded-plate bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass max-w-[calc(100vw-32px)] flex flex-col transition-[width] ${
        panel() === "main"
          ? "w-[324px] overflow-visible"
          : panel() === "usage"
            ? "w-[336px] overflow-hidden"
            : "w-[324px] overflow-hidden"
      } ${props.placement === "bottom" ? "top-[calc(100%+8px)]" : "bottom-[calc(100%+8px)]"}`}
    >
      <Show when={panel() === "main"}>
        <div class="p-2.5 flex flex-col gap-2.5">
          <button
            type="button"
            aria-label="Select model"
            onClick={() => setPanel("models")}
            class="batten-reveal-host w-full min-w-0 h-7 rounded-control px-1 flex items-center justify-between gap-2 text-[12px] leading-none whitespace-nowrap transition-opacity hover:opacity-75"
          >
            <span class="flex items-center gap-1.5 min-w-0">
              <Show when={activeProfile()}>
                {(profile) => (
                  <ProviderLogo profile={profile()} class="w-3.5 h-3.5 text-fg shrink-0" />
                )}
              </Show>
              <span class="batten-truncate-baseline leading-none">
                <span class="font-medium text-fg">{activeModelLabel()}</span>
                <Show when={hasEffortSlider() && activeEffortLabel()}>
                  <span class="text-muted font-normal"> {activeEffortLabel()}</span>
                </Show>
              </span>
            </span>
            <ChevronRightIcon class="w-3.5 h-3.5 text-muted shrink-0" />
          </button>

          <Show when={hasEffortSlider()}>
            <div class="batten-effort-track-wrap py-1">
              <div
                ref={sliderTrackRef}
                title={activeEffortLabel()}
                onPointerDown={handleSliderPointerDown}
                onPointerMove={handleSliderPointerMove}
                onPointerUp={handleSliderPointerEnd}
                onPointerCancel={handleSliderPointerEnd}
                class={`batten-effort-track h-6 rounded-pill bg-surface-2 relative flex items-center select-none overflow-visible touch-none ${
                  dragRatio() !== null ? "cursor-grabbing batten-effort-track--dragging" : "cursor-grab"
                }`}
              >
                <div
                  data-effort-energy={cosmosEnergyLevel()}
                  class={`batten-effort-fill absolute inset-y-0 left-0 rounded-pill overflow-hidden pointer-events-none${
                    dragRatio() !== null ? " batten-effort-dragging" : ""
                  }`}
                  style={{
                    width: `calc(20px + (100% - 24px) * ${displayRatio()})`,
                    opacity: displayRatio() > 0.001 ? "1" : "0",
                  }}
                >
                  <span class="batten-effort-tint batten-effort-tint--medium" aria-hidden="true" />
                  <span class="batten-effort-tint batten-effort-tint--high" aria-hidden="true" />
                  <span class="batten-effort-tint batten-effort-tint--ultra" aria-hidden="true" />
                  <svg
                    class="batten-effort-cosmos"
                    viewBox={`0 0 ${ditherCosmos.width} ${ditherCosmos.height}`}
                    preserveAspectRatio="xMinYMid slice"
                    aria-hidden="true"
                  >
                    <defs>
                      <filter id="batten-dither-motion-blur" x="-10%" y="-20%" width="120%" height="140%">
                        <feGaussianBlur in="SourceGraphic" stdDeviation="0.85 0.12" />
                      </filter>
                      <filter id="batten-dither-head-blur" x="-10%" y="-20%" width="120%" height="140%">
                        <feGaussianBlur in="SourceGraphic" stdDeviation="0.35 0.05" />
                      </filter>
                    </defs>
                    <g
                      ref={deepStreamRef}
                      class="batten-cosmos-stream"
                      filter="url(#batten-dither-motion-blur)"
                    >
                      <For each={ditherCosmos.deepStreaks}>
                        {(streak) => (
                          <g
                            class="batten-cosmos-item"
                            data-visible={streak.rank < cosmosProfile().deepCount ? "true" : "false"}
                          >
                            <rect
                              class={`batten-dither-star batten-dither-px--${streak.tone}`}
                              x={streak.x}
                              y={streak.y}
                              width={streak.headSize}
                              height={streak.headSize}
                              style={{
                                "--s-opacity": String(streak.opacity),
                                "--s-dur": `${streak.twinkleDurationSec}s`,
                                "--s-delay": `${streak.twinkleDelaySec}s`,
                              }}
                            />
                            <rect
                              class={`batten-dither-star batten-dither-px--${streak.tone}`}
                              x={streak.x + ditherCosmos.width}
                              y={streak.y}
                              width={streak.headSize}
                              height={streak.headSize}
                              style={{
                                "--s-opacity": String(streak.opacity),
                                "--s-dur": `${streak.twinkleDurationSec}s`,
                                "--s-delay": `${streak.twinkleDelaySec}s`,
                              }}
                            />
                            <For each={streak.trail}>
                              {(segment) => (
                                <>
                                  <rect
                                    class={`batten-dither-px--${streak.tone}`}
                                    x={streak.x + segment.dx}
                                    y={streak.y + segment.dy}
                                    width={segment.width}
                                    height={segment.height}
                                    opacity={segment.opacity}
                                  />
                                  <rect
                                    class={`batten-dither-px--${streak.tone}`}
                                    x={streak.x + segment.dx + ditherCosmos.width}
                                    y={streak.y + segment.dy}
                                    width={segment.width}
                                    height={segment.height}
                                    opacity={segment.opacity}
                                  />
                                </>
                              )}
                            </For>
                          </g>
                        )}
                      </For>
                    </g>
                    <g
                      ref={fastTrailStreamRef}
                      class="batten-cosmos-stream"
                      filter="url(#batten-dither-motion-blur)"
                    >
                      <For each={ditherCosmos.fastStreaks}>
                        {(streak) => (
                          <g
                            class="batten-cosmos-item"
                            data-visible={streak.rank < cosmosProfile().fastCount ? "true" : "false"}
                          >
                            <For each={streak.trail}>
                              {(segment) => (
                                <>
                                  <rect
                                    class={`batten-dither-px--${streak.tone}`}
                                    x={streak.x + segment.dx}
                                    y={streak.y + segment.dy}
                                    width={segment.width}
                                    height={segment.height}
                                    opacity={segment.opacity}
                                  />
                                  <rect
                                    class={`batten-dither-px--${streak.tone}`}
                                    x={streak.x + segment.dx + ditherCosmos.width}
                                    y={streak.y + segment.dy}
                                    width={segment.width}
                                    height={segment.height}
                                    opacity={segment.opacity}
                                  />
                                </>
                              )}
                            </For>
                          </g>
                        )}
                      </For>
                    </g>
                    <g
                      ref={fastHeadStreamRef}
                      class="batten-cosmos-stream"
                      filter="url(#batten-dither-head-blur)"
                    >
                      <For each={ditherCosmos.fastStreaks}>
                        {(streak) => (
                          <g
                            class="batten-cosmos-item"
                            data-visible={streak.rank < cosmosProfile().fastCount ? "true" : "false"}
                          >
                            <rect
                              class={`batten-dither-star batten-dither-px--${streak.tone}`}
                              x={streak.x}
                              y={streak.y}
                              width={streak.headSize}
                              height={streak.headSize}
                              style={{
                                "--s-opacity": String(streak.opacity),
                                "--s-dur": `${streak.twinkleDurationSec}s`,
                                "--s-delay": `${streak.twinkleDelaySec}s`,
                              }}
                            />
                            <rect
                              class={`batten-dither-star batten-dither-px--${streak.tone}`}
                              x={streak.x + ditherCosmos.width}
                              y={streak.y}
                              width={streak.headSize}
                              height={streak.headSize}
                              style={{
                                "--s-opacity": String(streak.opacity),
                                "--s-dur": `${streak.twinkleDurationSec}s`,
                                "--s-delay": `${streak.twinkleDelaySec}s`,
                              }}
                            />
                          </g>
                        )}
                      </For>
                    </g>
                    <For each={ditherCosmos.orbiters}>
                      {(orbiter, orbiterIndex) => (
                        <g transform={`translate(${orbiter.cx}, ${orbiter.cy})`}>
                          <g
                            class="batten-cosmos-item"
                            data-visible={orbiter.rank < cosmosProfile().orbiterCount ? "true" : "false"}
                          >
                            <g
                              ref={(node) => {
                                orbiterRefs[orbiterIndex()] = node;
                              }}
                              class="batten-cosmos-orbiter"
                              data-orbiter={orbiter.id}
                              filter="url(#batten-dither-head-blur)"
                              style={{
                                transform: `rotate(${orbiter.phaseFraction * 360}deg) translate3d(${orbiter.orbitRadius}px, 0, 0) rotate(${-(orbiter.phaseFraction * 360)}deg)`,
                              }}
                            >
                              <rect
                                class={`batten-dither-px--${orbiter.tone}`}
                                x={orbiter.size / 2 + 1}
                                y={-0.5}
                                width={1.5}
                                height={1}
                                opacity={0.34}
                              />
                              <rect
                                class={`batten-dither-px--${orbiter.tone}`}
                                x={-orbiter.size / 2}
                                y={-orbiter.size / 2}
                                width={orbiter.size}
                                height={orbiter.size}
                                opacity={0.96}
                              />
                            </g>
                          </g>
                        </g>
                      )}
                    </For>
                  </svg>
                </div>
                <For each={effortOptions()}>
                  {(_option, dotIndex) => {
                    const dotRatio = () =>
                      maxEffortIndex() > 0 ? dotIndex() / maxEffortIndex() : 0;
                    const showDot = () => dotRatio() > displayRatio() + 0.03;
                    return (
                      <Show when={showDot()}>
                        <span
                          style={{
                            left: `calc(14px + (100% - 28px) * ${dotRatio()})`,
                          }}
                          class="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-1 h-1 rounded-pill bg-muted/55 pointer-events-none"
                        />
                      </Show>
                    );
                  }}
                </For>
                <span
                  style={{ left: `calc(14px + (100% - 28px) * ${displayRatio()})` }}
                  class={`batten-effort-thumb absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-pill pointer-events-none${
                    dragRatio() === null ? " batten-effort-thumb--smooth" : ""
                  }`}
                />
                <input
                  type="range"
                  min="0"
                  max={String(maxEffortIndex())}
                  step="1"
                  value={activeEffortIndex()}
                  aria-label="Reasoning effort"
                  aria-valuetext={activeEffortLabel()}
                  onInput={(event) => handleEffortIndex(Number(event.currentTarget.value))}
                  class="absolute inset-0 w-full h-full opacity-0 pointer-events-none m-0"
                />
              </div>
            </div>
          </Show>

          <div class="flex items-center justify-between gap-1.5">
            <button
              type="button"
              aria-label="Select permissions"
              title={`Permissions: ${activePermissionLabel()}`}
              onClick={() => setPanel("permissions")}
              class={`flex-1 h-7 rounded-pill px-2.5 flex items-center justify-center gap-1.5 text-[11.5px] leading-none font-medium transition-colors ${
                battenStore.state.selectedMode === "accept-edits"
                  ? "bg-warn/10 text-warn hover:bg-warn/15"
                  : battenStore.state.selectedMode === "plan"
                    ? "bg-surface-2 text-info hover:bg-surface-hover"
                    : "bg-surface-2/70 text-muted hover:text-fg hover:bg-surface-2"
              }`}
            >
              <ShieldIcon class="w-3.5 h-3.5 shrink-0" />
              <span class="batten-truncate-baseline leading-none">
                Permissions <span class="text-subtle font-normal">({activePermissionLabel()})</span>
              </span>
            </button>

            <button
              type="button"
              aria-label="View usage"
              title={usageButtonTooltip()}
              data-quota-level={activeQuotaIndicator()?.level ?? "ok"}
              onClick={() =>
                openUsagePanel("main", battenStore.state.selectedProfileId || "all")
              }
              class={`h-7 rounded-pill px-2.5 flex items-center justify-center gap-1.5 text-[11.5px] leading-none font-medium shrink-0 transition-colors bg-surface-2/70 hover:bg-surface-2 ${
                activeQuotaIndicator()?.level === "critical"
                  ? "text-bad"
                  : activeQuotaIndicator()?.level === "warn"
                    ? "text-warn"
                    : "text-muted hover:text-fg"
              }`}
            >
              <GaugeIcon class="w-3.5 h-3.5 shrink-0" />
              <span>Usage</span>
            </button>
          </div>
        </div>
      </Show>

      <Show when={panel() === "models"}>
        <div class="p-2 flex flex-col gap-2 flex-1 min-h-0 overflow-hidden">
          <div class="flex items-center justify-between px-1">
            <button
              type="button"
              onClick={() => setPanel("main")}
              class="flex items-center gap-1 text-[12px] font-medium text-muted hover:text-fg transition-colors"
            >
              <ChevronLeftIcon class="w-3.5 h-3.5 shrink-0" />
              <span>Select model</span>
            </button>
            <button
              type="button"
              onClick={() => {
                battenStore.setState("modelPopoverOpen", false);
                battenStore.openSettings("providers");
              }}
              class="text-[11px] font-medium text-fg/80 hover:text-fg hover:bg-surface-2 rounded-control px-1.5 py-0.5 transition-colors"
            >
              Manage
            </button>
          </div>

          <Show
            when={modelChoices().length > 0}
            fallback={
              <div class="px-2.5 py-2 rounded-control bg-surface-2/60 flex items-center justify-between gap-2 text-[12px]">
                <span class="text-muted">No ready AI providers</span>
                <button
                  type="button"
                  onClick={() => {
                    battenStore.setState("modelPopoverOpen", false);
                    battenStore.openSettings("providers");
                  }}
                  class="text-fg font-medium hover:opacity-80 transition-opacity shrink-0"
                >
                  Connect
                </button>
              </div>
            }
          >
            <div class="flex items-center gap-1.5">
              <div class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-2.5 flex items-center gap-1.5 focus-within:border-fg">
                <SearchIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                <input
                  ref={modelSearchRef}
                  type="text"
                  aria-label="Search models"
                  value={modelQuery()}
                  onInput={(event) => setModelQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && modelQuery().length > 0) {
                      event.stopPropagation();
                      setModelQuery("");
                    }
                  }}
                  placeholder="Search models..."
                  class="flex-1 min-w-0 bg-transparent text-[12px] text-fg placeholder:text-subtle focus:outline-none focus-visible:outline-none"
                />
                <Show when={modelQuery().length > 0}>
                  <button
                    type="button"
                    aria-label="Clear model search"
                    onClick={() => {
                      setModelQuery("");
                      modelSearchRef?.focus();
                    }}
                    class="w-4 h-4 rounded-control text-muted hover:text-fg flex items-center justify-center shrink-0"
                  >
                    <CloseIcon class="w-3 h-3" />
                  </button>
                </Show>
              </div>
              <button
                type="button"
                aria-label="Filter models"
                aria-expanded={filtersOpen()}
                title="Filter models"
                onClick={() => setFiltersOpen(!filtersOpen())}
                class={`h-8 rounded-control flex items-center justify-center shrink-0 transition-colors ${
                  activeFilterCount() > 0 ? "px-2 gap-1" : "w-8"
                } ${
                  activeFilterCount() > 0
                    ? "bg-action text-action-fg"
                    : "text-muted hover:text-fg hover:bg-surface-2"
                }`}
              >
                <SlidersIcon class="w-3.5 h-3.5" />
                <Show when={activeFilterCount() > 0}>
                  <span class="font-mono text-[11px] font-medium leading-none tabular-nums">
                    {activeFilterCount()}
                  </span>
                </Show>
              </button>
            </div>

            <Show when={filtersOpen()}>
              <div class="rounded-control bg-surface-2/60 px-2 py-1.5 flex flex-col gap-1.5">
                <Show when={providerFilterOptions().length > 1}>
                  <div class="flex flex-col gap-1">
                    <div class="flex items-center justify-between px-0.5">
                      <span class="text-[11px] font-medium text-subtle">Provider</span>
                      <Show when={hasActiveModelFilter()}>
                        <button
                          type="button"
                          onClick={resetModelFilters}
                          class="text-[11px] font-medium text-muted hover:text-fg transition-colors"
                        >
                          Reset
                        </button>
                      </Show>
                    </div>
                    <div
                      ref={(node) => {
                        providerTabsContainer = node;
                        queueMicrotask(syncProviderTabsFade);
                      }}
                      onScroll={syncProviderTabsFade}
                      onWheel={handleStripWheel}
                      data-fade-left={providerTabsFadeLeft() ? "true" : "false"}
                      data-fade-right={providerTabsFadeRight() ? "true" : "false"}
                      class="batten-scroll-strip flex flex-nowrap overflow-x-auto items-center gap-1"
                    >
                      <button
                        type="button"
                        aria-pressed={selectedProviderFilter() === "all"}
                        onClick={(event) => {
                          setSelectedProviderFilter("all");
                          event.currentTarget.scrollIntoView({
                            behavior: "smooth",
                            inline: "nearest",
                            block: "nearest",
                          });
                        }}
                        class={`h-6 px-2.5 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                          selectedProviderFilter() === "all"
                            ? "bg-action text-action-fg"
                            : "bg-surface hover:bg-surface-hover text-muted hover:text-fg"
                        }`}
                      >
                        All
                      </button>
                      <For each={providerFilterOptions()}>
                        {(provider) => {
                          const isActive = () => selectedProviderFilter() === provider.id;
                          return (
                            <button
                              type="button"
                              title={provider.name}
                              aria-pressed={isActive()}
                              onClick={(event) => {
                                setSelectedProviderFilter(provider.id);
                                event.currentTarget.scrollIntoView({
                                  behavior: "smooth",
                                  inline: "nearest",
                                  block: "nearest",
                                });
                              }}
                              class={`h-6 px-2 rounded-pill text-[11px] font-medium flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                                isActive()
                                  ? "bg-action text-action-fg"
                                  : "bg-surface hover:bg-surface-hover text-muted hover:text-fg"
                              }`}
                            >
                              <ProviderLogo profile={provider.profile} class="w-3 h-3 shrink-0" />
                              <span>{provider.name}</span>
                            </button>
                          );
                        }}
                      </For>
                    </div>
                  </div>
                </Show>

                <div class="flex flex-col gap-1">
                  <div class="flex items-center justify-between px-0.5">
                    <span class="text-[11px] font-medium text-subtle">Capabilities</span>
                    <Show when={providerFilterOptions().length <= 1 && hasActiveModelFilter()}>
                      <button
                        type="button"
                        onClick={resetModelFilters}
                        class="text-[11px] font-medium text-muted hover:text-fg transition-colors"
                      >
                        Reset
                      </button>
                    </Show>
                  </div>
                  <div class="flex flex-nowrap items-center gap-1 overflow-x-auto batten-scroll-strip">
                    <button
                      type="button"
                      aria-pressed={filterReasoning()}
                      onClick={() => setFilterReasoning(!filterReasoning())}
                      class={`h-6 px-2.5 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                        filterReasoning()
                          ? "bg-surface-hover text-fg ring-1 ring-fg/25"
                          : "bg-surface hover:bg-surface-hover text-muted hover:text-fg"
                      }`}
                    >
                      Reasoning
                    </button>
                    <button
                      type="button"
                      aria-pressed={filterImages()}
                      onClick={() => setFilterImages(!filterImages())}
                      class={`h-6 px-2.5 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                        filterImages()
                          ? "bg-surface-hover text-fg ring-1 ring-fg/25"
                          : "bg-surface hover:bg-surface-hover text-muted hover:text-fg"
                      }`}
                    >
                      Images
                    </button>
                    <button
                      type="button"
                      aria-pressed={filterLocal()}
                      onClick={() => setFilterLocal(!filterLocal())}
                      class={`h-6 px-2.5 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                        filterLocal()
                          ? "bg-surface-hover text-fg ring-1 ring-fg/25"
                          : "bg-surface hover:bg-surface-hover text-muted hover:text-fg"
                      }`}
                    >
                      Local
                    </button>
                  </div>
                </div>
              </div>
            </Show>

            <Show
              when={filteredModelGroups().length > 0}
              fallback={
                <div class="px-2.5 py-3 rounded-control bg-surface-2/60 flex items-center justify-between gap-2 text-[12px]">
                  <span class="text-muted">No models match your filters</span>
                  <button
                    type="button"
                    onClick={resetModelFilters}
                    class="text-fg font-medium hover:opacity-80 transition-opacity shrink-0"
                  >
                    Reset filters
                  </button>
                </div>
              }
            >
              <div ref={modelListRef} class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pt-0.5">
                <Show when={quickSwitchModels().length > 0}>
                  <div data-model-recent-group="true" class="flex flex-col gap-0.5 pb-1">
                    <div class="px-2 py-1 text-[11px] font-medium text-subtle">
                      Recent
                    </div>
                    <For each={quickSwitchModels()}>
                      {(choice) => (
                        <button
                          type="button"
                          data-recent-model={`${choice.profileId}:${choice.model}`}
                          onClick={() => handleSelectModel(choice)}
                          class="w-full px-2 py-1.5 rounded-control flex items-center justify-between gap-2 text-left text-fg hover:bg-surface-2 transition-colors"
                        >
                          <span class="flex items-center gap-2 min-w-0">
                            <ProviderLogo
                              profile={choice.profile}
                              class="w-3.5 h-3.5 text-muted shrink-0"
                            />
                            <span class="text-[12.5px] truncate min-w-0">
                              {choice.modelName}
                            </span>
                          </span>
                          <span class="text-[11px] text-muted shrink-0">
                            {choice.label}
                          </span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
                <For each={filteredModelGroups()}>
                  {(group) => (
                    <div data-provider-group={group.profileId} class="flex flex-col gap-0.5">
                      <div class="px-2 py-1 flex items-center justify-between gap-2">
                        <span class="flex items-center gap-2 min-w-0">
                          <ProviderLogo
                            profile={group.profile}
                            class="w-3.5 h-3.5 text-muted shrink-0"
                          />
                          <span class="text-[11.5px] font-medium text-muted truncate">
                            {group.providerName}
                          </span>
                        </span>
                        <div class="flex items-center gap-1.5 shrink-0">
                          <Show
                            when={(() => {
                              const summary = resolveProviderQuotaSummary(
                                battenStore.state.usageReport,
                                group.profileId,
                              );
                              return summary?.status === "available" && summary.lowestPercent !== null
                                ? summary
                                : null;
                            })()}
                            fallback={
                              <Show
                                when={
                                  !battenStore.state.usageReport &&
                                  battenStore.state.usageLoading &&
                                  (group.profile.driver === "acp" ||
                                    group.profile.driver === "codex-rpc" ||
                                    group.profile.id.toLowerCase().includes("openmath"))
                                }
                              >
                                <span
                                  aria-hidden="true"
                                  data-quota-skeleton="true"
                                  class="h-3.5 w-9 rounded-pill bg-surface-2 animate-pulse shrink-0"
                                />
                              </Show>
                            }
                          >
                            {(summary) => (
                              <button
                                type="button"
                                aria-label={`View ${group.providerName} usage`}
                                title={`${summary().lowestPercent}% left (${group.providerName})`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  openUsagePanel("models", group.profileId);
                                }}
                                class={`rounded-pill px-1.5 py-0.5 hover:bg-surface-2 inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums transition-colors ${
                                  summary().tone === "bad"
                                    ? "text-bad font-medium"
                                    : summary().tone === "warn"
                                      ? "text-warn font-medium"
                                      : "text-muted"
                                }`}
                              >
                                <QuotaRing
                                  percent={summary().lowestPercent!}
                                  tone={summary().tone}
                                  size={12}
                                />
                                <span>{summary().lowestPercent}%</span>
                              </button>
                            )}
                          </Show>
                        </div>
                      </div>
                      <For each={group.models}>
                        {(choice) => {
                          const isSelected = () =>
                            battenStore.state.selectedProfileId === choice.profileId &&
                            battenStore.state.selectedModel === choice.model;
                          return (
                            <button
                              type="button"
                              data-selected-model={isSelected() ? "true" : undefined}
                              onClick={() => handleSelectModel(choice)}
                              class={`w-full pl-[30px] pr-2.5 py-1.5 rounded-control flex items-center justify-between gap-2 text-left transition-colors ${
                                isSelected()
                                  ? "bg-surface-hover text-fg"
                                  : "text-fg hover:bg-surface-2"
                              }`}
                            >
                              <span
                                class={`text-[12.5px] truncate min-w-0 ${
                                  isSelected() ? "font-medium" : ""
                                }`}
                              >
                                {choice.modelName}
                              </span>
                              <span class="w-3.5 h-3.5 flex items-center justify-center shrink-0">
                                <Show when={isSelected()}>
                                  <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                                </Show>
                              </span>
                            </button>
                          );
                        }}
                      </For>
                    </div>
                  )}
                </For>
              </div>
              <div class="pt-1 mt-0.5">
                <button
                  type="button"
                  onClick={() => openUsagePanel("models", "all")}
                  class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center justify-between gap-2 text-[12px] font-medium text-muted hover:text-fg transition-colors"
                >
                  <span class="flex items-center gap-2">
                    <GaugeIcon class="w-3.5 h-3.5 shrink-0" />
                    <span>View Usage</span>
                  </span>
                  <ChevronRightIcon class="w-3.5 h-3.5 shrink-0" />
                </button>
              </div>
            </Show>
          </Show>
        </div>
      </Show>

      <Show when={panel() === "usage"}>
        <div class="p-3 flex flex-col gap-3 flex-1 min-h-0 overflow-hidden">
          <div class="flex items-center justify-between gap-2 px-1">
            <button
              type="button"
              onClick={() => setPanel(usageReturnPanel())}
              class="flex items-center gap-1 text-[12px] font-medium text-muted hover:text-fg transition-colors"
            >
              <ChevronLeftIcon class="w-3.5 h-3.5 shrink-0" />
              <span>Usage</span>
            </button>
            <div class="flex items-center gap-1">
              <button
                type="button"
                aria-label="Refresh usage"
                title="Refresh usage"
                onClick={() => void battenStore.refreshUsage(battenStore.state.usageWindow, true)}
                class="w-6 h-6 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
              >
                <RetryIcon
                  class={`w-3.5 h-3.5 ${battenStore.state.usageLoading ? "animate-spin" : ""}`}
                />
              </button>
              <button
                type="button"
                onClick={() => {
                  battenStore.setState("modelPopoverOpen", false);
                  battenStore.openSettings("usage");
                }}
                class="text-[11px] font-medium text-fg/80 hover:text-fg hover:bg-surface-2 rounded-control px-1.5 py-0.5 transition-colors whitespace-nowrap"
              >
                Details
              </button>
            </div>
          </div>

          <Show when={usageSummaries().length > 1}>
            <div
              ref={(node) => {
                usageTabsContainer = node;
                queueMicrotask(syncUsageTabsFade);
              }}
              onScroll={syncUsageTabsFade}
              data-fade-left={usageTabsFadeLeft() ? "true" : "false"}
              data-fade-right={usageTabsFadeRight() ? "true" : "false"}
              class="batten-scroll-strip flex flex-nowrap overflow-x-auto items-center gap-1 px-1 pb-0.5 shrink-0"
            >
              <button
                type="button"
                aria-pressed={usageFocusProfileId() === "all"}
                onClick={(event) => {
                  setUsageFocusProfileId("all");
                  event.currentTarget.scrollIntoView({
                    behavior: "smooth",
                    inline: "nearest",
                    block: "nearest",
                  });
                }}
                class={`h-6 px-2.5 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  usageFocusProfileId() === "all"
                    ? "bg-action text-action-fg"
                    : "bg-surface-2 hover:bg-surface-hover text-muted hover:text-fg"
                }`}
              >
                All
              </button>
              <For each={usageSummaries()}>
                {(summary) => {
                  const isFocused = () => usageFocusProfileId() === summary.profileId;
                  return (
                    <button
                      type="button"
                      aria-pressed={isFocused()}
                      onClick={(event) => {
                        setUsageFocusProfileId(summary.profileId);
                        event.currentTarget.scrollIntoView({
                          behavior: "smooth",
                          inline: "nearest",
                          block: "nearest",
                        });
                      }}
                      class={`h-6 px-2 rounded-pill text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                        isFocused()
                          ? "bg-action text-action-fg"
                          : "bg-surface-2 hover:bg-surface-hover text-muted hover:text-fg"
                      }`}
                    >
                      {formatShortProviderLabel(summary.displayName)}
                    </button>
                  );
                }}
              </For>
            </div>
          </Show>

          <div class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 px-0.5 pb-0.5">
            <Show
              when={visibleUsageSummaries().length > 0}
              fallback={
                <Show
                  when={battenStore.state.usageLoading || !battenStore.state.usageReport}
                  fallback={
                    <div class="rounded-control bg-surface-2/60 p-3 flex flex-col gap-2 text-[12px]">
                      <span class="text-muted">
                        No usage recorded yet.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          battenStore.setState("modelPopoverOpen", false);
                          battenStore.openSettings("usage");
                        }}
                        class="self-start text-fg font-medium hover:opacity-80 transition-opacity"
                      >
                        Open Usage in Settings
                      </button>
                    </div>
                  }
                >
                  <div
                    data-usage-loading="true"
                    aria-busy="true"
                    class="rounded-control bg-surface-2/50 p-3 flex flex-col gap-3"
                  >
                    <span class="batten-shimmer-text text-[12px] font-medium">
                      Loading usage
                    </span>
                    <div class="flex flex-col gap-2.5">
                      <div class="flex items-center justify-between gap-3">
                        <div class="flex flex-col gap-1.5 flex-1 min-w-0">
                          <div class="h-3 w-24 rounded-pill bg-surface-hover animate-pulse" />
                          <div class="h-2.5 w-16 rounded-pill bg-surface-hover/80 animate-pulse" />
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                          <div class="h-3 w-12 rounded-pill bg-surface-hover animate-pulse" />
                          <div class="w-[18px] h-[18px] rounded-pill bg-surface-hover animate-pulse" />
                        </div>
                      </div>
                      <div class="flex items-center justify-between gap-3">
                        <div class="flex flex-col gap-1.5 flex-1 min-w-0">
                          <div class="h-3 w-28 rounded-pill bg-surface-hover animate-pulse" />
                          <div class="h-2.5 w-20 rounded-pill bg-surface-hover/80 animate-pulse" />
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                          <div class="h-3 w-12 rounded-pill bg-surface-hover animate-pulse" />
                          <div class="w-[18px] h-[18px] rounded-pill bg-surface-hover animate-pulse" />
                        </div>
                      </div>
                    </div>
                  </div>
                </Show>
              }
            >
              <For each={visibleUsageSummaries()}>
                {(summary) => {
                  const matchedProfile = () =>
                    (battenStore.state.providers?.profiles ?? []).find(
                      (entry) => entry.id === summary.profileId,
                    ) ?? null;
                  return (
                    <div class="flex flex-col gap-3">
                      <div class="flex items-center justify-between gap-2">
                        <span class="flex items-center gap-1.5 min-w-0">
                          <ProviderLogo
                            profile={matchedProfile() ?? undefined}
                            brand={matchedProfile() ? undefined : resolveBrandFromId(summary.profileId)}
                            class="w-3.5 h-3.5 text-fg shrink-0"
                          />
                          <span class="text-[12px] font-semibold text-fg truncate">
                            {summary.displayName}
                          </span>
                        </span>
                        <Show when={summary.planLabel}>
                          <span class="text-[10.5px] text-subtle truncate max-w-[120px]">
                            {summary.planLabel}
                          </span>
                        </Show>
                      </div>

                      <Show
                        when={summary.status === "available" && summary.groups.length > 0}
                        fallback={
                          <Show
                            when={summary.turns > 0}
                            fallback={
                              <div class="rounded-control bg-surface-2/60 px-3 py-2.5 flex flex-col gap-1.5 text-[11.5px]">
                                <span class="text-muted">
                                  {summary.reason || "No usage recorded yet."}
                                </span>
                                <Show when={summary.reason?.includes("OPENMATHOS_PLATFORM_KEY")}>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      battenStore.setState("modelPopoverOpen", false);
                                      battenStore.openSettings("providers");
                                    }}
                                    class="self-start text-fg font-medium hover:opacity-80 transition-opacity"
                                  >
                                    Add platform key
                                  </button>
                                </Show>
                                <Show when={!summary.reason?.includes("OPENMATHOS_PLATFORM_KEY")}>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      battenStore.setState("modelPopoverOpen", false);
                                      battenStore.openSettings("usage");
                                    }}
                                    class="self-start text-fg font-medium hover:opacity-80 transition-opacity"
                                  >
                                    Open Usage
                                  </button>
                                </Show>
                              </div>
                            }
                          >
                            <div class="flex flex-col gap-2">
                              <div class="grid grid-cols-2 gap-1.5">
                                <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex flex-col gap-0.5 min-w-0">
                                  <span class="text-[10.5px] text-subtle">Tokens</span>
                                  <span class="font-mono text-[12px] font-medium text-fg tabular-nums truncate">
                                    {formatCompactCount(summary.totalTokens)}
                                  </span>
                                  <span class="font-mono text-[10px] text-muted tabular-nums truncate">
                                    {formatCompactCount(summary.inputTokens)} in, {formatCompactCount(summary.outputTokens)} out
                                  </span>
                                </div>
                                <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex flex-col gap-0.5 min-w-0">
                                  <span class="text-[10.5px] text-subtle">Turns</span>
                                  <span class="font-mono text-[12px] font-medium text-fg tabular-nums">
                                    {summary.turns}
                                  </span>
                                </div>
                                <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex flex-col gap-0.5 min-w-0">
                                  <span class="text-[10.5px] text-subtle">Share</span>
                                  <span class="font-mono text-[12px] font-medium text-fg tabular-nums">
                                    {summary.sharePercent > 0 && summary.sharePercent < 0.1
                                      ? "<0.1%"
                                      : `${summary.sharePercent.toFixed(1).replace(/\.0$/, "")}%`}
                                  </span>
                                </div>
                                <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex flex-col gap-0.5 min-w-0">
                                  <span class="text-[10.5px] text-subtle">Avg latency</span>
                                  <span class="font-mono text-[12px] font-medium text-fg tabular-nums">
                                    {summary.totalTokens > 0
                                      ? formatAverageDuration(summary.avgDurationMs)
                                      : "n/a"}
                                  </span>
                                </div>
                              </div>
                              <Show when={summary.topModels.length > 0}>
                                <div class="flex flex-col gap-1.5 px-0.5">
                                  <span class="text-[10.5px] font-medium text-subtle">Top models</span>
                                  <For each={summary.topModels}>
                                    {(modelEntry) => (
                                      <div class="flex items-center justify-between gap-2 text-[11.5px]">
                                        <span class="text-muted truncate min-w-0">
                                          {formatModelDisplayName(modelEntry.model)}
                                        </span>
                                        <span class="font-mono text-[11px] text-subtle tabular-nums shrink-0">
                                          {formatCompactCount(modelEntry.totalTokens)}
                                        </span>
                                      </div>
                                    )}
                                  </For>
                                </div>
                              </Show>
                              <Show when={summary.reason}>
                                <div class="flex items-baseline justify-between gap-2 px-0.5 pt-0.5 text-[11px] leading-snug">
                                  <span class="text-subtle min-w-0">{summary.reason}</span>
                                  <Show when={summary.reason?.includes("OPENMATHOS_PLATFORM_KEY")}>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        battenStore.setState("modelPopoverOpen", false);
                                        battenStore.openSettings("providers");
                                      }}
                                      class="text-fg font-medium hover:opacity-80 transition-opacity shrink-0 whitespace-nowrap"
                                    >
                                      Add key
                                    </button>
                                  </Show>
                                </div>
                              </Show>
                            </div>
                          </Show>
                        }
                      >
                        <div class="flex flex-col gap-3.5">
                          <For each={summary.groups}>
                            {(group) => (
                              <div class="flex flex-col gap-2">
                                <Show when={group.groupLabel}>
                                  <span class="text-[12px] font-medium text-fg">
                                    {group.groupLabel}
                                  </span>
                                </Show>
                                <div class="flex flex-col gap-2.5">
                                  <For each={group.buckets}>
                                    {(bucket) => (
                                      <div class="flex items-center justify-between gap-3">
                                        <div class="flex flex-col min-w-0 leading-snug gap-1">
                                          <span class="text-[12px] text-muted truncate">
                                            {bucket.label}
                                          </span>
                                          <Show when={bucket.resetText}>
                                            <span class="text-[11px] text-subtle">
                                              {bucket.resetText}
                                            </span>
                                          </Show>
                                        </div>
                                        <div class="flex items-center gap-2 shrink-0">
                                          <span
                                            class={`text-[12px] font-mono tabular-nums whitespace-nowrap ${
                                              bucket.tone === "bad"
                                                ? "text-bad font-medium"
                                                : bucket.tone === "warn"
                                                  ? "text-warn font-medium"
                                                  : "text-muted"
                                            }`}
                                          >
                                            {bucket.remainingPercent}% left
                                          </span>
                                          <QuotaRing
                                            percent={bucket.remainingPercent}
                                            tone={bucket.tone}
                                            size={18}
                                          />
                                        </div>
                                      </div>
                                    )}
                                  </For>
                                </div>
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </Show>
          </div>
        </div>
      </Show>

      <Show when={panel() === "permissions"}>
        <div class="p-1.5 flex flex-col gap-0.5">
          <div class="flex items-center px-1.5 py-1">
            <button
              type="button"
              onClick={() => setPanel("main")}
              class="flex items-center gap-1 text-[12px] font-medium text-muted hover:text-fg transition-colors"
            >
              <ChevronLeftIcon class="w-3.5 h-3.5 shrink-0" />
              <span>Permissions</span>
            </button>
          </div>
          <For each={PERMISSION_OPTIONS}>
            {(option) => {
              const isSelected = () => battenStore.state.selectedMode === option.mode;
              return (
                <button
                  type="button"
                  onClick={() => {
                    battenStore.setState("selectedMode", option.mode);
                    setPanel("main");
                  }}
                  class={`w-full px-2.5 py-2 rounded-control flex items-center justify-between gap-2 text-left transition-colors ${
                    isSelected()
                      ? "bg-surface-hover text-fg"
                      : "hover:bg-surface-2"
                  }`}
                >
                  <span class="flex items-start gap-2.5 min-w-0">
                    <span class={`pt-0.5 ${option.danger ? "text-warn" : "text-muted"}`}>
                      {renderPermissionIcon(option.mode)}
                    </span>
                    <span class="flex flex-col min-w-0">
                      <span
                        class={`text-[12.5px] ${
                          option.danger ? "text-warn font-medium" : isSelected() ? "font-medium text-fg" : "text-fg"
                        }`}
                      >
                        {option.label}
                      </span>
                      <span class="text-[11px] text-subtle">{option.description}</span>
                    </span>
                  </span>
                  <Show when={isSelected()}>
                    <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                  </Show>
                </button>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}

const SEARCH_KIND_LABELS: Record<string, string> = {
  assistant_message: "Reply",
  user_message: "Message",
  handoff_checkpoint: "Handoff",
  file_diff: "Diff",
  tool_call: "Tool",
  tool_result: "Result",
  approval: "Approval",
  system_note: "Note",
};

const SETTINGS_SEARCH_ITEMS: Array<{
  id: string;
  tab: SettingsTab;
  scrollTarget?: string;
  label: string;
  keywords: string;
}> = [
  { id: "providers", tab: "providers", label: "Providers", keywords: "provider model api key antigravity codex claude ollama openai local" },
  { id: "usage", tab: "usage", label: "Usage", keywords: "usage tokens billing quota limits turns activity latency share" },
  { id: "mcp", tab: "mcp", label: "MCP & Tools", keywords: "mcp tools sync drift config servers loupe" },
  { id: "permissions", tab: "permissions", label: "Permissions", keywords: "permissions approval rules always allow guard safety" },
  { id: "environments", tab: "environments", label: "Environments", keywords: "environments shell python tools env vars" },
  { id: "project", tab: "project", label: "Project & Budget", keywords: "project budget agents.md instructions context" },
  { id: "general", tab: "general", label: "General", keywords: "general permissions approval mode full access checks verify workspace folder default effort" },
  { id: "remote-access", tab: "general", scrollTarget: "settings-remote-access", label: "Remote access / Connections", keywords: "remote access connections pairing qr lan tailscale mobile" },
  { id: "automation", tab: "general", scrollTarget: "settings-automation", label: "Checks & Verification", keywords: "checks verification verify.toml auto-run automation" },
  { id: "appearance", tab: "appearance", label: "Appearance", keywords: "appearance theme light dark system" },
  { id: "notifications", tab: "notifications", label: "Notifications", keywords: "notifications alerts desktop browser sound" },
  { id: "shortcuts", tab: "shortcuts", label: "Keyboard shortcuts", keywords: "keyboard shortcuts hotkeys keybindings rebind" },
  { id: "storage", tab: "storage", label: "Data & Storage", keywords: "storage archived threads export compact sqlite daemon health guard latency" },
];

export function CommandPalette() {
  let dialogRef: HTMLDialogElement | undefined;
  let searchInputRef: HTMLInputElement | undefined;
  let ignorePalettePointerHover = false;
  const [query, setQuery] = createSignal("");
  const [searchHits, setSearchHits] = createSignal<SearchHit[]>([]);
  const [activeIndex, setActiveIndex] = createSignal(0);

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    if (battenStore.state.cmdkOpen) {
      ignorePalettePointerHover = false;
      setQuery("");
      setSearchHits([]);
      setActiveIndex(0);
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
      queueMicrotask(() => {
        searchInputRef?.focus();
      });
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  createEffect(() => {
    void query();
    setActiveIndex(0);
  });

  createEffect(() => {
    const trimmed = query().trim();
    if (trimmed.length < 2) {
      setSearchHits([]);
      return;
    }
    let cancelled = false;
    void searchNodes(trimmed)
      .then((response) => {
        if (!cancelled) {
          setSearchHits(response.hits.slice(0, 6));
        }
      })
      .catch(() => {});
    onCleanup(() => {
      cancelled = true;
    });
  });

  const matchingThreads = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return battenStore.state.threads
      .filter((entry) => !needle || entry.title.toLowerCase().includes(needle))
      .sort((left, right) => {
        if (Boolean(left.archived) !== Boolean(right.archived)) {
          return left.archived ? 1 : -1;
        }
        return 0;
      })
      .slice(0, 5);
  });

  const uniqueProjects = createMemo(() => {
    const map = new Map<string, number>();
    for (const thread of battenStore.state.threads) {
      const displayDir = resolveProjectDisplayDirectory(thread.workingDirectory);
      map.set(displayDir, (map.get(displayDir) ?? 0) + 1);
    }
    const needle = query().trim().toLowerCase();
    return Array.from(map.entries()).filter(
      ([directory]) => !needle || directory.toLowerCase().includes(needle),
    );
  });

  const paletteCommands = createMemo(() => {
    const hasActiveThread = Boolean(battenStore.state.activeThreadId);
    const hasNodes = battenStore.state.nodes.length > 0;
    const allCommands = [
      {
        id: "new-thread",
        label: "New thread",
        hint: formatBindingForDisplay(resolveShortcut("newThread", battenStore.state.settings.keybindings)),
        disabled: false,
        icon: () => <PlusIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => battenStore.openNewThread(),
      },
      {
        id: "choose-folder",
        label: "Choose project folder",
        hint: "",
        disabled: false,
        icon: () => <FolderIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => {
          void battenStore.pickWorkspaceFolder().then((outcome) => {
            if (outcome === "remote_fallback") {
              battenStore.openManualFolderModal("new-thread");
            }
          });
        },
      },
      {
        id: "fork-thread",
        label: "Fork thread in current folder",
        hint: "",
        disabled: !hasActiveThread || !hasNodes,
        icon: () => <ForkIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => {
          if (battenStore.state.activeThreadId) {
            void battenStore.handleQuickFork({
              threadId: battenStore.state.activeThreadId,
              workspaceMode: "current",
            });
          }
        },
      },
      {
        id: "fork-thread-worktree",
        label: "Fork thread in new Git worktree",
        hint: "",
        disabled:
          !hasActiveThread ||
          !hasNodes ||
          Boolean(
            battenStore.state.threads.find(
              (entry) => entry.id === battenStore.state.activeThreadId,
            ) &&
              battenStore.isScratchDirectory(
                battenStore.state.threads.find(
                  (entry) => entry.id === battenStore.state.activeThreadId,
                )!.workingDirectory,
              ),
          ),
        icon: () => <ForkIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => {
          if (battenStore.state.activeThreadId) {
            void battenStore.handleQuickFork({
              threadId: battenStore.state.activeThreadId,
              workspaceMode: "auto-worktree",
            });
          }
        },
      },
      {
        id: "code-review",
        label: "Run code review",
        hint: "/review",
        disabled: !hasActiveThread,
        icon: () => <CheckIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => {
          if (battenStore.state.activeThreadId) {
            battenStore.openInspectorTab("diff");
            void battenStore.triggerCritic(battenStore.state.activeThreadId);
          }
        },
      },
      {
        id: "settings",
        label: "Open Settings",
        hint: "",
        disabled: false,
        icon: () => <SettingsIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => battenStore.openSettings(),
      },
    ];
    const needle = query().trim().toLowerCase();
    const matchedCommands = allCommands.filter(
      (command) =>
        !needle ||
        command.label.toLowerCase().includes(needle) ||
        command.hint.toLowerCase().includes(needle),
    );
    if (!needle) {
      return matchedCommands;
    }
    const matchedSettings = SETTINGS_SEARCH_ITEMS.filter((item) => {
      const fullLabel = `settings: ${item.label}`.toLowerCase();
      return (
        fullLabel.includes(needle) ||
        item.keywords.toLowerCase().includes(needle)
      );
    }).map((item) => ({
      id: `settings-${item.id}`,
      label: `Settings: ${item.label}`,
      hint: "Settings",
      disabled: false,
      icon: () => <SettingsIcon class="w-3.5 h-3.5 text-muted" />,
      run: () => {
        if (item.scrollTarget) {
          battenStore.setState("settingsScrollTarget", item.scrollTarget);
        }
        battenStore.openSettings(item.tab);
      },
    }));
    return [...matchedCommands, ...matchedSettings];
  });

  const closePalette = () => battenStore.setState("cmdkOpen", false);

  const selectableItems = createMemo(() => {
    const items: Array<{ key: string; run: () => void }> = [];
    for (const thread of matchingThreads()) {
      items.push({
        key: `thread:${thread.id}`,
        run: () => {
          closePalette();
          void battenStore.openThread(thread.id);
        },
      });
    }
    for (const hit of searchHits()) {
      items.push({
        key: `hit:${hit.threadId}:${hit.nodeId}`,
        run: () => {
          closePalette();
          void battenStore.openThread(hit.threadId, { branchId: hit.branchId });
        },
      });
    }
    for (const [directory] of uniqueProjects()) {
      items.push({
        key: `project:${directory}`,
        run: () => {
          closePalette();
          battenStore.openNewThread(directory);
        },
      });
    }
    for (const command of paletteCommands()) {
      if (!command.disabled) {
        items.push({
          key: `cmd:${command.id}`,
          run: () => {
            closePalette();
            command.run();
          },
        });
      }
    }
    return items;
  });

  const indexByKey = createMemo(() => {
    const map = new Map<string, number>();
    selectableItems().forEach((item, index) => {
      map.set(item.key, index);
    });
    return map;
  });

  createEffect(() => {
    const count = selectableItems().length;
    if (count === 0) {
      setActiveIndex(0);
    } else if (activeIndex() >= count) {
      setActiveIndex(count - 1);
    }
  });

  const handleSearchKeyDown = (event: KeyboardEvent) => {
    const items = selectableItems();
    if (event.key === "ArrowDown" && items.length > 0) {
      event.preventDefault();
      ignorePalettePointerHover = true;
      const next = (activeIndex() + 1) % items.length;
      setActiveIndex(next);
      dialogRef?.querySelector(`[data-cmdk-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (event.key === "ArrowUp" && items.length > 0) {
      event.preventDefault();
      ignorePalettePointerHover = true;
      const next = (activeIndex() - 1 + items.length) % items.length;
      setActiveIndex(next);
      dialogRef?.querySelector(`[data-cmdk-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (event.key === "Enter" && items.length > 0) {
      event.preventDefault();
      const selected = items[activeIndex()] ?? items[0];
      selected?.run();
    }
  };

  createEffect(() => {
    if (!dialogRef || !battenStore.state.cmdkOpen) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closePalette);
    onCleanup(cleanup);
  });

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-label="Command palette"
      onClose={() => closePalette()}
      class="m-auto w-[560px] max-w-[calc(100vw-32px)] max-h-[calc(100dvh-48px)] rounded-plate bg-glass-bg backdrop-blur-[14px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-0 text-fg overflow-hidden"
    >
      <div class="px-4 py-3 bg-surface/60 flex items-center justify-between gap-3">
        <div class="flex items-center gap-2.5 flex-1">
          <SearchIcon class="w-4 h-4 text-muted shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            role="searchbox"
            aria-label="Search threads, projects, or commands"
            autofocus
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search threads, projects, or commands..."
            class="w-full bg-transparent text-[13.5px] text-fg placeholder:text-subtle focus:outline-none focus-visible:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => closePalette()}
          class="font-mono text-[11px] text-subtle rounded-control bg-surface-2 px-1.5 py-0.5"
        >
          Esc
        </button>
      </div>

      <div
        onPointerMove={() => {
          ignorePalettePointerHover = false;
        }}
        class="p-2 flex flex-col gap-3 h-[420px] max-h-[calc(100dvh-140px)] overflow-y-auto"
      >
        <Show when={query().trim().length > 0 && selectableItems().length === 0}>
          <div class="flex-1 flex items-center justify-center px-3 py-6 text-center text-[12.5px] text-subtle">
            No matching threads, projects, or commands
          </div>
        </Show>

        <Show when={matchingThreads().length > 0 || searchHits().length > 0}>
          <div class="flex flex-col gap-0.5">
            <div class="px-2.5 py-1 text-[11px] font-medium text-subtle">Threads &amp; Messages</div>
            <For each={matchingThreads()}>
              {(thread) => {
                const itemIndex = () => indexByKey().get(`thread:${thread.id}`) ?? -1;
                return (
                  <button
                    type="button"
                    data-cmdk-index={itemIndex()}
                    onMouseEnter={() => {
                      if (!ignorePalettePointerHover && itemIndex() >= 0) {
                        setActiveIndex(itemIndex());
                      }
                    }}
                    onClick={() => {
                      closePalette();
                      void battenStore.openThread(thread.id);
                    }}
                    class={`w-full px-2.5 py-2 rounded-control flex items-baseline justify-between gap-2 text-[13px] text-fg ${
                      thread.archived ? "opacity-65 " : ""
                    }${
                      activeIndex() === itemIndex() ? "bg-surface-hover" : "hover:bg-surface-hover"
                    }`}
                  >
                    <span class="flex items-center gap-2 min-w-0">
                      <span class="batten-truncate-baseline font-medium min-w-0">{thread.title}</span>
                      <Show when={thread.archived}>
                        <span class="rounded-control bg-surface-2 border border-line px-1.5 py-0.5 text-[10.5px] font-medium text-muted shrink-0">
                          Archived
                        </span>
                      </Show>
                    </span>
                    <span class="font-mono text-[11.5px] text-muted shrink-0">
                      {basenameOfPath(resolveProjectDisplayDirectory(thread.workingDirectory))}
                    </span>
                  </button>
                );
              }}
            </For>
            <For each={searchHits()}>
              {(hit) => {
                const itemIndex = () => indexByKey().get(`hit:${hit.threadId}:${hit.nodeId}`) ?? -1;
                return (
                  <button
                    type="button"
                    data-cmdk-index={itemIndex()}
                    onMouseEnter={() => {
                      if (!ignorePalettePointerHover && itemIndex() >= 0) {
                        setActiveIndex(itemIndex());
                      }
                    }}
                    onClick={() => {
                      closePalette();
                      void battenStore.openThread(hit.threadId, { branchId: hit.branchId });
                    }}
                    class={`w-full px-2.5 py-1.5 rounded-control flex items-baseline justify-between gap-2 text-[12.5px] ${
                      activeIndex() === itemIndex()
                        ? "bg-surface-hover text-fg"
                        : "text-muted hover:bg-surface-hover hover:text-fg"
                    }`}
                  >
                    <span class="batten-truncate-baseline min-w-0">{hit.snippet}</span>
                    <span class="font-mono text-[11px] text-subtle shrink-0">
                      {SEARCH_KIND_LABELS[hit.kind] ?? "Note"}
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
        </Show>

        <Show when={uniqueProjects().length > 0}>
          <div class="flex flex-col gap-0.5">
            <div class="px-2.5 py-1 text-[11px] font-medium text-subtle">Projects</div>
            <For each={uniqueProjects()}>
              {([directory, count]) => {
                const itemIndex = () => indexByKey().get(`project:${directory}`) ?? -1;
                return (
                  <button
                    type="button"
                    data-cmdk-index={itemIndex()}
                    onMouseEnter={() => {
                      if (!ignorePalettePointerHover && itemIndex() >= 0) {
                        setActiveIndex(itemIndex());
                      }
                    }}
                    onClick={() => {
                      closePalette();
                      battenStore.openNewThread(directory);
                    }}
                    class={`w-full px-2.5 py-1.5 rounded-control flex items-center justify-between text-[13px] text-fg ${
                      activeIndex() === itemIndex() ? "bg-surface-hover" : "hover:bg-surface-2"
                    }`}
                  >
                    <span class="flex items-center gap-2.5 min-w-0 flex-1">
                      <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                      <span class="flex items-baseline justify-between gap-2 min-w-0 flex-1">
                        <span class="batten-truncate-baseline min-w-0">{basenameOfPath(directory)}</span>
                        <span class="text-[11.5px] text-muted shrink-0">
                          {count} {count === 1 ? "thread" : "threads"}
                        </span>
                      </span>
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
        </Show>

        <Show when={paletteCommands().length > 0}>
          <div class="flex flex-col gap-0.5">
            <div class="px-2.5 py-1 text-[11px] font-medium text-subtle">Commands</div>
            <For each={paletteCommands()}>
              {(command) => {
                const itemIndex = () =>
                  command.disabled ? -1 : (indexByKey().get(`cmd:${command.id}`) ?? -1);
                return (
                  <button
                    type="button"
                    disabled={command.disabled}
                    data-cmdk-index={itemIndex() >= 0 ? itemIndex() : undefined}
                    onMouseEnter={() => {
                      if (!ignorePalettePointerHover && itemIndex() >= 0) {
                        setActiveIndex(itemIndex());
                      }
                    }}
                    onClick={() => {
                      closePalette();
                      command.run();
                    }}
                    class={`w-full px-2.5 py-1.5 rounded-control disabled:opacity-40 flex items-center justify-between text-[13px] text-fg ${
                      itemIndex() >= 0 && activeIndex() === itemIndex()
                        ? "bg-surface-hover"
                        : "hover:bg-surface-2"
                    }`}
                  >
                    <span class="flex items-center gap-2.5 min-w-0 flex-1">
                      {command.icon()}
                      <span class="flex items-baseline justify-between gap-2 min-w-0 flex-1">
                        <span class="batten-truncate-baseline min-w-0">{command.label}</span>
                        <Show when={command.hint}>
                          <span class="font-mono text-[11px] text-subtle shrink-0">{command.hint}</span>
                        </Show>
                      </span>
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
    </dialog>
  );
}

export function RenameThreadModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let inputRef: HTMLInputElement | undefined;
  const [titleDraft, setTitleDraft] = createSignal("");

  const closeModal = () => battenStore.setState("renameModal", null);

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const modal = battenStore.state.renameModal;
    if (modal) {
      setTitleDraft(modal.currentTitle);
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
      queueMicrotask(() => {
        inputRef?.focus();
        inputRef?.select();
      });
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  createEffect(() => {
    if (!dialogRef || !battenStore.state.renameModal) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    const modal = battenStore.state.renameModal;
    const trimmed = titleDraft().trim();
    if (!modal || !trimmed) {
      return;
    }
    closeModal();
    await battenStore.handleThreadPatch(modal.threadId, { title: trimmed });
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="rename-modal-title"
      onClose={() => closeModal()}
      class="m-auto w-[400px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <form onSubmit={(event) => void handleSubmit(event)} class="p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h1 id="rename-modal-title" class="text-[15px] font-medium text-fg">Rename thread</h1>
          <button
            type="button"
            aria-label="Close modal"
            onClick={() => closeModal()}
            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>
        <input
          ref={inputRef}
          type="text"
          value={titleDraft()}
          onInput={(event) => setTitleDraft(event.currentTarget.value)}
          placeholder="Thread title"
          class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg"
        />
        <div class="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => closeModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-1.5 text-[12.5px] font-medium text-fg transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            class="rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
          >
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function CreateProjectModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let manualInputRef: HTMLInputElement | undefined;
  const [folders, setFolders] = createSignal<string[]>([]);
  const [projectName, setProjectName] = createSignal("");
  const [nameEdited, setNameEdited] = createSignal(false);
  const [manualInputOpen, setManualInputOpen] = createSignal(false);
  const [manualPathDraft, setManualPathDraft] = createSignal("");
  const [errorMessage, setErrorMessage] = createSignal<string | null>(null);
  const [submitting, setSubmitting] = createSignal(false);

  const closeModal = () => {
    if (submitting()) {
      return;
    }
    battenStore.setState("createProjectModalOpen", false);
  };

  const appendFolders = (rawPaths: readonly string[]) => {
    const next = [...folders()];
    const seen = new Set(
      next.map((entry) => entry.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()),
    );
    let addedCount = 0;
    for (const rawPath of rawPaths) {
      const trimmed = rawPath.trim();
      if (!trimmed) {
        continue;
      }
      const normalized = trimmed.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
      if (seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      next.push(trimmed);
      addedCount += 1;
    }
    if (addedCount === 0) {
      setErrorMessage("Selected folder(s) are already added.");
      return;
    }
    setFolders(next);
    setErrorMessage(null);
    if (!nameEdited() && next[0]) {
      setProjectName(basenameOfPath(next[0]));
    }
  };

  const appendFolder = (rawPath: string) => {
    appendFolders([rawPath]);
  };

  const removeFolder = (indexToRemove: number) => {
    const next = folders().filter((_, index) => index !== indexToRemove);
    setFolders(next);
    setErrorMessage(null);
    if (!nameEdited()) {
      setProjectName(next[0] ? basenameOfPath(next[0]) : "");
    }
  };

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    if (battenStore.state.createProjectModalOpen) {
      setFolders([]);
      setProjectName("");
      setNameEdited(false);
      setManualInputOpen(false);
      setManualPathDraft("");
      setErrorMessage(null);
      setSubmitting(false);
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  createEffect(() => {
    if (!dialogRef || !battenStore.state.createProjectModalOpen) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  const handleAddFolder = async () => {
    if (submitting()) {
      return;
    }
    setErrorMessage(null);
    const list = folders();
    const lastFolder = list[list.length - 1];
    const outcome = await battenStore.pickFolderPaths({
      initialDirectory: lastFolder,
      multiple: true,
    });
    if (outcome.remoteFallback) {
      setManualInputOpen(true);
      queueMicrotask(() => manualInputRef?.focus());
      return;
    }
    if (!outcome.cancelled && outcome.paths.length > 0) {
      appendFolders(outcome.paths);
    }
  };

  const handleCommitManualFolder = () => {
    const trimmed = manualPathDraft().trim();
    if (!trimmed) {
      return;
    }
    appendFolder(trimmed);
    setManualPathDraft("");
    setManualInputOpen(false);
  };

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (submitting() || folders().length === 0) {
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const result = await battenStore.createProject({
        displayName: projectName(),
        folders: folders(),
      });
      if (!result.ok) {
        setErrorMessage(result.error ?? "Failed to create project.");
        return;
      }
      battenStore.setState("createProjectModalOpen", false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="create-project-modal-title"
      onCancel={(event) => {
        if (submitting()) {
          event.preventDefault();
        }
      }}
      onClose={() => {
        if (!submitting()) {
          battenStore.setState("createProjectModalOpen", false);
        }
      }}
      class="m-auto w-[440px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <form onSubmit={(event) => void handleSubmit(event)} class="p-4 flex flex-col gap-3.5">
        <div class="flex items-center justify-between gap-3">
          <h1 id="create-project-modal-title" class="text-[15px] font-medium text-fg leading-snug">
            Create Project
          </h1>
          <button
            type="button"
            aria-label="Close modal"
            disabled={submitting()}
            onClick={() => closeModal()}
            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors disabled:opacity-50 shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <div class="flex items-center gap-3">
          <span class="text-[12.5px] font-medium text-muted shrink-0 w-[64px]">
            Location
          </span>
          <div
            title="Remote SSH hosts coming soon"
            class="flex-1 min-w-0 h-9 rounded-pill bg-surface-2/80 border border-line px-3.5 flex items-center justify-between text-[12.5px] text-fg"
          >
            <span class="truncate">This computer</span>
            <span class="text-[11px] text-subtle shrink-0">Local</span>
          </div>
        </div>

        <div class="flex flex-col gap-1.5">
          <span class="text-[12.5px] font-medium text-muted">Select Folder(s)</span>
          <div class="rounded-control border border-line bg-surface-2/40 overflow-hidden flex flex-col">
            <Show when={folders().length > 0}>
              <div class="max-h-[200px] overflow-y-auto p-1 flex flex-col gap-0.5 batten-scroll-contain">
                <For each={folders()}>
                  {(folderPath, index) => (
                    <div class="h-8 px-2.5 rounded-[7px] bg-surface hover:bg-surface-hover flex items-center gap-2.5 min-w-0 transition-colors">
                      <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                      <span
                        class="flex-1 min-w-0 truncate text-[13px] text-fg"
                        title={folderPath}
                      >
                        {basenameOfPath(folderPath)}/
                      </span>
                      <Show when={folders().length > 1 && index() === 0}>
                        <span class="text-[11px] text-subtle shrink-0">Primary</span>
                      </Show>
                      <button
                        type="button"
                        aria-label={`Remove ${basenameOfPath(folderPath)}`}
                        disabled={submitting()}
                        onClick={() => removeFolder(index())}
                        class="w-5 h-5 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
                      >
                        <CloseIcon class="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </For>
              </div>
            </Show>

            <button
              type="button"
              disabled={submitting()}
              onClick={() => void handleAddFolder()}
              class="w-full h-9 bg-surface-2/80 hover:bg-surface-hover text-[12.5px] font-medium text-fg flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <PlusIcon class="w-3.5 h-3.5 shrink-0" />
              <span>Add Folder(s)</span>
            </button>
          </div>

          <Show when={manualInputOpen()}>
            <div class="flex items-center gap-1.5 pt-0.5">
              <input
                ref={manualInputRef}
                type="text"
                value={manualPathDraft()}
                onInput={(event) => setManualPathDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleCommitManualFolder();
                  }
                }}
                placeholder="Path to project directory"
                class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-2.5 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
              />
              <button
                type="button"
                onClick={handleCommitManualFolder}
                class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors shrink-0"
              >
                Add
              </button>
            </div>
          </Show>
        </div>

        <Show when={folders().length > 0}>
          <div class="flex flex-col gap-1">
            <label for="create-project-name" class="text-[12.5px] font-medium text-muted">
              Project name
            </label>
            <input
              id="create-project-name"
              type="text"
              value={projectName()}
              onInput={(event) => {
                setNameEdited(true);
                setProjectName(event.currentTarget.value);
              }}
              placeholder={basenameOfPath(folders()[0] ?? "")}
              class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg"
            />
          </div>
        </Show>

        <Show when={errorMessage()}>
          {(message) => (
            <p class="m-0 text-[12px] text-bad leading-snug">{message()}</p>
          )}
        </Show>

        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={submitting()}
            onClick={() => closeModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-1.5 text-[12.5px] font-medium text-fg transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting() || folders().length === 0}
            class="rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity disabled:opacity-40"
          >
            {submitting() ? "Creating..." : "Create Project"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function MoveFolderModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let inputRef: HTMLInputElement | undefined;
  const [directoryDraft, setDirectoryDraft] = createSignal("");

  const closeModal = () => battenStore.setState("moveFolderModal", null);

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const modal = battenStore.state.moveFolderModal;
    if (modal) {
      setDirectoryDraft(modal.currentDirectory);
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
      queueMicrotask(() => {
        inputRef?.focus();
        inputRef?.select();
      });
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  createEffect(() => {
    if (!dialogRef || !battenStore.state.moveFolderModal) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    const modal = battenStore.state.moveFolderModal;
    const trimmed = directoryDraft().trim();
    if (!modal || !trimmed) {
      return;
    }
    closeModal();
    if (modal.mode === "new-thread" || !modal.threadId) {
      battenStore.openNewThread(trimmed);
      void battenStore.refreshProjects();
      battenStore.showToast(`Opened ${basenameOfPath(trimmed)}`);
      return;
    }
    await battenStore.requestMoveThread({
      threadId: modal.threadId,
      targetDirectory: trimmed,
    });
  };

  const isOpenFolderMode = () => battenStore.state.moveFolderModal?.mode === "new-thread";

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="move-folder-modal-title"
      onClose={() => closeModal()}
      class="m-auto w-[420px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <form onSubmit={(event) => void handleSubmit(event)} class="p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h1 id="move-folder-modal-title" class="text-[15px] font-medium text-fg">
            {isOpenFolderMode() ? "Open project folder" : "Move to project folder"}
          </h1>
          <button
            type="button"
            aria-label="Close modal"
            onClick={() => closeModal()}
            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>
        <input
          ref={inputRef}
          type="text"
          value={directoryDraft()}
          onInput={(event) => setDirectoryDraft(event.currentTarget.value)}
          placeholder="Path to project directory"
          class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
        />
        <div class="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => closeModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-1.5 text-[12.5px] font-medium text-fg transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            class="rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
          >
            {isOpenFolderMode() ? "Open" : "Move"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function ConfirmModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let cancelButtonRef: HTMLButtonElement | undefined;
  const [submitting, setSubmitting] = createSignal(false);
  const [checkboxChecked, setCheckboxChecked] = createSignal(false);

  const closeModal = () => {
    if (submitting()) {
      return;
    }
    if (dialogRef?.open) {
      dialogRef.close();
    }
    battenStore.setState("confirmModal", null);
  };

  onMount(() => {
    if (!dialogRef) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  createEffect(() => {
    const active = battenStore.state.confirmModal;
    if (active) {
      setSubmitting(false);
      setCheckboxChecked(Boolean(active.checkboxDefaultChecked));
      if (dialogRef && !dialogRef.open) {
        dialogRef.showModal();
      }
      queueMicrotask(() => {
        cancelButtonRef?.focus();
      });
    } else if (dialogRef?.open) {
      dialogRef.close();
    }
  });

  const handleConfirm = async () => {
    const active = battenStore.state.confirmModal;
    if (!active || submitting()) {
      return;
    }
    setSubmitting(true);
    try {
      await active.onConfirm({ checkboxChecked: checkboxChecked() });
    } finally {
      setSubmitting(false);
      if (dialogRef?.open) {
        dialogRef.close();
      }
      battenStore.setState("confirmModal", null);
    }
  };

  const isDanger = () => (battenStore.state.confirmModal?.tone ?? "danger") === "danger";

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="confirm-modal-title"
      aria-describedby="confirm-modal-description"
      onCancel={(event) => {
        if (submitting()) {
          event.preventDefault();
        }
      }}
      onClose={() => {
        if (!submitting()) {
          battenStore.setState("confirmModal", null);
        }
      }}
      class="m-auto w-[420px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <div class="p-4 flex flex-col gap-3">
        <div class="flex items-start justify-between gap-3">
          <h1 id="confirm-modal-title" class="text-[15px] font-medium text-fg leading-snug">
            {battenStore.state.confirmModal?.title ?? ""}
          </h1>
          <button
            type="button"
            aria-label="Close modal"
            disabled={submitting()}
            onClick={() => closeModal()}
            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors disabled:opacity-50 shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>
        <p id="confirm-modal-description" class="text-[13px] text-muted leading-relaxed break-words">
          {battenStore.state.confirmModal?.description ?? ""}
        </p>
        <Show when={battenStore.state.confirmModal?.checkboxLabel}>
          {(label) => (
            <label class="flex items-center gap-2 text-[12.5px] text-muted hover:text-fg cursor-pointer select-none pt-0.5">
              <input
                type="checkbox"
                checked={checkboxChecked()}
                disabled={submitting()}
                onChange={(event) => setCheckboxChecked(event.currentTarget.checked)}
                class="w-3.5 h-3.5 rounded-[4px] accent-fg"
              />
              <span>{label()}</span>
            </label>
          )}
        </Show>
        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            ref={cancelButtonRef}
            type="button"
            disabled={submitting()}
            onClick={() => closeModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-1.5 text-[12.5px] font-medium text-fg transition-colors disabled:opacity-50"
          >
            {battenStore.state.confirmModal?.cancelLabel ?? "Cancel"}
          </button>
          <button
            type="button"
            disabled={submitting()}
            onClick={() => void handleConfirm()}
            class={`rounded-pill px-4 py-1.5 text-[12.5px] font-medium transition-opacity disabled:opacity-50 ${
              isDanger()
                ? "bg-bad text-white hover:opacity-90"
                : "bg-action text-action-fg hover:opacity-90"
            }`}
          >
            {submitting() ? "Working..." : (battenStore.state.confirmModal?.confirmLabel ?? "Confirm")}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function ContextMenus() {
  const menu = () => battenStore.state.contextMenu;
  const [copySubmenuOpen, setCopySubmenuOpen] = createSignal(false);
  const [exportSubmenuOpen, setExportSubmenuOpen] = createSignal(false);
  const [forkSubmenuOpen, setForkSubmenuOpen] = createSignal(false);
  const [menuSize, setMenuSize] = createSignal<{ width: number; height: number }>({
    width: 220,
    height: 168,
  });
  let menuContainerElement: HTMLDivElement | undefined;
  const closeMenu = () => {
    setCopySubmenuOpen(false);
    setExportSubmenuOpen(false);
    setForkSubmenuOpen(false);
    battenStore.setState("contextMenu", null);
  };

  createEffect(() => {
    const activeMenu = menu();
    setCopySubmenuOpen(false);
    setExportSubmenuOpen(false);
    setForkSubmenuOpen(false);
    if (!activeMenu) {
      return;
    }
    queueMicrotask(() => {
      if (!menuContainerElement) {
        return;
      }
      const measuredWidth = menuContainerElement.offsetWidth || 220;
      const measuredHeight = menuContainerElement.offsetHeight || 168;
      setMenuSize({ width: measuredWidth, height: measuredHeight });
    });
    const releaseDragLock = acquireOverlayDragLock();
    const handleKeyDown = (event: KeyboardEvent) => {
      const lowered = event.key.toLowerCase();
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const items = Array.from(
          menuContainerElement?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
        );
        if (items.length === 0) {
          return;
        }
        event.preventDefault();
        const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const nextIndex = activeIndex < 0
          ? (delta > 0 ? 0 : items.length - 1)
          : (activeIndex + delta + items.length) % items.length;
        items[nextIndex]?.focus();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        return;
      }
      if (activeMenu.kind === "thread" && activeMenu.threadId) {
        const thread = battenStore.state.threads.find(
          (entry) => entry.id === activeMenu.threadId,
        );
        if (lowered === "p") {
          event.preventDefault();
          closeMenu();
          void battenStore.handleThreadPatch(activeMenu.threadId, { pinned: !thread?.pinned });
        } else if (lowered === "r") {
          event.preventDefault();
          closeMenu();
          battenStore.setState("renameModal", {
            threadId: activeMenu.threadId,
            currentTitle: thread?.title ?? "",
          });
        } else if (lowered === "a") {
          event.preventDefault();
          closeMenu();
          void battenStore.handleThreadPatch(activeMenu.threadId, { archived: true });
        }
        return;
      }
      if (activeMenu.kind === "project") {
        if (lowered === "o" && !activeMenu.isGeneral && activeMenu.projectDirectory) {
          event.preventDefault();
          closeMenu();
          void battenStore.triggerOpenFolderPath(activeMenu.projectDirectory);
        }
      }
    };
    const handleBlur = () => closeMenu();
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleBlur);
    onCleanup(() => {
      releaseDragLock();
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleBlur);
    });
  });

  return (
    <Show when={menu()}>
      {(current) => {
        const edgeMargin = 8;
        const readCssZoom = () => {
          if (typeof document === "undefined") {
            return 1;
          }
          const rawZoom = Number.parseFloat(document.documentElement.style.zoom || "1");
          return Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
        };
        const toCssPx = (visualPx: number) => visualPx / readCssZoom();
        const viewportWidthCss = () => window.innerWidth / readCssZoom();
        const viewportHeightCss = () => window.innerHeight / readCssZoom();
        const menuLeft = () => {
          const { width } = menuSize();
          const viewWidth = viewportWidthCss();
          const anchor = current().anchorRect;
          if (anchor && current().x >= anchor.right) {
            const rightCandidate = toCssPx(anchor.right) + 4;
            if (rightCandidate + width <= viewWidth - edgeMargin) {
              return rightCandidate;
            }
            return Math.max(edgeMargin, toCssPx(anchor.left) - 4 - width);
          }
          const cursorX = toCssPx(current().x);
          if (!anchor && cursorX + width > viewWidth - edgeMargin) {
            return Math.max(edgeMargin, cursorX - width);
          }
          return Math.max(edgeMargin, Math.min(cursorX, viewWidth - width - edgeMargin));
        };
        const menuTop = () => {
          const { height } = menuSize();
          const viewHeight = viewportHeightCss();
          const bottomReserve = current().kind === "message" ? 112 : edgeMargin;
          const anchor = current().anchorRect;
          if (anchor && current().y >= anchor.bottom) {
            const belowCandidate = toCssPx(anchor.bottom) + 6;
            if (belowCandidate + height <= viewHeight - bottomReserve) {
              return belowCandidate;
            }
            return Math.max(edgeMargin, toCssPx(anchor.top) - 6 - height);
          }
          const cursorY = toCssPx(current().y);
          if (!anchor && cursorY + height > viewHeight - bottomReserve) {
            return Math.max(edgeMargin, cursorY - height);
          }
          return Math.max(edgeMargin, Math.min(cursorY, viewHeight - height - bottomReserve));
        };
        const positionStyle = () => ({
          left: `${Math.round(menuLeft())}px`,
          top: `${Math.round(menuTop())}px`,
        });
        const submenuFlipLeft = () => menuLeft() + menuSize().width + 176 > viewportWidthCss() - 8;
        const copyText = (value: string, toastLabel: string) => {
          closeMenu();
          void navigator.clipboard?.writeText(value);
          battenStore.showToast(toastLabel);
        };
        const downloadExport = async (threadId: string, format: "md" | "jsonl") => {
          closeMenu();
          try {
            const content = await exportThread(threadId, format);
            const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `${threadId}.${format}`;
            link.click();
            URL.revokeObjectURL(url);
            battenStore.showToast(`Exported .${format}`);
          } catch (error) {
            battenStore.showToast(error instanceof Error ? error.message : "Export failed");
          }
        };

        return (
          <div
            class="fixed inset-0 z-50"
            onPointerDown={() => closeMenu()}
            onClick={() => closeMenu()}
            onContextMenu={(event) => {
              event.preventDefault();
              closeMenu();
            }}
          >
            <div
              ref={(element) => {
                menuContainerElement = element;
                queueMicrotask(() => {
                  if (!menuContainerElement) {
                    return;
                  }
                  setMenuSize({
                    width: menuContainerElement.offsetWidth || 186,
                    height: menuContainerElement.offsetHeight || 168,
                  });
                });
              }}
              role="menu"
              style={positionStyle()}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              class="fixed w-[186px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25]"
            >
              <Show when={current().kind === "thread" && current().threadId}>
                {(() => {
                  const threadId = current().threadId!;
                  const thread = battenStore.state.threads.find((entry) => entry.id === threadId);
                  const isGeneral = thread
                    ? battenStore.isScratchDirectory(thread.workingDirectory)
                    : Boolean(current().isGeneral);
                  const displayProjectDir = thread
                    ? resolveProjectDisplayDirectory(thread.workingDirectory)
                    : current().projectDirectory
                      ? resolveProjectDisplayDirectory(current().projectDirectory!)
                      : "";
                  const projectKey = isGeneral ? "__general__" : displayProjectDir;
                  const projectLabel = isGeneral
                    ? "General"
                    : displayProjectDir
                      ? basenameOfPath(displayProjectDir)
                      : current().projectLabel ?? "";
                  const isProjectPinned = () =>
                    projectKey.length > 0 && battenStore.state.pinnedProjectKeys.includes(projectKey);
                  const isMarkedUnread = () =>
                    battenStore.state.threadStatusById[threadId] === "done";
                  const isRunning = () =>
                    battenStore.state.streamingTurn?.threadId === threadId ||
                    Boolean(battenStore.state.runningThreadIds[threadId]);

                  return (
                    <>
                      <div class="flex flex-col gap-0.5">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            battenStore.setState("renameModal", {
                              threadId,
                              currentTitle: thread?.title ?? "",
                            });
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <EditIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>Rename</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            void battenStore.handleThreadPatch(threadId, { pinned: !thread?.pinned });
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <PinIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>{thread?.pinned ? "Unpin Conversation" : "Pin Conversation"}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            if (projectKey) {
                              battenStore.togglePinProject(projectKey);
                            }
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <PinIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>{isProjectPinned() ? "Unpin Project" : "Pin Entire Project"}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            battenStore.toggleThreadUnread(threadId);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <ChatIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>{isMarkedUnread() ? "Mark Read" : "Mark Unread"}</span>
                        </button>
                      </div>

                      <div class="flex flex-col gap-0.5 pt-0.5">
                        <div
                          class="relative"
                          onMouseEnter={() => {
                            setExportSubmenuOpen(false);
                            setForkSubmenuOpen(false);
                            setCopySubmenuOpen(true);
                          }}
                          onMouseLeave={() => setCopySubmenuOpen(false)}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            aria-haspopup="menu"
                            aria-expanded={copySubmenuOpen()}
                            onClick={() => {
                              setExportSubmenuOpen(false);
                              setForkSubmenuOpen(false);
                              setCopySubmenuOpen(!copySubmenuOpen());
                            }}
                            class={`w-full px-2 py-1 min-h-[26px] rounded-control flex items-center justify-between text-left text-fg transition-colors ${
                              copySubmenuOpen() ? "bg-surface-2" : "hover:bg-surface-2"
                            }`}
                          >
                            <span class="flex items-center gap-2">
                              <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                              <span>Copy</span>
                            </span>
                            <ChevronRightIcon class="w-3 h-3 text-muted shrink-0" />
                          </button>
                          <Show when={copySubmenuOpen()}>
                            <div
                              class={`absolute top-0 z-10 ${
                                submenuFlipLeft() ? "right-full pr-2" : "left-full pl-2"
                              }`}
                            >
                              <div
                                role="menu"
                                class="w-[164px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25]"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => copyText(thread?.title ?? "", "Copied conversation name")}
                                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                                >
                                  Conversation Name
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => copyText(threadId, "Copied conversation ID")}
                                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                                >
                                  Conversation ID
                                </button>
                                <Show when={!isGeneral}>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => copyText(projectLabel, "Copied project name")}
                                    class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                                  >
                                    Project Name
                                  </button>
                                </Show>
                                <Show when={!isGeneral && displayProjectDir}>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => copyText(displayProjectDir, "Copied project path")}
                                    class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                                  >
                                    Project Path
                                  </button>
                                </Show>
                              </div>
                            </div>
                          </Show>
                        </div>

                        <div
                          class="relative"
                          onMouseEnter={() => {
                            setCopySubmenuOpen(false);
                            setForkSubmenuOpen(false);
                            setExportSubmenuOpen(true);
                          }}
                          onMouseLeave={() => setExportSubmenuOpen(false)}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            aria-haspopup="menu"
                            aria-expanded={exportSubmenuOpen()}
                            onClick={() => {
                              setCopySubmenuOpen(false);
                              setForkSubmenuOpen(false);
                              setExportSubmenuOpen(!exportSubmenuOpen());
                            }}
                            class={`w-full px-2 py-1 min-h-[26px] rounded-control flex items-center justify-between text-left text-fg transition-colors ${
                              exportSubmenuOpen() ? "bg-surface-2" : "hover:bg-surface-2"
                            }`}
                          >
                            <span class="flex items-center gap-2">
                              <ExportIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                              <span>Export</span>
                            </span>
                            <ChevronRightIcon class="w-3 h-3 text-muted shrink-0" />
                          </button>
                          <Show when={exportSubmenuOpen()}>
                            <div
                              class={`absolute top-0 z-10 ${
                                submenuFlipLeft() ? "right-full pr-2" : "left-full pl-2"
                              }`}
                            >
                              <div
                                role="menu"
                                class="w-[164px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25]"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => void downloadExport(threadId, "md")}
                                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                                >
                                  Export Markdown
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => void downloadExport(threadId, "jsonl")}
                                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg"
                                >
                                  Export JSONL
                                </button>
                              </div>
                            </div>
                          </Show>
                        </div>

                        <div
                          class="relative"
                          onMouseEnter={() => {
                            setCopySubmenuOpen(false);
                            setExportSubmenuOpen(false);
                            setForkSubmenuOpen(true);
                          }}
                          onMouseLeave={() => setForkSubmenuOpen(false)}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            aria-haspopup="menu"
                            aria-expanded={forkSubmenuOpen()}
                            onClick={() => {
                              setCopySubmenuOpen(false);
                              setExportSubmenuOpen(false);
                              setForkSubmenuOpen(!forkSubmenuOpen());
                            }}
                            class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center justify-between text-left text-fg transition-colors"
                          >
                            <span class="flex items-center gap-2">
                              <ForkIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                              <span>Fork</span>
                            </span>
                            <ChevronRightIcon class="w-3 h-3 text-muted shrink-0" />
                          </button>
                          <Show when={forkSubmenuOpen()}>
                            <div
                              class={`absolute top-0 z-10 ${
                                submenuFlipLeft() ? "right-full pr-2" : "left-full pl-2"
                              }`}
                            >
                              <div
                                role="menu"
                                class="w-[184px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25] whitespace-nowrap"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    closeMenu();
                                    void battenStore.handleQuickFork({
                                      threadId,
                                      workspaceMode: "current",
                                    });
                                  }}
                                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg transition-colors"
                                >
                                  Fork in Current Folder
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={isGeneral}
                                  title={
                                    isGeneral
                                      ? "Requires a Git repository"
                                      : "Creates a separate Git worktree so file edits stay isolated."
                                  }
                                  onClick={() => {
                                    closeMenu();
                                    void battenStore.handleQuickFork({
                                      threadId,
                                      workspaceMode: "auto-worktree",
                                    });
                                  }}
                                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-45 disabled:hover:bg-transparent disabled:cursor-not-allowed text-left text-fg transition-colors"
                                >
                                  Fork in New Git Worktree
                                </button>
                              </div>
                            </div>
                          </Show>
                        </div>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            void battenStore.moveThreadToPickedFolder(threadId);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <MoveFolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>Move to Project</span>
                        </button>
                      </div>

                      <div class="bg-surface-2/45 rounded-control p-0.5 flex flex-col gap-0.5 mt-0.5">
                        <Show when={isRunning()}>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              closeMenu();
                              void battenStore.stopThreadTurn(threadId);
                            }}
                            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
                          >
                            <StopCircleIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                            <span>Stop</span>
                          </button>
                        </Show>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            void battenStore.handleThreadPatch(threadId, { archived: true });
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
                        >
                          <ArchiveIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>Archive</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            battenStore.confirmDeleteThread(threadId);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-bad/10 flex items-center gap-2 text-left text-bad font-medium"
                        >
                          <TrashIcon class="w-3.5 h-3.5 shrink-0" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </>
                  );
                })()}
              </Show>

              <Show when={current().kind === "project"}>
                {(() => {
                  const projectKey = current().projectKey ?? "";
                  const displayProjectDir = current().projectDirectory
                    ? resolveProjectDisplayDirectory(current().projectDirectory!)
                    : "";
                  const projectLabel =
                    current().projectLabel ??
                    (current().isGeneral
                      ? "General"
                      : displayProjectDir
                        ? basenameOfPath(displayProjectDir)
                        : "Project");
                  const isPinned = () =>
                    projectKey.length > 0 && battenStore.state.pinnedProjectKeys.includes(projectKey);
                  const latestProjectThread = () =>
                    battenStore.state.threads.find((thread) => {
                      if (thread.archived) {
                        return false;
                      }
                      if (current().isGeneral || projectKey === "__general__") {
                        return battenStore.isScratchDirectory(thread.workingDirectory);
                      }
                      return (
                        !battenStore.isScratchDirectory(thread.workingDirectory) &&
                        resolveProjectDisplayDirectory(thread.workingDirectory)
                          .replaceAll("\\", "/")
                          .replace(/\/+$/, "")
                          .toLowerCase() ===
                          projectKey.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()
                      );
                    }) ?? null;

                  return (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          closeMenu();
                          if (projectKey) {
                            battenStore.togglePinProject(projectKey);
                          }
                        }}
                        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                      >
                        <PinIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                        <span>{isPinned() ? "Unpin Project" : "Pin Project"}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => copyText(projectLabel, "Copied project name")}
                        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                      >
                        <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                        <span>Copy Project Name</span>
                      </button>
                      <Show when={!current().isGeneral && current().projectDirectory}>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            battenStore.openProjectSettings(current().projectDirectory!);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <SettingsIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>Project settings</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            void battenStore.triggerOpenFolderPath(current().projectDirectory!);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>Show in File Explorer</span>
                        </button>
                        <Show when={latestProjectThread()}>
                          {(targetThread) => (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                closeMenu();
                                void battenStore.openThread(targetThread().id).then(() => {
                                  battenStore.setState("terminalOpen", true);
                                });
                              }}
                              class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                            >
                              <TerminalIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                              <span>Open Terminal</span>
                            </button>
                          )}
                        </Show>
                      </Show>
                      <div class="bg-surface-2/45 rounded-control p-0.5 mt-0.5">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            if (projectKey) {
                              battenStore.confirmArchiveProject(projectKey, projectLabel);
                            }
                          }}
                          class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-bad/10 flex items-center gap-2 text-left text-bad font-medium"
                        >
                          <TrashIcon class="w-3.5 h-3.5 shrink-0" />
                          <span>Archive Project</span>
                        </button>
                      </div>
                    </>
                  );
                })()}
              </Show>

              <Show when={current().kind === "message" && current().messageNodeId}>
                {(() => {
                  const messageNodeId = current().messageNodeId!;
                  const threadId = current().threadId ?? battenStore.state.activeThreadId ?? "";
                  const turnUserNodeId = current().turnUserNodeId;
                  const messageText = current().messageText ?? "";
                  const isBookmarked = () =>
                    Boolean(
                      threadId &&
                        turnUserNodeId &&
                        battenStore.getThreadTurnBookmarks(threadId).includes(turnUserNodeId),
                    );

                  const quoteInReply = () => {
                    closeMenu();
                    const selectedText = window.getSelection()?.toString().trim() ?? "";
                    const previewSource = selectedText || messageText;
                    const preview = summarizeMarkdownPreview(previewSource, 240);
                    if (!preview) {
                      return;
                    }
                    battenStore.setState("quotedReply", {
                      nodeId: messageNodeId,
                      preview,
                      rawText: selectedText || messageText.trim(),
                    });
                    queueMicrotask(() => {
                      const editor = document.querySelector<HTMLElement>(
                        '[contenteditable="true"][role="textbox"]',
                      );
                      if (!editor) {
                        return;
                      }
                      editor.focus();
                      const selection = window.getSelection();
                      if (!selection) {
                        return;
                      }
                      const range = document.createRange();
                      range.selectNodeContents(editor);
                      range.collapse(false);
                      selection.removeAllRanges();
                      selection.addRange(range);
                    });
                  };

                  return (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!messageText.trim()}
                        onClick={quoteInReply}
                        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-40 flex items-center gap-2 text-left text-fg"
                      >
                        <CornerDownRightIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                        <span>Quote in reply</span>
                      </button>
                      <Show when={threadId && turnUserNodeId}>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            battenStore.toggleTurnBookmark(threadId, turnUserNodeId!);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <BookmarkIcon filled={isBookmarked()} class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>{isBookmarked() ? "Remove bookmark" : "Bookmark turn"}</span>
                        </button>
                      </Show>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => copyText(messageNodeId, "Copied message ID")}
                        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                      >
                        <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                        <span>Copy message ID</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          closeMenu();
                          battenStore.openInspectorTab("trace");
                        }}
                        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                      >
                        <ActivityIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                        <span>View trace</span>
                      </button>
                    </>
                  );
                })()}
              </Show>

              <Show when={current().kind === "file" && current().filePath}>
                {(() => {
                  const filePath = current().filePath!;
                  const fileLine = current().fileLine ?? null;
                  const fileLineEnd = current().fileLineEnd ?? null;
                  const activeThread = battenStore.state.threads.find(
                    (thread) => thread.id === (current().threadId ?? battenStore.state.activeThreadId),
                  );
                  const workingDir = activeThread?.workingDirectory?.replaceAll("\\", "/").replace(/\/+$/, "") ?? "";
                  const normalizedFile = filePath.replaceAll("\\", "/");
                  const isInsideWorkspace = Boolean(
                    workingDir && normalizedFile.toLowerCase().startsWith(`${workingDir.toLowerCase()}/`),
                  );
                  const relativePath = isInsideWorkspace ? normalizedFile.slice(workingDir.length + 1) : null;
                  const isMac =
                    typeof navigator !== "undefined" && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
                  const isWin =
                    typeof navigator !== "undefined" && /win/i.test(navigator.platform || navigator.userAgent);
                  const revealLabel = isMac ? "Reveal in Finder" : isWin ? "Reveal in Explorer" : "Show in Files";

                  return (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          closeMenu();
                          void battenStore.openFileLink(filePath, {
                            line: fileLine,
                            lineEnd: fileLineEnd,
                            threadId: current().threadId,
                          });
                        }}
                        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                      >
                        <EyeIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                        <span>Open in Side Panel</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          closeMenu();
                          void battenStore.triggerRevealFile(filePath, "reveal");
                        }}
                        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                      >
                        <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                        <span>{revealLabel}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          closeMenu();
                          void battenStore.triggerRevealFile(filePath, "open");
                        }}
                        class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                      >
                        <ExternalIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                        <span>Open in Default App</span>
                      </button>
                      <div class="bg-surface-2/45 rounded-control p-0.5 flex flex-col gap-0.5 mt-0.5">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => copyText(filePath, "Copied path")}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>Copy Path</span>
                        </button>
                        <Show when={relativePath}>
                          {(rel) => (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => copyText(rel(), "Copied relative path")}
                              class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                            >
                              <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                              <span>Copy Relative Path</span>
                            </button>
                          )}
                        </Show>
                      </div>
                    </>
                  );
                })()}
              </Show>

              <Show when={current().kind === "inspector-tab"}>
                {(() => {
                  const isEmptyStrip = Boolean(current().inspectorTabEmptyStrip);
                  const tabId = current().inspectorTabId ?? "";
                  const tabKind = current().inspectorTabKind;
                  const tabPinned = Boolean(current().inspectorTabPinned);
                  const tabFilePath = current().inspectorTabFilePath ?? "";
                  const canCloseOthers = Boolean(current().inspectorTabCanCloseOthers);
                  const canCloseRight = Boolean(current().inspectorTabCanCloseRight);
                  const canMoveLeft = Boolean(current().inspectorTabCanMoveLeft);
                  const canMoveRight = Boolean(current().inspectorTabCanMoveRight);
                  const hasClosedHistory = () => battenStore.state.closedInspectorTabs.length > 0;
                  const isMac =
                    typeof navigator !== "undefined" && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
                  const isWin =
                    typeof navigator !== "undefined" && /win/i.test(navigator.platform || navigator.userAgent);
                  const revealLabel = isMac ? "Reveal in Finder" : isWin ? "Reveal in Explorer" : "Show in Files";

                  return (
                    <Show
                      when={!isEmptyStrip && tabId}
                      fallback={
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              closeMenu();
                              battenStore.openInspectorNewTab();
                            }}
                            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                          >
                            <PlusIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                            <span>New Tab</span>
                          </button>
                          <Show when={hasClosedHistory()}>
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                closeMenu();
                                battenStore.reopenClosedInspectorTab();
                              }}
                              class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                            >
                              <UndoIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                              <span>Reopen Closed Tab</span>
                            </button>
                          </Show>
                          <div class="bg-surface-2/45 rounded-control p-0.5 flex flex-col gap-0.5 mt-0.5">
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                closeMenu();
                                battenStore.resetInspectorTabs();
                              }}
                              class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
                            >
                              <RetryIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                              <span>Reset Default Tabs</span>
                            </button>
                          </div>
                        </>
                      }
                    >
                      <Show when={tabKind !== "new-tab"}>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            void battenStore.reloadInspectorTab(tabId);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <RetryIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>Reload Tab</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeMenu();
                            battenStore.togglePinInspectorTab(tabId);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-left text-fg"
                        >
                          <PinIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>{tabPinned ? "Unpin Tab" : "Pin Tab"}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={!canMoveLeft}
                          onClick={() => {
                            closeMenu();
                            battenStore.moveInspectorTab(tabId, -1);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-40 disabled:pointer-events-none flex items-center gap-2 text-left text-fg"
                        >
                          <ChevronLeftIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>Move Left</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={!canMoveRight}
                          onClick={() => {
                            closeMenu();
                            battenStore.moveInspectorTab(tabId, 1);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-40 disabled:pointer-events-none flex items-center gap-2 text-left text-fg"
                        >
                          <ChevronRightIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>Move Right</span>
                        </button>
                      </Show>
                      <Show when={tabKind === "file" && tabFilePath}>
                        <div class="bg-surface-2/45 rounded-control p-0.5 flex flex-col gap-0.5 mt-0.5">
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              closeMenu();
                              void battenStore.triggerRevealFile(tabFilePath, "reveal");
                            }}
                            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
                          >
                            <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                            <span>{revealLabel}</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              closeMenu();
                              void battenStore.triggerRevealFile(tabFilePath, "open");
                            }}
                            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
                          >
                            <ExternalIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                            <span>Open in Default App</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => copyText(tabFilePath, "Copied path")}
                            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
                          >
                            <CopyIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                            <span>Copy Path</span>
                          </button>
                        </div>
                      </Show>
                      <div class="bg-surface-2/45 rounded-control p-0.5 flex flex-col gap-0.5 mt-0.5">
                        <button
                          type="button"
                          role="menuitem"
                          disabled={tabPinned}
                          onClick={() => {
                            closeMenu();
                            battenStore.closeInspectorTab(tabId);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover disabled:opacity-40 disabled:pointer-events-none flex items-center gap-2 text-left text-fg"
                        >
                          <CloseIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          <span>Close Tab</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={!canCloseOthers}
                          onClick={() => {
                            closeMenu();
                            battenStore.closeOtherInspectorTabs(tabId);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover disabled:opacity-40 disabled:pointer-events-none flex items-center gap-2 text-left text-fg"
                        >
                          <span class="w-3.5 shrink-0" />
                          <span>Close Other Tabs</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={!canCloseRight}
                          onClick={() => {
                            closeMenu();
                            battenStore.closeInspectorTabsToRight(tabId);
                          }}
                          class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover disabled:opacity-40 disabled:pointer-events-none flex items-center gap-2 text-left text-fg"
                        >
                          <span class="w-3.5 shrink-0" />
                          <span>Close Tabs to the Right</span>
                        </button>
                        <Show when={hasClosedHistory()}>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              closeMenu();
                              battenStore.reopenClosedInspectorTab();
                            }}
                            class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-hover flex items-center gap-2 text-left text-fg"
                          >
                            <UndoIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                            <span>Reopen Closed Tab</span>
                          </button>
                        </Show>
                      </div>
                    </Show>
                  );
                })()}
              </Show>
            </div>
          </div>
        );
      }}
    </Show>
  );
}

export function BrowserConnectorModal() {
  let dialogRef: HTMLDialogElement | undefined;
  const [installing, setInstalling] = createSignal(false);
  const [errorText, setErrorText] = createSignal<string | null>(null);

  const isConnected = createMemo(() => {
    const servers = battenStore.state.mcpDrift?.unifiedServers ?? [];
    return servers.some(
      (entry) =>
        (entry.serverName.toLowerCase() === "chrome-devtools" ||
          entry.serverName.toLowerCase() === "playwright") &&
        entry.enabled !== false,
    );
  });

  const closeModal = () => {
    setErrorText(null);
    battenStore.setState("browserConnectorModalOpen", false);
  };

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const open = battenStore.state.browserConnectorModalOpen;
    if (open && !dialogRef.open) {
      dialogRef.showModal();
    } else if (!open && dialogRef.open) {
      dialogRef.close();
    }
  });

  onMount(() => {
    if (!dialogRef) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  const handleCopyInspectUrl = () => {
    void navigator.clipboard
      ?.writeText("chrome://inspect/#remote-debugging")
      .then(() => battenStore.showToast("Copied chrome://inspect/#remote-debugging"))
      .catch(() => battenStore.showToast("Could not copy URL"));
  };

  const handleAddChromeMcp = async () => {
    setInstalling(true);
    setErrorText(null);
    try {
      await upsertMcpServer({
        name: "chrome-devtools",
        command: "npx",
        args: ["-y", "chrome-devtools-mcp@latest", "--autoConnect"],
        enabled: true,
      });
      await battenStore.refreshMcp();
      battenStore.showToast("Added chrome-devtools MCP server");
      closeModal();
    } catch (installError) {
      setErrorText(installError instanceof Error ? installError.message : String(installError));
    } finally {
      setInstalling(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onCancel={(event) => {
        event.preventDefault();
        closeModal();
      }}
      class="m-auto w-[min(460px,calc(100vw-32px))] rounded-card border border-line bg-surface p-0 text-fg shadow-glass backdrop:bg-fg/20 backdrop:backdrop-blur-[2px]"
    >
      <div class="p-5 flex flex-col gap-4">
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-8 h-8 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
              <GlobeIcon class="w-4 h-4 text-fg" />
            </div>
            <div class="flex flex-col gap-0.5">
              <h2 class="text-[15px] font-medium tracking-tight text-fg">
                Browser Connector
              </h2>
              <p class="text-[12px] text-muted">
                Optional Chrome connection for logged-in or JS-heavy pages.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close Browser Connector"
            onClick={closeModal}
            class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <p class="text-[12.5px] text-muted leading-relaxed">
          batten never installs browser extensions or connects to your Chrome profile automatically. Follow these two opt-in steps if you want live browser access.
        </p>

        <div class="flex flex-col gap-2.5">
          <div class="rounded-control bg-surface-2/60 p-3 flex flex-col gap-2">
            <div class="flex items-baseline gap-2">
              <span class="font-mono text-[11px] text-muted">1</span>
              <span class="text-[12.5px] font-medium text-fg">
                Enable Remote Debugging in Chrome (144+)
              </span>
            </div>
            <div class="flex items-center justify-between gap-2 pl-4">
              <code class="font-mono text-[11.5px] text-fg/90 truncate">
                chrome://inspect/#remote-debugging
              </code>
              <button
                type="button"
                onClick={handleCopyInspectUrl}
                class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[11.5px] font-medium text-fg flex items-center gap-1 shrink-0 transition-colors"
              >
                <CopyIcon class="w-3 h-3 text-muted" />
                <span>Copy</span>
              </button>
            </div>
          </div>

          <div class="rounded-control bg-surface-2/60 p-3 flex flex-col gap-2">
            <div class="flex items-baseline gap-2">
              <span class="font-mono text-[11px] text-muted">2</span>
              <span class="text-[12.5px] font-medium text-fg">
                Add chrome-devtools MCP server
              </span>
            </div>
            <p class="text-[12px] text-muted pl-4">
              Uses <code class="font-mono text-[11.5px]">chrome-devtools-mcp --autoConnect</code> and asks Chrome permission each time it connects.
            </p>
          </div>
        </div>

        <Show when={errorText()}>
          <div class="text-[12px] text-bad">{errorText()}</div>
        </Show>

        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={closeModal}
            class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 text-[12.5px] font-medium text-fg transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={installing() || isConnected()}
            onClick={() => void handleAddChromeMcp()}
            class="h-8 rounded-pill bg-action text-action-fg disabled:opacity-45 px-4 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
          >
            {isConnected()
              ? "Connected"
              : installing()
                ? "Adding..."
                : "Add chrome-devtools MCP"}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function QuickStartModal() {
  let dialogRef: HTMLDialogElement | undefined;
  const [step, setStep] = createSignal<1 | 2 | 3>(1);
  const [selectedProfile, setSelectedProfile] = createSignal<ExperienceProfile>(
    battenStore.state.settings.experienceProfile,
  );
  const [finishing, setFinishing] = createSignal(false);

  const readyProviders = createMemo(() =>
    (battenStore.state.providers?.statuses ?? []).filter((entry) => entry.ready),
  );

  const closeModal = (markCompleted = false) => {
    battenStore.setState("quickStartModalOpen", false);
    if (markCompleted && !battenStore.state.settings.onboardingCompleted) {
      void battenStore.updateSettings({ onboardingCompleted: true });
    }
  };

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const open = battenStore.state.quickStartModalOpen;
    if (open && !dialogRef.open) {
      setStep(1);
      setSelectedProfile(battenStore.state.settings.experienceProfile);
      dialogRef.showModal();
    } else if (!open && dialogRef.open) {
      dialogRef.close();
    }
  });

  onMount(() => {
    if (!dialogRef) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, () => closeModal(true));
    onCleanup(cleanup);
  });

  const handleFinish = async () => {
    setFinishing(true);
    try {
      await battenStore.applyExperienceProfile(selectedProfile(), {
        applyDefaults: true,
        markOnboardingCompleted: true,
      });
      closeModal(false);
    } finally {
      setFinishing(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="quick-start-title"
      onClose={() => closeModal(true)}
      class="m-auto w-[min(580px,calc(100vw-32px))] rounded-plate border border-line bg-surface p-0 text-fg shadow-glass backdrop:bg-fg/20 backdrop:backdrop-blur-[2px]"
    >
      <div class="p-5 flex flex-col gap-4">
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-8 h-8 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
              <SparkleIcon class="w-4 h-4 text-fg" />
            </div>
            <div class="flex flex-col gap-0.5">
              <h2 id="quick-start-title" class="text-[15px] font-medium tracking-tight text-fg">
                Getting started
              </h2>
              <p class="text-[12px] text-muted">
                Step {step()} of 3: {step() === 1 ? "Choose your experience level" : step() === 2 ? "Check your AI providers" : "Pick your starting folder"}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close Getting started setup"
            onClick={() => closeModal(true)}
            class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <Show when={step() === 1}>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <For each={EXPERIENCE_PROFILE_ORDER}>
              {(profileId) => {
                const meta = getExperienceProfileMeta(profileId);
                const isSelected = () => selectedProfile() === profileId;
                return (
                  <button
                    type="button"
                    aria-pressed={isSelected()}
                    onClick={() => {
                      setSelectedProfile(profileId);
                      void battenStore.applyExperienceProfile(profileId, {
                        applyDefaults: true,
                        silent: true,
                      });
                    }}
                    class={`rounded-card border p-3.5 text-left flex flex-col gap-2 transition-colors ${
                      isSelected()
                        ? "border-fg bg-surface-2"
                        : "border-line bg-surface hover:bg-surface-hover"
                    }`}
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[13.5px] font-medium text-fg">{meta.label}</span>
                      <Show when={isSelected()}>
                        <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                      </Show>
                    </div>
                    <p class="text-[11.5px] text-muted leading-snug">{meta.tagline}</p>
                    <ul class="flex flex-col gap-1 pt-0.5 text-[11px] text-subtle">
                      <For each={meta.highlights}>
                        {(line) => <li>{line}</li>}
                      </For>
                    </ul>
                  </button>
                );
              }}
            </For>
          </div>
        </Show>

        <Show when={step() === 2}>
          <div class="flex flex-col gap-2">
            <Show
              when={readyProviders().length > 0}
              fallback={
                <div class="rounded-card border border-dashed border-line bg-surface-2/50 p-4 flex flex-col gap-2">
                  <span class="text-[13px] font-medium text-fg">No AI provider ready yet</span>
                  <span class="text-[12px] text-muted">
                    Connect Antigravity, Codex, Claude Code, Ollama, or an API key in Settings.
                  </span>
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        closeModal(true);
                        battenStore.openSettings("providers");
                      }}
                      class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 transition-opacity"
                    >
                      Open Providers
                    </button>
                  </div>
                </div>
              }
            >
              <p class="text-[12px] text-muted">
                Select which ready provider should be your default for new threads.
              </p>
              <div class="flex flex-col gap-1.5">
                <For each={readyProviders()}>
                  {(entry) => {
                    const isDefault = () =>
                      (battenStore.state.settings.defaultProfileId ??
                        battenStore.resolvedDefaultProfileId()) === entry.profile.id;
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          void battenStore.updateSettings({
                            defaultProfileId: entry.profile.id,
                            defaultModel: entry.profile.defaultModel || null,
                          })
                        }
                        class={`rounded-control border px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-colors ${
                          isDefault()
                            ? "border-fg bg-surface-2"
                            : "border-line bg-surface hover:bg-surface-hover"
                        }`}
                      >
                        <div class="flex items-center gap-2.5 min-w-0">
                          <ProviderLogo profile={entry.profile} class="w-4 h-4 text-fg shrink-0" />
                          <div class="flex flex-col min-w-0">
                            <span class="text-[13px] font-medium text-fg truncate">
                              {formatProviderDisplayName(entry.profile)}
                            </span>
                            <span class="text-[11.5px] text-muted truncate">
                              {formatModelDisplayName(entry.profile.defaultModel || "default")}
                            </span>
                          </div>
                        </div>
                        <span class="text-[11.5px] text-subtle shrink-0">
                          {isDefault() ? "Default" : "Use"}
                        </span>
                      </button>
                    );
                  }}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={step() === 3}>
          <div class="rounded-card border border-line bg-surface-2/40 p-4 flex flex-col gap-3">
            <div class="flex flex-col gap-1">
              <span class="text-[13px] font-medium text-fg">Default project folder (optional)</span>
              <span class="text-[12px] text-muted">
                Choose a repository or working folder now, or start with a blank conversation and pick a folder later.
              </span>
            </div>
            <Show when={battenStore.state.settings.defaultWorkingDirectory}>
              {(directory) => (
                <div class="rounded-control border border-line bg-surface px-3 py-2 text-[12px] font-mono text-fg truncate">
                  {directory()}
                </div>
              )}
            </Show>
            <div class="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => void battenStore.pickDefaultWorkspaceFolder()}
                class="h-8 rounded-pill bg-surface-2 border border-line hover:bg-surface-hover px-3.5 text-[12px] font-medium text-fg transition-colors inline-flex items-center gap-1.5"
              >
                <FolderIcon class="w-3.5 h-3.5 text-muted" />
                <span>Pick folder</span>
              </button>
              <Show when={battenStore.state.settings.defaultWorkingDirectory}>
                <button
                  type="button"
                  onClick={() => void battenStore.setDefaultWorkspaceFolder(null)}
                  class="h-8 rounded-pill px-3 text-[12px] text-muted hover:text-fg hover:bg-surface-hover transition-colors"
                >
                  Clear
                </button>
              </Show>
            </div>
          </div>
        </Show>

        <div class="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={() => closeModal(true)}
            class="h-8 rounded-pill px-3 text-[12px] text-muted hover:text-fg hover:bg-surface-2 transition-colors"
          >
            Skip
          </button>
          <div class="flex items-center gap-2">
            <Show when={step() > 1}>
              <button
                type="button"
                onClick={() => setStep((current) => (current === 3 ? 2 : 1))}
                class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 text-[12.5px] font-medium text-fg transition-colors"
              >
                Back
              </button>
            </Show>
            <Show
              when={step() < 3}
              fallback={
                <button
                  type="button"
                  disabled={finishing()}
                  onClick={() => void handleFinish()}
                  class="h-8 rounded-pill bg-action text-action-fg px-4 text-[12.5px] font-medium hover:opacity-90 transition-opacity disabled:opacity-60"
                >
                  {finishing() ? "Saving..." : "Start using batten"}
                </button>
              }
            >
              <button
                type="button"
                onClick={() => setStep((current) => (current === 1 ? 2 : 3))}
                class="h-8 rounded-pill bg-action text-action-fg px-4 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
              >
                Next
              </button>
            </Show>
          </div>
        </div>
      </div>
    </dialog>
  );
}
