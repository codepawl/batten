import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type {
  TasteBriefResponse,
  TasteCritiqueItem,
  TasteDials,
  TastePairCandidate,
  TasteScoreResponse,
} from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import { tasteStore } from "../state/taste-store";
import { PlugIcon, RetryIcon, SparkleIcon } from "./Icons";

function resolveCandidatePreview(
  candidate: TastePairCandidate | null,
  fallback?: string,
): { url: string; isHtml: boolean } {
  if (candidate) {
    const htmlSource = candidate.html_path || candidate.htmlPath;
    if (htmlSource) {
      return { url: htmlSource, isHtml: true };
    }
    const imageSource =
      candidate.imageUrl || candidate.imagePath || candidate.image || candidate.path || candidate.url;
    if (imageSource) {
      return { url: imageSource, isHtml: imageSource.toLowerCase().includes(".html") };
    }
  }
  const fallbackUrl = fallback ?? "";
  return { url: fallbackUrl, isHtml: fallbackUrl.toLowerCase().includes(".html") };
}

function formatBriefText(brief: TasteBriefResponse): string {
  if (brief.markdown && brief.markdown.trim().length > 0) {
    return brief.markdown.trim();
  }
  const lines: string[] = [];
  if (brief.prompt_brief) {
    lines.push(brief.prompt_brief.trim());
  } else if (brief.summary) {
    lines.push(brief.summary.trim());
  }
  if (brief.tokens && Object.keys(brief.tokens).length > 0) {
    lines.push("Tokens:");
    for (const [key, value] of Object.entries(brief.tokens)) {
      lines.push(`- ${key}: ${value}`);
    }
  }
  const avoidList = brief.anti_slop_rules ?? brief.avoid ?? brief.rules ?? [];
  if (avoidList.length > 0) {
    lines.push("Constraints:");
    for (const item of avoidList) {
      lines.push(`- ${item}`);
    }
  }
  return lines.join("\n").trim();
}

function readNormalizedScores(result: TasteScoreResponse): {
  craft: number | undefined;
  taste: number | undefined;
  maya: number | undefined;
  totalDisplay: string;
} {
  if (result.scores) {
    const rawTotal = result.scores.total_monotonic;
    return {
      craft: result.scores.v_det_craft,
      taste: result.scores.u_taste_proxy,
      maya: result.scores.u_maya_anti_slop,
      totalDisplay:
        typeof rawTotal === "number" && !Number.isNaN(rawTotal)
          ? `${rawTotal.toFixed(2)} pts`
          : "0.00 pts",
    };
  }
  const craftNumeric =
    typeof result.craft === "number"
      ? result.craft
      : typeof result.craft === "object" && result.craft
        ? result.craft.v_det
        : undefined;
  const fallbackTotal = result.total ?? result.score;
  return {
    craft: craftNumeric,
    taste: result.taste,
    maya: result.maya,
    totalDisplay: formatScorePercent(fallbackTotal),
  };
}

function readCritiqueItems(result: TasteScoreResponse): TasteCritiqueItem[] {
  if (Array.isArray(result.critique)) {
    return result.critique;
  }
  if (result.critique && typeof result.critique === "object") {
    const items: TasteCritiqueItem[] = [];
    for (const text of result.critique.craft_repairs ?? []) {
      items.push({ channel: "craft", message: text });
    }
    for (const text of result.critique.taste_shifts ?? []) {
      items.push({ channel: "taste", message: text });
    }
    for (const text of result.critique.slop_repulsions ?? []) {
      items.push({ channel: "anti-slop", message: text });
    }
    return items;
  }
  return [];
}

function formatScorePercent(value: number | undefined): string {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return "0%";
  }
  const normalized = value <= 1 ? value * 100 : value;
  return `${Math.round(Math.max(0, Math.min(100, normalized)))}%`;
}

