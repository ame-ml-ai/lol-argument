import { z } from "zod";
import { RequestError } from "../errors";
import { generateText } from "ai";
import type { LanguageModel } from "ai";
import type { AgentMessage, StressTestReport } from "@/types";
import { formatTranscript } from "@/lib/agents/orchestrator";
import { StressTestReportSchema } from "./schema";

const REPORT_SYSTEM_PROMPT = `你是一位严谨的分析师，负责生成「观点压力测试报告」。

## 你的任务
你将看到一场完整的辩论记录：构建阶段（正方加固论证）和反驳阶段（反方攻击论证）。
你需要生成一份结构化的分析报告。

## 关键原则
1. **分析，不复述**：不要总结对话内容。分析哪些论证存活了、哪些被摧毁了、为什么。
2. **评判性**：给出明确的判断，不要模棱两可。如果一个论证被摧毁了，直说。
3. **盲点识别**：找出用户原始观点中完全没有考虑到的角度——这些可能是对话双方都没提到的。
4. **诚实**：如果原始观点确实很弱，就说弱。不要为了"平衡"而人为抬高评分。

## 输出格式
你必须输出且只能输出一个 JSON 对象，严格匹配以下 schema：

${JSON.stringify(z.toJSONSchema(StressTestReportSchema), null, 2)}

不要输出任何 JSON 之外的内容。不要用 markdown 代码块包裹。直接输出 JSON。`;

export async function generateReport(
  model: LanguageModel,
  opinion: string,
  transcript: AgentMessage[],
  providerOptions?: Parameters<typeof generateText>[0]["providerOptions"],
  abortSignal = AbortSignal.timeout(110_000),
): Promise<StressTestReport> {
  const options = {
    model,
    providerOptions,
    abortSignal,
    system: REPORT_SYSTEM_PROMPT,
    maxOutputTokens: 4096,
    maxRetries: 0,
    timeout: { totalMs: 110_000 },
  };
  const prompt = `## 用户的原始观点\n${opinion}\n\n## 辩论记录\n${formatTranscript(transcript)}\n请生成观点压力测试报告。输出 JSON。`;
  for (let attempt = 0; attempt < 2; attempt++) {
    abortSignal.throwIfAborted();
    const result = await generateText({
      ...options,
      prompt: attempt
        ? prompt + "\n上次输出不符合格式。请仅输出符合指定结构的 JSON 对象。"
        : prompt,
    });
    abortSignal.throwIfAborted();
    const report = tryParseReport(result.text);
    if (report) return report;
  }
  throw new RequestError("model_error");
}

export function tryParseReport(text: string): StressTestReport | null {
  if (text.length > 200_000) return null;
  const input = text.trim().replace(/<think>[\s\S]*?<\/think>/gi, "");
  // A valid top-level JSON value must itself be the report.
  try {
    return StressTestReportSchema.safeParse(JSON.parse(input)).data ?? null;
  } catch {
    // Reasoning models can surround the JSON with prose or code fences.
  }
  let start = 0;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === "\\") i++;
      else if (ch === '"') quoted = false;
    } else if (ch === '"' && depth) {
      quoted = true;
    } else if (ch === "{") {
      if (depth++ === 0) start = i;
    } else if (ch === "}" && depth && --depth === 0) {
      try {
        const result = StressTestReportSchema.safeParse(JSON.parse(input.slice(start, i + 1)));
        if (result.success) return result.data;
      } catch {
        // Ignore braces in introductory prose and continue to the next object.
      }
    }
  }
  return null;
}
