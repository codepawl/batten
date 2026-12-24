import { describe, expect, test } from "bun:test";
import {
  createEmptyWorkspaceSession,
  loadTasteSessionsFromStorage,
  saveTasteSessionsToStorage,
  TASTE_SESSION_STORAGE_KEY,
} from "./taste-store";

describe("taste-store session persistence", () => {
  test("persists and restores scoreResult, brief, picks, and mode per workspace", () => {
    const backing = new Map<string, string>();
    const storage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        backing.set(key, value);
      },
      removeItem: (key: string) => {
        backing.delete(key);
      },
    };

    const sessions = {
      general: {
        ...createEmptyWorkspaceSession(),
        scoringMode: "deep" as const,
        picksCount: 5,
        confidence: 0.72,
        scoreTarget: "http://127.0.0.1:4710",
        scoreResult: {
          mode: "deep" as const,
          total: 0.84,
          summary: "Clean hierarchy",
        },
        brief: {
          summary: "Minimal monochrome chrome",
        },
      },
    };

    saveTasteSessionsToStorage(storage, sessions);
    expect(backing.has(TASTE_SESSION_STORAGE_KEY)).toBe(true);

    const restored = loadTasteSessionsFromStorage(storage);
    expect(restored["general"]?.scoringMode).toBe("deep");
    expect(restored["general"]?.picksCount).toBe(5);
    expect(restored["general"]?.confidence).toBe(0.72);
    expect(restored["general"]?.scoreResult?.total).toBe(0.84);
    expect(restored["general"]?.brief?.summary).toBe("Minimal monochrome chrome");
    expect(restored["general"]?.scoreLoading).toBe(false);
  });

  test("ignores corrupted JSON safely", () => {
    const storage = {
      getItem: () => "{not-json",
    };
    expect(loadTasteSessionsFromStorage(storage)).toEqual({});
  });
});