function scoreBarWidth(value: number | undefined): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return 0;
  }
  const normalized = value <= 1 ? value * 100 : value;
  return Math.max(2, Math.min(100, normalized));
}

function ScaledHtmlPreview(props: { url: string; title: string }) {
  let wrapperReference: HTMLDivElement | undefined;
  const [scale, setScale] = createSignal(0.16);

  onMount(() => {
    if (!wrapperReference) {
      return;
    }
    const updateScale = () => {
      if (!wrapperReference) {
        return;
      }
      const width = wrapperReference.clientWidth;
      if (width > 0) {
        setScale(width / 1024);
      }
    };
    updateScale();
    const observer = new ResizeObserver(updateScale);
    observer.observe(wrapperReference);
    onCleanup(() => observer.disconnect());
  });

  return (
    <div
      ref={wrapperReference}
      class="w-full aspect-[4/3] rounded-[6px] overflow-hidden bg-surface-2 relative"
    >
      <iframe
        sandbox=""
        src={props.url}
        title={props.title}
        style={{
          width: "1024px",
          height: "768px",
          transform: `scale(${scale()})`,
          "transform-origin": "top left",
        }}
        class="absolute top-0 left-0 border-0 pointer-events-none"
      />
    </div>
  );
}

export function TastePanel() {
  const workspaceId = createMemo(() => {
    const activeThread = battenStore.state.threads.find(
      (entry) => entry.id === battenStore.state.activeThreadId,
    );
    if (!activeThread || battenStore.isScratchDirectory(activeThread.workingDirectory)) {
      return "general";
    }
    return basenameOfPath(activeThread.workingDirectory).toLowerCase();
  });

  const session = createMemo(() => tasteStore.getSession(workspaceId()));
  const status = () => tasteStore.state.status;
  const statusLoading = () => tasteStore.state.statusLoading;
  const statusError = () => tasteStore.state.statusError;
  const dials = () => tasteStore.state.dials;

  const scoringMode = () => session().scoringMode;
  const setScoringMode = (mode: "fast" | "deep") => {
    tasteStore.patchSession(workspaceId(), { scoringMode: mode }, true);
  };
  const currentPair = () => session().currentPair;
  const pairLoading = () => session().pairLoading;
  const choiceSubmitting = () => session().choiceSubmitting;
  const choiceNote = () => session().choiceNote;
  const setChoiceNote = (note: string) => {
    tasteStore.patchSession(workspaceId(), { choiceNote: note });
  };
  const picksCount = () => session().picksCount;
  const confidence = () => session().confidence;
  const brief = () => session().brief;
  const briefLoading = () => session().briefLoading;
  const scoreTarget = () => session().scoreTarget;
  const setScoreTarget = (target: string) => {
    tasteStore.patchSession(workspaceId(), { scoreTarget: target }, true);
  };
  const scoreResult = () => session().scoreResult;
  const scoreLoading = () => session().scoreLoading;
  const actionError = () => session().actionError;

  const leftOption = createMemo<TastePairCandidate | null>(() => {
    const pair = currentPair();
    if (!pair) {
      return null;
    }
    return (
      pair.option_a ??
      pair.optionA ??
      pair.left ??
      pair.candidates?.[0] ??
      (pair.imageA || pair.leftImage
        ? { id: "a", label: "Option A", imageUrl: pair.imageA ?? pair.leftImage }
        : null)
    );
  });

  const rightOption = createMemo<TastePairCandidate | null>(() => {
    const pair = currentPair();
    if (!pair) {
      return null;
    }
    return (
      pair.option_b ??
      pair.optionB ??
      pair.right ??
      pair.candidates?.[1] ??
      (pair.imageB || pair.rightImage
        ? { id: "b", label: "Option B", imageUrl: pair.imageB ?? pair.rightImage }
        : null)
    );
  });

  const activePairId = createMemo(() => {
    const pair = currentPair();
    return pair?.pair_id ?? pair?.pairId ?? "";
  });

  const refreshStatus = async () => {
    await tasteStore.refreshStatus(true);
  };

  const loadNextPair = async () => {
    await tasteStore.loadNextPair(workspaceId());
  };

  const handlePick = async (choiceKey: "a" | "b" | string) => {
    const pairId = activePairId();
    const ok = await tasteStore.submitChoice(workspaceId(), pairId, choiceKey, choiceNote());
    if (ok) {
      battenStore.showToast("Taste choice recorded");
    }
  };

  const updateDial = (key: keyof TasteDials, value: number) => {
    tasteStore.updateDial(key, value);
  };

  const handleExportBrief = async () => {
    await tasteStore.loadBrief(workspaceId());
  };

  const handleInsertBrief = () => {
    const activeBrief = brief();
    if (!activeBrief) {
      return;
    }
    const text = formatBriefText(activeBrief);
    if (!text) {
      return;
    }
    const existing = battenStore.state.composerDraft.trim();
    battenStore.setState(
      "composerDraft",
      existing ? `${existing}\n\nTaste brief:\n${text}` : `Taste brief:\n${text}`,
    );
    battenStore.showToast("Inserted taste brief");
  };

  const handleScoreRender = async () => {
    await tasteStore.runScore(workspaceId());
  };

  const handleSendCritiqueToChat = () => {
    const result = scoreResult();
    if (!result) {
      return;
    }
    const metrics = readNormalizedScores(result);
    const lines = [
      `Taste render critique (${scoreTarget().trim()}, mode: ${result.mode ?? scoringMode()}):`,
      `Craft: ${formatScorePercent(metrics.craft)}, Taste: ${formatScorePercent(metrics.taste)}, MAYA: ${formatScorePercent(metrics.maya)}`,
    ];
    for (const item of readCritiqueItems(result)) {
      const channel = item.channel ?? item.category ?? "critique";
      const message = item.message ?? item.detail ?? "";
      const selector = item.selector ? ` (${item.selector})` : "";
      if (message) {
        lines.push(`- [${channel}] ${message}${selector}`);
      }
    }
    battenStore.setState("composerDraft", lines.join("\n"));
    battenStore.showToast("Sent critique to prompt");
  };

  onMount(() => {
    if (!status()) {
      void tasteStore.refreshStatus();
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (battenStore.state.inspectorTab !== "taste" || !status()?.configured) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "1" && leftOption()) {
        event.preventDefault();
        void handlePick("a");
      } else if (event.key === "2" && rightOption()) {
        event.preventDefault();
        void handlePick("b");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    onCleanup(() => window.removeEventListener("keydown", handleKeyDown));
  });

  const dialRows: Array<{
    key: keyof TasteDials;
    label: string;
    min: number;
    max: number;
    low: string;
    high: string;
  }> = [
    { key: "density", label: "Density", min: -1, max: 1, low: "Airy", high: "Dense" },
    { key: "warmth", label: "Warmth", min: -1, max: 1, low: "Cool", high: "Warm" },
    { key: "maya_kappa", label: "Novelty", min: 0, max: 1, low: "Classic", high: "Bold" },
    { key: "anti_slop_eta", label: "Anti-Slop", min: 0, max: 1, low: "Soft", high: "Strict" },
  ];

  return (
    <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-3.5 batten-scroll-contain min-h-0">
      <Show when={statusLoading() && !status()}>
        <div class="rounded-card border border-line bg-surface-2/40 p-4 flex flex-col gap-2.5" aria-busy="true">
          <span class="text-[12.5px] batten-shimmer-text self-start">Checking planish MCP status</span>
          <div class="h-2.5 rounded-[4px] batten-skeleton-bar" style={{ width: "68%" }} />
        </div>
      </Show>

      <Show when={statusError()}>
        <div class="rounded-card border border-bad/40 bg-bad/10 px-3 py-2 text-[12px] text-bad">
          {statusError()}
        </div>
      </Show>

      <Show when={!statusLoading() && status() && !status()!.configured}>
        <div class="rounded-card border border-dashed border-line bg-surface p-4 flex flex-col gap-3">
          <div class="flex items-start gap-2.5">
            <PlugIcon class="w-4 h-4 text-muted shrink-0 mt-0.5" />
            <div class="flex flex-col gap-1 min-w-0">
              <span class="text-[13px] font-medium text-fg">planish MCP not configured</span>
              <span class="text-[12px] text-muted leading-relaxed">
                batten auto-detects <span class="font-mono text-fg">~/Documents/planish</span> or a{" "}
                <span class="font-mono text-fg">planish</span> server in{" "}
                <span class="font-mono text-fg">mcp.json</span>.
              </span>
            </div>
          </div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              onClick={() => battenStore.openSettings("mcp")}
              class="rounded-pill bg-action text-action-fg px-3 py-1.5 text-[12px] font-medium hover:opacity-90 transition-opacity"
            >
              Open MCP Settings
            </button>
            <button
              type="button"
              onClick={() => void refreshStatus()}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3 py-1.5 text-[12px] font-medium text-fg transition-colors"
            >
              Recheck
            </button>
          </div>
        </div>
      </Show>

      <Show when={status()?.configured}>
        <div class={`flex items-center justify-between gap-2 transition-opacity ${statusLoading() ? "opacity-70" : ""}`}>
          <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2">
            <button
              type="button"
              aria-pressed={scoringMode() === "fast"}
              onClick={() => setScoringMode("fast")}
              class={`px-2.5 py-1 rounded-pill text-[11.5px] font-medium transition-colors whitespace-nowrap ${
                scoringMode() === "fast"
                  ? "bg-surface text-fg shadow-viewport"
                  : "text-muted hover:text-fg"
              }`}
            >
              Fast
            </button>
            <button
              type="button"
              aria-pressed={scoringMode() === "deep"}
              onClick={() => setScoringMode("deep")}
              class={`px-2.5 py-1 rounded-pill text-[11.5px] font-medium transition-colors whitespace-nowrap ${
                scoringMode() === "deep"
                  ? "bg-surface text-fg shadow-viewport"
                  : "text-muted hover:text-fg"
              }`}
            >
              Deep GPU
            </button>
          </div>
          <div class="flex items-center gap-1.5 text-[11px] text-subtle">
            <span
              class={`w-1.5 h-1.5 rounded-full ${
                status()?.running ? "bg-ok" : "bg-fg/25"
              }`}
            />
            <span>{status()?.running ? "Warm" : "Idle"}</span>
            <button
              type="button"
              aria-label="Refresh taste status"
              title="Refresh status"
              onClick={() => void refreshStatus()}
              class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
            >
              <RetryIcon class="w-3 h-3" />
            </button>
          </div>
        </div>

        <Show when={actionError()}>
          <div class="rounded-card border border-bad/40 bg-bad/10 px-3 py-2 text-[12px] text-bad">
            {actionError()}
          </div>
        </Show>

        <section class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2.5">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <SparkleIcon class="w-3.5 h-3.5 text-muted shrink-0" />
              <span class="text-[12.5px] font-medium text-fg">A/B calibration</span>
              <span class="text-[11px] font-mono text-subtle tabular-nums">
                {picksCount()} {picksCount() === 1 ? "pick" : "picks"}
                {confidence() !== null ? ` (${Math.round(confidence()! * 100)}%)` : ""}
              </span>
            </div>
            <button
              type="button"
              disabled={pairLoading()}
              onClick={() => void loadNextPair()}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 py-1 text-[11.5px] font-medium text-fg disabled:opacity-50 transition-colors shrink-0"
            >
              {pairLoading() ? "Loading..." : currentPair() ? "Next pair" : "Start"}
            </button>
          </div>

          <Show
            when={leftOption() && rightOption()}
            fallback={
              <div class="rounded-control border border-dashed border-line p-3 text-[12px] text-subtle text-center">
                Click Start to calibrate preferences for{" "}
                <span class="font-mono text-fg">{workspaceId()}</span>
              </div>
            }
          >
            <div class="grid grid-cols-2 gap-2">
              <For each={[
                {
                  keycap: "1",
                  choiceKey: "a" as const,
                  option: leftOption()!,
                  fallback: currentPair()?.imageA ?? currentPair()?.leftImage,
                },
                {
                  keycap: "2",
                  choiceKey: "b" as const,
                  option: rightOption()!,
                  fallback: currentPair()?.imageB ?? currentPair()?.rightImage,
                },
              ]}>
                {(card) => {
                  const preview = () => resolveCandidatePreview(card.option, card.fallback);
                  return (
                    <button
                      type="button"
                      disabled={choiceSubmitting()}
                      onClick={() => void handlePick(card.choiceKey)}
                      class="rounded-control border border-line bg-surface-2/40 hover:bg-surface-hover hover:border-fg/40 p-1.5 flex flex-col gap-1.5 text-left transition-colors disabled:opacity-50 min-w-0"
                    >
                      <Show
                        when={preview().url}
                        fallback={
                          <div class="w-full aspect-[4/3] rounded-[6px] bg-surface-2 flex items-center justify-center text-[11px] text-subtle">
                            No preview
                          </div>
                        }
                      >
                        <Show
                          when={preview().isHtml}
                          fallback={
                            <img
                              src={preview().url}
                              alt={card.option.label ?? `Option ${card.keycap}`}
                              class="w-full aspect-[4/3] rounded-[6px] object-cover bg-surface-2"
                            />
                          }
                        >
                          <ScaledHtmlPreview
                            url={preview().url}
                            title={card.option.label ?? `Option ${card.keycap}`}
                          />
                        </Show>
                      </Show>
                      <div class="flex items-center gap-1.5 min-w-0 px-0.5">
                        <span class="w-4 h-4 rounded-[4px] bg-surface text-muted font-mono text-[10.5px] flex items-center justify-center shrink-0">
                          {card.keycap}
                        </span>
                        <span class="text-[11.5px] font-medium text-fg truncate">
                          {card.option.label ?? `Option ${card.keycap}`}
                        </span>
                      </div>
                    </button>
                  );
                }}
              </For>
            </div>
            <input
              type="text"
              value={choiceNote()}
              onInput={(event) => setChoiceNote(event.currentTarget.value)}
              placeholder="Why it wins (optional)"
              aria-label="Optional rationale for taste choice"
              class="h-8 rounded-control border border-line bg-surface px-2.5 text-[12px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg"
            />
          </Show>
        </section>

        <section class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[12.5px] font-medium text-fg">Dials & brief</span>
            <span class="text-[11px] text-subtle">
              {scoringMode() === "fast" ? "<2s, 0 VRAM" : "RTX 3060 Dual-View"}
            </span>
          </div>

          <div class="flex flex-col gap-2">
            <For each={dialRows}>
              {(row) => (
                <div class="flex flex-col gap-1">
                  <div class="flex items-center justify-between text-[11.5px]">
                    <span class="text-fg font-medium">{row.label}</span>
                    <span class="font-mono text-subtle tabular-nums">
                      {row.low} / {dials()[row.key].toFixed(2)} / {row.high}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={row.min}
                    max={row.max}
                    step="0.05"
                    aria-label={row.label}
                    value={dials()[row.key]}
                    onInput={(event) => updateDial(row.key, Number(event.currentTarget.value))}
                    class="w-full accent-[var(--fg)] h-1.5 cursor-pointer"
                  />
                </div>
              )}
            </For>
          </div>

          <div class="flex items-center gap-1.5 pt-1">
            <button
              type="button"
              disabled={briefLoading()}
              onClick={() => void handleExportBrief()}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3 py-1.5 text-[12px] font-medium text-fg disabled:opacity-50 transition-colors"
            >
              {briefLoading() ? "Exporting..." : "Export brief"}
            </button>
            <Show when={brief()}>
              <button
                type="button"
                onClick={handleInsertBrief}
                class="rounded-pill bg-action text-action-fg px-3 py-1.5 text-[12px] font-medium hover:opacity-90 transition-opacity"
              >
                Insert in prompt
              </button>
            </Show>
          </div>

          <Show when={brief()}>
            <pre class="rounded-control bg-code-bg p-2.5 text-[11px] font-mono text-fg whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
              {formatBriefText(brief()!)}
            </pre>
          </Show>
        </section>

        <section class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2.5">
          <span class="text-[12.5px] font-medium text-fg">Score render</span>
          <div class="flex items-center gap-1.5">
            <input
              type="text"
              value={scoreTarget()}
              onInput={(event) => setScoreTarget(event.currentTarget.value)}
              placeholder="http://127.0.0.1:4710 or path/to/index.html"
              aria-label="URL or HTML path to score"
              class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-2.5 font-mono text-[11.5px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg"
            />
            <button
              type="button"
              disabled={scoreLoading() || !scoreTarget().trim()}
              onClick={() => void handleScoreRender()}
              class="rounded-pill bg-action text-action-fg px-3 h-8 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity shrink-0"
            >
              {scoreLoading() ? "Scoring..." : "Score"}
            </button>
          </div>

          <Show when={scoreResult()}>
            {(result) => {
              const metrics = () => readNormalizedScores(result());
              const critiqueList = () => readCritiqueItems(result());
              return (
                <div class="flex flex-col gap-2.5 pt-1">
                  <div class="flex items-center justify-between text-[12px]">
                    <span class="font-medium text-fg">Total score</span>
                    <span class="font-mono font-medium text-fg tabular-nums">
                      {metrics().totalDisplay}
                    </span>
                  </div>
                  <div class="flex flex-col gap-1.5">
                    <For each={[
                      { label: "Craft", value: metrics().craft, barClass: "bg-ok" },
                      { label: "Taste", value: metrics().taste, barClass: "bg-info" },
                      { label: "MAYA", value: metrics().maya, barClass: "bg-warn" },
                    ]}>
                      {(metric) => (
                        <div class="flex items-center gap-2 text-[11.5px]">
                          <span class="w-11 text-muted shrink-0">{metric.label}</span>
                          <div class="flex-1 h-1.5 rounded-pill bg-surface-2 overflow-hidden">
                            <div
                              class={`h-full rounded-pill ${metric.barClass}`}
                              style={{ width: `${scoreBarWidth(metric.value)}%` }}
                            />
                          </div>
                          <span class="w-9 text-right font-mono text-fg tabular-nums shrink-0">
                            {formatScorePercent(metric.value)}
                          </span>
                        </div>
                      )}
                    </For>
                  </div>

                  <Show when={critiqueList().length > 0}>
                    <div class="flex flex-col gap-1">
                      <For each={critiqueList()}>
                        {(item) => (
                          <div class="rounded-control bg-code-bg px-2.5 py-1.5 text-[11.5px] flex flex-col gap-0.5">
                            <span class="font-mono text-[10.5px] uppercase text-muted">
                              {item.channel ?? item.category ?? "critique"}
                            </span>
                            <span class="text-fg leading-snug">
                              {item.message ?? item.detail}
                            </span>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>

                  <button
                    type="button"
                    onClick={handleSendCritiqueToChat}
                    class="self-start rounded-pill bg-surface-2 hover:bg-surface-hover px-3 py-1 text-[11.5px] font-medium text-fg transition-colors"
                  >
                    Send critique to chat
                  </button>
                </div>
              );
            }}
          </Show>
        </section>
      </Show>
    </div>
  );
}
