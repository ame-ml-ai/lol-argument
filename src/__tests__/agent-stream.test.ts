import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAgentStream } from "@/hooks/useAgentStream";
import { serializeEvent } from "@/lib/protocol";
import { turn } from "./fixtures";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const done = serializeEvent({ type: "agent_done", fullContent: "你好" }).trim();

it("decodes split UTF-8 and the final line without a newline, and sends the key via header", async () => {
  const text =
    serializeEvent({ type: "agent_start", agentRole: "logician", phase: "build", round: 1 }) +
    serializeEvent({ type: "token", content: "你" }) +
    done;
  const bytes = new TextEncoder().encode(text);
  const fetch = vi.fn().mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      }),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(useAgentStream);
  const callbacks = { onStart: vi.fn(), onDone: vi.fn(), onToken: vi.fn() };
  await act(async () => {
    expect(await result.current.streamAgentTurn(turn, "key", callbacks)).toBe("你好");
  });
  expect(callbacks.onStart).toHaveBeenCalledOnce();
  expect(callbacks.onToken).toHaveBeenCalledWith("你");
  expect(callbacks.onDone).toHaveBeenCalledWith("你好");
  expect(fetch.mock.calls[0][1].headers["X-API-Key"]).toBe("key");
  expect(result.current.isStreaming).toBe(false);
});

it("retries premature EOF once, then reports failure instead of hanging", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn()
    .mockImplementation(async () => new Response('{"type":"token","content":"a"}'));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(useAgentStream);
  const onError = vi.fn();
  await act(async () => {
    const pending = result.current.streamAgentTurn(turn, undefined, { onError });
    await vi.advanceTimersByTimeAsync(2001);
    expect(await pending).toBeNull();
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(onError).toHaveBeenCalledWith("provider_error", expect.any(String), true);
});

it("cancels retry backoff when a new turn takes over", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce(new Response(done));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(useAgentStream);
  const onAbort = vi.fn();
  await act(async () => {
    const pending = result.current.streamAgentTurn(turn, undefined, { onAbort });
    await vi.advanceTimersByTimeAsync(100);
    expect(await result.current.streamAgentTurn(turn, undefined, {})).toBe("你好");
    await pending;
    await vi.advanceTimersByTimeAsync(3000);
  });
  expect(onAbort).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
});

it("processes tail error events consistently and cancels a pending read on abort", async () => {
  const cancel = vi.fn();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        serializeEvent({
          type: "error",
          code: "invalid_api_key",
          message: "bad",
        }).trim(),
      ),
    )
    .mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(useAgentStream);
  const onError = vi.fn();
  await act(async () => {
    await result.current.streamAgentTurn(turn, undefined, { onError });
    const pending = result.current.streamAgentTurn(turn, undefined, {});
    await Promise.resolve();
    result.current.abort();
    await pending;
  });
  expect(onError).toHaveBeenCalledWith("invalid_api_key", "bad", false);
  expect(cancel).toHaveBeenCalledOnce();
});
