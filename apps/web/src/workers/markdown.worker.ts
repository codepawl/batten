import { Marked } from "marked";
import { createCssVariablesTheme, createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { isRunnableCodeBlock } from "../lib/code-block-run";
import {
  parseCodeSpanFileTarget,
  parseFileLinkHref,
  renderFileLinkHtml,
} from "../lib/file-links";
import { preprocessMarkdownMath } from "../lib/markdown-math";
import { highlightShellCommandHtml, shouldUseCliHighlighter } from "../lib/shell-highlight";

type WorkerRequest =
  | {
      type?: "render";
      id: number;
      markdown: string;
    }
  | {
      type: "highlight_lines";
      id: number;
      lang: string;
      lines: string[];
    }
  | {
      type: "clear_cache";
    };

interface SyntaxToken {
  content: string;
  color?: string;
  fontStyle?: number;
}

type WorkerResponse =
  | {
      id: number;
      html: string;
    }
  | {
      id: number;
      tokens: SyntaxToken[][];
    };

const cssVarTheme = createCssVariablesTheme({
  name: "batten-css-vars",
  variablePrefix: "--shiki-",
  variableDefaults: {},
  fontStyle: true,
});

const SUPPORTED_LANGS = new Set([
  "ts",
  "typescript",
  "tsx",
  "js",
  "javascript",
  "jsx",
  "json",
  "bash",
  "sh",
  "shell",
  "shellscript",
  "zsh",
  "console",
  "terminal",
  "powershell",
  "pwsh",
  "ps1",
  "cmd",
  "bat",
  "dos",
  "diff",
  "rust",
  "rs",
  "toml",
  "yaml",
  "yml",
  "sql",
  "go",
  "golang",
  "md",
  "markdown",
  "css",
  "html",
  "python",
  "py",
]);

function normalizeLang(rawLang: string | undefined): string {
  const cleaned = (rawLang ?? "").trim().toLowerCase().split(/\s+/)[0] ?? "";
  if (cleaned === "ts") return "typescript";
  if (cleaned === "js") return "javascript";
  if (cleaned === "jsx") return "tsx";
  if (
    cleaned === "sh" ||
    cleaned === "shell" ||
    cleaned === "shellscript" ||
    cleaned === "zsh" ||
    cleaned === "console" ||
    cleaned === "terminal"
  ) {
    return "bash";
  }
  if (cleaned === "powershell" || cleaned === "pwsh" || cleaned === "ps1") {
    return "powershell";
  }
  if (cleaned === "cmd" || cleaned === "bat" || cleaned === "dos") {
    return "bat";
  }
  if (cleaned === "yaml" || cleaned === "yml") return "yaml";
  if (cleaned === "golang") return "go";
  if (cleaned === "rs") return "rust";
  if (cleaned === "py") return "python";
  if (cleaned === "md") return "markdown";
  return SUPPORTED_LANGS.has(cleaned) ? cleaned : "text";
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

let highlighterPromise: Promise<HighlighterCore> | null = null;
const blockCache = new Map<string, string>();
const highlightCache = new Map<string, SyntaxToken[][]>();
const MAX_CACHE_ENTRIES = 500;
const MAX_HIGHLIGHT_CACHE_ENTRIES = 200;

function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [cssVarTheme],
      langs: [
        import("shiki/langs/typescript.mjs"),
        import("shiki/langs/javascript.mjs"),
        import("shiki/langs/tsx.mjs"),
        import("shiki/langs/json.mjs"),
        import("shiki/langs/bash.mjs"),
        import("shiki/langs/powershell.mjs"),
        import("shiki/langs/bat.mjs"),
        import("shiki/langs/diff.mjs"),
        import("shiki/langs/rust.mjs"),
        import("shiki/langs/toml.mjs"),
        import("shiki/langs/yaml.mjs"),
        import("shiki/langs/sql.mjs"),
        import("shiki/langs/go.mjs"),
        import("shiki/langs/markdown.mjs"),
        import("shiki/langs/css.mjs"),
        import("shiki/langs/html.mjs"),
        import("shiki/langs/python.mjs"),
      ],
      engine: createJavaScriptRegexEngine(),
    });
  }
  return highlighterPromise;
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replaceAll("'", "&#39;");
}

const markedInstance = new Marked({ gfm: true, breaks: false });
markedInstance.use({
  renderer: {
    link(token) {
      const innerHtml = this.parser.parseInline(token.tokens);
      const parsedFile = parseFileLinkHref(token.href);
      if (parsedFile) {
        return renderFileLinkHtml(parsedFile, innerHtml, token.title ?? undefined);
      }
      const titleAttr = token.title ? ` title="${escapeAttr(token.title)}"` : "";
      return `<a href="${escapeAttr(token.href)}"${titleAttr} target="_blank" rel="noopener noreferrer">${innerHtml}</a>`;
    },
    codespan(token) {
      const parsedFile = parseCodeSpanFileTarget(token.text);
      if (parsedFile) {
        return renderFileLinkHtml(parsedFile, escapeHtml(token.text));
      }
      return `<code>${escapeHtml(token.text)}</code>`;
    },
  },
});

