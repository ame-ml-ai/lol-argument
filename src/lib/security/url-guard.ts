import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent, fetch as pinnedFetch } from "undici";
import { RequestError } from "../errors";

function deny(): never {
  throw new RequestError("invalid_url");
}

export function publicAddress(address: string) {
  if (!isIP(address)) return false;
  const ip = ipaddr.process(address);
  if (ip.range() !== "unicast") return false;
  // Restrict IPv6 to global unicast. Also exclude Azure's virtual platform address.
  return ip.kind() === "ipv6"
    ? (ip.toByteArray()[0] & 0xe0) === 0x20
    : ip.toString() !== "168.63.129.16";
}

function normalize(raw: string) {
  const url = URL.parse(raw);
  if (!url || url.username || url.password || /[?#\\]/.test(raw)) deny();
  return url.href.replace(/\/+$/, "");
}

export function isLocalEndpoint(raw: string) {
  const url = URL.parse(raw);
  return (
    !!url &&
    ["http:", "https:"].includes(url.protocol) &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}

export async function guardBaseURL(raw: string, thinking?: boolean) {
  const baseURL = normalize(raw);
  const url = new URL(baseURL);
  const local = process.env.ALLOW_LOCAL_CUSTOM_BASE_URL === "true" && isLocalEndpoint(raw);
  if (!local && url.protocol !== "https:") deny();
  const allowed = process.env.ALLOWED_CUSTOM_BASE_URLS?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowed?.length && !allowed.some((entry) => normalize(entry) === baseURL)) deny();

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!local && (host === "localhost" || host.endsWith(".localhost"))) deny();
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await lookup(host, { all: true }).catch(deny);
  if (
    !addresses.length ||
    !addresses.every(({ address }) =>
      local ? ["127.0.0.1", "::1"].includes(address) : publicAddress(address),
    )
  )
    deny();

  const pinned = local ? (addresses.find((a) => a.family === 4) ?? addresses[0]) : addresses[0];
  // Preserve the URL hostname for Host and TLS verification, but never resolve it again.
  const safeFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.url !== baseURL + "/chat/completions" || request.method !== "POST") deny();
    let body = await request.text();
    // The OpenAI SDK strips custom chat template arguments from providerOptions.
    if (thinking === true) {
      body = JSON.stringify({ ...JSON.parse(body), chat_template_kwargs: { thinking } });
    }
    const dispatcher = new Agent({
      connect: {
        lookup(_hostname, options, callback) {
          if (options.all) callback(null, [pinned]);
          else callback(null, pinned.address, pinned.family);
        },
      },
    });
    try {
      const response = await pinnedFetch(request.url, {
        method: "POST",
        body,
        headers: Object.fromEntries(request.headers),
        signal: request.signal,
        redirect: "error",
        dispatcher,
      });
      const headers = new Headers([...response.headers]);
      // Undici has already decoded the body.
      if (headers.has("content-encoding")) {
        headers.delete("content-encoding");
        headers.delete("content-length");
      }
      return new Response(response.body as ReadableStream<Uint8Array> | null, {
        status: response.status,
        headers,
      });
    } finally {
      // Graceful close waits for an in-flight response body to drain.
      void dispatcher.close().catch(() => dispatcher.destroy());
    }
  };
  return { baseURL, fetch: safeFetch, local };
}
