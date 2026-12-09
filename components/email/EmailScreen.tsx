"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useCustomers } from "@/components/providers/CustomersProvider";
import { useTeam } from "@/components/providers/TeamProvider";
import { ScreenHeader } from "@/components/shell/ScreenHeader";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import {
  EMAIL_TEMPLATES,
  buildCommercialEmail,
  renderCommercialEmail,
  type CommercialEmailTemplateId,
} from "@/lib/commercialEmail";
import { apiUrl } from "@/lib/apiBase";
import { isDemoMode } from "@/lib/demo/enabled";
import {
  emailApi,
  type EmailDraft,
  type GmailConnection,
} from "@/lib/emailClient";
import { customerName } from "@/lib/format";
import { routes } from "@/lib/routes";

const FIELD =
  "mt-1 w-full rounded-xl border border-line bg-surface-2 px-3 py-3 text-base text-ink focus:border-accent focus:outline-none disabled:opacity-60";
const LOCKED = new Set(["sending", "sent", "uncertain"]);

export function EmailScreen() {
  const { isAdmin } = useTeam();
  return (
    <div className="flex h-full flex-col">
      <ScreenHeader
        title="Commercial emails"
        subtitle="Personal emails, sent from your Gmail"
      />
      {isAdmin ? (
        <EmailWorkspace />
      ) : (
        <p className="p-6 text-base font-semibold text-muted">
          Commercial email is available to the owner account.
        </p>
      )}
    </div>
  );
}

