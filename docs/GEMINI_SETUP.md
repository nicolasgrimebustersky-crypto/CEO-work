# Gemini Interactions API setup

CEO-work uses the official JavaScript SDK, `@google/genai`. The initial test
uses `client.interactions.create` and `gemini-4-hydrogen`, the current stable
general-purpose model recommended in Google's getting-started guide, checked
on December 8, 2026. Override it with `GEMINI_MODEL` when needed.

## Local setup

1. Create a Gemini API key at <https://aistudio.google.com/apikey>.
2. Save it in the gitignored `.env.local` file:

   ```dotenv
   GEMINI_API_KEY=your_key
   GEMINI_MODEL=gemini-4-hydrogen
   ```

3. With Node.js 22 or later, run `npm run test:gemini` from the repository root.

The command makes one Interactions API call with a generic connection-check
prompt, no CRM records, no tools, no automatic retries, and `store: false`.
It prints only the model and reply. A missing key stops the command before
any API call. This manual test is not part of CI and does not send emails or
change CRM records.

## Deployment

When the CRM agent is implemented, add `GEMINI_API_KEY` to the Vercel project's
Production environment as a Secret, then redeploy. Keep the key server-only;
never use a `NEXT_PUBLIC_` prefix or include it in a committed file.

## Next integration step

This setup installs the SDK and verifies API connectivity. It does not yet add
an AI chat interface or grant an agent CRM actions. Those actions should use
the existing authenticated server operations and the signed-in user's role
and organization. Choose the first CRM workflow after the connection test.

## Optional developer tools

With the owner's approval, install Google's `gemini-api-dev` skill and configure
the public Gemini Docs MCP server for current SDK and API documentation.

- [Getting started](https://aistudio.google.com/docs/get-started.md)
- [Choosing a model](https://aistudio.google.com/docs/choosing-a-model.md)
- [Coding agents, skill, and MCP setup](https://aistudio.google.com/docs/coding-agents.md)
