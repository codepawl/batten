import { createSignal, onMount, Show } from "solid-js";
import { exchangePairingCode } from "../lib/api";
import { battenStore } from "../state/store";
import { BattenMarkIcon } from "./Icons";

export function AuthGate() {
  const [tokenInput, setTokenInput] = createSignal("");
  const [pairCodeInput, setPairCodeInput] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);
  const [pairError, setPairError] = createSignal<string | null>(null);

  const tryPairCode = async (code: string) => {
    setSubmitting(true);
    setPairError(null);
    try {
      await exchangePairingCode(code.trim());
      window.history.replaceState(null, "", window.location.pathname);
      await battenStore.bootstrap();
    } catch (error) {
      setPairError(error instanceof Error ? error.message : "Invalid or expired pairing code");
    } finally {
      setSubmitting(false);
    }
  };

  onMount(() => {
    const params = new URLSearchParams(window.location.search);
    const pairParam = params.get("pair");
    if (pairParam) {
      setPairCodeInput(pairParam);
      window.history.replaceState(null, "", window.location.pathname);
      void tryPairCode(pairParam);
    }
  });

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (pairCodeInput().trim()) {
      await tryPairCode(pairCodeInput());
      return;
    }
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
    <div class="h-[calc(100dvh/var(--batten-ui-zoom,1))] w-full bg-shell flex items-center justify-center p-4 sm:p-6">
      <form
        onSubmit={(event) => void handleSubmit(event)}
        class="w-full max-w-[400px] rounded-plate bg-surface border border-line shadow-viewport p-5 sm:p-6 flex flex-col gap-4"
      >
        <div class="flex items-center gap-2.5">
          <BattenMarkIcon class="w-5 h-5 shrink-0 text-fg" />
          <span class="font-wordmark font-semibold text-[17px] tracking-tight text-fg">batten</span>
        </div>
        <div class="flex flex-col gap-1">
          <h1 class="text-[18px] font-medium tracking-tight text-fg">Unlock daemon</h1>
          <p class="text-[13px] text-muted">
            Paste the token printed by <span class="font-mono text-fg">batten up</span> or enter an 8-character pairing code.
          </p>
        </div>
        <input
          type="text"
          value={pairCodeInput()}
          onInput={(event) => setPairCodeInput(event.currentTarget.value)}
          placeholder="Pairing code (optional, e.g. ABCD2345)"
          autocomplete="off"
          class="h-10 rounded-control border border-line bg-surface px-3 font-mono text-[13px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg focus-visible:ring-2 focus-visible:ring-fg"
        />
        <input
          type="password"
          value={tokenInput()}
          onInput={(event) => setTokenInput(event.currentTarget.value)}
          placeholder="Daemon token"
          autocomplete="off"
          autofocus
          class="h-10 rounded-control border border-line bg-surface px-3 font-mono text-[13px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg focus-visible:ring-2 focus-visible:ring-fg"
        />
        <Show when={pairError() || battenStore.state.authError}>
          <p class="text-[12.5px] text-bad">{pairError() || battenStore.state.authError}</p>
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
