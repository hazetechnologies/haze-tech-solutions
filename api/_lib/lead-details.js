// api/_lib/lead-details.js — the three optional detail blocks HAZECEO shows on a
// lead or customer (C:\repos\_hzc\lead-details-contract.md):
//   source       — where the visitor first came from (first-touch cookie hz_src)
//   request      — what they asked for (form, one-line summary, ≤15 plain fields)
//   subscription — what they bought, built only from the Stripe event object
//
// Pure functions, no Node imports: src/lib/firstTouch.js imports
// buildFirstTouch() from here so the browser and the server share one parser.

export const SOURCE_COOKIE = 'hz_src'
export const SOURCE_MAX_AGE_S = 90 * 24 * 60 * 60
const MAX = 300
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']
// Query parameter → the ad network recorded. Only the TYPE is kept, never the value.
const CLICK_IDS = { gclid: 'gclid', gbraid: 'gclid', wbraid: 'gclid', fbclid: 'fbclid', msclkid: 'msclkid', ttclid: 'ttclid', li_fat_id: 'li_fat_id' }
export const CLICK_ID_TYPES = ['gclid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id']
const OWN_HOST = /(^|\.)hazetechsolutions\.com$/i

// Control characters and line breaks become single spaces; objects are refused.
const oneLine = (v) => [...String(v)].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('').replace(/\s+/g, ' ').trim()
const clean = (v, max = MAX) => (v == null || typeof v === 'object' || typeof v === 'function' ? '' : oneLine(v).slice(0, max))

// Free text is scrubbed of number shapes that could be sensitive: card numbers
// (13-19 digits), SSNs, bare 9+ digit runs (routing / account numbers) and
// birth-date-shaped dates (years 1900-2009). Phone numbers with separators and
// ordinary recent dates survive.
const CARD_LIKE = /\b\d(?:[ -]?\d){12,18}\b/g
const SSN_LIKE = /\b\d{3}[- ]\d{2}[- ]\d{4}\b/g
const LONG_DIGITS = /\b\d{9,}\b/g
const BIRTH_YEAR = '(?:19\\d{2}|200\\d)'
const BIRTH_DATE = new RegExp(`\\b(?:${BIRTH_YEAR}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}[-/.]\\d{1,2}[-/.]${BIRTH_YEAR})\\b`, 'g')
export const scrubSensitive = (s) => String(s)
  .replace(CARD_LIKE, '[number removed]').replace(SSN_LIKE, '[number removed]')
  .replace(LONG_DIGITS, '[number removed]').replace(BIRTH_DATE, '[date removed]')
const scrub = scrubSensitive

// http(s) only, reduced to origin + path (no query, hash or credentials).
function cleanUrl(v, max = MAX) {
  const s = clean(v, 2000)
  if (!s) return ''
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return (u.origin + u.pathname).slice(0, max)
  } catch { return '' }
}

// Record ids and tokens in a path (/audit/<uuid>, a sign or reset link) could
// identify the visitor, so any id-shaped segment becomes ":id": UUIDs, and
// token-shaped segments (16+ characters that are digit-heavy or mixed-case
// base64-like), all-digit ids and email addresses. Slugs like
// /blog/top-10-seo-tips-for-2026 stay.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function isIdSegment(seg) {
  if (!seg) return false
  if (UUID.test(seg) || /^\d{4,}$/.test(seg) || seg.includes('@')) return true
  if (!/^[A-Za-z0-9_-]{16,}$/.test(seg)) return false
  const digits = (seg.match(/\d/g) || []).length
  return digits / seg.length >= 0.3 || (/[a-z]/.test(seg) && /[A-Z]/.test(seg) && digits > 0)
}
const idFreePath = (p) => p.split('/').map((seg) => {
  let dec = seg
  try { dec = decodeURIComponent(seg) } catch { /* keep raw */ }
  return isIdSegment(dec) ? ':id' : seg
}).join('/')

// A same-site path; only the utm_* query parameters survive (a first visit can
// be a reset or sign link whose query carries a token, or a click id value).
function cleanPath(v, max = MAX) {
  const s = clean(v, 2000)
  if (!s.startsWith('/') || s.startsWith('//')) return ''
  try {
    const u = new URL(s, 'https://landing.invalid')
    if (u.host !== 'landing.invalid') return ''
    const keep = new URLSearchParams()
    for (const k of UTM_KEYS) { const p = u.searchParams.get(k); if (p) keep.set(k, p.slice(0, 100)) }
    const q = keep.toString()
    return (idFreePath(u.pathname) + (q ? `?${q}` : '')).slice(0, max)
  } catch { return '' }
}

