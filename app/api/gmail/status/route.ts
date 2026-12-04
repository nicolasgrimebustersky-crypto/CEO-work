import { requireOwner, errorResponse } from "@/lib/server/auth";
import { getGmailStatus } from "@/lib/server/gmail";
import { preflight, withCors } from "@/lib/server/cors";
export const OPTIONS = preflight;
export const runtime = "nodejs";
export async function GET(request: Request) {
  try {
    await requireOwner(request);
    return withCors(request, await getGmailStatus(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error, request); }
}
