"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { normalizeShortcut, type AssistantChange, type AssistantDecision } from "@/lib/assistantProfile";
import { parseAssistantCommand } from "@/lib/crmAssistant";
import { isDemoMode } from "@/lib/demo/enabled";
import { RECEIPT_IMAGE_TYPES, receiptImageProblem } from "@/lib/receiptScan";
import { AssistantHistory, AssistantSettings } from "./AssistantSettings";
import { useAssistantProfile } from "./useAssistantProfile";
import {
  useCrmAssistant,
  type AssistantChoice,
  type AssistantOverlay,
  type AssistantReply,
} from "./useCrmAssistant";

const NewCustomerSheet = dynamic(() => import("@/components/customers/NewCustomerSheet").then((module) => module.NewCustomerSheet));
const EditCustomerSheet = dynamic(() => import("@/components/customers/EditCustomerSheet").then((module) => module.EditCustomerSheet));
const SendTextSheet = dynamic(() => import("@/components/customers/SendTextSheet").then((module) => module.SendTextSheet));
const StageSheet = dynamic(() => import("@/components/pipeline/StageSheet").then((module) => module.StageSheet));
const JobSheet = dynamic(() => import("@/components/schedule/JobSheet").then((module) => module.JobSheet));
const PaymentSheet = dynamic(() => import("@/components/documents/PaymentSheet").then((module) => module.PaymentSheet));
const ExpenseSheet = dynamic(() => import("@/components/expenses/ExpenseSheet").then((module) => module.ExpenseSheet));

interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}

