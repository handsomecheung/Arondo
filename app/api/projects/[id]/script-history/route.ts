import { NextRequest, NextResponse } from "next/server";
import { getScriptHistory, getProject } from "@/lib/store";
import { getArondoToken, verifyProjectPermission } from "@/lib/auth";
import { getRunnableScriptHistory } from "@/lib/script-history-validation";

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 50;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const token = getArondoToken(req);

  if (!(await verifyProjectPermission(id, token))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const project = await getProject(id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  const history = await getScriptHistory(id);
  if (req.nextUrl.searchParams.get("validate") !== "1") {
    return NextResponse.json(history);
  }

  const requestedLimit = Number(req.nextUrl.searchParams.get("limit"));
  const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.min(Math.floor(requestedLimit), MAX_LIMIT)
    : DEFAULT_LIMIT;

  const runnable = await getRunnableScriptHistory(project, history, limit);
  return NextResponse.json(runnable);
}

export const dynamic = "force-dynamic";
