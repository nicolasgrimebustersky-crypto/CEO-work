"use client";

import { addDays, format, isSameDay } from "date-fns";
import { useMemo } from "react";
import { useCustomers } from "@/components/providers/CustomersProvider";
import { useDocuments } from "@/components/providers/DocumentsProvider";
import { useJobs } from "@/components/providers/JobsProvider";
import { useKnockRoutes } from "@/components/providers/KnockRoutesProvider";
import { useServices } from "@/components/providers/ServicesProvider";
import { useTasks } from "@/components/providers/TasksProvider";
import { useTeam } from "@/components/providers/TeamProvider";
import { apiUrl } from "@/lib/apiBase";
import { normalizeShortcut, type AssistantChange, type AssistantProfile } from "@/lib/assistantProfile";
import { documentStatusReply, numberedDocumentReply, payStatusReply, replyQueue } from "@/lib/assistantRecords";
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
import { getPayRuns } from "@/lib/db/crewPay";
import { usePaySchedule } from "@/lib/db/settings";
import { createTask, setTaskDone } from "@/lib/db/tasks";
import { isDemoMode } from "@/lib/demo/enabled";
import { isOutstanding } from "@/lib/documents";
import { getFirebaseAuth } from "@/lib/firebase";
import { customerName, formatMoneyExact } from "@/lib/format";
import { routes } from "@/lib/routes";
import type { ReceiptDraft } from "@/lib/receiptScan";
import { normalize, search } from "@/lib/search";
import { buildSearchIndex, customerRecord, documentRecord } from "@/lib/searchRecords";
import { servicesLabel } from "@/lib/serviceText";
import { MAX_TITLE, daysUntil, presetDue } from "@/lib/tasks";

export type AssistantOverlay =
  | { kind: "new_client" }
  | { kind: "new_expense"; receipt?: ReceiptDraft }
  | { kind: "job"; jobId?: string; customerId?: string }
  | { kind: "payment"; documentId: string }
  | { kind: "text"; customerId: string; body: string }
  | { kind: "edit_client" | "lead_stage"; customerId: string };

export interface AssistantChoice {
  label: string;
  detail?: string;
  href?: string;
  overlay?: AssistantOverlay;
  change?: AssistantChange;
  attachReceipt?: true;
}

export interface AssistantReply {
  text: string;
  choices?: AssistantChoice[];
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
  const { customers, byId: customersById, loading: customersLoading, error: customersError } = useCustomers();
  const { documents, byId: documentsById, outstanding, loading: documentsLoading, error: documentsError } = useDocuments();
  const { jobs, byId: jobsById, loading: jobsLoading, error: jobsError } = useJobs();
  const { services } = useServices();
  const { routes: knockRoutes } = useKnockRoutes();
  const { tasks, byId: tasksById, loading: tasksLoading, error: tasksError } = useTasks();
  const { isAdmin, author, users, error: teamError } = useTeam();
  const paySchedule = usePaySchedule();

  const clientIndex = useMemo(() => customers.map(customerRecord), [customers]);
  const visibleJobs = useMemo(() => isAdmin ? jobs : jobs.filter((job) => job.assignedTo.includes(author?.uid ?? "")), [jobs, isAdmin, author?.uid]);

  function destinationReply(destination: AssistantDestination): AssistantReply {
    if (!canOpenDestination(destination, isAdmin)) return { text: `${destination.label} is available to the owner account.` };
    return { text: `Open ${destination.label}.`, choices: [{ label: destination.label, href: destination.href }] };
  }

  function searchRecords(query: string): AssistantReply {
    if (customersError || jobsError || (isAdmin && documentsError)) return { text: "Some CRM records couldn’t be loaded. Try again in a moment." };
    if (customersLoading || jobsLoading || (isAdmin && documentsLoading)) return { text: "CRM records are still loading. Try again in a moment." };
    // Use the same search scorer as global Search. Apply the dashboard's
    // money and job visibility before building the assistant's result set.
    const index = buildSearchIndex({ customers, documents: isAdmin ? documents : [], jobs: visibleJobs, services, knockRoutes });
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
    if ((command.kind === "estimate" || command.kind === "invoice") && !command.query) {
      return { text: "Open your new draft and choose a client.", choices: [{ label: `New ${command.kind}`, href: routes.newDocument(command.kind) }] };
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
        case "estimate":
        case "invoice":
          return [{ label, detail, href: routes.newDocument(command.kind, customer.id) }];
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

  async function localReply(command: AssistantCommand): Promise<AssistantReply> {
    switch (command.kind) {
      case "open": return destinationReply(command.destination);
      case "search": return searchRecords(command.query);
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
      case "balance":
        if (!isAdmin) return { text: "The business balance is available to the owner account." };
        if (documentsLoading || documentsError) return { text: documentsError ?? "Invoices are still loading." };
        return { text: `${formatMoneyExact(outstanding)} is outstanding across open invoices.`, choices: [{ label: "Open invoices", href: routes.invoices }] };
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

  async function reply(phrase: string, signal: AbortSignal): Promise<AssistantReply> {
    const normalized = normalizeShortcut(phrase);
    if (normalized === "what do you remember") {
      return { text: profile.memory || "There’s no saved memory yet. You can add it in Settings." };
    }
    const shortcut = profile.shortcuts.find((entry) => entry.phrase === normalized);
    const target = shortcut ? findDestination(shortcut.destination) : undefined;
    if (target) return destinationReply(target);
    const command = parseAssistantCommand(phrase);
    if (command) return localReply(command);

    const result = await routeWithGemini(phrase, signal).catch(() => ({ destination: null, available: false }));
    const destination = result.destination ? findDestination(result.destination) : undefined;
    if (destination) return destinationReply(destination);
    const local = searchRecords(phrase);
    if (local.choices?.length) return local;
    return { text: result.available
      ? "I couldn’t match that request. Try “Find [client]”, “Schedule a job”, or “Open expenses”."
      : "Gemini navigation is temporarily unavailable. You can still run commands like “Show jobs today”, “Find [client]”, or “Open expenses”." };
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

  return { reply, describeChange, applyDemoChange, isOwner: isAdmin, customersById, documentsById, jobsById };
}
