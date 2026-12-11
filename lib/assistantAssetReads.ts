import { addDays, format, startOfDay } from "date-fns";
import { collection, getDocsFromServer, query, where } from "firebase/firestore";
import { toTrip, type Trip } from "@/lib/db/mileage";
import { isDemoMode } from "@/lib/demo/enabled";
import * as demo from "@/lib/demo/store";
import { localDate } from "@/lib/expenses";
import { COLLECTIONS, getDb } from "@/lib/firebase";
import { mileageTotals } from "@/lib/mileage";
import { DEFAULT_ORG_ID } from "@/lib/org";
import { periodContaining, shiftPeriod, type Period, type PaySchedule } from "@/lib/payPeriods";
import { routes } from "@/lib/routes";
import { normalize } from "@/lib/search";

type MileageRead = { kind: "mileage"; scope: "default" | "self" | "business"; period: "day" | "week" | "month" | "year"; previous: boolean };
export type AssetRead = { kind: "tool_checkouts" } | MileageRead;
type AssetViewer = { uid: string; orgId: string; isOwner: boolean };

const MILEAGE_WORDS = new Set(`
  a all am amount are as at business by can check company could current currently did do does drive driven driving figures for from
  get give has have i in is it its last list log logged me mileage mile miles mine my number of on our out past please previous recorded
  report review right see show so spent summary team tell the there this those to today total totals trip trips up was we were what
  where which who will with would you your yesterday many how much now week month year
`.trim().split(/\s+/));

export function parseAssistantAssetRead(raw: string): AssetRead | null {
  const text = normalize(raw.replace(/\b(what|which|how|that|there)['’]s\b/gi, "$1 is")
    .replace(/\b(we|i)['’]ve\b/gi, "$1 have"));
  if (/\b(?:add|assign|borrow|delete|erase|export|return|remove|change|edit|set|update|transfer|send|charge|pay)\b/.test(text) ||
      /^(?:(?:please|could you|can you|would you) )*(?:check out|checkout|log|record)\b/.test(text)) return null;

  if (/\b(?:tools?|equipment|gear)\b/.test(text) &&
      /\b(?:check(?:ed?)? out|chek(?:ed)? out|checkouts?|on loan|loaned out|borrowed|signed out)\b/.test(text)) {
    if (!/\b(?:yesterday|tomorrow|last|next|past|before|after|between|previous)\b|\d/.test(text)) return { kind: "tool_checkouts" };
    return null;
  }

  if (!/\b(?:mileage|miles?)\b/.test(text) || !text.split(" ").every((word) => MILEAGE_WORDS.has(word))) return null;
  const periods = [...text.matchAll(/\b(today|yesterday)\b|\b(this|last|previous) (week|month|year)\b/g)];
  if (periods.length > 1 || (!periods.length && /\b(?:last|past|previous|week|month|year)\b/.test(text))) return null;
  const [, day, relative, range] = periods[0] ?? [];
  const scope = /\b(?:business|company|team|our|we|all)\b/.test(text) ? "business" : /\b(?:my|i|mine)\b/.test(text) ? "self" : "default";
  return { kind: "mileage", scope, period: day ? "day" : range === "month" || range === "year" ? range : "week", previous: day === "yesterday" || relative === "last" || relative === "previous" };
}

function mileagePeriod(command: MileageRead, now: Date): Period {
  if (command.period === "day") {
    const start = addDays(startOfDay(now), command.previous ? -1 : 0);
    return { start, end: addDays(start, 1) };
  }
  if (command.period === "year") {
    const year = now.getFullYear() - Number(command.previous);
    return { start: new Date(year, 0, 1), end: new Date(year + 1, 0, 1) };
  }
  const schedule: PaySchedule = { frequency: command.period === "week" ? "weekly" : "monthly", startsOn: 1 };
  return shiftPeriod(periodContaining(now, schedule), command.previous ? -1 : 0, schedule);
}

export function mileageAssetReply(trips: readonly Trip[], viewer: AssetViewer, command: MileageRead, now = new Date()) {
  const period = mileagePeriod(command, now);
  const from = localDate(period.start);
  const until = localDate(period.end);
  const business = viewer.isOwner && command.scope !== "self";
  const visible = trips.filter((trip) => trip.orgId === viewer.orgId && (business || trip.createdBy === viewer.uid) && trip.date >= from && trip.date < until);
  const years = new Set(visible.map((trip) => Number(trip.date.slice(0, 4))));
  const total = { hundredths: 0, count: 0 };
  for (const year of years) {
    const { miles, count } = mileageTotals(visible, year);
    total.hundredths += Math.round(miles * 100);
    total.count += count;
  }
  const end = addDays(period.end, -1);
  const startFormat = period.start.getFullYear() === end.getFullYear() ? "MMM d" : "MMM d, yyyy";
  const span = command.period === "day" ? format(period.start, "MMM d, yyyy") : `${format(period.start, startFormat)}–${format(end, "MMM d, yyyy")}`;
  const miles = total.hundredths / 100;
  return `${miles} ${miles === 1 ? "mile" : "miles"} logged ${business ? "for the business" : "by you"} across ${total.count} ${total.count === 1 ? "trip" : "trips"}, ${span}.`;
}

export async function answerAssistantAssetRead(command: AssetRead, viewer: AssetViewer) {
  if (command.kind === "tool_checkouts") {
    return {
      text: "Equipment records track inventory and maintenance. There’s no checkout log here, so I can’t verify which tools are out.",
      choices: [{ label: "Open equipment", href: routes.equipment }],
    };
  }
  const choices = [{ label: "Open mileage", href: routes.mileage }];
  if (command.scope === "business" && !viewer.isOwner) {
    return { text: "Business mileage is available to the owner. You can ask about your own mileage.", choices };
  }

  try {
    const now = new Date();
    const period = mileagePeriod(command, now);
    const business = viewer.isOwner && command.scope !== "self";
    let trips: Trip[];
    if (isDemoMode) {
      trips = demo.rows<Record<string, unknown>>(COLLECTIONS.mileage).map((row) => toTrip(String(row.id), row));
    } else {
      const base = collection(getDb(), COLLECTIONS.mileage);
      const filters = viewer.orgId === DEFAULT_ORG_ID ? [] : [where("orgId", "==", viewer.orgId)];
      // In the original organization, trips from before the org field was added still belong to that organization.
      if (!business) filters.push(where("createdBy", "==", viewer.uid));
      else if (!filters.length) filters.push(where("date", ">=", localDate(period.start)), where("date", "<", localDate(period.end)));
      const snapshot = await getDocsFromServer(query(base, ...filters));
      trips = snapshot.docs.map((record) => toTrip(record.id, record.data()));
    }
    return { text: mileageAssetReply(trips, viewer, command, now), choices };
  } catch {
    return { text: "I couldn’t verify the mileage log right now.", choices };
  }
}
