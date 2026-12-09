"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_ASSISTANT_PROFILE,
  validateAssistantPreferences,
  type AssistantChange,
  type AssistantDecision,
  type AssistantPreferences,
  type AssistantProfile,
} from "@/lib/assistantProfile";
import { apiUrl } from "@/lib/apiBase";
import { isDemoMode } from "@/lib/demo/enabled";
import { getFirebaseAuth } from "@/lib/firebase";

const PROFILE_URL = "/api/assistant/profile";
const DEMO_KEY = "gb:demo-assistant-profile";
interface Snapshot { profile: AssistantProfile; history: AssistantDecision[] }

async function request<T>(payload?: unknown, includeHistory = false): Promise<T> {
  const user = getFirebaseAuth().currentUser;
  if (!user) throw new Error("Sign in to save assistant settings.");
  const response = await fetch(apiUrl(includeHistory ? `${PROFILE_URL}?history=1` : PROFILE_URL), {
    method: payload === undefined ? "GET" : "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: {
      Authorization: `Bearer ${await user.getIdToken()}`,
      "Content-Type": "application/json",
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "The assistant settings are unavailable.");
  return body as T;
}

export function useAssistantProfile() {
  const [profile, setProfile] = useState<AssistantProfile>(DEFAULT_ASSISTANT_PROFILE);
  const [history, setHistory] = useState<AssistantDecision[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);

  const load = useCallback(async (includeHistory = false) => {
    const version = ++sequence.current;
    setLoading(true);
    setError("");
    try {
      let data: Snapshot;
      if (isDemoMode) {
        const saved = window.sessionStorage.getItem(DEMO_KEY);
        data = saved ? JSON.parse(saved) as Snapshot : { profile: DEFAULT_ASSISTANT_PROFILE, history: [] };
      } else {
        data = await request<Snapshot>(undefined, includeHistory);
      }
      if (version !== sequence.current) return;
      setProfile(data.profile);
      if (includeHistory) setHistory(data.history);
    } catch (error) {
      if (version === sequence.current) setError(error instanceof Error ? error.message : "Assistant settings are unavailable.");
    } finally {
      if (version === sequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  function remember(decision: AssistantDecision) {
    ++sequence.current;
    setLoading(false);
    setHistory((previous) => {
      const next = [decision, ...previous.filter((entry) => entry.id !== decision.id)].slice(0, 40);
      return next;
    });
    if (isDemoMode) {
      const stored = window.sessionStorage.getItem(DEMO_KEY);
      const saved = stored ? JSON.parse(stored) as Snapshot : { profile, history: [] };
      saved.history = [decision, ...saved.history.filter((entry) => entry.id !== decision.id)].slice(0, 40);
      window.sessionStorage.setItem(DEMO_KEY, JSON.stringify(saved));
    }
  }

  async function save(next: AssistantPreferences) {
    const validated = validateAssistantPreferences(next);
    if (!validated) throw new Error("Enter a name and use a unique phrase for each shortcut.");
    if (isDemoMode) {
      const saved = { ...validated, revision: profile.revision + 1 };
      const now = new Date().toISOString();
      const entry: AssistantDecision = {
        id: crypto.randomUUID(), title: "Updated assistant settings", detail: "Preferences saved",
        actor: "Demo user", status: "applied", ruleRevision: saved.revision, createdAt: now,
        decidedAt: now, outcome: "Settings saved.", href: null,
      };
      const nextHistory = [entry, ...history].slice(0, 40);
      window.sessionStorage.setItem(DEMO_KEY, JSON.stringify({ profile: saved, history: nextHistory }));
      setProfile(saved);
      setHistory(nextHistory);
      return;
    }
    const saved = await request<{ profile: AssistantProfile }>({ action: "save", profile: validated, revision: profile.revision });
    setProfile(saved.profile);
    await load(true);
  }

  async function propose(change: AssistantChange) {
    const result = await request<{ decision: AssistantDecision }>({ action: "propose", change });
    remember(result.decision);
    return result.decision;
  }

  async function decide(id: string, approve: boolean) {
    const result = await request<{ decision: AssistantDecision }>({ action: "decide", id, approve });
    remember(result.decision);
    return result.decision;
  }

  return { profile, history, loading, error, load, save, propose, decide, remember };
}
