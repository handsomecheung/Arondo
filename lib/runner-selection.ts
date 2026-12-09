import { runnerManager } from "@/lib/runner-manager";

// Selects a connected runner the token may use. Used when a request does not
// name a runner, so the server keeps runner selection in one place.
export async function pickRandomAllowedRunnerId(token: string | null): Promise<string | undefined> {
  const connected = runnerManager.getRunners();
  const allowed: string[] = [];
  for (const runner of connected) {
    if (await runnerManager.isTokenAllowedForRunnerId(runner.id, token)) {
      allowed.push(runner.id);
    }
  }
  if (allowed.length === 0) {
    return undefined;
  }
  return allowed[Math.floor(Math.random() * allowed.length)];
}
