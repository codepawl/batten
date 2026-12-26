import { describe, expect, test } from "bun:test";
import { FILE_BRAND_PATHS, type FileBrandKind } from "./file-brand-paths";
import {
  getFileIconMeta,
  getFileTokenSvgSpec,
  resolveFileIconKind,
  STROKE_ICON_SVG_INNER,
} from "./file-icons";

describe("file-icons resolver with official brand marks", () => {
  test("maps special basenames and extensions to brand logos and stroke kinds", () => {
    expect(resolveFileIconKind("package.json")).toBe("nodejs");
    expect(resolveFileIconKind("package-lock.json")).toBe("nodejs");
    expect(resolveFileIconKind("tsconfig.json")).toBe("json");
    expect(resolveFileIconKind("config/settings.jsonc")).toBe("json");
    expect(resolveFileIconKind("bun.lock")).toBe("bun");
    expect(resolveFileIconKind("bunfig.toml")).toBe("bun");
    expect(resolveFileIconKind("Dockerfile")).toBe("docker");
    expect(resolveFileIconKind("docker-compose.yml")).toBe("docker");
    expect(resolveFileIconKind(".gitignore")).toBe("git");
    expect(resolveFileIconKind("src/index.ts")).toBe("typescript");
    expect(resolveFileIconKind("src/types.d.ts")).toBe("typescript");
    expect(resolveFileIconKind("apps/web/src/App.tsx")).toBe("react_ts");
    expect(resolveFileIconKind("scripts/run.mjs")).toBe("javascript");
    expect(resolveFileIconKind("src/Widget.jsx")).toBe("react_js");
    expect(resolveFileIconKind("README.md")).toBe("markdown");
    expect(resolveFileIconKind("docs/notes.txt")).toBe("text");
    expect(resolveFileIconKind("logs/app.log")).toBe("text");
    expect(resolveFileIconKind("docs/report.pdf")).toBe("text");
    expect(resolveFileIconKind("data/export.csv")).toBe("database");
    expect(resolveFileIconKind("native/guards.rs")).toBe("rust");
    expect(resolveFileIconKind("scripts/check.py")).toBe("python");
    expect(resolveFileIconKind("src/styles/app.css")).toBe("css");
    expect(resolveFileIconKind("index.html")).toBe("html");
    expect(resolveFileIconKind("src/App.vue")).toBe("vue");
    expect(resolveFileIconKind("src/Page.svelte")).toBe("svelte");
    expect(resolveFileIconKind("src/Home.astro")).toBe("astro");
    expect(resolveFileIconKind("cmd/main.go")).toBe("go");
    expect(resolveFileIconKind("src/engine.cpp")).toBe("cpp");
    expect(resolveFileIconKind("App.swift")).toBe("swift");
    expect(resolveFileIconKind("build.zig")).toBe("zig");
    expect(resolveFileIconKind("Cargo.toml")).toBe("toml");
    expect(resolveFileIconKind(".github/workflows/ci.yml")).toBe("yaml");
    expect(resolveFileIconKind("data/sessions.sqlite")).toBe("sqlite");
    expect(resolveFileIconKind("scripts/deploy.sh")).toBe("shell");
    expect(resolveFileIconKind("scripts/win.ps1")).toBe("shell");
    expect(resolveFileIconKind("Makefile")).toBe("config");
    expect(resolveFileIconKind("assets/logo.png")).toBe("image");
    expect(resolveFileIconKind("media/demo.mp4")).toBe("media");
    expect(resolveFileIconKind("dist/bundle.zip")).toBe("archive");
    expect(resolveFileIconKind("schema.sql")).toBe("database");
    expect(resolveFileIconKind("LICENSE")).toBe("generic");
  });

  test("returns fill specs for brand marks and stroke specs for generic icons", () => {
    for (const kind of Object.keys(FILE_BRAND_PATHS) as FileBrandKind[]) {
      expect(FILE_BRAND_PATHS[kind].length).toBeGreaterThan(20);
    }

    expect(getFileIconMeta("D:\\workspace\\batten\\README.md")).toEqual({
      kind: "markdown",
      mode: "fill",
      toneClass: "batten-file-tone-markdown",
      label: "Markdown",
    });
    expect(getFileIconMeta("package.json")).toEqual({
      kind: "nodejs",
      mode: "fill",
      toneClass: "batten-file-tone-nodejs",
      label: "Node.js",
    });
    expect(getFileIconMeta("tsconfig.json")).toEqual({
      kind: "json",
      mode: "stroke",
      toneClass: "batten-file-tone-json",
      label: "JSON",
    });

    expect(getFileIconMeta("guards.rs")).toEqual({
      kind: "rust",
      mode: "stroke",
      toneClass: "batten-file-tone-rust",
      label: "Rust",
    });

    const tsSpec = getFileTokenSvgSpec("src/index.ts");
    expect(tsSpec.mode).toBe("fill");
    expect(tsSpec.viewBox).toBe("-2 -2 28 28");
    expect(tsSpec.inner).toContain(FILE_BRAND_PATHS.typescript);

    const genericSpec = getFileTokenSvgSpec("unknown.xyz");
    expect(genericSpec.mode).toBe("stroke");
    expect(genericSpec.viewBox).toBe("0 0 24 24");
    expect(genericSpec.inner).toBe(STROKE_ICON_SVG_INNER.generic);
  });
});
