"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { useSettings } from "./useSettings";

const configSchema = z.object({
  serverKeys: z.object({ anthropic: z.boolean(), openai: z.boolean(), custom: z.boolean() }),
  local: z.boolean().default(false),
});

export function useServerAvailability() {
  const { settings } = useSettings();
  const [config, setConfig] = useState<z.infer<typeof configSchema> | null>();
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/config", { signal: controller.signal })
      .then((response) => response.json())
      .then((data) => configSchema.safeParse(data).data ?? null)
      .catch(() => null) // A browser key still works if config is unavailable.
      .then((data) => {
        if (!controller.signal.aborted) setConfig(data);
      });
    return () => controller.abort();
  }, []);

  // Wait for the server before prompting for a browser key.
  if (config === undefined) return undefined;
  if (!settings.baseURL) return !!config?.serverKeys[settings.provider];
  const local = URL.parse(settings.baseURL);
  return !!(config?.local && local && ["localhost", "127.0.0.1", "[::1]"].includes(local.hostname));
}
