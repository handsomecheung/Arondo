import { NextRequest, NextResponse } from "next/server";
import { getArondoToken, getRoleByToken } from "@/lib/auth";
import { runnerManager } from "@/lib/runner-manager";
import {
  SKILL_INSTALL_GROUPS,
  parseRunnerIdsInput,
  parseSkillUpdateInput,
  type SkillUpdateRunnerResult,
} from "@/lib/skills";

export async function POST(request: NextRequest) {
  if (getRoleByToken(getArondoToken(request)) !== "admin") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = parseSkillUpdateInput(body);
  if ("error" in parsed) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const { skills } = parsed;
  const parsedRunners = parseRunnerIdsInput(body);
  if ("error" in parsedRunners) {
    return NextResponse.json({ error: parsedRunners.error }, { status: 400 });
  }
  const { runnerIds } = parsedRunners;

  const allRunners = await runnerManager.getAllKnownRunners();
  const runners = runnerIds
    ? allRunners.filter((runner) => runnerIds.includes(runner.id))
    : allRunners;
  const connectedRunners = runners.filter((runner) => runner.connected);
  if (connectedRunners.length === 0) {
    return NextResponse.json(
      {
        error:
          runners.length === 0
            ? runnerIds
              ? "None of the selected runners were found."
              : "No runners registered. Connect a runner to update skills."
            : "No connected runners are available.",
      },
      { status: 409 },
    );
  }

  const capableConnected = connectedRunners.filter(
    (runner) =>
      !Array.isArray(runner.capabilities) ||
      runner.capabilities.includes("skills.install"),
  );
  if (capableConnected.length === 0) {
    return NextResponse.json(
      {
        error:
          "No connected runners with skill update support are available.",
      },
      { status: 409 },
    );
  }

  const allAgents = SKILL_INSTALL_GROUPS.map((group) => group.agents[0]);
  const timeoutMs = (allAgents.length * 125 + 10) * 1000;

  const results: SkillUpdateRunnerResult[] = await Promise.all(
    connectedRunners.map(async (runner): Promise<SkillUpdateRunnerResult> => {
      if (
        Array.isArray(runner.capabilities) &&
        !runner.capabilities.includes("skills.install")
      ) {
        return {
          runnerId: runner.id,
          runnerName: runner.name,
          status: "failed",
          error: `Update and restart runner ${runner.name} to update skills.`,
        };
      }

      const outputs: string[] = [];
      try {
        for (const item of skills) {
          const response = await runnerManager.sendRequest(
            runner.id,
            "skills.install",
            {
              source: item.source,
              skill: item.name,
              replace: true,
              agents: allAgents,
            },
            timeoutMs,
          );
          const agentResults = Array.isArray(response?.results)
            ? (response.results as Array<{
                agent?: string;
                status?: string;
                output?: string;
              }>)
            : [];
          const failures = agentResults.filter(
            (entry) => entry.status !== "success" && entry.status !== "skipped",
          );
          if (agentResults.length === 0 || failures.length > 0) {
            const detail =
              failures.length > 0
                ? failures
                    .map(
                      (entry) =>
                        `${entry.agent ?? "agent"}: ${entry.output ?? "failed"}`,
                    )
                    .join("\n")
                : "Runner returned no update result.";
            throw new Error(`[${item.name}] ${detail}`);
          }
          outputs.push(
            ...agentResults.map(
              (entry) =>
                `[${item.name}] ${entry.agent ?? "agent"} ${entry.output ?? ""}`.trim(),
            ),
          );
        }
        return {
          runnerId: runner.id,
          runnerName: runner.name,
          status: "success",
          output: outputs.join("\n"),
        };
      } catch (err: unknown) {
        return {
          runnerId: runner.id,
          runnerName: runner.name,
          status: "failed",
          output: outputs.join("\n"),
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }),
  );

  return NextResponse.json({
    skills: skills.map((item) => item.name),
    updatedAt: Date.now(),
    results,
  });
}
