import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Index,
  Match,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import {
  createSmoothStreamPacer,
  parseStreamingTailBlock,
  splitStableMarkdownBlocks,
} from "../lib/smooth-stream";
import { MarkdownBlock } from "./MarkdownBlock";

interface StreamingMarkdownProps {
  markdown: string;
  active: boolean;
  class?: string;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function TailChunkFlow(props: { body: string }) {
  const [chunks, setChunks] = createSignal<string[]>([]);
  let committedText = "";

  createEffect(() => {
    const nextText = props.body;
    if (!nextText) {
      committedText = "";
      setChunks([]);
      return;
    }
    if (!nextText.startsWith(committedText)) {
      committedText = nextText;
      setChunks([nextText]);
      return;
    }
    if (nextText.length > committedText.length) {
      const added = nextText.slice(committedText.length);
      committedText = nextText;
      setChunks((previous) => [...previous, added]);
    }
  });

  return (
    <For each={chunks()}>
      {(chunk) => <span class="batten-token-reveal">{chunk}</span>}
    </For>
  );
}

export function StreamingMarkdown(props: StreamingMarkdownProps) {
  const [displayedLength, setDisplayedLength] = createSignal(
    props.active ? 0 : props.markdown.length,
  );

  const pacer = createSmoothStreamPacer();
  let rafHandle: number | null = null;

  const stopFrameLoop = () => {
    if (rafHandle !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafHandle);
    }
    rafHandle = null;
  };

  const isDocumentHidden = () =>
    typeof document !== "undefined" && document.visibilityState === "hidden";

  if (typeof document !== "undefined") {
    const handleVisibilityChange = () => {
      if (isDocumentHidden()) {
        stopFrameLoop();
        pacer.reset();
        setDisplayedLength(props.markdown.length);
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    onCleanup(() => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    });
  }

  createEffect(() => {
    const targetText = props.markdown;
    const isActive = props.active;
    const reducedMotion = prefersReducedMotion();

    if (
      !isActive ||
      reducedMotion ||
      isDocumentHidden() ||
      typeof requestAnimationFrame !== "function"
    ) {
      stopFrameLoop();
      pacer.reset();
      setDisplayedLength(targetText.length);
      return;
    }

    if (displayedLength() > targetText.length) {
      pacer.reset();
      setDisplayedLength(targetText.length);
    }

    if (displayedLength() >= targetText.length) {
      stopFrameLoop();
      return;
    }

    if (rafHandle !== null) {
      return;
    }

    const tick = (nowMs: number) => {
      const latestText = props.markdown;
      const latestLength = displayedLength();

      if (!props.active || prefersReducedMotion() || isDocumentHidden()) {
        stopFrameLoop();
        pacer.reset();
        setDisplayedLength(latestText.length);
        return;
      }

      const nextLength = pacer.step(latestLength, latestText, nowMs);
      setDisplayedLength(nextLength);

      if (nextLength < latestText.length) {
        rafHandle = requestAnimationFrame(tick);
      } else {
        stopFrameLoop();
      }
    };

    rafHandle = requestAnimationFrame(tick);
  });

  onCleanup(() => {
    stopFrameLoop();
    pacer.reset();
  });

  const displayedText = createMemo(() =>
    props.markdown.slice(0, displayedLength()),
  );
  const split = createMemo(() => splitStableMarkdownBlocks(displayedText()));
  const tailBlock = createMemo(() =>
    split().tail.length > 0 ? parseStreamingTailBlock(split().tail) : null,
  );

  return (
    <div class={`flex flex-col gap-2 ${props.class ?? ""}`}>
      <Index each={split().stableBlocks}>
        {(block) => <MarkdownBlock markdown={block()} />}
      </Index>
      <Show when={tailBlock()}>
        {(activeTail) => (
          <div class="batten-prose">
            <Switch>
              <Match when={activeTail().kind === "code"}>
                <pre class="overflow-x-auto">
                  <code>
                    <TailChunkFlow body={activeTail().body} />
                  </code>
                </pre>
              </Match>
              <Match when={activeTail().kind === "heading"}>
                <Switch>
                  <Match when={activeTail().headingLevel === 1}>
                    <h1>
                      <TailChunkFlow body={activeTail().body} />
                    </h1>
                  </Match>
                  <Match when={activeTail().headingLevel === 2}>
                    <h2>
                      <TailChunkFlow body={activeTail().body} />
                    </h2>
                  </Match>
                  <Match when={activeTail().headingLevel === 3}>
                    <h3>
                      <TailChunkFlow body={activeTail().body} />
                    </h3>
                  </Match>
                </Switch>
              </Match>
              <Match when={activeTail().kind === "prose"}>
                <p class="whitespace-pre-wrap">
                  <TailChunkFlow body={activeTail().body} />
                </p>
              </Match>
            </Switch>
          </div>
        )}
      </Show>
    </div>
  );
}
