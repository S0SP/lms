import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { config } from '@/config/unifiedConfig';

let redis: Redis | null = null;

if (config.upstash.redisRestUrl && config.upstash.redisRestToken) {
  redis = new Redis({
    url: config.upstash.redisRestUrl,
    token: config.upstash.redisRestToken,
  });
}

type RateLimitWindow = `${number} ms` | `${number} s` | `${number} m` | `${number} h` | `${number} d`;

interface FallbackRecord {
  count: number;
  resetTime: number;
}

const WINDOW_UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

function parseWindowMs(window: RateLimitWindow): number {
  const match = window.trim().match(/^(\d+)\s*(ms|s|m|h|d)$/);
  if (!match) return 10_000;
  const value = Number(match[1]);
  const unit = match[2];
  return value * (WINDOW_UNIT_MS[unit] ?? 1_000);
}

// Global fallback memory cache if Redis is not configured
const fallbackCache = new Map<string, FallbackRecord>();
const MAX_FALLBACK_ENTRIES = 10_000;
let lastPruneAt = 0;

function pruneExpiredEntries(now: number): void {
  if (now - lastPruneAt < 60_000 && fallbackCache.size < MAX_FALLBACK_ENTRIES) {
    return;
  }
  lastPruneAt = now;
  for (const [key, record] of fallbackCache.entries()) {
    if (now > record.resetTime) {
      fallbackCache.delete(key);
    }
  }
  // If still above cap after pruning expired entries, evict oldest entries
  while (fallbackCache.size >= MAX_FALLBACK_ENTRIES) {
    const oldestKey = fallbackCache.keys().next().value;
    if (oldestKey === undefined) break;
    fallbackCache.delete(oldestKey);
  }
}

/**
 * Creates a standard IP-based rate limiter using Upstash.
 * Uses a sliding window by default.
 * @param requests Number of allowed requests
 * @param window Window duration e.g. "10 s", "1 m"
 */
export const getRateLimiter = (requests: number, window: RateLimitWindow = '10 s') => {
  if (redis) {
    return new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(requests, window),
      analytics: true,
      prefix: '@upstash/ratelimit',
    });
  }

  const windowMs = parseWindowMs(window);

  // Fallback in-memory rate limiter (useful for local development without Redis)
  return {
    limit: async (identifier: string) => {
      const now = Date.now();
      pruneExpiredEntries(now);

      const cacheKey = `${window}:${identifier}`;
      const existing = fallbackCache.get(cacheKey);
      const record: FallbackRecord =
        existing && now <= existing.resetTime
          ? { count: existing.count + 1, resetTime: existing.resetTime }
          : { count: 1, resetTime: now + windowMs };

      fallbackCache.set(cacheKey, record);

      return {
        success: record.count <= requests,
        limit: requests,
        remaining: Math.max(0, requests - record.count),
        reset: record.resetTime,
      };
    },
  };
};

// Common limiters
export const apiLimiter = getRateLimiter(20, '10 s'); // 20 requests per 10 seconds
export const authLimiter = getRateLimiter(5, '1 m'); // 5 requests per minute for auth routes
