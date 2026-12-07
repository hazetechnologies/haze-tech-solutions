// api/_lib/social-audit-core.js — the spend and access rules for the public
// free social-audit lead magnet (security findings F-0241, F-0242).
//
// /api/start-social-audit stays public (it is the lead magnet), but every
// accepted call inserts a social_audits row and starts a paid AI audit
// (gpt-4o-mini vision + Instagram/YouTube API quota), so it is capped durably:
//   - per connection (IP), per hour and per day,
//   - per audited handle per day (the same account can't be re-audited in a loop),
//   - site-wide per day (the hard ceiling on spend).
// All limits run BEFORE any side effect (lead row, confirmation email, n8n
// nurture webhook, audit row, paid run), and fail closed when the limiter errors.
//
// /api/social-audit-status/:id used to return the full report to anyone who
// held the audit UUID. Now the start call issues a random view token (only its
// SHA-256 is stored, in social_audit_view_tokens) and returns it to the browser
// that started the audit; the status call needs that token or an admin bearer.
//
// No env reads and no package imports: everything external comes in `deps`,
// so the rules are testable under a bare `deno test`.
import { hashReportToken, isUuid, isWellFormedReportToken, newReportToken } from './report-token.js'

// Real demand: 3 audits in total since launch (2026-05-01, all on launch day),
// so these leave >100x headroom for genuine leads while bounding the worst case.
export const SOCIAL_AUDIT_LIMITS = {
  // One person might retry once after a typo; a third audit in an hour is not a lead.
  perIpHour: { bucket: 'social-audit:ip:1h', limit: 2, windowSec: 3600 },
  // Shared office/NAT IPs still get a few per day.
  perIpDay: { bucket: 'social-audit:ip:1d', limit: 4, windowSec: 86400 },
  // The same IG/YT account: one audit plus one retry per day.
  perHandleDay: { bucket: 'social-audit:handle:1d', limit: 2, windowSec: 86400 },
  // Hard ceiling on paid runs from rotating IPs: 25 gpt-4o-mini vision calls
  // (+1 retry each) a day is cents-to-low-dollars, and well inside the YouTube
  // Data API daily quota and the Instagram Business Discovery rate limit.
  // The Edge Function runs each social_audits row at most once
  // (generate-social-audit/lib/claim-audit.ts), so these caps are the ceiling.
  globalDay: { bucket: 'social-audit:global:1d', limit: 25, windowSec: 86400 },
}

export const VIEW_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days: the lead can come back to the report
export const MAX_INPUTS_BYTES = 8000

const PLATFORMS = ['instagram', 'youtube']
const reply = (status, json) => ({ status, json })

function limitReply(outcome) {
  if (outcome === 'limited') {
    return reply(429, { error: 'rate_limited', message: 'Too many audit requests. Please try again tomorrow, or contact us directly.' })
  }
  return reply(503, { error: 'unavailable', message: 'The free audit is unavailable right now. Please try again later.' })
}

/**
 * Canonical form of a handle so "@Foo", "foo", "https://instagram.com/foo/" and
 * "youtube.com/@Foo?si=x" all count against the same per-handle budget.
 */
