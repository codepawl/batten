import { createEffect, onCleanup, Show } from "solid-js";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import { battenStore } from "../../state/store";
import { MasterDetailDialog } from "../MasterDetailDialog";
import { ProviderLogo } from "../ProviderLogo";
import { SelectControl } from "../SelectControl";
import {
  type ProviderModalController,
  TEMPLATE_PRESETS,
  type TemplateChoice,
} from "./providerModalState";

export function ProviderFormModal(props: { controller: ProviderModalController }) {
  let providerDialogRef: HTMLDialogElement | undefined;
  let providerNameInputRef: HTMLInputElement | undefined;

  createEffect(() => {
    if (!providerDialogRef) {
      return;
    }
    if (props.controller.providerModalOpen()) {
      if (!providerDialogRef.open) {
        providerDialogRef.showModal();
      }
      queueMicrotask(() => {
        providerNameInputRef?.focus();
      });
    } else if (providerDialogRef.open) {
      providerDialogRef.close();
    }
  });

  createEffect(() => {
    if (!providerDialogRef || !props.controller.providerModalOpen()) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(
      providerDialogRef,
      props.controller.closeProviderModal,
    );
    onCleanup(cleanup);
  });

  const c = props.controller;

  return (
    <MasterDetailDialog
      dialogRef={(element) => {
        providerDialogRef = element;
      }}
      titleId="provider-modal-title"
      title={
        c.editingProviderId()
          ? `Edit ${c.editingProviderName() || "provider"}`
          : TEMPLATE_PRESETS[c.templateChoice()].label
      }
      subtitle={
        TEMPLATE_PRESETS[c.templateChoice()].defaultDriver === "native-llm"
          ? TEMPLATE_PRESETS[c.templateChoice()].defaultApiFormat === "anthropic"
            ? "Anthropic Messages HTTP endpoint"
            : "OpenAI-compatible HTTP endpoint"
          : "Local CLI agent subprocess"
      }
      headerLeading={
        <ProviderLogo
          brand={TEMPLATE_PRESETS[c.templateChoice()].brand}
          class="w-4 h-4 text-fg shrink-0"
        />
      }
      dialogSizeClass={c.editingProviderId() ? "w-[540px]" : "w-[700px] sm:h-[500px]"}
      showSidebar={!c.editingProviderId()}
      onClose={() => c.closeProviderModal()}
      sidebar={
        <>
          <div class="px-2 pb-0.5 text-[13px] font-medium text-fg hidden sm:block">
            Add provider
          </div>
          <div class="flex sm:flex-col gap-1 sm:gap-0.5 shrink-0">
            <span
              class="hidden sm:block px-2 pb-1 text-[11px] font-medium text-subtle"
              title="Local CLI coding agent tools run as subprocesses on your machine"
            >
              CLI agents
            </span>
            {(["antigravity", "codex", "claude"] as TemplateChoice[]).map((choice) => (
              <button
                type="button"
                aria-pressed={c.templateChoice() === choice}
                onClick={() => c.selectTemplate(choice)}
                class={`w-auto sm:w-full px-2.5 py-1.5 rounded-control flex items-center gap-2 text-[12.5px] whitespace-nowrap transition-colors text-left ${
                  c.templateChoice() === choice
                    ? "bg-surface text-fg font-medium shadow-viewport"
                    : "text-muted hover:text-fg hover:bg-surface-hover"
                }`}
              >
                <ProviderLogo
                  brand={TEMPLATE_PRESETS[choice].brand}
                  class="w-3.5 h-3.5 shrink-0"
                />
                <span>{TEMPLATE_PRESETS[choice].label}</span>
              </button>
            ))}
          </div>
          <div class="flex sm:flex-col gap-1 sm:gap-0.5 shrink-0">
            <span class="hidden sm:block px-2 pb-1 text-[11px] font-medium text-subtle">
              API &amp; local
            </span>
            {(["openai", "anthropic", "openmath", "local"] as TemplateChoice[]).map((choice) => (
              <button
                type="button"
                aria-pressed={c.templateChoice() === choice}
                onClick={() => c.selectTemplate(choice)}
                class={`w-auto sm:w-full px-2.5 py-1.5 rounded-control flex items-center gap-2 text-[12.5px] whitespace-nowrap transition-colors text-left ${
                  c.templateChoice() === choice
                    ? "bg-surface text-fg font-medium shadow-viewport"
                    : "text-muted hover:text-fg hover:bg-surface-hover"
                }`}
              >
                <ProviderLogo
                  brand={TEMPLATE_PRESETS[choice].brand}
                  class="w-3.5 h-3.5 shrink-0"
                />
                <span>{TEMPLATE_PRESETS[choice].label}</span>
              </button>
            ))}
          </div>
        </>
      }
      footerLeading={
        <>
          <Show when={c.validationError()}>
            {(message) => <div class="text-bad truncate" title={message()}>{message()}</div>}
          </Show>
          <Show when={!c.validationError() && c.testResult()}>
            {(result) => (
              <div
                class={`truncate ${result().ok ? "text-ok" : "text-bad"}`}
                title={result().message}
              >
                {result().message}
              </div>
            )}
          </Show>
        </>
      }
      footerActions={
        <>
          <button
            type="button"
            onClick={() => c.closeProviderModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12.5px] font-medium transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={c.testing() || !c.canSubmitProviderForm()}
            onClick={() => void c.handleTest()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 text-fg px-3.5 py-1.5 text-[12.5px] font-medium transition-colors"
          >
            {c.testing() ? "Testing..." : "Test connection"}
          </button>
          <button
            type="button"
            disabled={c.saving() || c.testing() || !c.canSubmitProviderForm()}
            onClick={() => void c.handleSave()}
            class="rounded-pill bg-action text-action-fg disabled:opacity-50 px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
          >
            {c.saving() ? "Saving..." : "Save"}
          </button>
        </>
      }
    >
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
        <div class="flex flex-col gap-1.5">
          <label for="provider-name-input" class="text-[12px] font-medium text-muted">
            Name
          </label>
          <input
            id="provider-name-input"
            name="batten-provider-name"
            ref={providerNameInputRef}
            type="text"
            required
            aria-invalid={Boolean(c.providerNameError())}
            autocomplete="off"
            spellcheck={false}
            value={c.formName()}
            onInput={(event) => {
              c.setFormName(event.currentTarget.value);
              c.setValidationError(null);
            }}
            class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg"
          />
          <Show when={c.providerNameError()}>
            {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
          </Show>
        </div>
        <div class="flex flex-col gap-1.5">
          <label for="provider-model-input" class="text-[12px] font-medium text-muted">
            Default model
          </label>
          <input
            id="provider-model-input"
            name="batten-provider-model"
            type="text"
            required
            aria-invalid={Boolean(c.providerModelError())}
            autocomplete="off"
            spellcheck={false}
            value={c.formModel()}
            onInput={(event) => {
              c.setFormModel(event.currentTarget.value);
              c.setValidationError(null);
            }}
            class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg"
          />
          <Show when={c.providerModelError()}>
            {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
          </Show>
        </div>
        <div class="sm:col-span-2 flex flex-col gap-1.5">
          <label for="provider-target-input" class="text-[12px] font-medium text-muted">
            {TEMPLATE_PRESETS[c.templateChoice()].defaultDriver === "native-llm"
              ? "API base URL"
              : "CLI command"}
          </label>
          <input
            id="provider-target-input"
            name="batten-provider-target"
            type={TEMPLATE_PRESETS[c.templateChoice()].defaultDriver === "native-llm" ? "url" : "text"}
            required
            aria-invalid={Boolean(c.providerTargetError())}
            autocomplete="off"
            spellcheck={false}
            value={c.formTarget()}
            onInput={(event) => {
              c.setFormTarget(event.currentTarget.value);
              c.setValidationError(null);
            }}
            class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
          />
          <Show when={c.providerTargetError()}>
            {(message) => <p class="text-[11.5px] text-bad">{message()}</p>}
          </Show>
        </div>
        <Show when={TEMPLATE_PRESETS[c.templateChoice()].defaultDriver === "native-llm"}>
          <div class="flex flex-col gap-1.5">
            <label
              for="provider-envkey-input"
              class="text-[12px] font-medium text-muted"
              title="Environment variable name read from your environment or secrets.env"
            >
              Env variable
            </label>
            <input
              id="provider-envkey-input"
              name="batten-provider-envkey"
              type="text"
              autocomplete="off"
              spellcheck={false}
              value={c.formApiKeyEnv()}
              placeholder="Optional for local Ollama"
              onInput={(event) => c.setFormApiKeyEnv(event.currentTarget.value)}
              class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
            />
          </div>
          <div class="flex flex-col gap-1.5">
            <label
              for="provider-secret-input"
              class="text-[12px] font-medium text-muted"
              title="Paste an API key directly (encrypted locally in secrets.env)"
            >
              API key
            </label>
            <input
              id="provider-secret-input"
              name="batten-provider-api-key"
              type="password"
              autocomplete="new-password"
              spellcheck={false}
              value={c.formApiKeySecret()}
              placeholder={(() => {
                const activeId = c.editingProviderId();
                const status = activeId
                  ? (battenStore.state.providers?.statuses ?? []).find(
                      (entry) => entry.profile.id === activeId,
                    )
                  : null;
                if (status && !status.missingEnvKey && c.formApiKeyEnv().trim()) {
                  return "Saved (blank to keep)";
                }
                return c.templateChoice() === "openmath" ? "Paste nuc_ak_... key" : "Paste API key";
              })()}
              onInput={(event) => c.setFormApiKeySecret(event.currentTarget.value)}
              class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
            />
          </div>
          <p class="sm:col-span-2 text-[11.5px] text-subtle">
            API key (paste directly) OR Env variable name (read from environment). Leave both blank for local servers.
          </p>
        </Show>
        <Show when={c.templateChoice() === "openmath"}>
          <div class="sm:col-span-2 flex flex-col gap-1.5">
            <label for="provider-platform-key-input" class="text-[12px] font-medium text-muted">
              Platform key (optional, for team quota)
            </label>
            <input
              id="provider-platform-key-input"
              name="batten-provider-platform-key"
              type="password"
              autocomplete="new-password"
              spellcheck={false}
              value={c.formPlatformKeySecret()}
              placeholder={
                battenStore.state.providers?.platformKeyConfigured
                  ? "Saved (blank to keep)"
                  : "Paste nuc_oc_... key"
              }
              onInput={(event) => c.setFormPlatformKeySecret(event.currentTarget.value)}
              class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
            />
            <p class="text-[11.5px] text-subtle">
              Open Math OS is a hosted model router (os.openmathmodel.org). Create API keys in Settings -&gt; API keys; keys stay encrypted locally in secrets.env.
            </p>
          </div>
        </Show>
        <Show when={TEMPLATE_PRESETS[c.templateChoice()].defaultDriver === "native-llm"}>
          <div class="sm:col-span-2 flex items-center justify-between gap-3 pt-1">
            <div class="flex flex-col gap-0.5">
              <span class="text-[12px] font-medium text-muted">Edit format</span>
              <span class="text-[11px] text-subtle">
                Auto enables hashline anchors (content-hashed line numbers for reliable edits) on local/small models (swage, ollama, llamacpp).
              </span>
            </div>
            <SelectControl
              ariaLabel="Edit format"
              value={c.formEditFormat()}
              onChange={(value) => c.setFormEditFormat(value as "auto" | "search_replace" | "hashline")}
              options={[
                { value: "auto", label: "Auto" },
                { value: "search_replace", label: "Search & Replace" },
                { value: "hashline", label: "Hashline" },
              ]}
            />
          </div>
        </Show>
      </div>

      <Show when={c.editingProviderHint()}>
        {(hint) => (
          <div class="rounded-control bg-surface-2/80 px-3 py-2 text-[12px] text-muted">
            {hint()}
          </div>
        )}
      </Show>
    </MasterDetailDialog>
  );
}
