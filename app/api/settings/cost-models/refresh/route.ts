import { NextRequest, NextResponse } from "next/server";
import { getArondoToken, getRoleByToken } from "@/lib/auth";
import { isGoogleCostRefreshConfigured, refreshCostModels } from "@/lib/costModelsRefresh";

export async function POST(request: NextRequest) {
  const token = getArondoToken(request);
  if (getRoleByToken(token) !== "admin") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 });
  }

  if (!isGoogleCostRefreshConfigured()) {
    return NextResponse.json(
      { error: "GOOGLE_GENERATIVE_AI_API_KEY is not configured" },
      { status: 400 },
    );
  }

  const result = await refreshCostModels();
  if (result.cooldownRemainingMs !== undefined) {
    return NextResponse.json(
      {
        error: result.error,
        cooldownRemainingMs: result.cooldownRemainingMs,
        lines: result.lines,
        lastRefreshedAt: result.lastRefreshedAt,
      },
      { status: 429 },
    );
  }

  if (!result.refreshed) {
    return NextResponse.json(
      {
        error: result.error || "Failed to refresh cost models",
        lines: result.lines,
        lastRefreshedAt: result.lastRefreshedAt,
      },
      { status: 500 },
    );
  }

  return NextResponse.json({
    lines: result.lines,
    lastRefreshedAt: result.lastRefreshedAt,
  });
}
