import { getAgent } from "@/lib/agents/types";
import { buildUserPrompt } from "@/lib/agents/orchestrator";
import { callAgentStreaming, createStreamResponse } from "@/lib/llm/stream";
import { handlePost } from "@/lib/security/request-guard";
import { turnSchema } from "@/lib/validation/requests";

export const runtime = "nodejs";
export const maxDuration = 60;

export function POST(request: Request) {
  return handlePost(request, "turn", turnSchema, async (body, context) => {
    const { opinion, transcript, agentRole, round, rounds, phase } = body;
    const prompt = buildUserPrompt(opinion, transcript, agentRole, round, rounds, phase);
    const parts = callAgentStreaming(
      context.model,
      getAgent(agentRole).systemPrompt,
      prompt,
      context.signal,
    );
    return createStreamResponse(body, parts, context);
  });
}
