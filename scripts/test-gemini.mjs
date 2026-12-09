import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { GoogleGenAI } from "@google/genai";

// .env.local is gitignored. Never print credentials or send CRM data here.
if (existsSync(".env.local")) loadEnvFile(".env.local");

const apiKey = process.env.GEMINI_API_KEY?.trim();
const model = process.env.GEMINI_MODEL?.trim() || "gemini-4-hydrogen";
// Google lists these general-purpose models on the Free Tier. Billing still
// follows the project that issued the key.
const freeTierModels = new Set(["gemini-4-hydrogen", "gemini-3.5-flash-lite"]);

if (!apiKey) {
  console.error(
    "Missing GEMINI_API_KEY. Create a key at https://aistudio.google.com/apikey " +
      "and save GEMINI_API_KEY=your_key in .env.local, then run npm run test:gemini.",
  );
  process.exitCode = 1;
} else if (!freeTierModels.has(model)) {
  console.error(`Choose a Free Tier model for GEMINI_MODEL (${[...freeTierModels].join(" or ")}).`);
  process.exitCode = 1;
} else {
  try {
    const client = new GoogleGenAI({ apiKey });
    const interaction = await client.interactions.create(
      {
        model,
        input: "Reply with one short sentence confirming that this Gemini API connection works.",
        store: false,
        generation_config: { thinking_level: "low", max_output_tokens: 256 },
      },
      { timeout_ms: 30_000, retries: { strategy: "none" } },
    );
    if (interaction.status !== "completed" || !interaction.output_text?.trim()) {
      throw new Error("The interaction did not return a completed text reply.");
    }
    console.log(`Model: ${model}`);
    console.log(`Reply: ${interaction.output_text.trim()}`);
  } catch (error) {
    // Provider errors can contain request details; do not dump them or the key.
    const status = Number(error?.status ?? error?.statusCode);
    if (status === 402) {
      console.error(
        "Gemini returned HTTP 402. Use a key from a project labeled Free Tier in Google AI Studio.",
      );
    } else {
      console.error(
        `Gemini test failed${Number.isFinite(status) ? ` (HTTP ${status})` : ""}. ` +
          "Check the API key, model access, project quota, and network connection in Google AI Studio.",
      );
    }
    process.exitCode = 1;
  }
}
