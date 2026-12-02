import { NextRequest, NextResponse } from "next/server";
import { getArondoToken, getRoleByToken } from "@/lib/auth";
import { upsertInstalledSkillsCacheRunner } from "@/lib/installed-skills-cache";
import { runnerManager } from "@/lib/runner-manager";

export async function GET(request: NextRequest) {
  if (getRoleByToken(getArondoToken(request)) !== "admin") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 });
  }

  const runnerId = request.nextUrl.searchParams.get("runnerId")?.trim();
  if (!runnerId) {
    return NextResponse.json(
      { error: "runnerId parameter is required" },
      { status: 400 },
    );
  }

  const runner = runnerManager.getRunner(runnerId)?.info;
  if (!runner) {
    return NextResponse.json(
      { error: `Runner ${runnerId} not found` },
      { status: 404 },
    );
  }

  if (!runner.connected) {
    return NextResponse.json(
      { error: `Runner ${runner.name} is disconnected` },
      { status: 400 },
    );
  }

  if (
    Array.isArray(runner.capabilities) &&
    !runner.capabilities.includes("skills.list")
  ) {
    return NextResponse.json(
      {
        error: `Update and restart runner ${runner.name} to list installed skills.`,
      },
      { status: 409 },
    );
  }

  try {
    const result = await runnerManager.sendRequest(
      runnerId,
      "skills.list",
      { runnerId },
      60_000,
    );

    const skills = Array.isArray(result?.skills) ? result.skills : [];
    const raw = typeof result?.raw === "string" ? result.raw : "";
    const updatedAt = Date.now();

    await upsertInstalledSkillsCacheRunner({
      runnerId,
      runnerName: runner.name,
      hostname: runner.hostname,
      skills,
      raw,
      updatedAt,
    });

    return NextResponse.json({
      runnerId,
      runnerName: runner.name,
      hostname: runner.hostname,
      skills,
      raw,
      updatedAt,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `Failed to list installed skills on ${runner.name}: ${message}` },
      { status: 500 },
    );
  }
}
