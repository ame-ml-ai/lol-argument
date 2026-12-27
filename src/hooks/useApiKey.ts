"use client";

import { usePreferences, setApiKey } from "./preferences";

export function useApiKey() {
  const { apiKey } = usePreferences();
  return { apiKey, setApiKey, clearApiKey: () => setApiKey(""), hasKey: !!apiKey };
}
