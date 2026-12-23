import { describe, expect, test } from "bun:test";
import { MarkdownRenderCache } from "./markdown-cache";

describe("MarkdownRenderCache", () => {
  test("returns cached entries and evicts oldest on capacity overflow", () => {
    const cache = new MarkdownRenderCache(2);
    cache.set("a", "<p>A</p>");
    cache.set("b", "<p>B</p>");
    expect(cache.get("a")).toBe("<p>A</p>");
    cache.set("c", "<p>C</p>");
    expect(cache.get("b")).toBeNull();
    expect(cache.get("a")).toBe("<p>A</p>");
    expect(cache.get("c")).toBe("<p>C</p>");
    expect(cache.size).toBe(2);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get("a")).toBeNull();
  });

  test("refreshes entry value on overwrite without exceeding capacity", () => {
    const cache = new MarkdownRenderCache(2);
    cache.set("x", "<p>1</p>");
    cache.set("x", "<p>2</p>");
    expect(cache.size).toBe(1);
    expect(cache.get("x")).toBe("<p>2</p>");
  });
});
