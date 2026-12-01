import { NextRequest, NextResponse } from "next/server";
import { getArondoToken, getRoleByToken } from "@/lib/auth";
import { readInstalledSkillsCache } from "@/lib/installed-skills-cache";

export async function GET(request: NextRequest) {
  if (getRoleByToken(getArondoToken(request)) !== "admin") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 });
  }

  const cache = await readInstalledSkillsCache();
  return NextResponse.json({
    cached: cache !== null,
    updatedAt: cache?.updatedAt ?? null,
    runners: cache ? Object.values(cache.runners) : [],
  });
}
