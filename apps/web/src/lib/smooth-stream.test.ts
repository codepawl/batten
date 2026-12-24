import { describe, expect, test } from "bun:test";
import {
  createSmoothStreamPacer,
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

    const openMath = "Intro\n\n$$\na = 1\n\nb = 2";
    const splitOpenMath = splitStableMarkdownBlocks(openMath);
    expect(splitOpenMath.stableBlocks).toEqual(["Intro"]);
    expect(splitOpenMath.tail).toBe("$$\na = 1\n\nb = 2");

    const closedMath = `${openMath}\n$$\n\nAfter`;
    const splitClosedMath = splitStableMarkdownBlocks(closedMath);
    expect(splitClosedMath.stableBlocks).toEqual(["Intro", "$$\na = 1\n\nb = 2\n$$"]);
    expect(splitClosedMath.tail).toBe("After");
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

describe("createSmoothStreamPacer", () => {
  test("drains slow bursty local streams smoothly without large surge jumps", () => {
    const pacer = createSmoothStreamPacer();
    let displayed = 0;
    let target = "";
    const steps: number[] = [];

    for (let frameMs = 0; frameMs <= 960; frameMs += 16) {
      if (frameMs % 120 === 0) {
        target += "hello world ";
      }
      const next = pacer.step(displayed, target, frameMs);
      steps.push(next - displayed);
      displayed = next;
    }

    const maxStep = Math.max(...steps);
    expect(maxStep).toBeLessThanOrEqual(4);
    expect(displayed).toBeGreaterThan(target.length - 16);
  });

  test("ramps up smoothly on fast cloud streams and keeps lag bounded", () => {
    const pacer = createSmoothStreamPacer();
    let displayed = 0;
    let target = "";
    let maxLag = 0;

    for (let frameMs = 0; frameMs <= 600; frameMs += 16) {
      if (frameMs % 25 < 16) {
        target += "The quick brown fox jumps over! ";
      }
      const next = pacer.step(displayed, target, frameMs);
      displayed = next;
      maxLag = Math.max(maxLag, target.length - displayed);
    }

    // At ~1280 chars/sec arrival, bounded ~140-160ms lag stays well under ~280 chars.
    expect(maxLag).toBeLessThan(280);

    // Drain after final chunk arrives.
    for (let frameMs = 616; frameMs <= 1200; frameMs += 16) {
      displayed = pacer.step(displayed, target, frameMs);
    }
    expect(displayed).toBe(target.length);
  });

  test("preserves UTF-16 surrogate pairs, supports snap, and resets cleanly", () => {
    const pacer = createSmoothStreamPacer();
    const emojiText = "A🚀B";
    let displayed = 0;
    for (let frameMs = 0; frameMs <= 400; frameMs += 16) {
      const next = pacer.step(displayed, emojiText, frameMs);
      if (next > 0 && next < emojiText.length) {
        const prevUnit = emojiText.charCodeAt(next - 1);
        expect(prevUnit >= 0xd800 && prevUnit <= 0xdbff).toBe(false);
      }
      displayed = next;
    }
    expect(displayed).toBe(emojiText.length);

    expect(pacer.step(0, "snap me now", 500, true)).toBe("snap me now".length);
    pacer.reset();
    expect(pacer.step(0, "after reset", 1000)).toBeLessThan("after reset".length);
  });
});
