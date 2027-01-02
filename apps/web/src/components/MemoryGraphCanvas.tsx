import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { computeDotGridStyle } from "../lib/memory-canvas-camera";
import type {
  MemoryGraphInput,
  MemoryGraphMode,
  MemoryGraphModel,
  MemoryGraphNode,
  MemoryGraphNodeId,
  MemoryGraphNodeTone,
} from "../lib/memory-graph";
import {
  buildSimulationSuggestions,
  type MemorySimulationResult,
  simulateMemoryTurn,
} from "../lib/memory-simulate";
import {
  CheckCircleIcon,
  ClockIcon,
  CodeIcon,
  FileIcon,
  FolderIcon,
  LayersIcon,
  PlugIcon,
  PlusIcon,
  SlidersIcon,
  SparkleIcon,
} from "./Icons";
import { MemoryCanvasContextMenu } from "./MemoryCanvasContextMenu";
import { MemorySimulateBar } from "./MemorySimulateBar";
import { useMemoryCanvasInteractions } from "./useMemoryCanvasInteractions";

export interface MemoryGraphCanvasProps {
  mode: MemoryGraphMode;
  model: MemoryGraphModel;
  graphInput: MemoryGraphInput;
  selectedId: MemoryGraphNodeId | null;
  dreaming: boolean;
  onChangeMode: (next: MemoryGraphMode) => void;
  onSelectNode: (id: MemoryGraphNodeId) => void;
  onAddRule: () => void;
  onRunDream: () => void;
}

export function renderMemoryNodeIcon(node: Pick<MemoryGraphNode, "id" | "kind" | "tone">) {
  if (node.id === "frozen-memory") {
    return <FileIcon class="w-3.5 h-3.5 shrink-0 text-info" />;
  }
  if (node.id === "frozen-user") {
    return <SlidersIcon class="w-3.5 h-3.5 shrink-0 text-info" />;
  }
  if (node.id === "learning-candidates") {
    return <ClockIcon class={`w-3.5 h-3.5 shrink-0 ${node.tone === "warn" ? "text-warn" : "text-muted"}`} />;
  }
  if (node.id === "autodream") {
    return <SparkleIcon class="w-3.5 h-3.5 shrink-0 text-muted" />;
  }
  if (node.kind === "skill") {
    return <CodeIcon class="w-3.5 h-3.5 shrink-0 text-info" />;
  }
  if (node.kind === "extension") {
    return <PlugIcon class={`w-3.5 h-3.5 shrink-0 ${node.tone === "ok" ? "text-ok" : "text-muted"}`} />;
  }
  if (node.kind === "project") {
    return <FolderIcon class="w-3.5 h-3.5 shrink-0 text-muted" />;
  }
  if (node.kind === "output") {
    return <LayersIcon class="w-3.5 h-3.5 shrink-0 text-ok" />;
  }
  const color = node.tone === "ok" ? "text-ok" : node.tone === "warn" ? "text-warn" : "text-muted";
  return <CheckCircleIcon class={`w-3.5 h-3.5 shrink-0 ${color}`} />;
}

function edgeStrokeColor(tone: MemoryGraphNodeTone): string {
  if (tone === "ok") return "var(--ok)";
  if (tone === "info") return "var(--info)";
  if (tone === "warn") return "var(--warn)";
  if (tone === "bad") return "var(--bad)";
  return "var(--muted)";
}

function badgeClass(tone: MemoryGraphNodeTone): string {
  if (tone === "ok") return "bg-ok/15 text-ok";
  if (tone === "info") return "bg-info/15 text-info";
  if (tone === "warn") return "bg-warn/15 text-warn";
  if (tone === "bad") return "bg-bad/15 text-bad";
  return "bg-surface-2 text-muted";
}

function markerIdForTone(tone: MemoryGraphNodeTone): string {
  return `batten-mg-arrow-${tone}`;
}

