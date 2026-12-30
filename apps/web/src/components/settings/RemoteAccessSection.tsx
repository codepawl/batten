import { createMemo, createSignal, onMount, Show } from "solid-js";
import {
  ApiError,
  createPairingCode,
  fetchNetworkStatus,
  setRemoteAccessEnabled,
  type NetworkStatusResponse,
  type PairingCodeResponse,
} from "../../lib/api";
import { generateQrMatrix } from "../../lib/qr-svg";
import { battenStore } from "../../state/store";
import { SettingsRow, SettingsSection, SwitchPill } from "./SettingsPrimitives";

export function RemoteAccessSection() {
  const [networkStatus, setNetworkStatus] = createSignal<NetworkStatusResponse | null>(null);
  const [pairingInfo, setPairingInfo] = createSignal<PairingCodeResponse | null>(null);
  const [generatingPair, setGeneratingPair] = createSignal(false);
  const [togglingRemote, setTogglingRemote] = createSignal(false);

  onMount(() => {
    void fetchNetworkStatus()
      .then(setNetworkStatus)
      .catch(() => setNetworkStatus(null));
  });

  const handleToggleRemoteAccess = async (nextEnabled: boolean) => {
    setTogglingRemote(true);
    try {
      const updated = await setRemoteAccessEnabled(nextEnabled);
      setNetworkStatus(updated);
      battenStore.setState("settings", "remoteAccessEnabled", Boolean(updated.lanEnabled));
      if (!updated.lanEnabled) {
        setPairingInfo(null);
        battenStore.showToast("Remote access disabled");
      } else {
        battenStore.showToast("Remote access enabled");
      }
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.code === "not_found")) {
        battenStore.showToast("Daemon is outdated. Restart batten to enable remote access in UI.");
      } else {
        battenStore.showToast(
          error instanceof Error ? error.message : "Failed to update remote access",
        );
      }
    } finally {
      setTogglingRemote(false);
    }
  };

  const handleGeneratePairing = async () => {
    setGeneratingPair(true);
    try {
      if (!networkStatus()?.lanEnabled) {
        const enabledStatus = await setRemoteAccessEnabled(true);
        setNetworkStatus(enabledStatus);
        battenStore.setState("settings", "remoteAccessEnabled", Boolean(enabledStatus.lanEnabled));
      }
      const [status, codeInfo] = await Promise.all([fetchNetworkStatus(), createPairingCode()]);
      setNetworkStatus(status);
      setPairingInfo(codeInfo);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.code === "not_found")) {
        battenStore.showToast("Daemon is outdated. Restart batten to enable remote access in UI.");
      } else {
        battenStore.showToast(
          error instanceof Error ? error.message : "Failed to generate pairing QR",
        );
      }
    } finally {
      setGeneratingPair(false);
    }
  };

  const pairingQrPath = createMemo(() => {
    const firstUrl = pairingInfo()?.urls[0];
    if (!firstUrl) {
      return null;
    }
    const matrix = generateQrMatrix(firstUrl);
    const size = matrix.length;
    const margin = 2;
    const paths: string[] = [];
    for (let row = 0; row < size; row += 1) {
      for (let col = 0; col < size; col += 1) {
        if (matrix[row]![col]) {
          paths.push(`M${col + margin},${row + margin}h1v1h-1z`);
        }
      }
    }
    return { viewSize: size + margin * 2, d: paths.join(""), url: firstUrl };
  });

  return (
    <SettingsSection id="settings-remote-access" title="Remote access">
      <SettingsRow
        title="Allow LAN / Tailscale access"
        description={
          networkStatus()?.lanLockedByCli
            ? "Enabled for this session via the --lan startup flag."
            : networkStatus()?.lanEnabled
              ? networkStatus()?.urls[0]
                ? `Listening on ${networkStatus()!.urls[0]} for devices on your local Wi-Fi or Tailscale.`
                : "Devices on your local Wi-Fi or Tailscale can connect to this batten instance."
              : "Let phones or laptops on your local Wi-Fi or Tailscale connect without restarting batten."
        }
      >
        <SwitchPill
          checked={Boolean(networkStatus()?.lanEnabled)}
          disabled={togglingRemote() || Boolean(networkStatus()?.lanLockedByCli)}
          label="Allow LAN / Tailscale access"
          onToggle={() => void handleToggleRemoteAccess(!networkStatus()?.lanEnabled)}
        />
      </SettingsRow>
      <SettingsRow
        title="Pair another device"
        description="Create a 2-minute single-use QR code and link to sign in from another device."
      >
        <button
          type="button"
          disabled={generatingPair() || togglingRemote()}
          onClick={() => void handleGeneratePairing()}
          class="h-8 rounded-pill bg-action text-action-fg px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity shrink-0"
        >
          {generatingPair()
            ? "Generating..."
            : networkStatus()?.lanEnabled
              ? "Generate pairing QR"
              : "Enable & generate QR"}
        </button>
      </SettingsRow>
      <Show when={pairingInfo()}>
        {(info) => (
          <div class="rounded-card border border-line bg-surface-2/40 p-3 flex flex-col sm:flex-row items-start sm:items-center gap-4">
            <Show when={pairingQrPath()}>
              {(qr) => (
                <svg
                  viewBox={`0 0 ${qr().viewSize} ${qr().viewSize}`}
                  width="136"
                  height="136"
                  shape-rendering="crispEdges"
                  aria-label="LAN pairing QR code"
                  class="rounded-control bg-white p-1 shrink-0 border border-line"
                >
                  <rect width={qr().viewSize} height={qr().viewSize} class="fill-white" />
                  <path d={qr().d} class="fill-black" />
                </svg>
              )}
            </Show>
            <div class="flex flex-col gap-1.5 min-w-0 flex-1">
              <div class="font-mono text-[14px] font-semibold text-fg tracking-wider select-text">
                {info().code}
              </div>
              <div class="text-[11.5px] text-muted">
                Expires {new Date(info().expiresAt).toLocaleTimeString()}. Single-use code.
              </div>
              <Show when={info().urls[0]}>
                {(firstUrl) => (
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(firstUrl());
                      battenStore.showToast("Copied pairing URL");
                    }}
                    class="self-start rounded-pill bg-surface border border-line hover:bg-surface-2 px-2.5 py-1 text-[11.5px] font-mono text-fg truncate max-w-full"
                  >
                    {firstUrl()}
                  </button>
                )}
              </Show>
            </div>
          </div>
        )}
      </Show>
    </SettingsSection>
  );
}
