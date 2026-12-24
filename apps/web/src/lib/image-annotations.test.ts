import { describe, expect, test } from "bun:test";
import {
  attachmentUrlFromStagedPath,
  extractAttachedImagesFromUserText,
  formatAnnotationsForPrompt,
  normalizeDragRect,
  type ComposerImageAnnotation,
} from "./image-annotations";

describe("image-annotations helpers", () => {
  test("normalizes drag rectangle regardless of drag direction and ignores tiny clicks", () => {
    expect(normalizeDragRect(10, 10, 14, 15, 200, 100)).toBeNull();
    const box = normalizeDragRect(150, 80, 50, 20, 200, 100);
    expect(box).toEqual({
      x: 0.25,
      y: 0.2,
      width: 0.5,
      height: 0.6,
    });
  });

  test("converts staged attachment paths into safe same-origin URLs", () => {
    expect(
      attachmentUrlFromStagedPath("C:\\data\\batten\\attachments\\ab12-shot.png"),
    ).toBe("/api/fs/attachment?name=ab12-shot.png");
    expect(
      attachmentUrlFromStagedPath("/tmp/data/attachments/hello world.png"),
    ).toBe("/api/fs/attachment?name=hello%20world.png");
    expect(attachmentUrlFromStagedPath("C:\\data\\workspace\\shot.png")).toBeNull();
  });

  test("extracts only servable attached image references from user prompt text", () => {
    const raw = [
      "Fix these alignments",
      "",
      "[Attached image: C:\\data\\attachments\\1111-a.png]",
      "[Attached image: C:\\external\\not-staged.png]",
    ].join("\n");
    const parsed = extractAttachedImagesFromUserText(raw);
    expect(parsed.attachmentPaths).toEqual(["C:\\data\\attachments\\1111-a.png"]);
    expect(parsed.cleanText).toContain("Fix these alignments");
    expect(parsed.cleanText).toContain("[Attached image: C:\\external\\not-staged.png]");
  });

  test("formats annotations grouped by image name with cropped attachment refs", () => {
    const sample: ComposerImageAnnotation[] = [
      {
        id: "a1",
        sourceKey: "img-1",
        imageSrc: "blob:demo",
        imageName: "screen.png",
        rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
        comment: "Move this closer",
        cropPreviewUrl: "blob:crop-1",
        stagedCropPath: "C:\\data\\attachments\\c1-crop.png",
        staging: false,
        error: null,
      },
      {
        id: "a2",
        sourceKey: "img-1",
        imageSrc: "blob:demo",
        imageName: "screen.png",
        rect: { x: 0.5, y: 0.1, width: 0.2, height: 0.2 },
        comment: "Change icon",
        cropPreviewUrl: null,
        stagedCropPath: null,
        staging: false,
        error: null,
      },
    ];
    const formatted = formatAnnotationsForPrompt(sample);
    expect(formatted).toContain("Comments on screen.png:");
    expect(formatted).toContain("- Comment 1 (x=10%, y=20%, w=30%, h=40%): Move this closer");
    expect(formatted).toContain("[Attached image: C:\\data\\attachments\\c1-crop.png]");
    expect(formatted).toContain("- Comment 2 (x=50%, y=10%, w=20%, h=20%): Change icon");
  });
});
