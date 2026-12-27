import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { RequestError } from "../errors";

export function clientId(headers: Headers) {
  if (process.env.TRUST_PROXY !== "true") return "direct";
  // The ingress must overwrite forwarded headers. Use the nearest hop.
  const address =
    headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || headers.get("x-real-ip")?.trim();
  return address && isIP(address) ? ipaddr.process(address).toString() : "unknown";
}

interface Bucket {
  times: number[];
  active: number;
}

export class RateLimiter {
  private buckets = new Map<string, Bucket>();

  constructor(
    private limit = 60,
    private concurrency = 3,
    private windowMs = 60_000,
    private capacity = 10_000,
  ) {}

  acquire(id: string, now = Date.now()) {
    const cutoff = now - this.windowMs;
    const bucket = this.buckets.get(id) ?? { times: [], active: 0 };
    if (!this.buckets.has(id) && this.buckets.size >= this.capacity) {
      for (const [key, value] of this.buckets) {
        if (!value.active && (value.times.at(-1) ?? -Infinity) <= cutoff) this.buckets.delete(key);
      }
      if (this.buckets.size >= this.capacity) throw new RequestError("rate_limited", 60);
    }
    bucket.times = bucket.times.filter((t) => t > cutoff);
    if (bucket.times.length >= this.limit) {
      throw new RequestError("rate_limited", Math.ceil((bucket.times[0] - cutoff) / 1000));
    }
    if (bucket.active >= this.concurrency) throw new RequestError("rate_limited", 2);
    bucket.times.push(now);
    bucket.active++;
    this.buckets.set(id, bucket);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      bucket.active--;
      if (bucket.active === 0 && bucket.times.length === 0) this.buckets.delete(id);
    };
  }
}

export const limiter = new RateLimiter();
