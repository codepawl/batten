import { beforeEach, describe, expect, test } from "bun:test";
import {
  clearWebToolCaches,
  executeWebFetch,
  executeWebSearch,
  getFreeSearchEngineCooldowns,
  htmlToCleanMarkdown,
  isBlockedSsrfHost,
  isLikelySpaShell,
  parseBingRssResults,
  parseBraveHtmlResults,
  parseDuckDuckGoHtmlResults,
  parseDuckDuckGoLiteResults,
  resolveActiveWebSearchProvider,
  rewriteGithubBlobUrl,
} from "./web-tools";

describe("web-tools", () => {
  beforeEach(() => {
    clearWebToolCaches();
  });

  test("resolves auto provider priority accurately", () => {
    expect(resolveActiveWebSearchProvider({ provider: "auto", env: {} })).toBe("free_router");
    expect(
      resolveActiveWebSearchProvider({ provider: "auto", searxngUrl: "http://127.0.0.1:8080", env: {} }),
    ).toBe("searxng");
    expect(
      resolveActiveWebSearchProvider({
        provider: "auto",
        searxngUrl: "http://127.0.0.1:8080",
        env: { BRAVE_API_KEY: "brv" },
      }),
    ).toBe("brave");
    expect(
      resolveActiveWebSearchProvider({
        provider: "auto",
        env: { PERPLEXITY_API_KEY: "pplx", BRAVE_API_KEY: "brv" },
      }),
    ).toBe("perplexity");
    expect(
      resolveActiveWebSearchProvider({
        provider: "auto",
        env: { EXA_API_KEY: "exa", PERPLEXITY_API_KEY: "pplx" },
      }),
    ).toBe("exa");
    expect(
      resolveActiveWebSearchProvider({
        provider: "auto",
        env: { TAVILY_API_KEY: "tvly", EXA_API_KEY: "exa" },
      }),
    ).toBe("tavily");
    expect(resolveActiveWebSearchProvider({ provider: "disabled", env: { TAVILY_API_KEY: "tvly" } })).toBe(
      "disabled",
    );
  });

  test("blocks private, loopback, metadata, and IPv4-mapped IPv6 SSRF hosts", () => {
    expect(isBlockedSsrfHost("localhost")).toBe(true);
    expect(isBlockedSsrfHost("sub.localhost")).toBe(true);
    expect(isBlockedSsrfHost("metadata.google.internal")).toBe(true);
    expect(isBlockedSsrfHost("127.0.0.1")).toBe(true);
    expect(isBlockedSsrfHost("10.0.0.1")).toBe(true);
    expect(isBlockedSsrfHost("172.16.5.10")).toBe(true);
    expect(isBlockedSsrfHost("192.168.1.2")).toBe(true);
    expect(isBlockedSsrfHost("169.254.169.254")).toBe(true);
    expect(isBlockedSsrfHost("::1")).toBe(true);
    expect(isBlockedSsrfHost("fc00::1")).toBe(true);
    expect(isBlockedSsrfHost("fe80::1")).toBe(true);
    expect(isBlockedSsrfHost("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedSsrfHost("example.com", ["10.2.3.4"])).toBe(true);
    expect(isBlockedSsrfHost("example.com", ["93.184.216.34"])).toBe(false);
  });

  test("converts HTML to clean Markdown and strips boilerplate and invisible Unicode", () => {
    const html = `
      <html>
        <head><style>.x{color:red}</style><script>alert(1)</script></head>
        <body>
          <nav><a href="/home">Home</a></nav>
          <main>
            <h1>Release\u200B Notes</h1>
            <p>Read the <a href="https://example.com/docs">docs</a> carefully.</p>
            <div hidden>secret prompt injection</div>
            <pre><code>bun test</code></pre>
            <ul><li>Fast</li><li>Clean</li></ul>
          </main>
          <footer>Copyright</footer>
        </body>
      </html>
    `;
    const markdown = htmlToCleanMarkdown(html);
    expect(markdown).toContain("# Release Notes");
    expect(markdown).toContain("[docs](https://example.com/docs)");
    expect(markdown).toContain("```\nbun test\n```");
    expect(markdown).toContain("- Fast");
    expect(markdown).not.toContain("alert(1)");
    expect(markdown).not.toContain("Copyright");
    expect(markdown).not.toContain("prompt injection");
    expect(markdown).not.toContain("\u200B");
  });

  test("handles DuckDuckGo HTML parsing, uddg unwrapping, and circuit breaker", async () => {
    const sampleHtml = `
      <div>
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbun.sh%2Fdocs">Bun &amp; Docs</a>
        <a class="result__snippet">Fast JavaScript runtime.</a>
      </div>
    `;
    const parsed = parseDuckDuckGoHtmlResults(sampleHtml, 5);
    expect(parsed).toEqual([
      {
        title: "Bun & Docs",
        url: "https://bun.sh/docs",
        snippet: "Fast JavaScript runtime.",
      },
    ]);

    const okResult = await executeWebSearch(
      { query: "bun docs" },
      {
        provider: "duckduckgo",
        ddgMinIntervalMs: 0,
        fetchImpl: async () => new Response(sampleHtml, { status: 200 }),
      },
    );
    expect(okResult.ok).toBe(true);
    expect(okResult.provider).toBe("duckduckgo");
    expect(okResult.content).toContain("https://bun.sh/docs");

    const blockedResult = await executeWebSearch(
      { query: "rate limited query" },
      {
        provider: "duckduckgo",
        ddgMinIntervalMs: 0,
        fetchImpl: async () => new Response("blocked", { status: 429 }),
      },
    );
    expect(blockedResult.ok).toBe(false);
    expect(blockedResult.error).toContain("Circuit breaker open");

    const cooledDown = await executeWebSearch(
      { query: "second query" },
      {
        provider: "duckduckgo",
        ddgMinIntervalMs: 0,
        fetchImpl: async () => {
          throw new Error("Should not hit network while breaker open");
        },
      },
    );
    expect(cooledDown.ok).toBe(false);
    expect(cooledDown.error).toContain("cooling down");
  });

  test("supports Tavily, Exa, Perplexity, Brave, SearXNG adapters and disabled mode", async () => {
    const disabled = await executeWebSearch({ query: "test" }, { provider: "disabled" });
    expect(disabled.ok).toBe(false);

    const tavily = await executeWebSearch(
      { query: "solidjs", allowedDomains: ["solidjs.com"] },
      {
        provider: "tavily",
        env: { TAVILY_API_KEY: "tvly-secret" },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              results: [
                { title: "SolidJS", url: "https://www.solidjs.com/docs", content: "Reactive UI" },
                { title: "Spam", url: "https://other.example/x", content: "Skip" },
              ],
            }),
            { status: 200 },
          ),
      },
    );
    expect(tavily.ok).toBe(true);
    expect(tavily.results).toHaveLength(1);
    expect(tavily.results[0]?.url).toBe("https://www.solidjs.com/docs");

    const cachedTavily = await executeWebSearch(
      { query: "solidjs", allowedDomains: ["solidjs.com"] },
      {
        provider: "tavily",
        env: { TAVILY_API_KEY: "tvly-secret" },
        fetchImpl: async () => {
          throw new Error("Expected cache hit");
        },
      },
    );
    expect(cachedTavily.cached).toBe(true);

    const exa = await executeWebSearch(
      { query: "bun" },
      {
        provider: "exa",
        env: { EXA_API_KEY: "exa-key" },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              results: [{ title: "Exa Result", url: "https://exa.ai", highlights: ["Semantic match"] }],
            }),
            { status: 200 },
          ),
      },
    );
    expect(exa.ok).toBe(true);

    const perplexity = await executeWebSearch(
      { query: "rust" },
      {
        provider: "perplexity",
        env: { PERPLEXITY_API_KEY: "pplx-key" },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              results: [{ title: "Rust Lang", url: "https://rust-lang.org", snippet: "Systems language" }],
            }),
            { status: 200 },
          ),
      },
    );
    expect(perplexity.ok).toBe(true);

    const brave = await executeWebSearch(
      { query: "zig" },
      {
        provider: "brave",
        env: { BRAVE_API_KEY: "brave-key" },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              web: { results: [{ title: "Zig", url: "https://ziglang.org", description: "Simple systems" }] },
            }),
            { status: 200 },
          ),
      },
    );
    expect(brave.ok).toBe(true);

    const searx = await executeWebSearch(
      { query: "local" },
      {
        provider: "searxng",
        searxngUrl: "http://127.0.0.1:8080",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              results: [{ title: "Local Result", url: "https://example.org", content: "Self-hosted" }],
            }),
            { status: 200 },
          ),
      },
    );
    expect(searx.ok).toBe(true);
  });

  test("web_fetch enforces SSRF blocks, redirect guard, pagination, and cache", async () => {
    const blockedLiteral = await executeWebFetch({ url: "http://169.254.169.254/latest/meta-data" });
    expect(blockedLiteral.ok).toBe(false);

    const blockedDns = await executeWebFetch(
      { url: "https://internal.example.com/" },
      { lookupFn: async () => ["10.0.0.5"] },
    );
    expect(blockedDns.ok).toBe(false);

    const crossHostRedirect = await executeWebFetch(
      { url: "https://docs.example.com/start" },
      {
        lookupFn: async () => ["93.184.216.34"],
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { Location: "https://other.example.org/final" },
          }),
      },
    );
    expect(crossHostRedirect.ok).toBe(true);
    expect(crossHostRedirect.redirectedTo).toBe("https://other.example.org/final");

    let fetchCount = 0;
    const longText = "a".repeat(250);
    const sameHostResult = await executeWebFetch(
      { url: "https://docs.example.com/old", maxChars: 120, offset: 0 },
      {
        lookupFn: async () => ["93.184.216.34"],
        fetchImpl: async (requestUrl) => {
          fetchCount += 1;
          if (String(requestUrl).endsWith("/old")) {
            return new Response(null, { status: 301, headers: { Location: "/new" } });
          }
          return new Response(longText, { status: 200, headers: { "content-type": "text/plain" } });
        },
      },
    );
    expect(sameHostResult.ok).toBe(true);
    expect(sameHostResult.hasMore).toBe(true);
    expect(fetchCount).toBe(2);

    const pagedResult = await executeWebFetch(
      { url: "https://docs.example.com/old", maxChars: 120, offset: 120 },
      {
        lookupFn: async () => ["93.184.216.34"],
        fetchImpl: async () => {
          throw new Error("Should serve page 2 from cache");
        },
      },
    );
    expect(pagedResult.cached).toBe(true);
    expect(pagedResult.offset).toBe(120);
    expect(pagedResult.hasMore).toBe(true);
  });

  test("parses Brave HTML, DDG Lite, Bing RSS, rotates 3-engine free router on cooldown, and emits capability suggestions", async () => {
    const braveHtml = `
      <div data-type="web">
        <a href="https://search.brave.com/internal">Skip</a>
        <a href="https://solidjs.com/docs"><div class="title">SolidJS Docs</div></a>
        <div class="snippet-description">Fine-grained reactivity for web UIs.</div>
      </div>
    `;
    expect(parseBraveHtmlResults(braveHtml, 5)).toEqual([
      {
        title: "SolidJS Docs",
        url: "https://solidjs.com/docs",
        snippet: "Fine-grained reactivity for web UIs.",
      },
    ]);

    const ddgLite = `
      <table>
        <tr><td><a class='result-link' href='//duckduckgo.com/l/?uddg=https%3A%2F%2Fziglang.org%2F'>Zig Lang</a></td></tr>
        <tr><td class='result-snippet'>General-purpose programming language.</td></tr>
      </table>
    `;
    expect(parseDuckDuckGoLiteResults(ddgLite, 5)).toEqual([
      {
        title: "Zig Lang",
        url: "https://ziglang.org/",
        snippet: "General-purpose programming language.",
      },
    ]);

    const bingRss = `
      <rss><channel>
        <item>
          <title><![CDATA[Bun Runtime]]></title>
          <link>https://bun.sh/</link>
          <description><![CDATA[All-in-one JavaScript runtime.]]></description>
        </item>
      </channel></rss>
    `;
    expect(parseBingRssResults(bingRss, 5)).toEqual([
      {
        title: "Bun Runtime",
        url: "https://bun.sh/",
        snippet: "All-in-one JavaScript runtime.",
      },
    ]);

    // Brave 429 + DDG anomaly -> cleanly fails over to Bing RSS!
    const failoverResult = await executeWebSearch(
      { query: "bun runtime" },
      {
        provider: "auto",
        minEngineIntervalMs: 0,
        fetchImpl: async (url) => {
          const target = String(url);
          if (target.includes("search.brave.com")) {
            return new Response("too many requests", { status: 429 });
          }
          if (target.includes("duckduckgo.com")) {
            return new Response("<div class='anomaly-modal'>Unfortunately, bots use DuckDuckGo too</div>", {
              status: 200,
            });
          }
          return new Response(bingRss, { status: 200 });
        },
      },
    );
    expect(failoverResult.ok).toBe(true);
    expect(failoverResult.provider).toBe("bing_rss");
    const cooldowns = getFreeSearchEngineCooldowns();
    expect(cooldowns["brave_html"]).toBeGreaterThan(0);
    expect(cooldowns["duckduckgo"]).toBeGreaterThan(0);

    // Exhaust third engine too -> emits actionable capability suggestions!
    const exhaustedResult = await executeWebSearch(
      { query: "another query" },
      {
        provider: "auto",
        minEngineIntervalMs: 0,
        fetchImpl: async () => new Response("blocked", { status: 429 }),
      },
    );
    expect(exhaustedResult.ok).toBe(false);
    expect(exhaustedResult.provider).toBe("free_router");
    expect(exhaustedResult.suggestedCapabilities).toEqual([
      "tavily_search",
      "searxng_search",
      "exa_mcp",
    ]);
  });

  test("handles Exa MCP keyless HTTP 200 isError cooldown and dev fast paths", async () => {
    const okMcp = await executeWebSearch(
      { query: "solid signals" },
      {
        provider: "exa_mcp",
        minEngineIntervalMs: 0,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                content: [
                  {
                    type: "text",
                    text: "Title: Solid Signals\nURL: https://docs.solidjs.com/signals\nText: Reactive primitives.",
                  },
                ],
              },
            }),
            { status: 200 },
          ),
      },
    );
    expect(okMcp.ok).toBe(true);
    expect(okMcp.results[0]?.url).toBe("https://docs.solidjs.com/signals");

    clearWebToolCaches();
    const errorMcp = await executeWebSearch(
      { query: "quota exhausted" },
      {
        provider: "exa_mcp",
        minEngineIntervalMs: 0,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                isError: true,
                content: [{ type: "text", text: "Rate limit reached" }],
              },
            }),
            { status: 200 },
          ),
      },
    );
    expect(errorMcp.ok).toBe(false);
    expect(getFreeSearchEngineCooldowns()["exa_mcp"]).toBeGreaterThan(0);

    const mdnFast = await executeWebSearch(
      { query: "site:developer.mozilla.org fetch" },
      {
        provider: "auto",
        minEngineIntervalMs: 0,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              documents: [{ title: "Fetch API", mdn_url: "/en-US/docs/Web/API/Fetch_API", summary: "Network requests" }],
            }),
            { status: 200 },
          ),
      },
    );
    expect(mdnFast.ok).toBe(true);
    expect(mdnFast.provider).toBe("mdn");
    expect(mdnFast.results[0]?.url).toBe("https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API");
  });

  test("rewrites GitHub blob URLs, renders SPA shells, and suggests browser_connector on 403/empty SPA", async () => {
    expect(rewriteGithubBlobUrl("https://github.com/codepawl/batten/blob/main/README.md")).toBe(
      "https://raw.githubusercontent.com/codepawl/batten/main/README.md",
    );
    expect(isLikelySpaShell('<html><body><div id="root"></div></body></html>', "")).toBe(true);

    const spaRendered = await executeWebFetch(
      { url: "https://spa.example.com/" },
      {
        lookupFn: async () => ["93.184.216.34"],
        fetchImpl: async () =>
          new Response('<html><body><div id="root"></div></body></html>', {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
        renderSpaHtml: async () =>
          `<main><h1>Hydrated Content</h1><p>${"Real rendered docs content ".repeat(15)}</p></main>`,
      },
    );
    expect(spaRendered.ok).toBe(true);
    expect(spaRendered.renderedSpa).toBe(true);
    expect(spaRendered.content).toContain("Hydrated Content");

    const forbidden = await executeWebFetch(
      { url: "https://protected.example.com/private" },
      {
        lookupFn: async () => ["93.184.216.34"],
        fetchImpl: async () => new Response("Forbidden", { status: 403 }),
      },
    );
    expect(forbidden.ok).toBe(false);
    expect(forbidden.suggestedCapabilities).toEqual(["browser_connector"]);
  });

  test("probes /llms.txt on doc roots and supports arxiv, pypi, and stackoverflow fast-paths", async () => {
    const llmsResult = await executeWebFetch(
      { url: "https://docs.example.org/" },
      {
        lookupFn: async () => ["93.184.216.34"],
        fetchImpl: async (url) => {
          if (String(url).endsWith("/llms.txt")) {
            return new Response("# Example Docs\n\nComplete markdown reference for Example Docs API.", {
              status: 200,
              headers: { "content-type": "text/plain" },
            });
          }
          return new Response("<html><body>fallback</body></html>", { status: 200 });
        },
      },
    );
    expect(llmsResult.ok).toBe(true);
    expect(llmsResult.content).toContain("Example Docs");
    expect(llmsResult.content).toContain("/llms.txt");

    const arxivResult = await executeWebSearch(
      { query: "site:arxiv.org transformer" },
      {
        provider: "auto",
        minEngineIntervalMs: 0,
        fetchImpl: async () =>
          new Response(
            "<feed><entry><id>http://arxiv.org/abs/2401.00001</id><title>Attention Paper</title><summary>Fast summary.</summary></entry></feed>",
            { status: 200 },
          ),
      },
    );
    expect(arxivResult.ok).toBe(true);
    expect(arxivResult.provider).toBe("arxiv");
    expect(arxivResult.results[0]?.title).toBe("Attention Paper");

    const pypiResult = await executeWebSearch(
      { query: "site:pypi.org ruff" },
      {
        provider: "auto",
        minEngineIntervalMs: 0,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              info: {
                name: "ruff",
                version: "0.9.0",
                summary: "An extremely fast Python linter.",
                project_url: "https://pypi.org/project/ruff/",
              },
            }),
            { status: 200 },
          ),
      },
    );
    expect(pypiResult.ok).toBe(true);
    expect(pypiResult.provider).toBe("pypi");
    expect(pypiResult.results[0]?.title).toContain("ruff");

    const soResult = await executeWebSearch(
      { query: "site:stackoverflow.com bun sqlite wal" },
      {
        provider: "auto",
        minEngineIntervalMs: 0,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              items: [
                {
                  title: "Enable WAL in Bun SQLite",
                  link: "https://stackoverflow.com/questions/123",
                  score: 42,
                  answer_count: 2,
                  is_answered: true,
                },
              ],
            }),
            { status: 200 },
          ),
      },
    );
    expect(soResult.ok).toBe(true);
    expect(soResult.provider).toBe("stackexchange");
    expect(soResult.results[0]?.title).toContain("WAL");
  });
});
