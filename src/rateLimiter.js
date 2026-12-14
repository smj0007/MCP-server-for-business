/**
 * Simple fixed-window rate limiter.
 * - Limits total requests per window (global)
 * - Limits requests per tool per window
 *
 * This is in-memory and process-local, which is appropriate for a single
 * stdio MCP server process. A distributed deployment would need shared state.
 */
export class RateLimiter {
  constructor(options = {}) {
    this.windowMs = options.windowMs ?? 60_000;
    this.maxRequests = options.maxRequests ?? 60;
    this.maxPerTool = options.maxPerTool ?? 20;
    this.buckets = new Map(); // key -> { count, resetAt }
  }

  _getBucket(key) {
    const now = Date.now();
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      const fresh = { count: 0, resetAt: now + this.windowMs };
      this.buckets.set(key, fresh);
      return fresh;
    }
    return existing;
  }

  _consume(key, limit) {
    const bucket = this._getBucket(key);
    if (bucket.count >= limit) {
      return {
        allowed: false,
        limit,
        remaining: 0,
        resetAt: bucket.resetAt,
        retryAfterMs: Math.max(0, bucket.resetAt - Date.now()),
      };
    }
    bucket.count += 1;
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - bucket.count),
      resetAt: bucket.resetAt,
      retryAfterMs: 0,
    };
  }

  check(toolName) {
    const global = this._consume("__global__", this.maxRequests);
    if (!global.allowed) {
      return { ...global, scope: "global", toolName };
    }
    const perTool = this._consume(`tool:${toolName}`, this.maxPerTool);
    if (!perTool.allowed) {
      // Roll back the global count so a rejected per-tool call doesn't
      // penalize the global budget twice.
      const g = this.buckets.get("__global__");
      if (g && g.count > 0) g.count -= 1;
      return { ...perTool, scope: "tool", toolName };
    }
    return {
      allowed: true,
      scope: "ok",
      toolName,
      limit: perTool.limit,
      remaining: perTool.remaining,
      resetAt: perTool.resetAt,
      retryAfterMs: 0,
      globalRemaining: global.remaining,
    };
  }

  snapshot() {
    const now = Date.now();
    const entries = [];
    for (const [key, bucket] of this.buckets.entries()) {
      if (bucket.resetAt > now) {
        entries.push({
          key,
          count: bucket.count,
          resetAt: new Date(bucket.resetAt).toISOString(),
        });
      }
    }
    return {
      windowMs: this.windowMs,
      maxRequests: this.maxRequests,
      maxPerTool: this.maxPerTool,
      activeBuckets: entries,
    };
  }
}
