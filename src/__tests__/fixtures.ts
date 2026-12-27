import type { TurnRequest, AgentMessage, StressTestReport } from "@/types";

export const message: AgentMessage = {
  phase: "build",
  agentRole: "logician",
  round: 1,
  content: "logic",
  id: "a",
  timestamp: 1,
};
export const turn: TurnRequest = {
  phase: "build",
  agentRole: "logician",
  round: 1,
  opinion: "opinion",
  transcript: [],
  rounds: 2,
};
export const report: StressTestReport = {
  originalOpinion: "opinion",
  buildSummary: "built",
  demolishSummary: "attacked",
  survivalAssessment: [{ argument: "test", survived: true, explanation: "reason" }],
  blindSpots: ["spot"],
  overallStrength: "moderate",
  conclusion: "verdict",
};
