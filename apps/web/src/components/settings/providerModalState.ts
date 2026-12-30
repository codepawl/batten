import { formatProviderDisplayName } from "@batten/protocol";
import { createMemo, createSignal } from "solid-js";
import { saveProvider, saveProviderSecret, testProvider } from "../../lib/api";
import type { RuntimeProfile } from "../../lib/types";
import { battenStore } from "../../state/store";
import type { ProviderBrand } from "../ProviderLogo";
import { validateHttpUrl } from "./SettingsPrimitives";

export type TemplateChoice =
  | "antigravity"
  | "codex"
  | "claude"
  | "openai"
  | "anthropic"
  | "openmath"
  | "local";

export const TEMPLATE_PRESETS: Record<
  TemplateChoice,
  {
    label: string;
    brand: ProviderBrand;
    defaultId: string;
    defaultName: string;
    defaultDriver: RuntimeProfile["driver"];
    defaultApiFormat?: "openai" | "anthropic";
    defaultTarget: string;
    defaultModel: string;
    defaultApiKeyEnv?: string;
  }
> = {
  antigravity: {
    label: "Antigravity",
    brand: "antigravity",
    defaultId: "agy-custom",
    defaultName: "Antigravity",
    defaultDriver: "acp",
    defaultTarget: "agy acp --stdio",
    defaultModel: "gemini-helium",
  },
  codex: {
    label: "Codex",
    brand: "openai",
    defaultId: "codex-custom",
    defaultName: "Codex",
    defaultDriver: "codex-rpc",
    defaultTarget: "codex app-server --listen stdio://",
    defaultModel: "gpt-6.3-astra",
  },
  claude: {
    label: "Claude Code",
    brand: "claude",
    defaultId: "claude-custom",
    defaultName: "Claude Code",
    defaultDriver: "stream-cli",
    defaultTarget: "claude -p --output-format stream-json",
    defaultModel: "claude-sonnet-5-6",
  },
  openai: {
    label: "OpenAI API",
    brand: "openai",
    defaultId: "openai-api",
    defaultName: "OpenAI API",
    defaultDriver: "native-llm",
    defaultApiFormat: "openai",
    defaultTarget: "https://api.openai.com/v1",
    defaultModel: "gpt-6.3-astra",
    defaultApiKeyEnv: "OPENAI_API_KEY",
  },
  anthropic: {
    label: "Anthropic API",
    brand: "anthropic",
    defaultId: "anthropic-api",
    defaultName: "Anthropic API",
    defaultDriver: "native-llm",
    defaultApiFormat: "anthropic",
    defaultTarget: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-5-6",
    defaultApiKeyEnv: "ANTHROPIC_API_KEY",
  },
  openmath: {
    label: "Open Math OS",
    brand: "openmath",
    defaultId: "openmath-os",
    defaultName: "Open Math OS",
    defaultDriver: "native-llm",
    defaultApiFormat: "openai",
    defaultTarget: "https://os.openmathmodel.org/v1",
    defaultModel: "deepseek/deepseek-v4.1-flash",
    defaultApiKeyEnv: "OPENMATHOS_API_KEY",
  },
  local: {
    label: "Ollama / OpenAI",
    brand: "ollama",
    defaultId: "local-custom",
    defaultName: "Ollama (Local)",
    defaultDriver: "native-llm",
    defaultApiFormat: "openai",
    defaultTarget: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen3",
  },
};

function deriveDefaultEnvKey(providerId: string, presetChoice: TemplateChoice): string {
  const presetDefaultEnv = TEMPLATE_PRESETS[presetChoice].defaultApiKeyEnv;
  if (presetDefaultEnv) {
    return presetDefaultEnv;
  }
  const normalized = providerId
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized ? `${normalized}_API_KEY` : "BATTEN_CUSTOM_API_KEY";
}

