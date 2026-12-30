import { For, Show } from "solid-js";
import {
  formatDisplayPath,
  inferCodeFenceLang,
  parseFileReadOutput,
  parseShellOutput,
  tokenizeShellLine,
  type TimelineToolEntry,
} from "../../lib/timeline-groups";
import { battenStore } from "../../state/store";
import { FileTypeIcon } from "../FileTypeIcon";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  GlobeIcon,
  TerminalIcon,
} from "../Icons";
import { MarkdownBlock } from "../MarkdownBlock";

export interface ToolDetailCardProps {
  tool: TimelineToolEntry;
  workingDirectory?: string;
  expanded: boolean;
  onToggle: () => void;
  onCopy: (text: string) => void;
}

export function ToolDetailCard(props: ToolDetailCardProps) {
  const isCommand = () => props.tool.category === "command";
  const isEdit = () => props.tool.category === "file_edit" && Boolean(props.tool.diff);
  const isRead = () => props.tool.category === "file_read";
  const isSearch = () => props.tool.category === "web_search";
  const displayTarget = () =>
    props.tool.target || (isSearch() ? props.tool.summary : props.tool.toolName);
  const shortTarget = () =>
    isRead() || isEdit()
      ? formatDisplayPath(displayTarget(), props.workingDirectory)
      : displayTarget();
  const isErrorStatus = () => props.tool.status === "error" || props.tool.status === "blocked";
  const parsedShell = () =>
    isCommand() ? parseShellOutput(props.tool.output, props.tool.exitCode) : null;
  const parsedRead = () => (isRead() ? parseFileReadOutput(props.tool.output) : null);
  const buildReadMarkdown = (body: string) => {
    const snippet = body.slice(0, 12000);
    const longestRun = Math.max(0, ...(snippet.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(Math.max(3, longestRun + 1));
    return `${fence}${inferCodeFenceLang(props.tool.target)}\n${snippet}\n${fence}`;
  };
  const hasBody = () =>
    (isCommand() && (props.tool.output.length > 0 || props.tool.target.length > 0)) ||
    isEdit() ||
    (isSearch() && props.tool.sources.length > 0) ||
    props.tool.output.length > 0;

  return (
    <div class="flex flex-col gap-1.5">
      <button
        type="button"
        disabled={!hasBody()}
        aria-expanded={hasBody() ? props.expanded : undefined}
        onClick={() => {
          if (hasBody()) {
            props.onToggle();
          }
        }}
        onContextMenu={(event) => {
          const targetFilePath =
            isEdit() && props.tool.diff ? props.tool.diff.filePath : isRead() ? displayTarget() : "";
          if (!targetFilePath) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          battenStore.openFileContextMenu({
            x: event.clientX,
            y: event.clientY,
            filePath: targetFilePath,
            fileLabel: shortTarget() || targetFilePath,
          });
        }}
        data-revealed={props.expanded ? "true" : "false"}
        class={`batten-reveal-host w-fit max-w-full px-1 py-0.5 flex items-center gap-2 text-left text-[12.5px] transition-colors rounded-control ${
          hasBody() ? "hover:text-fg text-muted cursor-pointer" : "text-muted cursor-default"
        }`}
      >
        <Show when={isCommand()}>
          <TerminalIcon class={`w-3.5 h-3.5 shrink-0 ${isErrorStatus() ? "text-bad" : "text-info"}`} />
        </Show>
        <Show when={isEdit()}>
          <FileTypeIcon path={props.tool.diff!.filePath} class="w-3.5 h-3.5 shrink-0" />
        </Show>
        <Show when={isRead()}>
          <FileTypeIcon path={displayTarget()} class="w-3.5 h-3.5 shrink-0" />
        </Show>
        <Show when={isSearch()}>
          <GlobeIcon class="w-3.5 h-3.5 shrink-0 text-info" />
        </Show>
        <Show when={!isCommand() && !isEdit() && !isRead() && !isSearch()}>
          <TerminalIcon class="w-3.5 h-3.5 shrink-0 text-subtle" />
        </Show>
        <span class="min-w-0 inline-flex items-baseline gap-1.5 leading-snug">
          <Show when={isCommand()}>
            <span class={`font-sans text-[12.5px] leading-snug shrink-0 ${isErrorStatus() ? "text-bad" : "text-muted"}`}>
              {isErrorStatus() ? "Command failed" : "Ran"}
            </span>
            <span class="font-mono text-[12px] leading-snug text-fg/85 batten-truncate-baseline min-w-0" title={displayTarget()}>
              {displayTarget()}
            </span>
          </Show>
          <Show when={isRead()}>
            <span class="font-sans text-[12.5px] leading-snug text-muted shrink-0">Read</span>
            <span class="font-mono text-[12px] leading-snug text-fg/85 batten-truncate-baseline min-w-0" title={displayTarget()}>
              {shortTarget()}
            </span>
          </Show>
          <Show when={isEdit() && props.tool.diff}>
            <span class="font-sans text-[12.5px] leading-snug text-muted shrink-0">
              {props.tool.diff!.deletions === 0 && props.tool.diff!.additions > 0 ? "Created" : "Edited"}
            </span>
            <span
              class="font-mono text-[12px] leading-snug text-fg/85 batten-truncate-baseline min-w-0"
              title={props.tool.diff!.filePath}
            >
              {formatDisplayPath(props.tool.diff!.filePath, props.workingDirectory)}
            </span>
            <span class="font-mono text-[11.5px] leading-snug text-ok shrink-0">+{props.tool.diff!.additions}</span>
            <span class="font-mono text-[11.5px] leading-snug text-bad shrink-0">-{props.tool.diff!.deletions}</span>
          </Show>
          <Show when={isSearch()}>
            <span class="font-sans text-[12.5px] leading-snug batten-truncate-baseline min-w-0">
              Searched the web for &ldquo;{displayTarget()}&rdquo;
            </span>
          </Show>
          <Show when={!isCommand() && !isRead() && !isEdit() && !isSearch()}>
            <span class="font-mono text-[12px] leading-snug text-fg/85 batten-truncate-baseline min-w-0" title={displayTarget()}>
              {displayTarget()}
            </span>
          </Show>
        </span>
        <Show when={!isCommand() && isErrorStatus()}>
          <span class="text-[11px] font-mono text-bad shrink-0">{props.tool.status}</span>
        </Show>
        <Show when={hasBody()}>
          <Show
            when={props.expanded}
            fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle shrink-0" />}
          >
            <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle shrink-0" />
          </Show>
        </Show>
      </button>

      <Show when={hasBody() && props.expanded}>
        <Show when={isCommand() && parsedShell()}>
          {(shell) => (
            <div class="batten-reveal-host batten-thinking-guide pl-3.5 ml-1.5 py-0.5 flex flex-col gap-1.5">
              <div class="flex items-center justify-between gap-3 text-[11.5px] min-w-0">
                <div class="flex items-center gap-1.5 min-w-0 flex-1">
                  <span class="font-mono text-[11.5px] text-info shrink-0">$</span>
                  <span class="font-mono text-[11.5px] text-muted truncate" title={props.tool.target}>
                    {props.tool.target}
                  </span>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    aria-label="Copy command output"
                    title="Copy command output"
                    onClick={() =>
                      props.onCopy(
                        shell().text
                          ? `$ ${props.tool.target}\n${shell().text}`
                          : props.tool.target,
                      )
                    }
                    class="batten-hover-reveal w-6 h-6 rounded-control text-muted hover:bg-surface-hover hover:text-fg flex items-center justify-center transition-colors"
                  >
                    <CopyIcon class="w-3 h-3" />
                  </button>
                  <Show
                    when={props.tool.status === "ok"}
                    fallback={
                      <span class="text-bad font-medium">
                        {props.tool.status === "blocked"
                          ? "Blocked by guard"
                          : `Failed${shell().exitCode !== undefined ? ` (exit ${shell().exitCode})` : ""}`}
                      </span>
                    }
                  >
                    <span class="inline-flex items-center gap-1 text-ok font-medium">
                      <CheckIcon class="w-3 h-3 shrink-0" />
                      <span>Success</span>
                    </span>
                  </Show>
                </div>
              </div>
              <Show
                when={!shell().isEmpty}
                fallback={
                  <div class="font-mono text-[11.5px] text-subtle italic">(no output)</div>
                }
              >
                <div class="font-mono text-[11.5px] leading-[1.6] overflow-y-auto overflow-x-hidden max-h-60 whitespace-pre-wrap break-words batten-scroll-contain">
                  <For each={shell().text.split(/\r?\n/)}>
                    {(line) => {
                      const tokens = tokenizeShellLine(line);
                      const isHashLine = tokens[0]?.tone === "hash";
                      return (
                        <div class={isHashLine ? "pl-[8ch] -indent-[8ch]" : undefined}>
                          <For each={tokens}>
                            {(token) => (
                              <span class={`batten-shell-tone-${token.tone}`}>{token.text}</span>
                            )}
                          </For>
                        </div>
                      );
                    }}
                  </For>
                  <Show when={props.tool.outputTruncated}>
                    <div class="text-subtle">... output truncated to last 16 KB</div>
                  </Show>
                </div>
              </Show>
            </div>
          )}
        </Show>

        <Show when={isRead() && parsedRead()}>
          {(readData) => (
            <div class="batten-reveal-host batten-thinking-guide pl-3.5 ml-1.5 py-0.5 flex flex-col gap-1.5">
              <div class="flex items-center justify-between gap-3 text-[11.5px] min-w-0">
                <div class="flex items-center gap-2 min-w-0 flex-1">
                  <span class="font-mono text-[11.5px] text-muted truncate" title={displayTarget()}>
                    {shortTarget()}
                  </span>
                  <Show when={readData().rangeLabel}>
                    <span class="text-[11px] text-subtle tabular-nums shrink-0">
                      {readData().rangeLabel}
                    </span>
                  </Show>
                </div>
                <button
                  type="button"
                  aria-label="Copy file content"
                  title="Copy file content"
                  onClick={() => props.onCopy(readData().body)}
                  class="batten-hover-reveal w-6 h-6 rounded-control text-muted hover:bg-surface-hover hover:text-fg flex items-center justify-center shrink-0 transition-colors"
                >
                  <CopyIcon class="w-3 h-3" />
                </button>
              </div>
              <MarkdownBlock
                markdown={buildReadMarkdown(readData().body)}
                class="batten-tool-code batten-scroll-contain"
                loadingLabel="Loading file preview..."
                loadingLines={5}
              />
            </div>
          )}
        </Show>

        <Show when={isEdit() && props.tool.diff}>
          <div class="batten-reveal-host batten-thinking-guide pl-3.5 ml-1.5 py-0.5 flex flex-col gap-1.5">
            <div class="flex items-center justify-between gap-2 text-[11.5px]">
              <div class="flex items-center gap-2 font-mono min-w-0">
                <span class="font-medium text-fg truncate" title={props.tool.diff!.filePath}>
                  {formatDisplayPath(props.tool.diff!.filePath, props.workingDirectory)}
                </span>
                <span class="text-ok shrink-0">+{props.tool.diff!.additions}</span>
                <span class="text-bad shrink-0">-{props.tool.diff!.deletions}</span>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    battenStore.openInspectorTab("diff");
                  }}
                  class="rounded-pill px-2 py-0.5 text-[11px] font-medium text-muted hover:text-fg hover:bg-surface-hover transition-colors"
                >
                  Diff pane
                </button>
                <button
                  type="button"
                  aria-label="Copy patch"
                  title="Copy patch"
                  onClick={() => props.onCopy(props.tool.diff!.patch)}
                  class="batten-hover-reveal w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                >
                  <CopyIcon class="w-3 h-3" />
                </button>
              </div>
            </div>
            <div class="font-mono text-[11.5px] leading-relaxed overflow-x-auto max-h-64 whitespace-pre batten-scroll-contain">
              <For each={props.tool.diff!.patch.split(/\r?\n/).slice(0, 200)}>
                {(line) => {
                  const isMeta =
                    line.startsWith("diff ") ||
                    line.startsWith("index ") ||
                    line.startsWith("---") ||
                    line.startsWith("+++");
                  if (isMeta) {
                    return null;
                  }
                  const isAdd = line.startsWith("+");
                  const isDel = line.startsWith("-");
                  const isHunk = line.startsWith("@@");
                  return (
                    <div
                      class={`px-2 ${
                        isHunk
                          ? "text-info"
                          : isAdd
                            ? "bg-ok/[0.08] text-fg"
                            : isDel
                              ? "bg-bad/[0.08] text-bad"
                              : "text-muted"
                      }`}
                    >
                      {line || " "}
                    </div>
                  );
                }}
              </For>
            </div>
          </div>
        </Show>

        <Show when={isSearch() && props.tool.sources.length > 0}>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-0.5">
            <For each={props.tool.sources}>
              {(source) => (
                <a
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`${source.title} (${source.domain})`}
                  class="rounded-control bg-surface-2/70 hover:bg-surface-hover px-2 py-1.5 flex items-center gap-1.5 text-[11.5px] text-fg transition-colors min-w-0"
                >
                  <span class="w-4 h-4 rounded-[4px] bg-surface text-muted font-mono text-[10px] font-medium flex items-center justify-center shrink-0 uppercase">
                    {source.domain.charAt(0)}
                  </span>
                  <span class="truncate">{source.title}</span>
                </a>
              )}
            </For>
          </div>
        </Show>

        <Show when={!isCommand() && !isEdit() && !isRead() && !isSearch() && props.tool.output.length > 0}>
          <div class="batten-thinking-guide pl-3.5 ml-1.5 py-0.5">
            <pre class="font-mono text-[11.5px] leading-[1.6] text-fg/85 overflow-x-auto max-h-48 whitespace-pre batten-scroll-contain">
              {props.tool.output}
            </pre>
          </div>
        </Show>
      </Show>
    </div>
  );
}
