import { isExpenseDate } from "@/lib/expenses";

export interface ReceiptSuggestions {
  amount?: string;
  vendor?: string;
  date?: string;
}

export interface ReceiptDraft {
  file: File;
  suggestions: ReceiptSuggestions;
}

export const RECEIPT_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const MAX_RECEIPT_IMAGE_BYTES = 12 * 1024 * 1024;

export function receiptImageProblem(file: Pick<File, "type" | "size">): string | null {
  if (!RECEIPT_IMAGE_TYPES.some((type) => type === file.type)) return "Choose a JPG, PNG, or WebP receipt photo.";
  if (file.size <= 0 || file.size > MAX_RECEIPT_IMAGE_BYTES) return "Choose a receipt photo between 1 byte and 12 MB.";
  return null;
}

function printedDate(text: string): string | undefined {
  const dates = new Set<string>();
  for (const [, year, month, day] of text.matchAll(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/g)) {
    const value = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
    if (isExpenseDate(value)) dates.add(value);
  }
  for (const [, month, day, year] of text.matchAll(/(?<![\d/-])(\d{1,2})[/-](\d{1,2})[/-](20\d{2}|\d{2})(?![\d/-])/g)) {
    const value = `${year.length === 2 ? `20${year}` : year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
    if (isExpenseDate(value)) dates.add(value);
  }
  return dates.size === 1 ? [...dates][0] : undefined;
}

function printedTotal(lines: string[]): string | undefined {
  const label = /^(grand total|total paid|amount paid|sale total|total)\b\s*[:=]?\s*/i;
  const money = /^(?:USD\s*)?\$?\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})\s*(?:USD)?$/i;
  const totals = new Set<string>();
  const paid = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const match = label.exec(line);
    if (!match) continue;
    const value = money.exec(line.slice(match[0].length) || lines[index + 1] || "")?.[1]?.replaceAll(",", "");
    if (value && Number(value) > 0) (match[1].toLowerCase() === "total" ? totals : paid).add(value);
  }
  const candidates = paid.size ? paid : totals;
  return candidates.size === 1 ? [...candidates][0] : undefined;
}

/** Receipt guesses stay editable. Leave ambiguous fields empty. */
export function parseReceiptText(text: string): ReceiptSuggestions {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const vendor = lines.slice(0, 5).find((line) =>
    /[a-z]{2}/i.test(line) && /^\p{L}[\p{L}\d &'.-]{2,79}$/u.test(line) &&
    !/\b(?:receipt|invoice|transaction|thank you|welcome|order|phone|www|total|cashier|subtotal|address)\b/i.test(line),
  );
  return { amount: printedTotal(lines), vendor, date: printedDate(text) };
}
