"use client";
import styles from "@/components/admin/SettingsForm.module.css";
import SettingsForm, {
  SettingsField,
  settingsInputStyle,
  settingsRequest,
  useSettingsDraft,
} from "@/components/admin/SettingsForm";
import type { AdminSettingsData } from "../settings-data";
type LlmApiKeySettingKey =
  | "ENV_TYPESAFE_API_KEY"
  | "ENV_ANTHROPIC_API_KEY"
  | "ENV_OPENAI_API_KEY"
  | "ENV_GOOGLE_GENERATIVE_AI_API_KEY"
  | "ENV_GOOGLE_TTS_API_KEY";
interface AutoModelApiKeyStatus {
  configured: boolean;
  envVarName: string;
  customEnvVarName?: string;
  source: "env" | "none";
}
const LLM_API_KEYS: {
  key: LlmApiKeySettingKey;
  defaultEnvVar: string;
  label: string;
  description: string;
}[] = [
  {
    key: "ENV_TYPESAFE_API_KEY",
    defaultEnvVar: "TYPESAFE_API_KEY",
    label: "Jev (TypeSafe AI)",
    description:
      "Chooses effort each turn and routes models in single-use Auto sessions.",
  },
  {
    key: "ENV_ANTHROPIC_API_KEY",
    defaultEnvVar: "ANTHROPIC_API_KEY",
    label: "Anthropic",
    description:
      "Standard LLM router (first priority when Jev is unconfigured).",
  },
  {
    key: "ENV_OPENAI_API_KEY",
    defaultEnvVar: "OPENAI_API_KEY",
    label: "OpenAI",
    description: "Standard LLM router (second priority).",
  },
  {
    key: "ENV_GOOGLE_GENERATIVE_AI_API_KEY",
    defaultEnvVar: "GOOGLE_GENERATIVE_AI_API_KEY",
    label: "Google",
    description: "Standard LLM router (third priority).",
  },
  {
    key: "ENV_GOOGLE_TTS_API_KEY",
    defaultEnvVar: "GOOGLE_TTS_API_KEY",
    label: "Google Cloud Text-to-Speech",
    description:
      "Powers \"Read Aloud\" on agent results. This is not the Gemini API key above: it must belong to a Google Cloud project with the Cloud Text-to-Speech API enabled and billing attached, and any API restriction on the key must allow Cloud Text-to-Speech. A Gemini key from Google AI Studio is usually restricted to the Generative Language API and will be rejected. Uses Chirp 3: HD voices (1M characters free per month, then billed).",
  },
];
const EMPTY_LLM_KEYS: Record<LlmApiKeySettingKey, string> = {
  ENV_TYPESAFE_API_KEY: "",
  ENV_ANTHROPIC_API_KEY: "",
  ENV_OPENAI_API_KEY: "",
  ENV_GOOGLE_GENERATIVE_AI_API_KEY: "",
  ENV_GOOGLE_TTS_API_KEY: "",
};
const EMPTY_LLM_STATUS: Record<LlmApiKeySettingKey, AutoModelApiKeyStatus> = {
  ENV_TYPESAFE_API_KEY: {
    configured: false,
    envVarName: "TYPESAFE_API_KEY",
    source: "none",
  },
  ENV_ANTHROPIC_API_KEY: {
    configured: false,
    envVarName: "ANTHROPIC_API_KEY",
    source: "none",
  },
  ENV_OPENAI_API_KEY: {
    configured: false,
    envVarName: "OPENAI_API_KEY",
    source: "none",
  },
  ENV_GOOGLE_GENERATIVE_AI_API_KEY: {
    configured: false,
    envVarName: "GOOGLE_GENERATIVE_AI_API_KEY",
    source: "none",
  },
  ENV_GOOGLE_TTS_API_KEY: {
    configured: false,
    envVarName: "GOOGLE_TTS_API_KEY",
    source: "none",
  },
};

