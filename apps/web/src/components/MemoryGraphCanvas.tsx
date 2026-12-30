import { createSignal, For, Show } from "solid-js";
import { computeDotGridStyle } from "../lib/memory-canvas-camera";
import type {
  MemoryGraphMode,
  MemoryGraphModel,
  MemoryGraphNode,
  MemoryGraphNodeId,
  MemoryGraphNodeTone,
} from "../lib/memory-graph";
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
import { useMemoryCanvasInteractions } from "./useMemoryCanvasInteractions";

export interface MemoryGraphCanvasProps {
  mode: MemoryGraphMode;
  model: MemoryGraphModel;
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
  const canvas = useMemoryCanvasInteractions({
    mode: () => props.mode,
    model: () => props.model,
  });

  const activeFocusId = () => hoveredId() ?? props.selectedId ?? "prompt-assembly";
  const isEdgeHighlighted = (from: MemoryGraphNodeId, to: MemoryGraphNodeId) => {
    const focus = activeFocusId();
    return from === focus || to === focus;
  };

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

        <div class="flex items-center gap-2">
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
        class={`relative w-full h-[460px] sm:h-[490px] overflow-hidden select-none touch-none ${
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

            <For each={canvas.positionedModel().columns}>
              {(col) => (
                <text
                  x={col.x}
                  y="24"
                  text-anchor="middle"
                  fill="var(--subtle)"
                  font-size="10.5"
                  font-weight="600"
                  letter-spacing="0.06em"
                  opacity={canvas.hasCustomLayout() ? 0.25 : 1}
                  style={{ "text-transform": "uppercase" }}
                >
                  {col.label}
                </text>
              )}
            </For>

            <For each={canvas.positionedModel().edges}>
              {(edge) => {
                const highlighted = () => isEdgeHighlighted(edge.from, edge.to);
                return (
                  <path
                    d={edge.path}
                    fill="none"
                    stroke={edgeStrokeColor(edge.tone)}
                    stroke-width={highlighted() ? 2 : 1.35}
                    stroke-dasharray={edge.dashed ? "5 4" : undefined}
                    stroke-opacity={highlighted() ? 0.92 : 0.28}
                    marker-end={`url(#${markerIdForTone(edge.tone)})`}
                    class="transition-opacity duration-150"
                  />
                );
              }}
            </For>
          </svg>

          <For each={canvas.positionedModel().nodes}>
            {(node) => {
              const isSelected = () => props.selectedId === node.id;
              const isCompact = () => node.height <= 56;
              return (
                <button
                  type="button"
                  data-graph-node={node.id}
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
                  class={`absolute z-10 rounded-card border text-left px-3 py-2 flex flex-col justify-between transition-colors overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-fg ${
                    canvas.dragMode() === "node" ? "cursor-grabbing" : "cursor-pointer"
                  } ${
                    isSelected()
                      ? "bg-surface border-fg shadow-card ring-1 ring-fg/15"
                      : "bg-surface border-line hover:border-fg/40 shadow-xs"
                  }`}
                >
                  <div class="flex items-start justify-between gap-1.5 min-w-0">
                    <span class="flex items-center gap-1.5 min-w-0">
                      {renderMemoryNodeIcon(node)}
                      <span class="text-[12.5px] font-medium text-fg truncate leading-tight">
                        {node.title}
                      </span>
                    </span>
                    <Show when={node.badge}>
                      <span
                        class={`px-1.5 py-0.5 rounded-chip text-[10px] font-medium leading-none shrink-0 ${badgeClass(node.tone)}`}
                      >
                        {node.badge}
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
