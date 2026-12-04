import { NextRequest, NextResponse } from "next/server";
import { deleteSession, getSession, updateSession } from "@/lib/store";
import { eventBus } from "@/lib/event-bus";
import { runnerManager } from "@/lib/runner-manager";
import { getArondoToken, verifySessionPermission } from "@/lib/auth";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const token = getArondoToken(req);
  if (!(await verifySessionPermission(id, token))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const session = await getSession(id);
  if (!session) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  return NextResponse.json(session);
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const token = getArondoToken(req);
  if (!(await verifySessionPermission(id, token))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const session = await getSession(id);

  if (!session) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  try {
    runnerManager.removeTasksForSession(id);
    await deleteSession(id);
    eventBus.publish({ type: "session_deleted", payload: { id } });
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("Failed to delete session:", error);
    return NextResponse.json(
      { error: error.message || "Failed to delete session" },
      { status: 500 }
    );
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const token = getArondoToken(req);
  if (!(await verifySessionPermission(id, token))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const body = await req.json();
  const { name, agentType, model, pinned } = body as { name?: string; agentType?: string; model?: string; pinned?: boolean };
  if (model !== undefined && typeof model !== "string") {
    return NextResponse.json({ error: "model must be a string" }, { status: 400 });
  }

  const session = await getSession(id);
  if (!session) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  try {
    const patch: Record<string, any> = {};
    let touchUpdatedAt = true;
    if (name !== undefined) patch.name = name;
    if (agentType !== undefined) {
      patch.agentType = agentType;
      patch.model = model?.trim() || undefined;
      patch.autoLockedAgentType = undefined;
      patch.autoLockedAgentModel = undefined;
      patch.autoLockedAgentEffort = undefined;
      patch.autoLockedAgyQuotaGroup = undefined;
      if (agentType !== "auto" || patch.model) {
        patch.freeModelsFirst = undefined;
      }
    }
    if (model !== undefined && agentType === undefined) {
      patch.model = model.trim() || undefined;
      if (patch.model) {
        patch.freeModelsFirst = undefined;
      }
    }
    if (pinned !== undefined) {
      patch.pinnedAt = pinned ? new Date().toISOString() : undefined;
      if (name === undefined && agentType === undefined && model === undefined) {
        touchUpdatedAt = false;
      }
    }
    const updated = await updateSession(id, patch, { touchUpdatedAt });
    eventBus.publish({ type: "session_updated", payload: updated });
    return NextResponse.json(updated);
  } catch (error: any) {
    console.error("Failed to update session:", error);
    return NextResponse.json(
      { error: error.message || "Failed to update session" },
      { status: 500 }
    );
  }
}

export const dynamic = "force-dynamic";
