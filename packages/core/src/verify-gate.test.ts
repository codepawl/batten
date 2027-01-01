import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TraceBus } from "./trace-bus";
import {
  detectDefaultVerifyChecks,
  loadVerifyConfig,
  runVerifyGate,
  writeDefaultVerifyConfig,
} from "./verify-gate";

describe("VerifyGate", () => {
  test("skips cleanly when .batten/verify.toml is absent", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-verify-missing-"));
    try {
      const report = await runVerifyGate({ workingDirectory: tempDir });
      expect(report.configFound).toBe(false);
      expect(report.passed).toBe(true);
      expect(report.results).toHaveLength(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("runs required/optional checks, handles timeout, and emits trace", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-verify-run-"));
    const traceBus = new TraceBus();
    try {
      mkdirSync(join(tempDir, ".batten"), { recursive: true });
      const bunBin = JSON.stringify(process.execPath);

      writeFileSync(
        join(tempDir, ".batten", "verify.toml"),
        `
[[checks]]
name = "pass-check"
command = [${bunBin}, "-e", "console.log('ok')"]
required = true

[[checks]]
name = "optional-fail"
command = [${bunBin}, "-e", "process.exit(1)"]
required = false

[critic]
enabled = true
model = "gemini-helium"
effort = "low"
`,
        "utf8",
      );

      const passingReport = await runVerifyGate({ workingDirectory: tempDir, traceBus });
      expect(passingReport.configFound).toBe(true);
      expect(passingReport.passed).toBe(true);
      expect(passingReport.results).toHaveLength(2);
      expect(passingReport.criticConfig?.model).toBe("gemini-helium");
      expect(passingReport.commandOutcomes.map((item) => item.status)).toEqual(["pass", "fail"]);

      writeFileSync(
        join(tempDir, ".batten", "verify.toml"),
        `
[[checks]]
name = "timeout-check"
command = [${bunBin}, "-e", "setTimeout(() => {}, 5000)"]
timeoutMs = 80
required = true
`,
        "utf8",
      );

      const timeoutReport = await runVerifyGate({ workingDirectory: tempDir, traceBus });
      expect(timeoutReport.passed).toBe(false);
      expect(timeoutReport.results[0]?.timedOut).toBe(true);
      expect(traceBus.query({ kind: "verify_gate" }).length).toBeGreaterThanOrEqual(2);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("auto-detects package.json checks, runs them when enabled, and writes verify.toml", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-verify-autodetect-"));
    const traceBus = new TraceBus();
    try {
      writeFileSync(join(tempDir, "bun.lock"), "", "utf8");
      writeFileSync(
        join(tempDir, "sample.test.ts"),
        `import { expect, test } from "bun:test"; test("ok", () => expect(1).toBe(1));\n`,
        "utf8",
      );
      writeFileSync(
        join(tempDir, "package.json"),
        JSON.stringify({
          name: "sample",
          scripts: {
            typecheck: "bun -e \"console.log('tc ok')\"",
            lint: "bun -e \"console.log('lint ok')\"",
            test: "bun -e \"console.log('test ok')\"",
          },
        }),
        "utf8",
      );

      const detected = detectDefaultVerifyChecks(tempDir);
      expect(detected.map((item) => item.name)).toEqual(["typecheck", "lint", "test"]);

      const report = await runVerifyGate({
        workingDirectory: tempDir,
        autoDetect: true,
        traceBus,
      });
      expect(report.configFound).toBe(false);
      expect(report.source).toBe("auto_detected");
      expect(report.passed).toBe(true);
      expect(report.results.length).toBeGreaterThanOrEqual(1);
      expect(report.results[0]?.name).toBe("typecheck");
      expect(traceBus.query({ kind: "verify_gate" })).toHaveLength(1);

      const savedPath = writeDefaultVerifyConfig(tempDir, detected.slice(0, 1));
      const loaded = loadVerifyConfig(tempDir, savedPath);
      expect(loaded.found).toBe(true);
      if (loaded.found) {
        expect(loaded.config.checks).toHaveLength(1);
        expect(loaded.config.checks[0]?.name).toBe("typecheck");
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("fails cleanly when workingDirectory is missing or not a directory", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-verify-missing-dir-"));
    const traceBus = new TraceBus();
    try {
      const missingDir = join(tempDir, "does-not-exist");
      const missingReport = await runVerifyGate({ workingDirectory: missingDir, traceBus });
      expect(missingReport.passed).toBe(false);
      expect(missingReport.configFound).toBe(false);
      expect(missingReport.error).toContain("Directory not found");

      const filePath = join(tempDir, "not-a-dir.txt");
      writeFileSync(filePath, "hello", "utf8");
      const fileReport = await runVerifyGate({ workingDirectory: filePath, traceBus });
      expect(fileReport.passed).toBe(false);
      expect(fileReport.error).toContain("Directory not found");
      expect(traceBus.query({ kind: "verify_gate" }).every((entry) => entry.outcome === "error")).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("parses file:line findings at byte 0 of >2,000-char output while capping outputTail", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-verify-full-parse-"));
    try {
      mkdirSync(join(tempDir, ".batten"), { recursive: true });
      const bunBin = JSON.stringify(process.execPath);
      const script = [
        "console.log('src/early.ts(12,4): error TS2322: Early type mismatch');",
        "console.error('src/mid.ts:44:2: error [no-undef] Late lint issue');",
        "console.log('X'.repeat(3200));",
        "process.exit(1);",
      ].join(" ");

      writeFileSync(
        join(tempDir, ".batten", "verify.toml"),
        `
[[checks]]
name = "typecheck"
command = [${bunBin}, "-e", ${JSON.stringify(script)}]
required = true
`,
        "utf8",
      );

      const report = await runVerifyGate({ workingDirectory: tempDir });
      expect(report.passed).toBe(false);
      const check = report.results[0]!;
      expect(check.outputTail.length).toBeLessThanOrEqual(2000);
      expect(check.outputTail).not.toContain("Early type mismatch");
      expect(check.findings.length).toBe(2);
      expect(check.findings[0]).toMatchObject({
        tool: "typecheck",
        file: "src/early.ts",
        line: 12,
        column: 4,
        code: "TS2322",
        severity: "error",
      });
      expect(check.findings[1]).toMatchObject({
        tool: "typecheck",
        file: "src/mid.ts",
        line: 44,
        column: 2,
        code: "no-undef",
        severity: "error",
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
