import { ApiError, errorResponse, requireCrew } from "@/lib/server/auth";
import {
  decideAssistantChange,
  getAssistantProfile,
  proposeAssistantChange,
  saveAssistantProfile,
} from "@/lib/server/assistantProfile";
import { preflight, withCors } from "@/lib/server/cors";
import { consumeRateLimit } from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const OPTIONS = preflight;
const limit = { max: 40, windowMs: 60_000, label: "assistant settings and decisions" };

function handleError(request: Request, error: unknown) {
  return errorResponse(error instanceof ApiError ? error : new ApiError(500, "Couldn’t save or load the assistant record."), request);
}

export async function GET(request: Request) {
  try {
    const caller = await requireCrew(request);
    return withCors(request, await getAssistantProfile(caller, new URL(request.url).searchParams.has("history")));
  } catch (error) {
    return handleError(request, error);
  }
}

export async function POST(request: Request) {
  try {
    const caller = await requireCrew(request);
    const input = await request.json().catch(() => null);
    if (!input || !["save", "propose", "decide"].includes(input.action)) throw new ApiError(400, "Select an assistant action.");
    await consumeRateLimit(caller.uid, "assistant_profile", limit);
    switch (input.action) {
      case "save": return withCors(request, { profile: await saveAssistantProfile(caller, input.profile, input.revision) });
      case "propose": return withCors(request, { decision: await proposeAssistantChange(caller, input.change) });
      case "decide": return withCors(request, { decision: await decideAssistantChange(caller, input.id, input.approve) });
      default: throw new ApiError(400, "Select an assistant action.");
    }
  } catch (error) {
    return handleError(request, error);
  }
}
