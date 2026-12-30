import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillManager } from "./skill-manager";

describe("SkillManager", () => {
  const dirs: string[] = [];

  const makeTempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "batten-skill-mgr-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("blocks untrusted projects, unapproved global writes, and secrets", () => {
    const dataDir = makeTempDir();
    const projectDir = makeTempDir();
    const manager = new SkillManager({ dataDirectory: dataDir });

    expect(
      manager.apply({
        slug: "fix-build",
        scope: "project",
        action: "create",
        projectDirectory: projectDir,
        projectTrusted: false,
        content: "---\nname: fix-build\ndescription: Fix build\n---\nRun bun test.",
      }).ok,
    ).toBe(false);

    expect(
      manager.apply({
        slug: "fix-build",
        scope: "global",
        action: "create",
        allowGlobalWrite: false,
        content: "---\nname: fix-build\ndescription: Fix build\n---\nRun bun test.",
      }).ok,
    ).toBe(false);

    expect(
      manager.apply({
        slug: "fix-build",
        scope: "project",
        action: "create",
        projectDirectory: projectDir,
        projectTrusted: true,
        content: ["api_key=", "sk-", "proj-", "1234567890", "abcdefghijklmnop123456"].join(""),
      }).ok,
    ).toBe(false);
  });

  test("creates, patches, rolls back, and refuses to overwrite human edits", () => {
    const dataDir = makeTempDir();
    const projectDir = makeTempDir();
    const manager = new SkillManager({ dataDirectory: dataDir });

    const created = manager.apply({
      slug: "verify-app",
      scope: "project",
      action: "create",
      projectDirectory: projectDir,
      projectTrusted: true,
      content: "---\nname: verify-app\ndescription: Verify app\n---\nStep 1: run tests.",
    });
    expect(created.ok).toBe(true);

    const patched = manager.apply({
      slug: "verify-app",
      scope: "project",
      action: "patch",
      projectDirectory: projectDir,
      projectTrusted: true,
      oldText: "Step 1: run tests.",
      text: "Step 1: run bun test and typecheck.",
    });
    expect(patched.ok).toBe(true);
    expect(readFileSync(patched.filePath!, "utf8")).toContain("bun test and typecheck");

    const rolled = manager.rollback("verify-app");
    expect(rolled.ok).toBe(true);
    expect(readFileSync(rolled.filePath!, "utf8")).toContain("Step 1: run tests.");

    // Simulate human manual edit on disk.
    writeFileSync(created.filePath!, "---\nname: verify-app\n---\nHuman customized rule.\n", "utf8");
    const blocked = manager.apply({
      slug: "verify-app",
      scope: "project",
      action: "patch",
      projectDirectory: projectDir,
      projectTrusted: true,
      oldText: "Human customized rule.",
      text: "Agent tried to overwrite.",
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.humanModified).toBe(true);
    expect(blocked.proposedContent).toContain("Agent tried to overwrite.");
    expect(readFileSync(created.filePath!, "utf8")).toContain("Human customized rule.");
  });
});
