import { describe, expect, test } from "bun:test";
import { buildFileBreadcrumbs } from "./file-breadcrumbs";

describe("buildFileBreadcrumbs", () => {
  test("builds workspace-prefixed breadcrumbs for relative paths", () => {
    const result = buildFileBreadcrumbs({
      displayPath: "skills/frontend-design/references/brand-codepawl.md",
      fullPath: "C:/repo/skills/frontend-design/references/brand-codepawl.md",
      workspaceDir: "C:/repo",
    });
    expect(result).toEqual([
      { label: "repo", fullPath: "C:/repo", isFile: false },
      { label: "skills", fullPath: "C:/repo/skills", isFile: false },
      { label: "frontend-design", fullPath: "C:/repo/skills/frontend-design", isFile: false },
      {
        label: "references",
        fullPath: "C:/repo/skills/frontend-design/references",
        isFile: false,
      },
      {
        label: "brand-codepawl.md",
        fullPath: "C:/repo/skills/frontend-design/references/brand-codepawl.md",
        isFile: true,
      },
    ]);
  });

  test("keeps trailing 4 segments for deep absolute paths outside workspace", () => {
    const result = buildFileBreadcrumbs({
      displayPath: "/srv/workspace/skills/frontend-design/references/brand-codepawl.md",
      workspaceDir: "/other",
    });
    expect(result.map((segment) => segment.label)).toEqual([
      "skills",
      "frontend-design",
      "references",
      "brand-codepawl.md",
    ]);
    expect(result[0]?.fullPath).toBe("/srv/workspace/skills");
    expect(result[3]?.isFile).toBe(true);
  });
});
