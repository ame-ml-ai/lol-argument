import { isLocalEndpoint } from "@/lib/security/url-guard";

export function GET() {
  const local = process.env.ALLOW_LOCAL_CUSTOM_BASE_URL === "true";
  const custom = process.env.CUSTOM_BASE_URL;
  return Response.json(
    {
      serverKeys: {
        anthropic: !!process.env.ANTHROPIC_API_KEY,
        openai: !!process.env.OPENAI_API_KEY,
        custom: !!custom && (!!process.env.CUSTOM_API_KEY || (local && isLocalEndpoint(custom))),
      },
      local,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
