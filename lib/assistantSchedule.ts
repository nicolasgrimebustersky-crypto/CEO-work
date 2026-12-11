import { addDays, addMonths, addWeeks, format, startOfDay, startOfMonth, startOfWeek } from "date-fns";
import { customerName } from "@/lib/format";
import { routes } from "@/lib/routes";
import { dayKey } from "@/lib/schedule";
import { servicesLabel } from "@/lib/serviceText";
import type { Customer, Job } from "@/lib/types";

type CalendarPeriod =
  | "this_week"
  | "next_week"
  | "last_week"
  | "this_month"
  | "next_month"
  | "last_month"
  | "rolling_month";

export interface CalendarRangeCommand {
  kind: "calendar_range";
  period: CalendarPeriod;
  measure: "jobs" | "busy_days";
}

export function calendarRange(period: CalendarPeriod, now = new Date()): { start: Date; end: Date } {
  if (period === "rolling_month") {
    const start = startOfDay(now);
    return { start, end: addMonths(start, 1) };
  }
  const offset = period.startsWith("next") ? 1 : period.startsWith("last") ? -1 : 0;
  if (period.endsWith("_week")) {
    // Match the CRM calendar's Sunday-to-Saturday week.
    const start = addWeeks(startOfWeek(now, { weekStartsOn: 0 }), offset);
    return { start, end: addWeeks(start, 1) };
  }
  const start = addMonths(startOfMonth(now), offset);
  return { start, end: addMonths(start, 1) };
}

/** Summarizes the already-authorized job list using local calendar boundaries. */
export function calendarRangeReply(
  command: CalendarRangeCommand,
  visibleJobs: readonly Job[],
  customersById: ReadonlyMap<string, Customer>,
  now = new Date(),
) {
  const { start, end } = calendarRange(command.period, now);
  const jobs = visibleJobs
    .filter((job) => {
      const startsAt = job.scheduledStart.toMillis();
      return job.status !== "cancelled" && startsAt >= start.getTime() && startsAt < end.getTime();
    })
    .sort((a, b) => a.scheduledStart.toMillis() - b.scheduledStart.toMillis());
  const last = addDays(end, -1);
  const startLabel = format(start, start.getFullYear() === last.getFullYear() ? "MMM d" : "MMM d, yyyy");
  const range = startLabel + "–" + format(last, "MMM d, yyyy");
  const count = jobs.length;
  const jobWord = count === 1 ? "job" : "jobs";

  const maxChoices = 12;
  const choices = jobs.slice(0, maxChoices).map((job) => {
    const customer = customersById.get(job.customerId);
    return {
      label: customer ? customerName(customer) : "Scheduled job",
      detail: format(job.scheduledStart.toDate(), "EEE, MMM d, h:mm a") + " · " + servicesLabel(job),
      overlay: { kind: "job" as const, jobId: job.id },
    };
  });
  const more = count > maxChoices ? " Showing the first " + maxChoices + " jobs." : "";
  const busyDays = new Set(jobs.map((job) => dayKey(job.scheduledStart.toDate()))).size;
  const dayWord = busyDays === 1 ? "day" : "days";
  const text = command.measure === "busy_days"
    ? busyDays + " busy " + dayWord + " from " + range + ", with " + count + " " + jobWord + " on the calendar."
    : (count || "No") + " " + jobWord + " on the calendar from " + range + ".";

  return { text: text + more, choices: [...choices, { label: "Open calendar", href: routes.schedule }] };
}
