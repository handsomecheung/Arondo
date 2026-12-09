import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { runnerManager } from "@/lib/runner-manager";
import { getArondoToken, verifyRunnerPermission } from "@/lib/auth";
import { getConfigDir } from "@/lib/config";
import { writeLockedFile } from "@/lib/fileLock";
import { pickRandomAllowedRunnerId } from "@/lib/runner-selection";

const MAX_UPLOAD_SIZE = 50 * 1024 * 1024; // 50MB

export async function POST(request: NextRequest) {
  const formData = await request.formData();
  const file = formData.get("file");
  const runnerInput = formData.get("runner");
  const sessionId = formData.get("sessionId");

  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "file is required" },
      { status: 400 }
    );
  }

  const token = getArondoToken(request);
  let runnerId = typeof runnerInput === "string" ? runnerInput.trim() : "";
  if (!runnerId) {
    runnerId = (await pickRandomAllowedRunnerId(token)) ?? "";
    if (!runnerId) {
      return NextResponse.json(
        { error: "No available runners" },
        { status: 400 }
      );
    }
  }

  if (!(await verifyRunnerPermission(runnerId, token))) {
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403 }
    );
  }

  if (!runnerManager.getRunner(runnerId)) {
    return NextResponse.json(
      { error: "Runner not found or disconnected" },
      { status: 503 }
    );
  }

  if (file.size > MAX_UPLOAD_SIZE) {
    return NextResponse.json(
      { error: `File too large (max ${MAX_UPLOAD_SIZE / 1024 / 1024}MB)` },
      { status: 413 }
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const content = buffer.toString("base64");
  const validSessionId = typeof sessionId === "string" && sessionId.trim() ? path.basename(sessionId.trim()) : undefined;

  // Save a copy in the session's directory on the server
  let serverFilename: string | undefined;
  if (validSessionId) {
    try {
      const sessionFilesDir = path.join(getConfigDir(), "sessions", validSessionId, "files");
      const prefixedFilename = `${Date.now()}_${path.basename(file.name)}`;
      await writeLockedFile(path.join(sessionFilesDir, prefixedFilename), buffer);
      serverFilename = prefixedFilename;
    } catch {
      // Best-effort local copy
    }
  }

  try {
    const result = await runnerManager.sendRequest(
      runnerId,
      "fs.upload",
      { filename: file.name, content },
      60_000
    );

    return NextResponse.json({
      runnerId,
      path: result.path,
      dir: result.dir,
      serverFilename,
      filename: file.name,
      size: file.size,
      mimeType: file.type || undefined,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error.message || "Failed to upload file" },
      { status: 500 }
    );
  }
}

export const dynamic = "force-dynamic";
