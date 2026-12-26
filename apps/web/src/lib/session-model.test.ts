import { EFFORT_ORDER } from "@batten/protocol";
import { afterEach, describe, expect, test } from "bun:test";
import type { RuntimeProfile, SessionNode, ThreadRecord } from "./types";
import {
  loadLastGlobalModel,
  loadRecentModels,
  pushRecentModel,
  resolveThreadModelSelection,
  resolveThreadPreviousModel,
  saveLastGlobalModel,
  saveRecentModels,
} from "./session-model";

const originalLocalStorage = globalThis.localStorage;

function installMockLocalStorage() {
  const map = new Map<string, string>();
  (globalThis as Record<string, unknown>)["localStorage"] = {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    get length() {
      return map.size;
    },
  };
  return map;
}

afterEach(() => {
  (globalThis as Record<string, unknown>)["localStorage"] = originalLocalStorage;
});

const PROFILES: RuntimeProfile[] = [
  {
    id: "antigravity",
    name: "Antigravity",
    driver: "acp",
    command: ["agy"],
    args: [],
    env: {},
    models: ["gemini-helium", "gemini-neon"],
    defaultModel: "gemini-helium",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "medium",
    supportedModes: ["ask", "auto"],
    defaultMode: "auto",
    capabilities: {
      streaming: true,
      reasoningEffort: true,
      images: true,
      tools: true,
      mcp: true,
    },
  },
  {
    id: "codex",
    name: "Codex",
    driver: "codex-rpc",
    command: ["codex"],
    args: [],
    env: {},
    models: ["gpt-6.3-astra"],
    defaultModel: "gpt-6.3-astra",
    supportedEfforts: ["medium", "high", "xhigh"],
    defaultEffort: "high",
    supportedModes: ["ask", "auto"],
    defaultMode: "auto",
    capabilities: {
      streaming: true,
      reasoningEffort: true,
      images: true,
      tools: true,
      mcp: true,
    },
  },
] as unknown as RuntimeProfile[];

function makeThread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: "thread-1",
    title: "Test",
    workingDirectory: "/tmp/test",
    workspaceMode: "direct",
    activeBranchId: "branch-1",
    pinned: false,
    archived: false,
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:00.000Z",
    ...overrides,
  };
}

function makeNode(id: string, profileId: string | null, model: string | null): SessionNode {
  return {
    id,
    threadId: "thread-1",
    branchId: "branch-1",
    parentId: null,
    kind: "assistant_message",
    profileId,
    model,
    createdAt: "2026-12-26T00:00:00.000Z",
    searchText: "",
    payload: { text: "ok" },
  };
}

describe("session-model helpers", () => {
  test("prefers saved thread model and clamps effort to supported range", () => {
    const thread = makeThread({
      lastProfileId: "codex",
      lastModel: "gpt-6.3-astra",
      lastEffort: "low",
    });
    const resolved = resolveThreadModelSelection({
      thread,
      nodes: [makeNode("n1", "antigravity", "gemini-neon")],
      profiles: PROFILES,
      fallbackEffort: "medium",
    });
    expect(resolved).toEqual({
      profileId: "codex",
      model: "gpt-6.3-astra",
      effort: "medium",
    });
  });

  test("falls back to newest valid node for legacy threads or removed profiles", () => {
    const legacy = resolveThreadModelSelection({
      thread: makeThread({ lastProfileId: "deleted-provider", lastModel: "old" }),
      nodes: [
        makeNode("n1", "antigravity", "gemini-helium"),
        makeNode("n2", "missing", "gone"),
        makeNode("n3", "antigravity", "gemini-neon"),
      ],
      profiles: PROFILES,
      fallbackEffort: "high",
    });
    expect(legacy).toEqual({
      profileId: "antigravity",
      model: "gemini-neon",
      effort: "high",
    });
  });

  test("returns null when neither thread nor nodes match an active profile", () => {
    const resolved = resolveThreadModelSelection({
      thread: makeThread(),
      nodes: [makeNode("n1", "removed", "x")],
      profiles: PROFILES,
      fallbackEffort: "medium",
    });
    expect(resolved).toBeNull();
  });

  test("resolves previous model from thread metadata and falls back to older node", () => {
    const fromThread = resolveThreadPreviousModel({
      thread: makeThread({
        lastProfileId: "codex",
        lastModel: "gpt-6.3-astra",
        previousProfileId: "antigravity",
        previousModel: "gemini-neon",
        previousEffort: "high",
      }),
      nodes: [],
      profiles: PROFILES,
      currentProfileId: "codex",
      currentModel: "gpt-6.3-astra",
    });
    expect(fromThread).toEqual({
      profileId: "antigravity",
      model: "gemini-neon",
      effort: "high",
    });

    const fromNodes = resolveThreadPreviousModel({
      thread: makeThread(),
      nodes: [
        makeNode("n1", "antigravity", "gemini-helium"),
        makeNode("n2", "codex", "gpt-6.3-astra"),
      ],
      profiles: PROFILES,
      currentProfileId: "codex",
      currentModel: "gpt-6.3-astra",
    });
    expect(fromNodes).toEqual({
      profileId: "antigravity",
      model: "gemini-helium",
    });
  });

  test("pushRecentModel dedupes by profile and model and caps length", () => {
    let entries = pushRecentModel([], { profileId: "antigravity", model: "a" }, 3);
    entries = pushRecentModel(entries, { profileId: "codex", model: "b" }, 3);
    entries = pushRecentModel(entries, { profileId: "antigravity", model: "c" }, 3);
    entries = pushRecentModel(entries, { profileId: "antigravity", model: "a", effort: "high" }, 3);
    expect(entries.map((entry) => `${entry.profileId}:${entry.model}`)).toEqual([
      "antigravity:a",
      "antigravity:c",
      "codex:b",
    ]);
    expect(entries[0]?.effort).toBe("high");
    entries = pushRecentModel(entries, { profileId: "codex", model: "d" }, 3);
    expect(entries).toHaveLength(3);
    expect(entries[0]?.model).toBe("d");
  });

  test("round-trips every EFFORT_ORDER value including max, ultra, persistent, and xhigh", () => {
    installMockLocalStorage();

    for (const effort of EFFORT_ORDER) {
      saveLastGlobalModel({
        profileId: "openai",
        model: "gpt-5.4",
        effort,
      });
      expect(loadLastGlobalModel()).toEqual({
        profileId: "openai",
        model: "gpt-5.4",
        effort,
      });
    }

    const recent = EFFORT_ORDER.slice(0, 6).map((effort, index) => ({
      profileId: "openai",
      model: `model-${index}`,
      effort,
      usedAt: "2026-12-26T00:00:00.000Z",
    }));
    saveRecentModels(recent);
    expect(loadRecentModels().map((entry) => entry.effort)).toEqual(
      EFFORT_ORDER.slice(0, 6),
    );

    saveRecentModels([
      {
        profileId: "anthropic",
        model: "claude-opus",
        effort: "persistent",
        usedAt: "2026-12-26T00:00:00.000Z",
      },
    ]);
    expect(loadRecentModels()[0]?.effort).toBe("persistent");
  });
});
