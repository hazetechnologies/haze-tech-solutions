// api/_lib/hazeceo.js — forwards a real sign-up / lead / purchase to HAZECEO
// (the owner's business console) as a signed server-to-server event.
// Protocol: hazeceo docs/inbound-events.md ("Websites"): POST JSON
// {id, event, data}; X-Haze-Signature: v1=hex(HMAC-SHA256(secret, "v1:<ts>:<body>")).
//
// Never throws and never slows a visitor down for long: skipped entirely when
// HAZECEO_SECRET / HAZECEO_SOURCE are unset, 3 s timeout, every failure is
// swallowed with a one-line log that carries no personal data.
import { createHmac } from 'node:crypto'
import { buildRequest, sanitizeSource, sanitizeSubscription, scrubSensitive } from './lead-details.js'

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

const CARD_LIKE = /\b\d(?:[ -]?\d){12,18}\b/g

// Only the whitelisted fields, trimmed, single-line, capped; empty ones dropped.
export function hazeceoData(fields = {}) {
  const data = {}
  for (const [k, max] of Object.entries(FIELD_LIMITS)) {
    const v = fields[k]
    if (v == null) continue
    const line = oneLine(v)
    // Free text: drop anything shaped like a card number (13-19 digits).
    const s = (k === 'message' ? scrubSensitive(line.replace(CARD_LIKE, '[number removed]')) : line).slice(0, max)
    if (s) data[k] = s
  }
  // Optional detail blocks (lead-details contract), each re-sanitized here so
  // no caller can forward an unchecked object.
  const source = sanitizeSource(fields.source)
  if (source) data.source = source
  const request = buildRequest(fields.request)
  if (request) data.request = request
  const subscription = sanitizeSubscription(fields.subscription)
  if (subscription) data.subscription = subscription
  return data
}

// HAZECEO accepts up to 16 KB of `data`. Character caps don't bound UTF-8
// bytes, so if the body is still too big the optional blocks are dropped,
// least important first; the core lead fields always go.
export const HAZECEO_MAX_BODY_BYTES = 15 * 1024
const byteLength = (s) => new TextEncoder().encode(s).length

export function buildHazeceoBody(event, id, fields) {
  const data = hazeceoData(fields)
  let body = JSON.stringify({ id, event, data })
  for (const drop of [() => { if (data.request) delete data.request.fields }, () => { delete data.request }, () => { delete data.source }, () => { delete data.subscription }, () => { if (data.message) data.message = data.message.slice(0, 300) }]) {
    if (byteLength(body) <= HAZECEO_MAX_BODY_BYTES) break
    drop()
    body = JSON.stringify({ id, event, data })
  }
  return body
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

// ── Public website chatbot leads ─────────────────────────────────────────────

const PLAUSIBLE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const isPlausibleEmail = (v) => typeof v === 'string' && v.length <= 200 && PLAUSIBLE_EMAIL.test(v.trim())

// Our own staff addresses (same rule as the sibling sites) and the reserved
// test domains (RFC 2606 / 6761), which can never be a real person, are not leads.
const RESERVED_TEST_DOMAIN = /(^|\.)(example\.(com|net|org)|[^.]+\.(test|example|invalid|localhost))$/
export function isInternalEmail(email) {
  if (!email) return false
  const domain = (String(email).trim().toLowerCase().split('@')[1] ?? '').replace(/\.$/, '')
  return domain === 'hazetechsolutions.com' || domain.endsWith('.hazetechsolutions.com') || RESERVED_TEST_DOMAIN.test(domain)
}

// A brake on the PUBLIC chat endpoint, which anybody can script with fresh
// session ids: at most CHAT_LEADS_PER_IP forwarded leads per IP and
// CHAT_LEADS_PER_INSTANCE per server instance in an hour. In memory, so it is
// a brake on scripted abuse rather than an exact quota; HAZECEO's own per-app
// limits sit behind it. The lead is still saved locally either way - this only
// gates the forward.
export const CHAT_LEADS_PER_IP = 3
export const CHAT_LEADS_PER_INSTANCE = 30
const CHAT_WINDOW_MS = 60 * 60_000
const chatByIp = new Map()
let chatAll = []

export function chatLeadForwardAllowed(ip, now = Date.now()) {
  const cutoff = now - CHAT_WINDOW_MS
  chatAll = chatAll.filter((t) => t > cutoff)
  const key = String(ip || 'unknown')
  const mine = (chatByIp.get(key) ?? []).filter((t) => t > cutoff)
  if (mine.length >= CHAT_LEADS_PER_IP || chatAll.length >= CHAT_LEADS_PER_INSTANCE) {
    chatByIp.set(key, mine)
    return false
  }
  mine.push(now)
  chatByIp.set(key, mine)
  chatAll.push(now)
  if (chatByIp.size > 5000) {
    chatByIp.forEach((v, k) => { if (v.every((t) => t <= cutoff)) chatByIp.delete(k) })
  }
  return true
}

export function __resetChatLeadBrakeForTests() {
  chatByIp.clear()
  chatAll = []
}

// Forward a chat lead that is ALREADY saved (leadId = its stored row id) as
// `new_lead`, id `chat-lead-<leadId>` so a retry is a HAZECEO duplicate.
// Staff addresses are skipped before the brake, so they never use it up.
// Returns 'skipped' | 'limited' | 'sent' | 'failed'. Never throws.
export async function forwardChatLead(leadId, fields, ip, opts = {}) {
  if (!leadId || !isPlausibleEmail(fields?.email) || isInternalEmail(fields.email)) return 'skipped'
  if (!chatLeadForwardAllowed(ip, opts.now ? opts.now() : Date.now())) return 'limited'
  const { name, email, phone, company, message, page, source, request } = fields
  return sendToHazeceo('new_lead', hazeceoEventId('chat-lead', leadId), { name, email, phone, company, message, page, source, request }, opts)
}
