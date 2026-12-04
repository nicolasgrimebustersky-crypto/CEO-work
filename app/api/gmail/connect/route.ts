import { requireOwner, errorResponse } from "@/lib/server/auth";
import { GmailError, gmailAuthorizationUrl, GMAIL_COOKIE } from "@/lib/server/gmail";
export const runtime = "nodejs";
export async function POST(request: Request) {
  try {
    const caller = await requireOwner(request);
    const redirectUri = process.env.GMAIL_REDIRECT_URI;
    if (redirectUri && new URL(request.url).origin !== new URL(redirectUri).origin) {
      return Response.json({ error: "Connect Gmail from the production app, where its Google callback is configured.", code: "production_required" }, { status: 400 });
    }
    const result = await gmailAuthorizationUrl(caller.uid);
    return Response.json({ url: result.url }, { headers: { "Cache-Control": "no-store",
      "Set-Cookie": `${GMAIL_COOKIE}=${result.cookieValue}; Path=/api/gmail/callback; HttpOnly; SameSite=Lax; Max-Age=600${process.env.NODE_ENV === "production" ? "; Secure" : ""}` } });
  } catch (error) {
    if (error instanceof GmailError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
    return errorResponse(error);
  }
}
