import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  normalizeDragRect,
  type ComposerImageAnnotation,
  type ImageAnnotationRect,
} from "../../lib/image-annotations";
import { battenStore } from "../../state/store";
import { DraftAnnotationPopover, SelectedAnnotationPopover } from "./AnnotationPopovers";
import { AnnotatorHeader, AnnotatorToolbar } from "./AnnotatorToolbar";
import { cropImageRegion, MAX_ZOOM, MIN_ZOOM, type AnnotatorTool } from "./helpers";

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
  const [panStart, setPanStart] = createSignal<{
    pointerX: number;
    pointerY: number;
    originX: number;
    originY: number;
  } | null>(null);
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
    setZoom((current) =>
      Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((current + delta).toFixed(2)))),
    );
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
            <AnnotatorHeader
              name={activeTarget().name}
              annotationCount={annotationsForTarget().length}
              onClose={() => battenStore.closeImageAnnotator()}
            />

            <AnnotatorToolbar
              tool={tool()}
              showGrid={showGrid()}
              zoom={zoom()}
              displayDimensions={displayDimensions()}
              onSetTool={setTool}
              onToggleGrid={() => setShowGrid((previous) => !previous)}
              onAdjustZoom={adjustZoom}
              onFit={fitImageToViewport}
              onResetZoom={() => {
                setZoom(1);
                setPanOffset({ x: 0, y: 0 });
              }}
            />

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
                    <DraftAnnotationPopover
                      box={box()}
                      badgeNumber={annotationsForTarget().length + 1}
                      zoom={zoom()}
                      draftComment={draftComment()}
                      saving={saving()}
                      onInputRef={(element) => {
                        commentInputRef = element;
                      }}
                      onCommentChange={setDraftComment}
                      onCancel={() => {
                        setDraftBox(null);
                        setDraftComment("");
                      }}
                      onSubmit={() => void submitDraftComment()}
                    />
                  )}
                </Show>

                <Show when={selectedAnnotation()}>
                  {(entry) => (
                    <SelectedAnnotationPopover
                      entry={entry()}
                      zoom={zoom()}
                      editingComment={editingComment()}
                      onCommentChange={setEditingComment}
                      onDelete={() => {
                        battenStore.removeImageAnnotation(entry().id);
                        setSelectedAnnotationId(null);
                      }}
                      onClose={() => setSelectedAnnotationId(null)}
                      onSave={() => {
                        battenStore.updateImageAnnotationComment(entry().id, editingComment());
                        setSelectedAnnotationId(null);
                      }}
                    />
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
