import { z } from "zod";
import type { DebateState } from "@/types";
import { StressTestReportSchema } from "./report/schema";
import { content, matchesPhase, mode, phase, role, round, transcript } from "./validation/requests";

export const STATE_VERSION = 1;
const code = z.enum([
  "invalid_api_key",
  "rate_limited",
  "context_too_long",
  "model_error",
  "timeout",
  "provider_error",
  "invalid_request",
  "invalid_url",
  "unsupported_media",
  "forbidden",
]);
export type ErrorCode = z.infer<typeof code>;
const message = z.string().min(1).max(512);
const eventSchema = z.discriminatedUnion("type", [
  z
    .strictObject({ type: z.literal("agent_start"), agentRole: role, round, phase })
    .refine(matchesPhase),
  z.strictObject({ type: z.literal("token"), content: z.string().max(20_000) }),
  z.strictObject({ type: z.literal("agent_done"), fullContent: content }),
  z.strictObject({ type: z.literal("error"), code, message }),
]);

export type StreamEvent = z.infer<typeof eventSchema>;

export function serializeEvent(event: StreamEvent): string {
  return JSON.stringify(event) + "\n";
}

export function parseEvent(line: string): StreamEvent | null {
  if (!line.trim() || line.length > 128_000) return null;
  try {
    return eventSchema.safeParse(JSON.parse(line)).data ?? null;
  } catch {
    return null;
  }
}

const storedSchema = z.strictObject({
  version: z.literal(STATE_VERSION),
  state: z
    .strictObject({
      phase: z.enum([
        "idle",
        "ready_to_build",
        "building",
        "build_round_done",
        "built",
        "flipping",
        "ready_to_demolish",
        "demolishing",
        "demolish_round_done",
        "demolished",
        "reporting",
        "complete",
      ]),
      mode,
      opinion: z.string().max(10_000),
      rounds: round,
      transcript,
      currentRound: z.int().min(0).max(20),
      currentAgent: role.nullable(),
      pendingContent: z.string().max(20_000),
      report: StressTestReportSchema.nullable(),
      error: z.strictObject({ code, message, retryable: z.boolean() }).nullable(),
    })
    .refine(
      (s) =>
        s.currentRound <= s.rounds &&
        (s.phase === "idle" || !!s.opinion.trim()) &&
        (s.phase !== "complete" || !!s.report) &&
        (!s.phase.endsWith("_round_done") || (s.currentRound > 0 && s.currentRound < s.rounds)) &&
        s.transcript.every((m) => m.round <= s.rounds) &&
        new Set(s.transcript.map((m) => m.id)).size === s.transcript.length,
    ),
});

const STORAGE_KEY = "lol-argument-debate";

export function saveState(state: DebateState) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ version: STATE_VERSION, state }));
    return true;
  } catch {
    clearState();
    return false;
  }
}

export function loadState(): DebateState | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return storedSchema.parse(JSON.parse(raw)).state;
  } catch {
    clearState();
    return null;
  }
}

export function clearState() {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be disabled.
  }
}
