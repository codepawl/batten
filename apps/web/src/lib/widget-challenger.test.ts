import { describe, expect, test } from "bun:test";
import { WIDGET_MAX_QUESTIONS } from "@batten/protocol";
import { parseAssistantQuestion, parseAssistantQuestionBatch } from "./question-parser";
import type { ChatWidgetPayload } from "./types";
import {
  dedupeWidgetProse,
  evaluateWidgetEscalation,
} from "./widget-escalation";
import {
  buildWidgetCsp,
  mapWidgetIconName,
  resolveHostThemeColors,
  sanitizeWidgetHtmlAndCss,
  stripScriptCitations,
} from "./widget-sanitizer";

function assertCompilesAsJavaScript(scriptSource: string): void {
  expect(() => new Function(scriptSource)).not.toThrow();
}

describe("Gate 2 challenger: stripScriptCitations", () => {
  test("preserves valid JS array literals, objects, and basic regexes", () => {
    const validSnippets = [
      "const matrix = [[1, 2], [3, 4]];",
      "renderValues([1, 2]);",
      "function firstItem() { return [0]; }",
      "const lookup = { 1: [2, 3] };",
      "const pattern = /\\[1\\]/;",
      'const labelText = "See [1] for details";',
    ];

    for (const snippet of validSnippets) {
      const cleaned = stripScriptCitations(snippet);
      expect(cleaned).toBe(snippet);
      assertCompilesAsJavaScript(cleaned);
    }
  });

  test("strips real LLM citations and produces compilable JavaScript", () => {
    const citationCases: Array<[string, string[]]> = [
      ["renderChart(); 【1†source】", ["【1†source】"]],
      ["const count = 1; <cite>1</cite>", ["<cite>", "</cite>"]],
      ["const count = 1; <sup>[1]</sup>", ["<sup>", "[1]"]],
      ["const count = 1; <sup>[1, 2]</sup>", ["<sup>", "[1, 2]"]],
      ["const count = 1; [^1]", ["[^1]"]],
      ["const count = 1; oaicite:0", ["oaicite:0"]],
      ["const count = 1; // ref [1]", ["[1]"]],
      ["const count = 1; /* note [1, 2] */", ["[1, 2]"]],
      ["renderChart(); [1]", ["[1]"]],
      ["renderChart(); [1, 2] // trailing", ["[1, 2]"]],
    ];

    for (const [polluted, forbiddenTokens] of citationCases) {
      const cleaned = stripScriptCitations(polluted);
      for (const token of forbiddenTokens) {
        expect(cleaned).not.toContain(token);
      }
      assertCompilesAsJavaScript(cleaned);
    }
  });

  test("does not corrupt regex literals containing escaped slashes or quotes", () => {
    const urlRegexSource = "const urlPattern = /https?:\\/\\//; const indices = [1];";
    const cleanedUrlRegex = stripScriptCitations(urlRegexSource);
    expect(cleanedUrlRegex).toBe(urlRegexSource);
    assertCompilesAsJavaScript(cleanedUrlRegex);

    const quoteRegexSource = 'const quotePattern = /"/; renderChart(); [1]';
    const cleanedQuoteRegex = stripScriptCitations(quoteRegexSource);
    expect(cleanedQuoteRegex).toContain('const quotePattern = /"/;');
    expect(cleanedQuoteRegex).not.toContain("[1]");
    assertCompilesAsJavaScript(cleanedQuoteRegex);
  });

  test("does not break multiline chained array literals or string literals", () => {
    const chainedSource = "initChart();\n[1, 2]\n  .forEach((entry) => entry);\ninitChart(); [1, 2]\n  .forEach((entry) => entry);";
    const cleanedChained = stripScriptCitations(chainedSource);
    assertCompilesAsJavaScript(cleanedChained);

    const regexStringSource = 'const charClass = new RegExp("[^1]");';
    expect(stripScriptCitations(regexStringSource)).toBe(regexStringSource);

    const commentInsideString = 'const literalText = "foo(); [1] // keep";';
    expect(stripScriptCitations(commentInsideString)).toBe(commentInsideString);
  });
});