function resolveUniqueProviderId(displayName: string, fallbackId: string): string {
  const baseSlug =
    displayName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallbackId;
  const existingIds = new Set(
    (battenStore.state.providers?.profiles ?? []).map((profile) => profile.id),
  );
  if (!existingIds.has(baseSlug)) {
    return baseSlug;
  }
  let counter = 2;
  while (existingIds.has(`${baseSlug}-${counter}`)) {
    counter += 1;
  }
  return `${baseSlug}-${counter}`;
}

export function createProviderModalController() {
  const [templateChoice, setTemplateChoice] = createSignal<TemplateChoice>("local");
  const [providerModalOpen, setProviderModalOpen] = createSignal(false);
  const [editingProviderId, setEditingProviderId] = createSignal<string | null>(null);
  const [editingProviderName, setEditingProviderName] = createSignal<string>("");
  const [formName, setFormName] = createSignal(TEMPLATE_PRESETS.local.defaultName);
  const [formModel, setFormModel] = createSignal(TEMPLATE_PRESETS.local.defaultModel);
  const [formEditFormat, setFormEditFormat] = createSignal<"auto" | "search_replace" | "hashline">("auto");
  const [formTarget, setFormTarget] = createSignal(TEMPLATE_PRESETS.local.defaultTarget);
  const [formApiKeyEnv, setFormApiKeyEnv] = createSignal("");
  const [formApiKeySecret, setFormApiKeySecret] = createSignal("");
  const [formPlatformKeySecret, setFormPlatformKeySecret] = createSignal("");
  const [discoveredModels, setDiscoveredModels] = createSignal<string[]>([]);
  const [editingProfileSnapshot, setEditingProfileSnapshot] = createSignal<RuntimeProfile | null>(null);
  const [validationError, setValidationError] = createSignal<string | null>(null);
  const [testResult, setTestResult] = createSignal<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = createSignal(false);
  const [saving, setSaving] = createSignal(false);

  const resetProviderForm = (choice: TemplateChoice = "local") => {
    const preset = TEMPLATE_PRESETS[choice];
    setEditingProviderId(null);
    setEditingProviderName("");
    setEditingProfileSnapshot(null);
    setTemplateChoice(choice);
    setFormName(preset.defaultName);
    setFormModel(preset.defaultModel);
    setFormTarget(preset.defaultTarget);
    setFormApiKeyEnv(preset.defaultApiKeyEnv ?? "");
    setFormApiKeySecret("");
    setFormPlatformKeySecret("");
    setDiscoveredModels([]);
    setValidationError(null);
    setTestResult(null);
  };

  const openAddProviderModal = () => {
    resetProviderForm("local");
    setProviderModalOpen(true);
  };

  const closeProviderModal = () => {
    setProviderModalOpen(false);
    setValidationError(null);
    setTestResult(null);
  };

  const selectTemplate = (choice: TemplateChoice) => {
    resetProviderForm(choice);
  };

  const providerNameError = createMemo(() =>
    formName().trim().length === 0 ? "Provider name is required." : null,
  );

  const providerModelError = createMemo(() =>
    formModel().trim().length === 0 ? "Default model is required." : null,
  );

  const providerTargetError = createMemo(() => {
    const preset = TEMPLATE_PRESETS[templateChoice()];
    const cleanTarget = formTarget().trim();
    if (preset.defaultDriver === "native-llm") {
      return validateHttpUrl(cleanTarget, "API base URL");
    }
    return cleanTarget.length === 0 ? "CLI command is required." : null;
  });

  const validateProviderForm = (): string | null =>
    providerNameError() ?? providerModelError() ?? providerTargetError();

  const canSubmitProviderForm = createMemo(
    () => !providerNameError() && !providerModelError() && !providerTargetError(),
  );

  const buildProfilePayload = () => {
    const preset = TEMPLATE_PRESETS[templateChoice()];
    const existing = editingProfileSnapshot();
    const cleanName = formName().trim();
    const cleanId =
      editingProviderId() ?? resolveUniqueProviderId(cleanName, preset.defaultId);
    const cleanApiKeyEnv = formApiKeyEnv().trim();
    const cleanModel = formModel().trim();
    const mergedModels = Array.from(
      new Set([
        ...discoveredModels(),
        ...(cleanModel ? [cleanModel] : []),
        ...(existing?.models ?? []),
      ]),
    );
    return preset.defaultDriver === "native-llm"
      ? {
          id: cleanId,
          label: cleanName,
          displayName: cleanName,
          driver: preset.defaultDriver,
          baseUrl: formTarget().trim(),
          apiFormat: existing?.apiFormat ?? preset.defaultApiFormat ?? ("openai" as const),
          apiKeyEnv: cleanApiKeyEnv || undefined,
          envKeys: cleanApiKeyEnv ? [cleanApiKeyEnv] : [],
          defaultModel: cleanModel,
          editFormat: formEditFormat(),
          models: mergedModels,
          supportedEfforts: existing?.supportedEfforts ?? ["low", "medium", "high", "max"],
          capabilities: existing?.capabilities,
          enabled: true,
        }
      : {
          id: cleanId,
          label: cleanName,
          displayName: cleanName,
          driver: preset.defaultDriver,
          command: formTarget().trim().split(/\s+/).filter(Boolean),
          defaultModel: cleanModel,
          models: existing?.models ?? [],
          supportedEfforts: existing?.supportedEfforts ?? [],
          capabilities: existing?.capabilities,
          enabled: existing?.enabled ?? true,
        };
  };

  const persistPendingSecrets = async () => {
    const preset = TEMPLATE_PRESETS[templateChoice()];
    const resolvedId =
      editingProviderId() ?? resolveUniqueProviderId(formName().trim(), preset.defaultId);
    let effectiveEnvKey = formApiKeyEnv().trim();
    const pendingSecret = formApiKeySecret().trim();
    if (pendingSecret && !effectiveEnvKey) {
      effectiveEnvKey = deriveDefaultEnvKey(resolvedId, templateChoice());
      setFormApiKeyEnv(effectiveEnvKey);
    }
    if (effectiveEnvKey && pendingSecret) {
      await saveProviderSecret(effectiveEnvKey, pendingSecret);
      setFormApiKeySecret("");
    }
    const pendingPlatformKey = formPlatformKeySecret().trim();
    if (templateChoice() === "openmath" && pendingPlatformKey) {
      await saveProviderSecret("OPENMATHOS_PLATFORM_KEY", pendingPlatformKey);
      setFormPlatformKeySecret("");
    }
  };

  const handleTest = async () => {
    const errorMessage = validateProviderForm();
    if (errorMessage) {
      setValidationError(errorMessage);
      return;
    }
    setValidationError(null);
    setTesting(true);
    setTestResult(null);
    try {
      await persistPendingSecrets();
      const response = await testProvider(buildProfilePayload());
      if (response.discoveredModels && response.discoveredModels.length > 0) {
        setDiscoveredModels(response.discoveredModels);
        if (!formModel().trim()) {
          setFormModel(response.discoveredModels[0]!);
        }
      }
      setTestResult({ ok: response.ok, message: response.message });
    } catch (error) {
      setTestResult({
        ok: false,
        message: error instanceof Error ? error.message : "Test failed",
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const errorMessage = validateProviderForm();
    if (errorMessage) {
      setValidationError(errorMessage);
      return;
    }
    setValidationError(null);
    setTestResult(null);
    setSaving(true);
    try {
      await persistPendingSecrets();
      const payload = buildProfilePayload();
      await saveProvider(payload);
      await battenStore.refreshProviders();
      void battenStore.refreshUsage(battenStore.state.usageWindow, true);
      battenStore.showToast(`Saved ${payload.label}`);
      setEditingProviderId(null);
      setEditingProviderName("");
      setEditingProfileSnapshot(null);
      setDiscoveredModels([]);
      setTestResult(null);
      setProviderModalOpen(false);
    } catch (error) {
      setValidationError(
        error instanceof Error ? error.message : "Failed to save provider",
      );
    } finally {
      setSaving(false);
    }
  };

  const editExistingProvider = (profile: RuntimeProfile) => {
    const readableName = formatProviderDisplayName(profile);
    const isOpenMath =
      profile.id.toLowerCase().includes("openmath") ||
      (profile.baseUrl ?? "").toLowerCase().includes("os.openmathmodel.org");
    setEditingProviderId(profile.id);
    setEditingProviderName(readableName);
    setEditingProfileSnapshot(profile);
    setFormName(readableName);
    setFormModel(profile.defaultModel);
    setFormEditFormat(profile.editFormat ?? "auto");
    setFormApiKeyEnv(profile.apiKeyEnv ?? profile.envKeys[0] ?? "");
    setFormApiKeySecret("");
    setFormPlatformKeySecret("");
    setDiscoveredModels(profile.models ?? []);
    if (profile.driver === "native-llm") {
      const loweredBaseUrl = (profile.baseUrl ?? "").toLowerCase();
      if (isOpenMath) {
        setTemplateChoice("openmath");
        setFormTarget(profile.baseUrl ?? "https://os.openmathmodel.org/v1");
      } else if (
        profile.apiFormat === "anthropic" ||
        loweredBaseUrl.includes("api.anthropic.com")
      ) {
        setTemplateChoice("anthropic");
        setFormTarget(profile.baseUrl ?? "https://api.anthropic.com");
      } else if (loweredBaseUrl.includes("api.openai.com")) {
        setTemplateChoice("openai");
        setFormTarget(profile.baseUrl ?? "https://api.openai.com/v1");
      } else {
        setTemplateChoice("local");
        setFormTarget(profile.baseUrl ?? "http://127.0.0.1:11434/v1");
      }
    } else if (profile.driver === "codex-rpc") {
      setTemplateChoice("codex");
      setFormTarget((profile.command ?? []).join(" "));
    } else if (profile.driver === "stream-cli") {
      setTemplateChoice("claude");
      setFormTarget((profile.command ?? []).join(" "));
    } else {
      setTemplateChoice("antigravity");
      setFormTarget((profile.command ?? []).join(" "));
    }
    setValidationError(null);
    setTestResult(null);
    setProviderModalOpen(true);
  };

  const configureProviderFromUsage = (profileId: string) => {
    const targetProfile = (battenStore.state.providers?.profiles ?? []).find(
      (profile) => profile.id === profileId,
    );
    battenStore.openSettings("providers");
    if (targetProfile) {
      editExistingProvider(targetProfile);
    } else {
      openAddProviderModal();
    }
  };

  const editingProviderHint = createMemo(() => {
    const activeId = editingProviderId();
    if (!activeId) {
      return null;
    }
    const status = (battenStore.state.providers?.statuses ?? []).find(
      (entry) => entry.profile.id === activeId,
    );
    if (!status) {
      return null;
    }
    if (status.missingEnvKey) {
      return `Paste your key in API key above or set ${status.missingEnvKey} in your environment.`;
    }
    if (status.binaryFound === false) {
      return "CLI binary not found on PATH.";
    }
    return null;
  });

  return {
    templateChoice,
    providerModalOpen,
    editingProviderId,
    editingProviderName,
    formName,
    setFormName,
    formModel,
    setFormModel,
    formEditFormat,
    setFormEditFormat,
    formTarget,
    setFormTarget,
    formApiKeyEnv,
    setFormApiKeyEnv,
    formApiKeySecret,
    setFormApiKeySecret,
    formPlatformKeySecret,
    setFormPlatformKeySecret,
    validationError,
    setValidationError,
    testResult,
    testing,
    saving,
    providerNameError,
    providerModelError,
    providerTargetError,
    canSubmitProviderForm,
    editingProviderHint,
    openAddProviderModal,
    closeProviderModal,
    selectTemplate,
    editExistingProvider,
    configureProviderFromUsage,
    handleTest,
    handleSave,
  };
}

export type ProviderModalController = ReturnType<typeof createProviderModalController>;