export function MemoryGraphCanvas(props: MemoryGraphCanvasProps) {
  const [hoveredId, setHoveredId] = createSignal<MemoryGraphNodeId | null>(null);
  const [simulateOpen, setSimulateOpen] = createSignal(false);
  const [simPrompt, setSimPrompt] = createSignal("");
  const [simActiveQuery, setSimActiveQuery] = createSignal<string | null>(null);
  const [simStage, setSimStage] = createSignal(4);
  const simTimers: number[] = [];

  const clearSimTimers = () => {
    while (simTimers.length > 0) {
      window.clearTimeout(simTimers.pop());
    }
  };
  onCleanup(clearSimTimers);

  const canvas = useMemoryCanvasInteractions({
    mode: () => props.mode,
    model: () => props.model,
  });

  const simSuggestions = createMemo(() => buildSimulationSuggestions(props.graphInput));
  const simResult = createMemo<MemorySimulationResult | null>(() => {
    const query = simActiveQuery();
    if (!simulateOpen() || query === null) {
      return null;
    }
    return simulateMemoryTurn(query, props.graphInput, props.model);
  });

  const prefersReducedMotion = () =>
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const playStageAnimation = () => {
    clearSimTimers();
    if (prefersReducedMotion()) {
      setSimStage(4);
      return;
    }
    setSimStage(1);
    simTimers.push(window.setTimeout(() => setSimStage(2), 220));
    simTimers.push(window.setTimeout(() => setSimStage(3), 460));
    simTimers.push(window.setTimeout(() => setSimStage(4), 700));
  };

  const runSimulation = (promptOverride?: string) => {
    const text = (promptOverride ?? simPrompt()).trim() || simSuggestions()[0] || "Summarize project rules";
    setSimPrompt(text);
    setSimActiveQuery(text);
    playStageAnimation();
  };

  createEffect(() => {
    // Re-evaluate simulation smoothly when switching between System Flow & Knowledge Map.
    void props.mode;
    if (simActiveQuery() !== null && simulateOpen()) {
      setSimStage(4);
    }
  });

  const activeFocusId = () => hoveredId() ?? props.selectedId ?? "prompt-assembly";
  const isEdgeHighlighted = (from: MemoryGraphNodeId, to: MemoryGraphNodeId) => {
    const focus = activeFocusId();
    return from === focus || to === focus;
  };
  const simActiveEdgeSet = createMemo(() => new Set(simResult()?.activeEdgeIds ?? []));
  const simActiveNodeSet = createMemo(() => new Set(simResult()?.activeNodeIds ?? []));

  return (
    <div class="rounded-card border border-line bg-surface overflow-hidden flex flex-col">
      <div class="px-3.5 py-2.5 bg-surface-2/60 flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex flex-wrap items-center gap-2.5">
          <div class="inline-flex items-center rounded-pill bg-surface border border-line p-0.5 gap-0.5">
            <button
              type="button"
              onClick={() => props.onChangeMode("flow")}
              class={`px-3 py-1 rounded-pill text-[12px] font-medium transition-colors ${
                props.mode === "flow"
                  ? "bg-action text-action-fg"
                  : "text-muted hover:text-fg"
              }`}
            >
              System Flow
            </button>
            <button
              type="button"
              onClick={() => props.onChangeMode("knowledge")}
              class={`px-3 py-1 rounded-pill text-[12px] font-medium transition-colors ${
                props.mode === "knowledge"
                  ? "bg-action text-action-fg"
                  : "text-muted hover:text-fg"
              }`}
            >
              Knowledge Map
            </button>
          </div>

          <div class="hidden sm:flex items-center gap-3 text-[11px] text-muted select-none">
            <span class="inline-flex items-center gap-1.5">
              <svg width="18" height="6" viewBox="0 0 18 6" aria-hidden="true">
                <line x1="0" y1="3" x2="18" y2="3" stroke="var(--fg)" stroke-opacity="0.55" stroke-width="1.5" />
              </svg>
              <span>Injected</span>
            </span>
            <span class="inline-flex items-center gap-1.5">
              <svg width="18" height="6" viewBox="0 0 18 6" aria-hidden="true">
                <line x1="0" y1="3" x2="18" y2="3" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="4 3" />
              </svg>
              <span>Auto-curated</span>
            </span>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-sim-toggle="true"
            aria-pressed={simulateOpen()}
            onClick={() => {
              const next = !simulateOpen();
              setSimulateOpen(next);
              if (!next) {
                clearSimTimers();
                setSimActiveQuery(null);
              }
            }}
            class={`h-7 rounded-pill px-3 text-[12px] font-medium flex items-center gap-1.5 transition-colors ${
              simulateOpen()
                ? "bg-action text-action-fg"
                : "bg-surface border border-line hover:bg-surface-hover text-fg"
            }`}
          >
            <svg class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M6 4.5v15l13-7.5-13-7.5Z" />
            </svg>
            <span>Simulate</span>
          </button>
          <button
            type="button"
            onClick={() => props.onAddRule()}
            class="h-7 rounded-pill bg-action text-action-fg px-3 text-[12px] font-medium flex items-center gap-1 hover:opacity-90 transition-opacity"
          >
            <PlusIcon class="w-3.5 h-3.5" />
            <span>Add rule</span>
          </button>
          <button
            type="button"
            disabled={props.dreaming}
            onClick={() => props.onRunDream()}
            class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-hover px-3 text-[12px] font-medium text-fg flex items-center gap-1.5 disabled:opacity-50 transition-colors"
          >
            <SparkleIcon class="w-3.5 h-3.5" />
            <span>{props.dreaming ? "Running..." : "Run AutoDream"}</span>
          </button>
        </div>
      </div>

      <Show when={simulateOpen()}>
        <MemorySimulateBar
          prompt={simPrompt()}
          suggestions={simSuggestions()}
          result={simResult()}
          animatingStage={simStage()}
          onPromptChange={setSimPrompt}
          onRun={runSimulation}
          onReplay={playStageAnimation}
          onClear={() => {
            clearSimTimers();
            setSimActiveQuery(null);
          }}
          onClose={() => {
            clearSimTimers();
            setSimulateOpen(false);
            setSimActiveQuery(null);
          }}
          onSelectNode={(id) => props.onSelectNode(id)}
        />
      </Show>

      <div
        ref={canvas.setViewportRef}
        data-memory-canvas-viewport="true"
        onPointerDown={canvas.handlePointerDown}
        onPointerMove={canvas.handlePointerMove}
        onPointerUp={canvas.finishPointer}
        onPointerCancel={canvas.finishPointer}
        onContextMenu={canvas.handleContextMenu}
        onDblClick={canvas.handleDoubleClick}
        style={computeDotGridStyle(canvas.camera())}
        class={`relative w-full h-[380px] sm:h-[420px] xl:h-[460px] overflow-hidden select-none touch-none ${
          canvas.dragMode() === "none" ? "cursor-grab" : "cursor-grabbing"
        }`}
      >
        <div
          data-memory-canvas-world="true"
          style={{
            transform: `translate(${Math.round(canvas.camera().x)}px, ${Math.round(canvas.camera().y)}px)`,
          }}
          class="absolute top-0 left-0"
        >
          <div
            data-memory-canvas-zoom="true"
            style={{
              zoom: canvas.camera().scale,
              width: `${canvas.positionedModel().viewBoxWidth}px`,
              height: `${canvas.positionedModel().viewBoxHeight}px`,
            }}
            class="relative"
          >
          <svg
            width={canvas.positionedModel().viewBoxWidth}
            height={canvas.positionedModel().viewBoxHeight}
            viewBox={`0 0 ${canvas.positionedModel().viewBoxWidth} ${canvas.positionedModel().viewBoxHeight}`}
            class="absolute inset-0 z-0 overflow-visible pointer-events-none"
            aria-hidden="true"
          >
            <defs>
              <For each={["neutral", "ok", "info", "warn", "bad"] as MemoryGraphNodeTone[]}>
                {(tone) => (
                  <marker
                    id={markerIdForTone(tone)}
                    viewBox="0 0 10 10"
                    refX="8.5"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={edgeStrokeColor(tone)} />
                  </marker>
                )}
              </For>
            </defs>

            <Show when={!canvas.hasCustomLayout()}>
              <For each={canvas.positionedModel().groups}>
                {(group) => (
                  <g data-graph-group={group.id}>
                    <rect
                      x={group.x}
                      y={group.y}
                      width={group.width}
                      height={group.height}
                      rx="14"
                      fill="color-mix(in srgb, var(--surface-2) 26%, transparent)"
                      stroke="var(--line)"
                      stroke-width="1"
                      stroke-dasharray="5 4"
                    />
                    <text
                      x={group.x + 12}
                      y={group.y + 18}
                      fill="var(--subtle)"
                      font-size="10"
                      font-weight="600"
                      letter-spacing="0.06em"
                      style={{ "text-transform": "uppercase" }}
                    >
                      {group.label}
                    </text>
                  </g>
                )}
              </For>
            </Show>

            <For each={canvas.positionedModel().edges}>
              {(edge) => {
                const sim = () => simResult();
                const simEdgeActive = () => {
                  const res = sim();
                  if (!res) return false;
                  const targetStage = res.nodeStages[edge.to] ?? 4;
                  return simActiveEdgeSet().has(edge.id) && targetStage <= simStage();
                };
                const highlighted = () =>
                  sim() ? simEdgeActive() : isEdgeHighlighted(edge.from, edge.to);
                const strokeOpacity = () => {
                  if (sim()) {
                    return simEdgeActive() ? 0.96 : 0.14;
                  }
                  return highlighted() ? 0.92 : 0.28;
                };
                return (
                  <g>
                    <path
                      d={edge.path}
                      fill="none"
                      stroke={edgeStrokeColor(edge.tone)}
                      stroke-width={simEdgeActive() ? 2.4 : highlighted() ? 2 : 1.35}
                      stroke-dasharray={edge.dashed ? "5 4" : undefined}
                      stroke-opacity={strokeOpacity()}
                      marker-end={`url(#${markerIdForTone(edge.tone)})`}
                      class="transition-opacity duration-200"
                    />
                    <Show when={simEdgeActive() && !prefersReducedMotion()}>
                      <circle
                        data-sim-pulse={edge.id}
                        r="3.5"
                        fill={edgeStrokeColor(edge.tone)}
                      >
                        <animateMotion dur="1.15s" repeatCount="indefinite" path={edge.path} />
                      </circle>
                    </Show>
                  </g>
                );
              }}
            </For>
          </svg>

          <For each={canvas.positionedModel().nodes}>
            {(node) => {
              const isSelected = () => props.selectedId === node.id;
              const isCompact = () => node.height <= 56;
              const simStageForNode = () => simResult()?.nodeStages[node.id];
              const simState = () => {
                const res = simResult();
                if (!res) return "none";
                const stage = simStageForNode();
                if (simActiveNodeSet().has(node.id) && stage !== undefined && stage <= simStage()) {
                  return "active";
                }
                return "dim";
              };
              const nodeBorderClass = () => {
                if (simState() === "active") {
                  return node.tone === "info"
                    ? "bg-surface border-info shadow-card ring-1 ring-info/25"
                    : "bg-surface border-ok shadow-card ring-1 ring-ok/25";
                }
                if (isSelected()) {
                  return "bg-surface border-fg shadow-card ring-1 ring-fg/15";
                }
                return "bg-surface border-line hover:border-fg/40 shadow-xs";
              };
              return (
                <button
                  type="button"
                  data-graph-node={node.id}
                  data-sim-state={simState()}
                  aria-pressed={isSelected()}
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${node.width}px`,
                    height: `${node.height}px`,
                  }}
                  onMouseEnter={() => setHoveredId(node.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onFocus={() => setHoveredId(node.id)}
                  onBlur={() => setHoveredId(null)}
                  onClick={() => {
                    if (canvas.consumeSuppressedClick()) {
                      return;
                    }
                    props.onSelectNode(node.id);
                  }}
                  class={`absolute z-10 rounded-card border text-left px-3 py-2 flex flex-col justify-between transition-[transform,opacity,border-color,background-color] overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-fg ${
                    canvas.dragMode() === "node" ? "cursor-grabbing" : "cursor-pointer"
                  } ${simState() === "dim" ? "opacity-40" : "opacity-100"} ${nodeBorderClass()}`}
                >
                  <div class="flex items-start justify-between gap-1.5 min-w-0">
                    <span class="flex items-center gap-1.5 min-w-0">
                      {renderMemoryNodeIcon(node)}
                      <span class="text-[12.5px] font-medium text-fg truncate leading-tight">
                        {node.title}
                      </span>
                    </span>
                    <Show
                      when={simState() === "active" && simStageForNode() !== undefined}
                      fallback={
                        <Show when={node.badge}>
                          <span
                            class={`px-1.5 py-0.5 rounded-chip text-[11px] font-medium leading-none shrink-0 ${badgeClass(node.tone)}`}
                          >
                            {node.badge}
                          </span>
                        </Show>
                      }
                    >
                      <span
                        class={`w-4 h-4 rounded-pill text-[9.5px] font-mono font-semibold flex items-center justify-center shrink-0 ${
                          node.tone === "info" ? "bg-info/15 text-info" : "bg-ok/15 text-ok"
                        }`}
                      >
                        {simStageForNode()}
                      </span>
                    </Show>
                  </div>
                  <Show when={!isCompact()}>
                    <span class="text-[11px] text-muted truncate leading-tight">
                      {node.subtitle}
                    </span>
                  </Show>
                  <span class="text-[10.5px] font-mono tabular-nums text-subtle truncate leading-tight">
                    {node.metric}
                  </span>
                </button>
              );
            }}
          </For>
          </div>
        </div>

        <div
          data-canvas-hud="true"
          class="absolute right-3 bottom-3 z-20 inline-flex items-center gap-0.5 rounded-pill bg-surface/95 border border-line shadow-card backdrop-blur-sm p-1 text-fg"
        >
          <button
            type="button"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => canvas.zoomByFactor(1 / 1.15)}
            class="w-7 h-7 rounded-pill hover:bg-surface-2 flex items-center justify-center text-muted hover:text-fg transition-colors"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
          <button
            type="button"
            aria-label="Reset zoom to 100%"
            title="Reset zoom (100%)"
            data-canvas-zoom-label="true"
            onClick={canvas.resetZoomTo100}
            class="h-7 px-2 rounded-pill hover:bg-surface-2 font-mono tabular-nums text-[11.5px] text-fg transition-colors"
          >
            {Math.round(canvas.camera().scale * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => canvas.zoomByFactor(1.15)}
            class="w-7 h-7 rounded-pill hover:bg-surface-2 flex items-center justify-center text-muted hover:text-fg transition-colors"
          >
            <PlusIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={canvas.fitToView}
            class="h-7 px-2.5 rounded-pill hover:bg-surface-2 text-[11.5px] font-medium text-muted hover:text-fg transition-colors"
          >
            Fit
          </button>
          <Show when={canvas.hasCustomLayout()}>
            <button
              type="button"
              data-canvas-reset-layout="true"
              onClick={canvas.resetLayout}
              class="h-7 px-2.5 rounded-pill bg-surface-2 hover:bg-surface-hover text-[11.5px] font-medium text-fg transition-colors"
            >
              Reset layout
            </button>
          </Show>
        </div>

        <Show when={canvas.contextMenu()}>
          {(menu) => (
            <MemoryCanvasContextMenu
              x={menu().x}
              y={menu().y}
              viewportWidth={canvas.viewportSize().width}
              viewportHeight={canvas.viewportSize().height}
              targetNode={menu().node}
              hasCustomLayout={canvas.hasCustomLayout()}
              dreaming={props.dreaming}
              onClose={() => canvas.setContextMenu(null)}
              onInspectNode={(id) => props.onSelectNode(id)}
              onFocusNode={(node) => canvas.focusNode(node)}
              onFitView={canvas.fitToView}
              onResetZoom={canvas.resetZoomTo100}
              onResetLayout={canvas.resetLayout}
              onAddRule={() => props.onAddRule()}
              onRunDream={() => props.onRunDream()}
            />
          )}
        </Show>
      </div>

      <div class="px-3.5 py-1.5 bg-surface-2/35 text-[11px] text-subtle flex items-center justify-between gap-2">
        <span>Drag canvas or right/middle-drag to pan, scroll to zoom, drag nodes, right-click for actions.</span>
      </div>
    </div>
  );
}
