"use client";

import { doc, getDocFromServer, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
// setDoc with { merge: true } throughout: each section saves only itself.
import { useEffect, useState } from "react";

import { isDemoMode } from "@/lib/demo/enabled";
import * as demo from "@/lib/demo/store";
import { COLLECTIONS, getDb } from "@/lib/firebase";
import { DEFAULT_ORG_ID } from "@/lib/org";
import { MILEAGE_METHODS, type MileageMethod } from "@/lib/mileage";
import { DEFAULT_SCHEDULE, FREQUENCIES, type Frequency, type PaySchedule, type Weekday } from "@/lib/payPeriods";
import { asSalesTaxSettings, type SalesTaxSettings } from "@/lib/salesTax";
import { SALES_TAX_DEFAULTS } from "@/lib/salesTaxDefaults";
import type { Author } from "@/lib/types";

/**
 * The one business-settings document, `settings/business`.
 *
 * Every crew member reads it (a new invoice needs the tax rate and permit
 * number whoever writes it); only the owner writes it — firestore.rules.
 * Nothing secret goes here: pay rates and the like belong elsewhere.
 */
const DOC_ID = "business";

/**
 * Demo mode's stand-in for setDoc with { merge: true }: the demo store's
 * update ignores a row that does not exist yet, which would make the first
 * save of a section silently do nothing.
 */
function demoMerge(payload: Record<string, unknown>): void {
  const existing = demo.get<Record<string, unknown>>(COLLECTIONS.settings, DOC_ID) ?? {};
  demo.put(COLLECTIONS.settings, DOC_ID, { ...existing, ...payload });
}

export function subscribeSalesTaxSettings(
  onChange: (settings: SalesTaxSettings) => void,
): () => void {
  if (isDemoMode) {
    return demo.subscribe<Record<string, unknown>>(COLLECTIONS.settings, (rows) => {
      const row = rows.find((r) => r.id === DOC_ID);
      onChange(asSalesTaxSettings(row?.salesTax, SALES_TAX_DEFAULTS));
    });
  }
  return onSnapshot(
    doc(getDb(), COLLECTIONS.settings, DOC_ID),
    (snap) => onChange(asSalesTaxSettings(snap.data()?.salesTax, SALES_TAX_DEFAULTS)),
    // Not readable (signed out, rules not yet published): the defaults stand.
    () => onChange(SALES_TAX_DEFAULTS),
  );
}

export function useSalesTaxSettings(): SalesTaxSettings {
  const [settings, setSettings] = useState<SalesTaxSettings>(SALES_TAX_DEFAULTS);
  useEffect(() => subscribeSalesTaxSettings(setSettings), []);
  return settings;
}

/** Owner only — the rules refuse anyone else. */
export async function saveSalesTaxSettings(settings: SalesTaxSettings, author: Author): Promise<void> {
  const payload = {
    orgId: DEFAULT_ORG_ID,
    salesTax: {
      enabled: settings.enabled,
      permitNumber: settings.permitNumber.trim().slice(0, 40),
      filingFrequency: settings.filingFrequency,
      defaultRatePct: settings.defaultRatePct,
    },
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };
  if (isDemoMode) {
    demoMerge(payload);
    return;
  }
  await setDoc(doc(getDb(), COLLECTIONS.settings, DOC_ID), payload, { merge: true });
}

/* ---------------------------------------------------------------- mileage */

export interface MileageSettings {
  /** Standard mileage rate, or actual truck costs. Not both for one vehicle. */
  method: MileageMethod;
  /** Home counts as the business's main office, so home → first job is business. */
  homeIsMainOffice: boolean;
}

export const MILEAGE_DEFAULTS: MileageSettings = { method: "standard", homeIsMainOffice: false };

export function asMileageSettings(raw: unknown): MileageSettings {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    method: MILEAGE_METHODS.includes(r.method as MileageMethod) ? (r.method as MileageMethod) : MILEAGE_DEFAULTS.method,
    homeIsMainOffice: r.homeIsMainOffice === true,
  };
}

export function useMileageSettings(): MileageSettings {
  const [settings, setSettings] = useState<MileageSettings>(MILEAGE_DEFAULTS);
  useEffect(() => {
    if (isDemoMode) {
      return demo.subscribe<Record<string, unknown>>(COLLECTIONS.settings, (rows) =>
        setSettings(asMileageSettings(rows.find((r) => r.id === DOC_ID)?.mileage)),
      );
    }
    return onSnapshot(
      doc(getDb(), COLLECTIONS.settings, DOC_ID),
      (snap) => setSettings(asMileageSettings(snap.data()?.mileage)),
      () => setSettings(MILEAGE_DEFAULTS),
    );
  }, []);
  return settings;
}

/** Owner only — the rules refuse anyone else. */
export async function saveMileageSettings(settings: MileageSettings, author: Author): Promise<void> {
  const payload = {
    orgId: DEFAULT_ORG_ID,
    mileage: { method: settings.method, homeIsMainOffice: settings.homeIsMainOffice },
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };
  if (isDemoMode) {
    demoMerge(payload);
    return;
  }
  await setDoc(doc(getDb(), COLLECTIONS.settings, DOC_ID), payload, { merge: true });
}

/* ---------------------------------------------------------- pay schedule */

function asPaySchedule(raw: unknown): PaySchedule {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const frequency = (FREQUENCIES as readonly string[]).includes(String(r.frequency))
    ? (r.frequency as Frequency)
    : DEFAULT_SCHEDULE.frequency;
  const startsOn =
    typeof r.startsOn === "number" && Number.isInteger(r.startsOn) && r.startsOn >= 0 && r.startsOn <= 6
      ? (r.startsOn as Weekday)
      : DEFAULT_SCHEDULE.startsOn;
  return { frequency, startsOn };
}

/** How often the crew is paid. Shared, so everyone's "this pay period" is the same dates. */
export async function getPaySchedule(): Promise<PaySchedule> {
  if (isDemoMode) return asPaySchedule(demo.get<Record<string, unknown>>(COLLECTIONS.settings, DOC_ID)?.paySchedule);
  const snapshot = await getDocFromServer(doc(getDb(), COLLECTIONS.settings, DOC_ID));
  return asPaySchedule(snapshot.data()?.paySchedule);
}

export function usePaySchedule(): PaySchedule {
  const [schedule, setSchedule] = useState<PaySchedule>(DEFAULT_SCHEDULE);
  useEffect(() => {
    if (isDemoMode) {
      return demo.subscribe<Record<string, unknown>>(COLLECTIONS.settings, (rows) =>
        setSchedule(asPaySchedule(rows.find((r) => r.id === DOC_ID)?.paySchedule)),
      );
    }
    return onSnapshot(
      doc(getDb(), COLLECTIONS.settings, DOC_ID),
      (snap) => setSchedule(asPaySchedule(snap.data()?.paySchedule)),
      () => setSchedule(DEFAULT_SCHEDULE),
    );
  }, []);
  return schedule;
}

/** Owner only — the rules refuse anyone else. */
export async function savePaySchedule(schedule: PaySchedule, author: Author): Promise<void> {
  const payload = {
    orgId: DEFAULT_ORG_ID,
    paySchedule: { frequency: schedule.frequency, startsOn: schedule.startsOn },
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };
  if (isDemoMode) {
    demoMerge(payload);
    return;
  }
  await setDoc(doc(getDb(), COLLECTIONS.settings, DOC_ID), payload, { merge: true });
}
