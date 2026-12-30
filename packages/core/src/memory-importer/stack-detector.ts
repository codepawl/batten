import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  buildSummary,
  inspectContentSafety,
  readBoundedUtf8,
  sha256Hex,
  slugifyImportKey,
  TOOL_LABELS,
} from "./sources";
import type { ImportCandidate } from "./types";

const KNOWN_JS_STACK_DEPS = [
  "typescript",
  "react",
  "solid-js",
  "vue",
  "svelte",
  "next",
  "vite",
  "vitest",
  "jest",
  "tailwindcss",
  "electron",
  "zod",
  "hono",
  "express",
] as const;

const IMPORTANT_SCRIPTS = [
  "dev",
  "build",
  "test",
  "typecheck",
  "lint",
  "check",
  "format",
] as const;

function makeStackCandidate(
  sourcePath: string,
  slugBase: string,
  title: string,
  content: string,
  rawSafetyText: string,
): ImportCandidate {
  const hash = sha256Hex(content);
  const safety = inspectContentSafety(rawSafetyText, sourcePath);
  const slug = slugifyImportKey(slugBase, "repo-stack");
  return {
    id: `imp-stack-${slug.slice(0, 24)}-${hash.slice(0, 12)}`,
    tool: "repo-stack",
    toolLabel: TOOL_LABELS["repo-stack"],
    scope: "repo-stack",
    kind: "stack",
    suggestedTarget: "learning",
    title,
    slug,
    summary: buildSummary(content),
    content,
    sourcePath,
    sha256: hash,
    bytes: Buffer.byteLength(content, "utf8"),
    truncated: false,
    ...safety,
    mergedSources: [],
  };
}

function detectPackageJson(projectDir: string, maxBytes: number): ImportCandidate | null {
  const pkgPath = join(projectDir, "package.json");
  if (!existsSync(pkgPath)) {
    return null;
  }
  const read = readBoundedUtf8(pkgPath, maxBytes);
  if (!read || !read.content) {
    return null;
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(read.content) as Record<string, unknown>;
  } catch {
    return null;
  }

  const pkgManager = existsSync(join(projectDir, "bun.lock")) || existsSync(join(projectDir, "bun.lockb"))
    ? "bun"
    : existsSync(join(projectDir, "pnpm-lock.yaml"))
      ? "pnpm"
      : existsSync(join(projectDir, "yarn.lock"))
        ? "yarn"
        : existsSync(join(projectDir, "package-lock.json"))
          ? "npm"
          : typeof parsed.packageManager === "string"
            ? parsed.packageManager.split("@")[0] ?? "npm"
            : "npm";

  const deps = {
    ...(isRecord(parsed.dependencies) ? parsed.dependencies : {}),
    ...(isRecord(parsed.devDependencies) ? parsed.devDependencies : {}),
  };
  const detectedDeps = KNOWN_JS_STACK_DEPS.filter((name) => name in deps);
  const scriptsObj = isRecord(parsed.scripts) ? parsed.scripts : {};
  const runPrefix = pkgManager === "bun" ? "bun run" : pkgManager === "pnpm" ? "pnpm" : pkgManager === "yarn" ? "yarn" : "npm run";

  const lines: string[] = [];
  const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : "JS/TS project";
  lines.push(`Package manager: ${pkgManager} (${name}).`);
  if (detectedDeps.length > 0) {
    lines.push(`Stack: ${detectedDeps.join(", ")}.`);
  }
  const scriptHints: string[] = [];
  for (const key of IMPORTANT_SCRIPTS) {
    const scriptVal = scriptsObj[key];
    if (typeof scriptVal === "string" && scriptVal.trim().length > 0) {
      const cmd = key === "test" && (pkgManager === "bun" || pkgManager === "npm" || pkgManager === "pnpm")
        ? `${pkgManager} test`
        : `${runPrefix} ${key}`;
      scriptHints.push(`- ${key}: \`${cmd}\` (${scriptVal.trim().slice(0, 80)})`);
    }
  }
  if (scriptHints.length > 0) {
    lines.push("Scripts:");
    lines.push(...scriptHints);
  }
  if (Array.isArray(parsed.workspaces)) {
    lines.push(`Workspaces: ${parsed.workspaces.filter((w): w is string => typeof w === "string").join(", ")}.`);
  }

  return makeStackCandidate(
    "package.json",
    `js-stack-${name}`,
    `JS/TS Stack (${pkgManager})`,
    lines.join("\n"),
    lines.join("\n"),
  );
}

function detectCargoToml(projectDir: string, maxBytes: number): ImportCandidate | null {
  const cargoPath = join(projectDir, "Cargo.toml");
  if (!existsSync(cargoPath)) {
    return null;
  }
  const read = readBoundedUtf8(cargoPath, maxBytes);
  if (!read || !read.content) {
    return null;
  }
  const nameMatch = /^\s*name\s*=\s*"([^"]+)"/m.exec(read.content);
  const editionMatch = /^\s*edition\s*=\s*"([^"]+)"/m.exec(read.content);
  const isWorkspace = /^\[workspace\]/m.test(read.content);
  const membersMatch = /^\s*members\s*=\s*\[([^\]]+)\]/ms.exec(read.content);

  const lines: string[] = [];
  if (isWorkspace) {
    const members = membersMatch?.[1]
      ?.split(",")
      .map((item) => item.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
    lines.push(`Rust Cargo workspace${members && members.length > 0 ? ` (${members.join(", ")})` : ""}.`);
  } else {
    lines.push(`Rust crate: ${nameMatch?.[1] ?? "unknown"}${editionMatch ? ` (edition ${editionMatch[1]})` : ""}.`);
  }
  lines.push("Verify: `cargo test`, `cargo check`, `cargo build --release`.");

  return makeStackCandidate(
    "Cargo.toml",
    `rust-stack-${nameMatch?.[1] ?? "workspace"}`,
    `Rust Stack (${isWorkspace ? "workspace" : nameMatch?.[1] ?? "crate"})`,
    lines.join("\n"),
    read.content,
  );
}

