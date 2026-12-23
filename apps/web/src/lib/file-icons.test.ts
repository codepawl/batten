import { describe, expect, test } from "bun:test";
import {
  FILE_ICON_SVG_INNER,
  getFileIconMeta,
  getFileTokenSvgInner,
  resolveFileIconKind,
} from "./file-icons";

describe("file-icons resolver", () => {
  test("maps special basenames and common extensions to expected kinds", () => {
    expect(resolveFileIconKind("src/index.ts")).toBe("typescript");
    expect(resolveFileIconKind("src/types.d.ts")).toBe("typescript");
    expect(resolveFileIconKind("apps/web/src/App.tsx")).toBe("react_ts");
    expect(resolveFileIconKind("scripts/run.mjs")).toBe("javascript");
    expect(resolveFileIconKind("src/Widget.jsx")).toBe("react_js");
    expect(resolveFileIconKind("package.json")).toBe("json");
    expect(resolveFileIconKind("config/settings.jsonc")).toBe("json");
    expect(resolveFileIconKind("README.md")).toBe("markdown");
    expect(resolveFileIconKind("docs/notes.txt")).toBe("markdown");
    expect(resolveFileIconKind("native/guards.rs")).toBe("rust");
    expect(resolveFileIconKind("scripts/check.py")).toBe("python");
    expect(resolveFileIconKind("src/styles/app.css")).toBe("css");
    expect(resolveFileIconKind("index.html")).toBe("html");
    expect(resolveFileIconKind("scripts/deploy.sh")).toBe("shell");
    expect(resolveFileIconKind("scripts/win.ps1")).toBe("shell");
    expect(resolveFileIconKind("verify.toml")).toBe("config");
    expect(resolveFileIconKind(".github/workflows/ci.yml")).toBe("config");
    expect(resolveFileIconKind(".gitignore")).toBe("config");
    expect(resolveFileIconKind("Makefile")).toBe("config");
    expect(resolveFileIconKind("data/sessions.sqlite")).toBe("database");
    expect(resolveFileIconKind("assets/logo.png")).toBe("image");
    expect(resolveFileIconKind("media/demo.mp4")).toBe("media");
    expect(resolveFileIconKind("dist/bundle.zip")).toBe("archive");
    expect(resolveFileIconKind("bun.lock")).toBe("lock");
    expect(resolveFileIconKind("cmd/main.go")).toBe("code");
    expect(resolveFileIconKind("LICENSE")).toBe("generic");
  });

  test("returns matching tone classes, labels, and SVG markup", () => {
    expect(getFileIconMeta("D:\\workspace\\batten\\README.md")).toEqual({
      kind: "markdown",
      toneClass: "batten-file-tone-markdown",
      label: "Markdown",
    });
    expect(getFileIconMeta("package.json")).toEqual({
      kind: "json",
      toneClass: "batten-file-tone-json",
      label: "JSON",
    });
    expect(getFileTokenSvgInner("src/App.tsx")).toBe(FILE_ICON_SVG_INNER.react_ts);
    expect(getFileTokenSvgInner("unknown.xyz")).toBe(FILE_ICON_SVG_INNER.generic);
  });
});
