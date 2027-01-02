import { createEffect, onCleanup, Show } from "solid-js";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import { battenStore } from "../../state/store";
import { FolderIcon, GlobeIcon, TerminalIcon } from "../Icons";
import { MasterDetailDialog } from "../MasterDetailDialog";
import { SwitchPill } from "./SettingsPrimitives";
import {
  createMcpModalController,
  type McpModalController,
} from "./mcp-modal-controller";

export { createMcpModalController, type McpModalController };

export function McpServerModal(props: { controller: McpModalController }) {
  let mcpDialogRef: HTMLDialogElement | undefined;
  let mcpNameInputRef: HTMLInputElement | undefined;
  let presetInputRef: HTMLInputElement | undefined;

  createEffect(() => {
    if (!mcpDialogRef) {
      return;
    }
    if (props.controller.mcpModalOpen()) {
      if (!mcpDialogRef.open) {
        mcpDialogRef.showModal();
      }
      queueMicrotask(() => {
        if (props.controller.activePreset()) {
          presetInputRef?.focus();
        } else {
          mcpNameInputRef?.focus();
        }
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
  const canPickDesktopFolder = () =>
    typeof window !== "undefined" && typeof window.battenDesktop?.pickFolders === "function";

  return (
    <MasterDetailDialog
      dialogRef={(element) => {
        mcpDialogRef = element;
      }}
      ariaLabel={
        c.activePreset()
          ? `Connect ${c.activePreset()!.label}`
          : c.editingMcpName()
            ? `Edit ${c.editingMcpName()}`
            : "Add MCP server"
      }
      title={
        c.activePreset()
          ? `Connect ${c.activePreset()!.label}`
          : c.mcpFormTransport() === "stdio"
            ? "Stdio command"
            : "HTTP URL"
      }
      subtitle={
        c.activePreset()
          ? c.activePreset()!.description
          : `Saved to ${battenStore.state.mcpDrift?.canonicalPath ?? "~/.batten/mcp.json"} and hot-reloaded automatically.`
      }
      headerLeading={
        c.mcpFormTransport() === "stdio" ? (
          <TerminalIcon class="w-4 h-4 text-fg shrink-0" />
        ) : (
          <GlobeIcon class="w-4 h-4 text-fg shrink-0" />
        )
      }
      sidebarWidthClass="sm:w-[192px]"
      dialogSizeClass="w-[660px] sm:h-[490px]"
      onClose={() => c.closeMcpModal()}
      sidebar={
        <>
          <div class="px-2 pb-0.5 text-[13px] font-medium text-fg hidden sm:block">
            {c.activePreset()
              ? "Quick setup"
              : c.editingMcpName()
                ? "Edit server"
                : "Add MCP server"}
          </div>
          <div class="flex sm:flex-col gap-1 sm:gap-0.5 shrink-0">
            <span class="hidden sm:block px-2 pb-1 text-[11px] font-medium text-subtle">
              Transport
            </span>
            <button
              type="button"
              disabled={Boolean(c.activePreset())}
              aria-pressed={c.mcpFormTransport() === "stdio"}
              onClick={() => {
                c.setMcpFormTransport("stdio");
                c.setMcpFormError(null);
              }}
              class={`w-auto sm:w-full px-2.5 py-1.5 rounded-control flex items-center gap-2 text-[12.5px] whitespace-nowrap transition-colors text-left disabled:opacity-60 ${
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
              disabled={Boolean(c.activePreset())}
              aria-pressed={c.mcpFormTransport() === "http"}
              onClick={() => {
                c.setMcpFormTransport("http");
                c.setMcpFormError(null);
              }}
              class={`w-auto sm:w-full px-2.5 py-1.5 rounded-control flex items-center gap-2 text-[12.5px] whitespace-nowrap transition-colors text-left disabled:opacity-60 ${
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
          {(message) => (
            <div class="text-bad truncate" title={message()}>
              {message()}
            </div>
          )}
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
            {c.savingMcp() ? "Connecting..." : c.activePreset() ? "Connect" : "Save"}
          </button>
        </>
      }
    >
      <Show
        when={c.activePreset()}
        fallback={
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
                class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[16px] sm:text-[12.5px] text-fg disabled:opacity-60 focus:outline-none focus:border-fg"
              />
              <Show when={c.mcpFormTouched() && c.mcpNameError()}>
                {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
              </Show>
            </div>

            <Show
              when={c.mcpFormTransport() === "stdio"}
              fallback={
                <>
                  <div class="flex flex-col gap-1.5">
                    <label for="mcp-url-input" class="text-[12px] font-medium text-muted">
                      Endpoint URL
                    </label>
                    <input
                      id="mcp-url-input"
                      type="url"
                      required
                      aria-invalid={Boolean(
                        (c.mcpFormTouched() || c.mcpFormUrl().trim().length > 0) && c.mcpUrlError(),
                      )}
                      value={c.mcpFormUrl()}
                      placeholder="https://mcp.example.com/mcp"
                      onInput={(event) => {
                        c.setMcpFormUrl(event.currentTarget.value);
                        c.setMcpFormTouched(true);
                        c.setMcpFormError(null);
                      }}
                      onBlur={() => c.setMcpFormTouched(true)}
                      class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[16px] sm:text-[12.5px] text-fg focus:outline-none focus:border-fg"
                    />
                    <Show
                      when={
                        (c.mcpFormTouched() || c.mcpFormUrl().trim().length > 0) && c.mcpUrlError()
                      }
                    >
                      {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
                    </Show>
                  </div>

                  <div class="flex flex-col gap-1.5">
                    <label for="mcp-bearer-input" class="text-[12px] font-medium text-muted">
                      Bearer token (optional)
                    </label>
                    <input
                      id="mcp-bearer-input"
                      type="password"
                      autocomplete="off"
                      value={c.mcpFormBearerToken()}
                      placeholder="Paste API key or personal access token"
                      onInput={(event) => c.setMcpFormBearerToken(event.currentTarget.value)}
                      class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[16px] sm:text-[12.5px] text-fg focus:outline-none focus:border-fg"
                    />
                  </div>

                  <details class="group">
                    <summary class="list-none [&::-webkit-details-marker]:hidden inline-flex items-center gap-1.5 cursor-pointer select-none text-[12px] font-medium text-muted hover:text-fg py-0.5">
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.6"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        class="w-3.5 h-3.5 shrink-0 transition-transform duration-150 group-open:rotate-90"
                        aria-hidden="true"
                      >
                        <path d="M6 4l4 4-4 4" />
                      </svg>
                      <span>Custom HTTP headers (optional)</span>
                    </summary>
                    <div class="mt-1.5 flex flex-col gap-1">
                      <textarea
                        id="mcp-headers-input"
                        aria-label="Custom HTTP headers"
                        rows={2}
                        value={c.mcpFormHeaders()}
                        placeholder="X-Workspace-Id: your_workspace"
                        onInput={(event) => c.setMcpFormHeaders(event.currentTarget.value)}
                        class="rounded-control border border-line bg-surface px-3 py-2 font-mono text-[16px] sm:text-[12px] text-fg focus:outline-none focus:border-fg resize-y"
                      />
                    </div>
                  </details>
                </>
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
                  class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[16px] sm:text-[12.5px] text-fg focus:outline-none focus:border-fg"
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
                  class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[16px] sm:text-[12.5px] text-fg focus:outline-none focus:border-fg"
                />
              </div>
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
                  class="rounded-control border border-line bg-surface px-3 py-2 font-mono text-[16px] sm:text-[12px] text-fg focus:outline-none focus:border-fg resize-y"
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
        }
      >
        {(preset) => (
          <div class="flex flex-col gap-3.5">
            <div class="flex flex-col gap-1.5">
              <label for="mcp-preset-input" class="text-[12px] font-medium text-fg">
                {preset().inputLabel ?? "Configuration value"}
              </label>
              <div class="flex items-center gap-2">
                <input
                  ref={presetInputRef}
                  id="mcp-preset-input"
                  type={preset().setupKind === "token" ? "password" : "text"}
                  autocomplete="off"
                  required
                  aria-invalid={Boolean(c.mcpFormTouched() && c.presetInputError())}
                  value={c.presetValue()}
                  placeholder={preset().inputPlaceholder ?? ""}
                  onInput={(event) => {
                    c.setPresetValue(event.currentTarget.value);
                    c.setMcpFormTouched(true);
                    c.setMcpFormError(null);
                  }}
                  class="flex-1 min-w-0 h-9 rounded-control border border-line bg-surface px-3 font-mono text-[16px] sm:text-[12.5px] text-fg focus:outline-none focus:border-fg"
                />
                <Show when={preset().setupKind === "folder" && canPickDesktopFolder()}>
                  <button
                    type="button"
                    onClick={() => void c.pickPresetFolder()}
                    class="h-9 rounded-control border border-line bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap transition-colors"
                  >
                    <FolderIcon class="w-3.5 h-3.5 shrink-0" />
                    <span>Choose folder</span>
                  </button>
                </Show>
              </div>
              <Show when={preset().inputHint}>
                {(hint) => <p class="text-[11.5px] text-muted leading-snug">{hint()}</p>}
              </Show>
              <Show when={c.mcpFormTouched() && c.presetInputError()}>
                {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
              </Show>
            </div>

            <details class="group rounded-control bg-surface-2/50 px-3 py-2">
              <summary class="list-none [&::-webkit-details-marker]:hidden inline-flex items-center gap-1.5 cursor-pointer select-none text-[12px] font-medium text-muted hover:text-fg">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  class="w-3.5 h-3.5 shrink-0 transition-transform duration-150 group-open:rotate-90"
                  aria-hidden="true"
                >
                  <path d="M6 4l4 4-4 4" />
                </svg>
                <span>Server details</span>
              </summary>
              <div class="mt-2.5 flex flex-col gap-2 text-[11.5px]">
                <div class="flex flex-col gap-1">
                  <label for="mcp-preset-name" class="text-muted font-medium">
                    Server name
                  </label>
                  <input
                    id="mcp-preset-name"
                    type="text"
                    value={c.mcpFormName()}
                    onInput={(event) => c.setMcpFormName(event.currentTarget.value)}
                    class="h-8 rounded-control border border-line bg-surface px-2.5 font-mono text-[16px] sm:text-[12px] text-fg focus:outline-none focus:border-fg"
                  />
                </div>
                <div class="flex items-center justify-between gap-2 text-muted">
                  <span>Transport</span>
                  <span class="font-mono text-fg">{preset().transport}</span>
                </div>
                <Show when={preset().defaultUrl}>
                  {(url) => (
                    <div class="flex items-center justify-between gap-2 text-muted">
                      <span>Endpoint</span>
                      <span class="font-mono text-fg truncate">{url()}</span>
                    </div>
                  )}
                </Show>
                <Show when={preset().defaultArgs}>
                  {(args) => (
                    <div class="flex items-center justify-between gap-2 text-muted">
                      <span>Package</span>
                      <span class="font-mono text-fg truncate">{args().join(" ")}</span>
                    </div>
                  )}
                </Show>
              </div>
            </details>
          </div>
        )}
      </Show>
    </MasterDetailDialog>
  );
}
