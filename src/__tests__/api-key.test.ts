// @vitest-environment node
import { beforeEach, it, expect, vi } from "vitest";
import { resolveModel } from "@/lib/llm/provider";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { GET } from "@/app/api/config/route";

vi.mock("@ai-sdk/openai", () => ({ createOpenAI: vi.fn(() => ({ chat: (id: string) => id })) }));
vi.mock("@ai-sdk/anthropic", () => ({ createAnthropic: vi.fn(() => (id: string) => id) }));

const url = "https://8.8.8.8/v1";
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ANTHROPIC_API_KEY", "anthropic-secret");
  vi.stubEnv("OPENAI_API_KEY", "openai-secret");
  vi.stubEnv("CUSTOM_API_KEY", "custom-secret");
  vi.stubEnv("CUSTOM_BASE_URL", url);
  vi.stubEnv("LLM_PROVIDER", "anthropic");
  vi.stubEnv("LLM_MODEL", "");
  vi.stubEnv("ALLOWED_MODELS", "");
});

it("resolves current defaults at request time and prefers explicit credentials", async () => {
  expect(await resolveModel()).toBe("claude-sonnet-4-6");
  expect(createAnthropic).toHaveBeenCalledWith({ apiKey: "anthropic-secret" });
  vi.stubEnv("LLM_PROVIDER", "openai");
  vi.stubEnv("LLM_MODEL", "configured");
  expect(await resolveModel()).toBe("configured");
  expect(createOpenAI).toHaveBeenCalledWith({ apiKey: "openai-secret" });
  expect(await resolveModel("openai", "different", "client")).toBe("different");
  expect(createOpenAI).toHaveBeenCalledWith({ apiKey: "client" });
});

it("only allows the dedicated custom credential without an override", async () => {
  await resolveModel("custom");
  expect(createOpenAI).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "custom-secret" }));
  await expect(resolveModel("custom", undefined, undefined, url)).rejects.toMatchObject({
    status: 401,
  });
  vi.stubEnv("CUSTOM_API_KEY", "");
  await expect(resolveModel("custom")).rejects.toMatchObject({ status: 401 });
  expect(createOpenAI).toHaveBeenCalledTimes(1);
  await resolveModel("custom", "vendor/model:7b", "user", url);
  expect(createOpenAI).toHaveBeenLastCalledWith(
    expect.objectContaining({
      apiKey: "user",
      baseURL: url,
      fetch: expect.any(Function),
    }),
  );
});

it("allows keyless development only for explicitly enabled loopback", async () => {
  vi.stubEnv("ALLOW_LOCAL_CUSTOM_BASE_URL", "true");
  await resolveModel("custom", "local-model:7b", undefined, "http://127.0.0.1:11434/v1");
  expect(createOpenAI).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "not-needed" }));
  await expect(resolveModel("custom", undefined, undefined, url)).rejects.toMatchObject({
    status: 401,
  });
});

it("fails closed for invalid configuration and enforces server model restrictions", async () => {
  vi.stubEnv("CUSTOM_BASE_URL", "");
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  await expect(resolveModel("custom")).rejects.toMatchObject({ status: 400 });
  await expect(resolveModel("anthropic")).rejects.toMatchObject({ status: 401 });
  await expect(resolveModel("unknown")).rejects.toMatchObject({ status: 400 });
  await expect(resolveModel("openai", "expensive")).rejects.toMatchObject({ status: 400 });
  await expect(resolveModel("openai", undefined, "client", url)).rejects.toMatchObject({
    status: 400,
  });
  vi.stubEnv("ALLOWED_MODELS", "cheap, affordable");
  expect(await resolveModel("openai", "affordable")).toBe("affordable");
});

it("exposes only availability flags to the browser", async () => {
  const response = GET();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    serverKeys: { anthropic: true, openai: true, custom: true },
    local: false,
  });
});
