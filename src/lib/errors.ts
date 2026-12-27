import { APICallError, RetryError } from "ai";

const errors = {
  invalid_request: [400, "请求参数无效，请检查设置。"],
  invalid_api_key: [401, "请检查 API Key 和服务商设置。"],
  forbidden: [403, "请求来源不受信任。"],
  invalid_url: [400, "不允许使用此服务地址。"],
  context_too_long: [413, "请求内容过长。"],
  unsupported_media: [415, "仅支持 JSON 请求。"],
  rate_limited: [429, "请求过多，请稍后重试。"],
  model_error: [502, "模型返回了无效内容。"],
  provider_error: [502, "模型服务暂时不可用。"],
  timeout: [504, "请求超时或已取消。"],
} as const;

export type ErrorCode = keyof typeof errors;

export class RequestError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly retryAfter?: number,
  ) {
    super(errors[code][1]);
  }

  get status() {
    return errors[this.code][0];
  }

  event() {
    return { type: "error" as const, code: this.code, message: this.message };
  }
}

export function classifyError(error: unknown): RequestError {
  if (error instanceof RequestError) return error;
  if (RetryError.isInstance(error)) return classifyError(error.lastError);
  if (APICallError.isInstance(error)) {
    switch (error.statusCode) {
      case 401:
      case 403:
        return new RequestError("invalid_api_key");
      case 429:
        return new RequestError("rate_limited", 30);
      case 413:
        return new RequestError("context_too_long");
      case 408:
      case 504:
        return new RequestError("timeout");
      case 400:
      case 422:
        return new RequestError("invalid_request");
    }
  }
  if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) {
    return new RequestError("timeout");
  }
  return new RequestError("provider_error");
}
