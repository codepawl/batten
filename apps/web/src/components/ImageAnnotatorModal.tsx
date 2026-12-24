import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  normalizeDragRect,
  type ComposerImageAnnotation,
  type ImageAnnotationRect,
} from "../lib/image-annotations";
import { battenStore } from "../state/store";
import { CloseIcon, GridIcon, HandIcon, ImageIcon, TrashIcon } from "./Icons";

type AnnotatorTool = "annotate" | "pan";

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;

async function cropImageRegion(
  imageElement: HTMLImageElement,
  selectionBox: ImageAnnotationRect,
): Promise<{ dataBase64: string | null; previewUrl: string | null }> {
  const naturalWidth = imageElement.naturalWidth;
  const naturalHeight = imageElement.naturalHeight;
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return { dataBase64: null, previewUrl: null };
  }
  const sourceX = Math.max(0, Math.round(selectionBox.x * naturalWidth));
  const sourceY = Math.max(0, Math.round(selectionBox.y * naturalHeight));
  const sourceWidth = Math.max(1, Math.min(naturalWidth - sourceX, Math.round(selectionBox.width * naturalWidth)));
  const sourceHeight = Math.max(1, Math.min(naturalHeight - sourceY, Math.round(selectionBox.height * naturalHeight)));

  const canvas = document.createElement("canvas");
  canvas.width = sourceWidth;
  canvas.height = sourceHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    return { dataBase64: null, previewUrl: null };
  }
  try {
    context.drawImage(
      imageElement,
      sourceX,
      sourceY,
      sourceWidth,
      sourceHeight,
      0,
      0,
      sourceWidth,
      sourceHeight,
    );
    const dataUrl = canvas.toDataURL("image/png");
    const commaIndex = dataUrl.indexOf(",");
    const dataBase64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : null;
    const blob = await new Promise<Blob | null>((resolveBlob) => {
      canvas.toBlob((result) => resolveBlob(result), "image/png");
    });
    const previewUrl = blob ? URL.createObjectURL(blob) : null;
    return { dataBase64, previewUrl };
  } catch {
    return { dataBase64: null, previewUrl: null };
  }
}

