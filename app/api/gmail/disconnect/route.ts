import { requireOwner, errorResponse } from "@/lib/server/auth";
import { disconnectGmail } from "@/lib/server/gmail";
import { preflight, withCors } from "@/lib/server/cors";
export const OPTIONS = preflight;
export const runtime = "nodejs";
export async function POST(request: Request) {
  try { await requireOwner(request); await disconnectGmail(); return withCors(request, { ok: true }, { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return errorResponse(error, request); }
}