const CODE_LANG_LABELS: Record<string, string> = {
  bash: "Bash",
  sh: "Shell",
  shell: "Shell",
  shellscript: "Shell",
  zsh: "Zsh",
  powershell: "PowerShell",
  pwsh: "PowerShell",
  ps1: "PowerShell",
  cmd: "CMD",
  bat: "CMD",
  dos: "CMD",
  console: "Shell",
  terminal: "Shell",
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "JSX",
  py: "Python",
  python: "Python",
  rs: "Rust",
  rust: "Rust",
  json: "JSON",
  html: "HTML",
  css: "CSS",
  sql: "SQL",
  md: "Markdown",
  markdown: "Markdown",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  diff: "Diff",
};

function formatCodeBlockLabel(rawLang: string | null | undefined, runnable: boolean): string {
  const normalized = (rawLang ?? "").trim().toLowerCase();
  if (!normalized || normalized === "text" || normalized === "plaintext" || normalized === "plain" || normalized === "txt") {
    return runnable ? "Shell" : "Plain text";
  }
  const mapped = CODE_LANG_LABELS[normalized];
  if (mapped) {
    return mapped;
  }
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function buildCodeBlockHtml(preHtml: string, rawText: string, rawLang?: string | null): string {
  const normalizedLang = (rawLang ?? "").trim().toLowerCase();
  const runnable = isRunnableCodeBlock(rawText, rawLang);
  const label = formatCodeBlockLabel(rawLang, runnable);
  const langIcon = runnable
    ? '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5l3.5 3.5L3 11.5M8.5 11.5H13"/></svg>'
    : '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5"/></svg>';
  const runIcon =
    '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 3l8 5-8 5V3z"/></svg>';
  const copyIcon =
    '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="7" height="7" rx="1.5"/><path d="M3.5 10.5V4a1 1 0 0 1 1-1h6.5"/></svg>';
  const runButton = runnable
    ? `<button type="button" class="batten-code-action-btn" data-code-action="run" title="Run in terminal (Shift+click to paste)" aria-label="Run command in terminal">${runIcon}<span>Run</span></button>`
    : "";
  const copyButton = `<button type="button" class="batten-code-action-btn" data-code-action="copy" title="Copy code" aria-label="Copy code">${copyIcon}<span>Copy</span></button>`;
  return `<div class="batten-code-block" data-code-lang="${escapeAttr(normalizedLang)}" data-code-runnable="${runnable ? "true" : "false"}"><div class="batten-code-header"><span class="batten-code-lang">${langIcon}<span>${escapeHtml(label)}</span></span><div class="batten-code-actions">${runButton}${copyButton}</div></div>${preHtml}</div>`;
}

async function renderBlock(
  blockMarkdown: string,
  highlighter: HighlighterCore | null,
): Promise<string> {
  const { markdown: mathProcessed, restore: restoreMath } = preprocessMarkdownMath(blockMarkdown);
  const tokens = markedInstance.lexer(mathProcessed);
  const parts: string[] = [];

  for (const token of tokens) {
    if (token.type === "code") {
      const lang = normalizeLang(token.lang);
      const runnable = isRunnableCodeBlock(token.text, token.lang);
      const highlightLang = lang === "text" && runnable ? "bash" : lang;
      if (shouldUseCliHighlighter(token.text, highlightLang)) {
        const highlighted = highlightShellCommandHtml(token.text);
        parts.push(buildCodeBlockHtml(highlighted, token.text, token.lang));
        continue;
      }
      if (highlighter && highlightLang !== "text") {
        try {
          const highlighted = highlighter.codeToHtml(token.text, {
            lang: highlightLang,
            theme: "batten-css-vars",
          });
          parts.push(buildCodeBlockHtml(highlighted, token.text, token.lang));
          continue;
        } catch {
          // Fallback to plain pre/code below.
        }
      }
      const plainPre = `<pre><code>${escapeHtml(token.text)}</code></pre>`;
      parts.push(buildCodeBlockHtml(plainPre, token.text, token.lang));
      continue;
    }
    if (token.type === "table") {
      const renderedTable = markedInstance.parser([token]);
      parts.push(`<div class="batten-table-wrap">${restoreMath(renderedTable)}</div>`);
      continue;
    }
    const rendered = markedInstance.parser([token]);
    parts.push(restoreMath(rendered));
  }
  return parts.join("\n");
}

function splitStableBlocks(markdown: string): { frozen: string[]; tail: string } {
  const segments = markdown.split(/\n{2,}/);
  if (segments.length <= 1) {
    return { frozen: [], tail: markdown };
  }
  // Keep fenced code blocks and multi-line display math blocks together when splitting.
  const merged: string[] = [];
  let inFence = false;
  let inDisplayMath = false;
  let buffer: string[] = [];
  for (const segment of segments) {
    const fenceMatches = segment.match(/```/g);
    if (fenceMatches && fenceMatches.length % 2 === 1) {
      inFence = !inFence;
    }
    if (!inFence) {
      const dollarFenceMatches = segment.match(/\$\$/g);
      if (dollarFenceMatches && dollarFenceMatches.length % 2 === 1) {
        inDisplayMath = !inDisplayMath;
      }
      const openBrackets = (segment.match(/\\\[/g) ?? []).length;
      const closeBrackets = (segment.match(/\\\]/g) ?? []).length;
      if (openBrackets > closeBrackets) {
        inDisplayMath = true;
      } else if (closeBrackets > openBrackets) {
        inDisplayMath = false;
      }
    }
    buffer.push(segment);
    if (!inFence && !inDisplayMath) {
      merged.push(buffer.join("\n\n"));
      buffer = [];
    }
  }
  if (buffer.length > 0) {
    merged.push(buffer.join("\n\n"));
  }
  if (merged.length <= 1) {
    return { frozen: [], tail: merged[0] ?? markdown };
  }
  return {
    frozen: merged.slice(0, -1),
    tail: merged[merged.length - 1] ?? "",
  };
}

self.addEventListener("message", (event: MessageEvent<WorkerRequest>) => {
  const payload = event.data;
  if (payload.type === "clear_cache") {
    blockCache.clear();
    highlightCache.clear();
    const activePromise = highlighterPromise;
    highlighterPromise = null;
    if (activePromise) {
      void activePromise
        .then((highlighter) => {
          try {
            highlighter.dispose();
          } catch {
            // Ignore dispose errors on already-closed highlighter.
          }
        })
        .catch(() => {});
    }
    return;
  }
  if (payload.type === "highlight_lines") {
    const { id, lang, lines } = payload;
    const normalized = normalizeLang(lang);
    if (normalized === "text" || lines.length === 0) {
      const plain: SyntaxToken[][] = lines.map((line) => [{ content: line }]);
      self.postMessage({ id, tokens: plain } satisfies WorkerResponse);
      return;
    }
    const joined = lines.join("\n");
    const cacheKey = `${normalized}\0${joined}`;
    const cached = highlightCache.get(cacheKey);
    if (cached) {
      self.postMessage({ id, tokens: cached } satisfies WorkerResponse);
      return;
    }
    void (async () => {
      let resultTokens: SyntaxToken[][] = lines.map((line) => [{ content: line }]);
      try {
        const highlighter = await getHighlighter();
        const rawTokens = highlighter.codeToTokensBase(joined, {
          lang: normalized,
          theme: "batten-css-vars",
        });
        resultTokens = lines.map((line, index) => {
          const lineTokens = rawTokens[index];
          if (!lineTokens || lineTokens.length === 0) {
            return [{ content: line }];
          }
          return lineTokens.map((token) => ({
            content: token.content,
            color: token.color,
            fontStyle: token.fontStyle,
          }));
        });
        if (highlightCache.size >= MAX_HIGHLIGHT_CACHE_ENTRIES) {
          const oldestKey = highlightCache.keys().next().value;
          if (oldestKey !== undefined) {
            highlightCache.delete(oldestKey);
          }
        }
        highlightCache.set(cacheKey, resultTokens);
      } catch {
        // Fallback to plain unhighlighted tokens.
      }
      self.postMessage({ id, tokens: resultTokens } satisfies WorkerResponse);
    })();
    return;
  }
  const { id, markdown } = payload;
  void (async () => {
    let highlighter: HighlighterCore | null = null;
    try {
      highlighter = await getHighlighter();
    } catch {
      highlighter = null;
    }

    const { frozen, tail } = splitStableBlocks(markdown);
    const renderedParts: string[] = [];
    for (const block of frozen) {
      let cached = blockCache.get(block);
      if (cached === undefined) {
        cached = await renderBlock(block, highlighter);
        if (blockCache.size >= MAX_CACHE_ENTRIES) {
          const oldestKey = blockCache.keys().next().value;
          if (oldestKey !== undefined) {
            blockCache.delete(oldestKey);
          }
        }
        blockCache.set(block, cached);
      }
      renderedParts.push(cached);
    }
    if (tail.trim().length > 0) {
      renderedParts.push(await renderBlock(tail, highlighter));
    }
    const response: WorkerResponse = { id, html: renderedParts.join("\n") };
    self.postMessage(response);
  })();
});
