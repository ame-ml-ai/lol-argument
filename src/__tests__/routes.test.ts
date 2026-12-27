// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { POST as postTurn } from "@/app/api/debate/turn/route";
import { POST as postReport } from "@/app/api/report/route";
import { parseEvent } from "@/lib/protocol";
import { message, report, turn } from "./fixtures";
import { limiter } from "@/lib/security/rate-limit";
import { RequestError } from "@/lib/errors";

const mockFetch = vi.fn();
const body = { opinion: "opinion", transcript: [message] };
beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.stubGlobal("fetch", mockFetch.mockReset());
  vi.stubEnv("LLM_PROVIDER", "openai");
  vi.stubEnv("OPENAI_API_KEY", "secret-value");
});

function request(input: unknown, headers = {}, signal?: AbortSignal) {
  return new Request("https://example.org/api", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(input),
    signal,
  });
}

function completion(text: string) {
  return Response.json({
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
  });
}

const chunk = (text: string, finish: string | null = null) =>
  "data: " +
  JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: finish }] }) +
  "\n\n";

it.each([postTurn, postReport])(
  "rejects malformed or cross-site requests before the SDK",
  async (post) => {
    expect((await post(request({}, { origin: "https://other.org" }))).status).toBe(403);
    expect((await post(request({}, { "content-type": "text/plain" }))).status).toBe(415);
    expect((await post(request({}, { "content-length": "1048577" }))).status).toBe(413);
    expect((await post(request({}))).status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  },
);

it("returns Retry-After on local capacity errors", async () => {
  vi.spyOn(limiter, "acquire").mockImplementationOnce(() => {
    throw new RequestError("rate_limited", 4);
  });
  const response = await postTurn(request(turn));
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("4");
});

it("streams NDJSON through the real SDK and releases capacity at completion", async () => {
  const release = vi.fn();
  vi.spyOn(limiter, "acquire").mockReturnValueOnce(release);
  mockFetch.mockResolvedValueOnce(
    new Response(chunk("你") + chunk("好", "stop") + "data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    }),
  );
  const response = await postTurn(request(turn));
  expect(response.headers.get("content-type")).toContain("ndjson");
  expect(response.headers.has("transfer-encoding")).toBe(false);
  expect(response.headers.get("x-request-id")).toBeTruthy();
  expect((await response.text()).trim().split("\n").map(parseEvent)).toEqual([
    { type: "agent_start", agentRole: "logician", phase: "build", round: 1 },
    { type: "token", content: "你" },
    { type: "token", content: "好" },
    { type: "agent_done", fullContent: "你好" },
  ]);
  expect(release).toHaveBeenCalledOnce();
  expect(mockFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
});

it.each([401, 429, 504])("classifies upstream %i before sending stream headers", async (status) => {
  mockFetch.mockResolvedValueOnce(
    Response.json(
      { error: { message: "secret-value", type: "auth" } },
      { status, headers: { "x-internal": "secret-value" } },
    ),
  );
  const response = await postTurn(request(turn));
  expect(response.status).toBe(status);
  expect(response.headers.has("x-internal")).toBe(false);
  expect(await response.text()).not.toContain("secret-value");
  expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain("secret-value");
});

it("validates report output, disables caching, and sanitizes failures", async () => {
  mockFetch.mockResolvedValueOnce(completion(JSON.stringify(report)));
  const response = await postReport(request(body));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(report);
  mockFetch.mockResolvedValueOnce(completion("bad")).mockResolvedValueOnce(completion("bad"));
  const failure = await postReport(request(body));
  expect(failure.status).toBe(502);
  expect(await failure.json()).toMatchObject({ code: "model_error" });
});

it("aborts upstream report fetch on disconnect", async () => {
  const controller = new AbortController();
  mockFetch.mockImplementationOnce((_url, { signal }) => {
    controller.abort();
    signal.throwIfAborted();
  });
  const response = await postReport(request(body, {}, controller.signal));
  expect(response.status).toBe(504);
  expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
});

it("releases the request slot when an upstream transport ignores cancellation", async () => {
  const release = vi.fn();
  const controller = new AbortController();
  vi.spyOn(limiter, "acquire").mockReturnValueOnce(release);
  mockFetch.mockImplementationOnce(() => {
    controller.abort();
    return new Promise(() => {});
  });
  const response = await postTurn(request(turn, {}, controller.signal));
  expect(response.status).toBe(504);
  expect(release).toHaveBeenCalledOnce();
});
