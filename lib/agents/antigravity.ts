import { BaseAgent, AgentRunOptions, PROMPT_ENV_VAR } from "./base";
import { getAgentSessionId, getAgentSessionIdSync, saveAgentSessionId } from "./sessionMap";

function getAgySessionIdSync(sessionId: string): string | undefined {
  return getAgentSessionIdSync("agy", sessionId);
}

export async function getAgySessionId(sessionId: string): Promise<string | undefined> {
  return getAgentSessionId("agy", sessionId);
}

export async function saveAgySessionId(sessionId: string, agyId: string): Promise<void> {
  try {
    await saveAgentSessionId("agy", sessionId, agyId);
  } catch (err) {
    console.error("Failed to save agy session mapping:", err);
  }
}

/**
 * Adapter for Antigravity (agy).
 */
export class AntigravityAgent extends BaseAgent {
  readonly name = "antigravity";

  getCommand({ repoPath, sessionId, model, effort }: Omit<AgentRunOptions, "onOutput">): string {
    const addDirArg = repoPath ? ` --add-dir "${repoPath}"` : "";
    let effectiveModel = model;
    if (model) {
      if (/^orchestrator\b/i.test(model)) {
        // Orchestrator models (e.g. "Orchestrator (Carbon)") do not take an effort suffix
        effectiveModel = model;
      } else {
        const match = model.match(/^(.+?)\s+\((Low|Medium|High|XHigh|Max)\)$/i);
        if (match) {
          // Model name already contains effort, e.g. "Gemini 4 Carbon (Medium)"
        } else {
          // Bare model name, e.g. "Gemini 4 Carbon" -> resolve to Medium default
          effectiveModel = `${model} (Medium)`;
        }
      }
    }
    const modelArg = effectiveModel ? ` --model "${effectiveModel}"` : "";
    if (sessionId) {
      const agyId = getAgySessionIdSync(sessionId);
      if (agyId) {
        return `agy --conversation "${agyId}" --prompt "$(< "$${PROMPT_ENV_VAR}")"${addDirArg}${modelArg} --dangerously-skip-permissions`;
      }
    }
    return `agy --prompt "$(< "$${PROMPT_ENV_VAR}")"${addDirArg}${modelArg} --dangerously-skip-permissions`;
  }
}
