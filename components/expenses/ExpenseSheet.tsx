"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { useTeam } from "@/components/providers/TeamProvider";
import { Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Chips";
import { TextAreaField, TextField } from "@/components/ui/Field";
import { Sheet } from "@/components/ui/Sheet";
import {
  createExpense,
  deleteExpense,
  newExpenseId,
  removeReceiptFile,
  updateExpense,
  uploadReceipt,
  type Expense,
} from "@/lib/db/expenses";
import {
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_HINT,
  EXPENSE_CATEGORY_LABEL,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  PROOF_LABEL,
  expenseProblem,
  isTaxRemittance,
  localDate,
  parseAmount,
  type ExpenseCategory,
  type ExpenseFields,
  type PaymentMethod,
  type ProofKind,
  type ReceiptFile,
} from "@/lib/expenses";
import {
  deleteExpenseLogEntry,
  logMaintenance,
  subscribeEquipment,
  subscribeMaintenanceLog,
  type StoredLogEntry,
} from "@/lib/db/maintenance";
import { equipmentFor, METER_UNIT, type Equipment } from "@/lib/maintenance";
import { receiptImageProblem, type ReceiptDraft } from "@/lib/receiptScan";

/** Expense kinds that can be service work on a piece of equipment. */
const SERVICE_CATEGORIES: readonly ExpenseCategory[] = ["equipment_repair", "vehicle", "equipment"];

/**
 * Adds or edits one expense.
 *
 * The receipt comes first on purpose: snapping it is the fastest way to log
 * an expense and the thing most often skipped. Without one, the expense has
 * to say what it rests on instead — a statement line, or only the word of
 * whoever logged it — and "confirmed in person" is the default because it
 * claims the least.
 */
export function ExpenseSheet({
  open,
  expense,
  assets,
  initialReceipt,
  onClose,
}: {
  open: boolean;
  /** The expense to edit, or null for a new one. */
  expense: Expense | null;
  /** Things money has been spent "for" before, most used first. */
  assets: string[];
  initialReceipt?: ReceiptDraft;
  onClose: () => void;
}) {
  const { author } = useTeam();
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const [id, setId] = useState("");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState<ExpenseCategory>("fuel");
  const [forWhat, setForWhat] = useState("");
  const [vendor, setVendor] = useState("");
  const [date, setDate] = useState(localDate());
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("card");
  const [proof, setProof] = useState<ProofKind>("in_person");
  const [notes, setNotes] = useState("");
  const [receipt, setReceipt] = useState<ReceiptFile | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreview, setPendingPreview] = useState<string | null>(null);
  /** A receipt uploaded in this sitting, removed again if the sheet is abandoned. */
  const [freshReceipt, setFreshReceipt] = useState<ReceiptFile | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveInProgress = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Equipment with service tasks: a repair expense for one can say which
  // tasks it was, and that restarts their reminders (lib/maintenance.ts).
  const [equipment, setEquipment] = useState<Equipment[]>([]);
  const [serviceLog, setServiceLog] = useState<StoredLogEntry[]>([]);
  const [serviceTaskIds, setServiceTaskIds] = useState<string[]>([]);
  const [serviceReading, setServiceReading] = useState("");
  useEffect(() => {
    if (!open) return;
    const a = subscribeEquipment(setEquipment, () => setEquipment([]));
    const b = subscribeMaintenanceLog(setServiceLog, () => setServiceLog([]));
    return () => {
      a();
      b();
    };
  }, [open]);
  const existingService = expense ? serviceLog.find((e) => e.expenseId === expense.id) ?? null : null;
  useEffect(() => {
    if (!open) return;
    setServiceTaskIds(existingService?.taskIds ?? []);
    setServiceReading(existingService?.reading != null ? String(existingService.reading) : "");
    // Only when the sheet opens or the stored entry first arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, existingService?.id]);
  const serviced = SERVICE_CATEGORIES.includes(category) ? equipmentFor(forWhat, equipment) : null;

  useEffect(() => {
    if (!open) return;
    setId(expense?.id ?? newExpenseId());
    setAmount(expense ? expense.amount.toFixed(2) : initialReceipt?.suggestions.amount ?? "");
    setCategory(expense?.category ?? (initialReceipt ? "other" : "fuel"));
    setForWhat(expense?.forWhat ?? "");
    setVendor(expense?.vendor ?? initialReceipt?.suggestions.vendor ?? "");
    setDate(expense?.date ?? initialReceipt?.suggestions.date ?? (initialReceipt ? "" : localDate()));
    setPaymentMethod(expense?.paymentMethod ?? "card");
    setProof(expense?.proof ?? "in_person");
    setNotes(expense?.notes ?? "");
    setReceipt(expense?.receipt ?? null);
    setPendingFile(initialReceipt?.file ?? null);
    setFreshReceipt(null);
    setConfirmDelete(false);
    setError(null);
  }, [open, expense, initialReceipt]);

  useEffect(() => {
    if (!open || !pendingFile) { setPendingPreview(null); return; }
    const url = URL.createObjectURL(pendingFile);
    setPendingPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [open, pendingFile]);

  const assetChoices = useMemo(() => {
    const list = [...assets];
    for (const e of equipment) if (!list.some((a) => a.toLowerCase() === e.name.toLowerCase())) list.push(e.name);
    if (forWhat && !list.some((a) => a.toLowerCase() === forWhat.toLowerCase())) list.unshift(forWhat);
    return list;
  }, [assets, forWhat, equipment]);

  async function onFile(file: File | undefined) {
    if (!file || !id || !author || saveInProgress.current) return;
    if (initialReceipt) {
      const problem = file.type === "application/pdf"
        ? file.size > 0 && file.size < 15 * 1024 * 1024 ? null : "Choose a PDF smaller than 15 MB."
        : receiptImageProblem(file);
      if (problem) { setError(problem); return; }
      setPendingFile(file);
      setError(null);
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const uploaded = await uploadReceipt(expense?.createdBy || author?.uid || "", id, file);
      // Replacing a receipt uploaded in this same sitting: that one is nobody's.
      if (freshReceipt) void removeReceiptFile(freshReceipt);
      setReceipt(uploaded);
      setPendingFile(null);
      setFreshReceipt(uploaded);
      setProof("receipt");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upload the receipt.");
    } finally {
      setUploading(false);
    }
  }

  function dropReceipt() {
    setPendingFile(null);
    if (freshReceipt) void removeReceiptFile(freshReceipt);
    setFreshReceipt(null);
    setReceipt(null);
    setProof("in_person");
  }

  function close() {
    if (saveInProgress.current || uploading) return;
    // Abandoning a new expense, or an edit, leaves no stray upload behind.
    if (freshReceipt) void removeReceiptFile(freshReceipt);
    onClose();
  }

  async function save() {
    if (!author || !id || saveInProgress.current || uploading) return;
    const parsed = parseAmount(amount);
    const fields: ExpenseFields = {
      date,
      amount: parsed ?? 0,
      category,
      vendor,
      forWhat,
      paymentMethod,
      proof: receipt ? "receipt" : proof === "receipt" ? "in_person" : proof,
      notes,
      receipt,
    };
    const problem = parsed === null ? "Enter how much it cost, like 42.50." : expenseProblem(fields);
    if (problem) {
      setError(problem);
      return;
    }
    saveInProgress.current = true;
    setSaving(true);
    setError(null);
    let stagedUpload: ReceiptFile | null = null;
    let recordSaved = false;
    try {
      if (pendingFile) {
        stagedUpload = await uploadReceipt(expense?.createdBy || author.uid, id, pendingFile);
        fields.receipt = stagedUpload;
        fields.proof = "receipt";
      }
      if (expense) await updateExpense(expense.id, fields, author);
      else await createExpense(id, fields, author);
      recordSaved = true;
      setReceipt(fields.receipt);
      setPendingFile(null);
      setFreshReceipt(null);
      if (expense?.receipt && expense.receipt.path !== fields.receipt?.path) {
        void removeReceiptFile(expense.receipt);
      }
      // Service work restarts the equipment's reminders; un-ticking it all
      // (or changing what it was for) takes the entry back out.
      const tasks = serviced ? serviceTaskIds.filter((t) => serviced.tasks.some((x) => x.id === t)) : [];
      if (serviced && tasks.length > 0) {
        const reading = Number(serviceReading.replace(/[^0-9.]/g, ""));
        await logMaintenance(
          {
            equipmentId: serviced.id,
            date,
            taskIds: tasks,
            reading: serviceReading.trim() && Number.isFinite(reading) ? reading : null,
            note: vendor,
            expenseId: expense?.id ?? id,
          },
          author,
        );
      } else if (existingService) {
        await deleteExpenseLogEntry(existingService.expenseId ?? "");
      }
      onClose();
    } catch (err) {
      if (stagedUpload && !recordSaved) void removeReceiptFile(stagedUpload);
      setError(recordSaved
        ? "Expense saved. The equipment service entry couldn’t be saved. Try saving again to record the service."
        : err instanceof Error ? err.message : "Could not save the expense.");
    } finally {
      saveInProgress.current = false;
      setSaving(false);
    }
  }

  async function remove() {
    if (!expense) return;
    setSaving(true);
    try {
      if (freshReceipt) void removeReceiptFile(freshReceipt);
      await deleteExpense(expense);
      if (existingService) void deleteExpenseLogEntry(expense.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the expense.");
    } finally {
      setSaving(false);
    }
  }

  const isPdf = (pendingFile?.type ?? receipt?.contentType) === "application/pdf";

  return (
    <Sheet
      open={open}
      title={expense ? "Expense" : "Add an expense"}
      onClose={close}
      footer={
        <div className="flex gap-3">
          {expense ? (
            confirmDelete ? (
              <Button variant="danger" onClick={() => void remove()} disabled={saving}>
                Delete it
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => setConfirmDelete(true)} disabled={saving}>
                Delete
              </Button>
            )
          ) : (
            <Button variant="secondary" onClick={close} disabled={saving}>
              Cancel
            </Button>
          )}
          <Button full onClick={() => void save()} disabled={saving || uploading}>
            {saving ? "Saving…" : "Save expense"}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {/* The receipt */}
        <div className="rounded-2xl border border-line bg-surface-2 p-3">
          <p className="text-sm font-bold tracking-wide text-muted uppercase">Receipt</p>
          {receipt || pendingPreview ? (
            <div className="mt-2 flex items-center gap-3">
              <a href={pendingPreview ?? receipt?.url} target="_blank" rel="noopener noreferrer" className="shrink-0">
                {isPdf ? (
                  <span className="flex size-20 items-center justify-center rounded-xl border border-line bg-surface text-sm font-extrabold text-ink">
                    PDF
                  </span>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={pendingPreview ?? receipt?.url}
                    alt="Receipt"
                    className="size-20 rounded-xl border border-line object-cover"
                  />
                )}
              </a>
              <div className="min-w-0 flex-1">
                <p className="text-base font-bold text-money">{pendingPreview ? "Receipt ready to save" : "Receipt on file"}</p>
                <div className="mt-1.5 flex gap-2">
                  <Button variant="secondary" onClick={() => cameraInput.current?.click()} disabled={uploading || saving}>
                    Retake
                  </Button>
                  <Button variant="ghost" onClick={dropReceipt} disabled={uploading || saving}>
                    Remove
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="mt-2 flex gap-2">
                <Button full onClick={() => cameraInput.current?.click()} disabled={uploading}>
                  {uploading ? "Uploading…" : "Scan receipt"}
                </Button>
                <Button variant="secondary" onClick={() => fileInput.current?.click()} disabled={uploading}>
                  From files
                </Button>
              </div>
              <p className="mt-2.5 text-sm font-semibold text-muted">No receipt? Say what proves it:</p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {(["in_person", "statement"] as const).map((kind) => (
                  <Chip key={kind} active={proof === kind} onClick={() => setProof(kind)}>
                    {PROOF_LABEL[kind]}
                  </Chip>
                ))}
              </div>
            </>
          )}
          <input
            ref={cameraInput}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              void onFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <input
            ref={fileInput}
            type="file"
            accept="image/*,application/pdf"
            className="hidden"
            onChange={(e) => {
              void onFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>

        <TextField
          label="Amount"
          inputMode="decimal"
          placeholder="0.00"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />

        <div>
          <p className="mb-1.5 text-sm font-semibold text-muted">What kind</p>
          <div className="flex flex-wrap gap-2">
            {EXPENSE_CATEGORIES.map((c) => (
              <Chip key={c} active={category === c} onClick={() => setCategory(c)}>
                {EXPENSE_CATEGORY_LABEL[c]}
              </Chip>
            ))}
          </div>
          <p className="mt-1.5 text-sm font-semibold text-muted">{EXPENSE_CATEGORY_HINT[category]}</p>
        </div>

        {!isTaxRemittance(category) ? (
          <div>
            <p className="mb-1.5 text-sm font-semibold text-muted">What it was for</p>
            <div className="mb-2 flex flex-wrap gap-2">
              {assetChoices.map((asset) => (
                <Chip
                  key={asset}
                  active={forWhat.toLowerCase() === asset.toLowerCase()}
                  onClick={() => setForWhat(forWhat.toLowerCase() === asset.toLowerCase() ? "" : asset)}
                >
                  {asset}
                </Chip>
              ))}
            </div>
            <TextField
              label="Or type it"
              placeholder="Hot-water pressure washer, the F-150…"
              maxLength={80}
              value={forWhat}
              onChange={(e) => setForWhat(e.target.value)}
            />
          </div>
        ) : null}

        {serviced && serviced.tasks.length > 0 ? (
          <div className="rounded-xl border border-line bg-surface-2 p-3">
            <p className="text-sm font-bold text-ink">Service on the {serviced.name}? Tick what was done</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {serviced.tasks.map((t) => {
                const on = serviceTaskIds.includes(t.id);
                return (
                  <Chip
                    key={t.id}
                    active={on}
                    onClick={() => setServiceTaskIds(on ? serviceTaskIds.filter((x) => x !== t.id) : [...serviceTaskIds, t.id])}
                  >
                    {t.what}
                  </Chip>
                );
              })}
            </div>
            {serviced.meter !== "none" && serviceTaskIds.length > 0 ? (
              <div className="mt-2">
                <TextField
                  label={`${serviced.meter === "miles" ? "Odometer" : "Hour meter"} (${METER_UNIT[serviced.meter]}), if you have it`}
                  inputMode="decimal"
                  value={serviceReading}
                  onChange={(e) => setServiceReading(e.target.value)}
                />
              </div>
            ) : null}
            <p className="mt-1.5 text-xs font-semibold text-muted">Ticked tasks restart their maintenance reminders.</p>
          </div>
        ) : null}

        <TextField
          label={isTaxRemittance(category) ? "Paid to" : "Where"}
          placeholder={isTaxRemittance(category) ? "IRS, Kentucky DOR" : "Shell, Home Depot, the dealer…"}
          maxLength={120}
          value={vendor}
          onChange={(e) => setVendor(e.target.value)}
        />

        <TextField label="Date paid" type="date" value={date} onChange={(e) => setDate(e.target.value)} />

        <div>
          <p className="mb-1.5 text-sm font-semibold text-muted">Paid with</p>
          <div className="flex flex-wrap gap-2">
            {PAYMENT_METHODS.map((m) => (
              <Chip key={m} active={paymentMethod === m} onClick={() => setPaymentMethod(m)}>
                {PAYMENT_METHOD_LABEL[m]}
              </Chip>
            ))}
          </div>
        </div>

        <TextAreaField
          label={receipt || pendingFile ? "Notes" : "Notes — who confirmed it, and how"}
          rows={2}
          maxLength={1000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />

        {expense ? (
          <p className="text-sm font-semibold text-muted">
            Logged by {expense.createdByName}
            {expense.updatedByName && expense.updatedByName !== expense.createdByName
              ? ` · edited by ${expense.updatedByName}`
              : ""}
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm font-semibold text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
