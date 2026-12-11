"use client";

import { addDays, format, isSameDay, startOfDay } from "date-fns";
import { useMemo } from "react";
import { useCustomers } from "@/components/providers/CustomersProvider";
import { useDocuments } from "@/components/providers/DocumentsProvider";
import { useJobs } from "@/components/providers/JobsProvider";
import { useKnockRoutes } from "@/components/providers/KnockRoutesProvider";
import { useServices } from "@/components/providers/ServicesProvider";
import { useTasks } from "@/components/providers/TasksProvider";
import { useTeam } from "@/components/providers/TeamProvider";
import { apiUrl } from "@/lib/apiBase";
import { draftRecipientFollowUp, parseDetailedEstimate, stageAssistantEstimate, type AssistantContact, type AssistantDraftRequest, type EstimateDetails } from "@/lib/assistantEstimate";
import { answerAssistantAssetRead, parseAssistantAssetRead } from "@/lib/assistantAssetReads";
import { incomingTextsReply, parseAssistantBusinessRead, taxSnapshotReply, taxSnapshotYear } from "@/lib/assistantBusinessReads";
import { MAX_CAMPAIGN_MESSAGE, parseAssistantCampaign, stageAssistantCampaign } from "@/lib/assistantCampaign";
import { calendarRangeReply } from "@/lib/assistantSchedule";
import { parseAssistantReviewRequest, prepareAssistantReviewRequest } from "@/lib/assistantReview";
import { matchClientQuestion, parseClientQuestion, streetSearchText, type ClientFactSelection } from "@/lib/assistantClientQuestions";
import { naturalAssistantSearchQuery, parseNaturalAssistantRead } from "@/lib/assistantNaturalRead";
import { normalizeShortcut, type AssistantChange, type AssistantProfile } from "@/lib/assistantProfile";
import { documentStatusReply, numberedDocumentReply, payStatusReply, replyQueue, workHoursPeriod, workHoursReply } from "@/lib/assistantRecords";
import {
  ASSISTANT_DESTINATIONS,
  assistantPublicWords,
  canOpenDestination,
  findDestination,
  parseAssistantCommand,
  type AssistantCommand,
  type AssistantDestination,
} from "@/lib/crmAssistant";
import { addNote } from "@/lib/db/customers";
import { dateKey } from "@/lib/crewPay";
import { getPayRuns, getTimeEditsForPeriod } from "@/lib/db/crewPay";
import { getExpensesForPeriod } from "@/lib/db/expenses";
import { getUnmatchedMessages } from "@/lib/db/inboundSms";
import { fetchCompletedJobsBetween, fetchPaidJobsBetween } from "@/lib/db/jobs";
import { getPaySchedule, usePaySchedule } from "@/lib/db/settings";
import { createTask, setTaskDone } from "@/lib/db/tasks";
import { isDemoMode } from "@/lib/demo/enabled";
import { isOutstanding } from "@/lib/documents";
import { getFirebaseAuth } from "@/lib/firebase";
import { customerName, formatMoneyExact, formatPhone } from "@/lib/format";
import { asOrgId } from "@/lib/org";
import { periodContaining, shiftPeriod } from "@/lib/payPeriods";
import { PIPELINE_LABEL } from "@/lib/pipeline";
import { routes } from "@/lib/routes";
import type { ReceiptDraft } from "@/lib/receiptScan";
import { normalize, search } from "@/lib/search";
import { buildSearchIndex, customerRecord, documentRecord } from "@/lib/searchRecords";
import { servicesLabel } from "@/lib/serviceText";
import { MAX_TITLE, daysUntil, presetDue } from "@/lib/tasks";

export type AssistantOverlay =
  | { kind: "new_client"; contact?: AssistantContact; draft?: AssistantDraftRequest }
  | { kind: "new_expense"; receipt?: ReceiptDraft }
  | { kind: "job"; jobId?: string; customerId?: string }
  | { kind: "payment"; documentId: string }
  | { kind: "text"; customerId: string; body: string; reviewJobId?: string }
  | { kind: "edit_client" | "lead_stage"; customerId: string };

export interface AssistantChoice {
  label: string;
  detail?: string;
  href?: string;
  overlay?: AssistantOverlay;
  change?: AssistantChange;
  attachReceipt?: true;
  clientFacts?: ClientFactSelection;
  estimateDraft?: { customerId: string; details: EstimateDetails };
  campaignMessage?: string;
}

export interface AssistantReply {
  text: string;
  choices?: AssistantChoice[];
  clientId?: string;
  pendingDraft?: AssistantDraftRequest;
}

