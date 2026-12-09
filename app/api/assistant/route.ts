import { GoogleGenAI } from "@google/genai";
import { isAdmin } from "@/lib/auth/roles";
import {
  ASSISTANT_DESTINATIONS,
  DEFAULT_GEMINI_MODEL,
  FREE_GEMINI_MODELS,
  canOpenDestination,
  validAssistantWords,
} from "@/lib/crmAssistant";
import { ApiError, errorResponse, requireCrew } from "@/lib/server/auth";
import { preflight, withCors } from "@/lib/server/cors";
import { consumeRateLimit, type RateLimitRule } from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const maxDuration = 25;
export const OPTIONS = preflight;

const ROUTER_LIMIT: RateLimitRule = { max: 20, windowMs: 60_000, label: "assistant requests" };

export async function POST(request: Request): Promise<Response> {
  try {
    const caller = await requireCrew(request);
    const body = await request.json().catch(() => null);
    if (!validAssistantWords(body?.words)) throw new ApiError(400, "Choose a CRM screen or try a shorter command.");

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    const deployed = process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";
    if (!apiKey || (deployed && process.env.GEMINI_ASSISTANT_ENABLED !== "true")) {
      return withCors(request, { destination: null, available: false });
    }
    const model = FREE_GEMINI_MODELS.find((candidate) => candidate === process.env.GEMINI_MODEL?.trim()) ?? DEFAULT_GEMINI_MODEL;
    const destinations = ASSISTANT_DESTINATIONS.filter((entry) => canOpenDestination(entry, isAdmin(caller.email)));
    await consumeRateLimit(caller.uid, "assistant_router", ROUTER_LIMIT);

    try {
      const client = new GoogleGenAI({ apiKey, vertexai: false });
      const choices = destinations.map(({ id, label, aliases }) => ({ id, label, aliases }));
      const interaction = await client.interactions.create(
        {
          model,
          store: false,
          system_instruction: "Route generic navigation words to one CRM screen. Reply with exactly one destination id from the list, or 'none' if unclear. Never interpret navigation as permission to change data.",
          input: JSON.stringify({ words: body.words, choices }),
          generation_config: { thinking_level: model === "gemini-3.5-flash-lite" ? "minimal" : "low", max_output_tokens: 1024 },
        },
        { timeout_ms: 12_000, retries: { strategy: "none" } },
      );
      if (interaction.status !== "completed") return withCors(request, { destination: null, available: false });
      const id = interaction.output_text?.trim().toLowerCase();
      const destination = destinations.find((entry) => entry.id === id);
      return withCors(request, { destination: destination?.id ?? null, available: true });
    } catch {
      return withCors(request, { destination: null, available: false });
    }
  } catch (error) {
    return errorResponse(error, request);
  }
}
