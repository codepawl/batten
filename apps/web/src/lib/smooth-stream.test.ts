import { describe, expect, test } from "bun:test";
import {
  parseStreamingTailBlock,
  splitStableMarkdownBlocks,
  stepAdaptiveReveal,
} from "./smooth-stream";

describe("smooth-stream helpers", () => {
  test("splits completed markdown blocks while keeping open fenced code intact", () => {
    const openFence = "Intro paragraph\n\n```ts\nconst first = 1;\n\nconst second = 2;";
    const splitOpen = splitStableMarkdownBlocks(openFence);
    expect(splitOpen.stableBlocks).toEqual(["Intro paragraph"]);
    expect(splitOpen.tail).toBe("```ts\nconst first = 1;\n\nconst second = 2;");

    const closedFence = `${openFence}\n\`\`\`\n\n`;
    const splitClosed = splitStableMarkdownBlocks(closedFence);
    expect(splitClosed.stableBlocks).toEqual([
      "Intro paragraph",
      "```ts\nconst first = 1;\n\nconst second = 2;\n```",
    ]);
    expect(splitClosed.tail).toBe("");

    const singleParagraph = "Streaming single sentence right now";
    expect(splitStableMarkdownBlocks(singleParagraph)).toEqual({
      stableBlocks: [],
      tail: singleParagraph,
    });
  });

  test("stepAdaptiveReveal glides on small bursts, catches up on large bursts, and keeps surrogate pairs intact", () => {
    const slowText = "Hello";
    expect(stepAdaptiveReveal(2, slowText, 16)).toBe(3);

    const fastText = "x".repeat(200);
    let length = 0;
    let frames = 0;
    while (length < fastText.length && frames < 20) {
      length = stepAdaptiveReveal(length, fastText, 16);
      frames += 1;
    }
    expect(length).toBe(fastText.length);
    expect(frames).toBeLessThanOrEqual(16);

    expect(stepAdaptiveReveal(10, fastText, 16, true)).toBe(fastText.length);
    expect(stepAdaptiveReveal(50, "short", 16)).toBe(5);

    const emojiText = "A🚀BC";
    const stepped = stepAdaptiveReveal(1, emojiText, 16);
    expect(stepped).toBe(3);
    expect(emojiText.slice(0, stepped)).toBe("A🚀");
  });

  test("parseStreamingTailBlock identifies code fences, headings, and prose", () => {
    expect(parseStreamingTailBlock("```python\nprint(1)")).toEqual({
      kind: "code",
      fenceLang: "python",
      body: "print(1)",
    });
    expect(parseStreamingTailBlock("## Progress update")).toEqual({
      kind: "heading",
      headingLevel: 2,
      body: "Progress update",
    });
    expect(parseStreamingTailBlock("Plain streaming prose")).toEqual({
      kind: "prose",
      body: "Plain streaming prose",
    });
  });
});
