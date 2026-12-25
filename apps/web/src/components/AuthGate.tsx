import { createSignal, Show } from "solid-js";
import { battenStore } from "../state/store";
import { BattenMarkIcon } from "./Icons";

export function AuthGate() {
  const [tokenInput, setTokenInput] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!tokenInput().trim()) {
      return;
    }
    setSubmitting(true);
    try {
      await battenStore.unlockWithToken(tokenInput());
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div class="h-[calc(100dvh/var(--batten-ui-zoom,1))] w-full bg-shell flex items-center justify-center p-6">
      <form
        onSubmit={(event) => void handleSubmit(event)}
        class="w-full max-w-[400px] rounded-plate bg-surface border border-line shadow-viewport p-6 flex flex-col gap-4"
      >
        <div class="flex items-center gap-2.5">
          <BattenMarkIcon class="w-5 h-5 shrink-0 text-fg" />
          <span class="font-wordmark font-semibold text-[17px] tracking-tight text-fg">batten</span>
        </div>
        <div class="flex flex-col gap-1">
          <h1 class="text-[18px] font-medium tracking-tight text-fg">Unlock daemon</h1>
          <p class="text-[13px] text-muted">
            Paste the token printed by <span class="font-mono text-fg">batten up</span> to start your session.
          </p>
        </div>
        <input
          type="password"
          value={tokenInput()}
          onInput={(event) => setTokenInput(event.currentTarget.value)}
          placeholder="Daemon token"
          autocomplete="off"
          autofocus
          class="h-10 rounded-control border border-line bg-surface px-3 font-mono text-[13px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg focus-visible:ring-2 focus-visible:ring-fg"
        />
        <Show when={battenStore.state.authError}>
          <p class="text-[12.5px] text-bad">{battenStore.state.authError}</p>
        </Show>
        <button
          type="submit"
          disabled={submitting()}
          class="h-9 rounded-pill bg-action text-action-fg text-[13px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity"
        >
          {submitting() ? "Unlocking..." : "Continue"}
        </button>
      </form>
    </div>
  );
}
