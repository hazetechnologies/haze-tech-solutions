// api/_lib/rate-limit.js — durable, DB-backed rate limits for public endpoints.
//
// Backed by public.api_rate_limit_hit() (supabase/migrations/2026_12_05_paid_endpoint_limits.sql):
// a sliding-window counter whose check-and-insert runs under an advisory lock,
// so it holds across serverless instances and concurrent requests.
//
// No env reads and no imports here, so it stays testable under a bare `deno test`.

// The caller's IP. Vercel overwrites these headers with the real client IP (a
// client can't spoof them); x-vercel-forwarded-for survives a proxy in front.
// Same rule as api/website.js?action=sms-optin.
export function clientIp(req) {
  const h = req?.headers || {}
  const raw = h['x-vercel-forwarded-for'] || h['x-forwarded-for'] || h['x-real-ip'] || ''
  const ip = String(Array.isArray(raw) ? raw[0] : raw).split(',')[0].trim().slice(0, 64)
  return ip || 'unknown'
}

/**
 * Record one hit against (bucket, subject) if it is under `limit` hits in the
 * last `windowSec` seconds.
 * @returns {Promise<'ok'|'limited'|'error'>} — 'error' means the limiter itself
 *   failed (e.g. the migration is not applied). Callers that spend money must
 *   treat 'error' as a refusal (fail closed).
 */
export async function hitRateLimit(sb, { bucket, subject, limit, windowSec }) {
  try {
    const { data, error } = await sb.rpc('api_rate_limit_hit', {
      p_bucket: String(bucket).slice(0, 80),
      p_subject: String(subject || 'unknown').slice(0, 200),
      p_limit: limit,
      p_window_seconds: windowSec,
    })
    if (error) {
      console.error(`[rate-limit] ${bucket}:`, error.message || error)
      return 'error'
    }
    if (data === true) return 'ok'
    if (data === false) return 'limited'
    console.error(`[rate-limit] ${bucket}: unexpected result`, data)
    return 'error'
  } catch (e) {
    console.error(`[rate-limit] ${bucket}:`, e?.message || e)
    return 'error'
  }
}

/**
 * Check several limits in order; stops at the first one that is not 'ok'.
 * Note: hits recorded by earlier limits in the list are kept (a refused
 * request still counts against the earlier, usually per-IP, limits).
 * @returns {Promise<{ outcome: 'ok'|'limited'|'error', bucket?: string }>}
 */
export async function checkRateLimits(sb, limits) {
  for (const l of limits) {
    const outcome = await hitRateLimit(sb, l)
    if (outcome !== 'ok') return { outcome, bucket: l.bucket }
  }
  return { outcome: 'ok' }
}
