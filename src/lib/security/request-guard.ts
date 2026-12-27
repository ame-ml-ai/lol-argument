import type { ZodType } from "zod";
import type { LanguageModel } from "ai";
import type { ReportRequest } from "@/types";
import { classifyError, RequestError } from "../errors";
import { requestLog } from "../logger";
import { resolveModel } from "../llm/provider";
import { clientId, limiter } from "./rate-limit";

export function verifyRequest(request: Request) {
  const { headers } = request;
  if (headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new RequestError("unsupported_media");
  }
  const url = new URL(request.url);
  const host = headers.get("host") ?? url.host;
  if (/[@/\\?#,\s]/.test(host)) throw new RequestError("forbidden");
  const expected = URL.parse(url.protocol + "//" + host)?.origin;
  if (!expected || headers.get("sec-fetch-site") === "cross-site")
    throw new RequestError("forbidden");
  for (const name of ["origin", "referer"]) {
    const value = headers.get(name);
    if (value === null) continue;
    const source = URL.parse(value);
    if (
      !source ||
      source.origin !== expected ||
      source.username ||
      source.password ||
      (name === "origin" && value !== source.origin)
    )
      throw new RequestError("forbidden");
  }
}

export async function readJsonBodyWithLimit(
  request: Request,
  maxBytes: number,
  signal = request.signal,
) {
  const length = request.headers.get("content-length");
  if (length && !/^\d+$/.test(length)) throw new RequestError("invalid_request");
  if (Number(length) > maxBytes) throw new RequestError("context_too_long");
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError("invalid_request");
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let text = "";
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        cancel();
        throw new RequestError("context_too_long");
      }
      text += decoder.decode(value, { stream: true });
    }
    signal.throwIfAborted();
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) {
    if (signal.aborted) throw new RequestError("timeout");
    if (error instanceof RequestError) throw error;
    throw new RequestError("invalid_request");
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

// DNS lookup and some provider transports may not support cancellation.
// Stop waiting and release the request slot even if they do not settle.
async function withDeadline<T>(signal: AbortSignal, task: () => Promise<T>) {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const rejectAbort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", rejectAbort, { once: true });
  try {
    return await Promise.race([task(), aborted.promise]);
  } finally {
    signal.removeEventListener("abort", rejectAbort);
  }
}

interface Context {
  model: LanguageModel;
  signal: AbortSignal;
  cancel: () => void;
  finish: (error?: RequestError) => void;
}

export async function handlePost<T extends ReportRequest>(
  request: Request,
  route: "turn" | "report",
  schema: ZodType<T>,
  run: (body: T, context: Context) => Promise<Response>,
) {
  const log = requestLog(route);
  const controller = new AbortController();
  const turn = route === "turn";
  const signal = AbortSignal.any([
    request.signal,
    controller.signal,
    AbortSignal.timeout(turn ? 55_000 : 110_000),
  ]);
  const headers = new Headers({ "X-Request-Id": log.requestId, "Cache-Control": "no-store" });
  let release: (() => void) | undefined;
  let finished = false;
  const finish = (error?: RequestError) => {
    if (finished) return;
    finished = true;
    release?.();
    log.finish(error?.status ?? 200, error?.code);
  };
  try {
    verifyRequest(request);
    release = limiter.acquire(clientId(request.headers));
    const input = await readJsonBodyWithLimit(request, turn ? 524288 : 1048576, signal);
    const body = schema.safeParse(input).data;
    if (!body) throw new RequestError("invalid_request");
    const response = await withDeadline(signal, async () => {
      const model = await resolveModel(
        body.provider,
        body.model,
        request.headers.get("x-api-key") ?? undefined,
        body.baseURL,
        body.thinking,
      );
      signal.throwIfAborted();
      return run(body, { model, signal, cancel: () => controller.abort(), finish });
    });
    headers.forEach((value, key) => response.headers.set(key, value));
    if (!turn) finish();
    return response;
  } catch (error) {
    const safe = signal.aborted ? new RequestError("timeout") : classifyError(error);
    controller.abort();
    finish(safe);
    if (safe.retryAfter) headers.set("Retry-After", String(safe.retryAfter));
    return Response.json(safe.event(), { status: safe.status, headers });
  }
}
