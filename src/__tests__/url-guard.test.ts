// @vitest-environment node
import { it, expect, vi } from "vitest";
import { guardBaseURL, publicAddress } from "@/lib/security/url-guard";

const { dns, fetchMock, agent, close } = vi.hoisted(() => ({
  dns: vi.fn(),
  fetchMock: vi.fn(),
  agent: vi.fn(),
  close: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("node:dns/promises", () => ({ lookup: dns }));
vi.mock("undici", () => ({
  fetch: fetchMock,
  Agent: class {
    close = close;
    constructor(config: unknown) {
      agent(config);
    }
  },
}));

it.each([
  "0.0.0.0",
  "127.0.0.1",
  "10.2.3.4",
  "172.31.1.2",
  "192.168.1.2",
  "100.64.0.1",
  "169.254.169.254",
  "168.63.129.16",
  "224.0.0.1",
  "255.255.255.255",
  "::",
  "::1",
  "fe80::1",
  "fc00::1",
  "ff00::1",
  "::ffff:169.254.169.254",
  "::ffff:7f00:1",
  "64:ff9b::7f00:1",
  "2002:7f00:1::",
  "invalid",
])("excludes %s", (ip) => {
  expect(publicAddress(ip)).toBe(false);
});

it.each([
  "http://8.8.8.8",
  "http://localhost",
  "file:///tmp",
  "https://x:y@example.org",
  "https://[::1]",
  "https://[::ffff:7f00:1]",
  "https://127.1",
  "https://0x7f000001",
  "https://8.8.8.8?x",
  "bad",
])("rejects %s", async (url) => {
  await expect(guardBaseURL(url)).rejects.toMatchObject({ code: "invalid_url" });
});

it("checks all DNS answers, fails closed on lookup error and restricts local mode", async () => {
  vi.stubEnv("ALLOW_LOCAL_CUSTOM_BASE_URL", "true");
  dns
    .mockResolvedValueOnce([{ address: "8.8.8.8" }, { address: "::1" }])
    .mockRejectedValueOnce(new Error("dns"))
    .mockResolvedValueOnce([{ address: "::1", family: 6 }]);
  await expect(guardBaseURL("https://example.org")).rejects.toMatchObject({ status: 400 });
  await expect(guardBaseURL("https://example.org")).rejects.toMatchObject({ status: 400 });
  expect((await guardBaseURL("http://localhost:123/v1")).local).toBe(true);
  await expect(guardBaseURL("http://10.0.0.1")).rejects.toMatchObject({ status: 400 });
});

it("pins the original DNS result, blocks redirects and restricts the outbound request", async () => {
  const base = "https://example.org/v1";
  vi.stubEnv("ALLOWED_CUSTOM_BASE_URLS", base);
  await expect(guardBaseURL(base + "2")).rejects.toMatchObject({ status: 400 });
  const pinned = { address: "2606:4700:4700::1111", family: 6 };
  dns.mockClear().mockResolvedValueOnce([pinned]);
  const target = await guardBaseURL(base + "/", true);
  await expect(target.fetch("https://example.net")).rejects.toMatchObject({ status: 400 });
  fetchMock.mockResolvedValueOnce(new Response("ok"));
  const response = await target.fetch(base + "/chat/completions", { method: "POST", body: "{}" });
  expect(await response.text()).toBe("ok");
  expect(fetchMock).toHaveBeenCalledWith(
    base + "/chat/completions",
    expect.objectContaining({
      redirect: "error",
      body: JSON.stringify({ chat_template_kwargs: { thinking: true } }),
    }),
  );
  const callback = vi.fn();
  const lookup = agent.mock.calls[0][0].connect.lookup;
  lookup("example.org", {}, callback);
  lookup("example.org", { all: true }, callback);
  expect(callback.mock.calls).toEqual([
    [null, pinned.address, 6],
    [null, [pinned]],
  ]);
  expect(dns).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledOnce();
});

it.each([undefined, false])("omits template options when thinking is %s", async (thinking) => {
  const target = await guardBaseURL("https://8.8.8.8/v1", thinking);
  fetchMock.mockResolvedValueOnce(new Response("ok", { headers: { "content-length": "2" } }));
  const body = JSON.stringify({ model: "test" });
  const response = await target.fetch(target.baseURL + "/chat/completions", { method: "POST", body });
  expect(fetchMock.mock.lastCall?.[1].body).toBe(body);
  expect(response.headers.get("content-length")).toBe("2");
});

it("removes compressed metadata from the decoded response only", async () => {
  const target = await guardBaseURL("https://8.8.8.8/v1");
  const upstream = new Response("decoded", {
    headers: { "content-encoding": "gzip", "content-length": "27", "content-type": "text/event-stream" },
  });
  fetchMock.mockResolvedValueOnce(upstream);
  const response = await target.fetch(target.baseURL + "/chat/completions", {
    method: "POST",
    body: "{}",
  });
  expect(await response.text()).toBe("decoded");
  expect(response.headers.has("content-encoding")).toBe(false);
  expect(response.headers.has("content-length")).toBe(false);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  expect(upstream.headers.get("content-encoding")).toBe("gzip");
});
