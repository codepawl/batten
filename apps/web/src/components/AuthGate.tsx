import { createSignal, onMount, Show } from "solid-js";
import { exchangePairingCode, formatApiErrorMessage } from "../lib/api";
import { battenStore } from "../state/store";
import { BattenMarkIcon } from "./Icons";

export function AuthGate() {
  const [tokenInput, setTokenInput] = createSignal("");
  const [pairCodeInput, setPairCodeInput] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);
  const [pairError, setPairError] = createSignal<string | null>(null);
  const [validationError, setValidationError] = createSignal<string | null>(null);

  const tryPairCode = async (code: string) => {
    setSubmitting(true);
    setPairError(null);
    setValidationError(null);
    try {
      await exchangePairingCode(code.trim());
      window.history.replaceState(null, "", window.location.pathname);
      await battenStore.bootstrap();
    } catch (error) {
      setPairError(
        error instanceof Error
          ? error.message
          : formatApiErrorMessage("invalid_or_expired_pairing_code"),
      );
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
    setValidationError(null);
    setPairError(null);
    const trimmedToken = tokenInput().trim();
    const trimmedPair = pairCodeInput().trim();
    if (!trimmedToken && !trimmedPair) {
      setValidationError("Enter your daemon token or an 8-character pairing code to continue.");
      return;
    }
    if (trimmedPair && !trimmedToken) {
      await tryPairCode(trimmedPair);
      return;
    }
    setSubmitting(true);
    try {
      await battenStore.unlockWithToken(trimmedToken);
    } finally {
      setSubmitting(false);
    }
  };

  const activeError = () => validationError() || pairError() || battenStore.state.authError;

  return (
    <div class="h-[calc(100dvh/var(--batten-ui-zoom,1))] w-full bg-shell flex items-start justify-center overflow-y-auto px-4 pt-12 pb-6 sm:items-center sm:p-6">
      <form
        onSubmit={(event) => void handleSubmit(event)}
        class="w-full max-w-[420px] rounded-plate bg-surface border border-line shadow-viewport p-5 sm:p-6 flex flex-col gap-4"
      >
        <div class="flex items-center gap-2.5">
          <BattenMarkIcon class="w-5 h-5 shrink-0 text-fg" />
          <span class="font-wordmark font-semibold text-[17px] tracking-tight text-fg">batten</span>
        </div>
        <div class="flex flex-col gap-1">
          <h1 class="text-[18px] font-medium tracking-tight text-fg">Unlock workspace</h1>
          <p class="min-h-[60px] text-[13px] text-muted leading-relaxed">
            Run <span class="font-mono text-fg">batten up</span> in your terminal to copy the daemon token, or use an 8-character pairing code from{" "}
            <span class="text-fg">Settings &gt; General &gt; Remote access</span>.
          </p>
        </div>
        <div class="flex flex-col gap-1.5">
          <label for="auth-daemon-token" class="text-[12px] font-medium text-fg">
            Daemon token
          </label>
          <input
            id="auth-daemon-token"
            type="password"
            value={tokenInput()}
            onInput={(event) => {
              setTokenInput(event.currentTarget.value);
              setValidationError(null);
            }}
            placeholder="Paste daemon token"
            autocomplete="off"
            autofocus
            class="h-10 rounded-control border border-line bg-surface px-3 font-mono text-[16px] sm:text-[13px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg focus-visible:ring-2 focus-visible:ring-fg"
          />
        </div>
        <div class="flex flex-col gap-1.5">
          <label for="auth-pairing-code" class="text-[12px] font-medium text-muted">
            Pairing code (optional)
          </label>
          <input
            id="auth-pairing-code"
            type="text"
            value={pairCodeInput()}
            onInput={(event) => {
              setPairCodeInput(event.currentTarget.value);
              setValidationError(null);
            }}
            placeholder="e.g. ABCD2345"
            autocomplete="off"
            class="h-10 rounded-control border border-line bg-surface px-3 font-mono text-[16px] sm:text-[13px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg focus-visible:ring-2 focus-visible:ring-fg"
          />
        </div>
        <Show when={activeError()}>
          <p role="alert" class="text-[12.5px] text-bad">
            {activeError()}
          </p>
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