function cleanIso(v) {
  if (v == null || typeof v === 'object') return ''
  const t = typeof v === 'number' ? v : Date.parse(String(v))
  if (!Number.isFinite(t) || t < Date.UTC(2020, 0, 1) || t > Date.now() + 366 * 86400_000) return ''
  return new Date(t).toISOString()
}

/** Browser side: the first-touch record for this page view. */
export function buildFirstTouch({ href, referrer, now = Date.now() } = {}) {
  let u
  try { u = new URL(href) } catch { return null }
  const src = {}
  for (const k of UTM_KEYS) { const v = clean(u.searchParams.get(k), 100); if (v) src[k] = v }
  const ref = cleanUrl(referrer, 200)
  if (ref) {
    const host = new URL(ref).host
    if (host !== u.host && !OWN_HOST.test(host)) src.referrer = ref
  }
  const landing = cleanPath(u.pathname + u.search, 200)
  if (landing) src.landing_page = landing
  for (const [param, type] of Object.entries(CLICK_IDS)) {
    if (u.searchParams.has(param)) { src.click_id = type; break }
  }
  src.first_seen = new Date(now).toISOString()
  return src
}

/** Server side: whitelist and cap a source object from an untrusted cookie. Null when empty. */
export function sanitizeSource(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  for (const k of UTM_KEYS) { const v = clean(raw[k]); if (v) out[k] = v }
  const ref = cleanUrl(raw.referrer)
  if (ref && !OWN_HOST.test(new URL(ref).host)) out.referrer = ref
  const landing = cleanPath(raw.landing_page)
  if (landing) out.landing_page = landing
  if (CLICK_ID_TYPES.includes(raw.click_id)) out.click_id = raw.click_id
  const seen = cleanIso(raw.first_seen)
  if (seen) out.first_seen = seen
  return Object.keys(out).length ? out : null
}

/** The hz_src cookie from a raw Cookie header, sanitized. Null on absence or junk. */
export function sourceFromCookieHeader(header) {
  if (typeof header !== 'string' || !header) return null
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i < 0 || part.slice(0, i).trim() !== SOURCE_COOKIE) continue
    try { return sanitizeSource(JSON.parse(decodeURIComponent(part.slice(i + 1).trim()))) } catch { return null }
  }
  return null
}

/** True when the request carries the Global Privacy Control signal (`Sec-GPC: 1`). */
export function hasGpcSignal(req) {
  const v = req?.headers?.['sec-gpc']
  return String(Array.isArray(v) ? v[0] : v ?? '').trim() === '1'
}

// Every send path reads the cookie through here, so a GPC opt-out means no
// `source` block anywhere.
export const sourceFromRequest = (req) => (hasGpcSignal(req) ? null : sourceFromCookieHeader(req?.headers?.cookie))

// Field names that must never be forwarded, whatever their value.
const SENSITIVE_KEY = /ssn|social_?security|birth|(^|_)dob(_|$)|passw|(^|_)pin(_|$)|card|cvv|cvc|bank|routing|account_?(no|num)|iban|credit_?score|fico|licen[cs]e|passport|id_?doc|tax_?id|(^|_)ein(_|$)/i

/** { form, summary, fields } → the request block (≤15 plain-text fields). Null when empty. */
export function buildRequest(raw) {
  if (!raw || typeof raw !== 'object') return null
  const out = {}
  const form = clean(raw.form, 60)
  if (form) out.form = form
  const summary = scrub(clean(raw.summary))
  if (summary) out.summary = summary
  const fields = {}
  let n = 0
  if (raw.fields && typeof raw.fields === 'object') {
    for (const [k, v] of Object.entries(raw.fields)) {
      if (n >= 15) break
      const key = clean(k, 60)
      if (!key || SENSITIVE_KEY.test(key.replace(/[\s-]+/g, '_'))) continue
      const val = scrub(clean(v))
      if (!val) continue
      fields[key] = val
      n++
    }
  }
  if (n) out.fields = fields
  return Object.keys(out).length ? out : null
}

// ── Haze Tech Solutions request shapes ──────────────────────────────────────

const AUDIT_SCORES = ['overall_score', 'perf_score', 'seo_score', 'mobile_score', 'security_score', 'cro_score']

