import { NextRequest, NextResponse } from "next/server";
import {
  getArondoToken,
  getRoleByToken,
  readTokensConfig,
  updateTokensConfig,
  generateToken,
  generateUniqueColor,
  hashToken,
  getTokenPrefix,
  findClientByToken,
  toPublicClientToken,
  type TokenInfo,
} from "@/lib/auth";
import crypto from "crypto";

function generateUUID(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return crypto.randomBytes(16).toString("hex");
}

function findClientTokenIndex(
  clients: TokenInfo[],
  { uuid, role, token }: { uuid?: string | null; role?: string | null; token?: string | null },
): number {
  if (uuid) {
    return clients.findIndex((t) => t.uuid === uuid && (!role || t.type === role));
  }
  if (token && role) {
    const matched = findClientByToken(clients, token);
    if (!matched || matched.type !== role) return -1;
    return clients.indexOf(matched);
  }
  return -1;
}

export async function GET(request: NextRequest) {
  const token = getArondoToken(request);
  const role = getRoleByToken(token);

  if (role !== "admin") {
    return NextResponse.json({ error: "Forbidden: Admin role required" }, { status: 403 });
  }

  try {
    let config = await readTokensConfig();
    const missingColor = config.clients.some((t) => !t.color);
    if (missingColor) {
      await updateTokensConfig((cfg) => {
        for (const client of cfg.clients) {
          if (!client.color) {
            const existingColors = cfg.clients.map((t) => t.color).filter((c): c is string => !!c);
            client.color = generateUniqueColor(existingColors);
          }
        }
      });
      config = await readTokensConfig();
    }
    return NextResponse.json(config.clients.map(toPublicClientToken));
  } catch {
    return NextResponse.json({ error: "Failed to load tokens" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const token = getArondoToken(request);
  const role = getRoleByToken(token);

  if (role !== "admin") {
    return NextResponse.json({ error: "Forbidden: Admin role required" }, { status: 403 });
  }

  try {
    const { name } = await request.json();
    if (!name || !name.trim()) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    // Generate a secure user token; only its hash and prefix are persisted
    const generatedUserToken = generateToken();
    const tokenPrefix = getTokenPrefix(generatedUserToken);
    const generatedUuid = generateUUID();
    await updateTokensConfig((config) => {
      const existingColors = config.clients.map((t) => t.color).filter((c): c is string => !!c);
      const generatedColor = generateUniqueColor(existingColors);
      config.clients.push({
        tokenHash: hashToken(generatedUserToken),
        tokenPrefix,
        uuid: generatedUuid,
        name: name.trim(),
        type: "user",
        color: generatedColor
      });
    });

    return NextResponse.json({
      success: true,
      token: generatedUserToken,
      tokenPrefix,
      uuid: generatedUuid,
    });
  } catch {
    return NextResponse.json({ error: "Failed to generate token" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const token = getArondoToken(request);
  const role = getRoleByToken(token);

  if (role !== "admin") {
    return NextResponse.json({ error: "Forbidden: Admin role required" }, { status: 403 });
  }

  try {
    const { uuid, role: targetRole, token: targetToken, name } = await request.json();
    if (!name || !name.trim() || (!uuid && (!targetRole || !targetToken))) {
      return NextResponse.json({ error: "uuid (or role and token) and name are required" }, { status: 400 });
    }

    const found = await updateTokensConfig((config) => {
      const tokenIndex = findClientTokenIndex(config.clients, {
        uuid,
        role: targetRole,
        token: targetToken,
      });
      if (tokenIndex === -1) return false;
      config.clients[tokenIndex].name = name.trim();
      return true;
    });

    if (!found) {
      return NextResponse.json({ error: "Token not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Failed to update token name" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const token = getArondoToken(request);
  const role = getRoleByToken(token);

  if (role !== "admin") {
    return NextResponse.json({ error: "Forbidden: Admin role required" }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const uuid = searchParams.get("uuid");
    const targetRole = searchParams.get("role");
    const targetToken = searchParams.get("token");

    if (!uuid && (!targetRole || !targetToken)) {
      return NextResponse.json({ error: "Missing uuid (or role and token)" }, { status: 400 });
    }

    const found = await updateTokensConfig((config) => {
      const tokenIndex = findClientTokenIndex(config.clients, {
        uuid,
        role: targetRole,
        token: targetToken,
      });
      if (tokenIndex === -1) return false;
      config.clients.splice(tokenIndex, 1);
      return true;
    });

    if (!found) {
      return NextResponse.json({ error: "Token not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Failed to delete token" }, { status: 500 });
  }
}

export const dynamic = "force-dynamic";
