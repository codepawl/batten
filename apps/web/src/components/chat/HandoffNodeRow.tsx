import { Show } from "solid-js";
import { resolveProjectDisplayDirectory, type SessionNode } from "../../lib/types";
import { basenameOfPath, battenStore } from "../../state/store";
import { ChevronDownIcon, ChevronRightIcon } from "../Icons";

export interface HandoffNodeRowProps {
  node: SessionNode;
  expanded: boolean;
  onToggle: () => void;
  providerDisplayName: (profileId: string | null) => string;
}

export function HandoffNodeRow(props: HandoffNodeRowProps) {
  const sourceId = () => String(props.node.payload["sourceProfileId"] ?? "");
  const targetId = () => String(props.node.payload["targetProfileId"] ?? "");
  const isDirectoryChanged = () => Boolean(props.node.payload["directoryChanged"]);
  const targetDirectory = () => String(props.node.payload["targetDirectory"] ?? "").trim();
  const goal = () => String(props.node.payload["goal"] ?? "").trim();
  const changed = () =>
    Array.isArray(props.node.payload["changedFiles"])
      ? (props.node.payload["changedFiles"] as string[])
      : [];
  const diffSnippet = () => String(props.node.payload["gitDiff"] ?? "");
  const hasUniqueGoal = () => {
    const currentGoal = goal();
    if (!currentGoal) {
      return false;
    }
    const list = battenStore.state.nodes;
    const nodeIndex = list.findIndex((entry) => entry.id === props.node.id);
    const adjacentText = [
      nodeIndex > 0 ? list[nodeIndex - 1] : null,
      nodeIndex >= 0 && nodeIndex + 1 < list.length ? list[nodeIndex + 1] : null,
    ]
      .filter((entry): entry is SessionNode => Boolean(entry && entry.kind === "user_message"))
      .map((entry) => String(entry.payload["text"] ?? "").trim());
    return !adjacentText.includes(currentGoal);
  };
  const hasDetails = () =>
    hasUniqueGoal() || changed().length > 0 || diffSnippet().trim().length > 0;

  return (
    <div class="flex flex-col gap-1.5 py-1">
      <button
        type="button"
        disabled={!hasDetails()}
        aria-expanded={hasDetails() ? props.expanded : undefined}
        data-revealed={props.expanded ? "true" : "false"}
        onClick={() => {
          if (hasDetails()) {
            props.onToggle();
          }
        }}
        class={`batten-reveal-host w-full flex items-center gap-2.5 text-[11.5px] text-muted transition-colors ${
          hasDetails() ? "hover:text-fg cursor-pointer" : "cursor-default"
        }`}
      >
        <span aria-hidden="true" class="flex-1 h-px bg-line/70" />
        <span class="relative inline-flex items-center shrink-0 max-w-[82%]">
          <span class="truncate">
            <Show
              when={isDirectoryChanged()}
              fallback={
                <>
                  Switched from {props.providerDisplayName(sourceId())}
                  <Show when={targetId() && targetId() !== sourceId()}>
                    <span class="text-subtle"> → {props.providerDisplayName(targetId())}</span>
                  </Show>
                </>
              }
            >
              {targetDirectory()
                ? `Moved to ${basenameOfPath(resolveProjectDisplayDirectory(targetDirectory()))}`
                : "Moved workspace folder"}
            </Show>
          </span>
          <Show when={hasDetails()}>
            <span class="batten-hover-reveal absolute left-full top-1/2 -translate-y-1/2 ml-1.5 bg-surface pl-1 pr-1.5 inline-flex items-center gap-0.5 text-subtle whitespace-nowrap">
              <span>Details</span>
              <Show when={props.expanded} fallback={<ChevronRightIcon class="w-3 h-3" />}>
                <ChevronDownIcon class="w-3 h-3" />
              </Show>
            </span>
          </Show>
        </span>
        <span aria-hidden="true" class="flex-1 h-px bg-line/70" />
      </button>
      <Show when={hasDetails() && props.expanded}>
        <div class="batten-thinking-guide pl-3.5 ml-1.5 py-0.5 text-[12px] flex flex-col gap-1.5">
          <Show when={hasUniqueGoal()}>
            <div class="text-fg/85">{goal()}</div>
          </Show>
          <Show when={changed().length > 0}>
            <div class="font-mono text-[11.5px] text-muted">
              Files: {changed().join(", ")}
            </div>
          </Show>
          <Show when={diffSnippet().trim().length > 0}>
            <pre class="font-mono text-[11px] text-fg/85 overflow-x-auto max-h-40 whitespace-pre">
              {diffSnippet().slice(0, 1200)}
            </pre>
          </Show>
        </div>
      </Show>
    </div>
  );
}