export function normalizeHandle(raw) {
  let s = String(raw ?? '').trim().toLowerCase()
  s = s.replace(/^https?:\/\//, '').replace(/^(www\.|m\.)/, '')
  s = s.replace(/^(instagram\.com|youtube\.com|youtu\.be)\//, '')
  s = s.replace(/^(c|channel|user)\//, '')
  s = s.split(/[?#]/)[0].replace(/\/+$/, '').replace(/^@+/, '')
  return s.slice(0, 120)
}

/** The self handles being audited, as `platform:handle` subjects for the limiter. */
export function auditedHandles(inputs) {
  const platforms = (inputs && typeof inputs.platforms === 'object' && inputs.platforms) || {}
  const out = []
  for (const p of PLATFORMS) {
    const self = platforms[p]?.self
    if (typeof self !== 'string') continue
    const h = normalizeHandle(self)
    if (h) out.push(`${p}:${h}`)
  }
  return out
}

/**
 * @param {object} args
 * @param {object} args.body   parsed request body ({ inputs, ref })
 * @param {string} args.ip     caller IP (api/_lib/rate-limit.js clientIp)
 * @param {object} args.deps
 *   checkLimits(limits[]) -> { outcome: 'ok'|'limited'|'error' }
 *   resolveLead(inputs, ref) -> lead id | null (best-effort; may create a lead + send emails)
 *   insertAudit(leadId, inputs) -> audit id | null
 *   saveViewToken(auditId, tokenHash, expiresAtIso) -> boolean
 *   markFailed(auditId, message) -> void
 *   invokeAudit(auditId) -> void (starts the paid run)
 *   now() -> ms timestamp (optional)
 * @returns {Promise<{ status: number, json: object }>}
 */
export async function handleStartSocialAudit({ body, ip, deps }) {
  const b = body && typeof body === 'object' ? body : {}
  const inputs = b.inputs
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) {
    return reply(400, { error: 'bad_request', message: 'inputs required' })
  }
  let size = Infinity
  try { size = JSON.stringify(inputs).length } catch { /* circular or unserialisable */ }
  if (size > MAX_INPUTS_BYTES) return reply(413, { error: 'too_large', message: 'inputs too large' })

  const handles = auditedHandles(inputs)
  if (handles.length === 0) {
    return reply(400, { error: 'bad_request', message: 'at least one platform with a self handle is required' })
  }

  // Every limit runs before any side effect. Per-IP first (a flood from one
  // connection stops there), then per-handle, then the site-wide ceiling.
  const r = await deps.checkLimits([
    { ...SOCIAL_AUDIT_LIMITS.perIpHour, subject: ip },
    { ...SOCIAL_AUDIT_LIMITS.perIpDay, subject: ip },
    ...handles.map((h) => ({ ...SOCIAL_AUDIT_LIMITS.perHandleDay, subject: h })),
    { ...SOCIAL_AUDIT_LIMITS.globalDay, subject: 'all' },
  ])
  if (r.outcome !== 'ok') return limitReply(r.outcome)

  // A client-supplied lead_id is ignored: a public caller must not be able to
  // attach an audit to someone else's lead.
  let leadId = null
  try { leadId = await deps.resolveLead(inputs, b.ref) } catch (e) { console.error('[social-audit] lead resolve failed (non-fatal):', e?.message || e) }

  const auditId = await deps.insertAudit(leadId, inputs)
  if (!auditId) return reply(500, { error: 'insert_failed', message: 'Could not start your audit' })

  const token = newReportToken()
  const now = typeof deps.now === 'function' ? deps.now() : Date.now()
  const saved = await deps.saveViewToken(auditId, hashReportToken(token), new Date(now + VIEW_TOKEN_TTL_MS).toISOString())
  if (!saved) {
    // Nobody could ever view this report, so don't pay for it.
    try { await deps.markFailed(auditId, 'view token could not be stored') } catch { /* best-effort */ }
    return reply(503, { error: 'unavailable', message: 'The free audit is unavailable right now. Please try again later.' })
  }

  try { await deps.invokeAudit(auditId) } catch (e) { console.error('[social-audit] invoke failed:', e?.message || e) }
  return reply(200, { audit_id: auditId, view_token: token })
}

/**
 * @param {object} args
 * @param {string} args.id        audit id from the URL
 * @param {string} args.token     X-Audit-Token header value
 * @param {boolean} args.isAdmin  true only when the wrapper verified an admin bearer token
 * @param {object} args.deps
 *   verifyViewToken(auditId, tokenHash) -> true | false | null (null = lookup failed)
 *   loadAudit(auditId) -> row | null
 */
export async function handleSocialAuditStatus({ id, token, isAdmin = false, deps }) {
  if (!isUuid(id)) return reply(400, { error: 'bad_request', message: 'id required' })
  if (!isAdmin) {
    if (!isWellFormedReportToken(token)) {
      return reply(401, { error: 'unauthorized', message: 'This audit can only be viewed from the browser that requested it.' })
    }
    const ok = await deps.verifyViewToken(id, hashReportToken(token))
    if (ok === null) return reply(503, { error: 'unavailable', message: 'Audit status is unavailable right now.' })
    if (!ok) return reply(403, { error: 'forbidden', message: 'This audit link is invalid or has expired.' })
  }

  const row = await deps.loadAudit(id)
  if (!row) return reply(404, { error: 'not_found', message: 'not found' })

  // Sanitized: never return raw_data, inputs, or the full report JSON.
  return reply(200, {
    status: row.status,
    progress_message: row.progress_message,
    report_markdown: row.status === 'completed' ? row.report_markdown : null,
    error: row.status === 'failed' ? row.error : null,
    updated_at: row.updated_at,
  })
}
