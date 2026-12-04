import { completeGmailConnection, GMAIL_COOKIE, GmailError } from "@/lib/server/gmail";
export const runtime = "nodejs";
export async function GET(request: Request) {
  let query = "gmail=connected";
  try { await completeGmailConnection(request); }
  catch (error) { query = `gmail=error&reason=${error instanceof GmailError ? encodeURIComponent(error.code) : "connection_failed"}`; }
  // Relative location is fixed: never reflect Google's query or a return URL.
  return new Response(null, { status: 303, headers: { Location: `/emails?${query}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "Set-Cookie": `${GMAIL_COOKIE}=; Path=/api/gmail/callback; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}` } });
}
