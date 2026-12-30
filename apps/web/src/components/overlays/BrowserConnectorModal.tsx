import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { upsertMcpServer } from "../../lib/api";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import { battenStore } from "../../state/store";
import { CloseIcon, CopyIcon, GlobeIcon } from "../Icons";

export function BrowserConnectorModal() {
  let dialogRef: HTMLDialogElement | undefined;
  const [installing, setInstalling] = createSignal(false);
  const [errorText, setErrorText] = createSignal<string | null>(null);

  const isConnected = createMemo(() => {
    const servers = battenStore.state.mcpDrift?.unifiedServers ?? [];
    return servers.some(
      (entry) =>
        (entry.serverName.toLowerCase() === "chrome-devtools" ||
          entry.serverName.toLowerCase() === "playwright") &&
        entry.enabled !== false,
    );
  });

  const closeModal = () => {
    setErrorText(null);
    battenStore.setState("browserConnectorModalOpen", false);
  };

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const open = battenStore.state.browserConnectorModalOpen;
    if (open && !dialogRef.open) {
      dialogRef.showModal();
    } else if (!open && dialogRef.open) {
      dialogRef.close();
    }
  });

  onMount(() => {
    if (!dialogRef) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  const handleCopyInspectUrl = () => {
    void navigator.clipboard
      ?.writeText("chrome://inspect/#remote-debugging")
      .then(() => battenStore.showToast("Copied chrome://inspect/#remote-debugging"))
      .catch(() => battenStore.showToast("Could not copy URL"));
  };

  const handleAddChromeMcp = async () => {
    setInstalling(true);
    setErrorText(null);
    try {
      await upsertMcpServer({
        name: "chrome-devtools",
        command: "npx",
        args: ["-y", "chrome-devtools-mcp@latest", "--autoConnect"],
        enabled: true,
      });
      await battenStore.refreshMcp();
      battenStore.showToast("Added chrome-devtools MCP server");
      closeModal();
    } catch (installError) {
      setErrorText(installError instanceof Error ? installError.message : String(installError));
    } finally {
      setInstalling(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onCancel={(event) => {
        event.preventDefault();
        closeModal();
      }}
      class="m-auto w-[min(460px,calc(100vw-32px))] rounded-card border border-line bg-surface p-0 text-fg shadow-glass backdrop:bg-fg/20 backdrop:backdrop-blur-[2px]"
    >
      <div class="p-5 flex flex-col gap-4">
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-8 h-8 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
              <GlobeIcon class="w-4 h-4 text-fg" />
            </div>
            <div class="flex flex-col gap-0.5">
              <h2 class="text-[15px] font-medium tracking-tight text-fg">
                Browser Connector
              </h2>
              <p class="text-[12px] text-muted">
                Optional Chrome connection for logged-in or JS-heavy pages.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close Browser Connector"
            onClick={closeModal}
            class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <p class="text-[12.5px] text-muted leading-relaxed">
          batten never installs browser extensions or connects to your Chrome profile automatically. Follow these two opt-in steps if you want live browser access.
        </p>

        <div class="flex flex-col gap-2.5">
          <div class="rounded-control bg-surface-2/60 p-3 flex flex-col gap-2">
            <div class="flex items-baseline gap-2">
              <span class="font-mono text-[11px] text-muted">1</span>
              <span class="text-[12.5px] font-medium text-fg">
                Enable Remote Debugging in Chrome (144+)
              </span>
            </div>
            <div class="flex items-center justify-between gap-2 pl-4">
              <code class="font-mono text-[11.5px] text-fg/90 truncate">
                chrome://inspect/#remote-debugging
              </code>
              <button
                type="button"
                onClick={handleCopyInspectUrl}
                class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[11.5px] font-medium text-fg flex items-center gap-1 shrink-0 transition-colors"
              >
                <CopyIcon class="w-3 h-3 text-muted" />
                <span>Copy</span>
              </button>
            </div>
          </div>

          <div class="rounded-control bg-surface-2/60 p-3 flex flex-col gap-2">
            <div class="flex items-baseline gap-2">
              <span class="font-mono text-[11px] text-muted">2</span>
              <span class="text-[12.5px] font-medium text-fg">
                Add chrome-devtools MCP server
              </span>
            </div>
            <p class="text-[12px] text-muted pl-4">
              Uses <code class="font-mono text-[11.5px]">chrome-devtools-mcp --autoConnect</code> and asks Chrome permission each time it connects.
            </p>
          </div>
        </div>

        <Show when={errorText()}>
          <div class="text-[12px] text-bad">{errorText()}</div>
        </Show>

        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={closeModal}
            class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 text-[12.5px] font-medium text-fg transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={installing() || isConnected()}
            onClick={() => void handleAddChromeMcp()}
            class="h-8 rounded-pill bg-action text-action-fg disabled:opacity-45 px-4 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
          >
            {isConnected()
              ? "Connected"
              : installing()
                ? "Adding..."
                : "Add chrome-devtools MCP"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
