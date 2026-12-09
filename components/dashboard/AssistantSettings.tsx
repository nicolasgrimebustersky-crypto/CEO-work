"use client";

import { useState } from "react";
import {
  ASSISTANT_ACTION_NAMES,
  ASSISTANT_CHANGE_KINDS,
  MAX_ASSISTANT_NAME,
  MAX_PROFILE_MEMORY,
  MAX_PROFILE_SHORTCUTS,
  type AssistantDecision,
  type AssistantPreferences,
} from "@/lib/assistantProfile";
import { ASSISTANT_DESTINATIONS, canOpenDestination } from "@/lib/crmAssistant";

const FIELD = "mt-1 w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-base text-ink focus:border-accent focus:outline-none";
const SUBMIT = "min-h-11 rounded-xl bg-cyan-300 px-4 font-bold text-slate-950 hover:bg-cyan-200 disabled:opacity-50";

export function AssistantSettings({ preferences, isOwner, onSave, onClose }: {
  preferences: AssistantPreferences;
  isOwner: boolean;
  onSave: (next: AssistantPreferences) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(preferences);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const destinations = ASSISTANT_DESTINATIONS.filter((entry) => canOpenDestination(entry, isOwner));

  function update<K extends keyof AssistantPreferences>(key: K, value: AssistantPreferences[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }

  return (
    <form className="space-y-5" onSubmit={async (event) => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      setError("");
      try {
        await onSave(draft);
        onClose();
      } catch (error) {
        setError(error instanceof Error ? error.message : "Couldn’t save the assistant settings.");
      } finally {
        setBusy(false);
      }
    }}>
      <label className="block text-sm font-bold">
        Assistant name
        <input className={FIELD} value={draft.name} required maxLength={MAX_ASSISTANT_NAME} onChange={(event) => update("name", event.target.value)} />
      </label>
      <fieldset className="space-y-2 rounded-xl border border-line p-3">
        <legend className="px-1 text-sm font-bold">Action rules</legend>
        <p className="text-xs text-muted">Each allowed change still needs your confirmation.</p>
        {ASSISTANT_CHANGE_KINDS.map((kind) => (
          <label key={kind} className="flex min-h-10 items-center gap-3 rounded-lg px-2 text-sm font-semibold hover:bg-surface-2">
            <input className="size-5 accent-cyan-500" type="checkbox" checked={draft.actions[kind]} onChange={(event) => update("actions", { ...draft.actions, [kind]: event.target.checked })} />
            {ASSISTANT_ACTION_NAMES[kind]}
          </label>
        ))}
      </fieldset>
      <label className="flex min-h-10 items-center gap-3 text-sm font-bold">
        <input className="size-5 accent-cyan-500" type="checkbox" checked={draft.spokenReplies} onChange={(event) => update("spokenReplies", event.target.checked)} />
        Read replies aloud using a voice on this device
      </label>
      <label className="block text-sm font-bold">
        Saved memory
        <textarea className={FIELD} value={draft.memory} rows={3} maxLength={MAX_PROFILE_MEMORY} onChange={(event) => update("memory", event.target.value)} placeholder="Add context you want to recall later." />
        <span className="mt-1 block text-xs font-medium text-muted">Ask “What do you remember?” to recall this. It stays inside the CRM.</span>
      </label>
      <fieldset className="space-y-3 rounded-xl border border-line p-3">
        <legend className="px-1 text-sm font-bold">Shortcut rules</legend>
        <p className="text-xs text-muted">Teach the assistant a phrase that opens a CRM screen.</p>
        {draft.shortcuts.map((shortcut, index) => (
          <div className="rounded-lg border border-line p-2" key={index}>
            <label className="block text-xs font-bold">
              Phrase
              <input className={FIELD} value={shortcut.phrase} required maxLength={70} onChange={(event) => update("shortcuts", draft.shortcuts.map((entry, i) => i === index ? { ...entry, phrase: event.target.value } : entry))} />
            </label>
            <label className="mt-2 block text-xs font-bold">
              CRM screen
              <select className={FIELD} value={shortcut.destination} onChange={(event) => update("shortcuts", draft.shortcuts.map((entry, i) => i === index ? { ...entry, destination: event.target.value } : entry))}>
                {destinations.map((entry) => <option value={entry.id} key={entry.id}>{entry.label}</option>)}
              </select>
            </label>
            <button type="button" onClick={() => update("shortcuts", draft.shortcuts.filter((_, i) => i !== index))} className="min-h-10 px-2 text-sm font-bold text-danger">Remove shortcut</button>
          </div>
        ))}
        {draft.shortcuts.length < MAX_PROFILE_SHORTCUTS && <button type="button" className="min-h-10 rounded-lg border border-line px-3 text-sm font-bold hover:border-accent" onClick={() => update("shortcuts", [...draft.shortcuts, { phrase: "", destination: "jobs" }])}>Add shortcut</button>}
      </fieldset>
      {error && <p role="alert" className="text-sm font-semibold text-danger">{error}</p>}
      <button type="submit" className={SUBMIT} disabled={busy}>{busy ? "Saving…" : "Save settings"}</button>
    </form>
  );
}

export function AssistantHistory({ entries }: { entries: AssistantDecision[] }) {
  if (!entries.length) return <p className="text-sm text-muted">Reviewed changes and settings updates will appear here.</p>;
  return (
    <ol className="space-y-2">
      {entries.map((entry) => (
        <li key={entry.id} className="space-y-1 rounded-xl border border-line bg-surface-2 p-3 text-sm">
          <p className="flex items-start justify-between gap-2 font-bold"><span>{entry.title}</span><span className="shrink-0 text-xs text-accent capitalize">{entry.status}</span></p>
          <p className="whitespace-pre-wrap break-words text-ink">{entry.detail}</p>
          {entry.outcome && <p className="text-muted">{entry.outcome}</p>}
          <p className="text-xs text-muted">{entry.actor} · {new Date(entry.decidedAt ?? entry.createdAt).toLocaleString()} · Rules v{entry.ruleRevision}</p>
        </li>
      ))}
    </ol>
  );
}
