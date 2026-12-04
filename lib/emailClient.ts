"use client";

import { apiUrl } from "@/lib/apiBase";
import { isDemoMode } from "@/lib/demo/enabled";
import { getFirebaseAuth } from "@/lib/firebase";

export type { EmailDraft } from "@/lib/commercialEmail";
export interface GmailConnection {
  configured: boolean;
  connected: boolean;
  email: string | null;
  expectedEmail: string;
  missing?: string[];
  error?: string;
}

/** Firebase proves ownership to the server; Gmail tokens never reach this client. */
export async function emailApi<T>(
  path: string,
  method = "GET",
  payload?: unknown,
): Promise<T> {
  if (isDemoMode)
    throw new Error(
      "This is a demo. No email was sent or Gmail account changed.",
    );
  const user = getFirebaseAuth().currentUser;
  if (!user) throw new Error("Sign in to manage commercial emails.");
  const response = await fetch(apiUrl(path), {
    method,
    credentials: "same-origin",
    headers: {
      Authorization: `Bearer ${await user.getIdToken()}`,
      "Content-Type": "application/json",
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(data.error || `Request failed (${response.status}).`);
  return data as T;
}
