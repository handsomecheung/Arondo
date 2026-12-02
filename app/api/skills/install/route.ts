import { NextRequest, NextResponse } from "next/server";
import { getArondoToken, getRoleByToken } from "@/lib/auth";
import { runnerManager } from "@/lib/runner-manager";
import {
  createSkillInstallJob,
  getSkillInstallJobs,
} from "@/lib/skill-install-jobs";
import {
  SKILL_INSTALL_GROUPS,
  parseRunnerIdsInput,
  skillInstallError,
  type SkillInstallInput,
  type SkillTarget,
} from "@/lib/skills";

export async function GET(request: NextRequest) {
  if (getRoleByToken(getArondoToken(request)) !== "admin") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 });
  }
  return NextResponse.json(await getSkillInstallJobs());
}

export async function POST(request: NextRequest) {
  if (getRoleByToken(getArondoToken(request)) !== "admin") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 });
  }
  let input: SkillInstallInput;
  try {
    input = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const error =
    input && typeof input === "object"
      ? skillInstallError(input)
      : "Invalid installation request.";
  if (error) return NextResponse.json({ error }, { status: 400 });

  const parsedRunners = parseRunnerIdsInput(input);
  if ("error" in parsedRunners) {
    return NextResponse.json({ error: parsedRunners.error }, { status: 400 });
  }
  const { runnerIds } = parsedRunners;
  delete (input as { runnerIds?: unknown }).runnerIds;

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
              : "No runners registered. Connect a runner to install skills."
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
          "No connected runners with skill installation support are available.",
      },
      { status: 409 },
    );
  }

  const allAgents = SKILL_INSTALL_GROUPS.map((group) => group.agents[0]);
  const targets: SkillTarget[] = capableConnected.map((runner) => ({
    runnerId: runner.id,
    agents: allAgents,
  }));

  try {
    const job = await createSkillInstallJob({
      ...input,
      source: input.source.trim(),
      targets,
    });
    return NextResponse.json(job, { status: 202 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 409 },
    );
  }
}