type Draft = {
  enabled: boolean;
  keys: Record<LlmApiKeySettingKey, string>;
  status: Record<LlmApiKeySettingKey, AutoModelApiKeyStatus>;
};
const initial: Draft = {
  enabled: false,
  keys: EMPTY_LLM_KEYS,
  status: EMPTY_LLM_STATUS,
};
function keysFromStatus(
  status: Partial<Record<LlmApiKeySettingKey, AutoModelApiKeyStatus>> | undefined,
): Record<LlmApiKeySettingKey, string> {
  return {
    ENV_TYPESAFE_API_KEY: status?.ENV_TYPESAFE_API_KEY?.customEnvVarName ?? "",
    ENV_ANTHROPIC_API_KEY: status?.ENV_ANTHROPIC_API_KEY?.customEnvVarName ?? "",
    ENV_OPENAI_API_KEY: status?.ENV_OPENAI_API_KEY?.customEnvVarName ?? "",
    ENV_GOOGLE_GENERATIVE_AI_API_KEY:
      status?.ENV_GOOGLE_GENERATIVE_AI_API_KEY?.customEnvVarName ?? "",
    ENV_GOOGLE_TTS_API_KEY:
      status?.ENV_GOOGLE_TTS_API_KEY?.customEnvVarName ?? "",
  };
}
async function load(): Promise<Draft> {
  const data = await settingsRequest<AdminSettingsData>("/api/settings");
  const status = { ...EMPTY_LLM_STATUS, ...data.llmApiKeys };
  return {
    enabled: data.enableAutomodel === true,
    keys: keysFromStatus(status),
    status,
  };
}
async function persist(draft: Draft): Promise<Draft> {
  const keys: Partial<Record<LlmApiKeySettingKey, string | null>> = {};
  for (const { key } of LLM_API_KEYS) {
    const trimmed = draft.keys[key].trim();
    const prevCustom = draft.status[key].customEnvVarName ?? "";
    if (trimmed !== prevCustom) {
      keys[key] = trimmed || null;
    }
  }
  const data = await settingsRequest<AdminSettingsData>(
    "/api/settings",
    "POST",
    { enableAutomodel: draft.enabled, llmApiKeys: keys },
  );
  const status = { ...draft.status, ...data.llmApiKeys };
  return {
    enabled: draft.enabled,
    keys: keysFromStatus(status),
    status,
  };
}
export default function SettingsPage() {
  const editor = useSettingsDraft(initial, load, persist);
  const { draft, setDraft } = editor;
  const anyConfigured = LLM_API_KEYS.some(
    ({ key }) => draft.status[key].configured,
  );
  return (
    <SettingsForm editor={editor}>
      <h2>Automodel &amp; LLM API Key Env Vars</h2>
      <p
        style={{
          fontSize: 12,
          color: "var(--text-muted)",
          margin: "8px 0 12px",
        }}
      >
        Automodel chooses the model and reasoning effort for single-use Auto
        sessions. For ongoing sessions and explicitly selected agents, Jev
        chooses reasoning effort each turn while keeping the model family.
        Models without multiple supported effort options keep their settings.
        If Jev is unavailable, the previous settings are kept.
      </p>
      <p
        style={{
          fontSize: 12,
          color: "var(--text-muted)",
          margin: "0 0 16px",
        }}
      >
        For security, raw API keys are never stored in{" "}
        <code>arondo.json</code>. Configure API keys as environment variables on
        the server before starting Arondo (restart the server after changing
        server environment variables). Leave a field blank to use its default
        environment variable name, or enter a custom environment variable name.
      </p>
      {!anyConfigured && (
        <p
          role="status"
          style={{
            fontSize: 12,
            color: "var(--text-muted)",
            padding: "10px 12px",
            borderRadius: 8,
            border: "1px solid var(--border)",
            margin: "0 0 16px",
          }}
        >
          No LLM API keys are currently detected in the server environment. If
          plaintext keys were previously saved in <code>arondo.json</code>, they
          have been removed — please set the corresponding environment variables
          on the server (or map existing variable names below) and restart the
          server.
        </p>
      )}
      <label>
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
        />{" "}
        Enable automodel
      </label>
      <div style={{ marginTop: 24 }}>
        {LLM_API_KEYS.map(({ key, defaultEnvVar, label, description }) => {
          const itemStatus = draft.status[key];
          const hasCustomValue = draft.keys[key].trim().length > 0;
          return (
            <div key={key} className={styles.card}>
              <SettingsField label={label}>
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.keys[key]}
                  placeholder={`Default: ${defaultEnvVar}`}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      keys: { ...draft.keys, [key]: e.target.value },
                    })
                  }
                  style={settingsInputStyle}
                />
              </SettingsField>
              <p
                style={{
                  fontSize: 12,
                  color: itemStatus.configured
                    ? "var(--success, #22c55e)"
                    : "var(--text-muted)",
                  margin: "4px 0 8px",
                }}
              >
                {itemStatus.configured
                  ? `Active: ${itemStatus.envVarName} is set in server environment.`
                  : `Not set: ${itemStatus.envVarName} is missing from server environment (set it before starting the server).`}
              </p>
              <p style={{ fontSize: 12, color: "var(--text-muted)" }}>
                {description}
              </p>
              {hasCustomValue && (
                <button
                  type="button"
                  className={styles.dangerButton}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      keys: { ...draft.keys, [key]: "" },
                    })
                  }
                  style={{ marginTop: 8 }}
                >
                  Reset to default
                </button>
              )}
            </div>
          );
        })}
      </div>
    </SettingsForm>
  );
}
