import { createMemo, createSignal, type JSX, Show } from "solid-js";
import {
  type DraggedSessionPayload,
  hasDraggedSession,
  parseDraggedSession,
} from "../../lib/session-dnd";
import { battenStore } from "../../state/store";
import { ChatIcon } from "../Icons";

export function ComposerDropZone(props: {
  placement: "top" | "bottom";
  onDropSession: (session: DraggedSessionPayload) => void;
  onDropFiles: (files: FileList) => void;
  children: JSX.Element;
}) {
  const [isDraggingFiles, setIsDraggingFiles] = createSignal(false);
  const [isDraggingSession, setIsDraggingSession] = createSignal(false);
  let sessionDragDepth = 0;

  const isSelfSessionDrag = createMemo(() => {
    const dragging = battenStore.state.draggingThread;
    return Boolean(
      dragging &&
        battenStore.state.view === "thread" &&
        dragging.threadId === battenStore.state.activeThreadId,
    );
  });

  const handleDrop = (event: DragEvent) => {
    setIsDraggingFiles(false);
    sessionDragDepth = 0;
    const droppedSession =
      parseDraggedSession(event.dataTransfer) ?? battenStore.state.draggingThread;
    if (droppedSession) {
      event.preventDefault();
      event.stopPropagation();
      setIsDraggingSession(false);
      battenStore.setState("draggingThread", null);
      props.onDropSession(droppedSession);
      return;
    }
    setIsDraggingSession(false);
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      event.preventDefault();
      props.onDropFiles(files);
    }
  };

  return (
    <div
      onDragEnter={(event) => {
        if (hasDraggedSession(event.dataTransfer) || battenStore.state.draggingThread) {
          event.preventDefault();
          sessionDragDepth += 1;
          setIsDraggingSession(true);
        }
      }}
      onDragOver={(event) => {
        if (hasDraggedSession(event.dataTransfer) || battenStore.state.draggingThread) {
          event.preventDefault();
          if (event.dataTransfer) {
            event.dataTransfer.dropEffect = "copy";
          }
          setIsDraggingSession(true);
          return;
        }
        if (event.dataTransfer?.types.includes("Files")) {
          event.preventDefault();
          setIsDraggingFiles(true);
        }
      }}
      onDragLeave={(event) => {
        const nextTarget = event.relatedTarget as Node | null;
        if (nextTarget && event.currentTarget.contains(nextTarget)) {
          return;
        }
        if (event.currentTarget === event.target || !nextTarget) {
          setIsDraggingFiles(false);
        }
        sessionDragDepth = Math.max(0, sessionDragDepth - 1);
        if (sessionDragDepth === 0 || !nextTarget) {
          setIsDraggingSession(false);
        }
      }}
      onDrop={handleDrop}
      class={`w-full rounded-composer bg-surface flex flex-col relative transition-[border-color,box-shadow] ${
        props.placement === "bottom"
          ? ""
          : "border border-line shadow-viewport focus-within:border-fg/25"
      } ${
        isDraggingFiles()
          ? props.placement === "bottom"
            ? "ring-2 ring-info"
            : "ring-2 ring-info border-info"
          : isDraggingSession()
            ? props.placement === "bottom"
              ? "ring-1 ring-fg/35"
              : "ring-1 ring-fg/35 border-fg/35"
            : ""
      }`}
    >
      <Show when={isDraggingSession()}>
        <div
          aria-live="polite"
          class="pointer-events-none absolute inset-1.5 z-30 rounded-[14px] border border-dashed border-fg/35 bg-surface/90 backdrop-blur-[4px] flex items-center justify-center px-4"
        >
          <span class="inline-flex items-center gap-2 rounded-pill bg-surface-2 border border-line px-3 py-1 text-[12px] font-medium text-fg shadow-viewport">
            <ChatIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span class="truncate max-w-[320px]">
              {isSelfSessionDrag()
                ? "Already in this session"
                : `Drop to mention ${battenStore.state.draggingThread?.title ?? "session"}`}
            </span>
          </span>
        </div>
      </Show>
      {props.children}
    </div>
  );
}
