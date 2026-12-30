import { produce } from "solid-js/store";
import { stageAttachment } from "../lib/api";
import type { AnnotatorTarget, ImageAnnotationRect } from "../lib/image-annotations";
import type { BattenState, PopoverKind, ShowToastFn, StoreSetState } from "./types";

export interface ComposerMediaDeps {
  state: BattenState;
  setState: StoreSetState;
  showToast: ShowToastFn;
  closeAllPopovers: (except?: PopoverKind) => void;
}

const fileToBase64 = (file: File): Promise<string> =>
  new Promise((resolvePromise, rejectPromise) => {
    const reader = new FileReader();
    reader.onload = () => {
      const resultText = typeof reader.result === "string" ? reader.result : "";
      const commaIndex = resultText.indexOf(",");
      resolvePromise(commaIndex >= 0 ? resultText.slice(commaIndex + 1) : resultText);
    };
    reader.onerror = () => rejectPromise(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });

export function createComposerMediaSlice(deps: ComposerMediaDeps) {
  const { state, setState, showToast, closeAllPopovers } = deps;

  const addComposerFiles = async (files: FileList | File[]): Promise<void> => {
    const fileArray = Array.from(files);
    for (const file of fileArray) {
      const isImage = file.type.startsWith("image/");
      const attachmentId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const previewUrl = isImage ? URL.createObjectURL(file) : null;
      const mimeType = file.type || "application/octet-stream";
      setState("composerAttachments", (previous) => [
        ...previous,
        {
          id: attachmentId,
          name: file.name || (isImage ? "pasted-image.png" : "attachment"),
          mimeType,
          sizeBytes: file.size,
          isImage,
          previewUrl,
          stagedPath: null,
          staging: true,
          error: null,
        },
      ]);
      try {
        const dataBase64 = await fileToBase64(file);
        const staged = await stageAttachment({
          name: file.name || (isImage ? "pasted-image.png" : "attachment"),
          mimeType,
          dataBase64,
        });
        setState(
          "composerAttachments",
          (entry) => entry.id === attachmentId,
          produce((draft) => {
            draft.stagedPath = staged.path;
            draft.sizeBytes = staged.sizeBytes;
            draft.staging = false;
            draft.error = null;
          }),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "Upload failed";
        setState(
          "composerAttachments",
          (entry) => entry.id === attachmentId,
          produce((draft) => {
            draft.staging = false;
            draft.error = message;
          }),
        );
        showToast(`Attachment failed: ${message}`);
      }
    }
  };

  const removeComposerAttachment = (attachmentId: string): void => {
    const target = state.composerAttachments.find((entry) => entry.id === attachmentId);
    if (target?.previewUrl) {
      URL.revokeObjectURL(target.previewUrl);
    }
    setState("composerAttachments", (previous) =>
      previous.filter((entry) => entry.id !== attachmentId),
    );
    const linkedAnnotations = state.composerAnnotations.filter(
      (entry) => entry.sourceAttachmentId === attachmentId,
    );
    for (const annotation of linkedAnnotations) {
      if (annotation.cropPreviewUrl) {
        URL.revokeObjectURL(annotation.cropPreviewUrl);
      }
    }
    if (linkedAnnotations.length > 0) {
      setState("composerAnnotations", (previous) =>
        previous.filter((entry) => entry.sourceAttachmentId !== attachmentId),
      );
    }
  };

  const clearComposerAttachments = (revokeUrls = true): void => {
    if (revokeUrls) {
      for (const entry of state.composerAttachments) {
        if (entry.previewUrl) {
          URL.revokeObjectURL(entry.previewUrl);
        }
      }
    }
    setState("composerAttachments", []);
  };

  const openImageAnnotator = (target: AnnotatorTarget): void => {
    closeAllPopovers();
    setState("annotatorTarget", target);
  };

  const closeImageAnnotator = (): void => {
    setState("annotatorTarget", null);
  };

  const addImageAnnotation = async (input: {
    target: AnnotatorTarget;
    rect: ImageAnnotationRect;
    comment: string;
    cropDataBase64: string | null;
    cropPreviewUrl: string | null;
  }): Promise<void> => {
    const trimmedComment = input.comment.trim();
    if (!trimmedComment) {
      if (input.cropPreviewUrl) {
        URL.revokeObjectURL(input.cropPreviewUrl);
      }
      return;
    }
    const annotationId = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setState("composerAnnotations", (previous) => [
      ...previous,
      {
        id: annotationId,
        sourceKey: input.target.sourceKey,
        sourceAttachmentId: input.target.sourceAttachmentId,
        imageSrc: input.target.src,
        imageName: input.target.name,
        rect: input.rect,
        comment: trimmedComment,
        cropPreviewUrl: input.cropPreviewUrl,
        stagedCropPath: null,
        staging: Boolean(input.cropDataBase64),
        error: null,
      },
    ]);
    if (!input.cropDataBase64) {
      return;
    }
    const safeBase = input.target.name.replace(/\.[^.]+$/, "").slice(0, 60) || "image";
    try {
      const staged = await stageAttachment({
        name: `${safeBase}-region.png`,
        mimeType: "image/png",
        dataBase64: input.cropDataBase64,
      });
      setState(
        "composerAnnotations",
        (entry) => entry.id === annotationId,
        produce((draft) => {
          draft.stagedCropPath = staged.path;
          draft.staging = false;
          draft.error = null;
        }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Crop upload failed";
      setState(
        "composerAnnotations",
        (entry) => entry.id === annotationId,
        produce((draft) => {
          draft.staging = false;
          draft.error = message;
        }),
      );
      showToast(`Annotation upload failed: ${message}`);
    }
  };

  const updateImageAnnotationComment = (annotationId: string, comment: string): void => {
    const trimmed = comment.trim();
    if (!trimmed) {
      return;
    }
    setState(
      "composerAnnotations",
      (entry) => entry.id === annotationId,
      "comment",
      trimmed,
    );
  };

  const removeImageAnnotation = (annotationId: string): void => {
    const target = state.composerAnnotations.find((entry) => entry.id === annotationId);
    if (target?.cropPreviewUrl) {
      URL.revokeObjectURL(target.cropPreviewUrl);
    }
    setState("composerAnnotations", (previous) =>
      previous.filter((entry) => entry.id !== annotationId),
    );
  };

  const clearImageAnnotations = (revokeUrls = true): void => {
    if (revokeUrls) {
      for (const entry of state.composerAnnotations) {
        if (entry.cropPreviewUrl) {
          URL.revokeObjectURL(entry.cropPreviewUrl);
        }
      }
    }
    setState("composerAnnotations", []);
  };

  return {
    addComposerFiles,
    removeComposerAttachment,
    clearComposerAttachments,
    openImageAnnotator,
    closeImageAnnotator,
    addImageAnnotation,
    updateImageAnnotationComment,
    removeImageAnnotation,
    clearImageAnnotations,
  };
}
