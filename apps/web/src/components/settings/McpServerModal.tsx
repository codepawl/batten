import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { upsertMcpServer } from "../../lib/api";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import type { McpUnifiedServerEntry } from "../../lib/types";
import { battenStore } from "../../state/store";
import { GlobeIcon, TerminalIcon } from "../Icons";
import { MasterDetailDialog } from "../MasterDetailDialog";
import { SwitchPill, validateHttpUrl } from "./SettingsPrimitives";

function parseEnvLines(raw: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex > 0) {
      const key = trimmed.slice(0, separatorIndex).trim();
      const value = trimmed.slice(separatorIndex + 1).trim();
      if (key) {
        env[key] = value;
      }
    }
  }
  return env;
}

export function createMcpModalController() {
  const [mcpModalOpen, setMcpModalOpen] = createSignal(false);
  const [editingMcpName, setEditingMcpName] = createSignal<string | null>(null);
  const [mcpFormName, setMcpFormName] = createSignal("");
  const [mcpFormTransport, setMcpFormTransport] = createSignal<"stdio" | "http">("stdio");
  const [mcpFormCommand, setMcpFormCommand] = createSignal("");
  const [mcpFormArgs, setMcpFormArgs] = createSignal("");
  const [mcpFormUrl, setMcpFormUrl] = createSignal("");
  const [mcpFormEnv, setMcpFormEnv] = createSignal("");
  const [mcpFormEnabled, setMcpFormEnabled] = createSignal(true);
  const [mcpFormTouched, setMcpFormTouched] = createSignal(false);
  const [mcpFormError, setMcpFormError] = createSignal<string | null>(null);
  const [savingMcp, setSavingMcp] = createSignal(false);

  const openAddMcpModal = () => {
    setEditingMcpName(null);
    setMcpFormName("");
    setMcpFormTransport("stdio");
    setMcpFormCommand("");
    setMcpFormArgs("");
    setMcpFormUrl("");
    setMcpFormEnv("");
    setMcpFormEnabled(true);
    setMcpFormTouched(false);
    setMcpFormError(null);
    setMcpModalOpen(true);
  };

  const openEditMcpModal = (entry: McpUnifiedServerEntry) => {
    setEditingMcpName(entry.inCanonical ? entry.serverName : null);
    setMcpFormName(entry.serverName);
    setMcpFormTransport(entry.transport ?? (entry.url ? "http" : "stdio"));
    setMcpFormCommand(entry.command ?? "");
    setMcpFormArgs((entry.args ?? []).join(" "));
    setMcpFormUrl(entry.url ?? "");
    setMcpFormEnv("");
    setMcpFormEnabled(entry.enabled !== false);
    setMcpFormTouched(false);
    setMcpFormError(null);
    setMcpModalOpen(true);
  };

  const closeMcpModal = () => {
    setMcpModalOpen(false);
    setMcpFormTouched(false);
    setMcpFormError(null);
  };

  const mcpNameError = createMemo(() =>
    mcpFormName().trim().length === 0 ? "Server name is required." : null,
  );

  const mcpCommandError = createMemo(() =>
    mcpFormTransport() === "stdio" && mcpFormCommand().trim().length === 0
      ? "Command is required."
      : null,
  );

  const mcpUrlError = createMemo(() =>
    mcpFormTransport() === "http" ? validateHttpUrl(mcpFormUrl(), "Endpoint URL") : null,
  );

  const canSubmitMcpForm = createMemo(
    () => !mcpNameError() && !mcpCommandError() && !mcpUrlError(),
  );

  const handleSaveMcp = async () => {
    setMcpFormTouched(true);
    const firstError = mcpNameError() ?? mcpCommandError() ?? mcpUrlError();
    if (firstError) {
      setMcpFormError(firstError);
      return;
    }
    const cleanName = mcpFormName().trim();
    const transport = mcpFormTransport();
    const cleanCommand = mcpFormCommand().trim();
    const cleanUrl = mcpFormUrl().trim();
    const argsList = mcpFormArgs().trim().split(/\s+/).filter(Boolean);
    const envMap = transport === "stdio" ? parseEnvLines(mcpFormEnv()) : {};
    setMcpFormError(null);
    setSavingMcp(true);
    try {
      const response = await upsertMcpServer({
        name: cleanName,
        ...(transport === "stdio"
          ? { command: cleanCommand, args: argsList }
          : { url: cleanUrl }),
        ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
        enabled: mcpFormEnabled(),
      });
      battenStore.setState("mcpDrift", response.report);
      battenStore.showToast(
        editingMcpName() ? `Updated ${cleanName}` : `Added ${cleanName}`,
      );
      closeMcpModal();
    } catch (error) {
      setMcpFormError(error instanceof Error ? error.message : "Failed to save MCP server");
    } finally {
      setSavingMcp(false);
    }
  };

  return {
    mcpModalOpen,
    editingMcpName,
    mcpFormName,
    setMcpFormName,
    mcpFormTransport,
    setMcpFormTransport,
    mcpFormCommand,
    setMcpFormCommand,
    mcpFormArgs,
    setMcpFormArgs,
    mcpFormUrl,
    setMcpFormUrl,
    mcpFormEnv,
    setMcpFormEnv,
    mcpFormEnabled,
    setMcpFormEnabled,
    mcpFormTouched,
    setMcpFormTouched,
    mcpFormError,
    setMcpFormError,
    savingMcp,
    mcpNameError,
    mcpCommandError,
    mcpUrlError,
    canSubmitMcpForm,
    openAddMcpModal,
    openEditMcpModal,
    closeMcpModal,
    handleSaveMcp,
  };
}

