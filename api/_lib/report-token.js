// api/_lib/report-token.js — the one-time token that proves a caller of
// /api/generate-report is the browser that just submitted that lead.
// /api/submit-lead stores only the SHA-256 of the token (lead_report_tokens);
// the raw token goes back to that browser and nowhere else.
import { randomBytes, createHash } from 'node:crypto'

export const REPORT_TOKEN_TTL_MS = 60 * 60 * 1000 // 1 hour

// Services whose contact-form submissions get an automation report
// (src/components/Contact.jsx sends these values).
export const REPORT_SERVICES = ['AI Automation', 'All Three']

// Per-connection caps on issuing tokens in /api/submit-lead — tighter than the
// report limits in generate-report-core.js. Over the cap the lead is still
// saved; it just gets no automatic report.
export const TOKEN_ISSUE_LIMITS = [
  { bucket: 'report-token:ip:1h', limit: 3, windowSec: 3600 },
  { bucket: 'report-token:ip:1d', limit: 5, windowSec: 86400 },
]

export function newReportToken() {
  return randomBytes(32).toString('base64url')
}

export function hashReportToken(token) {
  return createHash('sha256').update(String(token)).digest('hex')
}

// A token as issued: 43 base64url characters. Anything else is refused before
// it reaches the database.
export function isWellFormedReportToken(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isUuid(v) {
  return typeof v === 'string' && UUID_RE.test(v)
}