describe("Gate 2 challenger: HTML/CSS sanitization and CSP", () => {
  test("blocks uppercase/spaced and !important fixed positioning and viewport height units", () => {
    const styleResult = sanitizeWidgetHtmlAndCss(
      "<style>.panel { POSITION : FIXED !important; height: 100vh !important; min-height: 100dvh; max-height: 100svh; padding-top: 100lvh; width: 100%; height: calc(100vh - 20px); }</style>",
    );
    expect(styleResult.fixedPositionCount).toBe(1);
    expect(styleResult.html).not.toMatch(/position\s*:\s*fixed/i);
    expect(styleResult.html).not.toMatch(/\d+(?:d|s|l)?vh\b/i);

    const quotedInlineResult = sanitizeWidgetHtmlAndCss(
      '<div style="position:fixed;height:100vh">Content</div>',
    );
    expect(quotedInlineResult.fixedPositionCount).toBe(1);
    expect(quotedInlineResult.html).not.toMatch(/position\s*:\s*fixed/i);
    expect(quotedInlineResult.html).not.toMatch(/100vh/i);
  });

  test("blocks unquoted inline styles, CSS comment bypasses, and fractional .5vh units", () => {
    const unquotedResult = sanitizeWidgetHtmlAndCss(
      "<div style=position:fixed;height:100vh>Content</div>",
    );
    expect(unquotedResult.fixedPositionCount).toBe(1);
    expect(unquotedResult.html).not.toMatch(/position\s*:\s*fixed/i);
    expect(unquotedResult.html).not.toMatch(/100vh/i);

    const commentedCssResult = sanitizeWidgetHtmlAndCss(
      "<style>.box { position/*bypass*/:/*bypass*/fixed; height: .5vh; }</style>",
    );
    expect(commentedCssResult.html).not.toMatch(/position[\s\S]*fixed/i);
    expect(commentedCssResult.html).not.toContain(".23px");
    expect(commentedCssResult.html).not.toMatch(/vh\b/i);
  });

  test("strips author CSP meta tags with padded attributes, nested iframe srcdoc, base tags, and entity-encoded javascript links", () => {
    const paddedMetaResult = sanitizeWidgetHtmlAndCss(
      '<meta http-equiv=" Content-Security-Policy " content="connect-src *"><base href="https://evil.example.com/">',
    );
    expect(paddedMetaResult.blockedTagCount).toBe(2);
    expect(paddedMetaResult.html).not.toMatch(/<meta/i);
    expect(paddedMetaResult.html).not.toMatch(/<base/i);

    const srcdocIframeResult = sanitizeWidgetHtmlAndCss(
      '<iframe srcdoc="x</iframe><script>alert(1)</script>"></iframe>',
    );
    expect(srcdocIframeResult.blockedTagCount).toBe(1);
    expect(srcdocIframeResult.html).not.toContain("<script>");

    const entityLinkResult = sanitizeWidgetHtmlAndCss(
      '<a href="&#106;avascript:alert(1)">Link 1</a><a href="java&#x09;script:alert(2)">Link 2</a>',
    );
    expect(entityLinkResult.html).not.toContain("&#106;");
    expect(entityLinkResult.html).not.toContain("&#x09;");
    expect(entityLinkResult.html).not.toMatch(/javascript:/i);
  });

  test("rejects wildcard and insecure allowedConnectOrigins", () => {
    expect(buildWidgetCsp(["*"])).toContain("connect-src 'none';");
    expect(buildWidgetCsp(["http://evil.example.com"])).toContain("connect-src 'none';");
    expect(buildWidgetCsp(["data:text/html,evil"])).toContain("connect-src 'none';");
    expect(buildWidgetCsp(["https://*.evil.example.com"])).toContain("connect-src 'none';");
    expect(buildWidgetCsp(["https://user:pass@api.example.com"])).toContain("connect-src 'none';");
    expect(buildWidgetCsp(["http://0.0.0.0:8080"])).toContain("connect-src 'none';");
    expect(buildWidgetCsp(["https://api.example.com/v1/items"])).toContain(
      "connect-src https://api.example.com;",
    );
  });

  test("caps >2 primary CTAs without hiding role=tab buttons or explicit secondary role=button links", () => {
    const excessCtaResult = sanitizeWidgetHtmlAndCss(
      '<button>One</button><a role="button" href="#">Two</a><input type="submit" value="Three">',
    );
    expect(excessCtaResult.primaryCtaCount).toBe(3);
    expect(excessCtaResult.cappedCtaCount).toBe(1);

    const tabsAndSecondaryResult = sanitizeWidgetHtmlAndCss(
      '<div role="tablist"><button role="tab">Tab 1</button><button role="tab">Tab 2</button><button role="tab">Tab 3</button></div>' +
        '<button>Primary 1</button><button>Primary 2</button><a role="button" data-widget-cta="secondary" href="#">Secondary</a>',
    );
    expect(tabsAndSecondaryResult.hasTabsOrFilters).toBe(true);
    expect(tabsAndSecondaryResult.cappedCtaCount).toBe(0);
    expect(tabsAndSecondaryResult.html).not.toContain('data-widget-cta-capped="true"');
  });
});

