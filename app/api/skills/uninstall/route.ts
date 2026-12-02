import { NextRequest, NextResponse } from "next/server";
import { getArondoToken, getRoleByToken } from "@/lib/auth";
import { removeSkillsFromInstalledSkillsCache } from "@/lib/installed-skills-cache";
import { runnerManager } from "@/lib/runner-manager";
import {
  parseSkillUninstallInput,
  parseRunnerIdsInput,
  type SkillUninstallRunnerResult,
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

  const parsed = parseSkillUninstallInput(body);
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
              : "No runners registered. Connect a runner to uninstall skills."
            : "No connected runners are available.",
      },
      { status: 409 },
    );
  }

  const capableConnected = connectedRunners.filter(
    (runner) =>
      !Array.isArray(runner.capabilities) ||
      runner.capabilities.includes("skills.uninstall"),
  );
  if (capableConnected.length === 0) {
    return NextResponse.json(
      {
        error:
          "No connected runners with skill uninstallation support are available.",
      },
      { status: 409 },
    );
  }

  const results: SkillUninstallRunnerResult[] = await Promise.all(
    connectedRunners.map(async (runner): Promise<SkillUninstallRunnerResult> => {
      if (
        Array.isArray(runner.capabilities) &&
        !runner.capabilities.includes("skills.uninstall")
      ) {
        return {
          runnerId: runner.id,
          runnerName: runner.name,
          status: "failed",
          error: `Update and restart runner ${runner.name} to uninstall skills.`,
        };
      }

      try {
        const response = await runnerManager.sendRequest(
          runner.id,
          "skills.uninstall",
          { skills },
          120_000,
        );
        return {
          runnerId: runner.id,
          runnerName: runner.name,
          status: "success",
          output: typeof response?.output === "string" ? response.output : "",
        };
      } catch (err: unknown) {
        return {
          runnerId: runner.id,
          runnerName: runner.name,
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }),
  );

  const succeededRunnerIds = results
    .filter((item) => item.status === "success")
    .map((item) => item.runnerId);
  const updatedAt = Date.now();
  if (succeededRunnerIds.length > 0) {
    await removeSkillsFromInstalledSkillsCache(
      succeededRunnerIds,
      skills,
      updatedAt,
    );
  }

  return NextResponse.json({
    skills,
    updatedAt,
    results,
  });
}