function EmailWorkspace() {
  const params = useSearchParams();
  const { customers, loading: customersLoading } = useCustomers();
  const commercial = useMemo(
    () =>
      customers.filter((customer) => customer.propertyType === "commercial"),
    [customers],
  );
  const [customerId, setCustomerId] = useState(params.get("customer") ?? "");
  const customer = commercial.find((item) => item.id === customerId);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftStatus, setDraftStatus] = useState<EmailDraft["status"]>("draft");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState(buildCommercialEmail("blank", {}).body);
  const [drafts, setDrafts] = useState<EmailDraft[]>([]);
  const [connection, setConnection] = useState<GmailConnection | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [crossOrigin, setCrossOrigin] = useState(false);
  const locked = LOCKED.has(draftStatus);
  const callbackError = params.get("gmail") === "error";

  async function reload() {
    const [status, saved] = await Promise.all([
      emailApi<GmailConnection>("/api/gmail/status"),
      emailApi<{ drafts: EmailDraft[] }>("/api/email/drafts"),
    ]);
    setConnection(status);
    setDrafts(saved.drafts);
    const refreshed = saved.drafts.find((draft) => draft.id === draftId);
    if (refreshed) setDraftStatus(refreshed.status);
  }

  useEffect(() => {
    let active = true;
    setCrossOrigin(
      new URL(apiUrl("/api/gmail/connect"), window.location.href).origin !==
        window.location.origin,
    );
    if (isDemoMode) {
      setLoading(false);
      return;
    }
    Promise.all([
      emailApi<GmailConnection>("/api/gmail/status"),
      emailApi<{ drafts: EmailDraft[] }>("/api/email/drafts"),
    ])
      .then(([status, saved]) => {
        if (active) {
          setConnection(status);
          setDrafts(saved.drafts);
        }
      })
      .catch((err) => {
        if (active)
          setError(
            err instanceof Error
              ? err.message
              : "Could not load email settings.",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function newDraft() {
    if (dirty && !window.confirm("Discard the unsaved changes in this email?"))
      return;
    setDraftId(null);
    setDraftStatus("draft");
    setSubject("");
    setBody(buildCommercialEmail("blank", {}).body);
    setDirty(false);
    setNotice("");
    setError("");
  }

  function applyTemplate(id: CommercialEmailTemplateId) {
    if (
      body.trim() &&
      body !== buildCommercialEmail("blank", {}).body &&
      !window.confirm("Replace this email with the selected template?")
    )
      return;
    const template = buildCommercialEmail(id, customer ?? {});
    setSubject(template.subject);
    setBody(template.body);
    setDirty(true);
    setNotice("");
  }

  async function save(): Promise<EmailDraft | null> {
    if (!customer || !subject.trim() || !body.trim() || locked) return null;
    const payload = {
      ...(draftId ? { id: draftId } : {}),
      customerId,
      subject,
      body,
    };
    const draft = isDemoMode
      ? {
          ...payload,
          id: draftId ?? crypto.randomUUID(),
          status: "draft" as const,
          updatedAt: new Date().toISOString(),
        }
      : (
          await emailApi<{ draft: EmailDraft }>(
            "/api/email/drafts",
            "POST",
            payload,
          )
        ).draft;
    setDraftId(draft.id);
    setDraftStatus(draft.status);
    setDirty(false);
    setDrafts((previous) => [
      draft,
      ...previous.filter((item) => item.id !== draft.id),
    ]);
    return draft;
  }

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not complete that action.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    // The preview and confirmation retain their content on failure; an ambiguous
    // Gmail response is locked until the saved server state is checked.
    await perform(async () => {
      const draft = await save();
      if (!draft)
        throw new Error(
          "Choose a commercial client and complete the email first.",
        );
      setConfirming(false);
      try {
        const receipt = await emailApi<{
          ok: boolean;
          id: string;
          status?: EmailDraft["status"];
          warning?: string;
        }>("/api/email/send", "POST", { draftId: draft.id });
        setDraftStatus(receipt.status ?? "sent");
        setNotice(receipt.warning || `Email sent to ${customer?.email}.`);
      } catch (err) {
        // A dropped HTTP connection does not prove Gmail rejected the message.
        setDraftStatus("uncertain");
        try {
          const saved = await emailApi<{ drafts: EmailDraft[] }>(
            "/api/email/drafts",
          );
          setDrafts(saved.drafts);
          const current = saved.drafts.find((item) => item.id === draft.id);
          if (current) setDraftStatus(current.status);
        } catch {
          /* Keep the safe uncertain state until an explicit refresh. */
        }
        throw err;
      }
      try {
        await reload();
      } catch {
        setError(
          "Email was sent, but history could not be refreshed. Refresh before taking another action.",
        );
      }
    });
  }

  function openDraft(draft: EmailDraft) {
    if (dirty && !window.confirm("Discard the unsaved changes in this email?"))
      return;
    setDraftId(draft.id);
    setDraftStatus(draft.status);
    setCustomerId(draft.customerId);
    setSubject(draft.subject);
    setBody(draft.body);
    setDirty(false);
    setNotice("");
    setError("");
  }

  const ready = Boolean(
    customer?.email && subject.trim() && body.trim() && !locked && !busy,
  );

  return (
    <div className="flex-1 overflow-y-auto p-4 desktop:p-6">
      <div className="mx-auto flex max-w-6xl flex-col gap-5">
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-surface-2 p-4">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-widest text-muted">
              Sending account
            </p>
            <p className="mt-1 break-all font-bold text-ink">
              solidacreexteriorsllc@gmail.com
            </p>
            <p className="mt-1 text-sm text-muted">
              {isDemoMode
                ? "Demo preview · emails are never sent"
                : loading
                  ? "Checking Gmail connection…"
                  : connection?.error
                    ? "Gmail connection needs attention. Refresh or reconnect before sending."
                    : connection?.connected
                    ? `Connected as ${connection.email}`
                    : connection?.configured
                      ? "Connect Gmail to send from this address."
                      : "Gmail setup is required before connecting."}
            </p>
          </div>
          {!isDemoMode ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={busy || loading}
                onClick={() => void perform(reload)}
              >
                Refresh
              </Button>
              {connection?.connected ? (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setDisconnecting(true)}
                >
                  Disconnect Gmail
                </Button>
              ) : (
                <Button
                  disabled={
                    busy || loading || !connection?.configured || crossOrigin
                  }
                  onClick={() =>
                    void perform(async () => {
                      const result = await emailApi<{ url: string }>(
                        "/api/gmail/connect",
                        "POST",
                        {},
                      );
                      window.location.assign(result.url);
                    })
                  }
                >
                  Connect Gmail
                </Button>
              )}
            </div>
          ) : null}
        </section>
        {crossOrigin ? (
          <p className="text-sm text-muted">
            Connect Gmail from the web CRM in your browser. Gmail authorization
            cannot finish inside this app shell.
          </p>
        ) : null}
        {callbackError ? (
          <p
            role="alert"
            className="rounded-xl border border-danger/50 p-3 text-ink"
          >
            Gmail could not be connected. Please try again using
            solidacreexteriorsllc@gmail.com.
          </p>
        ) : null}
        {params.get("gmail") === "connected" && connection?.connected ? (
          <p role="status" className="text-sm font-semibold text-money">
            Gmail connected. You can now send a reviewed email.
          </p>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="rounded-xl border border-danger/60 bg-danger/15 p-3 font-semibold text-ink"
          >
            {error}
          </p>
        ) : null}
        {notice ? (
          <p
            role="status"
            className="rounded-xl border border-money/40 p-3 font-semibold text-ink"
          >
            {notice}
          </p>
        ) : null}
        <div className="grid gap-5 desktop:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <section className="rounded-2xl border border-line bg-surface p-4 desktop:p-5">
            <div className="mb-5 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-extrabold text-ink">
                  Compose an email
                </h2>
                <p className="text-sm text-muted">
                  {draftId
                    ? `${draftStatus} · ${dirty ? "Unsaved changes" : "Saved"}`
                    : "New draft"}
                </p>
              </div>
              <Button variant="ghost" onClick={newDraft} disabled={busy}>
                New email
              </Button>
            </div>
            <label className="block text-sm font-bold text-ink">
              Commercial client
              <select
                className={FIELD}
                value={customerId}
                disabled={busy || locked || Boolean(draftId)}
                onChange={(event) => {
                  setCustomerId(event.target.value);
                  setDirty(true);
                }}
              >
                <option value="">Choose a commercial client</option>
                {commercial.map((item) => (
                  <option key={item.id} value={item.id}>
                    {customerName(item)}
                  </option>
                ))}
              </select>
            </label>
            {!customersLoading && commercial.length === 0 ? (
              <p className="mt-2 text-sm text-muted">
                No commercial clients yet. Set a client’s property type to
                Commercial in{" "}
                <Link className="text-accent underline" href={routes.customers}>
                  Clients
                </Link>
                .
              </p>
            ) : null}
            <div className="mt-3 rounded-xl border border-line bg-surface-2 p-3">
              <p className="text-xs font-bold uppercase tracking-wide text-muted">
                To
              </p>
              <p className="mt-1 break-all text-sm font-semibold text-ink">
                {customer?.email || "No email address on file"}
              </p>
              {customer ? (
                <Link
                  className="mt-1 inline-block text-sm font-semibold text-accent"
                  href={routes.customer(customer.id)}
                >
                  Edit client details ↗
                </Link>
              ) : null}
            </div>
            <fieldset disabled={busy || locked} className="mt-5">
              <legend className="text-sm font-bold text-ink">
                Start with a template
              </legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {EMAIL_TEMPLATES.map((template) => (
                  <button
                    type="button"
                    key={template.id}
                    onClick={() => applyTemplate(template.id)}
                    className="tap-target rounded-full border border-line bg-surface-2 px-3 py-2 text-sm font-semibold text-ink disabled:opacity-50"
                  >
                    {template.label}
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="mt-5 block text-sm font-bold text-ink">
              Subject
              <input
                className={FIELD}
                maxLength={200}
                value={subject}
                disabled={busy || locked}
                onChange={(event) => {
                  setSubject(event.target.value);
                  setDirty(true);
                }}
                placeholder="A clear reason to get in touch"
              />
            </label>
            <label className="mt-4 block text-sm font-bold text-ink">
              Message
              <textarea
                className={`${FIELD} min-h-72 resize-y`}
                maxLength={20000}
                rows={12}
                value={body}
                disabled={busy || locked}
                onChange={(event) => {
                  setBody(event.target.value);
                  setDirty(true);
                }}
                placeholder="Write your email, or choose a template above…"
              />
            </label>
            <p className="mt-2 text-xs text-muted">
              Your preview shows the exact plain-text message. Add your
              signature to the message before sending.
            </p>
            {locked ? (
              <p className="mt-3 text-sm font-semibold text-muted">
                {draftStatus === "sent"
                  ? "This email has been sent. Start a new email to write again."
                  : draftStatus === "uncertain"
                    ? "Delivery needs checking. Check Gmail Sent and refresh before taking further action; this email cannot be sent again."
                    : "Sending is in progress. Refresh to check its status."}
              </p>
            ) : null}
            <div className="mt-5 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={
                  !customer || !subject.trim() || !body.trim() || busy || locked
                }
                onClick={() =>
                  void perform(async () => {
                    await save();
                    setNotice(
                      isDemoMode
                        ? "Demo draft saved for this session. Nothing was sent."
                        : "Draft saved.",
                    );
                  })
                }
              >
                {busy ? "Working…" : "Save draft"}
              </Button>
              <Button
                disabled={!ready || isDemoMode || !connection?.connected}
                onClick={() => setConfirming(true)}
              >
                Review & send
              </Button>
              {draftId && !locked ? (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm("Delete this saved draft?"))
                      void perform(async () => {
                        if (!isDemoMode)
                          await emailApi(
                            `/api/email/drafts?id=${encodeURIComponent(draftId)}`,
                            "DELETE",
                          );
                        setDrafts((items) =>
                          items.filter((item) => item.id !== draftId),
                        );
                        setDirty(false);
                        setDraftId(null);
                        setSubject("");
                        setBody("");
                        setDraftStatus("draft");
                      });
                  }}
                >
                  Delete draft
                </Button>
              ) : null}
            </div>
          </section>
          <section className="self-start rounded-2xl border border-line bg-surface p-4 desktop:sticky desktop:top-0 desktop:p-5">
            <p className="text-xs font-extrabold uppercase tracking-widest text-muted">
              Live preview
            </p>
            <div className="mt-4 rounded-xl border border-line bg-surface-2 p-5">
              <p className="text-lg font-bold text-ink">
                {subject || "Your subject goes here"}
              </p>
              <dl className="my-4 border-y border-line py-3 text-sm">
                <div className="flex gap-2">
                  <dt className="w-12 shrink-0 text-muted">From</dt>
                  <dd className="break-all text-ink">
                    Solid Acre Exteriors &lt;solidacreexteriorsllc@gmail.com&gt;
                  </dd>
                </div>
                <div className="mt-1 flex gap-2">
                  <dt className="w-12 shrink-0 text-muted">To</dt>
                  <dd className="break-all text-ink">
                    {customer?.email || "Choose a commercial client"}
                  </dd>
                </div>
              </dl>
              <p className="min-h-48 whitespace-pre-wrap break-words text-base leading-relaxed text-ink">
                {renderCommercialEmail(body) ||
                  "Your message will appear here as you write."}
              </p>
            </div>
          </section>
        </div>
        <section className="rounded-2xl border border-line bg-surface p-4 desktop:p-5">
          <h2 className="text-lg font-extrabold text-ink">
            Drafts & sent emails
          </h2>
          <p className="mt-1 text-sm text-muted">
            Your latest 200 saved drafts and sent emails.
            {isDemoMode ? " Demo drafts last only for this session." : ""}
          </p>
          {loading ? (
            <p className="mt-4 text-muted">Loading drafts…</p>
          ) : drafts.length === 0 ? (
            <p className="mt-4 text-muted">
              Your saved drafts and sent emails will appear here.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-line">
              {drafts.map((draft) => (
                <li key={draft.id}>
                  <button
                    disabled={busy}
                    className="tap-target flex w-full items-center justify-between gap-3 py-3 text-left"
                    onClick={() => openDraft(draft)}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-bold text-ink">
                        {draft.subject || "Untitled email"}
                      </span>
                      <span className="text-sm text-muted">
                        {commercial.find((item) => item.id === draft.customerId)
                          ? customerName(
                              commercial.find(
                                (item) => item.id === draft.customerId,
                              )!,
                            )
                          : "Commercial client"}
                      </span>
                    </span>
                    <span className="rounded-full border border-line px-3 py-1 text-xs font-bold uppercase text-muted">
                      {draft.status}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <Sheet
        open={confirming}
        title="Send this email?"
        onClose={() => {
          if (!busy) setConfirming(false);
        }}
        footer={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Keep editing
            </Button>
            <Button
              disabled={busy || !ready || isDemoMode || !connection?.connected}
              onClick={() => void send()}
            >
              {busy ? "Sending…" : "Send email"}
            </Button>
          </div>
        }
      >
        <p className="text-base text-muted">
          This will send one email from solidacreexteriorsllc@gmail.com.
        </p>
        <p className="mt-4 break-all font-bold text-ink">
          To: {customer?.email}
        </p>
        <p className="mt-2 font-bold text-ink">{subject}</p>
        <p className="mt-4 whitespace-pre-wrap break-words text-base text-ink">
          {renderCommercialEmail(body)}
        </p>
      </Sheet>
      <Sheet
        open={disconnecting}
        title="Disconnect Gmail?"
        onClose={() => setDisconnecting(false)}
        footer={
          <Button
            disabled={busy}
            variant="danger"
            onClick={() =>
              void perform(async () => {
                await emailApi("/api/gmail/disconnect", "POST", {});
                setDisconnecting(false);
                await reload();
              })
            }
          >
            Disconnect Gmail
          </Button>
        }
      >
        <p className="text-base text-ink">
          Saved emails stay in the app. You will need to reconnect Gmail before
          sending another email.
        </p>
      </Sheet>
    </div>
  );
}
