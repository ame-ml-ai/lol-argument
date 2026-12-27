"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { DebateError, TurnRequest } from "@/types";
import { parseEvent, type StreamEvent } from "@/lib/protocol";

interface StreamCallbacks {
  onStart?: (event: StreamEvent & { type: "agent_start" }) => void;
  onToken?: (content: string) => void;
  onDone?: (fullContent: string) => void;
  onError?: (code: string, message: string, retryable: boolean) => void;
  onAbort?: () => void;
}

const retryable = new Set(["rate_limited", "timeout", "provider_error"]);
const interrupted = { code: "provider_error", message: "连接中断，请重试。", retryable: true };

export function requestHeaders(apiKey?: string): Record<string, string> {
  return { "Content-Type": "application/json", ...(apiKey && { "X-API-Key": apiKey }) };
}

export async function responseError(response: Response): Promise<DebateError> {
  const event = parseEvent(await response.text());
  const retry = response.status === 429 || response.status >= 500;
  if (event?.type === "error")
    return { code: event.code, message: event.message, retryable: retry };
  return {
    code: "provider_error",
    message: `请求失败 (HTTP ${response.status})`,
    retryable: retry,
  };
}

function backoff(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, 2000);
    signal.addEventListener("abort", done, { once: true });
  });
}

async function readTurn(response: Response, signal: AbortSignal, callbacks: StreamCallbacks) {
  if (!response.ok) return responseError(response);
  if (!response.body) return interrupted;
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  let size = 0;
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = done ? "" : (lines.pop() ?? "");
      if (buffer.length > 128_000) return interrupted;
      for (const line of lines) {
        if (signal.aborted) return interrupted;
        if (!line.trim()) continue;
        const event = parseEvent(line);
        if (!event) return interrupted;
        switch (event.type) {
          case "agent_start":
            callbacks.onStart?.(event);
            break;
          case "token":
            size += event.content.length;
            if (size > 20_000) return interrupted;
            callbacks.onToken?.(event.content);
            break;
          case "agent_done":
            return event.fullContent;
          case "error":
            return {
              code: event.code,
              message: event.message,
              retryable: retryable.has(event.code),
            };
        }
      }
      if (done) break;
    }
    return interrupted;
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

export function useAgentStream() {
  const [isStreaming, setIsStreaming] = useState(false);
  const active = useRef<AbortController | null>(null);
  const abort = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setIsStreaming(false);
  }, []);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );

  const streamAgentTurn = useCallback(
    async (params: TurnRequest, apiKey: string | undefined, callbacks: StreamCallbacks) => {
      active.current?.abort();
      const controller = new AbortController();
      const { signal } = controller;
      active.current = controller;
      setIsStreaming(true);
      try {
        for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
          let result: string | DebateError;
          try {
            const response = await fetch("/api/debate/turn", {
              method: "POST",
              headers: requestHeaders(apiKey),
              body: JSON.stringify(params),
              signal,
            });
            signal.throwIfAborted();
            result = await readTurn(response, signal, callbacks);
          } catch {
            result = interrupted;
          }
          if (signal.aborted) break;
          if (typeof result === "string") {
            callbacks.onDone?.(result);
            return result;
          }
          if (attempt || !result.retryable) {
            callbacks.onError?.(result.code, result.message, result.retryable);
            return null;
          }
          await backoff(signal);
        }
        callbacks.onAbort?.();
        return null;
      } finally {
        if (active.current === controller) {
          active.current = null;
          setIsStreaming(false);
        }
      }
    },
    [],
  );
  return { streamAgentTurn, isStreaming, abort };
}
