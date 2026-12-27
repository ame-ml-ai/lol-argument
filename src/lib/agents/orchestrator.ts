import type { AgentMessage, AgentRole, Phase } from "@/types";
import { parseAgentOutput } from "../worklog-parser";
import { getAgent, BUILD_AGENT_ORDER, DEMOLISH_AGENT_ORDER } from "./types";

export function getAgentSequence(phase: Phase): AgentRole[] {
  return phase === "build" ? [...BUILD_AGENT_ORDER] : [...DEMOLISH_AGENT_ORDER];
}

// Bound the wire payload as well as the prompt. Keep recent context from both
// phases so late attacks cannot crowd out the final build and user feedback.
export function contextWindow(messages: AgentMessage[]): AgentMessage[] {
  const remaining = { build: 24_000, demolish: 24_000 };
  const result: AgentMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    const budget = remaining[msg.phase];
    if (!budget) continue;
    const answer = msg.agentRole === "user" ? msg.content : parseAgentOutput(msg.content).answer;
    if (!answer.trim()) continue;
    const content = answer.slice(0, Math.min(budget, 6000));
    remaining[msg.phase] -= content.length;
    if (content.trim()) result.push({ ...msg, content });
  }
  return result.reverse();
}

export function formatTranscript(messages: AgentMessage[]): string {
  const lines: string[] = [];
  let previous: AgentMessage | undefined;
  for (const msg of contextWindow(messages)) {
    if (previous?.round !== msg.round || previous.phase !== msg.phase) {
      const label = msg.phase === "build" ? "构建" : "反驳";
      lines.push(`\n═══ ${label}阶段 · 第 ${msg.round} 轮 ═══\n`);
    }
    previous = msg;
    const name = msg.agentRole === "user" ? "用户反馈" : getAgent(msg.agentRole).name;
    lines.push(`【${name}】:`, msg.content, "");
  }
  return lines.join("\n").trim();
}

function lastSynthesis(messages: AgentMessage[]) {
  return messages.findLast((m) => m.phase === "build" && m.agentRole === "synthesizer");
}

export function extractFortifiedArgument(messages: AgentMessage[]) {
  const msg = lastSynthesis(messages);
  return msg ? parseAgentOutput(msg.content).answer.slice(0, 6000) : null;
}

export function buildUserPrompt(
  opinion: string,
  transcript: AgentMessage[],
  agentRole: AgentRole,
  round: number,
  totalRounds: number,
  phase: Phase,
): string {
  const parts = [`## 用户的原始观点\n\n${opinion}`];
  const messages = contextWindow(transcript);
  if (phase === "demolish") {
    const final = lastSynthesis(messages);
    const build = messages.filter((m) => m.phase === "build" && m !== final);
    if (build.length) parts.push(`## 构建阶段的讨论记录\n\n${formatTranscript(build)}`);
    const fortified = extractFortifiedArgument(messages);
    if (fortified)
      parts.push(`## 加固版论证（Fortified Argument）\n\n重点攻击以下论证：\n${fortified}`);
  }

  const label = phase === "build" ? "构建" : "反驳";
  const current = messages.filter((m) => m.phase === phase);
  const history = current.filter((m) => m.round !== round || m.agentRole !== "user");
  if (history.length) parts.push(`## ${label}阶段的已有讨论\n\n${formatTranscript(history)}`);
  parts.push(
    "## 当前任务",
    `你是「${getAgent(agentRole).name}」，现在是${label}阶段的第 ${round}/${totalRounds} 轮。`,
  );
  const spoke = current.flatMap((m) =>
    m.round === round && m.agentRole !== "user" ? [getAgent(m.agentRole).name] : [],
  );
  if (spoke.length)
    parts.push(`本轮已经发言的智能体：${spoke.join("、")}。请在他们的基础上继续${label}论证。`);
  const feedback = current.filter((m) => m.round === round && m.agentRole === "user");
  if (feedback.length)
    parts.push(`用户在本轮提供了反馈，请认真考虑：\n${feedback.map((m) => m.content).join("\n")}`);
  if (round === totalRounds && agentRole === "synthesizer") {
    parts.push(
      "这是最后一轮，你的输出将作为「加固版论证」(Fortified Argument)。请产出一份完整、自洽、经过多轮迭代加固的最终论证。",
    );
  }
  if (round === totalRounds && agentRole === "deconstructor") {
    parts.push(
      "这是最后一轮，你是最后一个发言者。请总结整个反驳阶段对论证造成的总体损害，评估原始论证中有多少经受住了攻击。",
    );
  }
  return parts.join("\n\n");
}