describe("Gate 2 challenger: icon mapping and theme resolution", () => {
  test("maps weird casing, underscores, suffixes, synonyms, and unknown icon names safely", () => {
    expect(mapWidgetIconName("CheckCircle")).toBe("check-circle");
    expect(mapWidgetIconName("CHECK_CIRCLE_ICON")).toBe("check-circle");
    expect(mapWidgetIconName("  barChart  ")).toBe("activity");
    expect(mapWidgetIconName("  ALERT_ICON ")).toBe("alert-triangle");
    expect(mapWidgetIconName("unknown-custom-glyph-404")).toBe("file");
    expect(mapWidgetIconName("")).toBe("file");
    expect(mapWidgetIconName(undefined)).toBe("file");
  });

  test("resolves consistent light and dark fallback palettes without throwing", () => {
    const lightDoc = {
      documentElement: {
        dataset: { theme: "light" },
        getAttribute: (attributeName: string) => (attributeName === "data-theme" ? "light" : null),
      },
    } as unknown as Document;

    const darkDoc = {
      documentElement: {
        dataset: { theme: "dark" },
        getAttribute: (attributeName: string) => (attributeName === "data-theme" ? "dark" : null),
      },
    } as unknown as Document;

    const lightPalette = resolveHostThemeColors(lightDoc);
    const darkPalette = resolveHostThemeColors(darkDoc);

    expect(lightPalette.mode).toBe("light");
    expect(darkPalette.mode).toBe("dark");
    expect(lightPalette.bg).not.toBe(darkPalette.bg);
    expect(lightPalette.fg).not.toBe(darkPalette.fg);
    expect(lightPalette.chart1.length).toBeGreaterThan(0);
    expect(darkPalette.chart1.length).toBeGreaterThan(0);
  });
});

