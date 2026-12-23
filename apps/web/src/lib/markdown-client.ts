import MarkdownWorker from "../workers/markdown.worker?worker";

interface PendingRequest {
  resolve: (html: string) => void;
}

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();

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

export function renderMarkdownInWorker(markdown: string): Promise<string> {
  if (!markdown || markdown.trim().length === 0) {
    return Promise.resolve("");
  }
  return new Promise((resolve) => {
    const id = nextRequestId;
    nextRequestId += 1;
    pending.set(id, { resolve });
    getWorker().postMessage({ type: "render", id, markdown });
  });
}

export function releaseMarkdownWorkerCache(): void {
  if (!sharedWorker) {
    return;
  }
  sharedWorker.postMessage({ type: "clear_cache" });
  if (pending.size === 0) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
}
