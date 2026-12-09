# CRM assistant

Open **CRM assistant** on the Dashboard. Type a command or tap the microphone,
speak, review the transcript, and send it. In **Voice chat**, tap the microphone
to start a turn. The assistant sends the transcribed question when you finish
speaking and reads its reply with an on-device voice. Say “choose first” or
“choose second” to select a result. Confirm a proposed write on screen.

Browser dictation requires on-device speech recognition. The assistant can
prepare the English language pack when the browser supports it. On devices
without that support, use the device keyboard's dictation in the same input.

| Try saying | What the assistant does |
| --- | --- |
| Show me tomorrow's jobs | Shows the schedule and opens a selected job |
| Find a client, address, or invoice number | Searches the CRM records you can view |
| My overdue follow-ups | Shows relevant tasks and lets you review a completion |
| Remind me tomorrow to call back | Prepares a follow-up for confirmation |
| Add note for Maya Lee saying Use the side gate | Lets you select the client and review the note |
| Edit client Maya Lee | Opens the normal client editor |
| Schedule a job for Maya Lee | Opens the job form with the selected client |
| Draft an estimate for Maya Lee | Opens the normal estimate editor |
| Record a payment for invoice 1008 | Opens the owner’s payment form for the selected invoice |
| Text Maya Lee saying I’m on the way | Opens the normal SMS composer with the text filled in |
| Draft an email for a commercial client | Opens the owner's email builder |
| Open expenses | Opens that CRM section |
| Record an expense | Opens the existing expense and receipt form |
| Create a route | Starts the route builder |
| Start a team chat | Opens the new conversation form |
| What can you do? | Lists the sections available to your account |
| What do you remember? | Reads back the saved memory |
| Decision history | Opens the review and decision history |

Exact commands, record searches, and workflow data stay in the CRM. Gemini
helps route less direct navigation requests using a fixed vocabulary of common
CRM words. Google AI Studio Free Tier receives no raw requests, transcripts,
customer data, CRM results, or tool results from this feature. Direct commands
work when Gemini is unavailable. File uploads, payments, sending, and other
screen-specific actions use the existing CRM screens and controls.

## Personalization and decisions

**Settings** saves the assistant name, private memory, voice preference,
allowed actions, and shortcut phrases for the signed-in account. These live in
Firestore and carry a settings revision. The app loads the saved profile on
the dashboard, including after a new deployment.

**History** shows the most recent 40 settings changes and action decisions
with the signed-in actor, time, applicable rules revision, and result.
Follow-up creation, completion, and client notes use a server-created review.
The server checks the workspace and permission again, requires the same sign-in
session, and applies the CRM write and outcome in one transaction. A retry
returns the existing outcome. Changes to the saved rules or target require a
fresh review. Closing the review leaves it pending until it expires.

The model can choose only an allowed screen ID. It has no CRM tool access.
CRM records, approval details, saved memory, and speech audio never enter
the Gemini request. The assistant has no operations for deleting records,
charging cards, spending money, changing permissions, or sending messages on
its own. Job forms opened from the assistant skip automatic customer texts.
The normal composer is available for a user-reviewed send.

## Gemini API configuration

1. Choose a project labeled **Free Tier** in [Google AI Studio Projects](https://aistudio.google.com/projects).
2. Create a key for that project on the [API Keys page](https://aistudio.google.com/apikey).
   A key inherits the project’s billing tier.
3. Put the key in the gitignored `.env.local` as `GEMINI_API_KEY`. For a release,
   verify the project's Free Tier label before saving that key as a Vercel
   Production secret. Set `GEMINI_ASSISTANT_ENABLED=true` only after release
   verification. The default preserves local CRM commands and disables
   outbound Gemini requests in production builds.
4. Run `npm run test:gemini` with Node.js 22 or later for a single generic API
   test. The command uses `client.interactions.create` with `store: false`.

`gemini-3.5-flash-lite` is the default. You can set `GEMINI_MODEL=gemini-4-hydrogen`
to select the other supported Free Tier model. An HTTP 402 means the key's
project is configured for paid Prepay and needs a Free Tier project key for
this setup.

- [Getting started](https://aistudio.google.com/docs/get-started.md)
- [Choosing a model](https://aistudio.google.com/docs/choosing-a-model.md)
- [Gemini project billing](https://aistudio.google.com/docs/billing.md)
- [Optional Gemini skill and Docs MCP server](https://aistudio.google.com/docs/coding-agents.md)
