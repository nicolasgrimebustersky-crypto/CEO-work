# Commercial email builder

The CRM's **Email builder** composes individual emails for commercial clients. Start from a client profile or the navigation menu, choose a template, edit the subject/body, save a draft, then review the recipient and confirm Send. Emails are sent through the Gmail API as **solidacreexteriorsllc@gmail.com**, appear in that mailbox's Sent folder, and are logged on the client's CRM timeline. Replies arrive in Gmail; this release does not sync the inbox into the CRM.

The CRM owner login and the sending mailbox are separate identities. Sign into the CRM with its existing owner account, then authorize the exact sending mailbox above. Crew cannot connect the mailbox, read the private email drafts, or use the send API.

## One-time Google setup

1. In [Google Cloud Console](https://console.cloud.google.com/), select a business-owned project and enable **Gmail API**.
2. Configure Google Auth Platform branding/audience. Request only `openid`, `email`, and `https://www.googleapis.com/auth/gmail.send`. The builder does not request mailbox-read permission. If the app is in Testing, add **solidacreexteriorsllc@gmail.com** as a test user. Google testing grants can expire; use the appropriate published configuration for a lasting business connection and follow Google's verification requirements if applicable.
3. Create an OAuth client of type **Web application**. Register this exact authorized redirect URI:

   `https://ceo-work.vercel.app/api/gmail/callback`

   If using a custom CRM domain, register that domain's callback instead and open the builder on that same domain. A preview requires its own registered callback and matching environment configuration. The browser that starts Connect must receive the callback; a different host will not have its security cookie. Connect Gmail from the web CRM, rather than from the native app shell.
4. Add these server-only environment variables to the correct Vercel project/environment using Vercel's environment settings or secret prompts. Never paste secrets into chat, source code, a `NEXT_PUBLIC_` variable, or client storage:

   | Variable | Value |
   | --- | --- |
   | `GMAIL_CLIENT_ID` | Google's Web application client ID |
   | `GMAIL_CLIENT_SECRET` | The matching client secret |
   | `GMAIL_REDIRECT_URI` | The exact registered callback above |
   | `GMAIL_TOKEN_ENCRYPTION_KEY` | A base64-encoded, random 32-byte key |

   Generate the encryption key securely with `openssl rand -base64 32`. Keep it stable and backed up securely. Rotating it requires reconnecting Gmail. Existing Firebase Admin credentials are also required, as with other owner API routes.
5. Redeploy after configuring the variables. Open **Email builder → Connect Gmail**, select **solidacreexteriorsllc@gmail.com**, and approve send access. The server rejects a different or unverified mailbox and incomplete scope grants.
6. Verify using a commercial test client whose email address you control. Review and explicitly confirm the send, check Gmail Sent, the recipient inbox, and the client's timeline. Implementation tests deliberately never send real mail.

## Storage and sending behavior

OAuth state is random, short-lived, single-use, hashed in `privateGmailOAuthStates`, bound to the initiating browser by an HttpOnly SameSite cookie and to the CRM owner, and protected by PKCE. The refresh token is encrypted with AES-256-GCM in `privateGmailConnections`. Drafts live in `privateEmailDrafts`. All three collections are server-only under Firestore's existing default-deny rules; no rule deployment is needed.

Drafts are scoped to the authenticated owner and business. The send endpoint resolves the commercial client and its email from the database; it does not accept a client-supplied recipient or sender. A transaction claims the draft before Gmail is called. Sent drafts cannot send again. An uncertain result stays blocked: check Gmail Sent before creating a replacement. This avoids silently retrying an email that Google may already have accepted.

Disconnect removes the CRM's stored credential and attempts Google token revocation. It does not delete sent mail. Drafts remain available for review. No bulk sending, inbox import, attachments, scheduling, or automatic outbound email is included in this release.

## Verification

Run `npm run typecheck`, `npm run lint`, `npm run test:meta`, and `npm run build`. OAuth/API tests use fake Google responses; the Firestore rules suite verifies client access to the private collections is denied. Run `npm run test:rules` with Java installed. Gmail runtime metrics are `gmail.api.requests` and `gmail.api.duration_ms`; send-route metrics are `email.send.requests`, `email.send.duration_ms`, `email.drafts.requests`, and `email.drafts.duration_ms`. Metrics contain operation/outcome tags, never email addresses or message text.

References: [Google web-server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server), [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [Gmail sending](https://developers.google.com/workspace/gmail/api/guides/sending).
