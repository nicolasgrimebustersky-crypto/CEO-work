"use client";

import { addMinutes, format } from "date-fns";
import { useEffect, useState } from "react";

import { useCustomers } from "@/components/providers/CustomersProvider";
import { useJobs } from "@/components/providers/JobsProvider";
import { useNotify } from "@/components/providers/NotificationsProvider";
import { useTeam } from "@/components/providers/TeamProvider";
import { Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Chips";
import { SelectField, TextAreaField, TextField } from "@/components/ui/Field";
import { Sheet } from "@/components/ui/Sheet";
import { advancePipeline } from "@/lib/db/customers";
import {
  createJob,
  deleteJob,
  markJobPaid,
  markJobUnpaid,
  updateJob,
} from "@/lib/db/jobs";
import { customerName, formatDateOnly, formatMoney } from "@/lib/format";
import { DEFAULT_JOB_MINUTES } from "@/lib/schedule";
import { jobConfirmationText, jobRescheduledText } from "@/lib/messages";
import { SERVICE_LABEL } from "@/lib/status";
import { trySendSms } from "@/lib/smsClient";
import type { Job } from "@/lib/types";
import { ServicePicker } from "@/components/ui/ServicePicker";
import { describeSelection, type ServiceSelection } from "@/lib/subServices";
import {
  isBillable,
  VISIT_LABEL,
  VISIT_TYPES,
  visitPhrase,
  visitTitle,
  type VisitType,
} from "@/lib/visitTypes";
import { SendTextSheet } from "@/components/customers/SendTextSheet";
import { TextConsentRow } from "@/components/customers/TextConsentRow";
import { routes } from "@/lib/routes";
import Link from "next/link";
import { JobChecklist } from "./JobChecklist";
import { JobPhotos } from "./JobPhotos";
import { JobNextSteps } from "./JobNextSteps";
import { JobStatusActions } from "./JobStatusActions";
import { servicesLabel } from "@/lib/serviceText";

interface JobSheetProps {
  open: boolean;
  /** Editing an existing job, or null when creating one. */
  job: Job | null;
  /** Pre-selected customer when creating from a customer record. */
  customerId?: string;
  /** Pre-filled start when creating from a calendar slot. */
  defaultStart?: Date;
  /** The assistant prepares booking changes without automatically texting clients. */
  sendCustomerNoticeOnSave?: boolean;
  onClose: () => void;
}

function toLocalInput(date: Date): string {
  return format(date, "yyyy-MM-dd'T'HH:mm");
}

export function JobSheet({
  open,
  job: jobProp,
  customerId,
  defaultStart,
  sendCustomerNoticeOnSave = true,
  onClose,
}: JobSheetProps) {
  const { customers, byId } = useCustomers();
  const { byId: jobsById } = useJobs();
  const { author, users } = useTeam();
  const notify = useNotify();

  // Callers pass a snapshot from whenever the sheet was opened. Re-reading it
  // from the live listener keeps uploaded photos and the other crew member's
  // edits visible while the sheet stays open.
  const job = jobProp ? (jobsById.get(jobProp.id) ?? jobProp) : null;

  const [selectedCustomer, setSelectedCustomer] = useState("");
  const [services, setServices] = useState<ServiceSelection>({
    serviceTypes: ["pressure_washing"],
    subServices: [],
  });
  // The first main service picked is the record's serviceType — what reports,
  // the price book and the rules have always read.
  const serviceType = services.serviceTypes[0];
  const [visitType, setVisitType] = useState<VisitType>("service");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [price, setPrice] = useState("");
  const [assignedTo, setAssignedTo] = useState<string[]>([]);
  const [jobNotes, setJobNotes] = useState("");
  const [fixedTime, setFixedTime] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [texting, setTexting] = useState(false);


  useEffect(() => {
    if (!open) return;
    setError(null);
    setWarning(null);

    if (job) {
      setSelectedCustomer(job.customerId);
      setServices({ serviceTypes: job.serviceTypes, subServices: job.subServices });
      setVisitType(job.visitType);
      setStart(toLocalInput(job.scheduledStart.toDate()));
      setEnd(toLocalInput(job.scheduledEnd.toDate()));
      setPrice(String(job.price));
      setAssignedTo(job.assignedTo);
      setJobNotes(job.jobNotes);
      setFixedTime(job.fixedTime);
      return;
    }

    const begin = defaultStart ?? addMinutes(new Date(), 60);
    setSelectedCustomer(customerId ?? "");
    setServices({ serviceTypes: ["pressure_washing"], subServices: [] });
    setVisitType("service");
    setStart(toLocalInput(begin));
    setEnd(toLocalInput(addMinutes(begin, DEFAULT_JOB_MINUTES)));
    setPrice("");
    setAssignedTo(author ? [author.uid] : []);
    setJobNotes("");
    setFixedTime(false);
  }, [open, job, customerId, defaultStart, author]);

  // Keep the end time after the start when the start moves.
  useEffect(() => {
    if (!start) return;
    const startDate = new Date(start);
    const endDate = end ? new Date(end) : null;
    if (!endDate || Number.isNaN(endDate.getTime()) || endDate <= startDate) {
      setEnd(toLocalInput(addMinutes(startDate, DEFAULT_JOB_MINUTES)));
    }
    // Intentionally not depending on `end` — this only corrects it, and
    // depending on it would fight the user while they type.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);

  const customer = selectedCustomer ? byId.get(selectedCustomer) : undefined;

  async function save() {
    if (!author) return;
    const startDate = new Date(start);
    const endDate = new Date(end);

    if (!selectedCustomer) return setError("Pick a customer.");
    if (Number.isNaN(startDate.getTime())) return setError("Pick a start time.");
    if (Number.isNaN(endDate.getTime()) || endDate <= startDate) {
      return setError("The end time has to be after the start time.");
    }
    if (assignedTo.length === 0) return setError("Assign this job to at least one person.");

    const billable = isBillable(visitType);
    // An unpaid visit carries no price: a leftover figure from a service job
    // switched to "Estimate" would otherwise count as revenue in the reports.
    const priceValue = billable ? Number.parseFloat(price || "0") : 0;
    if (Number.isNaN(priceValue) || priceValue < 0) return setError("Enter a valid price.");
    const described = describeSelection(services, (main) => SERVICE_LABEL[main]);
    const title = visitTitle(visitType, described);
    const phrase = visitPhrase(visitType, described);

    setSaving(true);
    setError(null);
    setWarning(null);

    // Tracked locally rather than read back from state: setWarning does not
    // update `warning` until the next render, so the close decision below has
    // to use the value we just computed.
    let smsProblem: string | null = null;

    try {
      const movedTime =
        job !== null && job.scheduledStart.toMillis() !== startDate.getTime();

      if (job) {
        await updateJob(
          job.id,
          {
            serviceType,
            serviceTypes: services.serviceTypes,
            subServices: services.subServices,
            visitType,
            scheduledStart: startDate,
            scheduledEnd: endDate,
            price: priceValue,
            assignedTo,
            jobNotes,
            fixedTime,
          },
          author,
        );
        await notify({
          type: movedTime ? "job_rescheduled" : "job_updated",
          body: `${customer ? customerName(customer) : "A job"} · ${title} · ${format(startDate, "EEE MMM d, h:mm a")}`,
          customerId: selectedCustomer,
          jobId: job.id,
        });

        // A moved job is the customer's problem too, so it gets a text.
        if (movedTime && sendCustomerNoticeOnSave) {
          smsProblem = await trySendSms(
            selectedCustomer,
            jobRescheduledText(phrase, startDate),
            "job_rescheduled",
          );
        }
      } else {
        const newId = await createJob(
          {
            customerId: selectedCustomer,
            serviceType,
            serviceTypes: services.serviceTypes,
            subServices: services.subServices,
            visitType,
            scheduledStart: startDate,
            scheduledEnd: endDate,
            price: priceValue,
            assignedTo,
            jobNotes,
            fixedTime,
          },
          author,
        );
        await notify({
          type: "job_created",
          body: `${customer ? customerName(customer) : "A job"} · ${title} · ${format(startDate, "EEE MMM d, h:mm a")}`,
          customerId: selectedCustomer,
          jobId: newId,
        });

        // Booking the work is the moment the lead becomes a scheduled job.
        // An estimate visit or walkthrough is not booked work, so the
        // pipeline stays where it is.
        if (customer && billable) {
          await advancePipeline(customer, "job_scheduled", author, {
            value: priceValue,
            reason: `Job scheduled for ${format(startDate, "EEE MMM d, h:mm a")}`,
          });
        }

        if (sendCustomerNoticeOnSave) {
          smsProblem = await trySendSms(
            selectedCustomer,
            jobConfirmationText(phrase, startDate),
            "job_confirmation",
          );
        }
      }

      // The job itself is saved either way. A failed text keeps the sheet open
      // with a warning so nobody walks away believing the customer was told.
      if (smsProblem) {
        setWarning(`Job saved, but the text didn't send: ${smsProblem}`);
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save this job.");
    } finally {
      setSaving(false);
    }
  }

  /**
   * Recording payment closes the deal. This is the only thing that moves a lead
   * out of "awaiting payment", which is what makes that column a real list of
   * money owed rather than a stale pile.
   */
  async function togglePaid() {
    if (!job || !author) return;
    setSaving(true);
    try {
      if (job.paidAt) {
        await markJobUnpaid(job.id, author);
      } else {
        await markJobPaid(job.id, author);
        if (customer) {
          await advancePipeline(customer, "paid", author, {
            reason: `Payment received — ${formatMoney(job.price)}`,
          });
        }
        await notify({
          type: "payment_received",
          body: `${customer ? customerName(customer) : "A job"} · ${formatMoney(job.price)} · ${servicesLabel(job)}`,
          customerId: job.customerId,
          jobId: job.id,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update payment.");
    } finally {
      setSaving(false);
    }
  }

  async function cancelJob() {
    if (!job || !author) return;
    setSaving(true);
    try {
      await updateJob(job.id, { status: "cancelled" }, author);
      await notify({
        type: "job_cancelled",
        body: `${customer ? customerName(customer) : "A job"} · ${servicesLabel(job)}`,
        customerId: job.customerId,
        jobId: job.id,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel this job.");
    } finally {
      setSaving(false);
    }
  }

  async function removeJob() {
    if (!job) return;
    setSaving(true);
    try {
      await deleteJob(job.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete this job.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
    <Sheet
      open={open}
      title={job ? "Edit job" : "New job"}
      onClose={onClose}
      footer={
        <div className="flex gap-3">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Close
          </Button>
          <Button full onClick={() => void save()} disabled={saving}>
            {saving ? "Saving…" : job ? "Save changes" : "Schedule job"}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {job ? null : (
          <SelectField
            label="Customer"
            value={selectedCustomer}
            onChange={(e) => setSelectedCustomer(e.target.value)}
          >
            <option value="">Choose a customer…</option>
            {customers.map((item) => (
              <option key={item.id} value={item.id}>
                {customerName(item)}
              </option>
            ))}
          </SelectField>
        )}

        {/* The same client controls the client page has — text them, and
            whether they've agreed to texts — so the crew don't have to leave
            the job to reach them. */}
        {job && customer ? (
          <div className="rounded-xl border border-line bg-surface-2">
            <div className="flex items-center justify-between gap-2 px-3 py-2.5">
              <Link
                href={routes.customer(customer.id)}
                className="min-w-0 truncate text-base font-bold text-ink underline-offset-4 hover:underline"
              >
                {customerName(customer)}
              </Link>
              <Button variant="secondary" onClick={() => setTexting(true)} disabled={!customer.phone}>
                Text
              </Button>
            </div>
            <TextConsentRow customer={customer} />
          </div>
        ) : null}

        {/* Above the scheduling fields on purpose. Somebody opening a saved job
            is almost always standing outside the house about to do one of these
            four things; editing the price is the rare case, not the common
            one. */}
        {job ? (
          <div className="border-b border-line pb-4">
            <JobStatusActions job={job} customer={customer} onSignedOff={onClose} />
          </div>
        ) : null}

        {job ? (
          <div className="border-b border-line pb-4">
            <JobChecklist job={job} />
            <JobNextSteps job={job} />
          </div>
        ) : null}

        <div>
          <p className="mb-1.5 text-sm font-semibold text-muted">Visit</p>
          <div className="flex flex-wrap gap-2">
            {VISIT_TYPES.map((visit) => (
              <Chip key={visit} active={visitType === visit} onClick={() => setVisitType(visit)}>
                {VISIT_LABEL[visit]}
              </Chip>
            ))}
          </div>
          {!isBillable(visitType) ? (
            <p className="mt-1.5 text-sm font-semibold text-muted">
              Not paid work — no price, no payment question, and the pipeline
              doesn&apos;t move. The customer&apos;s text says &ldquo;your{" "}
              {visitPhrase(visitType, describeSelection(services, (main) => SERVICE_LABEL[main]))}&rdquo;.
            </p>
          ) : null}
        </div>

        <ServicePicker value={services} onChange={setServices} />

        <TextField
          label="Starts"
          type="datetime-local"
          value={start}
          onChange={(e) => setStart(e.target.value)}
        />
        <TextField
          label="Ends"
          type="datetime-local"
          value={end}
          onChange={(e) => setEnd(e.target.value)}
        />

        {isBillable(visitType) ? (
        <TextField
          label="Price"
          type="number"
          inputMode="decimal"
          min="0"
          step="5"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
        />
        ) : null}

        <div>
          <p className="mb-1.5 text-sm font-semibold text-muted">Assigned to</p>
          <div className="flex flex-wrap gap-2">
            {users.map((user) => (
              <Chip
                key={user.uid}
                active={assignedTo.includes(user.uid)}
                onClick={() =>
                  setAssignedTo((current) =>
                    current.includes(user.uid)
                      ? current.filter((uid) => uid !== user.uid)
                      : [...current, user.uid],
                  )
                }
              >
                {user.displayName}
              </Chip>
            ))}
          </div>
        </div>

        <label className="flex items-start gap-3 rounded-xl border border-line bg-surface-2 p-3">
          <input
            type="checkbox"
            className="mt-1 size-5"
            checked={fixedTime}
            onChange={(e) => setFixedTime(e.target.checked)}
          />
          <span className="text-sm font-semibold text-ink">
            Promised time
            <span className="block text-xs text-muted">
              The customer was told this time. Optimize Route won&apos;t move it, and warns if the day would run late
              for it.
            </span>
          </span>
        </label>

        <TextAreaField
          label="Job notes"
          value={jobNotes}
          onChange={(e) => setJobNotes(e.target.value)}
          placeholder="Bring the surface cleaner, gate code 4417…"
        />

        {error ? (
          <p
            role="alert"
            className="rounded-xl border border-danger/60 bg-danger/15 px-3 py-2.5 text-base font-semibold text-ink"
          >
            {error}
          </p>
        ) : null}

        {warning ? (
          <p
            role="alert"
            className="rounded-xl border border-warn/70 bg-warn/20 px-3 py-2.5 text-base font-semibold text-ink"
          >
            {warning}
          </p>
        ) : null}

        {/* Photos need a saved job to attach to, so they only appear on edit. */}
        {job ? (
          <div className="mt-2 border-t border-line pt-4">
            <JobPhotos job={job} />
          </div>
        ) : null}

        {job ? (
          <div className="mt-2 flex flex-col gap-2 border-t border-line pt-4">
            {/* Completing a job now happens through the four on-site buttons
                above, which ask about the money. This stays for the payment
                that turns up days later, and for correcting a wrong answer. */}
            {job.status === "complete" && isBillable(job.visitType) ? (
              <Button
                variant={job.paidAt ? "secondary" : "primary"}
                full
                onClick={() => void togglePaid()}
                disabled={saving}
              >
                {job.paidAt
                  ? `Paid ${formatDateOnly(job.paidAt)} — undo`
                  : `Mark paid (${formatMoney(job.price)})`}
              </Button>
            ) : null}
            {job.status !== "cancelled" ? (
              <Button variant="secondary" full onClick={() => void cancelJob()} disabled={saving}>
                Cancel job
              </Button>
            ) : null}
            <Button variant="danger" full onClick={() => void removeJob()} disabled={saving}>
              Delete job
            </Button>
          </div>
        ) : null}
      </div>
    </Sheet>
    {customer ? (
      <SendTextSheet customer={customer} open={texting} onClose={() => setTexting(false)} />
    ) : null}
    </>
  );
}
