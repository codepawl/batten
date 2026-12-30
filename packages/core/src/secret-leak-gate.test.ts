import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutoApprovalEngine } from "./auto-approval";
import {
  formatSecretLeakMessage,
  isSecretEnvFilePath,
  scanGitRepoForSecretLeaks,
  scanTextForSecrets,
} from "./secret-leak-gate";
import { commitWorkspaceChanges, pushAndCreatePullRequest } from "./workspace-manager";

function runGit(repoDir: string, args: string[]): void {
  const result = Bun.spawnSync(["git", "-C", repoDir, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(new TextDecoder().decode(result.stderr));
  }
}

function makeFakeOpenAiKey(): string {
  return ["sk", "-proj-", "AbCdEfGhIjKlMnOpQrStUvWxYz12"].join("");
}

function makeFakeGithubToken(): string {
  return ["ghp_", "1234567890abcdefghij1234567890abcdef"].join("");
}

describe("secret-leak-gate", () => {
  test("detects real secret/.env filenames while allowing templates", () => {
    expect(isSecretEnvFilePath(".env")).toBe(true);
    expect(isSecretEnvFilePath("apps/web/.env.local")).toBe(true);
    expect(isSecretEnvFilePath(".env.production")).toBe(true);
    expect(isSecretEnvFilePath("keys/id_rsa")).toBe(true);
    expect(isSecretEnvFilePath("cert/server.pem")).toBe(true);
    expect(isSecretEnvFilePath("secrets.env")).toBe(true);

    expect(isSecretEnvFilePath(".env.example")).toBe(false);
    expect(isSecretEnvFilePath(".env.sample")).toBe(false);
    expect(isSecretEnvFilePath(".env.template")).toBe(false);
    expect(isSecretEnvFilePath("src/index.ts")).toBe(false);
  });

  test("detects API keys and private keys while redacting output and ignoring placeholders", () => {
    const fakeOpenAiKey = makeFakeOpenAiKey();
    const fakeGithubToken = makeFakeGithubToken();
    const sample = [
      `OPENAI_API_KEY=${fakeOpenAiKey}`,
      `GH_TOKEN=${fakeGithubToken}`,
      `SAFE_PLACEHOLDER=your_api_key_here_123456789012345`,
      "-----BEGIN OPENSSH PRIVATE KEY-----",
    ].join("\n");

    const findings = scanTextForSecrets(sample, "config.ts");
    expect(findings.some((finding) => finding.kind === "openai_key")).toBe(true);
    expect(findings.some((finding) => finding.kind === "github_token")).toBe(true);
    expect(findings.some((finding) => finding.kind === "private_key")).toBe(true);
    expect(findings.some((finding) => finding.kind === "generic_secret")).toBe(false);

    const message = formatSecretLeakMessage(findings);
    expect(message).not.toContain(fakeOpenAiKey);
    expect(message).not.toContain(fakeGithubToken);
    expect(message).toContain(".gitignore");
  });

  test("blocks committing .env and blocks pushing committed API keys in Git Ship and AutoApprovalEngine", async () => {
    const repoDir = mkdtempSync(join(tmpdir(), "batten-secret-gate-"));
    try {
      runGit(repoDir, ["init", "-b", "main"]);
      runGit(repoDir, ["config", "user.name", "Test User"]);
      runGit(repoDir, ["config", "user.email", "test@example.com"]);

      writeFileSync(join(repoDir, ".env.example"), "OPENAI_API_KEY=your_key_here\n", "utf8");
      const okCommit = commitWorkspaceChanges(repoDir, { message: "docs: add env example" });
      expect(okCommit.committed).toBe(true);

      const fakeKey = makeFakeOpenAiKey();
      writeFileSync(join(repoDir, ".env"), `OPENAI_API_KEY=${fakeKey}\n`, "utf8");

      // Git Ship commit must block and unstage .env while keeping it on disk.
      expect(() =>
        commitWorkspaceChanges(repoDir, { message: "accidental env commit" }),
      ).toThrow(/Secret leak blocked/);
      expect(existsSync(join(repoDir, ".env"))).toBe(true);
      expect(readFileSync(join(repoDir, ".env"), "utf8")).toContain(fakeKey);

      const stagedAfterBlock = Bun.spawnSync(["git", "-C", repoDir, "diff", "--cached", "--name-only"], {
        stdout: "pipe",
      });
      expect(new TextDecoder().decode(stagedAfterBlock.stdout).trim()).toBe("");

      // AutoApprovalEngine must stop `git add .env` even in autonomous mode.
      const engine = new AutoApprovalEngine({
        guardEvaluator: null,
        strictness: "autonomous",
      });
      const addOutcome = await engine.evaluate({
        threadId: "t-sec",
        branchId: "main",
        toolName: "bash",
        command: "git add .env",
        workingDirectory: repoDir,
        mode: "auto",
      });
      expect(addOutcome.outcome).toBe("ask_user");
      expect(addOutcome.rule).toBe("secret_leak");
      expect(addOutcome.reason).toContain("Secret leak blocked");

      // Force-commit a leaked key into a source file to verify pre-push blocking.
      writeFileSync(join(repoDir, "app.ts"), `export const key = "${fakeKey}";\n`, "utf8");
      runGit(repoDir, ["add", "app.ts"]);
      runGit(repoDir, ["commit", "--no-verify", "-m", "leaked key"]);

      const outgoingScan = scanGitRepoForSecretLeaks(repoDir, "outgoing");
      expect(outgoingScan.safe).toBe(false);
      expect(outgoingScan.findings.some((finding) => finding.kind === "openai_key")).toBe(true);

      const pushResult = await pushAndCreatePullRequest(repoDir, { createPr: false });
      expect(pushResult.pushed).toBe(false);
      expect(pushResult.error).toContain("Secret leak blocked");
      expect(pushResult.error).not.toContain(fakeKey);

      // Even if user previously always-allowed `git push`, secret_leak still blocks!
      engine.allowAlwaysRule("prefix:git push");
      const pushOutcome = await engine.evaluate({
        threadId: "t-sec",
        branchId: "main",
        toolName: "bash",
        command: "git push origin main",
        workingDirectory: repoDir,
        mode: "auto",
      });
      expect(pushOutcome.outcome).toBe("ask_user");
      expect(pushOutcome.rule).toBe("secret_leak");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
