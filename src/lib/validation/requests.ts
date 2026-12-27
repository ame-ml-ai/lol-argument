import { z } from "zod";
import { BUILD_AGENT_ORDER, DEMOLISH_AGENT_ORDER } from "@/lib/agents/types";
import type { AgentRole, Phase } from "@/types";

export const provider = z.enum(["anthropic", "openai", "custom"]);
export const model = z
  .string()
  .max(128)
  .regex(/^[a-z0-9][a-z0-9._:/-]*$/i);
export const mode = z.enum(["auto", "interactive"]);
export const phase = z.enum(["build", "demolish"]);
export const role = z.enum([...BUILD_AGENT_ORDER, ...DEMOLISH_AGENT_ORDER]);
export const round = z.int().min(1).max(20);
export const content = z
  .string()
  .max(20_000)
  .refine((s) => !!s.trim());
export const opinion = z.string().trim().min(1).max(10_000);

export function matchesPhase(value: { phase: Phase; agentRole: AgentRole | "user" }) {
  const roles = value.phase === "build" ? BUILD_AGENT_ORDER : DEMOLISH_AGENT_ORDER;
  return value.agentRole === "user" || roles.includes(value.agentRole);
}

// Reject large arrays before Zod allocates an issue for every invalid item.
const messages = z.array(
  z
    .strictObject({
      id: z.string().min(1).max(128),
      agentRole: z.union([role, z.literal("user")]),
      phase,
      round,
      content,
      timestamp: z.int().nonnegative(),
    })
    .refine(matchesPhase),
);
export const transcript = z
  .custom<unknown[]>((value) => Array.isArray(value) && value.length <= 200)
  .pipe(messages);

const options = {
  provider: provider.optional(),
  model: model.optional(),
  baseURL: z
    .string()
    .min(1)
    .max(2048)
    .refine((value) => {
      const url = URL.parse(value);
      return (
        !!url &&
        ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !/[?#\\\s]/.test(value)
      );
    })
    .optional(),
  thinking: z.boolean().optional(),
};

export const settingsSchema = z
  .strictObject({ ...options, provider, model })
  .refine((s) => s.provider === "custom" || (!s.baseURL && s.thinking === undefined));

const common = { ...options, opinion, mode: mode.optional() };
export const turnSchema = z
  .strictObject({
    ...common,
    transcript,
    agentRole: role,
    round,
    rounds: round,
    phase,
  })
  .refine(matchesPhase)
  .refine((t) => t.round <= t.rounds && t.transcript.every((m) => m.round <= t.rounds));

export const reportSchema = z.strictObject({
  ...common,
  transcript: transcript.refine((items) => items.length > 0),
});
