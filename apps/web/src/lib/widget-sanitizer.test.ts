import { describe, expect, test } from "bun:test";
import {
  buildWidgetCsp,
  mapWidgetIconName,
  resolveHostThemeColors,
  sanitizeWidgetHtmlAndCss,
  stripScriptCitations,
} from "./widget-sanitizer";

describe("widget-sanitizer", () => {
  test("maps canonical, formatted, synonym, and unknown icon names cleanly", () => {
    expect(mapWidgetIconName("check-circle")).toBe("check-circle");
    expect(mapWidgetIconName("CheckCircleIcon")).toBe("check-circle");
    expect(mapWidgetIconName("warning")).toBe("alert-triangle");
    expect(mapWidgetIconName("bar_chart")).toBe("activity");
    expect(mapWidgetIconName("gear")).toBe("settings");
    expect(mapWidgetIconName("sparkles")).toBe("sparkle");
    expect(mapWidgetIconName("unknown-custom-widget-glyph")).toBe("file");
    expect(mapWidgetIconName("")).toBe("file");
    expect(mapWidgetIconName(null)).toBe("file");
  });

  test("strips LLM script citations without corrupting valid JavaScript array literals", () => {
    const validScript = [
      "const values = [1, 2, 3];",
      "const matrix = [[0], [1]];",
      "function getList() { return [1]; }",
      "const mapping = { a: [1] };",
      "const item = values[0];",
      "const url = 'https://example.com/path';",
      "const mapped = [1, 2].map((entry) => entry * 2);",
    ].join("\n");

    expect(stripScriptCitations(validScript)).toBe(validScript);

    const pollutedScript = [
      "const values = [1, 2, 3]; 【turn0search1】",
      "renderChart(); [1, 2]",
      "// Source benchmark [1, 2] and 【ref】",
      "/* Footnote [3] <cite>paper</cite> */",
      "const note = 'ok'; [^1, 2] oaicite:0 [citation needed]",
      "const badge = 'ok'; <sup>[4]</sup>",
      "const literalArray = 'foo(); [1] // keep';",
      "finish(); [5]",
    ].join("\n");

    const cleaned = stripScriptCitations(pollutedScript);
    expect(cleaned).toContain("const values = [1, 2, 3];");
    expect(cleaned).toContain("renderChart();");
    expect(cleaned).not.toContain("renderChart(); [1, 2]");
    expect(cleaned).not.toContain("【turn0search1】");
    expect(cleaned).not.toContain("【ref】");
    expect(cleaned).not.toContain("[1, 2]");
    expect(cleaned).not.toContain("[3]");
    expect(cleaned).not.toContain("[^1, 2]");
    expect(cleaned).not.toContain("oaicite:0");
    expect(cleaned).not.toContain("[citation needed]");
    expect(cleaned).not.toContain("<cite>");
    expect(cleaned).toContain("const literalArray = 'foo(); [1] // keep';");
    expect(cleaned).not.toContain("<sup>");
  });

  test("builds strict widget CSP defaulting to connect-src 'none' and intersecting allowlists", () => {
    const defaultCsp = buildWidgetCsp();
    expect(defaultCsp).toContain("default-src 'none';");
    expect(defaultCsp).toContain("connect-src 'none';");
    expect(defaultCsp).toContain("form-action 'none';");
    expect(defaultCsp).toContain("frame-ancestors 'none';");
    expect(defaultCsp).toContain("base-uri 'none';");

    const filteredCsp = buildWidgetCsp([
      "https://api.example.com/v1/data",
      "http://127.0.0.1:4312/health",
      "http://remote-insecure.example.com",
      "https://*.wildcard.example.com",
      "data:text/plain",
      "ws://socket.example.com",
    ]);
    expect(filteredCsp).toContain("connect-src https://api.example.com http://127.0.0.1:4312;");

    const intersectedCsp = buildWidgetCsp(
      ["https://api.example.com", "https://other.example.com"],
      { connectDomains: ["https://api.example.com"] },
    );
    expect(intersectedCsp).toContain("connect-src https://api.example.com;");

    const emptyIntersectionCsp = buildWidgetCsp(
      ["https://api.example.com"],
      { connectDomains: ["https://different.example.com"] },
    );
    expect(emptyIntersectionCsp).toContain("connect-src 'none';");
  });

  test("sanitizes dangerous tags, CSS fixed/vh units, excess CTAs, icons, and tabs", () => {
    const rawHtml = `
      <meta http-equiv="Content-Security-Policy" content="default-src *">
      <base href="https://evil.example.com/">
      <iframe src="https://evil.example.com/"></iframe>
      <object data="x"></object>
      <embed src="y">
      <style>
        .panel { position: fixed; min-height: 100vh; max-height: 50vh; }
        .overlay { height: 100dvh; width: 100%; top: 10vh; }
      </style>
      <div style="position: fixed; height: 100vh;" data-icon="bar_chart">
        <batten-icon name="warning"></batten-icon>
        <a href="javascript:alert(1)" role="button">First CTA</a>
        <button type="button">Second CTA</button>
        <button type="submit">Third Capped CTA</button>
        <input type="button" value="Fourth Capped CTA">
        <div role="tablist"><button role="tab">Tab 1</button></div>
      </div>
      <script>
        const rows = [1, 2, 3];
        render(); [1]
      </script>
    `;

    const result = sanitizeWidgetHtmlAndCss(rawHtml);
    expect(result.blockedTagCount).toBe(5);
    expect(result.html).not.toContain("<meta");
    expect(result.html).not.toContain("<base");
    expect(result.html).not.toContain("<iframe");
    expect(result.html).not.toContain("<object");
    expect(result.html).not.toContain("<embed");
    expect(result.html).not.toContain("javascript:");
    expect(result.html).not.toMatch(/position\s*:\s*fixed/i);
    expect(result.html).not.toMatch(/\d+(?:\.\d+)?(?:d|s|l)?vh/i);
    expect(result.html).toContain("position: relative");
    expect(result.html).toContain("min-height: auto");
    expect(result.html).toContain("max-height: 225px");
    expect(result.html).toContain("height: auto");
    expect(result.html).toContain("top: 45px");
    expect(result.html).toContain('data-icon="activity"');
    expect(result.html).toContain('name="alert-triangle"');
    expect(result.hasTabsOrFilters).toBe(true);
    expect(result.primaryCtaCount).toBe(4);
    expect(result.cappedCtaCount).toBe(2);
    expect(result.html).toContain('data-widget-cta-capped="true"');
    expect(result.html).not.toMatch(/role="tab"[^>]*data-widget-cta-capped/);
    expect(result.html).toContain("const rows = [1, 2, 3];");
    expect(result.html).not.toContain("render(); [1]");
    expect(result.csp).toContain("connect-src 'none';");
  });

  test("resolves host theme colors across light and dark switches with Canvas2D probe", () => {
    const createMockDocument = (mode: "light" | "dark"): Document => {
      const palette =
        mode === "dark"
          ? {
              "--bg": "#111114",
              "--surface": "#18181c",
              "--fg": "#ffffff",
              "--chart-1": "#fc9132",
            }
          : {
              "--bg": "#ffffff",
              "--surface": "#ffffff",
              "--fg": "#0d0d0d",
              "--chart-1": "#fc9132",
            };

      const mockContext = {
        fillStyle: "#000000",
      };

      const mockElement = {
        width: 0,
        height: 0,
        getContext: (kind: string) => (kind === "2d" ? mockContext : null),
      };

      return {
        documentElement: {
          dataset: { theme: mode },
          getAttribute: (name: string) => (name === "data-theme" ? mode : null),
        },
        defaultView: {
          getComputedStyle: () => ({
            getPropertyValue: (propertyName: string) =>
              palette[propertyName as keyof typeof palette] ?? "",
          }),
        },
        createElement: (tagName: string) =>
          tagName === "canvas" ? mockElement : null,
      } as unknown as Document;
    };

    const lightColors = resolveHostThemeColors(createMockDocument("light"));
    expect(lightColors.mode).toBe("light");
    expect(lightColors.bg).toBe("#ffffff");
    expect(lightColors.fg).toBe("#0d0d0d");
    expect(lightColors.chart1).toBe("#fc9132");

    const darkColors = resolveHostThemeColors(createMockDocument("dark"));
    expect(darkColors.mode).toBe("dark");
    expect(darkColors.bg).toBe("#111114");
    expect(darkColors.surface).toBe("#18181c");
    expect(darkColors.fg).toBe("#ffffff");
  });
});
