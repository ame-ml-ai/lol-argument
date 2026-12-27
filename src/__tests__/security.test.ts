// @vitest-environment node
import { expect, it, vi } from "vitest";
import { verifyRequest, readJsonBodyWithLimit } from "@/lib/security/request-guard";
import { clientId, RateLimiter } from "@/lib/security/rate-limit";
import { turnSchema, reportSchema } from "@/lib/validation/requests";
import { message, turn } from "./fixtures";

function request(body: string, headers = {}) {
  return new Request("https://app.example/api", {
    method: "POST",
    body,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

it("checks both origin and referer including scheme and port", () => {
  const origin = "https://app.example";
  verifyRequest(request("{}", { origin, host: "app.example", referer: origin + "/page" }));
  for (const headers of [
    { origin: "null" },
    { origin: "http://app.example" },
    { origin: origin + ":444" },
    { origin, referer: "https://other.example/" },
    { origin, host: "other.example" },
    { "sec-fetch-site": "cross-site" },
    { "content-type": "text/plain" },
  ])
    expect(() => verifyRequest(request("{}", headers))).toThrow();
});

it("checks declared and streamed byte lengths before decoding JSON", async () => {
  await expect(
    readJsonBodyWithLimit(request("{}", { "content-length": "7" }), 5),
  ).rejects.toMatchObject({ status: 413 });
  await expect(
    readJsonBodyWithLimit(request('"你"', { "content-length": "1" }), 4),
  ).rejects.toMatchObject({ status: 413 });
  expect(await readJsonBodyWithLimit(request('"你"'), 5)).toBe("你");
  await expect(readJsonBodyWithLimit(request("{"), 5)).rejects.toMatchObject({ status: 400 });
  await expect(readJsonBodyWithLimit(request("{}"), 5, AbortSignal.abort())).rejects.toMatchObject({
    status: 504,
  });
});

it("limits concurrent active turns and expires only old hits in a sliding window", () => {
  const limiter = new RateLimiter(2, 1, 1000, 2);
  const release = limiter.acquire("a", 0);
  expect(() => limiter.acquire("a", 1)).toThrow();
  limiter.acquire("b", 100)();
  expect(() => limiter.acquire("c", 101)).toThrow();
  release();
  release();
  limiter.acquire("a", 500)();
  expect(() => limiter.acquire("a", 999)).toThrow();
  limiter.acquire("a", 1000)();
  limiter.acquire("c", 1100)();
});

it("frees capacity after the last active request outlives its rate window", () => {
  const limiter = new RateLimiter(2, 1, 1000, 1);
  const release = limiter.acquire("a", 0);
  expect(() => limiter.acquire("a", 1001)).toThrow(expect.objectContaining({ retryAfter: 2 }));
  expect(() => limiter.acquire("b", 1001)).toThrow();
  release();
  limiter.acquire("b", 1002)();
});

it.each([undefined, "false", "1"])("ignores forged IP headers with TRUST_PROXY=%s", (value) => {
  vi.stubEnv("TRUST_PROXY", value);
  const forwarded = clientId(new Headers({ "x-forwarded-for": "192.0.2.1" }));
  const real = clientId(new Headers({ "x-real-ip": "192.0.2.2" }));
  expect(forwarded).toBe("direct");
  expect(real).toBe("direct");
  const limiter = new RateLimiter(1, 1);
  limiter.acquire(forwarded, 0)();
  expect(() => limiter.acquire(real, 1)).toThrow();
});

it("uses the nearest forwarded IP or real IP only with TRUST_PROXY=true", () => {
  vi.stubEnv("TRUST_PROXY", "true");
  expect(clientId(new Headers({ "x-forwarded-for": "9.9.9.9, ::ffff:192.168.1.3" }))).toBe(
    "192.168.1.3",
  );
  expect(clientId(new Headers({ "x-real-ip": " 192.0.2.2 " }))).toBe("192.0.2.2");
  expect(clientId(new Headers())).toBe("unknown");
});

it.each([
  { round: undefined },
  { rounds: 21 },
  { round: 3 },
  { round: "1" },
  { round: 1.1 },
  { phase: "demolish" },
  { phase: "other" },
  { agentRole: "unknown" },
  { mode: "robot" },
  { opinion: " " },
  { opinion: "a".repeat(10001) },
  { model: "bad model" },
  { provider: "bad" },
  { providerOptions: { openai: { store: true } } },
  { thinking: 1 },
  { transcript: "abc" },
  { transcript: Array(201).fill(message) },
  { transcript: [{ ...message, phase: "demolish" }] },
  { transcript: [{ ...message, content: "a".repeat(20001) }] },
])("rejects invalid turn %#", (patch) => {
  expect(turnSchema.safeParse({ ...turn, ...patch }).success).toBe(false);
});
it("checks report transcript and rejects raw provider options", () => {
  const base = { opinion: "opinion", transcript: [message] };
  expect(reportSchema.safeParse(base).success).toBe(true);
  for (const patch of [{ transcript: [] }, { transcript: [null] }, { providerOptions: {} }]) {
    expect(reportSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  }
});
