import { describe, expect, test } from "bun:test";
import {
  parseCodeSpanFileTarget,
  parseFileLinkHref,
  renderFileLinkHtml,
} from "./file-links";

describe("file-links parser", () => {
  test("parses file:// URLs, Windows paths, POSIX paths, and line ranges", () => {
    expect(parseFileLinkHref("file:///C:/workspace/notes/batten.md#L12-L24")).toEqual({
      filePath: "C:/workspace/notes/batten.md",
      line: 12,
      lineEnd: 24,
    });
    expect(parseFileLinkHref("file:///workspace/My%20Docs/notes.txt#L5")).toEqual({
      filePath: "/workspace/My Docs/notes.txt",
      line: 5,
      lineEnd: null,
    });
    expect(parseFileLinkHref("C:\\repo\\src\\main.ts:42")).toEqual({
      filePath: "C:\\repo\\src\\main.ts",
      line: 42,
      lineEnd: null,
    });
    expect(parseFileLinkHref("./docs/design-system.md")).toEqual({
      filePath: "./docs/design-system.md",
      line: null,
      lineEnd: null,
    });
    expect(parseFileLinkHref("batten.md")).toEqual({
      filePath: "batten.md",
      line: null,
      lineEnd: null,
    });
    expect(parseFileLinkHref("file:///C:/workspace/desktop-release/")).toEqual({
      filePath: "C:/workspace/desktop-release/",
      line: null,
      lineEnd: null,
      isDirectory: true,
    });
  });

  test("rejects web URLs, anchors, and non-file protocols", () => {
    expect(parseFileLinkHref("https://example.com/file.md")).toBeNull();
    expect(parseFileLinkHref("http://localhost:3000/app.ts")).toBeNull();
    expect(parseFileLinkHref("mailto:test@example.com")).toBeNull();
    expect(parseFileLinkHref("javascript:alert(1)")).toBeNull();
    expect(parseFileLinkHref("conversation://abc-123")).toBeNull();
    expect(parseFileLinkHref("#section")).toBeNull();
  });

  test("detects high-precision inline code file spans and rejects noise", () => {
    expect(parseCodeSpanFileTarget("batten.md")).toEqual({
      filePath: "batten.md",
      line: null,
      lineEnd: null,
    });
    expect(parseCodeSpanFileTarget("packages/core/src/workspace-manager.ts:251")).toEqual({
      filePath: "packages/core/src/workspace-manager.ts",
      line: 251,
      lineEnd: null,
    });
    expect(parseCodeSpanFileTarget("package.json")).toEqual({
      filePath: "package.json",
      line: null,
      lineEnd: null,
    });
    expect(parseCodeSpanFileTarget("notes.txt")).toEqual({
      filePath: "notes.txt",
      line: null,
      lineEnd: null,
    });

    // Must reject non-file code spans
    expect(parseCodeSpanFileTarget("754.6ms")).toBeNull();
    expect(parseCodeSpanFileTarget("11.3x")).toBeNull();
    expect(parseCodeSpanFileTarget("v1.4.4")).toBeNull();
    expect(parseCodeSpanFileTarget("d3b161f")).toBeNull();
    expect(parseCodeSpanFileTarget("realpathSync.native")).toBeNull();
    expect(parseCodeSpanFileTarget("battenStore.state")).toBeNull();
    expect(parseCodeSpanFileTarget("foo.bar()")).toBeNull();
    expect(parseCodeSpanFileTarget("example.com")).toBeNull();
    expect(parseCodeSpanFileTarget("an.codepawl.com")).toBeNull();
    expect(parseCodeSpanFileTarget("/var")).toBeNull();
    expect(parseCodeSpanFileTarget("/private/var")).toBeNull();
    expect(parseCodeSpanFileTarget("warmBatten")).toBeNull();
    expect(parseCodeSpanFileTarget("Ctrl+R")).toBeNull();
  });

  test("renders file link HTML with icon and data attributes", () => {
    const html = renderFileLinkHtml(
      { filePath: "packages/core/src/workspace-manager.ts", line: 251, lineEnd: 260 },
      "workspace-manager.ts",
    );
    expect(html).toContain('class="batten-file-link"');
    expect(html).toContain('data-file-path="packages/core/src/workspace-manager.ts"');
    expect(html).toContain('data-file-line="251"');
    expect(html).toContain('data-file-line-end="260"');
    expect(html).toContain('data-file-icon="typescript"');
    expect(html).toContain("batten-file-link-icon");
    expect(html).toContain("workspace-manager.ts");

    const folderHtml = renderFileLinkHtml(
      { filePath: "C:/workspace/desktop-release/", line: null, lineEnd: null, isDirectory: true },
      "desktop-release/",
    );
    expect(folderHtml).toContain('data-file-kind="directory"');
    expect(folderHtml).toContain('data-file-icon="folder"');
  });
});
