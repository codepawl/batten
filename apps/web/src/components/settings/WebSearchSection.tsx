import type { WebSearchProvider } from "@batten/protocol";
import { createSignal, onMount, Show } from "solid-js";
import {
  fetchWebSearchStatus,
  saveProviderSecret,
  type WebSearchStatusResponse,
} from "../../lib/api";
import { battenStore } from "../../state/store";
import { SelectControl } from "../SelectControl";
import { SettingsRow, SettingsSection } from "./SettingsPrimitives";

export type PendingWebSearchKeyTarget =
  | "tavily"
  | "exa"
  | "perplexity"
  | "brave"
  | "searxng"
  | null;

const WEB_SEARCH_KEY_SPECS = {
  tavily: { envKey: "TAVILY_API_KEY" as const, label: "Tavily API key", hint: "1,000 free/mo, no card" },
  exa: { envKey: "EXA_API_KEY" as const, label: "Exa API key", hint: "Semantic & code search" },
  perplexity: { envKey: "PERPLEXITY_API_KEY" as const, label: "Perplexity API key", hint: "Fast snippets" },
  brave: { envKey: "BRAVE_API_KEY" as const, label: "Brave Search API key", hint: "Independent index" },
};

export function WebSearchSection(props: {
  pendingTarget: PendingWebSearchKeyTarget;
  onClearPendingTarget: () => void;
}) {
  const [webSearchStatus, setWebSearchStatus] = createSignal<WebSearchStatusResponse | null>(null);
  const [searxngDraft, setSearxngDraft] = createSignal("");
  const [savingSearxng, setSavingSearxng] = createSignal(false);
  const [webSearchKeyDrafts, setWebSearchKeyDrafts] = createSignal<Record<string, string>>({});
  const [savingWebSearchKey, setSavingWebSearchKey] = createSignal<string | null>(null);

  const refreshWebSearchStatus = async () => {
    try {
      const report = await fetchWebSearchStatus();
      setWebSearchStatus(report);
      battenStore.setState("webSearchStatus", report);
      setSearxngDraft(report.searxngUrl ?? "");
    } catch {
      // Keep prior status on transient network failure.
    }
  };

  onMount(() => {
    void refreshWebSearchStatus();
  });

  const handleSaveSearxngUrl = async () => {
    setSavingSearxng(true);
    try {
      const trimmed = searxngDraft().trim();
      await battenStore.updateSettings({ searxngUrl: trimmed.length > 0 ? trimmed : null });
      await refreshWebSearchStatus();
      battenStore.showToast(trimmed ? "Saved SearXNG URL" : "Cleared SearXNG URL");
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to save SearXNG URL");
    } finally {
      setSavingSearxng(false);
    }
  };

  const handleSaveWebSearchKey = async (
    envKey: "TAVILY_API_KEY" | "EXA_API_KEY" | "PERPLEXITY_API_KEY" | "BRAVE_API_KEY",
  ) => {
    const value = (webSearchKeyDrafts()[envKey] ?? "").trim();
    if (!value) {
      return;
    }
    setSavingWebSearchKey(envKey);
    try {
      await saveProviderSecret(envKey, value);
      setWebSearchKeyDrafts((previous) => ({ ...previous, [envKey]: "" }));
      await refreshWebSearchStatus();
      battenStore.showToast(`Saved ${envKey}`);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : `Failed to save ${envKey}`);
    } finally {
      setSavingWebSearchKey(null);
    }
  };

  const activeConfigBackend = () =>
    props.pendingTarget ?? battenStore.state.settings.webSearchProvider ?? "auto";

  const selectedKeySpec = () => {
    const backend = activeConfigBackend();
    if (
      backend === "tavily" ||
      backend === "exa" ||
      backend === "perplexity" ||
      backend === "brave"
    ) {
      return WEB_SEARCH_KEY_SPECS[backend];
    }
    return null;
  };

  return (
    <SettingsSection
      id="batten-web-search-section"
      title="Web search"
      subtitle="Default Auto uses a zero-key 3-engine router (Brave HTML, DuckDuckGo, Bing RSS) with 15m cooldown failover, or promotes any configured key or SearXNG instance."
    >
      <SettingsRow
        title="Search provider"
        description={(() => {
          const status = webSearchStatus();
          const bridgeNote = status?.desktopBridgeConnected
            ? " Desktop Chromium TLS & SPA fallback active."
            : "";
          if (battenStore.state.settings.webSearchProvider === "auto" && status) {
            const resolvedLabel =
              status.resolvedProvider === "free_router"
                ? "3-engine free router"
                : status.resolvedProvider;
            return `Active backend: ${resolvedLabel}.${bridgeNote}`;
          }
          return `Applies immediately to new turns without restarting.${bridgeNote}`;
        })()}
      >
        <SelectControl
          ariaLabel="Web search provider"
          value={battenStore.state.settings.webSearchProvider ?? "auto"}
          onChange={(value) => {
            props.onClearPendingTarget();
            void battenStore
              .updateSettings({ webSearchProvider: value as WebSearchProvider })
              .then(() => refreshWebSearchStatus());
          }}
          options={[
            { value: "auto", label: "Auto (3-engine free or saved key)" },
            { value: "exa_mcp", label: "Exa MCP (zero-key)" },
            { value: "brave_html", label: "Brave HTML (free)" },
            { value: "duckduckgo", label: "DuckDuckGo (free)" },
            { value: "bing_rss", label: "Bing RSS (free)" },
            { value: "tavily", label: "Tavily (API key)" },
            { value: "exa", label: "Exa (API key)" },
            { value: "perplexity", label: "Perplexity (API key)" },
            { value: "brave", label: "Brave Search (API key)" },
            { value: "searxng", label: "SearXNG (local)" },
            { value: "disabled", label: "Disabled" },
          ]}
        />
      </SettingsRow>

      <Show when={activeConfigBackend() === "searxng"}>
        <SettingsRow
          title="SearXNG base URL"
          description="Self-hosted endpoint (for example http://127.0.0.1:8080)."
        >
          <div class="flex items-center gap-2 w-full sm:w-auto">
            <input
              type="url"
              value={searxngDraft()}
              onInput={(event) => setSearxngDraft(event.currentTarget.value)}
              placeholder="http://127.0.0.1:8080"
              class="h-8 w-full sm:w-56 rounded-control border border-line bg-surface px-2.5 text-[12.5px] font-mono text-fg placeholder:text-subtle outline-none focus:border-fg/40"
            />
            <button
              type="button"
              disabled={
                savingSearxng() ||
                searxngDraft().trim() === (battenStore.state.settings.searxngUrl ?? "").trim()
              }
              onClick={() => void handleSaveSearxngUrl()}
              class="h-8 rounded-pill bg-action text-action-fg disabled:opacity-40 px-3.5 text-[12px] font-medium shrink-0 transition-opacity"
            >
              {savingSearxng() ? "Saving..." : "Save"}
            </button>
          </div>
        </SettingsRow>
      </Show>
      <Show when={selectedKeySpec()}>
        {(spec) => {
          const isConfigured = () =>
            Boolean(webSearchStatus()?.configuredKeys[spec().envKey]);
          const draft = () => webSearchKeyDrafts()[spec().envKey] ?? "";
          const isSaving = () => savingWebSearchKey() === spec().envKey;
          return (
            <SettingsRow
              title={spec().label}
              description={`${spec().hint}. Status: ${isConfigured() ? "Configured" : "Not set"}.`}
            >
              <div class="flex items-center gap-2 w-full sm:w-auto">
                <input
                  type="password"
                  value={draft()}
                  onInput={(event) => {
                    const nextValue = event.currentTarget.value;
                    setWebSearchKeyDrafts((previous) => ({
                      ...previous,
                      [spec().envKey]: nextValue,
                    }));
                  }}
                  placeholder={isConfigured() ? "Replace key..." : spec().envKey}
                  class="h-8 w-full sm:w-56 rounded-control border border-line bg-surface px-2.5 text-[12.5px] font-mono text-fg placeholder:text-subtle outline-none focus:border-fg/40"
                />
                <button
                  type="button"
                  disabled={isSaving() || !draft().trim()}
                  onClick={() => void handleSaveWebSearchKey(spec().envKey)}
                  class="h-8 rounded-pill bg-action text-action-fg disabled:opacity-40 px-3.5 text-[12px] font-medium shrink-0 transition-opacity"
                >
                  {isSaving() ? "Saving..." : "Save"}
                </button>
              </div>
            </SettingsRow>
          );
        }}
      </Show>
    </SettingsSection>
  );
}
