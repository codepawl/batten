import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { isWindowsStoreAliasStub } from "../shared/executable-resolver";
import type { LspServerSpec } from "./types";

export const SYMBOL_KIND_NAMES: Record<number, string> = {
  1: "File",
  2: "Module",
  3: "Namespace",
  4: "Package",
  5: "Class",
  6: "Method",
  7: "Property",
  8: "Field",
  9: "Constructor",
  10: "Enum",
  11: "Interface",
  12: "Function",
  13: "Variable",
  14: "Constant",
  15: "String",
  16: "Number",
  17: "Boolean",
  18: "Array",
  19: "Object",
  20: "Key",
  21: "Null",
  22: "EnumMember",
  23: "Struct",
  24: "Event",
  25: "Operator",
  26: "TypeParameter",
};

function cargoBinCandidates(binaryName: string): string[] {
  const exeName = process.platform === "win32" ? `${binaryName}.exe` : binaryName;
  return [join(homedir(), ".cargo", "bin", exeName)];
}

export const BUILTIN_LSP_SPECS: LspServerSpec[] = [
  {
    id: "typescript",
    label: "TypeScript",
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    languageIdByExt: {
      ".ts": "typescript",
      ".mts": "typescript",
      ".cts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".jsx": "javascriptreact",
    },
    candidates: [
      {
        command: "typescript-language-server",
        args: ["--stdio"],
        workspaceRelativePaths: [
          "node_modules/.bin/typescript-language-server.cmd",
          "node_modules/.bin/typescript-language-server",
        ],
      },
    ],
    installHint: "npm i -g typescript-language-server typescript",
  },
  {
    id: "python",
    label: "Python",
    extensions: [".py", ".pyi"],
    languageIdByExt: {
      ".py": "python",
      ".pyi": "python",
    },
    candidates: [
      { command: "basedpyright-langserver", args: ["--stdio"] },
      { command: "pyright-langserver", args: ["--stdio"] },
    ],
    installHint: "uv tool install basedpyright",
  },
  {
    id: "rust",
    label: "Rust",
    extensions: [".rs"],
    languageIdByExt: { ".rs": "rust" },
    candidates: [
      {
        command: "rust-analyzer",
        args: [],
        extraAbsolutePaths: cargoBinCandidates("rust-analyzer"),
      },
    ],
    installHint: "rustup component add rust-analyzer",
  },
  {
    id: "go",
    label: "Go",
    extensions: [".go"],
    languageIdByExt: { ".go": "go" },
    candidates: [{ command: "gopls", args: ["serve"] }],
    installHint: "go install golang.org/x/tools/gopls@latest",
  },
];

function resolveExecutableOnPath(
  candidate: string,
  env: Record<string, string | undefined>,
): string | null {
  if (isAbsolute(candidate) || candidate.includes("/") || candidate.includes("\\")) {
    return existsSync(candidate) ? candidate : null;
  }
  const pathValue = env["PATH"] ?? env["Path"] ?? "";
  const pathEntries = pathValue.split(delimiter).filter(Boolean);
  const pathExts =
    process.platform === "win32"
      ? (env["PATHEXT"] ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .map((entry) => entry.trim().toLowerCase())
          .filter(Boolean)
      : [""];
  for (const folder of pathEntries) {
    if (process.platform === "win32") {
      const lowerCandidate = candidate.toLowerCase();
      const hasKnownExt = pathExts.some((ext) => lowerCandidate.endsWith(ext));
      if (hasKnownExt) {
        const direct = join(folder, candidate);
        if (existsSync(direct) && !isWindowsStoreAliasStub(direct)) {
          return direct;
        }
      }
      for (const ext of pathExts) {
        const withExt = join(folder, `${candidate}${ext}`);
        if (existsSync(withExt) && !isWindowsStoreAliasStub(withExt)) {
          return withExt;
        }
      }
    } else {
      const fullPath = join(folder, candidate);
      if (existsSync(fullPath)) {
        return fullPath;
      }
    }
  }
  return null;
}

export function resolveCandidateExecutable(
  spec: LspServerSpec,
  workingDirectory: string | undefined,
  env: Record<string, string | undefined>,
): { executablePath: string; args: string[] } | null {
  for (const candidate of spec.candidates) {
    if (workingDirectory && candidate.workspaceRelativePaths) {
      for (const relPath of candidate.workspaceRelativePaths) {
        const fullPath = join(workingDirectory, relPath);
        if (existsSync(fullPath)) {
          return { executablePath: fullPath, args: candidate.args };
        }
      }
    }
    const onPath = resolveExecutableOnPath(candidate.command, env);
    if (onPath) {
      return { executablePath: onPath, args: candidate.args };
    }
    if (candidate.extraAbsolutePaths) {
      for (const absPath of candidate.extraAbsolutePaths) {
        if (existsSync(absPath)) {
          return { executablePath: absPath, args: candidate.args };
        }
      }
    }
  }
  return null;
}