export function ImageAnnotatorModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let stageViewportRef: HTMLDivElement | undefined;
  let imageLayerRef: HTMLDivElement | undefined;
  let imageElementRef: HTMLImageElement | undefined;
  let commentInputRef: HTMLTextAreaElement | undefined;

  const [tool, setTool] = createSignal<AnnotatorTool>("annotate");
  const [showGrid, setShowGrid] = createSignal(false);
  const [zoom, setZoom] = createSignal(1);
  const [panOffset, setPanOffset] = createSignal({ x: 0, y: 0 });
  const [naturalSize, setNaturalSize] = createSignal({ width: 0, height: 0 });
  const [dragStart, setDragStart] = createSignal<{ x: number; y: number } | null>(null);
  const [panStart, setPanStart] = createSignal<{ pointerX: number; pointerY: number; originX: number; originY: number } | null>(null);
  const [liveBox, setLiveBox] = createSignal<ImageAnnotationRect | null>(null);
  const [draftBox, setDraftBox] = createSignal<ImageAnnotationRect | null>(null);
  const [draftComment, setDraftComment] = createSignal("");
  const [selectedAnnotationId, setSelectedAnnotationId] = createSignal<string | null>(null);
  const [editingComment, setEditingComment] = createSignal("");
  const [saving, setSaving] = createSignal(false);

  const target = () => battenStore.state.annotatorTarget;

  const annotationsForTarget = createMemo<ComposerImageAnnotation[]>(() => {
    const activeTarget = target();
    if (!activeTarget) {
      return [];
    }
    return battenStore.state.composerAnnotations.filter(
      (entry) => entry.sourceKey === activeTarget.sourceKey,
    );
  });

  const selectedAnnotation = createMemo<ComposerImageAnnotation | null>(() => {
    const id = selectedAnnotationId();
    if (!id) {
      return null;
    }
    return annotationsForTarget().find((entry) => entry.id === id) ?? null;
  });

  const resetTransientState = () => {
    setTool("annotate");
    setZoom(1);
    setPanOffset({ x: 0, y: 0 });
    setDragStart(null);
    setPanStart(null);
    setLiveBox(null);
    setDraftBox(null);
    setDraftComment("");
    setSelectedAnnotationId(null);
    setEditingComment("");
    setSaving(false);
  };

  const fitImageToViewport = () => {
    const size = naturalSize();
    const viewport = stageViewportRef;
    if (!viewport || size.width <= 0 || size.height <= 0) {
      setZoom(1);
      setPanOffset({ x: 0, y: 0 });
      return;
    }
    const availableWidth = Math.max(120, viewport.clientWidth - 64);
    const availableHeight = Math.max(120, viewport.clientHeight - 64);
    const scale = Math.min(1, availableWidth / size.width, availableHeight / size.height);
    setZoom(Number(Math.max(MIN_ZOOM, scale).toFixed(2)));
    setPanOffset({ x: 0, y: 0 });
  };

  createEffect(() => {
    const activeTarget = target();
    if (!dialogRef) {
      return;
    }
    if (activeTarget) {
      resetTransientState();
      setNaturalSize({ width: 0, height: 0 });
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  createEffect(() => {
    if (draftBox()) {
      const timer = window.setTimeout(() => {
        commentInputRef?.focus();
      }, 0);
      onCleanup(() => window.clearTimeout(timer));
    }
  });

  const adjustZoom = (delta: number) => {
    setZoom((current) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((current + delta).toFixed(2)))));
  };

  const getStageRelativePoint = (clientX: number, clientY: number) => {
    if (!imageLayerRef) {
      return null;
    }
    const bounds = imageLayerRef.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) {
      return null;
    }
    return {
      x: Math.max(0, Math.min(bounds.width, clientX - bounds.left)),
      y: Math.max(0, Math.min(bounds.height, clientY - bounds.top)),
      width: bounds.width,
      height: bounds.height,
    };
  };

  const handleStagePointerDown = (event: PointerEvent) => {
    if (event.button !== 0) {
      return;
    }
    if ((event.target as HTMLElement | null)?.closest("[data-annotator-popover]")) {
      return;
    }
    if ((event.target as HTMLElement | null)?.closest("[data-annotation-marker]")) {
      return;
    }
    if (tool() === "pan") {
      event.preventDefault();
      const origin = panOffset();
      setPanStart({
        pointerX: event.clientX,
        pointerY: event.clientY,
        originX: origin.x,
        originY: origin.y,
      });
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      return;
    }
    const startPoint = getStageRelativePoint(event.clientX, event.clientY);
    if (!startPoint) {
      return;
    }
    event.preventDefault();
    setSelectedAnnotationId(null);
    setDraftBox(null);
    setDraftComment("");
    setDragStart({ x: startPoint.x, y: startPoint.y });
    setLiveBox(null);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };

  const handleStagePointerMove = (event: PointerEvent) => {
    const activePan = panStart();
    if (activePan) {
      setPanOffset({
        x: activePan.originX + (event.clientX - activePan.pointerX),
        y: activePan.originY + (event.clientY - activePan.pointerY),
      });
      return;
    }
    const start = dragStart();
    if (!start) {
      return;
    }
    const currentPoint = getStageRelativePoint(event.clientX, event.clientY);
    if (!currentPoint) {
      return;
    }
    setLiveBox(
      normalizeDragRect(
        start.x,
        start.y,
        currentPoint.x,
        currentPoint.y,
        currentPoint.width,
        currentPoint.height,
      ),
    );
  };

  const handleStagePointerUp = (event: PointerEvent) => {
    if (panStart()) {
      setPanStart(null);
      return;
    }
    const start = dragStart();
    if (!start) {
      return;
    }
    const endPoint = getStageRelativePoint(event.clientX, event.clientY);
    setDragStart(null);
    const finalized = endPoint
      ? normalizeDragRect(start.x, start.y, endPoint.x, endPoint.y, endPoint.width, endPoint.height)
      : liveBox();
    setLiveBox(null);
    if (finalized) {
      setDraftBox(finalized);
      setDraftComment("");
    }
  };

  const submitDraftComment = async () => {
    const activeTarget = target();
    const activeBox = draftBox();
    const text = draftComment().trim();
    if (!activeTarget || !activeBox || !text || saving()) {
      return;
    }
    setSaving(true);
    let cropResult: { dataBase64: string | null; previewUrl: string | null } = {
      dataBase64: null,
      previewUrl: null,
    };
    if (imageElementRef && imageElementRef.complete) {
      cropResult = await cropImageRegion(imageElementRef, activeBox);
    }
    setDraftBox(null);
    setDraftComment("");
    setSaving(false);
    void battenStore.addImageAnnotation({
      target: activeTarget,
      rect: activeBox,
      comment: text,
      cropDataBase64: cropResult.dataBase64,
      cropPreviewUrl: cropResult.previewUrl,
    });
  };

  const popoverPositionStyle = (selectionBox: ImageAnnotationRect) => {
    const topPct = Math.min(92, (selectionBox.y + selectionBox.height) * 100 + 2);
    const leftPct = Math.min(62, Math.max(2, selectionBox.x * 100));
    return {
      top: `${topPct}%`,
      left: `${leftPct}%`,
    };
  };

  const displayDimensions = () => {
    const size = naturalSize();
    return size.width > 0 && size.height > 0 ? `${size.width} x ${size.height}` : "";
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label="Annotate image"
      onCancel={(event) => {
        if (draftBox()) {
          event.preventDefault();
          setDraftBox(null);
          setDraftComment("");
          return;
        }
        if (selectedAnnotationId()) {
          event.preventDefault();
          setSelectedAnnotationId(null);
          return;
        }
        battenStore.closeImageAnnotator();
      }}
      onClose={() => {
        if (battenStore.state.annotatorTarget) {
          battenStore.closeImageAnnotator();
        }
      }}
      class="batten-annotator-dialog m-auto w-[min(1100px,94vw)] h-[min(820px,90vh)] rounded-plate border border-line bg-surface text-fg shadow-glass p-0 overflow-hidden"
    >
      <Show when={target()}>
        {(activeTarget) => (
          <div class="flex flex-col h-full w-full bg-surface">
            <div class="h-11 px-4 flex items-center justify-between gap-3 shrink-0">
              <div class="flex items-center gap-2 min-w-0">
                <ImageIcon class="w-4 h-4 text-info shrink-0" />
                <span class="text-[13px] font-medium truncate" title={activeTarget().name}>
                  {activeTarget().name}
                </span>
                <Show when={annotationsForTarget().length > 0}>
                  <span class="text-[12px] text-info tabular-nums shrink-0 pl-1">
                    {annotationsForTarget().length}{" "}
                    {annotationsForTarget().length === 1 ? "Comment" : "Comments"}
                  </span>
                </Show>
              </div>
              <button
                type="button"
                aria-label="Close annotator"
                title="Close (Esc)"
                onClick={() => battenStore.closeImageAnnotator()}
                class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
              >
                <CloseIcon class="w-4 h-4" />
              </button>
            </div>

            <div class="h-10 px-4 bg-surface-2/55 flex items-center justify-between gap-3 shrink-0">
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setTool("annotate")}
                  class={`rounded-control px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    tool() === "annotate"
                      ? "bg-surface text-fg border border-line"
                      : "text-muted hover:text-fg hover:bg-surface-2"
                  }`}
                >
                  Annotate
                </button>
                <button
                  type="button"
                  onClick={() => setTool("pan")}
                  class={`rounded-control px-2.5 py-1 text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                    tool() === "pan"
                      ? "bg-surface text-fg border border-line"
                      : "text-muted hover:text-fg hover:bg-surface-2"
                  }`}
                >
                  <HandIcon class="w-3.5 h-3.5" />
                  <span>Pan</span>
                </button>
                <button
                  type="button"
                  aria-pressed={showGrid()}
                  onClick={() => setShowGrid((previous) => !previous)}
                  class={`rounded-control px-2.5 py-1 text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                    showGrid()
                      ? "bg-surface text-fg border border-line"
                      : "text-muted hover:text-fg hover:bg-surface-2"
                  }`}
                >
                  <GridIcon class="w-3.5 h-3.5" />
                  <span>Grid</span>
                </button>
              </div>

              <div class="flex items-center gap-1 text-[12px] tabular-nums">
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => adjustZoom(-0.2)}
                  class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                >
                  -
                </button>
                <span class="min-w-[44px] text-center font-mono text-[11.5px] text-fg">
                  {Math.round(zoom() * 100)}%
                </span>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => adjustZoom(0.2)}
                  class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={fitImageToViewport}
                  class="rounded-control px-2 py-0.5 text-[11.5px] text-muted hover:text-fg hover:bg-surface-2 transition-colors ml-1"
                >
                  Fit
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setPanOffset({ x: 0, y: 0 });
                  }}
                  class="rounded-control px-2 py-0.5 text-[11.5px] text-muted hover:text-fg hover:bg-surface-2 transition-colors"
                >
                  1:1
                </button>
              </div>

              <span class="font-mono text-[11.5px] text-subtle tabular-nums min-w-[90px] text-right">
                {displayDimensions()}
              </span>
            </div>

            <div class="py-1.5 text-center text-[11.5px] text-muted shrink-0">
              {tool() === "annotate"
                ? "Drag to select a region to comment"
                : "Drag to pan around the image"}
            </div>

            <div
              ref={stageViewportRef}
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              onPointerCancel={handleStagePointerUp}
              class={`flex-1 min-h-0 overflow-hidden bg-surface-2/60 flex items-center justify-center relative select-none ${
                tool() === "pan" ? "cursor-grab active:cursor-grabbing" : "cursor-crosshair"
              }`}
            >
              <div
                ref={imageLayerRef}
                class="relative inline-block origin-center"
                style={{
                  transform: `translate3d(${panOffset().x}px, ${panOffset().y}px, 0) scale(${zoom()})`,
                }}
              >
                <img
                  ref={imageElementRef}
                  src={activeTarget().src}
                  alt={activeTarget().name}
                  draggable={false}
                  onLoad={(event) => {
                    const loaded = event.currentTarget;
                    setNaturalSize({
                      width: loaded.naturalWidth,
                      height: loaded.naturalHeight,
                    });
                    fitImageToViewport();
                  }}
                  class="block max-w-none rounded-[4px] border border-line bg-bg"
                />

                <Show when={showGrid()}>
                  <div class="batten-annotator-grid absolute inset-0 pointer-events-none rounded-[4px]" />
                </Show>

                <For each={annotationsForTarget()}>
                  {(annotation, index) => (
                    <button
                      type="button"
                      data-annotation-marker="true"
                      aria-label={`Comment ${index() + 1}: ${annotation.comment}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setDraftBox(null);
                        setSelectedAnnotationId(annotation.id);
                        setEditingComment(annotation.comment);
                      }}
                      class={`absolute border-2 rounded-[4px] transition-colors cursor-pointer ${
                        selectedAnnotationId() === annotation.id
                          ? "border-info bg-info/20"
                          : "border-info/85 bg-info/12 hover:bg-info/20"
                      }`}
                      style={{
                        left: `${annotation.rect.x * 100}%`,
                        top: `${annotation.rect.y * 100}%`,
                        width: `${annotation.rect.width * 100}%`,
                        height: `${annotation.rect.height * 100}%`,
                      }}
                    >
                      <span class="absolute -top-2.5 -left-2.5 w-5 h-5 rounded-pill bg-info text-action-fg text-[10.5px] font-semibold flex items-center justify-center shadow-sm">
                        {index() + 1}
                      </span>
                    </button>
                  )}
                </For>

                <Show when={liveBox()}>
                  {(box) => (
                    <div
                      class="absolute border-2 border-info bg-info/15 rounded-[4px] pointer-events-none"
                      style={{
                        left: `${box().x * 100}%`,
                        top: `${box().y * 100}%`,
                        width: `${box().width * 100}%`,
                        height: `${box().height * 100}%`,
                      }}
                    />
                  )}
                </Show>

                <Show when={draftBox()}>
                  {(box) => (
                    <>
                      <div
                        class="absolute border-2 border-info bg-info/15 rounded-[4px] pointer-events-none"
                        style={{
                          left: `${box().x * 100}%`,
                          top: `${box().y * 100}%`,
                          width: `${box().width * 100}%`,
                          height: `${box().height * 100}%`,
                        }}
                      >
                        <span class="absolute -top-2.5 -left-2.5 w-5 h-5 rounded-pill bg-info text-action-fg text-[10.5px] font-semibold flex items-center justify-center shadow-sm">
                          {annotationsForTarget().length + 1}
                        </span>
                      </div>
                      <div
                        data-annotator-popover="true"
                        onPointerDown={(event) => event.stopPropagation()}
                        style={{
                          ...popoverPositionStyle(box()),
                          transform: `scale(${1 / Math.max(MIN_ZOOM, zoom())})`,
                          "transform-origin": "top left",
                        }}
                        class="absolute z-20 w-[348px] rounded-card border border-line bg-surface shadow-glass p-2.5 flex flex-col gap-2 cursor-default"
                      >
                        <textarea
                          ref={commentInputRef}
                          rows={2}
                          value={draftComment()}
                          placeholder="Leave a comment"
                          onInput={(event) => setDraftComment(event.currentTarget.value)}
                          onChange={(event) => setDraftComment(event.currentTarget.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && !event.shiftKey) {
                              event.preventDefault();
                              void submitDraftComment();
                            } else if (event.key === "Escape") {
                              event.preventDefault();
                              event.stopPropagation();
                              setDraftBox(null);
                              setDraftComment("");
                            }
                          }}
                          class="w-full resize-none rounded-control bg-surface-2 px-2.5 py-2 text-[12.5px] text-fg placeholder:text-subtle focus:outline-none focus:ring-1 focus:ring-line"
                        />
                        <div class="flex items-center justify-between gap-3">
                          <span class="font-mono text-[10.5px] text-muted whitespace-nowrap shrink-0 tabular-nums">
                            {`${Math.round(box().x * 100)}%, ${Math.round(box().y * 100)}% (${Math.max(1, Math.round(box().width * 100))}% x ${Math.max(1, Math.round(box().height * 100))}%)`}
                          </span>
                          <div class="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setDraftBox(null);
                                setDraftComment("");
                              }}
                              class="rounded-pill px-2.5 py-1 text-[12px] text-muted hover:text-fg hover:bg-surface-2 transition-colors whitespace-nowrap shrink-0"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={!draftComment().trim() || saving()}
                              onClick={() => void submitDraftComment()}
                              class="rounded-pill bg-action text-action-fg px-3 py-1 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity whitespace-nowrap shrink-0"
                            >
                              Add Comment
                            </button>
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </Show>

                <Show when={selectedAnnotation()}>
                  {(entry) => (
                    <div
                      data-annotator-popover="true"
                      onPointerDown={(event) => event.stopPropagation()}
                      style={{
                        ...popoverPositionStyle(entry().rect),
                        transform: `scale(${1 / Math.max(MIN_ZOOM, zoom())})`,
                        "transform-origin": "top left",
                      }}
                      class="absolute z-20 w-[348px] rounded-card border border-line bg-surface shadow-glass p-2.5 flex flex-col gap-2 cursor-default"
                    >
                      <textarea
                        rows={2}
                        value={editingComment()}
                        onInput={(event) => setEditingComment(event.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            battenStore.updateImageAnnotationComment(entry().id, editingComment());
                            setSelectedAnnotationId(null);
                          }
                        }}
                        class="w-full resize-none rounded-control bg-surface-2 px-2.5 py-2 text-[12.5px] text-fg focus:outline-none focus:ring-1 focus:ring-line"
                      />
                      <div class="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            battenStore.removeImageAnnotation(entry().id);
                            setSelectedAnnotationId(null);
                          }}
                          class="rounded-pill px-2 py-1 text-[12px] text-bad hover:bg-bad/10 inline-flex items-center gap-1 transition-colors"
                        >
                          <TrashIcon class="w-3.5 h-3.5" />
                          <span>Delete</span>
                        </button>
                        <div class="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedAnnotationId(null)}
                            class="rounded-pill px-2.5 py-1 text-[12px] text-muted hover:text-fg hover:bg-surface-2 transition-colors"
                          >
                            Close
                          </button>
                          <button
                            type="button"
                            disabled={!editingComment().trim()}
                            onClick={() => {
                              battenStore.updateImageAnnotationComment(entry().id, editingComment());
                              setSelectedAnnotationId(null);
                            }}
                            class="rounded-pill bg-action text-action-fg px-3 py-1 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </Show>
              </div>
            </div>
          </div>
        )}
      </Show>
    </dialog>
  );
}
