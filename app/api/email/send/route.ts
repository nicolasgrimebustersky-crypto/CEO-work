import { metric } from "@vercel/functions";
import { errorResponse, requireOwner } from "@/lib/server/auth";
import { readEmailJson, emailRecordId, sendEmailDraft } from "@/lib/server/commercialEmail";
import { preflight, withCors } from "@/lib/server/cors";
import { consumeRateLimit } from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const started = performance.now();
  let outcome = "error";
  try {
    const caller = await requireOwner(request);
    const input = await readEmailJson(request);
    const id = emailRecordId(input.draftId);
    await consumeRateLimit(caller.uid, "email_send", { max: 20, windowMs: 3_600_000, label: "commercial emails" });
    const result = await sendEmailDraft(caller, id, request);
    outcome = result.status;
    return withCors(request, result);
  } catch (error) {
    return errorResponse(error, request);
  } finally {
    metric("email.send.requests", 1, { outcome });
    metric("email.send.duration_ms", performance.now() - started);
  }
}

export const OPTIONS = preflight;
