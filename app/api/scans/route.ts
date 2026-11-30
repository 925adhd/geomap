import { NextRequest, NextResponse } from "next/server";
import type { Scan } from "@/lib/types";
import { requireAdmin } from "@/lib/auth";
import { sheet } from "@/lib/sheet";
import { costForCalls } from "@/lib/usage";

// Ceiling on the request body. A 7×7 scan is about 13KB; the Sheet
// itself refuses any scan over 49,000 characters (one cell's limit).
const MAX_PAYLOAD_BYTES = 200_000;

type SaveBody =
  | Scan
  | {
      scan: Scan;
      proCalls?: number;
      enterpriseAtmosphereCalls?: number;
    };

function unwrap(body: SaveBody): {
  scan: Scan;
  proCalls: number;
  enterpriseAtmosphereCalls: number;
} {
  if ("scan" in body && body.scan) {
    return {
      scan: body.scan,
      proCalls: Math.max(0, Math.floor(body.proCalls ?? 0)),
      enterpriseAtmosphereCalls: Math.max(
        0,
        Math.floor(body.enterpriseAtmosphereCalls ?? 0)
      ),
    };
  }
  // Legacy shape: bare Scan in the body. Cost columns get 0.
  return {
    scan: body as Scan,
    proCalls: 0,
    enterpriseAtmosphereCalls: 0,
  };
}

// All scan-store endpoints are admin-only. Scans live in the Google
// Sheet's Scans tab, newest first.
export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    const { scans } = await sheet<{ scans: Scan[] }>("listScans");
    return NextResponse.json({ scans });
  } catch (e) {
    console.error("[scans] GET failed:", (e as Error).message);
    return NextResponse.json({ scans: [] });
  }
}

export async function POST(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;

  // Read raw text first so we can size-cap before parsing. Stops a
  // compromised admin token from being used to stuff giant JSONB rows.
  const raw = await req.text();
  if (raw.length > MAX_PAYLOAD_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  let body: SaveBody;
  try {
    body = JSON.parse(raw) as SaveBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const { scan, proCalls, enterpriseAtmosphereCalls } = unwrap(body);
  if (!scan?.timestamp || !scan?.target?.placeId) {
    return NextResponse.json({ error: "Invalid scan payload" }, { status: 400 });
  }
  const estimatedCostUsd = costForCalls(proCalls, enterpriseAtmosphereCalls);
  try {
    await sheet("saveScans", {
      items: [
        {
          scan,
          proCalls,
          enterpriseCalls: enterpriseAtmosphereCalls,
          estimatedCostUsd,
        },
      ],
    });
  } catch (e) {
    console.error("[scans] POST failed:", (e as Error).message);
    return NextResponse.json({ error: "Save failed" }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;

  const timestamp = new URL(req.url).searchParams.get("timestamp");
  if (!timestamp) {
    return NextResponse.json({ error: "timestamp required" }, { status: 400 });
  }
  try {
    await sheet("deleteScan", { timestamp });
  } catch (e) {
    console.error("[scans] DELETE failed:", (e as Error).message);
  }
  return NextResponse.json({ ok: true });
}
