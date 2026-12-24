import { describe, expect, test } from "bun:test";
import { preprocessMarkdownMath } from "./markdown-math";

describe("markdown-math", () => {
  test("renders inline and display LaTeX expressions from real Vietnamese math text", () => {
    const sample = [
      "Cho số nguyên dương $n$, tồn tại $k$ sao cho $2^k$ có $n$ chữ số cuối thuộc $\\{1, 2\\}$.",
      "Xét $\\bmod 10^n$ và $a_n = 2^n q$ với \\(\\frac{a}{b}\\).",
      "",
      "$$b_1 = 1 \\cdot 10^n + a_n = 2^n(5^n + q)$$",
      "",
      "\\[\\sqrt{n^2 + 1}\\]",
    ].join("\n");

    const { markdown, restore } = preprocessMarkdownMath(sample);
    expect(markdown).not.toContain("$2^k$");
    expect(markdown).not.toContain("$$b_1");
    expect(markdown).not.toContain("\\sqrt{n^2 + 1}");

    const html = restore(markdown);
    expect(html).toContain('class="katex"');
    expect(html).toContain("katex-display");
    expect(html).toContain("batten-math-display");
    expect(html).toContain('data-tex="2^k"');
    expect(html).toContain('data-tex="b_1 = 1 \\cdot 10^n + a_n = 2^n(5^n + q)"');
    expect(html).toContain('data-math-display="true"');
  });

  test("unwraps standalone display math paragraphs cleanly", () => {
    const { markdown, restore } = preprocessMarkdownMath("$$x^2 + y^2 = z^2$$");
    const html = restore(`<p>${markdown}</p>`);
    expect(html).toContain('<div class="batten-math-display">');
    expect(html).not.toContain("<p><div");
  });

  test("protects currency values, escaped dollars, and code spans/blocks", () => {
    const sample = [
      "Giá gói này là $50 hoặc $100 đến $200, còn escaped là \\$100.",
      "Inline code `$n$` và `$$x^2$$` phải giữ nguyên.",
      "```ts",
      "const price = `$HOME and $2^k$`;",
      "```",
    ].join("\n");

    const { markdown, restore } = preprocessMarkdownMath(sample);
    const html = restore(markdown);
    expect(html).not.toContain('class="katex"');
    expect(html).toContain("$50");
    expect(html).toContain("$100 đến $200");
    expect(html).toContain("`$n$`");
    expect(html).toContain("`$$x^2$$`");
  });

  test("handles malformed LaTeX gracefully without throwing", () => {
    const { markdown, restore } = preprocessMarkdownMath("Broken $\\frac{1}{$ ok");
    const html = restore(markdown);
    expect(html).toContain("katex");
  });
});
