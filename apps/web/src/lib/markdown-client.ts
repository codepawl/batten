import MarkdownWorker from "../workers/markdown.worker?worker";
import { MarkdownRenderCache } from "./markdown-cache";

interface PendingRequest {
  resolve: (html: string) => void;
}

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();
const clientRenderCache = new MarkdownRenderCache(300);

function getWorker(): Worker {
  if (!sharedWorker) {
    sharedWorker = new MarkdownWorker();
    sharedWorker.addEventListener("message", (event: MessageEvent<{ id: number; html: string }>) => {
      const request = pending.get(event.data.id);
      if (request) {
        pending.delete(event.data.id);
        request.resolve(event.data.html);
      }
    });
  }
  return sharedWorker;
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
      resolve: (html) => {
        clientRenderCache.set(markdown, html);
        resolve(html);
      },
    });
    getWorker().postMessage({ type: "render", id, markdown });
  });
}

export function releaseMarkdownWorkerCache(): void {
  clientRenderCache.clear();
  if (!sharedWorker) {
    return;
  }
  sharedWorker.postMessage({ type: "clear_cache" });
  if (pending.size === 0) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
}
