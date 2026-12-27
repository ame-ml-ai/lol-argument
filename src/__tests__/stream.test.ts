// @vitest-environment node
import { getEventListeners } from "node:events";
import { it, expect, vi } from "vitest";
import { createStreamResponse } from "@/lib/llm/stream";
import { classifyError } from "@/lib/errors";
import { turn } from "./fixtures";

function context() {
  const controller = new AbortController();
  return {
    controller,
    signal: controller.signal,
    cancel: vi.fn(() => controller.abort()),
    finish: vi.fn(),
  };
}
const first = { type: "text-delta", text: "hello" };

it("cancels the upstream controller and releases capacity exactly once", async () => {
  const ctx = context();
  async function* parts() {
    yield first;
    await new Promise((resolve) => ctx.signal.addEventListener("abort", resolve));
    yield first;
  }
  const response = await createStreamResponse(turn, parts(), ctx);
  await response.body!.cancel();
  expect(ctx.signal.aborted).toBe(true);
  expect(ctx.cancel).toHaveBeenCalledOnce();
  expect(ctx.finish).toHaveBeenCalledOnce();
});

it("releases once when the request aborts during an upstream failure", async () => {
  const ctx = context();
  async function* parts() {
    yield first;
    ctx.controller.abort();
    throw new Error("upstream failed");
  }
  const response = await createStreamResponse(turn, parts(), ctx);
  expect(await response.text()).toContain('"code":"timeout"');
  expect(getEventListeners(ctx.signal, "abort")).toHaveLength(0);
  expect(ctx.cancel).toHaveBeenCalledOnce();
  expect(ctx.finish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "timeout" }));
});

it.each(["enqueue", "close"] as const)("cleans up once when controller.%s throws", async (method) => {
  const ctx = context();
  async function* parts() {
    yield first;
    yield { type: "finish" };
  }
  vi.spyOn(ReadableStreamDefaultController.prototype, method).mockImplementation(() => {
    throw Object.assign(new TypeError("Controller is closed"), { code: "ERR_INVALID_STATE" });
  });
  const response = await createStreamResponse(turn, parts(), ctx);
  await vi.waitFor(() => expect(ctx.finish).toHaveBeenCalledOnce());
  await response.body!.cancel();
  expect(ctx.cancel).toHaveBeenCalledOnce();
  expect(ctx.finish).toHaveBeenCalledOnce();
});

it.each([
  { type: "error", error: new Error("secret-token") },
  { type: "abort" },
  { type: "text-delta", text: "a".repeat(20001) },
  { type: "finish", finishReason: "error" },
])("terminates without committing a broken stream %#", async (part) => {
  async function* parts() {
    yield first;
    yield part;
  }
  const ctx = context();
  const response = await createStreamResponse(turn, parts(), ctx);
  const text = await response.text();
  expect(text).toContain('"type":"error"');
  expect(text).not.toMatch(/secret-token|agent_done/);
  expect(ctx.finish).toHaveBeenCalledOnce();
});

it("does not classify arbitrary substrings or expose raw exceptions", () => {
  const error = classifyError(new Error("generate token 401"));
  expect(error.code).toBe("provider_error");
  expect(error.message).not.toContain("401");
  expect(classifyError(new DOMException("stop", "AbortError")).status).toBe(504);
});
