import { describe, expect, test } from "bun:test";
import { classifyTurnError, formatErrorDebugReport, redactSecrets } from "./turn-errors";

describe("turn-errors helpers", () => {
  test("classifies HTTP 404 with embedded JSON body cleanly", () => {
    const result = classifyTurnError('OpenAI-compatible request failed (404): {"message":"Not Found"}\n');
    expect(result.code).toBe("ERR_HTTP_404");
    expect(result.httpStatus).toBe(404);
    expect(result.category).toBe("endpoint");
    expect(result.title).toBe("Endpoint or model not found");
    expect(result.summary).toBe("Server returned 404: Not Found.");
  });

  test("classifies auth, quota, network, timeout, and fallback errors", () => {
    expect(classifyTurnError('Request failed (401): {"error":{"message":"Invalid key"}}').code).toBe("ERR_HTTP_401");
    expect(classifyTurnError("HTTP 429 rate limit exceeded").code).toBe("ERR_HTTP_429");
    expect(classifyTurnError("Exceeded your current quota").category).toBe("quota");
    expect(classifyTurnError("connect ECONNREFUSED 127.0.0.1:8080").code).toBe("ERR_NETWORK");
    expect(classifyTurnError("Request timed out after 60s").code).toBe("ERR_TIMEOUT");
    expect(classifyTurnError("Unexpected empty stream").code).toBe("ERR_TURN_FAILED");
  });

  test("redacts bearer tokens and API keys from debug reports", () => {
    const fakeBearer = ["demo", "placeholder", "99"].join("_");
    const fakeMathKey = ["nuc", "ak", "000011112222"].join("_");
    const fakeOpenAiKey = `sk-${"x".repeat(16)}`;
    const scrubbed = redactSecrets(
      `Authorization: Bearer ${fakeBearer} key=${fakeMathKey} ${fakeOpenAiKey}`,
    );
    expect(scrubbed).not.toContain(fakeBearer);
    expect(scrubbed).not.toContain(fakeMathKey);
    expect(scrubbed).not.toContain(fakeOpenAiKey);
    expect(scrubbed).toContain("Bearer [REDACTED]");
    expect(scrubbed).toContain("[REDACTED_KEY]");
  });

  test("formats structured paste-ready debug report", () => {
    const rawMessage = 'OpenAI-compatible request failed (404): {"message":"Not Found"}';
    const classified = classifyTurnError(rawMessage);
    const report = formatErrorDebugReport({
      classified,
      rawMessage,
      appVersion: "0.1.0",
      buildId: "abc123",
      providerLabel: "swage Server (Local)",
      providerId: "local-swage",
      driver: "native-llm",
      endpoint: "http://127.0.0.1:8080/v1",
      model: "local-model",
      threadId: "thread-1",
      nodeId: "node-2",
      timestamp: "2026-12-24T06:37:16.975Z",
    });
    expect(report).toContain("code: ERR_HTTP_404");
    expect(report).toContain("provider: swage Server (Local) (local-swage)");
    expect(report).toContain("endpoint: http://127.0.0.1:8080/v1");
    expect(report).toContain("raw_error:");
  });
});
