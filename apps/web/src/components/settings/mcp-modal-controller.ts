import { createMemo, createSignal } from "solid-js";
import { reloadMcpServers, upsertMcpServer } from "../../lib/api";
import {
  buildPresetUpsertPayload,
  type BuiltPresetPayload,
  type McpConnectorPreset,
} from "../../lib/mcp-presets";
import type { McpUnifiedServerEntry } from "../../lib/types";
import { battenStore } from "../../state/store";
import { validateHttpUrl } from "./SettingsPrimitives";

function parseKeyValueLines(raw: string, separator: "=" | ":"): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separatorIndex = trimmed.indexOf(separator);
    if (separatorIndex > 0) {
      const key = trimmed.slice(0, separatorIndex).trim();
      const value = trimmed.slice(separatorIndex + 1).trim();
      if (key) {
        result[key] = value;
      }
    }
  }
  return result;
}

export function createMcpModalController() {
  const [mcpModalOpen, setMcpModalOpen] = createSignal(false);
  const [editingMcpName, setEditingMcpName] = createSignal<string | null>(null);
  const [activePreset, setActivePreset] = createSignal<McpConnectorPreset | null>(null);
  const [presetValue, setPresetValue] = createSignal("");
  const [mcpFormName, setMcpFormName] = createSignal("");
  const [mcpFormTransport, setMcpFormTransport] = createSignal<"stdio" | "http">("stdio");
  const [mcpFormCommand, setMcpFormCommand] = createSignal("");
  const [mcpFormArgs, setMcpFormArgs] = createSignal("");
  const [mcpFormUrl, setMcpFormUrl] = createSignal("");
  const [mcpFormBearerToken, setMcpFormBearerToken] = createSignal("");
  const [mcpFormHeaders, setMcpFormHeaders] = createSignal("");
  const [mcpFormEnv, setMcpFormEnv] = createSignal("");
  const [mcpFormEnabled, setMcpFormEnabled] = createSignal(true);
  const [mcpFormTouched, setMcpFormTouched] = createSignal(false);
  const [mcpFormError, setMcpFormError] = createSignal<string | null>(null);
  const [savingMcp, setSavingMcp] = createSignal(false);

  const resetFields = () => {
    setActivePreset(null);
    setPresetValue("");
    setMcpFormName("");
    setMcpFormTransport("stdio");
    setMcpFormCommand("");
    setMcpFormArgs("");
    setMcpFormUrl("");
    setMcpFormBearerToken("");
    setMcpFormHeaders("");
    setMcpFormEnv("");
    setMcpFormEnabled(true);
    setMcpFormTouched(false);
    setMcpFormError(null);
  };

  const openAddMcpModal = () => {
    setEditingMcpName(null);
    resetFields();
    setMcpModalOpen(true);
  };

  const openPresetMcpModal = (preset: McpConnectorPreset) => {
    setEditingMcpName(null);
    resetFields();
    const initial = buildPresetUpsertPayload(preset);
    setActivePreset(preset);
    setMcpFormName(initial.name);
    setMcpFormTransport(preset.transport);
    setMcpFormCommand(initial.command ?? "");
    setMcpFormArgs((initial.args ?? []).join(" "));
    setMcpFormUrl(initial.url ?? "");
    setMcpModalOpen(true);
  };

  const openEditMcpModal = (entry: McpUnifiedServerEntry) => {
    resetFields();
    setEditingMcpName(entry.inCanonical ? entry.serverName : null);
    setMcpFormName(entry.serverName);
    setMcpFormTransport(entry.transport ?? (entry.url ? "http" : "stdio"));
    setMcpFormCommand(entry.command ?? "");
    setMcpFormArgs((entry.args ?? []).join(" "));
    setMcpFormUrl(entry.url ?? "");
    setMcpFormEnabled(entry.enabled !== false);
    setMcpModalOpen(true);
  };

  const closeMcpModal = () => {
    setMcpModalOpen(false);
    setMcpFormTouched(false);
    setMcpFormError(null);
  };

  const pickPresetFolder = async () => {
    if (typeof window === "undefined" || typeof window.battenDesktop?.pickFolders !== "function") {
      return;
    }
    try {
      const result = await window.battenDesktop.pickFolders({
        title: activePreset()?.inputLabel ?? "Select folder",
        multiple: false,
      });
      if (!result.cancelled && result.paths[0]) {
        setPresetValue(result.paths[0]);
        setMcpFormTouched(true);
        setMcpFormError(null);
      }
    } catch {
      // Fall back cleanly to manual path input.
    }
  };

  const mcpNameError = createMemo(() =>
    mcpFormName().trim().length === 0 ? "Server name is required." : null,
  );

  const presetInputError = createMemo(() => {
    const preset = activePreset();
    if (!preset || preset.setupKind === "instant") {
      return null;
    }
    if (presetValue().trim().length === 0) {
      return `${preset.inputLabel ?? "Value"} is required.`;
    }
    return null;
  });

  const mcpCommandError = createMemo(() =>
    !activePreset() && mcpFormTransport() === "stdio" && mcpFormCommand().trim().length === 0
      ? "Command is required."
      : null,
  );

  const mcpUrlError = createMemo(() =>
    !activePreset() && mcpFormTransport() === "http"
      ? validateHttpUrl(mcpFormUrl(), "Endpoint URL")
      : null,
  );

  const canSubmitMcpForm = createMemo(
    () => !mcpNameError() && !presetInputError() && !mcpCommandError() && !mcpUrlError(),
  );

  const handleSaveMcp = async () => {
    setMcpFormTouched(true);
    const firstError =
      mcpNameError() ?? presetInputError() ?? mcpCommandError() ?? mcpUrlError();
    if (firstError) {
      setMcpFormError(firstError);
      return;
    }

    const preset = activePreset();
    const cleanName = mcpFormName().trim();
    setMcpFormError(null);
    setSavingMcp(true);
    try {
      const payload: BuiltPresetPayload = preset
        ? buildPresetUpsertPayload(preset, {
            name: cleanName,
            value: presetValue(),
            enabled: mcpFormEnabled(),
          })
        : (() => {
            const transport = mcpFormTransport();
            const cleanCommand = mcpFormCommand().trim();
            const cleanUrl = mcpFormUrl().trim();
            const argsList = mcpFormArgs().trim().split(/\s+/).filter(Boolean);
            const envMap = transport === "stdio" ? parseKeyValueLines(mcpFormEnv(), "=") : {};
            const headerMap =
              transport === "http" ? parseKeyValueLines(mcpFormHeaders(), ":") : {};
            const bearer = mcpFormBearerToken().trim();
            if (transport === "http" && bearer) {
              headerMap["Authorization"] = /^bearer\s+/i.test(bearer)
                ? bearer
                : `Bearer ${bearer}`;
            }
            return {
              name: cleanName,
              ...(transport === "stdio"
                ? { command: cleanCommand, args: argsList }
                : { url: cleanUrl }),
              ...(Object.keys(headerMap).length > 0 ? { headers: headerMap } : {}),
              ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
              enabled: mcpFormEnabled(),
            };
          })();

      const response = await upsertMcpServer(payload);
      battenStore.setState("mcpDrift", response.report);

      if (payload.enabled !== false && (preset || payload.url)) {
        const probed = await reloadMcpServers({
          serverName: cleanName,
          probe: true,
        }).catch(() => null);
        if (probed) {
          battenStore.setState("mcpDrift", probed.report);
          if (probed.probe?.ok) {
            battenStore.showToast(
              `${editingMcpName() ? "Updated" : "Connected"} ${cleanName} (${probed.probe.toolCount} tools ready)`,
            );
            closeMcpModal();
            return;
          }
        }
      }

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
    activePreset,
    presetValue,
    setPresetValue,
    pickPresetFolder,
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
    mcpFormBearerToken,
    setMcpFormBearerToken,
    mcpFormHeaders,
    setMcpFormHeaders,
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
    presetInputError,
    mcpCommandError,
    mcpUrlError,
    canSubmitMcpForm,
    openAddMcpModal,
    openPresetMcpModal,
    openEditMcpModal,
    closeMcpModal,
    handleSaveMcp,
  };
}

export type McpModalController = ReturnType<typeof createMcpModalController>;
