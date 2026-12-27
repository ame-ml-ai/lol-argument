import { generateReport } from "@/lib/report/generator";
import { handlePost } from "@/lib/security/request-guard";
import { reportSchema } from "@/lib/validation/requests";

export const runtime = "nodejs";
export const maxDuration = 120;

export function POST(request: Request) {
  return handlePost(request, "report", reportSchema, async (body, { model, signal }) => {
    const report = await generateReport(model, body.opinion, body.transcript, undefined, signal);
    return Response.json(report);
  });
}
