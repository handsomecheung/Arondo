import { NextRequest, NextResponse } from "next/server";
import { execFile } from "child_process";
import { promisify } from "util";
import { getArondoToken, getRoleByToken } from "@/lib/auth";
import { isGitHubOrGitSource, parseSkillsListOutput } from "@/lib/skills";

const execFileAsync = promisify(execFile);

// Cache discovered skills in memory for 5 minutes per source
const cache = new Map<string, { timestamp: number; skills: Array<{ name: string; description: string }> }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

export async function GET(request: NextRequest) {
  if (getRoleByToken(getArondoToken(request)) !== "admin") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 });
  }

  const source = request.nextUrl.searchParams.get("source")?.trim();
  if (!source || !isGitHubOrGitSource(source)) {
    return NextResponse.json(
      { error: "Invalid repository source. Enter an owner/repo or Git repository URL." },
      { status: 400 },
    );
  }

  const cached = cache.get(source);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return NextResponse.json({ skills: cached.skills });
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      "npx",
      ["--yes", "skills@latest", "add", source, "--list"],
      { timeout: 30000, env: { ...process.env, CI: "1" } },
    );

    const skills = parseSkillsListOutput(stdout || stderr || "");
    cache.set(source, { timestamp: Date.now(), skills });
    return NextResponse.json({ skills });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `Failed to discover skills from source: ${message}` },
      { status: 500 },
    );
  }
}
