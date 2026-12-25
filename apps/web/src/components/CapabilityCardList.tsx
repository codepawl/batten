import { createMemo, createSignal, For, Show } from "solid-js";
import {
  CAPABILITY_CARD_CATALOG,
  resolveCapabilityStatus,
  type CapabilityCardId,
  type CapabilityIconKind,
} from "../lib/capability-cards";
import { battenStore } from "../state/store";
import {
  CloseIcon,
  GlobeIcon,
  PlugIcon,
  SearchIcon,
  ServerIcon,
  SparkleIcon,
} from "./Icons";

const DISMISSED_STORAGE_PREFIX = "batten-dismissed-capabilities:";

function readDismissedMap(threadId: string | null): Record<string, boolean> {
  if (!threadId || typeof sessionStorage === "undefined") {
    return {};
  }
  try {
    const raw = sessionStorage.getItem(`${DISMISSED_STORAGE_PREFIX}${threadId}`);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function writeDismissedMap(threadId: string | null, map: Record<string, boolean>): void {
  if (!threadId || typeof sessionStorage === "undefined") {
    return;
  }
  try {
    sessionStorage.setItem(`${DISMISSED_STORAGE_PREFIX}${threadId}`, JSON.stringify(map));
  } catch {
    // Ignore storage quota issues.
  }
}

function CapabilityIcon(props: { kind: CapabilityIconKind }) {
  return (
    <div class="w-8 h-8 rounded-control bg-surface-2 flex items-center justify-center shrink-0 text-fg/85">
      <Show when={props.kind === "search"}>
        <SearchIcon class="w-4 h-4" />
      </Show>
      <Show when={props.kind === "server"}>
        <ServerIcon class="w-4 h-4" />
      </Show>
      <Show when={props.kind === "sparkle"}>
        <SparkleIcon class="w-4 h-4" />
      </Show>
      <Show when={props.kind === "globe"}>
        <GlobeIcon class="w-4 h-4" />
      </Show>
      <Show when={props.kind === "plug"}>
        <PlugIcon class="w-4 h-4" />
      </Show>
    </div>
  );
}

export function CapabilityCardList(props: {
  capabilityIds: CapabilityCardId[];
  threadId: string | null;
}) {
  const [dismissed, setDismissed] = createSignal<Record<string, boolean>>(
    readDismissedMap(props.threadId),
  );
  const [busyId, setBusyId] = createSignal<CapabilityCardId | null>(null);

  const visibleIds = createMemo(() => {
    const hidden = dismissed();
    return props.capabilityIds.filter((id) => !hidden[id]);
  });

  const statusContext = createMemo(() => {
    const servers = battenStore.state.mcpDrift?.unifiedServers ?? [];
    const enabledNames = servers
      .filter((entry) => entry.enabled !== false)
      .map((entry) => entry.serverName);
    return {
      webSearchProvider: battenStore.state.settings.webSearchProvider,
      searxngUrl: battenStore.state.settings.searxngUrl,
      configuredKeys: battenStore.state.webSearchStatus?.configuredKeys,
      enabledMcpServerNames: enabledNames,
    };
  });

  const handleDismiss = (id: CapabilityCardId) => {
    const next = { ...dismissed(), [id]: true };
    setDismissed(next);
    writeDismissedMap(props.threadId, next);
  };

  const handleAction = async (id: CapabilityCardId) => {
    if (id === "tavily_search") {
      battenStore.setState("settingsScrollTarget", "web-search:tavily");
      battenStore.openSettings("mcp");
      return;
    }
    if (id === "searxng_search") {
      battenStore.setState("settingsScrollTarget", "web-search:searxng");
      battenStore.openSettings("mcp");
      return;
    }
    if (id === "exa_mcp") {
      setBusyId(id);
      try {
        await battenStore.updateSettings({ webSearchProvider: "exa_mcp" });
        await battenStore.refreshWebSearchStatus();
        battenStore.showToast("Enabled Exa MCP web search");
      } finally {
        setBusyId(null);
      }
      return;
    }
    if (id === "browser_connector") {
      battenStore.setState("browserConnectorModalOpen", true);
      return;
    }
    battenStore.openSettings("mcp");
  };

  return (
    <Show when={visibleIds().length > 0}>
      <div
        data-capability-cards="true"
        class="flex flex-col gap-2 my-2"
      >
        <For each={visibleIds()}>
          {(id) => {
            const spec = () => CAPABILITY_CARD_CATALOG[id];
            const status = () => resolveCapabilityStatus(id, statusContext());
            const isBusy = () => busyId() === id;
            return (
              <div
                data-capability-card={id}
                class="group rounded-card border border-line bg-surface px-3.5 py-2.5 flex items-center justify-between gap-3"
              >
                <div class="flex items-center gap-3 min-w-0 flex-1">
                  <CapabilityIcon kind={spec().icon} />
                  <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                    <span class="text-[13px] font-medium text-fg leading-snug truncate">
                      {spec().title}
                    </span>
                    <span class="text-[12px] text-muted leading-snug">
                      {spec().description}
                    </span>
                  </div>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={status().connected || isBusy()}
                    onClick={() => void handleAction(id)}
                    class={`h-7 rounded-pill px-3.5 text-[12px] font-medium whitespace-nowrap transition-opacity ${
                      status().connected
                        ? "bg-surface-2 text-muted cursor-default"
                        : "bg-action text-action-fg hover:opacity-90 disabled:opacity-50"
                    }`}
                  >
                    {status().connected
                      ? status().statusLabel
                      : isBusy()
                        ? "Saving..."
                        : spec().actionLabel}
                  </button>
                  <button
                    type="button"
                    aria-label={`Dismiss ${spec().title}`}
                    onClick={() => handleDismiss(id)}
                    class="w-6 h-6 rounded-pill text-subtle hover:text-fg hover:bg-surface-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 flex items-center justify-center transition-opacity"
                  >
                    <CloseIcon class="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          }}
        </For>
      </div>
    </Show>
  );
}
