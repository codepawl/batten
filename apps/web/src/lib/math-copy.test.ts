import { describe, expect, test } from "bun:test";
import { serializeMathSelectionFragment } from "./math-copy";

interface FakeNode {
  nodeType: number;
  textContent?: string;
  tagName?: string;
  attrs?: Record<string, string>;
  childNodes: FakeNode[];
  getAttribute(name: string): string | null;
}

function makeText(text: string): FakeNode {
  return {
    nodeType: 3,
    textContent: text,
    childNodes: [],
    getAttribute: () => null,
  };
}

function makeElement(
  tagName: string,
  childNodes: FakeNode[],
  attrs: Record<string, string> = {},
): FakeNode {
  return {
    nodeType: 1,
    tagName,
    attrs,
    childNodes,
    getAttribute: (name: string) => attrs[name] ?? null,
  };
}

describe("math-copy serialization", () => {
  test("serializes inline KaTeX math on a single line without broken newlines", () => {
    const fragment = makeElement("DIV", [
      makeElement("P", [
        makeText("nên "),
        makeElement(
          "SPAN",
          [makeText("2\nk")],
          { class: "batten-math", "data-tex": "2^k" },
        ),
        makeText(" "),
        makeElement(
          "SPAN",
          [makeText("≥10\nn−1")],
          { class: "batten-math", "data-tex": "\\ge 10^{n-1}" },
        ),
        makeText(" và xong."),
      ]),
    ]);

    const result = serializeMathSelectionFragment(fragment as unknown as Node);
    expect(result).toBe("nên $2^k$ $\\ge 10^{n-1}$ và xong.");
    expect(result.includes("\n")).toBe(false);
  });

  test("preserves block breaks and wraps display math in double dollar signs", () => {
    const fragment = makeElement("DIV", [
      makeElement("P", [makeText("Bước 1:")]),
      makeElement("DIV", [
        makeElement(
          "SPAN",
          [makeText("x^2 + y^2 = z^2")],
          { class: "batten-math", "data-tex": "x^2 + y^2 = z^2", "data-math-display": "true" },
        ),
      ]),
      makeElement("P", [makeText("Xong.")]),
    ]);

    const result = serializeMathSelectionFragment(fragment as unknown as Node);
    expect(result).toBe("Bước 1:\n$$x^2 + y^2 = z^2$$\nXong.");
  });

  test("handles DocumentFragment roots (nodeType 11) from Range.cloneContents()", () => {
    const fragmentRoot: FakeNode = {
      nodeType: 11,
      childNodes: [
        makeText("nên "),
        makeElement("SPAN", [makeText("2\nk")], { "data-tex": "2^k" }),
        makeText(" xong"),
      ],
      getAttribute: () => null,
    };
    const result = serializeMathSelectionFragment(fragmentRoot as unknown as Node);
    expect(result).toBe("nên $2^k$ xong");
    expect(result.includes("\n")).toBe(false);
  });
});