/** A saved `leads` row from /api/submit-lead (contact form or website audit) → request. */
export function leadFormRequest(row = {}) {
  const isAudit = row.source === 'audit'
  const site = row.website || row.url
  const fields = {
    service: row.service_interest, industry: row.industry, website: site, goals: row.goals,
    repetitive_task: row.repetitive_task, payment_process: row.payment_process,
    vendor_process: row.vendor_process, referral_code: row.ref_code_raw,
  }
  if (isAudit) for (const k of AUDIT_SCORES) if (row[k] != null) fields[k] = row[k]
  return {
    form: isAudit ? 'audit' : 'contact',
    summary: isAudit
      ? `Website audit${site ? ` for ${site}` : ''}${row.overall_score != null ? `, overall score ${row.overall_score}` : ''}`
      : `${row.service_interest || 'General enquiry'}${row.business_name ? ` for ${row.business_name}` : ''}`,
    fields,
  }
}

/** A new account created at checkout → request (what they were about to buy). */
export function checkoutRequest(plans = [], { referralCode } = {}) {
  const list = plans.filter(Boolean)
  const names = list.map((p) => [p.products?.name, p.name].filter(Boolean).join(' – ')).filter(Boolean)
  const cycle = list[0]?.billing_cycle
  const total = list.reduce((t, p) => (p.price != null && Number.isFinite(Number(p.price)) ? t + Number(p.price) : t), 0)
  return {
    form: 'checkout',
    summary: `Started checkout: ${names.join(', ') || 'a plan'}${cycle ? ` (${cycle})` : ''}`,
    fields: {
      items: names.join(', '), billing_cycle: cycle, item_count: list.length > 1 ? list.length : undefined,
      listed_price: total > 0 ? `$${total.toFixed(2)}` : undefined, referral_code: referralCode,
    },
  }
}

const STATUSES = ['active', 'trialing', 'past_due', 'canceled', 'paid_once', 'incomplete', 'unpaid', 'paused']

/** Whitelist and cap a subscription block. Null when empty. */
export function sanitizeSubscription(raw) {
  if (!raw || typeof raw !== 'object') return null
  const out = {}
  for (const k of ['plan', 'product']) { const v = scrub(clean(raw[k])); if (v) out[k] = v }
  if (STATUSES.includes(raw.status)) out.status = raw.status
  const amount = Number(raw.amount)
  if (raw.amount != null && raw.amount !== '' && Number.isFinite(amount) && amount >= 0) out.amount = Math.round(amount * 100) / 100
  const cur = clean(raw.currency, 10).toLowerCase()
  if (/^[a-z]{3}$/.test(cur)) out.currency = cur
  const interval = clean(raw.interval, 20)
  if (interval) out.interval = interval
  for (const k of ['started_at', 'trial_ends_at', 'canceled_at']) { const v = cleanIso(raw[k]); if (v) out[k] = v }
  return Object.keys(out).length ? out : null
}

const fromUnix = (s) => (Number.isFinite(s) && s > 0 ? s * 1000 : undefined)

/** A Stripe Subscription object (already in hand — no API call) → subscription block. */
export function subscriptionFromStripe(sub, { plan } = {}) {
  if (!sub || typeof sub !== 'object') return null
  const items = Array.isArray(sub.items?.data) ? sub.items.data : []
  const cents = items.reduce((t, i) => t + (Number(i?.price?.unit_amount) || 0) * (Number(i?.quantity) || 1), 0)
  return sanitizeSubscription({
    plan: plan || items.map((i) => i?.price?.nickname).filter(Boolean).join(' + '),
    status: sub.status,
    amount: items.length ? cents / 100 : undefined,
    currency: items[0]?.price?.currency || sub.currency,
    interval: items[0]?.price?.recurring?.interval,
    started_at: fromUnix(sub.start_date ?? sub.created),
    trial_ends_at: fromUnix(sub.trial_end),
    canceled_at: fromUnix(sub.canceled_at),
  })
}

/** A one-off paid purchase (checkout session or invoice) → subscription block. */
export function oneTimePurchase({ amountCents, currency, product, paidAt } = {}) {
  return sanitizeSubscription({
    status: 'paid_once', interval: 'once', product,
    amount: Number.isFinite(amountCents) ? amountCents / 100 : undefined,
    currency, started_at: fromUnix(paidAt),
  })
}