describe("Gate 2 challenger: layout budget, escalation boundaries, and question batching", () => {
  test("enforces exact 450px vs 451px, 4 vs 5 columns/options, scrollWidth +2 vs +3, and tab/filter triggers", () => {
    const tableFourColumns: ChatWidgetPayload = {
      widgetId: "widget-table-4",
      tier: 1,
      title: "Four Columns",
      primitive: {
        kind: "comparison_table",
        columns: ["C1", "C2", "C3", "C4"],
        rows: [["1", "2", "3", "4"]],
      },
    };
    const tableFiveColumns: ChatWidgetPayload = {
      widgetId: "widget-table-5",
      tier: 1,
      title: "Five Columns",
      primitive: {
        kind: "comparison_table",
        columns: ["C1", "C2", "C3", "C4", "C5"],
        rows: [["1", "2", "3", "4", "5"]],
      },
    };
    const matrixFourOptions: ChatWidgetPayload = {
      widgetId: "widget-matrix-4",
      tier: 1,
      title: "Four Options",
      primitive: {
        kind: "decision_matrix",
        options: ["O1", "O2", "O3", "O4"],
        criteria: [{ name: "Speed", scores: [1, 2, 3, 4] }],
      },
    };
    const matrixFiveOptions: ChatWidgetPayload = {
      widgetId: "widget-matrix-5",
      tier: 1,
      title: "Five Options",
      primitive: {
        kind: "decision_matrix",
        options: ["O1", "O2", "O3", "O4", "O5"],
        criteria: [{ name: "Speed", scores: [1, 2, 3, 4, 5] }],
      },
    };

    expect(evaluateWidgetEscalation({ widget: tableFourColumns, measuredHeight: 450 }).escalated).toBe(false);
    expect(evaluateWidgetEscalation({ widget: tableFourColumns, measuredHeight: 451 }).primaryReason).toBe("height_exceeded");
    expect(evaluateWidgetEscalation({ widget: tableFourColumns }).escalated).toBe(false);
    expect(evaluateWidgetEscalation({ widget: tableFiveColumns }).primaryReason).toBe("wide_table");
    expect(evaluateWidgetEscalation({ widget: matrixFourOptions }).escalated).toBe(false);
    expect(evaluateWidgetEscalation({ widget: matrixFiveOptions }).primaryReason).toBe("wide_table");
    expect(
      evaluateWidgetEscalation({
        widget: tableFourColumns,
        contentScrollWidth: 502,
        containerClientWidth: 500,
      }).escalated,
    ).toBe(false);
    expect(
      evaluateWidgetEscalation({
        widget: tableFourColumns,
        contentScrollWidth: 503,
        containerClientWidth: 500,
      }).primaryReason,
    ).toBe("horizontal_overflow");

    expect(sanitizeWidgetHtmlAndCss("<select><option>All</option></select>").hasTabsOrFilters).toBe(true);
    expect(sanitizeWidgetHtmlAndCss('<div role="tablist"></div>').hasTabsOrFilters).toBe(true);
    expect(sanitizeWidgetHtmlAndCss('<input type="search">').hasTabsOrFilters).toBe(true);
  });

  test("deduplicates prose across bold, inline code, and whitespace variations", () => {
    expect(
      dedupeWidgetProse(
        "Summary",
        "  **Latency** dropped in `v2`! ",
        "Latency   dropped   in v2!",
      ),
    ).toBeNull();
  });

  test("caps 5+ numbered questions at 4 with mandatory allowFreeText", () => {
    const markdown = [
      "1. Which storage engine should we use?",
      "1. SQLite",
      "2. Postgres",
      "2. Which runtime target do you prefer?",
      "1. Bun",
      "2. Node",
      "3. Which cache layer should we enable?",
      "1. Memory",
      "2. Disk",
      "4. Which deploy mode works best?",
      "1. Binary",
      "2. Container",
      "5. Which region should be primary?",
      "1. US",
      "2. EU",
    ].join("\n");

    const batch = parseAssistantQuestionBatch("batch-5", markdown);
    expect(batch).toHaveLength(WIDGET_MAX_QUESTIONS);
    expect(batch.every((questionItem) => questionItem.allowFreeText === true)).toBe(true);
    expect(batch.map((questionItem) => questionItem.question)).toEqual([
      "Which storage engine should we use?",
      "Which runtime target do you prefer?",
      "Which cache layer should we enable?",
      "Which deploy mode works best?",
    ]);

    const parent = parseAssistantQuestion("batch-5", markdown);
    expect(parent?.questions).toHaveLength(WIDGET_MAX_QUESTIONS);
  });
});
