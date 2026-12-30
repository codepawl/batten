import { describe, expect, test } from "bun:test";
import { createThinkTagStreamSplitter } from "./think-tag-splitter";

describe("createThinkTagStreamSplitter", () => {
  test("splits <think> and <thought> tags cleanly across chunk boundaries", () => {
    let text = "";
    let reasoning = "";
    const splitter = createThinkTagStreamSplitter(
      (chunk) => {
        text += chunk;
      },
      (chunk) => {
        reasoning += chunk;
      },
    );

    const chunks = [
      "Hello ",
      "<th",
      "ink>internal plan ",
      "step 1</thi",
      "nk>\n\n",
      "Real reply. ",
      "<THOUGHT>double check</thought>\nDone.",
    ];
    for (const chunk of chunks) {
      splitter.push(chunk);
    }
    splitter.flush();

    expect(reasoning).toBe("internal plan step 1double check");
    expect(text).toBe("Hello Real reply. Done.");
  });

  test("preserves normal angle brackets and flushes unclosed reasoning tag", () => {
    let text = "";
    let reasoning = "";
    const splitter = createThinkTagStreamSplitter(
      (chunk) => {
        text += chunk;
      },
      (chunk) => {
        reasoning += chunk;
      },
    );

    splitter.push("a < b and <div");
    splitter.push(">ok</div> <think>trailing thought");
    splitter.flush();

    expect(text).toBe("a < b and <div>ok</div> ");
    expect(reasoning).toBe("trailing thought");
  });
});
