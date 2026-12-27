import type { ErrorCode } from "./errors";

// Only emit fixed lifecycle fields. Never serialize a request, exception, or SDK payload.
export function requestLog(route: "turn" | "report") {
  const requestId = crypto.randomUUID();
  const start = Date.now();
  console.info(JSON.stringify({ requestId, route, event: "start" }));
  return {
    requestId,
    finish(status: number, code?: ErrorCode) {
      console.info(
        JSON.stringify({
          requestId,
          route,
          event: "finish",
          status,
          code,
          durationMs: Date.now() - start,
        }),
      );
    },
  };
}