interface Dictation {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onresult: ((event: { results: ArrayLike<RecognitionResult> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type DictationOptions = { langs: string[]; processLocally: true };
type DictationConstructor = (new () => Dictation) & {
  available?: (options: DictationOptions) => Promise<"available" | "unavailable" | "downloading" | "downloadable">;
  install?: (options: DictationOptions) => Promise<boolean>;
};

type DictationWindow = Window & {
  SpeechRecognition?: DictationConstructor;
  webkitSpeechRecognition?: DictationConstructor;
};

const CHOICE = "flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3 py-2 text-left text-sm font-bold text-ink transition hover:border-accent/60 focus-visible:outline-2 focus-visible:outline-accent";
const ICON_BUTTON = "flex size-11 shrink-0 items-center justify-center rounded-xl border border-line text-lg text-ink transition hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50";
const PANELS = ["Chat", "Settings", "History"] as const;
const CHOICE_POSITION = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"];
const EMPTY_ASSETS: string[] = [];

function AssistantMark({ small = false }: { small?: boolean }) {
  return (
    <span
      aria-hidden
      className={`relative grid shrink-0 place-items-center overflow-hidden rounded-2xl border border-cyan-200/30 bg-[conic-gradient(from_220deg,#0369a1,#4f46e5,#22d3ee,#0284c7,#0369a1)] text-white shadow-[0_0_28px_#22d3ee3d] ${small ? "size-9" : "size-13 sm:size-15"}`}
    >
      <span className="absolute inset-1 rounded-xl border border-white/20" />
      <span className="text-2xl leading-none">✦</span>
    </span>
  );
}

function MicIcon() {
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11v.5a6.5 6.5 0 0 0 13 0V11M12 18v3m-3 0h6" />
    </svg>
  );
}

export function CrmAssistant() {
  const router = useRouter();
  const personalization = useAssistantProfile();
  const assistant = useCrmAssistant(personalization.profile);
  const dialog = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const receiptInput = useRef<HTMLInputElement>(null);
  const createRef = useRef<HTMLButtonElement>(null);
  const recognition = useRef<Dictation | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const working = useRef(false);
  const endOfThread = useRef<HTMLDivElement>(null);
  const [input, setInput] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [receiptReview, setReceiptReview] = useState<Extract<AssistantOverlay, { kind: "new_expense" }> | null>(null);
  const [scanning, setScanning] = useState(false);
  const [history, setHistory] = useState<Array<{ request: string; answer: AssistantReply }>>([]);
  const [busy, setBusy] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [preparingVoice, setPreparingVoice] = useState(false);
  const [voiceChat, setVoiceChat] = useState(false);
  const [panel, setPanel] = useState<(typeof PANELS)[number]>("Chat");
  const [voiceStatus, setVoiceStatus] = useState("");
  const [change, setChange] = useState<AssistantChange | null>(null);
  const [review, setReview] = useState<AssistantDecision | null>(null);
  const [overlay, setOverlay] = useState<AssistantOverlay | null>(null);
  const [actionError, setActionError] = useState("");

  useEffect(() => () => {
    activeRequest.current?.abort();
    recognition.current?.abort();
    window.speechSynthesis?.cancel();
  }, []);

  useEffect(() => {
    if (dialog.current?.open && history.length) endOfThread.current?.scrollIntoView({ block: "end" });
  }, [history.length, change, busy]);

  function stopVoice() {
    recognition.current?.abort();
    recognition.current = null;
    setDictating(false);
  }

  function open() {
    dialog.current?.showModal();
    setPanel("Chat");
    if (window.matchMedia("(pointer: fine)").matches) inputRef.current?.focus();
  }

  function afterClose() {
    activeRequest.current?.abort();
    stopVoice();
    window.speechSynthesis?.cancel();
    setVoiceChat(false);
    setChange(null);
    setReview(null);
    setActionError("");
    setVoiceStatus("");
    setImage(null);
    setReceiptReview(null);
    createRef.current?.focus();
  }

  async function toggleVoice(conversation = voiceChat) {
    if (recognition.current) {
      recognition.current.stop();
      return;
    }
    const speechWindow = window as DictationWindow;
    const Speech = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Speech || !Speech.available || !("processLocally" in Speech.prototype)) {
      setVoiceStatus("On-device voice isn’t available here. You can use your device keyboard’s dictation or type a command.");
      inputRef.current?.focus();
      return;
    }
    const speech = new Speech();
    speech.lang = "en-US";
    speech.processLocally = true;
    speech.continuous = false;
    speech.interimResults = true;
    const prefix = conversation ? "" : input.trim();
    let finalSpeech = "";
    speech.onresult = (event) => {
      if (recognition.current !== speech) return;
      const parts = Array.from(event.results);
      const transcript = parts.map((part) => part[0].transcript.trim()).join(" ");
      finalSpeech = parts.filter((part) => part.isFinal).map((part) => part[0].transcript.trim()).join(" ").slice(0, 1600);
      setInput([prefix, transcript].filter(Boolean).join(" ").slice(0, 1600));
    };
    speech.onend = () => {
      if (recognition.current !== speech) return;
      recognition.current = null;
      setDictating(false);
      if (conversation && finalSpeech && dialog.current?.open) {
        void ask(finalSpeech, true);
      } else {
        setVoiceStatus("Review your words before sending.");
        inputRef.current?.focus();
      }
    };
    speech.onerror = (event) => {
      if (recognition.current !== speech) return;
      setDictating(false);
      recognition.current = null;
      setVoiceStatus(event.error === "not-allowed"
        ? "Microphone access is off. Enable it for this site or use keyboard dictation."
        : "Voice input stopped. Try again or use keyboard dictation.");
    };
    setPreparingVoice(true);
    const options: DictationOptions = { langs: [speech.lang], processLocally: true };
    try {
      const availability = await Speech.available(options);
      if (!dialog.current?.open) return;
      if (availability !== "available") {
        if (!Speech.install || availability === "unavailable") {
          setVoiceStatus("On-device voice isn’t available here. Use your device keyboard’s dictation or type a command.");
          inputRef.current?.focus();
          return;
        }
        setVoiceStatus("Preparing the on-device English language pack…");
        const ready = await Speech.install(options);
        if (dialog.current?.open) setVoiceStatus(ready ? "On-device voice is ready. Tap the microphone to start." : "Couldn’t prepare on-device voice. Try keyboard dictation.");
        return;
      }
      recognition.current = speech;
      window.speechSynthesis?.cancel();
      speech.start();
      setDictating(true);
      setVoiceStatus(conversation ? "Listening. Your question will send when you finish speaking." : "Listening. Review your words before sending.");
    } catch {
      recognition.current = null;
      setVoiceStatus("This browser couldn’t start the microphone. Try keyboard dictation.");
    } finally {
      setPreparingVoice(false);
    }
  }

  function speak(text: string) {
    const synth = window.speechSynthesis;
    const voice = synth?.getVoices().find((candidate) => candidate.localService && /^en(?:-|$)/i.test(candidate.lang));
    if (!voice) {
      setVoiceStatus("A local speaking voice isn’t available on this device. Replies will appear here in text.");
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    synth.cancel();
    synth.speak(utterance);
  }

  async function ask(phrase: string, speakReply = voiceChat || personalization.profile.spokenReplies) {
    const request = phrase.trim() || (image ? "Scan receipt" : "");
    if (!request || working.current || recognition.current) return;
    const choiceMatch = /^(?:choose|select|open) (?:the |option )?(first|second|third|fourth|fifth|sixth|seventh|eighth|[1-8])(?: option)?$/.exec(normalizeShortcut(request));
    if (choiceMatch) {
      const selected = Number(choiceMatch[1]) - 1;
      const position = Number.isNaN(selected) ? CHOICE_POSITION.indexOf(choiceMatch[1]) : selected;
      const choice = history.at(-1)?.answer.choices?.[position];
      if (choice) {
        setInput("");
        takeChoice(choice);
        return;
      }
    }
    if (/^(?:decision|approval) history$/.test(normalizeShortcut(request))) {
      setInput("");
      setPanel("History");
      void personalization.load(true);
      return;
    }
    working.current = true;
    const controller = new AbortController();
    activeRequest.current = controller;
    setBusy(true);
    setInput("");
    setChange(null);
    setReview(null);
    setActionError("");
    setVoiceStatus("");
    try {
      let answer: AssistantReply;
      if (image && parseAssistantCommand(request)?.kind === "receipt") {
        setScanning(true);
        const { scanReceiptOnDevice } = await import("@/lib/scanReceiptOnDevice");
        const suggestions = await scanReceiptOnDevice(image, controller.signal).catch(() => ({}));
        if (controller.signal.aborted) return;
        const hasDetails = Object.values(suggestions).some(Boolean);
        setReceiptReview({ kind: "new_expense", receipt: { file: image, suggestions } });
        setImage(null);
        answer = { text: hasDetails
          ? "I read some details from the receipt. Check them and choose a category before saving."
          : "The photo is ready to attach. Enter the expense details in the review form." };
      } else {
        answer = await assistant.reply(request, controller.signal, history.at(-1)?.answer);
      }
      if (!controller.signal.aborted) {
        setHistory((previous) => [...previous.slice(-14), { request, answer }]);
        if (speakReply) {
          const choices = answer.choices?.slice(0, 3).map((choice, index) => `${CHOICE_POSITION[index]}: ${choice.label}`).join(". ");
          speak(`${answer.text}${choices ? ` ${choices}. Say choose first, second, or third.` : ""}`);
        }
      }
    } catch {
      if (!controller.signal.aborted) setActionError("That request couldn’t be completed. Try another command.");
    } finally {
      activeRequest.current = null;
      working.current = false;
      setBusy(false);
      setScanning(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ask(input);
  }

  function openOverlay(next: AssistantOverlay) {
    setOverlay(next);
    dialog.current?.close();
  }

  function takeChoice(choice: AssistantChoice) {
    if (choice.change) void prepare(choice.change);
    else if (choice.estimateDraft) {
      dialog.current?.close();
      router.push(assistant.draftHref("estimate", choice.estimateDraft.customerId, choice.estimateDraft.details));
    }
    else if (choice.campaignMessage !== undefined) {
      dialog.current?.close();
      router.push(assistant.campaignHref(choice.campaignMessage));
    }
    else if (choice.clientFacts) {
      const answer = assistant.answerClientFacts(choice.clientFacts);
      setHistory((previous) => [...previous.slice(-14), { request: "", answer }]);
      if (voiceChat || personalization.profile.spokenReplies) speak(answer.text);
    }
    else if (choice.attachReceipt) receiptInput.current?.click();
    else if (choice.overlay) openOverlay(choice.overlay);
    else if (choice.href) {
      dialog.current?.close();
      router.push(choice.href);
    }
  }

  async function prepare(next: AssistantChange) {
    if (working.current) return;
    if (!personalization.profile.actions[next.kind]) {
      setActionError("Your saved assistant rules block this action.");
      return;
    }
    working.current = true;
    setBusy(true);
    setActionError("");
    try {
      const proposal = isDemoMode ? {
        id: crypto.randomUUID(), title: "Reviewed CRM change", detail: assistant.describeChange(next).text,
        actor: "Demo user", status: "pending" as const, createdAt: new Date().toISOString(),
        ruleRevision: personalization.profile.revision, decidedAt: null, outcome: null, href: null,
      } : await personalization.propose(next);
      if (isDemoMode) personalization.remember(proposal);
      if (dialog.current?.open) {
        setReview(proposal);
        setChange(next);
        if (voiceChat || personalization.profile.spokenReplies) speak("The proposed change is ready. Review it on screen to confirm or decline.");
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Couldn’t prepare that change.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function confirm(approve: boolean) {
    if (!change || working.current) return;
    working.current = true;
    setBusy(true);
    setActionError("");
    try {
      let answer: AssistantReply;
      if (isDemoMode) {
        answer = approve ? await assistant.applyDemoChange(change) : { text: "Change declined." };
        if (review) personalization.remember({ ...review, outcome: answer.text, status: approve ? "applied" : "declined", decidedAt: new Date().toISOString() });
      } else {
        if (!review) throw new Error("Review a new proposal before saving.");
        const entry = await personalization.decide(review.id, approve);
        answer = { text: entry.outcome ?? "Decision recorded.", choices: entry.href ? [{ label: "Open record", href: entry.href }] : undefined };
      }
      setHistory((previous) => [...previous.slice(-14), { request: "", answer }]);
      setChange(null);
      setReview(null);
      if (voiceChat || personalization.profile.spokenReplies) speak(answer.text);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Couldn’t save that change.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function renderChoice(choice: AssistantChoice, index: number) {
    const content = (
      <>
        <span className="min-w-0 break-words">
          {choice.label}
          {choice.detail && <span className="mt-0.5 block text-xs font-medium text-muted">{choice.detail}</span>}
        </span>
        <span aria-hidden className="shrink-0 text-accent">↗</span>
      </>
    );
    if (choice.href) {
      return <Link key={index} prefetch={false} className={CHOICE} href={choice.href} onClick={() => dialog.current?.close()}>{content}</Link>;
    }
    return (
      <button key={index} type="button" className={CHOICE} disabled={busy} onClick={() => takeChoice(choice)}>{content}</button>
    );
  }

  const overlayCustomer = overlay && "customerId" in overlay && overlay.customerId
    ? assistant.customersById.get(overlay.customerId)
    : undefined;
  const overlayJob = overlay?.kind === "job" && overlay.jobId ? assistant.jobsById.get(overlay.jobId) : undefined;
  const overlayInvoice = overlay?.kind === "payment" ? assistant.documentsById.get(overlay.documentId) : undefined;
  const dismissOverlay = () => setOverlay(null);
  const name = personalization.profile.name;
  const reviewText = review && !isDemoMode
    ? `${review.title}\n\n${review.detail}${review.dueAt ? `\nDue ${new Date(review.dueAt).toLocaleDateString()}` : ""}`
    : change ? assistant.describeChange(change).text : "";

  return (
    <>
      <button
        ref={createRef}
        type="button"
        aria-haspopup="dialog"
        onClick={open}
        className="group relative isolate flex w-full min-w-0 items-center gap-3 overflow-hidden rounded-3xl border border-cyan-400/30 bg-[#0b172a] p-3.5 text-left text-white shadow-lg transition hover:border-cyan-300/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:gap-4 sm:px-5 desktop-wide:col-span-3 desktop-wide:row-start-1"
      >
        <span aria-hidden className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top_right,#4f46e54d,transparent_65%),radial-gradient(ellipse_at_left,#0e74904d,transparent_60%)]" />
        <AssistantMark />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-bold uppercase tracking-[.16em] text-cyan-200">{name}</span>
          <span className="mt-0.5 block text-lg leading-tight font-bold tracking-tight sm:text-xl">What are we working on?</span>
          <span className="mt-1 block text-xs font-medium text-slate-300 sm:text-sm">Find a client, check jobs, or start a follow-up.</span>
        </span>
        <span className="flex shrink-0 items-center gap-2 rounded-xl border border-white/15 bg-white/10 px-3 py-2.5 text-sm font-bold text-white transition group-hover:bg-white/15">
          <MicIcon /><span className="hidden sm:inline">Ask</span>
        </span>
      </button>

      <dialog
        ref={dialog}
        aria-labelledby="crm-assistant-title"
        onClose={afterClose}
        className="fixed inset-x-0 top-auto bottom-0 mx-auto h-[min(86dvh,48rem)] max-h-[86dvh] w-full max-w-none overflow-hidden rounded-t-3xl border border-line bg-surface text-ink shadow-2xl backdrop:bg-black/60 open:flex open:flex-col sm:inset-x-auto sm:top-4 sm:right-4 sm:bottom-4 sm:m-0 sm:h-auto sm:max-h-none sm:w-[min(31rem,calc(100vw-2rem))] sm:rounded-3xl"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-white/10 bg-[#0b172a] px-4 py-3 text-white">
          <AssistantMark small />
          <div className="min-w-0 flex-1">
            <h2 id="crm-assistant-title" className="truncate text-lg font-bold leading-tight">{name}</h2>
            <p className="text-xs text-slate-300">Voice and text</p>
          </div>
          <button className="grid size-11 place-items-center rounded-xl text-2xl hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-200" type="button" aria-label="Close assistant" onClick={() => dialog.current?.close()}>×</button>
        </header>

        <nav aria-label="Assistant views" className="flex shrink-0 items-center gap-1 border-b border-line bg-surface p-2">
          {PANELS.map((view) => <button type="button" key={view} aria-pressed={panel === view} className={`min-h-10 rounded-xl px-3 text-sm font-bold ${panel === view ? "bg-surface-2 text-ink" : "text-muted hover:bg-surface-2"}`} onClick={() => {
            stopVoice();
            setPanel(view);
            if (view === "History") void personalization.load(true);
          }}>{view}</button>)}
          <button type="button" aria-pressed={voiceChat} disabled={busy || preparingVoice} className={`ml-auto min-h-10 rounded-xl border px-2 text-xs font-bold ${voiceChat ? "border-accent text-accent" : "border-line text-ink"}`} onClick={() => {
            setPanel("Chat");
            setVoiceChat(!voiceChat);
            if (voiceChat) { stopVoice(); window.speechSynthesis?.cancel(); }
            else void toggleVoice(true);
          }}>{voiceChat ? "End voice chat" : "Voice chat"}</button>
        </nav>

        {panel !== "Chat" && <div className="min-h-0 flex-1 overflow-y-auto bg-canvas p-4">
          {personalization.loading ? <p role="status" className="text-sm text-muted">Loading saved settings…</p> : personalization.error ? (
            <p role="alert" className="text-sm text-danger">{personalization.error}</p>
          ) : panel === "Settings" ? (
            <AssistantSettings key={personalization.profile.revision} preferences={personalization.profile} isOwner={assistant.isOwner} onSave={personalization.save} onClose={() => setPanel("Chat")} />
          ) : <AssistantHistory entries={personalization.history} />}
        </div>}

        {panel === "Chat" && <><div role="log" aria-label="Conversation" aria-live="polite" className="min-h-0 flex-1 overflow-y-auto bg-canvas px-4 py-4">
          {history.length === 0 ? (
            <div className="rounded-2xl border border-line bg-surface p-4">
              <p className="font-bold text-ink">What would you like to do?</p>
              <p className="mt-1 text-sm text-muted">Ask a question about your CRM in your own words.</p>
            </div>
          ) : null}
          {history.map((turn, index) => (
            <div key={index} className="mb-4 space-y-2">
              {turn.request && <p className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-[#143153] px-3 py-2 text-sm text-white">{turn.request}</p>}
              <div className="space-y-2 rounded-2xl rounded-tl-sm border border-line bg-surface-2 p-3">
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink">{turn.answer.text}</p>
                {turn.answer.choices?.map(renderChoice)}
              </div>
            </div>
          ))}
          {busy && <p role="status" className="text-sm font-semibold text-muted">{scanning ? "Reading receipt on this device…" : "Working…"}</p>}
          {actionError && <p role="alert" className="rounded-xl border border-danger/50 bg-surface p-3 text-sm text-ink">{actionError}</p>}
          <div ref={endOfThread} />
        </div>

        {change && (
          <div className="max-h-[36%] shrink-0 overflow-y-auto border-t border-accent/40 bg-surface-2 px-4 py-3">
            <p className="whitespace-pre-wrap break-words text-sm font-semibold text-ink">{reviewText}</p>
            <div className="mt-2 flex justify-end gap-2">
              <button type="button" disabled={busy} onClick={() => void confirm(false)} className="min-h-10 rounded-xl px-3 text-sm font-bold text-muted hover:bg-surface">Decline</button>
              <button type="button" disabled={busy} onClick={() => void confirm(true)} className="min-h-10 rounded-xl bg-cyan-300 px-3 text-sm font-bold text-slate-950 hover:bg-cyan-200 disabled:opacity-50">Confirm</button>
            </div>
          </div>
        )}

        <form onSubmit={submit} className="shrink-0 border-t border-line bg-surface px-3 pt-3 pb-[max(.75rem,env(safe-area-inset-bottom))]">
          {receiptReview && <div className="mb-2 flex gap-2">
            <button type="button" disabled={busy} className={CHOICE} onClick={() => openOverlay(receiptReview)}>Review expense</button>
            <button type="button" disabled={busy} className="shrink-0 px-2 text-sm font-bold text-muted" onClick={() => setReceiptReview(null)}>Discard</button>
          </div>}
          {image && <div className="mb-2 flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate font-semibold">{image.name}</span>
            <button type="button" disabled={busy} className="min-h-8 font-bold text-muted" onClick={() => setImage(null)}>Remove photo</button>
          </div>}
          <input ref={receiptInput} type="file" accept={RECEIPT_IMAGE_TYPES.join(",")} hidden onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            const problem = receiptImageProblem(file);
            if (problem) { setActionError(problem); return; }
            setActionError("");
            setImage(file);
            setReceiptReview(null);
          }} />
          <div className="flex items-end gap-2">
            <button type="button" className={ICON_BUTTON} aria-label="Attach image" title="Attach a receipt photo" disabled={busy || dictating} onClick={() => receiptInput.current?.click()}>
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="m20 11-8.5 8.5a4 4 0 0 1-5.7-5.7l9-9a2.5 2.5 0 0 1 3.5 3.5l-8.8 8.8a1 1 0 0 1-1.4-1.4l8-8" />
              </svg>
            </button>
            <button type="button" className={`${ICON_BUTTON} ${dictating ? "border-accent bg-accent/15" : ""}`} aria-label={dictating ? "Stop dictation" : "Dictate"} aria-pressed={dictating} disabled={busy || preparingVoice} onClick={() => void toggleVoice()}>
              <MicIcon />
            </button>
            <textarea
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void ask(input);
                }
              }}
              rows={2}
              maxLength={1600}
              aria-label="Ask the CRM assistant"
              placeholder={image ? "Scan receipt or ask a question…" : "Ask or dictate a question…"}
              className="min-h-11 min-w-0 flex-1 resize-none rounded-xl border border-line bg-surface-2 px-3 py-2 text-base text-ink placeholder:text-muted focus:border-accent focus:outline-none"
            />
            <button type="submit" disabled={busy || (!input.trim() && !image) || dictating} className="min-h-11 shrink-0 rounded-xl bg-cyan-300 px-3 text-sm font-bold text-slate-950 transition hover:bg-cyan-200 disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">{image && !input.trim() ? "Scan" : "Send"}</button>
          </div>
          {voiceStatus ? <p role="status" className="mt-2 text-xs text-muted">{voiceStatus}</p> : null}
        </form></>}
      </dialog>

      {overlay?.kind === "new_client" && <NewCustomerSheet open initialContact={overlay.contact} onClose={dismissOverlay}
        onCreated={overlay.draft ? (id) => {
          const draft = overlay.draft!;
          router.push(assistant.draftHref(draft.documentKind, id, draft.details));
        } : undefined} />}
      {overlay?.kind === "new_expense" && <ExpenseSheet open expense={null} initialReceipt={overlay.receipt} assets={EMPTY_ASSETS} onClose={dismissOverlay} />}
      {overlay?.kind === "job" && (!overlay.jobId || overlayJob) && <JobSheet open job={overlayJob ?? null} customerId={overlay.customerId} sendCustomerNoticeOnSave={false} onClose={dismissOverlay} />}
      {overlay?.kind === "payment" && overlayInvoice && <PaymentSheet open document={overlayInvoice} onClose={dismissOverlay} />}
      {overlay?.kind === "text" && overlayCustomer && <SendTextSheet open customer={overlayCustomer} initialBody={overlay.body} reviewJobId={overlay.reviewJobId} onClose={dismissOverlay} />}
      {overlay?.kind === "edit_client" && overlayCustomer && <EditCustomerSheet open customer={overlayCustomer} onClose={dismissOverlay} />}
      {overlay?.kind === "lead_stage" && overlayCustomer && <StageSheet customer={overlayCustomer} onClose={dismissOverlay} />}
    </>
  );
}
