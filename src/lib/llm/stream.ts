import { streamText, type LanguageModel } from "ai";
import type { TurnRequest } from "@/types";
import { serializeEvent, type StreamEvent } from "../protocol";
import { classifyError, RequestError } from "../errors";

export function callAgentStreaming(
  model: LanguageModel,
  system: string,
  prompt: string,
  abortSignal: AbortSignal,
) {
  return streamText({
    model,
    system,
    prompt,
    maxOutputTokens: 2048,
    abortSignal,
    maxRetries: 0,
    timeout: { totalMs: 55_000, chunkMs: 20_000 },
    // Handle error parts ourselves. The SDK default logs raw provider errors.
    onError: () => {},
  }).fullStream;
}

type Part = { type: string; text?: string; error?: unknown; finishReason?: string };

async function* textChunks(parts: AsyncIterable<Part>, signal: AbortSignal) {
  let complete = false;
  for await (const part of parts) {
    signal.throwIfAborted();
    if (part.type === "error") throw part.error;
    if (part.type === "abort") throw new RequestError("timeout");
    if (part.type === "text-delta" && part.text) yield part.text;
    if (part.type === "finish")
      complete = !["error", "content-filter"].includes(part.finishReason ?? "");
  }
  signal.throwIfAborted();
  if (!complete) throw new RequestError("provider_error");
}

export async function createStreamResponse(
  { agentRole, round, phase }: TurnRequest,
  parts: AsyncIterable<Part>,
  {
    signal,
    cancel,
    finish,
  }: {
    signal: AbortSignal;
    cancel: () => void;
    finish: (error?: RequestError) => void;
  },
) {
  const chunks = textChunks(parts, signal);
  // Wait for upstream acceptance before committing HTTP 200.
  const first = await chunks.next();
  if (first.done || first.value.length > 20_000) throw new RequestError("model_error");

  const encoder = new TextEncoder();
  const encode = (event: StreamEvent) => encoder.encode(serializeEvent(event));
  let closed = false;
  let fullContent = first.value;
  let aborted: () => void;
  const close = (
    controller: ReadableStreamDefaultController<Uint8Array> | null,
    error?: RequestError,
  ) => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", aborted);
    try {
      controller?.enqueue(encode(error ? error.event() : { type: "agent_done", fullContent }));
      controller?.close();
    } catch {
      // The consumer may already have closed or errored the stream.
      error ??= new RequestError("timeout");
    } finally {
      if (error) cancel();
      finish(error);
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      aborted = () => close(controller, new RequestError("timeout"));
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) return aborted();
      try {
        controller.enqueue(encode({ type: "agent_start", agentRole, round, phase }));
        controller.enqueue(encode({ type: "token", content: first.value }));
        for await (const content of chunks) {
          if (closed) return;
          fullContent += content;
          if (fullContent.length > 20_000) throw new RequestError("model_error");
          controller.enqueue(encode({ type: "token", content }));
        }
        close(controller, fullContent.trim() ? undefined : new RequestError("model_error"));
      } catch (error) {
        close(controller, classifyError(error));
      }
    },
    cancel() {
      close(null, new RequestError("timeout"));
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}
