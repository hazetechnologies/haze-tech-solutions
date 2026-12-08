// api/_lib/hazeceo.js — forwards a real sign-up / lead / purchase to HAZECEO
// (the owner's business console) as a signed server-to-server event.
// Protocol: hazeceo docs/inbound-events.md ("Websites"): POST JSON
// {id, event, data}; X-Haze-Signature: v1=hex(HMAC-SHA256(secret, "v1:<ts>:<body>")).
//
// Never throws and never slows a visitor down for long: skipped entirely when
// HAZECEO_SECRET / HAZECEO_SOURCE are unset, 3 s timeout, every failure is
// swallowed with a one-line log that carries no personal data.
import { createHmac } from 'node:crypto'

export const HAZECEO_EVENTS_URL = 'https://www.hazeceo.com/api/events/inbound'
export const HAZECEO_TIMEOUT_MS = 3000

// The only fields HAZECEO reads for a lead/customer, each capped to one short line.
const FIELD_LIMITS = { lead_id: 100, name: 120, email: 200, phone: 40, company: 200, message: 1500, page: 300 }

export function signHazeceo(secret, timestamp, body) {
  return createHmac('sha256', secret).update(`v1:${timestamp}:${body}`).digest('hex')
}

// Event ids: 1-100 printable characters, no spaces (HAZECEO dedupes on them).
export function hazeceoEventId(prefix, recordId) {
  return `${prefix}-${String(recordId)}`.replace(/[^\x21-\x7e]/g, '').slice(0, 100)
}

// Control characters and line breaks become single spaces.
const oneLine = (v) => [...String(v)].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('').replace(/\s+/g, ' ').trim()

// Only the whitelisted fields, trimmed, single-line, capped; empty ones dropped.
export function hazeceoData(fields = {}) {
  const data = {}
  for (const [k, max] of Object.entries(FIELD_LIMITS)) {
    const v = fields[k]
    if (v == null) continue
    const s = oneLine(v).slice(0, max)
    if (s) data[k] = s
  }
  return data
}

// A page URL without its query string / fragment (those can carry tokens).
export function hazeceoPage(url) {
  if (!url) return undefined
  try {
    const u = new URL(String(url))
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    return `${u.origin}${u.pathname}`
  } catch { return undefined }
}

export function buildHazeceoBody(event, id, fields) {
  return JSON.stringify({ id, event, data: hazeceoData(fields) })
}

// event: 'new_lead' | 'new_customer'. Returns 'skipped' | 'sent' | 'failed'.
export async function sendToHazeceo(event, id, fields, opts = {}) {
  const env = opts.env || process.env
  const secret = env.HAZECEO_SECRET
  const source = env.HAZECEO_SOURCE
  if (!secret || !source || !id) return 'skipped'
  const doFetch = opts.fetch || fetch
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? HAZECEO_TIMEOUT_MS)
  try {
    const body = buildHazeceoBody(event, id, fields)
    const timestamp = String(Math.floor((opts.now ? opts.now() : Date.now()) / 1000))
    const res = await doFetch(HAZECEO_EVENTS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Haze-Source': source,
        'X-Haze-Timestamp': timestamp,
        'X-Haze-Signature': `v1=${signHazeceo(secret, timestamp, body)}`,
      },
      body,
      signal: ctrl.signal,
    })
    if (!res.ok) {
      console.warn(`hazeceo ${event} not accepted: ${res.status}`)
      return 'failed'
    }
    return 'sent'
  } catch (e) {
    console.warn(`hazeceo ${event} send failed: ${e?.name === 'AbortError' ? 'timeout' : 'network'}`)
    return 'failed'
  } finally {
    clearTimeout(timer)
  }
}
