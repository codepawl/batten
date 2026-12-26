import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildToolOverrideEnv,
  listAvailableShells,
  resolveConfiguredShellArgs,
  resolveConfiguredShellPrefix,
  resolveToolPath,
} from "./shell-env";

describe("shell-env", () => {
  test("resolves Windows shell prefixes cleanly", () => {
    expect(resolveConfiguredShellPrefix("auto", "win32")).toEqual([
      "powershell.exe",
      "-NoProfile",
      "-Command",
    ]);
    expect(resolveConfiguredShellPrefix("cmd", "win32")).toEqual([
      "cmd.exe",
      "/d",
      "/s",
      "/c",
    ]);
    expect(resolveConfiguredShellArgs("echo hi", "cmd", "win32")).toEqual([
      "cmd.exe",
      "/d",
      "/s",
      "/c",
      "echo hi",
    ]);
  });

  test("resolves POSIX shell prefixes and lists OS-appropriate options", () => {
    expect(resolveConfiguredShellPrefix("sh", "linux")).toEqual(["/bin/sh", "-lc"]);
    const winShells = listAvailableShells("win32");
    expect(winShells.some((entry) => entry.id === "powershell")).toBe(true);
    expect(winShells.some((entry) => entry.id === "cmd")).toBe(true);
    expect(winShells.some((entry) => entry.id === "zsh")).toBe(false);

    const macShells = listAvailableShells("darwin");
    expect(macShells.some((entry) => entry.id === "zsh")).toBe(true);
    expect(macShells.some((entry) => entry.id === "cmd")).toBe(false);
  });

  test("prepends valid tool override directory to PATH and merges custom env vars", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-shell-env-"));
    const fakeTool = join(tempDir, "my-tool.exe");
    writeFileSync(fakeTool, "stub", "utf8");
    try {
      const env = buildToolOverrideEnv(
        { PATH: "C:\\Apps\\bin" },
        { custom: fakeTool },
        { FOO_BAR: "baz", "INVALID-KEY": "skip" },
        "win32",
      );
      expect(env["FOO_BAR"]).toBe("baz");
      expect(env["INVALID-KEY"]).toBeUndefined();
      expect(env["PATH"]?.startsWith(tempDir)).toBe(true);

      const resolved = resolveToolPath("custom", { custom: fakeTool });
      expect(resolved.available).toBe(true);
      expect(resolved.overridePath).toBe(fakeTool);

      const broken = resolveToolPath("custom", { custom: join(tempDir, "missing.exe") });
      expect(broken.available).toBe(false);
      expect(broken.overridePath).toContain("missing.exe");

      if (process.platform === "win32") {
        const winAppsDir = join(tempDir, "Microsoft", "WindowsApps");
        mkdirSync(winAppsDir, { recursive: true });
        const stubPath = join(winAppsDir, "python.exe");
        writeFileSync(stubPath, "", "utf8");
        const stubTool = resolveToolPath("python", { python: stubPath });
        expect(stubTool.available).toBe(false);
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
