import MarkdownWorker from "../workers/markdown.worker?worker";
import { MarkdownRenderCache } from "./markdown-cache";

export interface SyntaxToken {
  content: string;
  color?: string;
  fontStyle?: number;
}

interface PendingHtmlRequest {
  kind: "html";
  resolve: (html: string) => void;
}

interface PendingTokensRequest {
  kind: "tokens";
  resolve: (tokens: SyntaxToken[][]) => void;
}

type PendingRequest = PendingHtmlRequest | PendingTokensRequest;

let markdownWorker: Worker | null = null;
let highlightWorker: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();
const clientRenderCache = new MarkdownRenderCache(300);
const clientTokenCache = new Map<string, SyntaxToken[][]>();
const MAX_CLIENT_TOKEN_CACHE = 120;

function attachWorkerListener(worker: Worker): Worker {
  worker.addEventListener(
    "message",
    (event: MessageEvent<{ id: number; html?: string; tokens?: SyntaxToken[][] }>) => {
      const request = pending.get(event.data.id);
      if (!request) {
        return;
      }
      pending.delete(event.data.id);
      if (request.kind === "html") {
        request.resolve(event.data.html ?? "");
      } else {
        request.resolve(event.data.tokens ?? []);
      }
    },
  );
  return worker;
}

function getMarkdownWorker(): Worker {
  if (!markdownWorker) {
    markdownWorker = attachWorkerListener(new MarkdownWorker());
  }
  return markdownWorker;
}

function getHighlightWorker(): Worker {
  if (!highlightWorker) {
    highlightWorker = attachWorkerListener(new MarkdownWorker());
  }
  return highlightWorker;
}

export function getCachedRenderedMarkdown(markdown: string): string | null {
  if (!markdown || markdown.trim().length === 0) {
    return null;
  }
  return clientRenderCache.get(markdown);
}

export function renderMarkdownInWorker(markdown: string): Promise<string> {
  if (!markdown || markdown.trim().length === 0) {
    return Promise.resolve("");
  }
  const cached = clientRenderCache.get(markdown);
  if (cached !== null) {
    return Promise.resolve(cached);
  }
  return new Promise((resolve) => {
    const id = nextRequestId;
    nextRequestId += 1;
    pending.set(id, {
      kind: "html",
      resolve: (html) => {
        clientRenderCache.set(markdown, html);
        resolve(html);
      },
    });
    getMarkdownWorker().postMessage({ type: "render", id, markdown });
  });
}

export function highlightCodeLinesInWorker(
  lang: string,
  lines: string[],
): Promise<SyntaxToken[][]> {
  if (lines.length === 0) {
    return Promise.resolve([]);
  }
  if (!lang || lang === "text") {
    return Promise.resolve(lines.map((line) => [{ content: line }]));
  }
  const cacheKey = `${lang}\0${lines.join("\n")}`;
  const cached = clientTokenCache.get(cacheKey);
  if (cached) {
    return Promise.resolve(cached);
  }
  return new Promise((resolve) => {
    const id = nextRequestId;
    nextRequestId += 1;
    pending.set(id, {
      kind: "tokens",
      resolve: (tokens) => {
        if (clientTokenCache.size >= MAX_CLIENT_TOKEN_CACHE) {
          const oldestKey = clientTokenCache.keys().next().value;
          if (oldestKey !== undefined) {
            clientTokenCache.delete(oldestKey);
          }
        }
        clientTokenCache.set(cacheKey, tokens);
        resolve(tokens);
      },
    });
    getHighlightWorker().postMessage({ type: "highlight_lines", id, lang, lines });
  });
}

export function releaseMarkdownWorkerCache(): void {
  clientRenderCache.clear();
  clientTokenCache.clear();
  if (markdownWorker) {
    markdownWorker.postMessage({ type: "clear_cache" });
    if (pending.size === 0) {
      markdownWorker.terminate();
      markdownWorker = null;
    }
  }
  if (highlightWorker) {
    highlightWorker.postMessage({ type: "clear_cache" });
    if (pending.size === 0) {
      highlightWorker.terminate();
      highlightWorker = null;
    }
  }
}
