"use client";

import { useSyncExternalStore } from "react";
import { z } from "zod";
import { defaultModels } from "@/lib/llm/defaults";
import { provider, settingsSchema } from "@/lib/validation/requests";
import type { ProviderConfig } from "@/types";

const SETTINGS = "lol-argument-settings";
const KEY = "lol-argument-api-key";
const initialProvider =
  provider.safeParse(process.env.NEXT_PUBLIC_LLM_PROVIDER).data ?? "anthropic";
const defaults: ProviderConfig = {
  provider: initialProvider,
  model: process.env.NEXT_PUBLIC_LLM_MODEL || defaultModels[initialProvider],
  baseURL:
    initialProvider === "custom" ? process.env.NEXT_PUBLIC_CUSTOM_BASE_URL || undefined : undefined,
};
const initial = { settings: defaults, apiKey: "" };
let snapshot = initial;
const listeners = new Set<() => void>();

function publish(next: typeof initial) {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

function readStoredSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS);
    if (raw) return settingsSchema.parse(JSON.parse(raw));
  } catch {
    // Discard malformed or inaccessible settings.
  }
  return defaults;
}

const credential = z.strictObject({
  provider,
  baseURL: z.string().max(2048).optional(),
  apiKey: z.string().regex(/^[!-~]{1,2048}$/),
});

function reload() {
  const settings = readStoredSettings();
  let apiKey = "";
  try {
    localStorage.removeItem(KEY); // Remove credentials saved by older versions.
  } catch {
    /* storage unavailable */
  }
  try {
    const saved = credential.safeParse(JSON.parse(sessionStorage.getItem(KEY) ?? "null")).data;
    if (saved && saved.provider === settings.provider && saved.baseURL === settings.baseURL) {
      apiKey = saved.apiKey;
    }
  } catch {
    /* storage unavailable */
  }
  publish({ settings, apiKey });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("storage", reload);
    reload();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", reload);
  };
}

export const getPreferences = () => snapshot;
export function usePreferences() {
  return useSyncExternalStore(subscribe, getPreferences, () => initial);
}

export function setApiKey(value: string) {
  const { settings } = snapshot;
  const { provider, baseURL } = settings;
  const saved = credential.safeParse({ provider, baseURL, apiKey: value.trim() }).data;
  try {
    if (saved) sessionStorage.setItem(KEY, JSON.stringify(saved));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* retain in memory */
  }
  publish({ settings, apiKey: saved?.apiKey ?? "" });
}

export function updateSettings(update: Partial<ProviderConfig>) {
  const previous = snapshot.settings;
  const changed = update.provider && update.provider !== previous.provider;
  const settings =
    changed && update.provider
      ? { provider: update.provider, model: defaultModels[update.provider], ...update }
      : { ...previous, ...update };
  if (changed || settings.baseURL !== previous.baseURL) setApiKey("");
  try {
    if (settingsSchema.safeParse(settings).success)
      localStorage.setItem(SETTINGS, JSON.stringify(settings));
    else localStorage.removeItem(SETTINGS);
  } catch {
    /* retain in memory */
  }
  publish({ settings, apiKey: snapshot.apiKey });
}
