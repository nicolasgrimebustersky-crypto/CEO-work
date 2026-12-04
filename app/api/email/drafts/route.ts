import { metric } from "@vercel/functions";
import { ApiError, errorResponse, requireOwner } from "@/lib/server/auth";
import { preflight, withCors } from "@/lib/server/cors";
import { deleteEmailDraft, listEmailDrafts, readEmailJson, saveEmailDraft } from "@/lib/server/commercialEmail";
import { consumeRateLimit } from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request, action: "list" | "save" | "delete"): Promise<Response> {
  const started = performance.now();
  let outcome = "error";
  try {
    const caller = await requireOwner(request);
    await consumeRateLimit(caller.uid, `email_drafts_${action}`, { max: action === "list" ? 300 : 120, windowMs: 3_600_000, label: "email draft requests" });
    let response: Response;
    if (action === "list") {
      response = withCors(request, { drafts: await listEmailDrafts(caller) }, { headers: { "Cache-Control": "no-store" } });
    } else if (action === "save") {
      response = withCors(request, { draft: await saveEmailDraft(caller, await readEmailJson(request)) });
    } else {
      const id = new URL(request.url).searchParams.get("id");
      if (!id) throw new ApiError(400, "Draft id is required.");
      await deleteEmailDraft(caller, id);
      response = withCors(request, { ok: true });
    }
    outcome = "success";
    return response;
  } catch (error) {
    return errorResponse(error, request);
  } finally {
    metric("email.drafts.requests", 1, { action, outcome });
    metric("email.drafts.duration_ms", performance.now() - started, { action });
  }
}

export function GET(request: Request) { return handle(request, "list"); }
export function POST(request: Request) { return handle(request, "save"); }
export function DELETE(request: Request) { return handle(request, "delete"); }
export function OPTIONS(request: Request) {
  const response = preflight(request);
  if (response.headers.has("Access-Control-Allow-Origin")) response.headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  return response;
}