async function routeWithGemini(phrase: string, signal: AbortSignal) {
  const words = assistantPublicWords(phrase);
  if (!words.length || isDemoMode) return { destination: null, available: true };
  const user = getFirebaseAuth().currentUser;
  if (!user) return { destination: null, available: false };
  const response = await fetch(apiUrl("/api/assistant"), {
    method: "POST",
    signal,
    credentials: "same-origin",
    headers: {
      Authorization: `Bearer ${await user.getIdToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ words }),
  });
  if (!response.ok) return { destination: null, available: false };
  return (await response.json()) as { destination: string | null; available: boolean };
}

export function useCrmAssistant(profile: AssistantProfile) {
  const { customers: loadedCustomers, loading: customersLoading, error: customersError } = useCustomers();
  const { documents: loadedDocuments, loading: documentsLoading, error: documentsError } = useDocuments();
  const { jobs, loading: jobsLoading, error: jobsError } = useJobs();
  const { services } = useServices();
  const { routes: knockRoutes } = useKnockRoutes();
  const { tasks: loadedTasks, loading: tasksLoading, error: tasksError } = useTasks();
  const { isAdmin, author, me, users, error: teamError } = useTeam();
  const paySchedule = usePaySchedule();
  const orgId = author && me ? asOrgId(me.orgId) : null;
  const customers = useMemo(() => loadedCustomers.filter((customer) => customer.orgId === orgId), [loadedCustomers, orgId]);
  const customersById = useMemo(() => new Map(customers.map((customer) => [customer.id, customer])), [customers]);
  const documents = useMemo(() => loadedDocuments.filter((doc) => doc.orgId === orgId), [loadedDocuments, orgId]);
  const documentsById = useMemo(() => new Map(documents.map((doc) => [doc.id, doc])), [documents]);
  const tasks = useMemo(() => loadedTasks.filter((task) => task.orgId === orgId), [loadedTasks, orgId]);
  const tasksById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);

  const clientIndex = useMemo(() => customers.map(customerRecord), [customers]);
  const visibleJobs = useMemo(() => jobs.filter((job) => job.orgId === orgId &&
    (isAdmin || job.assignedTo.includes(author?.uid ?? ""))), [jobs, orgId, isAdmin, author?.uid]);
  const jobsById = useMemo(() => new Map(visibleJobs.map((job) => [job.id, job])), [visibleJobs]);

  function answerClientFacts({ customerId, facts, overdue }: ClientFactSelection): AssistantReply {
    if (customersLoading || customersError || !orgId) return { text: customersError ?? "Your client records are still loading." };
    const customer = customersById.get(customerId);
    if (!customer) return { text: "That client record is unavailable." };

    const choices: AssistantChoice[] = [{ label: "Open client", href: routes.customer(customer.id) }];
    const lines = facts.map((fact) => {
      switch (fact) {
        case "address":
          if (customer.address) choices.push({ label: "Open on map", href: routes.mapFocus(customer.id) });
          return customer.address ? `Address on file — ${customer.address}` : "No address on file.";
        case "sites": {
          const sites = [...new Set([customer.address, ...customer.addresses.map(({ address }) => address)].filter(Boolean))];
          if (!sites.length) return "No site addresses on file.";
          return ["Addresses on file", ...sites.slice(0, 8), ...(sites.length > 8 ? ["Open the client for the full list."] : [])].join("\n");
        }
        case "phone": return customer.phone ? `Phone — ${formatPhone(customer.phone)}` : "No phone number on file.";
        case "email": return customer.email ? `Email — ${customer.email}` : "No email address on file.";
        case "stage": return `Pipeline — ${PIPELINE_LABEL[customer.pipelineStage]}`;
        case "last_contact": return customer.lastContactedAt
          ? `Last contact — ${format(customer.lastContactedAt.toDate(), "MMM d, yyyy")}` : "No contact date recorded.";
        case "job_history": return "Open this client’s job history to see completed visits.";
        case "balance": {
          if (!isAdmin) return "Client balances are available to the owner account.";
          if (documentsLoading || documentsError) return "The invoice balance is unavailable right now.";
          const cutoff = startOfDay(new Date()).getTime();
          const invoices = documents.filter((doc) => doc.customerId === customerId && isOutstanding(doc) &&
            (!overdue || (doc.dueAt && doc.dueAt.toMillis() < cutoff)));
          const balance = invoices.reduce((sum, doc) => sum + Math.round(doc.balanceDue * 100), 0) / 100;
          const label = overdue ? "overdue invoice" : "invoice";
          return balance ? `${formatMoneyExact(balance)} outstanding across ${invoices.length} ${label}${invoices.length === 1 ? "" : "s"}.`
            : `No ${overdue ? "overdue" : "unpaid"} invoices on file.`;
        }
        case "next_job": {
          if (jobsLoading || jobsError) return "The schedule is unavailable right now.";
          const now = Date.now();
          const next = visibleJobs.filter((job) => job.customerId === customerId && job.status !== "cancelled" &&
            job.status !== "complete" && job.scheduledStart.toMillis() >= now)
            .sort((a, b) => a.scheduledStart.toMillis() - b.scheduledStart.toMillis())[0];
          if (!next) return "No upcoming job appears on your schedule for this client.";
          choices.push({ label: "Open job", overlay: { kind: "job", jobId: next.id } });
          return `Next job — ${format(next.scheduledStart.toDate(), "EEE, MMM d, h:mm a")} · ${servicesLabel(next)}`;
        }
      }
    });
    return { text: [customerName(customer), ...lines].join("\n"), choices, clientId: customer.id };
  }

  function clientFactReply(phrase: string, priorClientId?: string): AssistantReply | null {
    const question = parseClientQuestion(phrase);
    if (!question) return null;
    if (customersLoading || customersError || !orgId) return { text: customersError ?? teamError ?? "Your client records are still loading." };
    if (/\b(?:compare|versus|vs|between)\b/.test(question.text)) return { text: "Which client should I look up first?" };
    if (question.facts.includes("balance") && /\b(?:we|i|our company) (?:(?:already|ever|just|still|even) )*(?:paid|pay|owe)\b/.test(question.text)) {
      return { text: "Do you mean an invoice the client owes us, or a payment we made?" };
    }
    const { ids, needsSelection, multipleSubjects } = matchClientQuestion(question, customers);
    if (multipleSubjects) return { text: "Which client should I look up first?" };
    const hasSubject = ids.length > 0 || (!question.reference && question.contextual && Boolean(priorClientId));
    if (hasSubject && question.facts.some((fact) => fact === "balance" || fact === "next_job") &&
        /\b(?:today|tomorrow|yesterday|tonight|(?:this|last|next) (?:week|month|year|day)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|(?:in|for|from|by) (?:january|february|march|april|may|june|july|august|september|october|november|december|20\d{2}))\b/.test(question.text)) {
      return { text: "Use Money or the calendar to check that date range.", choices: [{ label: "Open Money", href: routes.invoices }, { label: "Open calendar", href: routes.schedule }] };
    }
    const overdue = /\b(?:overdue|past due|late)\b/.test(question.text);
    if (overdue && question.facts.includes("balance") && /\b(?:not|never)\b/.test(question.text)) {
      return { text: "Do you want all outstanding invoices or just overdue invoices?" };
    }
    const facts = { facts: question.facts, overdue };
    if (ids.length === 1 && !needsSelection) return answerClientFacts({ customerId: ids[0], ...facts });
    if (needsSelection) {
      return {
        text: "Which client did you mean?",
        choices: ids.slice(0, 8).map((id) => {
          const client = customersById.get(id)!;
          const label = customerName(client);
          const matches = ids.filter((other) => normalize(customerName(customersById.get(other)!)) === normalize(label));
          return { label, detail: matches.length > 1 ? "Open profile to verify the match" : undefined,
            ...(matches.length > 1 ? { href: routes.customer(id) } : { clientFacts: { customerId: id, ...facts } }) };
        }),
      };
    }
    if (!question.reference) {
      if (priorClientId && question.contextual) return answerClientFacts({ customerId: priorClientId, ...facts });
      if (question.facts.some((fact) => ["address", "sites", "phone", "email"].includes(fact))) return { text: "Which client should I look up?" };
      return null;
    }
    if (question.facts.every((fact) => ["balance", "job_history", "next_job", "stage", "last_contact"].includes(fact))) return null;
    return { text: "I couldn’t find a client with that name. Check the spelling or enter their full name." };
  }

  function destinationReply(destination: AssistantDestination): AssistantReply {
    if (!canOpenDestination(destination, isAdmin)) return { text: `${destination.label} is available to the owner account.` };
    return { text: `Open ${destination.label}.`, choices: [{ label: destination.label, href: destination.href }] };
  }

  function searchRecords(query: string): AssistantReply {
    if (customersError || jobsError || (isAdmin && documentsError)) return { text: "Some CRM records couldn’t be loaded. Try again in a moment." };
    if (customersLoading || jobsLoading || (isAdmin && documentsLoading)) return { text: "CRM records are still loading. Try again in a moment." };
    // Use the same search scorer as global Search. Apply the dashboard's
    // money and job visibility before building the assistant's result set.
    if (!orgId) return { text: teamError ?? "Your CRM access is still loading." };
    const name = normalize(query);
    const named = customers.filter((customer) => name && [customer.firstName, customer.lastName, `${customer.firstName} ${customer.lastName}`]
      .some((field) => normalize(field) === name));
    const address = streetSearchText(query);
    const streetLookup = /\b(?:ave|blvd|cir|ct|dr|ln|pkwy|pl|rd|st|ter|way)\b/.test(address) && address.includes(" ");
    const contacts = named.length || !streetLookup ? named : customers.filter((customer) =>
      [customer.address, ...customer.addresses.map((site) => site.address)].some((value) => ` ${streetSearchText(value)} `.includes(` ${address} `)));
    if (contacts.length) return {
      text: `I found ${contacts.length} matching ${contacts.length === 1 ? "record" : "records"}.`,
      choices: contacts.slice(0, 8).map((client) => ({ label: customerName(client), detail: !named.length ? client.address : undefined, href: routes.customer(client.id) })),
    };
    const index = buildSearchIndex({ customers, documents: isAdmin ? documents : [], jobs: visibleJobs,
      services: services.filter((service) => service.orgId === orgId), knockRoutes: knockRoutes.filter((route) => route.orgId === orgId) });
    const choices = search(index, query, 8).map(({ record }): AssistantChoice => ({
      label: record.title,
      detail: record.subtitle,
      ...(record.kind === "job" ? { overlay: { kind: "job", jobId: record.id } } : { href: record.href }),
    }));
    return { text: choices.length ? `I found ${choices.length} matching ${choices.length === 1 ? "record" : "records"}.` : "I couldn’t find a matching record. Try a shorter name, an address, or an invoice number.", choices };
  }

  function clientChoices(command: Extract<AssistantCommand, { query: string }>): AssistantReply {
    if (customersError) return { text: customersError };
    if (customersLoading) return { text: "Clients are still loading. Try again in a moment." };
    if (command.kind === "email" && !isAdmin) return { text: "Commercial email is available to the owner account." };
    const clients = command.query
      ? search(clientIndex, command.query, 6).flatMap(({ record }) => {
        const customer = customersById.get(record.id);
        return customer ? [customer] : [];
      })
      : [];
    if (command.kind === "email" && !command.query) {
      return { text: "Choose a commercial client in the email builder.", choices: [{ label: "Open email builder", href: routes.emails }] };
    }
    if (command.kind === "schedule" && !command.query) {
      return { text: "Open the job form to select a client, date, and service.", choices: [{ label: "Schedule a job", overlay: { kind: "job" } }] };
    }
    const choices = clients.flatMap((customer): AssistantChoice[] => {
      const label = customerName(customer);
      const detail = customer.address || undefined;
      switch (command.kind) {
        case "note":
          return [{ label, detail, change: { kind: "note", customerId: customer.id, body: command.body } }];
        case "text":
          return customer.phone ? [{ label, detail, overlay: { kind: "text", customerId: customer.id, body: command.body } }] : [];
        case "schedule":
          return [{ label, detail, overlay: { kind: "job", customerId: customer.id } }];
        case "edit_client":
        case "lead_stage":
          return [{ label, detail, overlay: { kind: command.kind, customerId: customer.id } }];
        case "email":
          return customer.propertyType === "commercial" && customer.email
            ? [{ label, detail, href: routes.customerEmail(customer.id) }] : [];
        default:
          return [];
      }
    });
    return {
      text: choices.length
        ? "Choose the client to continue."
        : command.kind === "email"
          ? "No matching commercial client has an email address on file."
          : command.kind === "text"
            ? "No matching client has a phone number on file."
            : "I couldn’t find that client. Try their full name or address.",
      choices,
    };
  }

  function draftReply(request: AssistantDraftRequest): AssistantReply {
    if (!orgId || customersLoading || customersError) return { text: customersError ?? teamError ?? "Your client records are still loading." };
    const { documentKind, details } = request;
    const title = documentKind === "estimate" ? "estimate" : "invoice";
    const emptyChoice = { label: `New ${title}`, href: routes.newDocument(documentKind) };
    if (!request.query) return {
      text: `Who is the ${title} for? Tell me the client’s name or choose them in the draft.`,
      choices: details ? [] : [emptyChoice], pendingDraft: request,
    };
    const prepared = request.contact ? request : draftRecipientFollowUp(`for ${request.query}`, request) ?? request;
    const { ids } = matchClientQuestion({ reference: normalize(request.query), text: normalize(request.query) }, customers);
    if (!ids.length) return {
      text: `I couldn’t find that client. Review their contact details to add them and continue to the ${title}.`,
      choices: [{ label: "Review new client", overlay: { kind: "new_client", contact: prepared.contact, draft: prepared } }, ...(details ? [] : [emptyChoice])],
      pendingDraft: prepared,
    };
    const summary = details ? `${formatMoneyExact(details.total)} estimate · ${details.lines.join(" and ")}. ` : "";
    return {
      text: `${summary}Choose the client to review the ${title}.`,
      choices: ids.slice(0, 8).flatMap((id): AssistantChoice[] => {
        const customer = customersById.get(id);
        if (!customer) return [];
        const detail = prepared.contact?.phone && normalize(customer.phone).replace(/ /g, "").slice(-10) !==
          normalize(prepared.contact.phone).replace(/ /g, "").slice(-10)
          ? "The phone number supplied differs from the client record." : undefined;
        return [{ label: customerName(customer), detail, ...(details
          ? { estimateDraft: { customerId: id, details } } : { href: routes.newDocument(documentKind, id) }) }];
      }),
      pendingDraft: prepared,
    };
  }

  function draftHref(documentKind: AssistantDraftRequest["documentKind"], customerId: string, details?: EstimateDetails) {
    const href = routes.newDocument(documentKind, customerId);
    return details && author ? `${href}&assistantDraft=${stageAssistantEstimate(author.uid, customerId, details)}` : href;
  }

  function campaignHref(message: string) {
    return author && isAdmin ? `${routes.campaigns}?assistantDraft=${stageAssistantCampaign(author.uid, message)}` : routes.campaigns;
  }

  function reviewReply(recipient: string): AssistantReply {
    if (!orgId || customersLoading || jobsLoading || customersError || jobsError) {
      return { text: customersError ?? jobsError ?? "Your clients and jobs are still loading." };
    }
    const name = normalize(recipient);
    const { ids } = matchClientQuestion({ reference: name, text: name }, customers);
    if (!ids.length) return { text: "I couldn’t find that client for a Google review request. Check the name or open Clients.", choices: [{ label: "Open Clients", href: routes.customers }] };
    const choices: AssistantChoice[] = [];
    const reasons: string[] = [];
    for (const id of ids.slice(0, 8)) {
      const customer = customersById.get(id);
      if (!customer) continue;
      const review = prepareAssistantReviewRequest(customer, visibleJobs);
      if (review.ready) choices.push({ label: `Review text for ${customerName(customer)}`, overlay: { kind: "text", customerId: id, body: review.body, reviewJobId: review.reviewJobId } });
      else reasons.push(review.reason);
    }
    if (!choices.length) return { text: ids.length === 1 ? reasons[0] ?? "I couldn’t prepare that review request." : "Choose the client record to check their completed jobs.",
      choices: ids.map((id) => ({ label: customersById.get(id) ? customerName(customersById.get(id)!) : "Open client", href: routes.customer(id) })) };
    return { text: "Choose the client and review the Google review text before sending.", choices };
  }

  async function localReply(command: AssistantCommand): Promise<AssistantReply> {
    if (!orgId && command.kind !== "help" && command.kind !== "open") {
      return { text: teamError ?? "Your CRM access is still loading." };
    }
    switch (command.kind) {
      case "open": return destinationReply(command.destination);
      case "search": return searchRecords(command.query);
      case "calendar_range":
        return jobsLoading || jobsError ? { text: jobsError ?? "Jobs are still loading. Try again in a moment." }
          : calendarRangeReply(command, visibleJobs, customersById);
      case "estimate":
      case "invoice": return draftReply({ documentKind: command.kind, query: command.query });
      case "jobs": {
        if (jobsLoading || jobsError) return { text: jobsError ?? "Jobs are still loading. Try again in a moment." };
        const now = new Date();
        const day = command.day === "tomorrow" ? addDays(now, 1) : now;
        const scheduled = visibleJobs.filter((job) => job.status !== "cancelled" && isSameDay(job.scheduledStart.toDate(), day))
          .sort((a, b) => a.scheduledStart.toMillis() - b.scheduledStart.toMillis());
        const choices: AssistantChoice[] = scheduled.slice(0, 12).map((job) => {
          const customer = customersById.get(job.customerId);
          return {
            label: customer ? customerName(customer) : "Scheduled job",
            detail: `${format(job.scheduledStart.toDate(), "h:mm a")} · ${servicesLabel(job)}`,
            overlay: { kind: "job", jobId: job.id },
          };
        });
        return {
          text: scheduled.length ? `${scheduled.length} ${scheduled.length === 1 ? "job" : "jobs"} on ${format(day, "EEEE, MMMM d")}.` : `No jobs on ${format(day, "EEEE, MMMM d")}.`,
          choices: [...choices, { label: "Open calendar", href: routes.schedule }],
        };
      }
      case "followups": {
        if (tasksLoading || tasksError) return { text: tasksError ?? "Follow-ups are still loading. Try again in a moment." };
        const now = Date.now();
        const pending = tasks.filter((task) => {
          if (task.doneAt || (task.assignedTo && task.assignedTo !== author?.uid)) return false;
          if (command.filter === "open") return true;
          if (!task.dueAt) return false;
          const days = daysUntil(task.dueAt.toMillis(), now);
          return command.filter === "overdue" ? days < 0 : days <= 0;
        })
          .sort((a, b) => (a.dueAt?.toMillis() ?? Infinity) - (b.dueAt?.toMillis() ?? Infinity));
        return {
          text: pending.length
            ? `You have ${pending.length} ${command.filter} ${pending.length === 1 ? "follow-up" : "follow-ups"}.`
            : `You have no ${command.filter} follow-ups.`,
          choices: [
            ...pending.slice(0, 8).map((task) => ({
              label: task.title,
              detail: task.dueAt ? format(task.dueAt.toDate(), "EEE, MMM d") : "No due date",
              change: { kind: "finish_task" as const, taskId: task.id },
            })),
            { label: "Open follow-ups", href: routes.tasks },
          ],
        };
      }
      case "balance": {
        if (!isAdmin) return { text: "The business balance is available to the owner account." };
        if (documentsLoading || documentsError) return { text: documentsError ?? "Invoices are still loading." };
        const outstanding = documents.filter(isOutstanding).reduce((sum, doc) => sum + Math.round(doc.balanceDue * 100), 0) / 100;
        return { text: `${formatMoneyExact(outstanding)} is outstanding across open invoices.`, choices: [{ label: "Open invoices", href: routes.invoices }] };
      }
      case "open_estimates":
      case "unpaid_invoices":
      case "document_status":
        if (!isAdmin) return { text: "Business-wide estimates and invoice balances are available to the owner account." };
        if (documentsLoading || documentsError) return { text: documentsError ?? "Estimates and invoices are still loading." };
        return command.kind === "document_status" ? numberedDocumentReply(command, documents) : documentStatusReply(command, documents);
      case "pay_status": {
        if (!author) return { text: "Sign in to check crew pay." };
        const viewer = { ...author, isOwner: isAdmin };
        if (!isAdmin && !/^(?:i|me|myself)$/.test(normalize(command.person)) && normalize(command.person) !== normalize(author.displayName)) {
          return payStatusReply(command, [], [], viewer);
        }
        if (isAdmin && teamError) return { text: teamError };
        try {
          const runs = await getPayRuns(viewer);
          const start = paySchedule.frequency === "weekly" || paySchedule.frequency === "biweekly" ? paySchedule.startsOn : 0;
          return payStatusReply(command, users, runs, viewer, new Date(), start);
        } catch {
          return { text: "I couldn’t verify the pay ledger. Try again when Crew pay is available.", choices: [{ label: "Open Crew pay", href: routes.crewPay }] };
        }
      }
      case "work_hours": {
        if (!author || !orgId) return { text: "Sign in to check crew hours." };
        const choices = [{ label: "Open Crew pay", href: routes.crewPay }];
        const roster = users.filter((user) => asOrgId(user.orgId) === orgId);
        let uids = [author.uid];
        let subject = "you";
        if (teamError) return { text: "I couldn’t verify the crew roster. Try again when Crew pay is available.", choices };
        if (command.scope === "team") {
          if (!isAdmin) return { text: "Team hours are available to the owner. You can ask about your own hours.", choices };
          uids = roster.filter((user) => user.uid !== author.uid).map((user) => user.uid);
          subject = "the crew";
        }
        if (command.scope === "person") {
          const person = normalize(command.person);
          if (!isAdmin && person !== normalize(author.displayName)) return { text: "You can check your own hours here.", choices };
          const full = roster.filter((user) => normalize(user.displayName) === person);
          const matches = full.length ? full : roster.filter((user) => person && normalize(user.displayName).startsWith(`${person} `));
          if (matches.length > 1) return { text: "Which crew member do you mean? Try their full name.", choices };
          if (!matches.length) return { text: "I couldn’t find a crew member with that name.", choices };
          uids = [matches[0].uid];
          subject = matches[0].displayName;
        }
        try {
          const period = workHoursPeriod(command, await getPaySchedule());
          const [completed, edits] = await Promise.all([
            fetchCompletedJobsBetween(period.start, period.end, orgId),
            getTimeEditsForPeriod({ uid: author.uid, isOwner: isAdmin && command.scope !== "self", orgId }, dateKey(period.start), dateKey(period.end)),
          ]);
          return workHoursReply(subject, uids, completed, edits, period);
        } catch {
          return { text: "I couldn’t verify the jobs and time corrections right now. Try again when Crew pay is available.", choices };
        }
      }
      case "expense_summary": {
        if (!author || !orgId) return { text: "Sign in to check expenses." };
        const choices = [{ label: "Open expenses", href: routes.expenses }];
        const team = isAdmin && !command.own;
        const schedule = { frequency: command.period === "week" ? "weekly" : "monthly", startsOn: 1 } as const;
        const period = shiftPeriod(periodContaining(new Date(), schedule), command.previous ? -1 : 0, schedule);
        try {
          const expenses = await getExpensesForPeriod({ uid: author.uid, isOwner: team, orgId }, dateKey(period.start), dateKey(period.end));
          const total = expenses.reduce((sum, expense) => sum + Math.round(expense.amount * 100), 0) / 100;
          const span = `${format(period.start, "MMM d")}–${format(addDays(period.end, -1), "MMM d, yyyy")}`;
          const summary = `${formatMoneyExact(total)} in ${expenses.length} ${expenses.length === 1 ? "expense" : "expenses"} ${team ? "logged for the business" : "you logged"}, ${span}.`;
          const recent = expenses.slice(0, 5).map((expense) => `${expense.date} · ${expense.vendor || "Expense"} · ${formatMoneyExact(expense.amount)}`);
          return { text: [summary, ...recent].join("\n"), choices };
        } catch {
          return { text: "I couldn’t verify expenses right now.", choices };
        }
      }
      case "needs_reply": {
        if (customersLoading || customersError) return { text: customersError ?? "Messages are still loading." };
        const threads = replyQueue(customers);
        return {
          text: threads.length ? `${threads.length} ${threads.length === 1 ? "conversation needs" : "conversations need"} a reply.` : "No conversations are in Needs reply.",
          choices: [
            ...threads.slice(0, 10).flatMap(({ customerId }) => {
              const customer = customersById.get(customerId);
              return customer ? [{ label: customerName(customer), href: routes.messageThread(customerId) }] : [];
            }),
            { label: "Open Needs reply", href: routes.messages },
          ],
        };
      }
      case "payment": {
        if (!isAdmin) return { text: "Use the Money screen to review the invoices you can access.", choices: [{ label: "Open Money", href: routes.invoices }] };
        if (documentsLoading || documentsError) return { text: documentsError ?? "Invoices are still loading." };
        const invoices = documents.filter(isOutstanding).map(documentRecord);
        const choices = search(invoices, command.query, 6).map(({ record }): AssistantChoice => ({
          label: record.title,
          detail: record.subtitle,
          overlay: { kind: "payment", documentId: record.id },
        }));
        return { text: choices.length ? "Choose the invoice and review the payment details." : "No matching unpaid invoice. Try the invoice number or client name.", choices };
      }
      case "new_client":
        return { text: "Open a new client form.", choices: [{ label: "Add client", overlay: { kind: "new_client" } }] };
      case "new_expense":
        return { text: "Review an expense you already paid and attach a receipt if you have one.", choices: [{ label: "Record expense", overlay: { kind: "new_expense" } }] };
      case "receipt":
        return { text: "Attach a receipt photo. I’ll read it on this device and prepare an expense for you to review.", choices: [{ label: "Attach receipt photo", attachReceipt: true }] };
      case "new_route":
        return { text: "Start building a route.", choices: [{ label: "New route", href: routes.newKnockRoute }] };
      case "new_chat":
        return { text: "Choose who to message in Team chat.", choices: [{ label: "New team chat", href: routes.newChat }] };
      case "draw_territory":
        return { text: "Open the map to draw a territory.", choices: [{ label: "Draw territory", href: routes.drawTerritory }] };
      case "new_task": {
        if (command.title.length > MAX_TITLE) return { text: `Keep the follow-up under ${MAX_TITLE} characters.` };
        const due = presetDue(command.day, Date.now());
        return { text: `Create a follow-up for ${format(due, "EEEE, MMMM d")}?`, choices: [{ label: command.title, change: { kind: "task", title: command.title, due } }] };
      }
      case "finish_task": {
        const query = normalize(command.query);
        const matching = tasks.filter((task) => !task.doneAt && query && normalize(task.title).includes(query) &&
          (isAdmin || task.assignedTo === author?.uid || (!task.assignedTo && task.createdBy === author?.uid)));
        return {
          text: matching.length ? "Choose the follow-up to mark complete." : "I couldn’t find an open follow-up with that title.",
          choices: matching.slice(0, 8).map((task) => ({ label: task.title, change: { kind: "finish_task", taskId: task.id } })),
        };
      }
      case "help":
        return {
          text: "Find records, check jobs, estimates, unpaid invoices, crew pay and replies, or attach a receipt. You can also prepare follow-ups, notes and CRM forms.",
          choices: ASSISTANT_DESTINATIONS.filter((destination) => canOpenDestination(destination, isAdmin))
            .map(({ label, href }) => ({ label, href })),
        };
      default: return clientChoices(command);
    }
  }

  async function reply(phrase: string, signal: AbortSignal, prior?: AssistantReply): Promise<AssistantReply> {
    const normalized = normalizeShortcut(phrase);
    if (normalized === "what do you remember") {
      return { text: profile.memory || "There’s no saved memory yet. You can add it in Settings." };
    }
    const shortcut = profile.shortcuts.find((entry) => entry.phrase === normalized);
    const target = shortcut ? findDestination(shortcut.destination) : undefined;
    if (target) return destinationReply(target);
    const campaign = parseAssistantCampaign(phrase);
    if (campaign) {
      if (!isAdmin) return { text: "Text campaigns are available to the owner account." };
      if (campaign.message.length > MAX_CAMPAIGN_MESSAGE) return { text: `Keep the campaign message under ${MAX_CAMPAIGN_MESSAGE} characters.` };
      return { text: "Review the message and the clients who consented to texts before sending.",
        choices: [{ label: "Review text campaign", campaignMessage: campaign.message }] };
    }
    const draft = parseDetailedEstimate(phrase) ?? (prior?.pendingDraft ? draftRecipientFollowUp(phrase, prior.pendingDraft) : null);
    if (draft) return draftReply(draft);
    const reviewRecipient = parseAssistantReviewRequest(phrase);
    if (reviewRecipient) return reviewReply(reviewRecipient);
    const business = parseAssistantBusinessRead(phrase);
    if (business) {
      if (!orgId) return { text: teamError ?? "Your records are still loading." };
      if (business.kind === "incoming_texts") {
        if (customersLoading || customersError) return { text: customersError ?? "Messages are still loading." };
        const unmatched = await getUnmatchedMessages(orgId).catch(() => undefined);
        return incomingTextsReply(business, customers, unmatched);
      }
      if (!author || !isAdmin) return { text: "Business tax records are available to the owner account." };
      if (documentsLoading || documentsError) return { text: documentsError ?? "Invoices are still loading." };
      const year = taxSnapshotYear(business);
      const start = new Date(year, 0, 1);
      const end = new Date(year + 1, 0, 1);
      try {
        const [paid, expenses] = year > new Date().getFullYear() ? [[], []] : await Promise.all([
          fetchPaidJobsBetween(start, end, orgId),
          getExpensesForPeriod({ uid: author.uid, isOwner: true, orgId }, dateKey(start), dateKey(end)),
        ]);
        return taxSnapshotReply(business, { jobs: paid, documents, expenses });
      } catch {
        return { text: "I couldn’t verify your recorded receipts and expenses. Open the Year-end packet to check them.", choices: [{ label: "Open Year-end packet", href: routes.yearEndPacket }] };
      }
    }
    const command = parseAssistantCommand(phrase);
    if (command && command.kind !== "search") return localReply(command);
    const client = clientFactReply(phrase, prior?.clientId);
    if (client) return client;
    if (command) return localReply(command);
    const assets = parseAssistantAssetRead(phrase);
    if (assets) return author && orgId ? answerAssistantAssetRead(assets, { uid: author.uid, orgId, isOwner: isAdmin })
      : { text: "Your records are still loading." };
    const question = parseNaturalAssistantRead(phrase);
    if (question) return localReply(question);
    const local = searchRecords(naturalAssistantSearchQuery(phrase) ?? phrase);
    if (local.choices?.length) return local;

    const result = await routeWithGemini(phrase, signal).catch(() => ({ destination: null, available: false }));
    const destination = result.destination ? findDestination(result.destination) : undefined;
    if (destination) return destinationReply(destination);
    return { text: result.available
      ? "I couldn’t match that request to a CRM record or task. What would you like to look up or do?"
      : "I couldn’t match that request to a CRM record or task. Try naming the client, record, or task you mean." };
  }

  function describeChange(change: AssistantChange): AssistantReply {
    switch (change.kind) {
      case "task": return { text: `Create “${change.title}” for ${format(change.due, "EEEE, MMMM d")} and assign it to you?` };
      case "finish_task": return { text: `Mark “${tasksById.get(change.taskId)?.title ?? "this follow-up"}” complete?` };
      case "note": {
        const customer = customersById.get(change.customerId);
        return { text: `Add this note to ${customer ? customerName(customer) : "the selected client"}?\n\n${change.body}` };
      }
    }
  }

  async function applyDemoChange(change: AssistantChange): Promise<AssistantReply> {
    if (!isDemoMode) throw new Error("Review this change through the assistant.");
    if (!author) throw new Error("Sign in to make changes.");
    switch (change.kind) {
      case "task":
        await createTask({ title: change.title, due: change.due, assignedTo: author.uid }, author);
        return { text: "Follow-up created.", choices: [{ label: "Open follow-ups", href: routes.tasks }] };
      case "finish_task": {
        const task = tasksById.get(change.taskId);
        if (!task) throw new Error("That follow-up is no longer available.");
        if (!task.doneAt) await setTaskDone(task.id, true, author);
        return { text: "Follow-up complete.", choices: [{ label: "Open follow-ups", href: routes.tasks }] };
      }
      case "note": {
        const customer = customersById.get(change.customerId);
        if (!customer) throw new Error("That client is no longer available.");
        await addNote(customer, change.body, "note", author);
        return { text: "Note saved to the client timeline.", choices: [{ label: "Open client", href: routes.customer(customer.id) }] };
      }
    }
  }

  return { reply, answerClientFacts, draftHref, campaignHref, describeChange, applyDemoChange, isOwner: isAdmin, customersById, documentsById, jobsById };
}