export type McpModalController = ReturnType<typeof createMcpModalController>;

export function McpServerModal(props: { controller: McpModalController }) {
  let mcpDialogRef: HTMLDialogElement | undefined;
  let mcpNameInputRef: HTMLInputElement | undefined;

  createEffect(() => {
    if (!mcpDialogRef) {
      return;
    }
    if (props.controller.mcpModalOpen()) {
      if (!mcpDialogRef.open) {
        mcpDialogRef.showModal();
      }
      queueMicrotask(() => {
        mcpNameInputRef?.focus();
      });
    } else if (mcpDialogRef.open) {
      mcpDialogRef.close();
    }
  });

  createEffect(() => {
    if (!mcpDialogRef || !props.controller.mcpModalOpen()) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(mcpDialogRef, props.controller.closeMcpModal);
    onCleanup(cleanup);
  });

  const c = props.controller;

  return (
    <MasterDetailDialog
      dialogRef={(element) => {
        mcpDialogRef = element;
      }}
      ariaLabel={c.editingMcpName() ? `Edit ${c.editingMcpName()}` : "Add MCP server"}
      title={c.mcpFormTransport() === "stdio" ? "Stdio command" : "HTTP URL"}
      subtitle={`Saved to ${battenStore.state.mcpDrift?.canonicalPath ?? "~/.batten/mcp.json"} and hot-reloaded automatically.`}
      headerLeading={
        c.mcpFormTransport() === "stdio" ? (
          <TerminalIcon class="w-4 h-4 text-fg shrink-0" />
        ) : (
          <GlobeIcon class="w-4 h-4 text-fg shrink-0" />
        )
      }
      sidebarWidthClass="sm:w-[192px]"
      dialogSizeClass="w-[660px] sm:h-[460px]"
      onClose={() => c.closeMcpModal()}
      sidebar={
        <>
          <div class="px-2 pb-0.5 text-[13px] font-medium text-fg hidden sm:block">
            {c.editingMcpName() ? "Edit server" : "Add MCP server"}
          </div>
          <div class="flex sm:flex-col gap-1 sm:gap-0.5 shrink-0">
            <span class="hidden sm:block px-2 pb-1 text-[11px] font-medium text-subtle">
              Transport
            </span>
            <button
              type="button"
              aria-pressed={c.mcpFormTransport() === "stdio"}
              onClick={() => {
                c.setMcpFormTransport("stdio");
                c.setMcpFormError(null);
              }}
              class={`w-auto sm:w-full px-2.5 py-1.5 rounded-control flex items-center gap-2 text-[12.5px] whitespace-nowrap transition-colors text-left ${
                c.mcpFormTransport() === "stdio"
                  ? "bg-surface text-fg font-medium shadow-viewport"
                  : "text-muted hover:text-fg hover:bg-surface-hover"
              }`}
            >
              <TerminalIcon class="w-3.5 h-3.5 shrink-0" />
              <span>Stdio command</span>
            </button>
            <button
              type="button"
              aria-pressed={c.mcpFormTransport() === "http"}
              onClick={() => {
                c.setMcpFormTransport("http");
                c.setMcpFormError(null);
              }}
              class={`w-auto sm:w-full px-2.5 py-1.5 rounded-control flex items-center gap-2 text-[12.5px] whitespace-nowrap transition-colors text-left ${
                c.mcpFormTransport() === "http"
                  ? "bg-surface text-fg font-medium shadow-viewport"
                  : "text-muted hover:text-fg hover:bg-surface-hover"
              }`}
            >
              <GlobeIcon class="w-3.5 h-3.5 shrink-0" />
              <span>HTTP URL</span>
            </button>
          </div>
        </>
      }
      footerLeading={
        <Show when={c.mcpFormError()}>
          {(message) => <div class="text-bad truncate" title={message()}>{message()}</div>}
        </Show>
      }
      footerActions={
        <>
          <button
            type="button"
            onClick={() => c.closeMcpModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12.5px] font-medium transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={c.savingMcp() || !c.canSubmitMcpForm()}
            onClick={() => void c.handleSaveMcp()}
            class="rounded-pill bg-action text-action-fg disabled:opacity-50 px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
          >
            {c.savingMcp() ? "Saving..." : "Save"}
          </button>
        </>
      }
    >
      <div class="flex flex-col gap-3">
        <div class="flex flex-col gap-1.5">
          <label for="mcp-name-input" class="text-[12px] font-medium text-muted">
            Server name
          </label>
          <input
            ref={mcpNameInputRef}
            id="mcp-name-input"
            type="text"
            required
            disabled={Boolean(c.editingMcpName())}
            aria-invalid={Boolean(c.mcpFormTouched() && c.mcpNameError())}
            value={c.mcpFormName()}
            placeholder="e.g. context7"
            onInput={(event) => {
              c.setMcpFormName(event.currentTarget.value);
              c.setMcpFormTouched(true);
              c.setMcpFormError(null);
            }}
            onBlur={() => c.setMcpFormTouched(true)}
            class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg disabled:opacity-60 focus:outline-none focus:border-fg"
          />
          <Show when={c.mcpFormTouched() && c.mcpNameError()}>
            {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
          </Show>
        </div>

        <Show
          when={c.mcpFormTransport() === "stdio"}
          fallback={
            <div class="flex flex-col gap-1.5">
              <label for="mcp-url-input" class="text-[12px] font-medium text-muted">
                Endpoint URL
              </label>
              <input
                id="mcp-url-input"
                type="url"
                required
                aria-invalid={Boolean((c.mcpFormTouched() || c.mcpFormUrl().trim().length > 0) && c.mcpUrlError())}
                value={c.mcpFormUrl()}
                placeholder="https://mcp.example.com/sse"
                onInput={(event) => {
                  c.setMcpFormUrl(event.currentTarget.value);
                  c.setMcpFormTouched(true);
                  c.setMcpFormError(null);
                }}
                onBlur={() => c.setMcpFormTouched(true)}
                class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
              />
              <Show when={(c.mcpFormTouched() || c.mcpFormUrl().trim().length > 0) && c.mcpUrlError()}>
                {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
              </Show>
            </div>
          }
        >
          <div class="flex flex-col gap-1.5">
            <label for="mcp-command-input" class="text-[12px] font-medium text-muted">
              Command
            </label>
            <input
              id="mcp-command-input"
              type="text"
              required
              aria-invalid={Boolean(c.mcpFormTouched() && c.mcpCommandError())}
              value={c.mcpFormCommand()}
              placeholder="npx.cmd"
              onInput={(event) => {
                c.setMcpFormCommand(event.currentTarget.value);
                c.setMcpFormTouched(true);
                c.setMcpFormError(null);
              }}
              onBlur={() => c.setMcpFormTouched(true)}
              class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
            />
            <Show when={c.mcpFormTouched() && c.mcpCommandError()}>
              {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
            </Show>
          </div>
          <div class="flex flex-col gap-1.5">
            <label for="mcp-args-input" class="text-[12px] font-medium text-muted">
              Arguments (space-separated)
            </label>
            <input
              id="mcp-args-input"
              type="text"
              value={c.mcpFormArgs()}
              placeholder="-y @upstash/context7-mcp"
              onInput={(event) => c.setMcpFormArgs(event.currentTarget.value)}
              class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
            />
          </div>
        </Show>

        <Show
          when={c.mcpFormTransport() === "stdio"}
          fallback={
            <p class="text-[12px] text-muted">
              Environment variables apply to stdio servers only.
            </p>
          }
        >
          <div class="flex flex-col gap-1.5">
            <label for="mcp-env-input" class="text-[12px] font-medium text-muted">
              Environment variables (optional, KEY=VALUE per line)
            </label>
            <textarea
              id="mcp-env-input"
              rows={2}
              value={c.mcpFormEnv()}
              placeholder="API_KEY=your_value"
              onInput={(event) => c.setMcpFormEnv(event.currentTarget.value)}
              class="rounded-control border border-line bg-surface px-3 py-2 font-mono text-[12px] text-fg focus:outline-none focus:border-fg resize-y"
            />
          </div>
        </Show>

        <div class="flex items-center justify-between gap-3 pt-1">
          <span class="text-[12.5px] text-fg">Enabled</span>
          <SwitchPill
            checked={c.mcpFormEnabled()}
            label="Enable MCP server"
            onToggle={() => c.setMcpFormEnabled((previous) => !previous)}
          />
        </div>
      </div>
    </MasterDetailDialog>
  );
}
