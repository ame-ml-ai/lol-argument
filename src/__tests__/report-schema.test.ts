// @vitest-environment node
import { it, expect, vi } from "vitest";
import { generateReport, tryParseReport } from "@/lib/report/generator";
import { StressTestReportSchema } from "@/lib/report/schema";
import { message, report } from "./fixtures";

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("ai", async (importActual) => ({
  ...(await importActual<typeof import("ai")>()),
  generateText: generate,
}));

it.each([
  { overallStrength: "invalid" },
  { blindSpots: [42] },
  { blindSpots: [{}] },
  { survivalAssessment: [null] },
  { survivalAssessment: [{ argument: "x" }] },
  { survivalAssessment: [{ ...report.survivalAssessment[0], survived: 0 }] },
  { conclusion: undefined },
  { buildSummary: "" },
  { extra: "unexpected" },
])("validates %j", (fields) => {
  const invalid = { ...report, ...fields };
  expect(StressTestReportSchema.safeParse(invalid).success).toBe(false);
  expect(tryParseReport(JSON.stringify(invalid))).toBeNull();
});

it("extracts balanced JSON after reasoning and ignores braces in quoted strings", () => {
  const value = { ...report, conclusion: 'a "} {" and a \\ character', blindSpots: [] };
  expect(
    tryParseReport(
      "<think>" +
        JSON.stringify(report) +
        "</think> {example} intro\n```json\n" +
        JSON.stringify(value) +
        "\n```",
    ),
  ).toEqual(value);
  expect(tryParseReport('{"bad":')).toBeNull();
  expect(tryParseReport(JSON.stringify([value]))).toBeNull();
});

it("keeps provider options and the same abort budget on retry", async () => {
  generate
    .mockResolvedValueOnce({ text: "bad" })
    .mockResolvedValueOnce({ text: JSON.stringify(report) });
  const options = { openai: { store: false } };
  const signal = new AbortController().signal;
  expect(await generateReport("test", "opinion", [message], options, signal)).toEqual(report);
  for (const [args] of generate.mock.calls) {
    expect(args).toMatchObject({ providerOptions: options, timeout: { totalMs: 110000 } });
    expect(args.abortSignal).toBe(signal);
  }
  expect(generate).toHaveBeenCalledTimes(2);
});

it("stops after one retry or cancellation", async () => {
  generate.mockClear().mockResolvedValue({ text: "bad" });
  await expect(generateReport("test", "x", [message])).rejects.toMatchObject({
    code: "model_error",
  });
  await expect(
    generateReport("test", "x", [message], undefined, AbortSignal.abort()),
  ).rejects.toThrow();
  expect(generate).toHaveBeenCalledTimes(2);
});
