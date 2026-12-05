// api/_lib/generate-report-core.js — the access and spend rules for the public
// /api/generate-report endpoint (security finding F-0110).
//
// The endpoint calls OpenAI (paid) and writes automation_reports with the
// service role, so a caller must prove it may do that for THIS lead:
//   - a signed-in admin (Bearer token checked by the wrapper), or
//   - the one-time report token /api/submit-lead returned to the browser that
//     created the lead. It is consumed atomically, so it works once.
// On top of that: durable per-IP, per-lead and site-wide limits, and a lead
// that already has a report is refused unless an admin asks.
// The report is built from the lead row in the database, never from the
// request body, so the caller cannot stuff the paid prompt.
//
// No env reads and no package imports: everything external comes in `deps`,
// so the rules are testable under a bare `deno test`.
import { hashReportToken, isUuid, isWellFormedReportToken } from './report-token.js'

export const REPORT_LIMITS = {
  perIpHour: { bucket: 'report:ip:1h', limit: 5, windowSec: 3600 },
  perIpDay: { bucket: 'report:ip:1d', limit: 10, windowSec: 86400 },
  perLeadDay: { bucket: 'report:lead:1d', limit: 3, windowSec: 86400 },
  globalDay: { bucket: 'report:global:1d', limit: 100, windowSec: 86400 },
}

const reply = (status, json) => ({ status, json })

function limitReply(outcome) {
  if (outcome === 'limited') {
    return reply(429, { error: 'rate_limited', message: 'Too many report requests. Try again later.' })
  }
  return reply(503, { error: 'unavailable', message: 'Report generation is unavailable right now.' })
}

/**
 * @param {object} args
 * @param {object} args.body      parsed request body ({ lead_id, report_token })
 * @param {string} args.ip        caller IP (api/_lib/rate-limit.js clientIp)
 * @param {boolean} args.isAdmin  true only when the wrapper verified an admin bearer token
 * @param {object} args.deps
 *   checkLimits(limits[]) -> { outcome: 'ok'|'limited'|'error' }
 *   reportExists(leadId) -> true | false | null (null = lookup failed)
 *   consumeToken(leadId, tokenHash) -> boolean (atomic: unused, unexpired, matching)
 *   releaseToken(leadId, tokenHash) -> void (undo a consume when nothing was spent)
 *   loadLead(leadId) -> lead row | null
 *   getOpenAiConfig() -> { apiKey, model }
 *   buildMessages(lead) -> OpenAI messages
 *   callOpenAi({ apiKey, model, messages, distinctId }) -> report text | null
 *   saveReport(leadId, report) -> boolean
 * @returns {Promise<{ status: number, json: object }>}
 */
export async function handleGenerateReport({ body, ip, isAdmin = false, deps }) {
  const b = body && typeof body === 'object' ? body : {}
  const leadId = b.lead_id
  if (!isUuid(leadId)) return reply(400, { error: 'bad_request', message: 'lead_id is required' })
  const token = b.report_token
  if (!isAdmin && !isWellFormedReportToken(token)) {
    return reply(401, { error: 'unauthorized', message: 'A valid report token is required' })
  }

  // Per-IP limits first, and counted even when the token turns out to be wrong.
  if (!isAdmin) {
    const r = await deps.checkLimits([
      { ...REPORT_LIMITS.perIpHour, subject: ip },
      { ...REPORT_LIMITS.perIpDay, subject: ip },
    ])
    if (r.outcome !== 'ok') return limitReply(r.outcome)
  }

  const exists = await deps.reportExists(leadId)
  if (exists === null) return limitReply('error')
  if (exists && !isAdmin) {
    return reply(409, { error: 'report_exists', message: 'A report already exists for this lead' })
  }

  let tokenHash = null
  if (!isAdmin) {
    tokenHash = hashReportToken(token)
    const ok = await deps.consumeToken(leadId, tokenHash)
    if (!ok) return reply(403, { error: 'forbidden', message: 'Report token is invalid, expired or already used' })
  }
  const release = async () => {
    if (!tokenHash) return
    try { await deps.releaseToken(leadId, tokenHash) } catch { /* best-effort */ }
  }

  // Per-lead and site-wide caps come after the token check, so strangers
  // spraying bad tokens cannot use up the budget meant for real leads.
  const r2 = await deps.checkLimits([
    { ...REPORT_LIMITS.perLeadDay, subject: leadId },
    { ...REPORT_LIMITS.globalDay, subject: 'all' },
  ])
  if (r2.outcome !== 'ok') { await release(); return limitReply(r2.outcome) }

  const lead = await deps.loadLead(leadId)
  if (!lead) { await release(); return reply(404, { error: 'not_found', message: 'Lead not found' }) }

  const { apiKey, model } = await deps.getOpenAiConfig()
  if (!apiKey) {
    await release()
    return reply(500, { error: 'config_error', message: 'OpenAI API key not configured. Go to Admin → Settings to add it.' })
  }

  let report
  try {
    report = await deps.callOpenAi({ apiKey, model, messages: deps.buildMessages(lead), distinctId: leadId })
  } catch (e) {
    console.error('[generate-report] OpenAI call failed:', e?.message || e)
    report = null
  }
  // Nothing usable came back: let the same browser retry (still inside its limits).
  if (!report) { await release(); return reply(502, { error: 'generation_failed', message: 'Failed to generate report' }) }

  const saved = await deps.saveReport(leadId, report)
  if (!saved) return reply(500, { error: 'save_failed', message: 'Report generated but could not be saved' })
  return reply(200, { success: true })
}
