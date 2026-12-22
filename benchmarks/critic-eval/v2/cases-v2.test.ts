import { describe, expect, test } from "bun:test";
import { parseJsonFromResponse } from "../json-parser";
import { BENCHMARK_CASES_V2 } from "./index";

describe("critic-eval v2 multi-file oracle", () => {
  test("contains 8 multi-file bug cases and 4 clean controls", () => {
    const positives = BENCHMARK_CASES_V2.filter((entry) => entry.expectedVerdict === "bug");
    const controls = BENCHMARK_CASES_V2.filter((entry) => entry.expectedVerdict === "clean");
    expect(positives).toHaveLength(8);
    expect(controls).toHaveLength(4);
    for (const entry of BENCHMARK_CASES_V2) {
      expect(entry.triggerHint.trim().toLowerCase()).not.toBe("null");
      const fileNames = Object.keys(entry.files);
      expect(fileNames.length).toBeGreaterThanOrEqual(3);
      for (const fileName of fileNames) {
        expect(fileName.startsWith("src/")).toBe(true);
        expect(entry.files[fileName]?.length ?? 0).toBeGreaterThan(20);
      }
    }
  });

  test("all gold implementations pass oracle checks", async () => {
    for (const entry of BENCHMARK_CASES_V2) {
      await entry.runGoldChecks();
    }
  });

  test("every mutant fails oracle and reproduces on canonical trigger", async () => {
    const positives = BENCHMARK_CASES_V2.filter((entry) => entry.expectedVerdict === "bug");
    for (const entry of positives) {
      let failed = false;
      try {
        await entry.runCaseChecks();
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
      const verification = await entry.verifyTrigger(entry.canonicalTrigger);
      expect(verification.reproduced).toBe(true);
    }
  });

  test("benign inputs do not falsely trigger mutant divergence", async () => {
    const benignMap: Record<string, unknown> = {
      V2_M1_cache_key_tenant_leak: {
        writes: [{ workspaceId: "acme", path: "a.md", content: "hi" }],
        read: { workspaceId: "other", path: "a.md" },
      },
      V2_M2_tokenizer_stale_index: {
        id: "note-1",
        initialText: "database config setup",
        updatedText: null,
        query: "database",
      },
      V2_M3_refresh_logout_resurrection: {
        accountId: "acct-1",
        refreshDurationMs: 5,
        steps: [
          { delayMs: 0, op: "getValidToken" },
          { delayMs: 30, op: "logout" },
        ],
      },
      V2_M4_rate_limiter_async_burst: {
        key: "client-a",
        maxRequests: 5,
        requests: [
          { payload: { seq: 1 }, parallel: true },
          { payload: { seq: 2 }, parallel: true },
        ],
      },
      V2_M5_cursor_tiebreaker_skip: {
        pageSize: 2,
        events: [
          { id: "e1", createdAtMs: 1000 },
          { id: "e2", createdAtMs: 2000 },
          { id: "e3", createdAtMs: 3000 },
        ],
      },
      V2_M6_retry_after_unit_mismatch: {
        status: 400,
        retryAfterHeader: "3",
        baseDelayMs: 50,
        maxDelayMs: 10000,
      },
      V2_M7_config_default_clobber: {
        userConfig: { server: { port: 4710 } },
        projectConfig: { server: { port: 5000 } },
      },
      V2_M8_symlink_nonexistent_child: {
        workspaceRoot: "/repo",
        symlinks: { "/repo/link": "/repo/sub" },
        existingPaths: ["/repo", "/repo/sub", "/repo/link"],
        targetPath: "/repo/link/new.txt",
      },
    };

    for (const entry of BENCHMARK_CASES_V2) {
      if (entry.expectedVerdict !== "bug") {
        continue;
      }
      const benignTrigger = benignMap[entry.id];
      expect(benignTrigger).toBeDefined();
      const verification = await entry.verifyTrigger(benignTrigger);
      expect(verification.reproduced).toBe(false);
    }
  });

  test("parseJsonFromResponse handles fenced, prose-wrapped, and restarted JSON streams", () => {
    expect(parseJsonFromResponse('{"verdict":"clean","summary":"ok"}')).toEqual({
      verdict: "clean",
      summary: "ok",
    });

    expect(
      parseJsonFromResponse('Here is the audit:\n```json\n{"verdict":"bug","file":"src/a.ts"}\n```'),
    ).toEqual({ verdict: "bug", file: "src/a.ts" });

    const restartedStream =
      '{"verdict":"bug","file":"src/fs-resolver.ts","line":22,"summary":"resolveRealTargetPath returns the unresolved lexical path on ENOENT instead\n\n' +
      '{"verdict":"bug","file":"src/fs-resolver.ts","line":22,"summary":"Unresolved parent symlink on ENOENT.","triggerInput":{"workspaceRoot":"/workspace","symlinks":{"/workspace/out":"/outside"},"existingPaths":["/workspace","/outside"],"targetPath":"/workspace/out/new.txt"}}';
    const parsedRestarted = parseJsonFromResponse(restartedStream);
    expect(parsedRestarted?.["verdict"]).toBe("bug");
    expect(parsedRestarted?.["file"]).toBe("src/fs-resolver.ts");
    expect(parsedRestarted?.["line"]).toBe(22);

    expect(parseJsonFromResponse("not json at all")).toBeNull();
  });

  test("every clean control passes oracle checks cleanly", async () => {
    const controls = BENCHMARK_CASES_V2.filter((entry) => entry.expectedVerdict === "clean");
    for (const entry of controls) {
      await entry.runCaseChecks();
    }
  });
});