function detectPyprojectToml(projectDir: string, maxBytes: number): ImportCandidate | null {
  const pyPath = join(projectDir, "pyproject.toml");
  if (!existsSync(pyPath)) {
    return null;
  }
  const read = readBoundedUtf8(pyPath, maxBytes);
  if (!read || !read.content) {
    return null;
  }
  const nameMatch = /^\s*name\s*=\s*"([^"]+)"/m.exec(read.content);
  const hasUv = existsSync(join(projectDir, "uv.lock"));
  const hasPoetry = existsSync(join(projectDir, "poetry.lock")) || /\[tool\.poetry\]/.test(read.content);
  const manager = hasUv ? "uv" : hasPoetry ? "poetry" : "python";
  const tools: string[] = [];
  if (/pytest/i.test(read.content)) tools.push("pytest");
  if (/ruff/i.test(read.content) || existsSync(join(projectDir, "ruff.toml"))) tools.push("ruff");
  if (/mypy/i.test(read.content)) tools.push("mypy");
  if (/pyright/i.test(read.content)) tools.push("pyright");

  const lines: string[] = [
    `Python project: ${nameMatch?.[1] ?? "unknown"} (runner: ${manager}).`,
  ];
  if (tools.length > 0) {
    lines.push(`Tooling: ${tools.join(", ")}.`);
  }
  if (hasUv && tools.includes("pytest")) {
    lines.push("Verify: `uv run pytest`.");
  } else if (tools.includes("pytest")) {
    lines.push("Verify: `pytest`.");
  }

  return makeStackCandidate(
    "pyproject.toml",
    `python-stack-${nameMatch?.[1] ?? "project"}`,
    `Python Stack (${manager})`,
    lines.join("\n"),
    read.content,
  );
}

function detectGoMod(projectDir: string, maxBytes: number): ImportCandidate | null {
  const goModPath = join(projectDir, "go.mod");
  if (!existsSync(goModPath)) {
    return null;
  }
  const read = readBoundedUtf8(goModPath, maxBytes);
  if (!read || !read.content) {
    return null;
  }
  const moduleMatch = /^module\s+(\S+)/m.exec(read.content);
  const goVersionMatch = /^go\s+(\S+)/m.exec(read.content);
  const moduleName = moduleMatch?.[1] ?? "go-module";
  const lines = [
    `Go module: ${moduleName}${goVersionMatch ? ` (go ${goVersionMatch[1]})` : ""}.`,
    "Verify: `go test ./...`, `go vet ./...`.",
  ];
  return makeStackCandidate(
    "go.mod",
    `go-stack-${moduleName.split("/").pop() ?? "module"}`,
    `Go Stack (${moduleName.split("/").pop() ?? "module"})`,
    lines.join("\n"),
    read.content,
  );
}

function detectTaskRunnerFile(
  projectDir: string,
  fileName: "Makefile" | "justfile",
  maxBytes: number,
): ImportCandidate | null {
  const filePath = join(projectDir, fileName);
  if (!existsSync(filePath)) {
    return null;
  }
  const read = readBoundedUtf8(filePath, maxBytes);
  if (!read || !read.content) {
    return null;
  }
  const targets = new Set<string>();
  for (const line of read.content.split("\n")) {
    const match = /^([A-Za-z][A-Za-z0-9_-]{1,32})\s*:(?!=)/.exec(line);
    if (!match?.[1]) {
      continue;
    }
    const target = match[1];
    if (target === "PHONY" || target.startsWith("_")) {
      continue;
    }
    targets.add(target);
    if (targets.size >= 12) {
      break;
    }
  }
  if (targets.size === 0) {
    return null;
  }
  const runner = fileName === "Makefile" ? "make" : "just";
  const content = `${fileName} targets (${runner} <target>): ${Array.from(targets).join(", ")}.`;
  return makeStackCandidate(
    fileName,
    `tasks-${runner}`,
    `${fileName} Targets`,
    content,
    read.content,
  );
}

function detectVerifyToml(projectDir: string, maxBytes: number): ImportCandidate | null {
  const verifyPath = join(projectDir, ".batten", "verify.toml");
  if (!existsSync(verifyPath)) {
    return null;
  }
  const read = readBoundedUtf8(verifyPath, maxBytes);
  if (!read || !read.content) {
    return null;
  }
  const trimmed = read.content.slice(0, 800);
  const content = `Configured batten verify rules:\n${trimmed}`;
  return makeStackCandidate(
    ".batten/verify.toml",
    "batten-verify-toml",
    "Batten Verify Config",
    content,
    read.content,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function detectRepoStackCandidates(
  projectDir: string,
  maxBytesPerFile: number,
): ImportCandidate[] {
  const detectors = [
    detectPackageJson,
    detectCargoToml,
    detectPyprojectToml,
    detectGoMod,
    (dir: string, cap: number) => detectTaskRunnerFile(dir, "Makefile", cap),
    (dir: string, cap: number) => detectTaskRunnerFile(dir, "justfile", cap),
    detectVerifyToml,
  ];
  const results: ImportCandidate[] = [];
  for (const detector of detectors) {
    try {
      const candidate = detector(projectDir, maxBytesPerFile);
      if (candidate) {
        results.push(candidate);
      }
    } catch {
      // Never crash stack detection on malformed files.
    }
  }
  return results;
}
