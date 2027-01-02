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
import { parseCodeSpanFileTarget, parseFileLinkHref } from "../lib/file-links";
import { renderMathExpressionAsync } from "../lib/markdown-math-async";
import { safeSetHTML } from "../lib/sanitize";
import { stripStreamingDecisionTag } from "../lib/streaming-decisions";
import {
  createSmoothStreamPacer,
  parseStreamingTailBlock,
  splitStableMarkdownBlocks,
} from "../lib/smooth-stream";
import {
  parseStreamingInlineRuns,
  parseStreamingTailStructure,
  type StreamingInlineRun,
} from "../lib/streaming-inline";
import { battenStore } from "../state/store";
import { FileTypeIcon } from "./FileTypeIcon";
import { MarkdownBlock } from "./MarkdownBlock";

interface StreamingMarkdownProps {
  markdown: string;
  active: boolean;
  class?: string;
}

const STREAMING_MATH_CACHE_LIMIT = 200;
const streamingMathCache = new Map<string, string>();

async function getCachedInlineMathHtml(expression: string): Promise<string> {
  const cached = streamingMathCache.get(expression);
  if (cached !== undefined) {
    return cached;
  }
  const html = await renderMathExpressionAsync(expression, false);
  if (streamingMathCache.size >= STREAMING_MATH_CACHE_LIMIT) {
    const oldestKey = streamingMathCache.keys().next().value;
    if (oldestKey !== undefined) {
      streamingMathCache.delete(oldestKey);
    }
  }
  streamingMathCache.set(expression, html);
  return html;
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

function StreamingInlineMath(props: { expression: string }) {
  let hostElement: HTMLSpanElement | undefined;
  createEffect(() => {
    const expression = props.expression;
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    const cached = streamingMathCache.get(expression);
    if (cached !== undefined) {
      if (hostElement && cached) {
        void safeSetHTML(hostElement, cached);
      }
      return;
    }
    void getCachedInlineMathHtml(expression).then((html) => {
      if (!cancelled && hostElement && html) {
        void safeSetHTML(hostElement, html);
      }
    });
  });
  return <span ref={hostElement} class="batten-streaming-math" />;
}

function StreamingInlineRuns(props: { text: string; animateTip: boolean }) {
  const runs = createMemo(() => parseStreamingInlineRuns(props.text));
  const renderRun = (run: StreamingInlineRun, isTrailingTip: boolean) => {
    if (run.kind === "text") {
      return isTrailingTip ? <TailChunkFlow body={run.text} /> : <>{run.text}</>;
    }
    if (run.kind === "code") {
      const parsedFile = parseCodeSpanFileTarget(run.text);
      if (parsedFile) {
        return (
          <button
            type="button"
            class="batten-file-link"
            data-file-path={parsedFile.filePath}
            data-file-line={parsedFile.line !== null ? String(parsedFile.line) : undefined}
            data-file-line-end={parsedFile.lineEnd !== null ? String(parsedFile.lineEnd) : undefined}
            data-file-kind={parsedFile.isDirectory ? "directory" : undefined}
            title={parsedFile.filePath}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (parsedFile.isDirectory || /[\\/]+$/.test(parsedFile.filePath)) {
                void battenStore.triggerRevealFile(parsedFile.filePath, "open");
                return;
              }
              void battenStore.openFileLink(parsedFile.filePath, {
                line: parsedFile.line,
                lineEnd: parsedFile.lineEnd,
              });
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              battenStore.openFileContextMenu({
                x: event.clientX,
                y: event.clientY,
                filePath: parsedFile.filePath,
                fileLine: parsedFile.line,
                fileLineEnd: parsedFile.lineEnd,
                fileLabel: run.text,
              });
            }}
          >
            <FileTypeIcon path={parsedFile.filePath} class="batten-file-link-icon" />
            <span class="batten-file-link-label">{run.text}</span>
          </button>
        );
      }
      return <code>{run.text}</code>;
    }
    if (run.kind === "math") {
      return <StreamingInlineMath expression={run.expression} />;
    }
    if (run.kind === "link") {
      const parsedFile = parseFileLinkHref(run.href);
      if (parsedFile) {
        return (
          <button
            type="button"
            class="batten-file-link"
            data-file-path={parsedFile.filePath}
            data-file-line={parsedFile.line !== null ? String(parsedFile.line) : undefined}
            data-file-line-end={parsedFile.lineEnd !== null ? String(parsedFile.lineEnd) : undefined}
            data-file-kind={parsedFile.isDirectory ? "directory" : undefined}
            title={parsedFile.filePath}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (parsedFile.isDirectory || /[\\/]+$/.test(parsedFile.filePath)) {
                void battenStore.triggerRevealFile(parsedFile.filePath, "open");
                return;
              }
              void battenStore.openFileLink(parsedFile.filePath, {
                line: parsedFile.line,
                lineEnd: parsedFile.lineEnd,
              });
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              battenStore.openFileContextMenu({
                x: event.clientX,
                y: event.clientY,
                filePath: parsedFile.filePath,
                fileLine: parsedFile.line,
                fileLineEnd: parsedFile.lineEnd,
                fileLabel: run.label,
              });
            }}
          >
            <FileTypeIcon path={parsedFile.filePath} class="batten-file-link-icon" />
            <span class="batten-file-link-label">{run.label}</span>
          </button>
        );
      }
      return (
        <a href={run.href} target="_blank" rel="noreferrer">
          {run.label}
        </a>
      );
    }
    if (run.kind === "strong") {
      return (
        <strong>
          <For each={run.runs}>
            {(childRun, childIndex) =>
              renderRun(childRun, isTrailingTip && childIndex() === run.runs.length - 1)
            }
          </For>
        </strong>
      );
    }
    return (
      <em>
        <For each={run.runs}>
          {(childRun, childIndex) =>
            renderRun(childRun, isTrailingTip && childIndex() === run.runs.length - 1)
          }
        </For>
      </em>
    );
  };

  return (
    <For each={runs()}>
      {(run, index) => renderRun(run, props.animateTip && index() === runs().length - 1)}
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
    stripStreamingDecisionTag(props.markdown.slice(0, displayedLength())),
  );
  const split = createMemo(() => splitStableMarkdownBlocks(displayedText()));
  const tailBlock = createMemo(() =>
    split().tail.length > 0 ? parseStreamingTailBlock(split().tail) : null,
  );
  const tailSections = createMemo(() => {
    const tail = split().tail;
    if (!tail || tailBlock()?.kind === "code") {
      return [];
    }
    return parseStreamingTailStructure(tail);
  });

  return (
    <div class={`flex flex-col gap-2 ${props.class ?? ""}`}>
      <Index each={split().stableBlocks}>
        {(block) => <MarkdownBlock markdown={block()} />}
      </Index>
      <Show when={tailBlock()}>
        {(activeTail) => (
          <div class="batten-prose">
            <Switch
              fallback={
                <For each={tailSections()}>
                  {(section, sectionIndex) => {
                    const isLastSection = () => sectionIndex() === tailSections().length - 1;
                    return (
                      <Switch>
                        <Match when={section.kind === "heading"}>
                          {(() => {
                            const heading = section as Extract<typeof section, { kind: "heading" }>;
                            return (
                              <Switch>
                                <Match when={heading.level === 1}>
                                  <h1>
                                    <StreamingInlineRuns
                                      text={heading.text}
                                      animateTip={isLastSection()}
                                    />
                                  </h1>
                                </Match>
                                <Match when={heading.level === 2}>
                                  <h2>
                                    <StreamingInlineRuns
                                      text={heading.text}
                                      animateTip={isLastSection()}
                                    />
                                  </h2>
                                </Match>
                                <Match when={heading.level === 3}>
                                  <h3>
                                    <StreamingInlineRuns
                                      text={heading.text}
                                      animateTip={isLastSection()}
                                    />
                                  </h3>
                                </Match>
                              </Switch>
                            );
                          })()}
                        </Match>
                        <Match when={section.kind === "unordered_list"}>
                          {(() => {
                            const list = section as Extract<typeof section, { kind: "unordered_list" }>;
                            return (
                              <ul>
                                <Index each={list.items}>
                                  {(item, itemIndex) => (
                                    <li class="whitespace-pre-wrap">
                                      <StreamingInlineRuns
                                        text={item()}
                                        animateTip={
                                          isLastSection() && itemIndex === list.items.length - 1
                                        }
                                      />
                                    </li>
                                  )}
                                </Index>
                              </ul>
                            );
                          })()}
                        </Match>
                        <Match when={section.kind === "ordered_list"}>
                          {(() => {
                            const list = section as Extract<typeof section, { kind: "ordered_list" }>;
                            return (
                              <ol start={list.start}>
                                <Index each={list.items}>
                                  {(item, itemIndex) => (
                                    <li class="whitespace-pre-wrap">
                                      <StreamingInlineRuns
                                        text={item()}
                                        animateTip={
                                          isLastSection() && itemIndex === list.items.length - 1
                                        }
                                      />
                                    </li>
                                  )}
                                </Index>
                              </ol>
                            );
                          })()}
                        </Match>
                        <Match when={section.kind === "blockquote"}>
                          {(() => {
                            const quote = section as Extract<typeof section, { kind: "blockquote" }>;
                            return (
                              <blockquote class="whitespace-pre-wrap">
                                <StreamingInlineRuns
                                  text={quote.text}
                                  animateTip={isLastSection()}
                                />
                              </blockquote>
                            );
                          })()}
                        </Match>
                        <Match when={section.kind === "table"}>
                          {(() => {
                            const table = section as Extract<typeof section, { kind: "table" }>;
                            return (
                              <div class="batten-table-wrap">
                                <table>
                                  <thead>
                                    <tr>
                                      <Index each={table.headers}>
                                        {(header, colIndex) => (
                                          <th
                                            style={{
                                              "text-align": table.alignments[colIndex] ?? undefined,
                                            }}
                                          >
                                            <StreamingInlineRuns
                                              text={header()}
                                              animateTip={
                                                isLastSection() &&
                                                table.rows.length === 0 &&
                                                colIndex === table.headers.length - 1
                                              }
                                            />
                                          </th>
                                        )}
                                      </Index>
                                    </tr>
                                  </thead>
                                  <Show when={table.rows.length > 0}>
                                    <tbody>
                                      <Index each={table.rows}>
                                        {(row, rowIndex) => (
                                          <tr>
                                            <Index each={row()}>
                                              {(cell, colIndex) => (
                                                <td
                                                  style={{
                                                    "text-align":
                                                      table.alignments[colIndex] ?? undefined,
                                                  }}
                                                >
                                                  <StreamingInlineRuns
                                                    text={cell()}
                                                    animateTip={
                                                      isLastSection() &&
                                                      rowIndex === table.rows.length - 1 &&
                                                      colIndex === row().length - 1
                                                    }
                                                  />
                                                </td>
                                              )}
                                            </Index>
                                          </tr>
                                        )}
                                      </Index>
                                    </tbody>
                                  </Show>
                                </table>
                              </div>
                            );
                          })()}
                        </Match>
                        <Match when={section.kind === "hr"}>
                          <div class="h-3" aria-hidden="true" />
                        </Match>
                        <Match when={section.kind === "paragraph"}>
                          {(() => {
                            const paragraph = section as Extract<typeof section, { kind: "paragraph" }>;
                            return (
                              <p class="whitespace-pre-wrap">
                                <StreamingInlineRuns
                                  text={paragraph.text}
                                  animateTip={isLastSection()}
                                />
                              </p>
                            );
                          })()}
                        </Match>
                      </Switch>
                    );
                  }}
                </For>
              }
            >
              <Match when={activeTail().kind === "code"}>
                <pre class="overflow-x-auto">
                  <code>
                    <TailChunkFlow body={activeTail().body} />
                  </code>
                </pre>
              </Match>
            </Switch>
          </div>
        )}
      </Show>
    </div>
  );
}
