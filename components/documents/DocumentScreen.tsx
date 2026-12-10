"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { SendTextSheet } from "@/components/customers/SendTextSheet";
import { useCustomers } from "@/components/providers/CustomersProvider";
import { useJobs } from "@/components/providers/JobsProvider";
import { useDocuments } from "@/components/providers/DocumentsProvider";
import { useNotify } from "@/components/providers/NotificationsProvider";
import { useTeam } from "@/components/providers/TeamProvider";
import { Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Chips";
import { Sheet } from "@/components/ui/Sheet";
import { Spinner } from "@/components/ui/Spinner";
import { advancePipeline, setPipelineStage } from "@/lib/db/customers";
import { readAssistantEstimate } from "@/lib/assistantEstimate";
import { priceItems, subtotalForTotal } from "@/lib/estimateDraft";
import {
  chooseDocumentPackage,
  convertToInvoice,
  createDocument,
  deleteDocument,
  ensureShareToken,
  removePayment,
  setDocumentStatus,
  updateDocument,
} from "@/lib/db/documents";
import {
  lineLabel,
  lineTotal,
  STATUS_LABEL,
  STATUSES_FOR,
  type DocumentKind,
  type DocumentStatus,
} from "@/lib/documents";
import {
  customerName,
  formatDateOnly,
  formatMoneyExact,
  formatTimestamp,
} from "@/lib/format";
import { rememberServices } from "@/lib/db/services";
import { documentText } from "@/lib/messages";
import { shareUrl } from "@/lib/shareLinks";
import { downloadPdf } from "@/lib/pdf/share";
import { routes } from "@/lib/routes";
import { DocumentFiles } from "./DocumentFiles";
import { CustomerPickerSheet } from "./CustomerPickerSheet";
import { DocumentPreview } from "./DocumentPreview";
import { ScheduleJobSheet } from "./ScheduleJobSheet";
import { declineReasonLabel } from "@/lib/quoteResponse";
import { DraftEstimateSheet } from "./DraftEstimateSheet";
import { LineItemsEditor } from "./LineItemsEditor";
import { PackagesEditor } from "./PackagesEditor";
import { pricePackages } from "@/lib/packages";
import { PaymentSheet } from "./PaymentSheet";
import { StatusPill } from "./StatusPill";
import {
  draftFrom,
  draftProblem,
  draftTotals,
  emptyDraft,
  lineItemsFrom,
  newLineId,
  parseDueDate,
  toNumber,
  type Draft,
} from "./draft";
import { ServicePicker } from "@/components/ui/ServicePicker";
import { servicesLabel } from "@/lib/serviceText";
import { useSalesTaxSettings } from "@/lib/db/settings";

const INPUT =
  "tap-target w-full rounded-xl border border-line bg-surface-2 px-3 py-3 text-base text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none";

/**
 * One screen for building, reading and settling an estimate or an invoice.
 *
 * It has two modes rather than two screens. A draft opens straight into the
 * editor because that is what you came here to do; a document that has already
 * gone out opens read-only, so tapping into it to check a number can't
 * accidentally change one. The id comes from the query string for the same
 * reason the customer page does — see lib/routes.ts.
 */
/**
 * Where a customer link should point.
 *
 * NEXT_PUBLIC_QUOTE_URL first, and it exists so the customer's link does not
 * have to be the CRM's address. A quote arriving from something that reads as
 * an internal tool invites the question of what else is on it; a domain the
 * business already owns does not. Both hosts serve the same deployment — only
 * the name differs — so nothing has to be deployed twice for this.
 *
 * Then NEXT_PUBLIC_SITE_URL, then the current origin, in that order. A link
 * built from whatever host the crew happen to be on works when they test it
 * and 404s weeks later when that preview deployment is cleaned up, long after
 * the quote was sent and with nothing to explain why it stopped opening.
 */
function shareOrigin(): string {
  const quote = (process.env.NEXT_PUBLIC_QUOTE_URL ?? "").trim();
  if (quote) return quote;
  const configured = (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim();
  if (configured) return configured;
  return typeof window === "undefined" ? "" : window.location.origin;
}

export function DocumentScreen() {
  const params = useSearchParams();
  const documentId = params.get("id") ?? "";
  const newKind = params.get("new") as DocumentKind | null;
  const presetCustomer = params.get("customer") ?? "";
  const assistantDraftId = params.get("assistantDraft") ?? "";

  const router = useRouter();
  const { byId, loading } = useDocuments();
  const { byId: customersById } = useCustomers();
  const { byId: jobsById } = useJobs();
  const { author } = useTeam();
  const authorUid = assistantDraftId ? author?.uid : undefined;
  const salesTax = useSalesTaxSettings();
  const notify = useNotify();

  const document = documentId ? (byId.get(documentId) ?? null) : null;
  const isNew = newKind === "estimate" || newKind === "invoice";

  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [paying, setPaying] = useState(false);
  const [texting, setTexting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [drafting, setDrafting] = useState(false);
  // The customer's link, once it has been asked for. Held here rather than
  // read straight off the document so the Copy button can mint one on first
  // press without the screen having to re-render from Firestore first.
  // The link itself, shown rather than only copied. A link that goes to the
  // clipboard and nowhere else is a link nobody looks at until a customer says
  // it does not work — which is exactly how a wrong NEXT_PUBLIC_QUOTE_URL
  // reached a real quote: the token was fine, the host did not exist, and
  // nothing on screen said so.
  const [linkNote, setLinkNote] = useState<string | null>(null);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);

  // A new document starts as local state and is not written until Save, so
  // backing out of one leaves nothing behind.
  useEffect(() => {
    if (!isNew || !newKind) return;
    if (assistantDraftId && !authorUid) return;
    const initial = emptyDraft(newKind, presetCustomer, salesTax.defaultRatePct);
    const seed = newKind === "estimate" && assistantDraftId && authorUid
      ? readAssistantEstimate(assistantDraftId, authorUid, presetCustomer) : undefined;
    if (seed) {
      const subtotal = subtotalForTotal(seed.total, salesTax.defaultRatePct);
      initial.serviceType = seed.service;
      initial.serviceTypes = [seed.service];
      initial.lines = priceItems(seed.lines.map((name) => ({ name, description: "", share: 1 / seed.lines.length })), subtotal)
        .map((line) => ({ id: newLineId(), name: line.name, description: line.description, quantity: "1", unitPrice: line.unitPrice.toFixed(2), taxable: true, discountPct: "", package: "" }));
    }
    setDraft(initial);
    setEditing(true);
    // Settings arriving after the draft opened must not wipe what was typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNew, newKind, presetCustomer, assistantDraftId, authorUid]);

  const customer =
    customersById.get(draft?.customerId ?? document?.customerId ?? "") ?? null;

  // The invoice this estimate produced, if it still exists. A deleted one falls
  // back to null, which puts the convert button back rather than offering a
  // link to nothing.
  const converted = document?.convertedToId
    ? (byId.get(document.convertedToId) ?? null)
    : null;

  // The job this estimate was scheduled as, if it still exists. A deleted one
  // falls back to null, which puts the button back rather than offering a link
  // to a job that is no longer on anybody's calendar.
  const scheduledJob = document?.scheduledJobId
    ? (jobsById.get(document.scheduledJobId) ?? null)
    : null;

  if (!isNew && loading && !document) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner label="Loading…" />
      </div>
    );
  }

  if (!isNew && !document) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6">
        <p className="text-center text-base font-bold text-ink">
          That document no longer exists.
        </p>
        <Link
          href={routes.invoices}
          className="tap-target inline-flex items-center justify-center rounded-xl bg-accent px-4 py-3 text-base font-semibold text-accent-ink"
        >
          Back to invoices
        </Link>
      </div>
    );
  }

  const kind: DocumentKind = document?.kind ?? newKind ?? "estimate";
  const kindLabel = kind === "invoice" ? "Invoice" : "Estimate";

  function startEditing() {
    if (!document) return;
    setDraft(draftFrom(document));
    setEditing(true);
    setError(null);
  }

  async function onSave() {
    if (!draft || !author) return;
    const problem = draftProblem(draft);
    if (problem) {
      setError(problem);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      if (document) {
        await updateDocument(
          document,
          {
            serviceType: draft.serviceType,
            serviceTypes: draft.serviceTypes,
            subServices: draft.subServices,
            lineItems: lineItemsFrom(draft),
            discount: toNumber(draft.discount),
            taxRatePct: toNumber(draft.taxRatePct),
            notes: draft.notes,
            dueAt: parseDueDate(draft.dueAt),
            packages: draft.kind === "estimate" ? draft.packages : [],
          },
          author,
        );
        setEditing(false);
        void rememberServices(lineItemsFrom(draft), draft.serviceType, author);
      } else {
        const target = customersById.get(draft.customerId);
        if (!target) {
          setError("That customer is no longer in the app.");
          return;
        }
        const id = await createDocument(
          {
            kind: draft.kind,
            customer: target,
            serviceType: draft.serviceType,
            serviceTypes: draft.serviceTypes,
            subServices: draft.subServices,
            lineItems: lineItemsFrom(draft),
            discount: toNumber(draft.discount),
            taxRatePct: toNumber(draft.taxRatePct),
            // Printed on the document; copied now so a later settings change
            // never alters what an old invoice says.
            taxPermit: salesTax.enabled && toNumber(draft.taxRatePct) > 0 ? salesTax.permitNumber : null,
            notes: draft.notes,
            dueAt: parseDueDate(draft.dueAt),
            packages: draft.kind === "estimate" ? draft.packages : [],
          },
          author,
        );
        // Fire and forget: the estimate is saved, and a price book that
        // failed to update must never look like a failed save.
        void rememberServices(lineItemsFrom(draft), draft.serviceType, author);

        // Leave the editor as well as changing the URL. The route swaps `new`
        // for `id`, but `editing` is component state and survives that — so
        // without this the saved document reopens on its own edit form, with
        // a Save button that looks like the save did not take.
        setEditing(false);
        setDraft(null);
        router.replace(routes.document(id));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that.");
    } finally {
      setBusy(false);
    }
  }

  /**
   * Status changes drive the pipeline as well as the document. Accepting an
   * estimate is the moment a lead becomes work, and that belongs on the
   * customer's timeline — not buried in a document nobody opens twice.
   */
  async function onStatus(status: DocumentStatus) {
    if (!document || !author) return;
    setBusy(true);
    setError(null);
    try {
      await setDocumentStatus(document, status, author);

      // Only the two transitions worth interrupting somebody for. A document
      // moving to "draft" or "declined" is a correction, and the timeline is
      // the right place for those.
      if (status === "sent" || status === "accepted") {
        await notify({
          type:
            status === "accepted"
              ? "estimate_accepted"
              : document.kind === "invoice"
                ? "invoice_sent"
                : "estimate_sent",
          body: `${document.customerName} · #${document.number} · ${formatMoneyExact(document.total)}`,
          customerId: document.customerId,
          documentId: document.id,
        });
      }

      const target = customersById.get(document.customerId);
      if (target && document.kind === "estimate") {
        if (status === "sent") {
          await advancePipeline(target, "estimate_sent", author, {
            value: document.total,
            reason: `Estimate ${document.number} sent`,
          });
        } else if (status === "accepted") {
          await advancePipeline(target, "estimate_accepted", author, {
            value: document.total,
            reason: `Estimate ${document.number} accepted`,
          });
        } else if (status === "declined") {
          await setPipelineStage(target, "lost", author, {
            reason: `Estimate ${document.number} declined`,
          });
        }
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not change the status.",
      );
    } finally {
      setBusy(false);
    }
  }

  /**
   * Copies the estimate into a new invoice and opens it.
   *
   * Everything comes across — lines, descriptions, discount, tax rate, notes —
   * so there is nothing to retype. The estimate is stamped with what it
   * produced, which is what turns the button into a link the next time you look
   * at it, and it moves to Accepted: billing for the work is the clearest
   * statement there is that the customer said yes.
   */
  /**
   * Puts the customer's link on the clipboard, making one if there isn't one.
   *
   * Copy rather than share-sheet because the crew paste it wherever the
   * conversation already is — the app's own text screen, their thumb-typed
   * message, an email. A share sheet would decide that for them.
   */
  async function onCopyLink() {
    // Without an author there is no stamp to write, and the rules refuse an
    // unstamped edit — better to do nothing than to fail opaquely.
    if (!document || !author) return;
    setBusy(true);
    setLinkNote(null);
    setLinkUrl(null);
    setError(null);
    try {
      const token = await ensureShareToken(document, author);
      const url = shareUrl(shareOrigin(), token);
      if (!url) {
        // Only reachable with no configured site URL and no window, which in
        // practice means a misconfigured deployment rather than a user error.
        setError("This deployment has no site URL set, so a customer link cannot be built.");
        return;
      }
      setLinkUrl(url);
      await navigator.clipboard.writeText(url);
      setLinkNote("Link copied. Anyone with it can view this — no login needed.");
    } catch (err) {
      // A clipboard write can be refused outright (an insecure origin, or a
      // browser that wants a fresher user gesture). The link still exists, so
      // showing it beats reporting a failure the crew can do nothing with.
      const token = document.shareToken;
      const url = token ? shareUrl(shareOrigin(), token) : null;
      if (url) setLinkUrl(url);
      setError(
        url
          ? "Could not reach the clipboard — the link is below, copy it by hand."
          : err instanceof Error
            ? err.message
            : "Could not make a link.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function onConvert() {
    if (!document || !author) return;
    setBusy(true);
    setError(null);
    try {
      const id = await convertToInvoice(document, author);

      const target = customersById.get(document.customerId);
      if (target) {
        await advancePipeline(target, "estimate_accepted", author, {
          value: document.total,
          reason: `Estimate ${document.number} billed`,
        });
      }
      await notify({
        type: "invoice_created",
        body: `${document.customerName} · ${formatMoneyExact(document.total)} · from estimate ${document.number}`,
        customerId: document.customerId,
        documentId: id,
      });

      router.push(routes.document(id));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not create the invoice.",
      );
      setBusy(false);
    }
  }

  async function onDelete() {
    if (!document) return;
    setBusy(true);
    try {
      await deleteDocument(document.id);
      router.replace(routes.invoices);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete that.");
      setBusy(false);
    }
  }

  const totals = draft ? draftTotals(draft) : null;

  return (
    <div className="h-full overflow-y-auto">
      <header className="pt-safe border-b border-line bg-surface px-4 pb-4">
        {/* Capped to match the body below, so on a wide screen the title lines
            up with the document instead of drifting off to the left edge. */}
        <div className="mx-auto max-w-3xl">
          <Link
            href={routes.invoices}
            className="tap-target -ml-2 inline-flex items-center gap-1 rounded-xl px-2 text-base font-bold text-muted"
          >
            ← Invoices
          </Link>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-extrabold tracking-tight text-ink">
              {document
                ? `${kindLabel} ${document.number}`
                : `New ${kindLabel.toLowerCase()}`}
            </h1>
            {document ? (
              <StatusPill
                status={document.status}
                firstViewedAt={document.firstViewedAt}
              />
            ) : null}
          </div>

          {customer ? (
            <Link
              href={routes.customer(customer.id)}
              className="mt-1 inline-block text-base font-semibold text-accent"
            >
              {customerName(customer)}
            </Link>
          ) : null}

          {document?.updatedByName && document.updatedAt ? (
            <p className="mt-1 text-sm font-semibold text-muted">
              Edited by {document.updatedByName} at{" "}
              {formatTimestamp(document.updatedAt)}
            </p>
          ) : null}
        </div>
      </header>

      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-5 pb-10">
        {error ? (
          <p
            role="alert"
            className="rounded-xl border border-danger/60 bg-danger/15 px-3 py-2.5 text-base font-semibold text-ink"
          >
            {error}
          </p>
        ) : null}

        {editing && draft ? (
          /* ------------------------------------------------------ editing */
          <>
            <section className="flex flex-col gap-3">
              <div>
                <span className="mb-1.5 block text-sm font-semibold text-muted">
                  Customer
                </span>
                <button
                  type="button"
                  onClick={() => setPicking(true)}
                  // Moving a saved document to another customer is refused by
                  // the security rules, so don't offer it here either.
                  disabled={document !== null}
                  className={`${INPUT} text-left disabled:opacity-60`}
                >
                  {customer ? customerName(customer) : "Tap to pick a customer"}
                </button>
              </div>

              <ServicePicker
                value={{ serviceTypes: draft.serviceTypes, subServices: draft.subServices }}
                onChange={(next) =>
                  setDraft({
                    ...draft,
                    serviceTypes: next.serviceTypes,
                    subServices: next.subServices,
                    // The first main service is the record's serviceType —
                    // the price book, reports and rules all read it.
                    serviceType: next.serviceTypes[0],
                  })
                }
              />

              <label>
                <span className="mb-1.5 block text-sm font-semibold text-muted">
                  {kind === "invoice" ? "Payment due" : "Good through"}{" "}
                  (optional)
                </span>
                <input
                  type="date"
                  value={draft.dueAt}
                  onChange={(e) =>
                    setDraft({ ...draft, dueAt: e.target.value })
                  }
                  className={INPUT}
                />
              </label>
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-ink">Lines</h2>
                {/* Only offered on an estimate. An invoice is a record of work
                    already agreed and priced — redrafting its wording after the
                    customer has seen it changes what they agreed to. */}
                {draft.kind === "estimate" ? (
                  <Button variant="secondary" onClick={() => setDrafting(true)} disabled={busy}>
                    Draft it for me
                  </Button>
                ) : null}
              </div>
              {draft.kind === "estimate" ? (
                <div className="mb-3">
                  <PackagesEditor draft={draft} onChange={setDraft} disabled={busy} />
                </div>
              ) : null}
              <LineItemsEditor
                draft={draft}
                onChange={setDraft}
                disabled={busy}
              />
            </section>

            <section>
              <label>
                <span className="mb-1.5 block text-sm font-semibold text-muted">
                  Notes for the customer
                </span>
                <textarea
                  value={draft.notes}
                  onChange={(e) =>
                    setDraft({ ...draft, notes: e.target.value })
                  }
                  rows={3}
                  placeholder="Anything they should know — access, timing, what's not included."
                  className={`${INPUT} resize-y`}
                />
              </label>
            </section>

            <section className="flex gap-3">
              <Button
                variant="secondary"
                onClick={() => {
                  if (document) {
                    setEditing(false);
                    setError(null);
                  } else {
                    router.back();
                  }
                }}
                disabled={busy}
              >
                Cancel
              </Button>
              <Button full onClick={() => void onSave()} disabled={busy}>
                {busy
                  ? "Saving…"
                  : `Save ${kindLabel.toLowerCase()}${
                      totals
                        ? ` · ${draft.packages.length > 0 ? "from " : ""}${formatMoneyExact(totals.total)}`
                        : ""
                    }`}
              </Button>
            </section>
          </>
        ) : document ? (
          /* ------------------------------------------------------ reading */
          <>
            <section className="rounded-xl border border-line bg-surface-2">
              <Row
                label="Service"
                value={servicesLabel(document)}
              />
              <Row label="Issued" value={formatDateOnly(document.issuedAt)} />
              {document.dueAt ? (
                <Row
                  label={document.kind === "invoice" ? "Due" : "Good through"}
                  value={formatDateOnly(document.dueAt)}
                />
              ) : null}
              {document.sentAt ? (
                <Row label="Sent" value={formatDateOnly(document.sentAt)} />
              ) : null}
              {/* The time, not just the fact. "Opened" on its own answers
                  whether they looked; when they looked is what tells you
                  whether to ring them today or leave it another day. */}
              {document.firstViewedAt ? (
                <Row
                  label="First opened"
                  value={formatTimestamp(document.firstViewedAt)}
                />
              ) : null}
              {/* Only once it says something the line above does not. A
                  customer who opened it once would otherwise get two rows
                  carrying one fact. */}
              {document.lastViewedAt && document.viewCount > 1 ? (
                <Row
                  label={`Opened ${document.viewCount} times, last`}
                  value={formatTimestamp(document.lastViewedAt)}
                />
              ) : null}
              {document.convertedFromId ? (
                <div className="flex items-center justify-between gap-4 border-t border-line px-3 py-2.5">
                  <span className="text-sm font-bold text-muted">From</span>
                  <Link
                    href={routes.document(document.convertedFromId)}
                    className="text-base font-semibold text-accent"
                  >
                    the accepted estimate
                  </Link>
                </div>
              ) : null}
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-ink">Lines</h2>
                <Button variant="secondary" onClick={startEditing}>
                  Edit
                </Button>
              </div>

              <ul className="divide-y divide-line rounded-xl border border-line bg-surface-2">
                {document.lineItems.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-start justify-between gap-3 px-3 py-3"
                  >
                    <span className="min-w-0">
                      <span className="block text-base font-bold break-words text-ink">
                        {lineLabel(item)}
                        {item.package && document.packages.length > 0 ? (
                          <span className="ml-2 rounded-full bg-accent/15 px-2 py-0.5 text-xs font-bold text-accent">
                            {document.packages.find((pkg) => pkg.id === item.package)?.name ?? "Package"}
                          </span>
                        ) : null}
                      </span>
                      {item.name && item.description ? (
                        <span className="mt-0.5 block text-sm font-semibold break-words text-muted">
                          {item.description}
                        </span>
                      ) : null}
                      <span className="mt-0.5 block text-sm font-semibold text-muted">
                        {item.quantity} × {formatMoneyExact(item.unitPrice)}
                        {item.taxable ? "" : " · no tax"}
                      </span>
                    </span>
                    <span className="shrink-0 text-base font-bold text-ink tabular-nums">
                      {formatMoneyExact(lineTotal(item))}
                    </span>
                  </li>
                ))}
              </ul>

              <div className="mt-3 rounded-xl border border-line bg-surface-2 px-3 py-3">
                <Money label="Subtotal" value={document.subtotal} />
                {document.discount > 0 ? (
                  <Money label="Discount" value={-document.discount} />
                ) : null}
                <Money
                  label={`Tax (${document.taxRatePct}%)`}
                  value={document.taxAmount}
                />
                <div className="mt-2 flex items-baseline justify-between gap-3 border-t border-line pt-2">
                  <span className="text-lg font-extrabold text-ink">
                    {document.packages.length > 0 && !document.chosenPackageId
                      ? `From (${document.packages[0]?.name ?? "first package"})`
                      : "Total"}
                  </span>
                  <span className="text-2xl font-extrabold text-money tabular-nums">
                    {formatMoneyExact(document.total)}
                  </span>
                </div>
                {document.amountPaid > 0 ? (
                  <>
                    <div className="mt-2">
                      <Money label="Paid" value={-document.amountPaid} />
                    </div>
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-base font-extrabold text-ink">
                        Balance due
                      </span>
                      <span className="text-lg font-extrabold text-ink tabular-nums">
                        {formatMoneyExact(document.balanceDue)}
                      </span>
                    </div>
                  </>
                ) : null}
              </div>
            </section>

            {document.notes.trim() ? (
              <section>
                <h2 className="mb-2 text-lg font-bold text-ink">Notes</h2>
                <p className="rounded-xl border border-line bg-surface-2 px-3 py-3 text-base font-semibold whitespace-pre-wrap text-ink">
                  {document.notes}
                </p>
              </section>
            ) : null}

            <DocumentFiles document={document} />

            {document.kind === "invoice" ? (
              <section>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h2 className="text-lg font-bold text-ink">Payments</h2>
                  <Button variant="secondary" onClick={() => setPaying(true)}>
                    Record payment
                  </Button>
                </div>
                {document.payments.length === 0 ? (
                  <p className="rounded-xl border border-line bg-surface-2 px-3 py-4 text-base font-semibold text-muted">
                    Nothing collected yet.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {document.payments.map((payment) => (
                      <li
                        key={payment.id}
                        className="flex items-start justify-between gap-3 rounded-xl border border-line bg-surface-2 px-3 py-3"
                      >
                        <span className="min-w-0">
                          <span className="block text-base font-bold text-ink">
                            {formatMoneyExact(payment.amount)}
                            <span className="font-semibold text-muted">
                              {payment.method ? ` · ${payment.method}` : ""}
                            </span>
                            {payment.tip ? (
                              <span className="font-semibold text-money">
                                {` + ${formatMoneyExact(payment.tip)} tip`}
                              </span>
                            ) : null}
                          </span>
                          <span className="block text-sm font-semibold text-muted">
                            {formatDateOnly(payment.receivedAt)} · logged by{" "}
                            {payment.recordedByName}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            author &&
                            void removePayment(document, payment.id, author)
                          }
                          aria-label={`Remove ${formatMoneyExact(payment.amount)} payment`}
                          className="tap-target shrink-0 rounded-lg px-3 text-2xl leading-none text-muted hover:text-danger"
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}

            <section>
              <h2 className="mb-2 text-lg font-bold text-ink">Status</h2>
              <div className="flex flex-wrap gap-2">
                {STATUSES_FOR[document.kind].map((status) => (
                  <Chip
                    key={status}
                    active={document.status === status}
                    onClick={busy ? undefined : () => void onStatus(status)}
                  >
                    {STATUS_LABEL[status]}
                  </Chip>
                ))}
              </div>
              {document.kind === "invoice" ? (
                <p className="mt-2 text-sm font-semibold text-muted">
                  Paid and part paid follow the payments above — record one and
                  the status looks after itself.
                </p>
              ) : null}
            </section>

            {document.kind === "estimate" &&
            document.packages.length > 0 &&
            !document.chosenPackageId ? (
              <section className="mb-4 rounded-2xl border border-accent/40 bg-accent/5 p-4">
                <p className="text-base font-bold text-ink">Which package did they choose?</p>
                <p className="mt-0.5 text-sm font-semibold text-muted">
                  The customer picks on their link. If they told you by phone, record it here — the
                  estimate becomes that package&rsquo;s lines and price.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {pricePackages(
                    document.lineItems,
                    document.packages,
                    document.discount,
                    document.taxRatePct,
                  ).map((option) => (
                    <Button
                      key={option.pkg.id}
                      variant="secondary"
                      disabled={busy || !author}
                      onClick={() => {
                        if (!author) return;
                        setBusy(true);
                        void chooseDocumentPackage(document, option.pkg.id, author)
                          .catch((err: Error) => setError(err.message))
                          .finally(() => setBusy(false));
                      }}
                    >
                      {option.pkg.name} · {formatMoneyExact(option.totals.total)}
                    </Button>
                  ))}
                </div>
              </section>
            ) : null}

            {document.chosenPackageId ? (
              <p className="mb-4 rounded-2xl border border-line bg-surface-2 px-4 py-3 text-sm font-semibold text-muted">
                Chose{" "}
                <span className="font-bold text-ink">
                  {document.packages.find((pkg) => pkg.id === document.chosenPackageId)?.name ?? "a package"}
                </span>{" "}
                of {document.packages.map((pkg) => pkg.name).join(" / ")}.
              </p>
            ) : null}

            {/* What the customer said, where the crew already look. An
                approval that only existed as a status pill would lose the
                signature, the date they asked for and the gate code they
                typed — which is most of what makes it useful. */}
            {document.acceptance ? (
              <section className="mb-4 rounded-2xl border border-ok/50 bg-ok/10 p-4">
                <p className="text-sm font-bold tracking-wide text-muted uppercase">
                  Approved by the customer
                </p>
                <p className="mt-1 text-base font-bold text-ink">
                  Signed {document.acceptance.signedName}
                  {document.acceptance.acceptedAt
                    ? ` · ${formatDateOnly(document.acceptance.acceptedAt)}`
                    : ""}
                </p>
                {document.acceptance.requestedDate ? (
                  <p className="mt-1 text-base font-semibold text-ink">
                    Asked for {document.acceptance.requestedDate}
                  </p>
                ) : null}
                {document.acceptance.message ? (
                  <p className="mt-1.5 text-base font-semibold text-muted">
                    “{document.acceptance.message}”
                  </p>
                ) : null}
                {document.acceptance.signature ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={document.acceptance.signature}
                    alt={`Signature of ${document.acceptance.signedName}`}
                    className="mt-3 h-24 w-full rounded-xl bg-white object-contain p-2"
                  />
                ) : null}
              </section>
            ) : null}

            {document.decline ? (
              <section className="mb-4 rounded-2xl border border-warn/50 bg-warn/10 p-4">
                <p className="text-sm font-bold tracking-wide text-muted uppercase">
                  Declined by the customer
                </p>
                {document.decline.declinedAt ? (
                  <p className="mt-1 text-base font-bold text-ink">
                    {formatDateOnly(document.decline.declinedAt)}
                  </p>
                ) : null}
                {declineReasonLabel(document.decline.reason) ? (
                  <p className="mt-1.5 text-base font-bold text-ink">
                    {declineReasonLabel(document.decline.reason)}
                  </p>
                ) : null}
                <p className="mt-1.5 whitespace-pre-wrap text-base font-semibold text-ink">
                  {document.decline.message
                    ? `“${document.decline.message}”`
                    : "They did not leave a message."}
                </p>
                {customer?.phone ? (
                  <Button
                    variant="secondary"
                    full
                    className="mt-3"
                    onClick={() => setTexting(true)}
                  >
                    Reply to them
                  </Button>
                ) : null}
              </section>
            ) : null}

            <section className="grid grid-cols-2 gap-2">
              {/* Opening the preview is the way out of this screen: it shows
                  the customer's copy and carries Download and Send with it, so
                  you always look at the thing before it goes. */}
              <Button className="col-span-2" onClick={() => setPreviewing(true)}>
                View &amp; send
              </Button>
              <Button
                variant="secondary"
                onClick={() => void downloadPdf(document, customer)}
              >
                Download PDF
              </Button>
              <Button
                variant="secondary"
                onClick={() => setTexting(true)}
                disabled={!customer?.phone}
              >
                Text a message
              </Button>
              {/* The link a customer can actually open. The PDF and the share
                  sheet both hand over a file; this hands over a page, which is
                  what survives being forwarded and read on a phone that will
                  not open a 200KB attachment. No login, by design — asking a
                  customer to make an account to read their own quote is how a
                  quote goes unread. */}
              <Button
                variant="secondary"
                className="col-span-2"
                disabled={busy}
                onClick={() => void onCopyLink()}
              >
                {document.shareToken ? "Copy customer link" : "Create customer link"}
              </Button>
              {linkNote || linkUrl ? (
                <div
                  role="status"
                  className="col-span-2 rounded-xl border border-accent/50 bg-accent/10 px-3 py-2"
                >
                  {linkNote ? (
                    <p className="text-sm font-semibold text-ink">{linkNote}</p>
                  ) : null}
                  {linkUrl ? (
                    <>
                      {/* Shown in full, and selectable. Reading the address is
                          the only way to catch a link built from a host that
                          does not exist, which is a configuration mistake the
                          app cannot detect for itself. */}
                      <p className="mt-1 font-mono text-xs break-all text-ink select-all">
                        {linkUrl}
                      </p>
                      {/* ?crew=1 so checking your own link does not stamp the
                          quote as opened by the customer. Without it this
                          anchor — which exists to be tapped, and says so —
                          would be the likeliest false "Opened" in the app, and
                          a false one is worse than none: it sends somebody
                          chasing a decision the customer was never asked to
                          make. See components/documents/RecordView.tsx. */}
                      <a
                        href={`${linkUrl}?crew=1`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1.5 inline-block text-sm font-bold text-accent underline"
                      >
                        Open it yourself to check
                      </a>
                    </>
                  ) : null}
                </div>
              ) : null}
              {/* One estimate, one invoice. Once it has produced one, the
                  button becomes the way back to it — tapping again a week
                  later, having forgotten, would otherwise bill the same work
                  twice under a second number. */}
              {document.kind === "estimate" ? (
                converted ? (
                  <Link
                    href={routes.document(converted.id)}
                    className="tap-target col-span-2 flex items-center justify-center gap-2 rounded-full border border-money/50 bg-money/10 px-5 py-3 text-base font-semibold text-ink"
                  >
                    Invoice #{converted.number} · {formatMoneyExact(converted.total)}
                    <span aria-hidden="true" className="text-muted">
                      ›
                    </span>
                  </Link>
                ) : (
                  <Button
                    className="col-span-2"
                    onClick={() => void onConvert()}
                    disabled={busy}
                  >
                    {busy ? "Making the invoice…" : "Turn into an invoice"}
                  </Button>
                )
              ) : null}

              {/* Scheduling is the other thing an accepted estimate leads to,
                  and until now it meant retyping the whole job by hand on the
                  calendar. Only on estimates, and only once accepted: offering
                  it on a draft would put work on the calendar the customer has
                  not agreed to. */}
              {document.kind === "estimate" && document.status === "accepted" ? (
                scheduledJob ? (
                  <Link
                    href={routes.schedule}
                    className="tap-target col-span-2 flex items-center justify-center gap-2 rounded-full border border-accent/50 bg-accent/10 px-5 py-3 text-base font-semibold text-ink"
                  >
                    Booked for {formatDateOnly(scheduledJob.scheduledStart)}
                    <span aria-hidden="true" className="text-muted">
                      ›
                    </span>
                  </Link>
                ) : (
                  <Button
                    className="col-span-2"
                    onClick={() => setScheduling(true)}
                    disabled={busy}
                  >
                    Turn into a job
                  </Button>
                )
              ) : null}
            </section>

            <section className="border-t border-line pt-5">
              <Button
                variant="secondary"
                full
                onClick={() => setConfirmDelete(true)}
              >
                Delete this {kindLabel.toLowerCase()}
              </Button>
            </section>
          </>
        ) : null}
      </div>

      {draft ? (
        <DraftEstimateSheet
          open={drafting}
          serviceType={draft.serviceType}
          taxRatePct={toNumber(draft.taxRatePct)}
          discount={toNumber(draft.discount)}
          onClose={() => setDrafting(false)}
          onDrafted={(items) => {
            // Replaces the lines rather than appending to them. Somebody who
            // taps "draft it for me" has not written anything yet, and merging
            // a draft into a half-typed line is a worse outcome than either.
            setDraft({
              ...draft,
              lines: items.map((item) => ({
                id: newLineId(),
                name: item.name,
                description: item.description,
                quantity: String(item.quantity),
                unitPrice: item.unitPrice.toFixed(2),
                taxable: true,
                discountPct: "",
                package: "",
              })),
            });
          }}
        />
      ) : null}

      <CustomerPickerSheet
        open={picking}
        onClose={() => setPicking(false)}
        onPick={(id) => {
          if (draft) setDraft({ ...draft, customerId: id });
          setPicking(false);
        }}
      />

      {document ? (
        <>
          <PaymentSheet
            document={document}
            open={paying}
            onClose={() => setPaying(false)}
          />
          <DocumentPreview
            document={document}
            customer={customer}
            shareLink={shareUrl(shareOrigin(), document.shareToken)}
            open={previewing}
            onClose={() => setPreviewing(false)}
          />
        </>
      ) : null}

      {document && customer ? (
        <SendTextSheet
          customer={customer}
          open={texting}
          onClose={() => setTexting(false)}
          initialBody={documentText(
            document.kind,
            servicesLabel(document),
            document.total,
            document.balanceDue,
            // Only once a link exists. Making one as a side effect of opening
            // the text sheet would publish the document because somebody
            // tapped to look at the wording.
            shareUrl(shareOrigin(), document.shareToken),
          )}
        />
      ) : null}

      {document ? (
        <ScheduleJobSheet
          open={scheduling}
          document={document}
          author={author}
          onClose={() => setScheduling(false)}
          onScheduled={(jobId) => {
            setScheduling(false);
            // Fire and forget, after the job is safely written. A notification
            // that failed to send must never make a booked job look unbooked.
            void notify({
              type: "job_created",
              body: `${document.customerName} · ${servicesLabel(document)} · from estimate ${document.number}`,
              customerId: document.customerId,
              jobId,
              documentId: document.id,
            });
            router.push(routes.schedule);
          }}
        />
      ) : null}

      <Sheet
        open={confirmDelete}
        title={`Delete ${kindLabel.toLowerCase()} ${document?.number ?? ""}?`}
        onClose={() => setConfirmDelete(false)}
        footer={
          <div className="flex gap-3">
            <Button
              variant="secondary"
              onClick={() => setConfirmDelete(false)}
              disabled={busy}
            >
              Keep it
            </Button>
            <Button
              variant="danger"
              full
              onClick={() => void onDelete()}
              disabled={busy}
            >
              {busy ? "Deleting…" : "Delete"}
            </Button>
          </div>
        }
      >
        <p className="text-base font-semibold text-ink">
          This removes it from both phones and leaves a gap in the numbering. If
          it was sent in error, marking it void keeps the record straight.
        </p>
      </Sheet>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line px-3 py-2.5 last:border-b-0">
      <dt className="text-sm font-bold text-muted">{label}</dt>
      <dd className="text-right text-base font-semibold text-ink">{value}</dd>
    </div>
  );
}

function Money({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-base font-semibold text-muted">{label}</span>
      <span className="text-base font-bold text-ink tabular-nums">
        {value < 0 ? `−${formatMoneyExact(-value)}` : formatMoneyExact(value)}
      </span>
    </div>
  );
}
