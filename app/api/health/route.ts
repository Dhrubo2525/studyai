import { NextResponse } from "next/server";
import { getAIStatus } from "@/lib/ai";
import { isPostgres, row } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await row<{ ok: number }>("SELECT 1 AS ok");
    const ai = await getAIStatus();
    return NextResponse.json(
      {
        ok: true,
        database: isPostgres() ? "postgresql" : "sqlite",
        ai: {
          provider: ai.provider,
          mode: ai.mode,
          reachable: ai.reachable,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Health check failed.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
