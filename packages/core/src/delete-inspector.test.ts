import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectDeleteSegment } from "./delete-inspector";

function runGit(cwd: string, args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed`);
  }
}

describe("delete-inspector", () => {
  test("allows reconstructible cache and build directories recursively in balanced and autonomous modes", () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-del-cache-"));
    try {
      mkdirSync(join(workDir, "__pycache__"), { recursive: true });
      writeFileSync(join(workDir, "__pycache__", "mod.cpython-312.pyc"), "bin", "utf8");
      mkdirSync(join(workDir, "node_modules", "pkg"), { recursive: true });
      writeFileSync(join(workDir, "node_modules", "pkg", "index.js"), "x", "utf8");
      mkdirSync(join(workDir, "dist"), { recursive: true });
      writeFileSync(join(workDir, "dist", "bundle.js"), "x", "utf8");

      for (const strictness of ["balanced", "autonomous"] as const) {
        const psResult = inspectDeleteSegment(
          "Remove-Item -Recurse -Force __pycache__ -ErrorAction SilentlyContinue",
          { workingDirectory: workDir, strictness },
        );
        expect(psResult.kind).toBe("allow");
        if (psResult.kind === "allow") {
          expect(psResult.category).toBe("reconstructible_cache");
        }

        const posixResult = inspectDeleteSegment("rm -rf node_modules dist .pytest_cache", {
          workingDirectory: workDir,
          strictness,
        });
        expect(posixResult.kind).toBe("allow");
      }

      const cautiousResult = inspectDeleteSegment("Remove-Item -Recurse -Force __pycache__", {
        workingDirectory: workDir,
        strictness: "cautious",
      });
      expect(cautiousResult.kind).toBe("ask_user");
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("returns deny_and_continue for broad recursive wildcard deletes", () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-del-wild-"));
    try {
      for (const command of ["rm -rf *", "Remove-Item *.py -Recurse -Force"]) {
        const result = inspectDeleteSegment(command, {
          workingDirectory: workDir,
          strictness: "autonomous",
        });
        expect(result.kind).toBe("deny_and_continue");
        if (result.kind === "deny_and_continue") {
          expect(result.rule).toBe("broad_wildcard_delete");
        }
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("uses git status and gitignore for autonomous impact decisions", () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-del-git-"));
    try {
      runGit(workDir, ["init"]);
      runGit(workDir, ["config", "user.email", "test@example.com"]);
      runGit(workDir, ["config", "user.name", "Test User"]);

      writeFileSync(join(workDir, ".gitignore"), "scratch_ignored/\n", "utf8");
      mkdirSync(join(workDir, "clean_dir"), { recursive: true });
      writeFileSync(join(workDir, "clean_dir", "a.ts"), "export const a = 1;\n", "utf8");
      mkdirSync(join(workDir, "dirty_dir"), { recursive: true });
      writeFileSync(join(workDir, "dirty_dir", "keep.ts"), "export const k = 1;\n", "utf8");

      runGit(workDir, ["add", "."]);
      runGit(workDir, ["commit", "-m", "initial"]);

      // Make dirty_dir have 1 modified file and 1 untracked file.
      writeFileSync(join(workDir, "dirty_dir", "keep.ts"), "export const k = 2;\n", "utf8");
      writeFileSync(join(workDir, "dirty_dir", "new.ts"), "export const n = 3;\n", "utf8");

      // Create gitignored folder.
      mkdirSync(join(workDir, "scratch_ignored"), { recursive: true });
      writeFileSync(join(workDir, "scratch_ignored", "temp.log"), "log\n", "utf8");

      const cleanResult = inspectDeleteSegment("rm -rf clean_dir", {
        workingDirectory: workDir,
        strictness: "autonomous",
      });
      expect(cleanResult.kind).toBe("allow");
      if (cleanResult.kind === "allow") {
        expect(cleanResult.category).toBe("git_clean");
      }

      const ignoredResult = inspectDeleteSegment("rm -rf scratch_ignored", {
        workingDirectory: workDir,
        strictness: "autonomous",
      });
      expect(ignoredResult.kind).toBe("allow");
      if (ignoredResult.kind === "allow") {
        expect(ignoredResult.category).toBe("gitignored");
      }

      const dirtyResult = inspectDeleteSegment("rm -rf dirty_dir", {
        workingDirectory: workDir,
        strictness: "autonomous",
      });
      expect(dirtyResult.kind).toBe("ask_user");
      if (dirtyResult.kind === "ask_user") {
        expect(dirtyResult.reason).toContain("2 file(s)");
        expect(dirtyResult.reason).toContain("2 uncommitted/untracked");
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("reports permanent delete count for non-git folders and blocks protected targets", () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-del-nongit-"));
    try {
      mkdirSync(join(workDir, "src"), { recursive: true });
      writeFileSync(join(workDir, "src", "one.py"), "1", "utf8");
      writeFileSync(join(workDir, "src", "two.py"), "2", "utf8");

      const nonGitResult = inspectDeleteSegment("Remove-Item -Recurse -Force src", {
        workingDirectory: workDir,
        strictness: "autonomous",
      });
      expect(nonGitResult.kind).toBe("ask_user");
      if (nonGitResult.kind === "ask_user") {
        expect(nonGitResult.reason).toContain("Will permanently delete 2 file(s)");
      }

      const missingRecursive = inspectDeleteSegment("Remove-Item -Recurse -Force subdir", {
        workingDirectory: workDir,
        strictness: "autonomous",
      });
      expect(missingRecursive.kind).toBe("ask_user");

      for (const protectedCommand of [
        "rm -rf .git",
        `rm -rf "${workDir}"`,
        "rm -rf ../outside",
        "rm .env",
        "Remove-Item $p -Force",
        "Remove-Item -Recurse -Force $dir",
        "del /s /q %TEMP%",
      ]) {
        const result = inspectDeleteSegment(protectedCommand, {
          workingDirectory: workDir,
          strictness: "autonomous",
        });
        expect(result.kind).toBe("ask_user");
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
