import { z } from "zod";

const field = z.string().trim().min(1).max(20_000);

export const StressTestReportSchema = z.strictObject({
  originalOpinion: field.describe("用户原始观点原文"),
  buildSummary: field.describe("构建阶段最强的论证分析"),
  demolishSummary: field.describe("反驳阶段最有力的攻击分析"),
  survivalAssessment: z
    .array(
      z.strictObject({
        argument: field,
        survived: z.boolean(),
        explanation: field.describe("为何存活或被摧毁"),
      }),
    )
    .max(100),
  blindSpots: z.array(field).max(100),
  conclusion: field,
  overallStrength: z.enum(["strong", "moderate", "weak", "demolished"]),
});
