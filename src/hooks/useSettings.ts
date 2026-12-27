"use client";

import { updateSettings, usePreferences } from "./preferences";

export function useSettings() {
  const { settings } = usePreferences();
  return { settings, updateSettings };
}
