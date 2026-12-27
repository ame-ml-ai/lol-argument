import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { RequestError } from "../errors";
import { guardBaseURL } from "../security/url-guard";
import { provider, model } from "../validation/requests";
import { defaultModels } from "./defaults";

export async function resolveModel(
  name?: string,
  modelId?: string,
  headerKey?: string,
  baseURL?: string,
  thinking?: boolean,
): Promise<LanguageModel> {
  const defaultProvider = process.env.LLM_PROVIDER || "anthropic";
  const p = provider.safeParse(name ?? defaultProvider).data;
  if (!p) throw new RequestError("invalid_request");

  const defaultModel = (p === defaultProvider && process.env.LLM_MODEL) || defaultModels[p];
  const id = modelId ?? defaultModel;
  const key = headerKey?.trim();
  if (!model.safeParse(id).success || (key && !/^[!-~]{1,2048}$/.test(key))) {
    throw new RequestError("invalid_request");
  }
  if (p !== "custom" && (baseURL !== undefined || thinking !== undefined)) {
    throw new RequestError("invalid_request");
  }

  // No server credential is eligible for a client-selected custom destination,
  // even if its URL happens to match the configured one.
  const serverKey = {
    anthropic: process.env.ANTHROPIC_API_KEY,
    openai: process.env.OPENAI_API_KEY,
    custom: baseURL === undefined ? process.env.CUSTOM_API_KEY : undefined,
  }[p];
  if (!key && serverKey) {
    const allowed = process.env.ALLOWED_MODELS?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!(allowed?.length ? allowed : [defaultModel]).includes(id)) {
      throw new RequestError("invalid_request");
    }
  }

  const apiKey = key || serverKey;
  if (p === "custom") {
    const url = baseURL ?? process.env.CUSTOM_BASE_URL;
    if (!url) throw new RequestError("invalid_url");
    const target = await guardBaseURL(url, thinking);
    if (!apiKey && !target.local) throw new RequestError("invalid_api_key");
    return createOpenAI({
      apiKey: apiKey || "not-needed",
      baseURL: target.baseURL,
      fetch: target.fetch,
    }).chat(id);
  }
  if (!apiKey) throw new RequestError("invalid_api_key");
  return p === "openai" ? createOpenAI({ apiKey }).chat(id) : createAnthropic({ apiKey })(id);
}
