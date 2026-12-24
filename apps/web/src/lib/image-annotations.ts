export interface ImageAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnnotatorTarget {
  sourceKey: string;
  sourceAttachmentId?: string;
  src: string;
  name: string;
}

export interface ComposerImageAnnotation {
  id: string;
  sourceKey: string;
  sourceAttachmentId?: string;
  imageSrc: string;
  imageName: string;
  rect: ImageAnnotationRect;
  comment: string;
  cropPreviewUrl: string | null;
  stagedCropPath: string | null;
  staging: boolean;
  error: string | null;
}

const MIN_SELECTION_PIXELS = 8;
const ATTACHED_IMAGE_LINE_PATTERN = /^\[Attached image:\s*(.+?)\]\s*$/;

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

export function normalizeDragRect(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  stageWidth: number,
  stageHeight: number,
): ImageAnnotationRect | null {
  if (stageWidth <= 0 || stageHeight <= 0) {
    return null;
  }
  const left = Math.max(0, Math.min(startX, currentX));
  const top = Math.max(0, Math.min(startY, currentY));
  const right = Math.min(stageWidth, Math.max(startX, currentX));
  const bottom = Math.min(stageHeight, Math.max(startY, currentY));
  const pixelWidth = right - left;
  const pixelHeight = bottom - top;
  if (pixelWidth < MIN_SELECTION_PIXELS || pixelHeight < MIN_SELECTION_PIXELS) {
    return null;
  }
  return {
    x: clampUnit(left / stageWidth),
    y: clampUnit(top / stageHeight),
    width: clampUnit(pixelWidth / stageWidth),
    height: clampUnit(pixelHeight / stageHeight),
  };
}

export function formatRegionPercent(selectionBox: ImageAnnotationRect): string {
  const leftPct = Math.round(selectionBox.x * 100);
  const topPct = Math.round(selectionBox.y * 100);
  const widthPct = Math.max(1, Math.round(selectionBox.width * 100));
  const heightPct = Math.max(1, Math.round(selectionBox.height * 100));
  return `x=${leftPct}%, y=${topPct}%, w=${widthPct}%, h=${heightPct}%`;
}

export function attachmentUrlFromStagedPath(stagedPath: string): string | null {
  const normalized = stagedPath.replaceAll("\\", "/").trim();
  const marker = "/attachments/";
  const markerIndex = normalized.lastIndexOf(marker);
  if (markerIndex < 0) {
    return null;
  }
  const fileName = normalized.slice(markerIndex + marker.length);
  if (!fileName || fileName.includes("/")) {
    return null;
  }
  return `/api/fs/attachment?name=${encodeURIComponent(fileName)}`;
}

export function fileNameFromPath(rawPath: string): string {
  const normalized = rawPath.replaceAll("\\", "/").trim();
  const segments = normalized.split("/");
  return segments[segments.length - 1] || rawPath;
}

export function extractAttachedImagesFromUserText(rawText: string): {
  cleanText: string;
  attachmentPaths: string[];
} {
  const lines = rawText.split(/\r?\n/);
  const remainingLines: string[] = [];
  const attachmentPaths: string[] = [];

  for (const line of lines) {
    const match = ATTACHED_IMAGE_LINE_PATTERN.exec(line.trim());
    if (match && match[1]) {
      const candidatePath = match[1].trim();
      if (attachmentUrlFromStagedPath(candidatePath)) {
        attachmentPaths.push(candidatePath);
        continue;
      }
    }
    remainingLines.push(line);
  }

  return {
    cleanText: remainingLines.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
    attachmentPaths,
  };
}

export function formatAnnotationsForPrompt(
  annotations: readonly ComposerImageAnnotation[],
): string {
  if (annotations.length === 0) {
    return "";
  }
  const grouped = new Map<string, ComposerImageAnnotation[]>();
  for (const entry of annotations) {
    const existing = grouped.get(entry.imageName);
    if (existing) {
      existing.push(entry);
    } else {
      grouped.set(entry.imageName, [entry]);
    }
  }

  const sections: string[] = [];
  for (const [imageName, entries] of grouped) {
    const lines: string[] = [`Comments on ${imageName}:`];
    entries.forEach((entry, index) => {
      const region = formatRegionPercent(entry.rect);
      lines.push(`- Comment ${index + 1} (${region}): ${entry.comment.trim()}`);
      if (entry.stagedCropPath) {
        lines.push(`  [Attached image: ${entry.stagedCropPath}]`);
      }
    });
    sections.push(lines.join("\n"));
  }
  return sections.join("\n\n");
}
