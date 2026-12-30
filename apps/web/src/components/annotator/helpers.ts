import type { ImageAnnotationRect } from "../../lib/image-annotations";

export type AnnotatorTool = "annotate" | "pan";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;

export async function cropImageRegion(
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
  const sourceWidth = Math.max(
    1,
    Math.min(naturalWidth - sourceX, Math.round(selectionBox.width * naturalWidth)),
  );
  const sourceHeight = Math.max(
    1,
    Math.min(naturalHeight - sourceY, Math.round(selectionBox.height * naturalHeight)),
  );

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

export function popoverPositionStyle(selectionBox: ImageAnnotationRect) {
  const topPct = Math.min(92, (selectionBox.y + selectionBox.height) * 100 + 2);
  const leftPct = Math.min(62, Math.max(2, selectionBox.x * 100));
  return {
    top: `${topPct}%`,
    left: `${leftPct}%`,
  };
}
