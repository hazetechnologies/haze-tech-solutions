// api/website.js
// Consolidated router for cross-feature endpoints, dispatched by ?action=.
// Reduces serverless-function count (Hobby plan caps at 12).
// Currently hosts: website-funnel (activate/get-project/intake/start/status),
// brand-kit logo approval (approve-logo), and Stripe billing
// (stripe-checkout/stripe-portal/stripe-send-invoice/public-checkout/portal-checkout).
// The Stripe webhook lives separately (api/stripe-webhook.js) because it
// needs raw body for signature verification.
import { createClient } from '@supabase/supabase-js'
import { requireAdmin } from './_lib/require-admin.js'
import { getStripe, getSetting, siteUrl } from './_lib/stripe.js'
import { emitNotification } from './_lib/notifications.js'
import { REGISTRY } from './_lib/notification-registry.js'
import { sendEmail, wrapHtml } from './_lib/email.js'
import { runOnce as runEmailResponder } from './_lib/email-responder.js'
import { mintResetToken, sendResetEmail } from './_lib/portal-reset.js'
import { mintConfirmToken, sendConfirmEmail } from './_lib/affiliate-confirm.js'
import { validateBrandKitInputs } from './_lib/brand-kit-inputs.js'
import { evaluateBrandKitLimit } from './_lib/brand-kit-limit.js'
import { trackedClaude, extractText } from './_lib/tracked-claude.js'
import { buildBlogPrompt, parseBlogGeneration } from './_lib/blog-generate.js'
import { isSafePublicUrl, htmlToText, buildAutofillPrompt, parseBrandAutofill } from './_lib/brand-autofill.js'
import { r2Configured, buildBlogImageKey, uploadBuffer, slugifyForKey } from './_lib/r2.js'
import {
  vercelConfig, ensureProject, fetchProject, triggerDeployment,
  getDeployment, latestDeployment,
  resolvePreviewUrl, attachDomain, projectDomain, deploymentOutcome,
} from './_lib/vercel.js'
import {
  canDeployFrom, canApproveFrom, canRequestChangesFrom, canAttachDomainFrom,
  requestChangesKeepsStatus, nextFromDeployment, normalizeDomain, normalizeNote,
} from './_lib/website-delivery.js'
// Imported, not restated: this list drifting out of sync with the portal
// picker is what made the flagship template unselectable for ~3 months.
import { isValidTemplateId } from '../src/lib/websiteTemplates.js'
// The text-message program. The consent wording stored with each sign-up is the
// server's copy from here, never what the browser sent.
import { validateSmsOptIn, CONSENT_TEXT, CONSENT_VERSION } from '../src/lib/smsProgram.js'
import { hazeceoEventId, sendToHazeceo } from './_lib/hazeceo.js'
import { checkoutRequest, sourceFromRequest } from './_lib/lead-details.js'
import { createHash } from 'node:crypto'

const EDGE_FN = process.env.SUPABASE_EDGE_FUNCTION_URL
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const APPROVABLE_LOGO_KEYS = ['logo_option_1', 'logo_option_2', 'logo_option_3']

export default async function handler(req, res) {
  const action = (req.query?.action || '').toString()
  switch (action) {
    case 'activate':            return req.method === 'POST' ? activate(req, res)         : methodNotAllowed(res, 'POST')
    case 'get-project':         return req.method === 'GET'  ? getProject(req, res)       : methodNotAllowed(res, 'GET')
    case 'intake':              return req.method === 'POST' ? intake(req, res)           : methodNotAllowed(res, 'POST')
    case 'start':               return req.method === 'POST' ? start(req, res)            : methodNotAllowed(res, 'POST')
    case 'status':              return req.method === 'GET'  ? status(req, res)           : methodNotAllowed(res, 'GET')
    case 'public-config':       return req.method === 'GET'  ? publicConfig(req, res)     : methodNotAllowed(res, 'GET')
    case 'approve-logo':        return req.method === 'POST' ? approveLogo(req, res)      : methodNotAllowed(res, 'POST')
    case 'deploy':              return req.method === 'POST' ? deploySite(req, res)        : methodNotAllowed(res, 'POST')
    case 'deploy-status':       return req.method === 'GET'  ? deployStatus(req, res)      : methodNotAllowed(res, 'GET')
    case 'approve-site':        return req.method === 'POST' ? approveSite(req, res)       : methodNotAllowed(res, 'POST')
    case 'request-changes':     return req.method === 'POST' ? requestChanges(req, res)    : methodNotAllowed(res, 'POST')
    case 'resolve-changes':     return req.method === 'POST' ? resolveChanges(req, res)    : methodNotAllowed(res, 'POST')
    case 'attach-domain':       return req.method === 'POST' ? attachSiteDomain(req, res)  : methodNotAllowed(res, 'POST')
    case 'blog-generate':       return req.method === 'POST' ? blogGenerate(req, res)       : methodNotAllowed(res, 'POST')
    case 'blog-generate-cover': return req.method === 'POST' ? blogGenerateCover(req, res)  : methodNotAllowed(res, 'POST')
    case 'brand-autofill':      return req.method === 'POST' ? brandAutofill(req, res)      : methodNotAllowed(res, 'POST')
    case 'upload-asset':        return req.method === 'POST' ? uploadAsset(req, res)        : methodNotAllowed(res, 'POST')
    case 'download-asset':      return req.method === 'GET'  ? downloadAsset(req, res)    : methodNotAllowed(res, 'GET')
    case 'hsp-proxy':           return req.method === 'POST' ? hspProxy(req, res)         : methodNotAllowed(res, 'POST')
    case 'activate-social':     return req.method === 'POST' ? activateSocial(req, res)   : methodNotAllowed(res, 'POST')
    case 'stripe-checkout':     return req.method === 'POST' ? stripeCheckout(req, res)   : methodNotAllowed(res, 'POST')
    case 'stripe-portal':       return req.method === 'POST' ? stripePortal(req, res)     : methodNotAllowed(res, 'POST')
    case 'stripe-send-invoice': return req.method === 'POST' ? stripeSendInvoice(req, res): methodNotAllowed(res, 'POST')
    case 'stripe-test':         return req.method === 'POST' ? stripeTest(req, res)       : methodNotAllowed(res, 'POST')
    case 'public-checkout':     return req.method === 'POST' ? publicCheckout(req, res)   : methodNotAllowed(res, 'POST')
    case 'portal-checkout':     return req.method === 'POST' ? portalCheckout(req, res)   : methodNotAllowed(res, 'POST')
    case 'public-cart-checkout':return req.method === 'POST' ? publicCartCheckout(req, res): methodNotAllowed(res, 'POST')
    case 'portal-cart-checkout':return req.method === 'POST' ? portalCartCheckout(req, res): methodNotAllowed(res, 'POST')
    case 'portal-social':       return req.method === 'POST' ? portalSocial(req, res)     : methodNotAllowed(res, 'POST')
    case 'start-brand-kit-self': return req.method === 'POST' ? startBrandKitSelf(req, res) : methodNotAllowed(res, 'POST')
    case 'workflow-preview':    return req.method === 'GET'  ? workflowPreview(req, res)  : methodNotAllowed(res, 'GET')
    case 'workflow-types':      return req.method === 'GET'  ? workflowTypes(req, res)    : methodNotAllowed(res, 'GET')
    case 'send-test-email':     return req.method === 'POST' ? sendTestEmail(req, res)    : methodNotAllowed(res, 'POST')
    case 'cron-notify-status':  return req.method === 'GET'  ? cronNotifyStatus(req, res) : methodNotAllowed(res, 'GET')
    case 'cron-admin-digest':   return req.method === 'GET'  ? cronAdminDigest(req, res)  : methodNotAllowed(res, 'GET')
    case 'cron-email-autoresponder': return req.method === 'GET'  ? cronEmailAutoresponder(req, res) : methodNotAllowed(res, 'GET')
    case 'cron-brand-kit-resume':    return req.method === 'GET'  ? cronBrandKitResume(req, res)    : methodNotAllowed(res, 'GET')
    case 'cron-website-deploy-watch': return req.method === 'GET'  ? cronWebsiteDeployWatch(req, res) : methodNotAllowed(res, 'GET')
    case 'email-responder-run-now':  return req.method === 'POST' ? emailResponderRunNow(req, res)   : methodNotAllowed(res, 'POST')
    case 'request-portal-link': return req.method === 'POST' ? requestPortalLink(req, res) : methodNotAllowed(res, 'POST')
    case 'portal-reset':        return req.method === 'POST' ? portalReset(req, res)       : methodNotAllowed(res, 'POST')
    case 'ref-validate':        return req.method === 'GET'  ? refValidate(req, res)       : methodNotAllowed(res, 'GET')
    case 'affiliate-register':  return req.method === 'POST' ? affiliateRegister(req, res) : methodNotAllowed(res, 'POST')
    case 'affiliate-confirm':   return req.method === 'POST' ? affiliateConfirm(req, res)  : methodNotAllowed(res, 'POST')
    case 'affiliate-signup':    return req.method === 'POST' ? affiliateSignup(req, res)   : methodNotAllowed(res, 'POST')
    case 'affiliate-me':        return req.method === 'GET'  ? affiliateMe(req, res)       : methodNotAllowed(res, 'GET')
    case 'affiliate-update-payout': return req.method === 'POST' ? affiliateUpdatePayout(req, res) : methodNotAllowed(res, 'POST')
    case 'affiliate-submit-lead':   return req.method === 'POST' ? affiliateSubmitLead(req, res)  : methodNotAllowed(res, 'POST')
    case 'affiliate-dashboard-data': return req.method === 'GET' ? affiliateDashboardData(req, res) : methodNotAllowed(res, 'GET')
    case 'admin-affiliates-list':    return req.method === 'GET'  ? adminAffiliatesList(req, res)   : methodNotAllowed(res, 'GET')
    case 'admin-commissions-list':   return req.method === 'GET'  ? adminCommissionsList(req, res)  : methodNotAllowed(res, 'GET')
    case 'admin-commission-update':  return req.method === 'POST' ? adminCommissionUpdate(req, res) : methodNotAllowed(res, 'POST')
    case 'sms-optin':           return req.method === 'POST' ? smsOptIn(req, res)          : methodNotAllowed(res, 'POST')
    default:                    return res.status(400).json({ error: 'bad_request', message: 'Unknown or missing action' })
  }
}

// POST ?action=sms-optin — public text-message sign-up from /sms-signup (the
// 10DLC opt-in). Records consent only: it never sends a text, so the form can't
// be used to make us text a stranger's number or run up message charges.
// Abuse limits: a hidden honeypot field, at most 5 sign-ups per IP per hour,
// and a repeat of the same number within a day is acknowledged without a new
// row or a second admin email.
const SMS_OPTIN_PER_IP_PER_HOUR = 5
async function smsOptIn(req, res) {
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Sign-up is unavailable right now. Email hello@hazetechsolutions.com instead.' })
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  // Bots fill every field; people never see this one. Pretend it worked.
  if (typeof body.website === 'string' && body.website.trim()) return res.status(200).json({ ok: true })
  const v = validateSmsOptIn(body)
  if (!v.ok) return res.status(400).json({ error: 'bad_request', message: v.message })

  // Vercel overwrites these with the real client IP (a client can't spoof them,
  // per Vercel's request-headers docs); x-vercel-forwarded-for survives a proxy in front.
  const ipHeader = req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || ''
  const ip = String(Array.isArray(ipHeader) ? ipHeader[0] : ipHeader).split(',')[0].trim().slice(0, 64) || null
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 300) || null
  const sb = createClient(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL, SERVICE_ROLE_KEY)

  // Limit check, duplicate check and insert in one locked step (sms_optin_record),
  // so concurrent requests can't all pass the checks.
  const { data: outcome, error } = await sb.rpc('sms_optin_record', {
    p_name: v.value.name, p_phone: v.value.phone, p_consent_text: CONSENT_TEXT, p_consent_version: CONSENT_VERSION,
    p_ip: ip, p_user_agent: userAgent, p_ip_limit: SMS_OPTIN_PER_IP_PER_HOUR,
  })
  if (error || !['stored', 'duplicate', 'rate_limited'].includes(outcome)) {
    console.error('[sms-optin] record:', error?.message || outcome)
    return res.status(500).json({ error: 'save_failed', message: 'We could not save your sign-up. Try again, or email hello@hazetechsolutions.com.' })
  }
  if (outcome === 'rate_limited') return res.status(429).json({ error: 'rate_limited', message: 'Too many sign-ups from this connection. Try again in an hour.' })
  if (outcome === 'duplicate') return res.status(200).json({ ok: true })
  try { await emitNotification(sb, 'sms.optin', { optin: { name: v.value.name, phone: v.value.phone } }) } catch (e) { console.error('[sms-optin] notify:', e?.message || e) }
  // Forward the new text sign-up to HAZECEO. No row id comes back, so the event id
  // is a hash of the number + day (the same window sms_optin_record dedupes on).
  const smsKey = createHash('sha256').update(String(v.value.phone)).digest('hex').slice(0, 24)
  const hzSmsId = hazeceoEventId('hts-sms', `${smsKey}-${new Date().toISOString().slice(0, 10)}`)
  await sendToHazeceo('new_lead', hzSmsId, {
    lead_id: hzSmsId, name: v.value.name, phone: v.value.phone, message: 'Signed up for text messages',
    page: 'https://www.hazetechsolutions.com/',
    source: sourceFromRequest(req),
    request: { form: 'sms_signup', summary: 'Signed up for text messages' },
  })
  return res.status(200).json({ ok: true })
}

function methodNotAllowed(res, allow) {
  res.setHeader('Allow', allow)
  return res.status(405).json({ error: 'method_not_allowed', message: `${allow} only` })
}

// GET ?action=public-config — non-secret runtime config for the public SPA
// (e.g. the GA4 Measurement ID). Read DB-first from admin_settings so admins
// can set/rotate it from /admin/settings without a redeploy; env is fallback.
async function publicConfig(req, res) {
  let gaMeasurementId = null
  try {
    gaMeasurementId = await getSetting('ga_measurement_id', 'GA_MEASUREMENT_ID')
  } catch {
    gaMeasurementId = process.env.GA_MEASUREMENT_ID || null
  }
  res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  return res.status(200).json({ gaMeasurementId: gaMeasurementId || null })
}

// ─── Affiliate / Referral program ───────────────────────────────────────────

// Resolve the Supabase-session caller from a Bearer token. On failure writes an
// error response and returns null (caller should `return`). Mirrors the inline
// pattern used by intake()/portalSocial().
async function resolveCaller(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!SERVICE_ROLE_KEY) { res.status(500).json({ error: 'config_error', message: 'Service role key not configured' }); return null }
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')
  if (!m) { res.status(401).json({ error: 'unauthorized', message: 'Bearer token required' }); return null }
  let caller, authErr
  try {
    ;({ data: { user: caller }, error: authErr } = await createClient(url, anonKey).auth.getUser(m[1].trim()))
  } catch { res.status(401).json({ error: 'unauthorized', message: 'Token verification failed' }); return null }
  if (authErr || !caller) { res.status(401).json({ error: 'unauthorized', message: 'Invalid token' }); return null }
  return { caller, sb: createClient(url, SERVICE_ROLE_KEY) }
}

// Generate an unambiguous uppercase referral code (no 0/O/1/I). index varies it.
function genRefCode(len = 7) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let s = ''
  for (let i = 0; i < len; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)]
  return s
}

// GET ?action=ref-validate&code=ABC — public. Generic response (no ids) to limit
// code enumeration. The lead-insert path re-validates regardless, so this is UX-only.
async function refValidate(req, res) {
  const code = String(req.query?.code || '').trim()
  res.setHeader('Cache-Control', 'no-store')
  if (!code) return res.status(200).json({ valid: false })
  try {
    const sb = createClient(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL, SERVICE_ROLE_KEY)
    const { data } = await sb.from('affiliates').select('name').ilike('code', code).eq('status', 'active').maybeSingle()
    return res.status(200).json({ valid: !!data, name: data?.name || null })
  } catch {
    return res.status(200).json({ valid: false })
  }
}

// POST ?action=affiliate-register — public self-signup with OUR branded email
// confirmation (not Supabase's). Creates an unconfirmed auth user + emails a
// SafeLinks-safe confirm link. Login is blocked until they confirm.
async function affiliateRegister(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })
  const body = req.body || {}
  const email = String(body.email || '').trim().toLowerCase()
  const password = String(body.password || '')
  const name = body.name ? String(body.name).trim().slice(0, 120) : null
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'bad_request', message: 'A valid email is required' })
  if (password.length < 6) return res.status(400).json({ error: 'bad_request', message: 'Password must be at least 6 characters' })

  const sb = createClient(url, SERVICE_ROLE_KEY)
  const { data: created, error } = await sb.auth.admin.createUser({
    email, password, email_confirm: false,
    user_metadata: name ? { name } : undefined,
  })
  if (error) {
    const msg = (error.message || '').toLowerCase()
    if (error.status === 422 || msg.includes('already') || msg.includes('registered') || msg.includes('exists')) {
      return res.status(409).json({ error: 'exists', message: 'An account with this email already exists. Try logging in, or use “Forgot password”.' })
    }
    return res.status(500).json({ error: 'register_failed', message: error.message })
  }
  const userId = created?.user?.id
  if (!userId) return res.status(500).json({ error: 'register_failed', message: 'User creation returned no id' })

  try {
    const confirmUrl = await mintConfirmToken(sb, userId, email)
    await sendConfirmEmail(email, name, confirmUrl)
  } catch (e) {
    console.error('affiliate confirm email failed:', e?.message || e)
    // The account exists but the email failed — surface so they can retry/contact.
    return res.status(200).json({ ok: true, pending: true, emailWarning: true })
  }
  return res.status(200).json({ ok: true, pending: true })
}

// POST ?action=affiliate-confirm — consume a confirmation token + confirm email.
async function affiliateConfirm(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })
  const token = String((req.body || {}).token || '').trim()
  if (!token) return res.status(400).json({ error: 'bad_request', message: 'token required' })

  const sb = createClient(url, SERVICE_ROLE_KEY)
  const { data: row } = await sb.from('affiliate_confirm_tokens')
    .select('token, user_id, expires_at, used_at').eq('token', token).maybeSingle()
  if (!row || row.used_at || new Date(row.expires_at) < new Date()) {
    return res.status(400).json({ error: 'invalid_or_expired', message: 'This confirmation link is invalid or has expired.' })
  }
  const { error: updErr } = await sb.auth.admin.updateUserById(row.user_id, { email_confirm: true })
  if (updErr) return res.status(500).json({ error: 'confirm_failed', message: updErr.message })
  await sb.from('affiliate_confirm_tokens').update({ used_at: new Date().toISOString() }).eq('token', token)
  return res.status(200).json({ ok: true })
}

// POST ?action=affiliate-signup — the logged-in user becomes an affiliate.
async function affiliateSignup(req, res) {
  const ctx = await resolveCaller(req, res); if (!ctx) return
  const { caller, sb } = ctx
  const body = req.body || {}
  const name = String(body.name || caller.user_metadata?.name || '').trim().slice(0, 120) || (caller.email || '').split('@')[0]
  // Already an affiliate? return it (idempotent-ish)
  const { data: existing } = await sb.from('affiliates').select('id, code, status').eq('user_id', caller.id).maybeSingle()
  if (existing) return res.status(200).json({ affiliate: existing, already: true })

  // Generate a unique code (retry on collision).
  let code = null
  for (let attempt = 0; attempt < 6 && !code; attempt++) {
    const candidate = genRefCode()
    const { data: clash } = await sb.from('affiliates').select('id').ilike('code', candidate).maybeSingle()
    if (!clash) code = candidate
  }
  if (!code) return res.status(500).json({ error: 'code_generation_failed', message: 'Could not generate a referral code' })

  const insert = {
    user_id: caller.id,
    email: caller.email,
    name,
    code,
    status: 'active',
    payout_method: body.payout_method ? String(body.payout_method).slice(0, 60) : null,
    payout_details: body.payout_details && typeof body.payout_details === 'object' ? body.payout_details : null,
  }
  const { data: created, error } = await sb.from('affiliates').insert(insert).select('id, code, status').single()
  if (error) {
    if (error.code === '23505') { // race on unique(user_id) or code
      const { data: raced } = await sb.from('affiliates').select('id, code, status').eq('user_id', caller.id).maybeSingle()
      if (raced) return res.status(200).json({ affiliate: raced, already: true })
    }
    return res.status(500).json({ error: 'signup_failed', message: error.message })
  }
  try {
    await emitNotification(sb, 'affiliate.signup', { affiliate: { id: created.id, name, email: caller.email, code: created.code } })
  } catch (e) { console.error('affiliate.signup notify failed:', e?.message || e) }
  return res.status(200).json({ affiliate: created, already: false })
}

const REF_BASE = 'https://www.hazetechsolutions.com'

// GET ?action=affiliate-me — caller's affiliate profile or 404.
async function affiliateMe(req, res) {
  const ctx = await resolveCaller(req, res); if (!ctx) return
  const { caller, sb } = ctx
  const { data } = await sb.from('affiliates').select('id, code, name, email, status, created_at, payout_method, payout_details').eq('user_id', caller.id).maybeSingle()
  if (!data) return res.status(404).json({ error: 'not_affiliate', message: 'No affiliate profile' })
  return res.status(200).json({ affiliate: { ...data, link: `${REF_BASE}/r/${data.code}` } })
}

// POST ?action=affiliate-update-payout — caller updates their own payout details.
async function affiliateUpdatePayout(req, res) {
  const ctx = await resolveCaller(req, res); if (!ctx) return
  const { caller, sb } = ctx
  const body = req.body || {}
  const patch = {}
  if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim().slice(0, 120)
  if (typeof body.payout_method === 'string') patch.payout_method = body.payout_method.slice(0, 60)
  if (body.payout_details && typeof body.payout_details === 'object') patch.payout_details = body.payout_details
  if (Object.keys(patch).length === 0) return res.status(400).json({ error: 'bad_request', message: 'Nothing to update' })
  const { data, error } = await sb.from('affiliates').update(patch).eq('user_id', caller.id)
    .select('id, name, payout_method, payout_details').single()
  if (error) return res.status(500).json({ error: 'update_failed', message: error.message })
  return res.status(200).json({ affiliate: data })
}

// POST ?action=affiliate-submit-lead — an affiliate enters a referral directly
// from their portal. Creates a lead attributed to them (no link/click needed).
async function affiliateSubmitLead(req, res) {
  const ctx = await resolveCaller(req, res); if (!ctx) return
  const { caller, sb } = ctx
  const { data: aff } = await sb.from('affiliates').select('id, name, email, status').eq('user_id', caller.id).maybeSingle()
  if (!aff) return res.status(404).json({ error: 'not_affiliate', message: 'No affiliate profile' })

  const b = req.body || {}
  const name = String(b.name || '').trim().slice(0, 120)
  const email = String(b.email || '').trim().slice(0, 254)
  if (!name || !email) return res.status(400).json({ error: 'bad_request', message: 'Contact name and email are required' })
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'bad_request', message: 'A valid email is required' })

  const row = {
    name, email,
    business_name: b.business_name ? String(b.business_name).trim().slice(0, 200) : null,
    service_interest: b.service_interest ? String(b.service_interest).trim().slice(0, 100) : null,
    message: b.message ? String(b.message).trim().slice(0, 5000) : null,
    source: 'affiliate-referral',
    referred_by_affiliate_id: aff.id,
  }
  const { data: lead, error } = await sb.from('leads').insert(row).select('id').single()
  if (error) return res.status(500).json({ error: 'insert_failed', message: 'Could not save the referral' })

  try {
    await emitNotification(sb, 'affiliate.lead', {
      affiliate: { name: aff.name, email: aff.email },
      lead: { name, email, business_name: row.business_name, service_interest: row.service_interest, message: row.message },
    })
  } catch (e) { console.error('affiliate.lead notify failed:', e?.message || e) }
  await sendToHazeceo('new_lead', hazeceoEventId('hts-lead', lead.id), {
    name, email, company: row.business_name,
    message: [`Referred by affiliate ${aff.name || ''}`.trim(), row.service_interest, row.message].filter(Boolean).join(' | '),
    page: 'https://www.hazetechsolutions.com/affiliate',
    // Entered by the affiliate in their portal: the browser's cookie is the
    // affiliate's own visit, not the prospect's, so the source is fixed.
    source: { utm_source: 'affiliate', utm_medium: 'referral' },
    request: {
      form: 'affiliate_referral',
      summary: `${row.service_interest || 'Referral'} referred by affiliate ${aff.name || ''}`.trim(),
      fields: { service: row.service_interest, referred_by: aff.name },
    },
  })
  return res.status(200).json({ ok: true, lead: { id: lead.id } })
}

// GET ?action=affiliate-dashboard-data — IDOR-safe: affiliate resolved from token.
async function affiliateDashboardData(req, res) {
  const ctx = await resolveCaller(req, res); if (!ctx) return
  const { caller, sb } = ctx
  const { data: aff } = await sb.from('affiliates').select('id, code, name, status').eq('user_id', caller.id).maybeSingle()
  if (!aff) return res.status(404).json({ error: 'not_affiliate', message: 'No affiliate profile' })

  const [{ count: referrals }, { count: conversions }, { data: comms }] = await Promise.all([
    sb.from('leads').select('id', { count: 'exact', head: true }).eq('referred_by_affiliate_id', aff.id),
    sb.from('clients').select('id', { count: 'exact', head: true }).eq('referred_by_affiliate_id', aff.id),
    sb.from('commissions').select('id, amount_cents, status, created_at, client_id').eq('affiliate_id', aff.id).order('created_at', { ascending: false }),
  ])
  const rows = comms || []
  const sumBy = (s) => rows.filter(c => c.status === s).reduce((t, c) => t + (c.amount_cents || 0), 0)
  const totals = {
    earned_cents: rows.filter(c => c.status !== 'void').reduce((t, c) => t + (c.amount_cents || 0), 0),
    pending_cents: sumBy('pending'),
    approved_cents: sumBy('approved'),
    paid_cents: sumBy('paid'),
  }
  return res.status(200).json({
    affiliate: { code: aff.code, name: aff.name, status: aff.status, link: `${REF_BASE}/r/${aff.code}` },
    stats: { referrals: referrals || 0, conversions: conversions || 0 },
    totals,
    commissions: rows,
  })
}

// GET ?action=admin-affiliates-list — admin only.
async function adminAffiliatesList(req, res) {
  const ctx = await requireAdmin(req, res); if (!ctx) return
  const { adminClient } = ctx
  const { data: affs, error } = await adminClient
    .from('affiliates').select('id, code, name, email, status, created_at').order('created_at', { ascending: false })
  if (error) return res.status(500).json({ error: 'query_failed', message: error.message })
  // Rollup owed/paid per affiliate (single query, aggregate in JS).
  const { data: comms } = await adminClient.from('commissions').select('affiliate_id, amount_cents, status')
  const byAff = {}
  for (const c of comms || []) {
    const b = byAff[c.affiliate_id] || (byAff[c.affiliate_id] = { owed_cents: 0, paid_cents: 0, count: 0 })
    b.count++
    if (c.status === 'paid') b.paid_cents += c.amount_cents || 0
    else if (c.status !== 'void') b.owed_cents += c.amount_cents || 0
  }
  return res.status(200).json({ affiliates: (affs || []).map(a => ({ ...a, ...(byAff[a.id] || { owed_cents: 0, paid_cents: 0, count: 0 }) })) })
}

// GET ?action=admin-commissions-list&status=pending — admin only.
async function adminCommissionsList(req, res) {
  const ctx = await requireAdmin(req, res); if (!ctx) return
  const { adminClient } = ctx
  let query = adminClient
    .from('commissions')
    .select('id, amount_cents, base_amount_cents, status, created_at, approved_at, paid_at, payout_ref, source_table, source_id, affiliate:affiliates(id, name, email, code), client:clients(id, name, email)')
    .order('created_at', { ascending: false })
  const status = String(req.query?.status || '').trim()
  if (['pending', 'approved', 'paid', 'void'].includes(status)) query = query.eq('status', status)
  const { data, error } = await query
  if (error) return res.status(500).json({ error: 'query_failed', message: error.message })
  return res.status(200).json({ commissions: data || [] })
}

// POST ?action=admin-commission-update — { commission_id, action: approve|mark-paid|void, payout_ref? }
async function adminCommissionUpdate(req, res) {
  const ctx = await requireAdmin(req, res); if (!ctx) return
  const { adminClient } = ctx
  const { commission_id, action, payout_ref } = req.body || {}
  if (!commission_id || !action) return res.status(400).json({ error: 'bad_request', message: 'commission_id and action required' })

  const { data: comm } = await adminClient
    .from('commissions').select('id, status, affiliate_id, amount_cents').eq('id', commission_id).maybeSingle()
  if (!comm) return res.status(404).json({ error: 'not_found', message: 'Commission not found' })

  const now = new Date().toISOString()
  let patch = null
  if (action === 'approve' && comm.status === 'pending') patch = { status: 'approved', approved_at: now }
  else if (action === 'mark-paid' && (comm.status === 'approved' || comm.status === 'pending')) {
    patch = { status: 'paid', paid_at: now, payout_ref: payout_ref ? String(payout_ref).slice(0, 200) : null }
    if (!comm.approved_at && comm.status === 'pending') patch.approved_at = now
  }
  else if (action === 'void' && comm.status !== 'paid') patch = { status: 'void' }
  if (!patch) return res.status(409).json({ error: 'invalid_transition', message: `Cannot ${action} a ${comm.status} commission` })

  const { data: updated, error } = await adminClient
    .from('commissions').update(patch).eq('id', commission_id).eq('status', comm.status).select('id, status').single()
  if (error) return res.status(500).json({ error: 'update_failed', message: error.message })

  if (patch.status === 'paid') {
    try {
      const { data: aff } = await adminClient.from('affiliates').select('id, name, email').eq('id', comm.affiliate_id).maybeSingle()
      if (aff) await emitNotification(adminClient, 'commission.paid', { affiliate: aff, amount: (comm.amount_cents / 100).toFixed(2), payout_ref: patch.payout_ref })
    } catch (e) { console.error('commission.paid notify failed:', e?.message || e) }
  }
  return res.status(200).json({ commission: updated })
}

// POST ?action=activate — admin creates a website_projects row
async function activate(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const { adminClient } = ctx

  const { client_id } = req.body || {}
  if (!client_id) return res.status(400).json({ error: 'bad_request', message: 'client_id required' })

  const { data: client, error: clientErr } = await adminClient
    .from('clients').select('id, name, email').eq('id', client_id).maybeSingle()
  if (clientErr) return res.status(500).json({ error: 'db_error', message: clientErr.message })
  if (!client) return res.status(404).json({ error: 'not_found', message: 'Client not found' })

  const { data: existing } = await adminClient
    .from('website_projects').select('id').eq('client_id', client_id).maybeSingle()
  if (existing) {
    return res.status(409).json({ error: 'already_exists', message: 'Website project already activated', project_id: existing.id })
  }

  const { data: created, error: insertErr } = await adminClient
    .from('website_projects').insert({ client_id, status: 'intake_pending' }).select('id').single()
  if (insertErr) return res.status(500).json({ error: 'insert_failed', message: insertErr.message })

  // Ask the client to complete their intake form (email + portal). Best-effort.
  await emitNotification(adminClient, 'website.intake_requested', {
    clientId: client_id,
    clientName: client.name,
    clientEmail: client.email,
  })

  return res.status(200).json({ project_id: created.id })
}

// GET ?action=get-project&client_id=<id> — admin loads a client's website
// project. Reads via the service-role client so it is NOT subject to the
// website_projects RLS (whose only SELECT policy scopes reads to the client
// that OWNS the row). The admin browser owns no client row, so a direct
// browser read returns zero rows — which previously made "Activate" appear to
// do nothing (insert succeeded via service role, re-read via browser RLS came
// back empty). 404 = no project yet (an expected state, not an error).
async function getProject(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const { adminClient } = ctx

  const client_id = (req.query?.client_id || '').toString()
  if (!client_id) return res.status(400).json({ error: 'bad_request', message: 'client_id required' })

  const { data, error } = await adminClient
    .from('website_projects')
    .select('id, client_id, status, progress_message, repo_url, repo_name, error, ai_content, inputs, template_id, updated_at, vercel_project_id, preview_url, live_url, approved_at, website_revisions(id, note, created_at, resolved_at)')
    .eq('client_id', client_id).maybeSingle()
  if (error) return res.status(500).json({ error: 'db_error', message: error.message })
  if (!data) return res.status(404).json({ error: 'not_found', message: 'No website project for this client' })

  return res.status(200).json(data)
}

// GET ?action=workflow-preview&type=<eventType> — admin previews a notification
// workflow: renders the registry templates with sample data so the admin can
// see exactly what each recipient (client/admin) gets, including the email HTML.
const PREVIEW_SAMPLE = {
  client: { id: 'sample-client', name: 'Sample Client', email: 'client@example.com', company: 'Acme Co', product: 'Growth Plan', price: 499 },
  clientId: 'sample-client',
  clientName: 'Sample Client',
  clientEmail: 'client@example.com',
  source: 'admin',
  setPasswordUrl: 'https://www.hazetechsolutions.com/portal/accept-invite#sample-token',
  amount: '499.00',
  planName: 'Growth Plan',
  error: 'Example: scaffold step timed out',
  // Delivery events. Without these the preview renders a button with no href,
  // which looks like a broken template rather than a sample.
  previewUrl: 'https://acme-website-sample.vercel.app',
  liveUrl: 'https://acme.com',
  note: 'Example: can the hero headline mention same-day callouts, and swap the second photo for one of the new van?',
}

// GET ?action=workflow-types — the registry's own event list.
//
// The admin Workflows page carries hand-written labels and descriptions the
// registry does not have, so the catalogue there cannot simply be generated
// from this. What it CAN do is check itself against this list and say so when
// an event exists server-side with no row describing it. A hand-synced list
// that nothing verifies is how this repo shipped a flagship template that
// returned 400 for three months.
async function workflowTypes(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  return res.status(200).json({ types: Object.keys(REGISTRY) })
}

async function workflowPreview(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return

  const type = (req.query?.type || '').toString()
  if (!type || !REGISTRY[type]) {
    return res.status(400).json({ error: 'bad_request', message: 'unknown or missing workflow type' })
  }
  const recipients = REGISTRY[type].map((r) => {
    let c = {}
    try { c = r.render(PREVIEW_SAMPLE) } catch (e) { c = { title: '(render error)', body: e?.message || '' } }
    return {
      audience: r.audience,
      title: c.title || '',
      body: c.body || '',
      link: c.link || null,
      emailSubject: c.emailSubject || null,
      emailHtml: c.emailHtml || null, // null = in-app only (no email for this recipient)
    }
  })
  return res.status(200).json({ type, recipients })
}

// POST ?action=send-test-email — admin sends a test email to verify SMTP and
// preview templates in a real inbox. Body: { to?, type? }. With a workflow
// `type`, sends that workflow's rendered email(s); otherwise a generic SMTP test.
async function sendTestEmail(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return

  const { to, type } = req.body || {}
  const recipient = (to || '').toString().trim()
    || (await getSetting('ADMIN_NOTIFY_EMAIL', 'ADMIN_NOTIFY_EMAIL'))
    || 'info@hazetechsolutions.com'
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient)) {
    return res.status(400).json({ error: 'bad_request', message: 'A valid "to" email is required' })
  }

  // Specific workflow template → send each recipient variant that has an email.
  if (type) {
    if (!REGISTRY[type]) return res.status(400).json({ error: 'bad_request', message: 'unknown workflow type' })
    const results = []
    for (const r of REGISTRY[type]) {
      let c
      try { c = r.render(PREVIEW_SAMPLE) } catch { continue }
      if (!c.emailHtml) continue
      const status = await sendEmail({ to: recipient, subject: `[TEST] ${c.emailSubject || c.title}`, html: c.emailHtml, text: c.body })
      results.push({ audience: r.audience, status })
    }
    if (results.length === 0) {
      return res.status(200).json({ ok: true, sent: false, to: recipient, message: 'This workflow is in-app only (no email to test).' })
    }
    return res.status(200).json({ ok: true, sent: results.some((r) => r.status === 'sent'), to: recipient, results })
  }

  // Generic SMTP connectivity test.
  const status = await sendEmail({
    to: recipient,
    subject: '[TEST] Haze Tech Solutions email is working ✅',
    html: wrapHtml('SMTP test successful ✅', `<p>If you're reading this, your Haze Tech Solutions email (SMTP) is configured correctly — notification emails will send.</p>`),
    text: 'SMTP test successful — your Haze Tech email is configured correctly.',
  })
  // status: 'sent' | 'failed' | 'skipped' (skipped = SMTP not configured)
  return res.status(200).json({ ok: true, sent: status === 'sent', status, to: recipient })
}

// ─── Cron: notification status-watcher + daily admin digest ──────────────────

function requireCron(req, res) {
  const secret = process.env.CRON_SECRET
  const auth = req.headers.authorization || ''
  if (!secret || auth !== `Bearer ${secret}`) { res.status(401).json({ error: 'unauthorized' }); return false }
  return true
}

// status value -> event type, per table. Terminal statuses are set by Supabase
// edge functions (which can't call this code), so a cron watches for the
// transition. notified_status guarantees each transition emits at most once.
const STATUS_EVENTS = {
  website_projects: { done: 'website.done', failed: 'website.failed' },
  brand_kits:       { awaiting_logo_approval: 'brandkit.logos_ready', done: 'brandkit.done' },
}

// GET ?action=cron-notify-status — emit for rows whose status advanced past the
// last-notified value. PostgREST can't compare two columns server-side, so we
// fetch and filter status !== notified_status in JS.
//
// Known v1 limitation: only the CURRENT status is observed, so if a row advances
// through two mapped statuses between 5-min polls (e.g. awaiting_logo_approval
// -> done) only the latest emits. In practice awaiting_logo_approval pauses for
// client approval (hours), so it is reliably caught by a poll.
async function cronNotifyStatus(req, res) {
  if (!requireCron(req, res)) return
  const sb = createClient(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL, SERVICE_ROLE_KEY)
  let emitted = 0
  for (const [table, map] of Object.entries(STATUS_EVENTS)) {
    const { data: rows } = await sb.from(table)
      .select('id, client_id, status, notified_status, clients(name, email)')
      .limit(500)
    for (const row of rows || []) {
      if (!row.status || row.status === row.notified_status) continue
      // Claim the transition atomically before emitting (optimistic CAS on the
      // value we just read) so two overlapping cron runs can't both emit for
      // the same change. This is at-most-once: claim then emit.
      let claim = sb.from(table).update({ notified_status: row.status }).eq('id', row.id)
      claim = row.notified_status == null ? claim.is('notified_status', null) : claim.eq('notified_status', row.notified_status)
      const { data: won } = await claim.select('id')
      if (!won || won.length === 0) continue // another run claimed it first
      const evt = map[row.status]
      if (evt) {
        await emitNotification(sb, evt, {
          clientId: row.client_id,
          clientName: row.clients?.name,
          clientEmail: row.clients?.email,
        })
        emitted++
      }
    }
  }
  return res.status(200).json({ ok: true, emitted })
}

// GET ?action=cron-admin-digest — once-daily rollup email of admin events.
async function cronAdminDigest(req, res) {
  if (!requireCron(req, res)) return
  const sb = createClient(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL, SERVICE_ROLE_KEY)
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const { data: rows } = await sb.from('notifications')
    .select('type, title, created_at')
    .eq('audience', 'admin').gte('created_at', since)
    .order('created_at', { ascending: false }).limit(100)
  if (!rows || rows.length === 0) return res.status(200).json({ ok: true, sent: false })
  const { sendEmail, wrapHtml } = await import('./_lib/email.js')
  const list = rows.map(r => `<li>${new Date(r.created_at).toLocaleString()} — ${r.title}</li>`).join('')
  const adminTo = (await getSetting('ADMIN_NOTIFY_EMAIL', 'ADMIN_NOTIFY_EMAIL')) || 'info@hazetechsolutions.com'
  const status = await sendEmail({ to: adminTo, subject: `Haze Tech daily digest — ${rows.length} events`, html: wrapHtml('Daily digest', `<ul>${list}</ul>`) })
  return res.status(200).json({ ok: true, sent: status === 'sent', count: rows.length })
}

// GET ?action=cron-email-autoresponder — poll the mailbox (IMAP) + new leads and
// send FAQ-aware auto-replies. CRON_SECRET-gated. Spam/notifications/automated
// mail is filtered out and left unread (see api/_lib/email-responder.js).
async function cronEmailAutoresponder(req, res) {
  if (!requireCron(req, res)) return
  const sb = createClient(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL, SERVICE_ROLE_KEY)
  try {
    const result = await runEmailResponder(sb)
    return res.status(200).json({ ok: true, ...result })
  } catch (e) {
    console.error('[cron-email-autoresponder] failed:', e?.message || e)
    return res.status(500).json({ error: 'responder_failed', message: e?.message || String(e) })
  }
}

// POST ?action=email-responder-run-now — admin triggers one responder pass from
// the admin UI (no CRON_SECRET needed). Same logic as the cron.
async function emailResponderRunNow(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  try {
    // fresh: true bypasses the 60s settings cache so a just-saved enable/prompt
    // takes effect on this manual run (the cron path stays cached).
    const result = await runEmailResponder(ctx.adminClient, { fresh: true })
    return res.status(200).json({ ok: true, ...result })
  } catch (e) {
    console.error('[email-responder-run-now] failed:', e?.message || e)
    return res.status(500).json({ error: 'responder_failed', message: e?.message || String(e) })
  }
}

// GET ?action=cron-brand-kit-resume — watchdog. The brand-kit edge function
// generates banners ~2 at a time and self-invokes to continue, but a Supabase
// function invoking ITSELF is unreliable (the parent is killed before the child
// reliably starts), so a kit can stall mid-banners. An EXTERNAL nudge always
// works, so this cron re-fires phase='banners' for any kit that's been
// 'generating' (post logo-approval) with no progress for >2 min. Resume-safe:
// the edge fn skips banners already in the row. Bounded to recent kits so a
// permanently-broken kit isn't nudged forever. CRON_SECRET-gated.
async function cronBrandKitResume(req, res) {
  if (!requireCron(req, res)) return
  const sb = createClient(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL, SERVICE_ROLE_KEY)
  const staleBefore = new Date(Date.now() - 2 * 60 * 1000).toISOString()
  const giveUpBefore = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
  const { data: stuck } = await sb.from('brand_kits')
    .select('id')
    .eq('status', 'generating')
    .not('approved_logo_asset_id', 'is', null) // banner phase (logo already approved)
    .lt('updated_at', staleBefore)             // no progress recently → chain died
    .gt('created_at', giveUpBefore)            // don't nudge ancient/dead kits forever
    .limit(5)
  const nudged = []
  for (const k of stuck || []) {
    try {
      await fetch(`${EDGE_FN}/generate-brand-kit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kit_id: k.id, phase: 'banners' }),
      })
      nudged.push(k.id)
    } catch (e) {
      console.error('[cron-brand-kit-resume] nudge failed for', k.id, e?.message || e)
    }
  }
  return res.status(200).json({ ok: true, nudged })
}

// POST ?action=request-portal-link — public. Body: { email }. If a client with
// that email exists, mint a SafeLinks-safe reset token and email it (Hostinger
// SMTP). Always returns 200 with no detail (no account enumeration).
async function requestPortalLink(req, res) {
  const email = (req.body?.email || '').toString().trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return res.status(400).json({ error: 'bad_request', message: 'A valid email is required' })
  }
  try {
    const sb = createClient(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL, SERVICE_ROLE_KEY)
    // Case-insensitive exact match; escape LIKE wildcards so the email can't be a pattern.
    const escaped = email.replace(/[\\%_]/g, '\\$&')
    const { data: clients } = await sb.from('clients').select('user_id, name, email').ilike('email', escaped).limit(5)
    const client = (clients || []).find((c) => (c.email || '').toLowerCase() === email)
    if (client) {
      const url = await mintResetToken(sb, client.user_id, client.email)
      await sendResetEmail(client.email, client.name, url, { invite: false })
    }
  } catch (e) {
    console.error('[request-portal-link] failed:', e?.message || e)
    // fall through to the same generic response — never reveal account state
  }
  return res.status(200).json({ ok: true })
}

// POST ?action=portal-reset — public. Body: { token, password }. Validates the
// single-use token and sets the user's password via the service role.
async function portalReset(req, res) {
  const token = (req.body?.token || '').toString()
  const password = (req.body?.password || '').toString()
  if (!token || password.length < 8) {
    return res.status(400).json({ error: 'bad_request', message: 'A token and a password of at least 8 characters are required' })
  }
  try {
    const sb = createClient(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL, SERVICE_ROLE_KEY)
    // Atomically CLAIM the token before doing anything with it: mark used_at on a
    // row that is still unused AND unexpired, returning it only if we won the
    // claim. This makes the token truly single-use even under two concurrent
    // POSTs (the previous check-then-update left a race where both could reset).
    const nowIso = new Date().toISOString()
    const { data: claimedRows } = await sb.from('portal_reset_tokens')
      .update({ used_at: nowIso })
      .eq('token', token).is('used_at', null).gt('expires_at', nowIso)
      .select('user_id')
    const claimed = claimedRows?.[0]
    if (!claimed) {
      return res.status(400).json({ error: 'invalid_or_expired', message: 'This link is invalid or has expired. Please request a new one.' })
    }
    // Set the password. On ANY failure — a returned error OR a thrown
    // network/timeout exception — release the claim so the still-unexpired link
    // can be retried; otherwise a transient failure would burn a valid token and
    // lock the user out (the throw path used to fall through to the outer catch,
    // which returned 500 WITHOUT releasing the claim).
    let upErr = null
    try {
      const { error } = await sb.auth.admin.updateUserById(claimed.user_id, { password, email_confirm: true })
      upErr = error
    } catch (e) {
      upErr = e
    }
    if (upErr) {
      await sb.from('portal_reset_tokens').update({ used_at: null }).eq('token', token)
      return res.status(400).json({ error: 'update_failed', message: upErr.message || 'Could not set your password. Please try again.' })
    }
    return res.status(200).json({ ok: true })
  } catch (e) {
    console.error('[portal-reset] failed:', e?.message || e)
    return res.status(500).json({ error: 'internal_error', message: 'Could not set your password. Please try again.' })
  }
}

// POST ?action=intake — client submits intake form
async function intake(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })

  const authHeader = req.headers.authorization
  if (!authHeader) return res.status(401).json({ error: 'unauthorized', message: 'Missing authorization header' })
  const m = /^Bearer\s+(.+)$/i.exec(authHeader)
  if (!m) return res.status(401).json({ error: 'unauthorized', message: 'Bearer token required' })

  const userClient = createClient(url, anonKey)
  const { data: { user: caller }, error: authErr } = await userClient.auth.getUser(m[1].trim())
  if (authErr || !caller) return res.status(401).json({ error: 'unauthorized', message: 'Invalid token' })

  const adminClient = createClient(url, SERVICE_ROLE_KEY)
  const body = req.body || {}
  const { project_id, template_id, domain, business_description, services, pages, color_style_prefs, use_brand_kit } = body
  if (!project_id) return res.status(400).json({ error: 'bad_request', message: 'project_id required' })
  if (!isValidTemplateId(template_id)) {
    return res.status(400).json({ error: 'bad_request', message: 'Invalid template_id' })
  }
  if (!domain || !business_description) {
    return res.status(400).json({ error: 'bad_request', message: 'domain and business_description required' })
  }
  if (!Array.isArray(services) || services.length === 0) {
    return res.status(400).json({ error: 'bad_request', message: 'services must be a non-empty array' })
  }
  if (!Array.isArray(pages) || pages.length === 0) {
    return res.status(400).json({ error: 'bad_request', message: 'pages must be a non-empty array' })
  }

  const { data: project } = await adminClient
    .from('website_projects')
    .select('id, status, client_id, clients!inner(user_id, name)')
    .eq('id', project_id).maybeSingle()
  if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found' })
  if (project.clients.user_id !== caller.id) {
    return res.status(403).json({ error: 'forbidden', message: 'Not your project' })
  }
  if (project.status !== 'intake_pending') {
    return res.status(409).json({ error: 'wrong_status', message: `Project is in status: ${project.status}` })
  }

  const inputs = {
    template_id,
    domain: String(domain).trim(),
    business_description: String(business_description).trim(),
    services: services.map(String),
    pages: pages.map(String),
    color_style_prefs: String(color_style_prefs || '').trim(),
    use_brand_kit: Boolean(use_brand_kit),
  }

  const { error: updErr } = await adminClient
    .from('website_projects')
    .update({ status: 'intake_submitted', template_id, inputs, updated_at: new Date().toISOString() })
    .eq('id', project_id)
  if (updErr) return res.status(500).json({ error: 'update_failed', message: updErr.message })

  // Notify admin that intake is in and the scaffold can be generated. Best-effort.
  await emitNotification(adminClient, 'website.intake_submitted', {
    clientId: project.client_id,
    clientName: project.clients?.name,
  })

  return res.status(200).json({ ok: true })
}

// POST ?action=start — admin triggers the edge-function scaffold
async function start(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const { adminClient } = ctx

  const { project_id } = req.body || {}
  if (!project_id) return res.status(400).json({ error: 'bad_request', message: 'project_id required' })

  const { data: project, error: readErr } = await adminClient
    .from('website_projects').select('id, status').eq('id', project_id).maybeSingle()
  if (readErr) return res.status(500).json({ error: 'db_error', message: readErr.message })
  if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found' })
  if (!['intake_submitted','failed'].includes(project.status)) {
    return res.status(409).json({ error: 'wrong_status', message: `Cannot start scaffold; status is: ${project.status}` })
  }

  await adminClient
    .from('website_projects')
    .update({ status: 'generating', progress_message: 'Starting…', error: null, updated_at: new Date().toISOString() })
    .eq('id', project_id)

  const invoke = await fetch(`${EDGE_FN}/generate-website-scaffold`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ project_id }),
  })
  if (!invoke.ok) {
    const txt = await invoke.text().catch(() => '')
    await adminClient.from('website_projects').update({
      status: 'failed',
      error: `edge invoke failed: ${invoke.status}: ${txt.slice(0, 200)}`,
    }).eq('id', project_id)
    return res.status(500).json({ error: 'invoke_failed', message: 'Edge function invocation failed' })
  }

  return res.status(200).json({ project_id })
}

// GET ?action=status&id=<project_id> — admin polls scaffold progress
async function status(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const { adminClient } = ctx

  const { id } = req.query
  if (!id) return res.status(400).json({ error: 'bad_request', message: 'id required' })

  const { data, error } = await adminClient
    .from('website_projects')
    .select('id, client_id, status, progress_message, repo_url, repo_name, error, ai_content, inputs, template_id, updated_at, vercel_project_id, preview_url, live_url, approved_at, website_revisions(id, note, created_at, resolved_at)')
    .eq('id', id).maybeSingle()
  if (error) return res.status(500).json({ error: 'db_error', message: error.message })
  if (!data) return res.status(404).json({ error: 'not_found', message: 'Project not found' })

  return res.status(200).json(data)
}

// ─── Website delivery: deploy → preview → approve → live ────────────────────
//
// What this closes: the funnel used to end at "status: done, repo created", and
// the client was told "your dev team has your files". These five actions are
// what turn a generated repo into something the person who paid for it can
// look at, ask changes on, approve, and finally point their domain at.
//
// Shape notes that matter:
//  • Every status write is a compare-and-swap on the status we read. Two
//    callers (the admin UI polling and the cron polling) WILL race, and the
//    loser must not also email the client.
//  • `notified_status` is written alongside each status change. The 5-minute
//    cron-notify-status watcher emits events for transitions it finds; these
//    actions emit their own, immediately. Keeping notified_status in step means
//    the watcher sees no pending transition, so a client can never be emailed
//    the same thing twice — and that holds even if someone later adds one of
//    these statuses to STATUS_EVENTS.

const WEBSITE_PROJECT_FIELDS =
  'id, client_id, status, repo_name, repo_url, vercel_project_id, vercel_deployment_id, preview_url, live_url, approved_at, updated_at, clients!inner(name, email, user_id)'

/**
 * Load a website project for a caller who may be the owning client OR an admin,
 * the same dual-audience rule as approve-logo. Writes the error response and
 * returns null on any failure — callers `return` immediately on null.
 *
 * `adminOnly` fails closed when ADMIN_EMAILS is unset, matching requireAdmin:
 * an empty allow-list must not read as "everyone is an admin".
 */
async function websiteProjectCtx(req, res, projectId, { adminOnly = false } = {}) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!SERVICE_ROLE_KEY) {
    res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })
    return null
  }
  const adminEmails = (process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  if (adminOnly && adminEmails.length === 0) {
    res.status(500).json({ error: 'admin_allowlist_empty', message: 'ADMIN_EMAILS env var is not set' })
    return null
  }

  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')
  if (!m) {
    res.status(401).json({ error: 'unauthorized', message: 'Bearer token required' })
    return null
  }
  let caller = null
  try {
    const { data } = await createClient(url, anonKey).auth.getUser(m[1].trim())
    caller = data?.user || null
  } catch (e) {
    console.error('[website-delivery] getUser threw:', e?.message || e)
  }
  if (!caller) {
    res.status(401).json({ error: 'unauthorized', message: 'Invalid token' })
    return null
  }

  const isAdmin = adminEmails.includes((caller.email || '').trim().toLowerCase())
  if (adminOnly && !isAdmin) {
    res.status(403).json({ error: 'forbidden', message: 'Admin access required' })
    return null
  }

  const id = (projectId || '').toString().trim()
  if (!id) {
    res.status(400).json({ error: 'bad_request', message: 'project_id required' })
    return null
  }

  const adminClient = createClient(url, SERVICE_ROLE_KEY)
  const { data: project, error } = await adminClient
    .from('website_projects').select(WEBSITE_PROJECT_FIELDS).eq('id', id).maybeSingle()
  if (error) {
    res.status(500).json({ error: 'db_error', message: error.message })
    return null
  }
  if (!project) {
    res.status(404).json({ error: 'not_found', message: 'Project not found' })
    return null
  }
  if (!isAdmin && project.clients?.user_id !== caller.id) {
    res.status(403).json({ error: 'forbidden', message: 'Not your website project' })
    return null
  }
  return { caller, isAdmin, adminClient, project }
}

function notifyPayload(project, extra = {}) {
  return {
    projectId: project.id,
    clientId: project.client_id,
    clientName: project.clients?.name,
    clientEmail: project.clients?.email,
    ...extra,
  }
}

/**
 * Compare-and-swap a project's status. Returns true only if THIS caller made
 * the change, which is the gate on emitting a notification: a status change
 * someone else already made must not be announced twice.
 */
async function casStatus(adminClient, project, fromStatus, patch) {
  const { data: won, error } = await adminClient
    .from('website_projects')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', project.id).eq('status', fromStatus)
    .select('id')
  if (error) {
    console.error('[website-delivery] status CAS failed:', error.message)
    return false
  }
  return Boolean(won && won.length)
}

/**
 * Close out open change requests and report how many there were.
 *
 * `resolved_at` is what keeps the operator's queue and the client's portal
 * honest about outstanding work, so every path that genuinely services a
 * request has to come through here.
 */
async function resolveOpenRevisions(adminClient, projectId, { ids = null, createdBefore = null } = {}) {
  let q = adminClient.from('website_revisions')
    .update({ resolved_at: new Date().toISOString() })
    .eq('project_id', projectId).is('resolved_at', null)
  if (ids && ids.length) q = q.in('id', ids)
  // A deploy can only have serviced requests that existed when it started. A
  // client can submit a note in the window between the deploy claiming the row
  // and the build finishing, and closing that note would silently drop a
  // request nobody has acted on.
  if (createdBefore) q = q.lt('created_at', createdBefore)
  const { data, error } = await q.select('id')
  if (error) {
    console.error('[website-delivery] resolving revisions failed:', error.message)
    return 0
  }
  return (data || []).length
}

/**
 * Fail a project and tell the admin now rather than at the next cron tick.
 * notified_status is set to 'failed' in the same write so the watcher does not
 * send a second copy of the same bad news.
 */
async function failProject(adminClient, project, fromStatus, reason) {
  const won = await casStatus(adminClient, project, fromStatus, {
    status: 'failed', error: reason, notified_status: 'failed', progress_message: null,
  })
  if (won) await emitNotification(adminClient, 'website.failed', notifyPayload(project, { error: reason }))
  return won
}

/**
 * Record a deploy failure, keeping a live site live.
 *
 * Vercel does not take the previous production build down when a new one fails,
 * so a site with a custom domain is still up. Marking it `failed` would hide
 * the live link in the client's portal and block further change requests over a
 * working site — and that is just as true of a transient error setting the
 * project up as it is of a build that failed to compile.
 *
 * The admin is told either way. The client is told nothing when the site stays
 * live, because nothing about their site changed.
 */
async function recordDeployFailure(adminClient, project, fromStatus, reason) {
  if (project.live_url) {
    const won = await casStatus(adminClient, project, fromStatus, {
      status: 'live', error: reason, progress_message: null, notified_status: 'live',
    })
    if (won) await emitNotification(adminClient, 'website.failed', notifyPayload(project, { error: reason }))
    return { won, status: 'live' }
  }
  return { won: await failProject(adminClient, project, fromStatus, reason), status: 'failed' }
}

// POST ?action=deploy — admin. Creates (or reuses) the Vercel project for this
// site's repo and asks for a production build.
async function deploySite(req, res) {
  const ctx = await websiteProjectCtx(req, res, req.body?.project_id, { adminOnly: true })
  if (!ctx) return
  const { adminClient, project } = ctx

  if (!canDeployFrom(project.status)) {
    return res.status(409).json({ error: 'wrong_status', message: `Cannot deploy from status: ${project.status}` })
  }
  if (!project.repo_name) {
    return res.status(409).json({ error: 'no_repo', message: 'This project has no generated repo yet — generate the scaffold first.' })
  }

  // fresh: true so a token saved seconds ago in /admin/settings is picked up
  // instead of a 60s-cached miss.
  const cfg = await vercelConfig({ fresh: true })
  if (!cfg.configured) {
    return res.status(409).json({
      error: 'vercel_not_configured',
      message: 'Add a Vercel API token under Settings → Website Hosting before deploying.',
    })
  }

  let vp
  try {
    vp = await ensureProject(project.repo_name, cfg)
  } catch (e) {
    const out = await recordDeployFailure(adminClient, project, project.status, `Vercel project setup failed: ${e?.message || e}`)
    return res.status(502).json({ error: 'vercel_failed', message: e?.message || String(e), status: out.status })
  }

  // Claim `deploying` BEFORE asking for the build. A second click then hits
  // canDeployFrom('deploying') === false instead of queueing a second
  // production build of the same repo.
  const claimed = await casStatus(adminClient, project, project.status, {
    status: 'deploying',
    vercel_project_id: vp.id,
    progress_message: 'Building on Vercel…',
    error: null,
    notified_status: 'deploying',
  })
  if (!claimed) {
    return res.status(409).json({ error: 'conflict', message: 'This project changed while you were deploying — reload and try again.' })
  }

  try {
    const dep = await triggerDeployment(vp.id, project.repo_name, cfg, { repoId: vp.repoId })
    // Record WHICH deployment this is. Polling the project's newest deployment
    // instead would read whatever Vercel happens to list first — a build from a
    // git push, or on a redeploy the previous one already sitting at READY,
    // either of which would advance the project and email the client about
    // content that is not what just shipped.
    if (dep.id) {
      await adminClient.from('website_projects')
        .update({ vercel_deployment_id: dep.id }).eq('id', project.id)
    }
    return res.status(200).json({ project_id: project.id, status: 'deploying', vercel_project_id: vp.id, deployment_id: dep.id })
  } catch (e) {
    // The build never started, so there is nothing to poll. Fail now rather than
    // leaving the project in `deploying` for the cron to time out on.
    const out = await recordDeployFailure(adminClient, project, 'deploying', `Could not start the Vercel build: ${e?.message || e}`)
    return res.status(502).json({ error: 'deploy_failed', message: e?.message || String(e), status: out.status })
  }
}

/**
 * Poll the current deployment and advance the project if it finished.
 *
 * Shared by ?action=deploy-status (an admin watching) and the cron (nobody
 * watching). Both can run at once, so the status write is a CAS and the client
 * email only goes out to whichever one won it.
 */
async function advanceDeployment(adminClient, project, cfg) {
  // This guard is load-bearing, not defensive. Below it, `project.updated_at`
  // is guaranteed to be the write that claimed `deploying` — that write is the
  // only thing that sets this status, and it sets updated_at in the same
  // statement. Both callers read the row fresh (deploy-status reads by id, the
  // cron selects on status='deploying'), and no path below writes updated_at
  // unless the status actually changes. Two separate behaviours depend on that:
  // the stalled-alias timeout and the revision cutoff.
  if (project.status !== 'deploying') {
    return { project_id: project.id, status: project.status, changed: false }
  }
  const deployStartedAt = project.updated_at
  if (!project.vercel_project_id) {
    await failProject(adminClient, project, 'deploying', 'No Vercel project is linked to this site.')
    return { project_id: project.id, status: 'failed', changed: true }
  }

  let dep = null
  try {
    // By id when we have one. latestDeployment is only a fallback for rows
    // created before deployment ids were tracked.
    dep = project.vercel_deployment_id
      ? await getDeployment(project.vercel_deployment_id, cfg)
      : await latestDeployment(project.vercel_project_id, cfg)
  } catch (e) {
    // A transient Vercel error must not fail a build that is probably fine.
    // Stay in `deploying`; the next poll decides.
    return { project_id: project.id, status: 'deploying', changed: false, message: `Could not reach Vercel: ${e?.message || e}` }
  }

  const outcome = deploymentOutcome(dep?.state)

  // The production alias only exists once a build has gone live, so it is read
  // after READY and never before.
  let previewConfirmed = false
  let previewUrl = null
  if (outcome === 'ready') {
    let vp = null
    try {
      vp = await fetchProject(project.vercel_project_id, cfg)
    } catch (e) {
      console.error('[website-delivery] project re-read failed:', e?.message || e)
    }
    const resolved = resolvePreviewUrl(vp || { name: project.repo_name })
    previewConfirmed = resolved.confirmed
    previewUrl = resolved.url
  }

  // Measured from the write that set `deploying`. Nothing below updates
  // updated_at unless the status actually changes, so this clock does not reset
  // on every poll — otherwise the stalled-alias timeout could never fire.
  const deployingForMs = Date.now() - new Date(deployStartedAt || Date.now()).getTime()
  const hasLiveDomain = Boolean(project.live_url)
  const next = nextFromDeployment({ outcome, previewConfirmed, deployingForMs, hasLiveDomain })

  if (next.failed) {
    // Nothing was published, so no change request was serviced and the client
    // is told nothing. recordDeployFailure decides whether that means `failed`
    // or a live site that simply did not update.
    const out = await recordDeployFailure(adminClient, project, 'deploying', next.reason)
    return { project_id: project.id, status: out.status, changed: out.won, error: next.reason, inspector_url: dep?.inspectorUrl || null }
  }

  if (next.status === 'live') {
    // A post-launch redeploy that succeeded. The build that just shipped IS
    // what the client's visitors now see, so any request it serviced is done.
    const won = await casStatus(adminClient, project, 'deploying', {
      status: 'live',
      ...(previewUrl ? { preview_url: previewUrl } : {}),
      progress_message: null, error: null, notified_status: 'live',
    })
    let published = 0
    if (won) {
      // Only requests that predate the build it just shipped. See the guard at
      // the top of this function for why deployStartedAt is the deploy's own
      // start and not some earlier transition.
      //
      // One honest wrinkle: this compares updated_at, written from THIS
      // process's clock, against created_at, written by the database's. Skew
      // between them is seconds against a build measured in minutes, and the
      // direction it fails in is the safe one — a request from just before the
      // deploy stays open rather than being silently closed.
      published = await resolveOpenRevisions(adminClient, project.id, { createdBefore: deployStartedAt })
      // Only notify when this deploy actually serviced something. A routine
      // redeploy of a live site is not news, and re-sending "your site is
      // live" for it would train clients to ignore these emails.
      if (published > 0) {
        await emitNotification(adminClient, 'website.changes_published',
          notifyPayload(project, { liveUrl: project.live_url, count: published }))
      }
    }
    return { project_id: project.id, status: 'live', changed: won, resolved: published }
  }

  if (next.status === 'preview_ready') {
    const won = await casStatus(adminClient, project, 'deploying', {
      status: 'preview_ready',
      preview_url: previewUrl,
      progress_message: null,
      error: null,
      notified_status: 'preview_ready',
    })
    if (won) await emitNotification(adminClient, 'website.preview_ready', notifyPayload(project, { previewUrl }))
    return { project_id: project.id, status: 'preview_ready', preview_url: previewUrl, changed: won }
  }

  return {
    project_id: project.id,
    status: 'deploying',
    changed: false,
    message: next.reason || dep?.state || 'Queued on Vercel…',
    inspector_url: dep?.inspectorUrl || null,
  }
}

// GET ?action=deploy-status&id=<project_id> — admin polls the running build.
async function deployStatus(req, res) {
  const ctx = await websiteProjectCtx(req, res, req.query?.id, { adminOnly: true })
  if (!ctx) return
  const cfg = await vercelConfig()
  if (!cfg.configured) {
    return res.status(409).json({ error: 'vercel_not_configured', message: 'No Vercel API token is configured.' })
  }
  return res.status(200).json(await advanceDeployment(ctx.adminClient, ctx.project, cfg))
}

// POST ?action=approve-site — the client signs off on the preview. Callable by
// the owning client (from their portal) or by an admin on their behalf, same as
// approve-logo.
async function approveSite(req, res) {
  const ctx = await websiteProjectCtx(req, res, req.body?.project_id)
  if (!ctx) return
  const { adminClient, project, isAdmin } = ctx

  if (!canApproveFrom(project.status)) {
    return res.status(409).json({ error: 'wrong_status', message: `Nothing to approve — status is: ${project.status}` })
  }

  const now = new Date().toISOString()
  const won = await casStatus(adminClient, project, project.status, {
    status: 'approved', approved_at: now, notified_status: 'approved',
    progress_message: null, error: null,
  })
  if (!won) {
    return res.status(409).json({ error: 'conflict', message: 'This project just changed — reload and try again.' })
  }

  // Close out any open change requests: approving the site is the answer to all
  // of them, and leaving them open would show the operator stale work.
  await resolveOpenRevisions(adminClient, project.id)

  await emitNotification(adminClient, 'website.approved', notifyPayload(project, { byAdmin: isAdmin }))
  return res.status(200).json({ project_id: project.id, status: 'approved', approved_at: now })
}

// POST ?action=request-changes — the client asks for edits.
// Body: { project_id, note }.
async function requestChanges(req, res) {
  const ctx = await websiteProjectCtx(req, res, req.body?.project_id)
  if (!ctx) return
  const { adminClient, project, caller } = ctx

  const { note, error: noteErr } = normalizeNote(req.body?.note)
  if (noteErr) return res.status(400).json({ error: 'bad_request', message: noteErr })

  if (!canRequestChangesFrom(project.status)) {
    return res.status(409).json({ error: 'wrong_status', message: `Changes can't be requested yet — status is: ${project.status}` })
  }

  // The note is recorded first. If the status write then loses a race, the
  // request is still on file — losing a client's words is worse than a status
  // that needs another click.
  const { error: insErr } = await adminClient.from('website_revisions')
    .insert({ project_id: project.id, note, requested_by: caller.id })
  if (insErr) return res.status(500).json({ error: 'db_error', message: insErr.message })

  // A live site keeps its status: there is no per-client staging, so a redeploy
  // updates the site the client's customers see. Saying `changes_requested`
  // would advertise a preview-and-approve cycle that does not run for it.
  let finalStatus = project.status
  if (requestChangesKeepsStatus(project.status)) {
    // No CAS on this path, so nothing has confirmed the row is still `live` —
    // an operator may have started a redeploy since we read it. Re-read rather
    // than echoing back a status that was true a moment ago.
    const { data: fresh } = await adminClient
      .from('website_projects').select('status').eq('id', project.id).maybeSingle()
    finalStatus = fresh?.status || project.status
  } else {
    const won = await casStatus(adminClient, project, project.status, {
      status: 'changes_requested', notified_status: 'changes_requested', progress_message: null,
    })
    if (won) {
      finalStatus = 'changes_requested'
    } else {
      // Lost the race — an admin approved, or a redeploy started, between our
      // read and our write. The note is still a real request and the operator
      // still needs it, so the notification stands. What must NOT stand is
      // telling the caller the project is in a status it is not in.
      const { data: fresh } = await adminClient
        .from('website_projects').select('status').eq('id', project.id).maybeSingle()
      finalStatus = fresh?.status || project.status
    }
  }

  await emitNotification(adminClient, 'website.changes_requested', notifyPayload(project, { note }))
  return res.status(200).json({ project_id: project.id, status: finalStatus, recorded: true })
}

// POST ?action=resolve-changes — admin. Body: { project_id, revision_ids? }.
//
// The escape hatch for requests serviced outside our deploy path: an operator
// pushing straight to the linked repo (Vercel builds it on push, our code never
// runs), or an edit made somewhere that is not content.json at all. Without
// this, those requests stay open forever and the queue stops meaning anything.
async function resolveChanges(req, res) {
  const ctx = await websiteProjectCtx(req, res, req.body?.project_id, { adminOnly: true })
  if (!ctx) return
  const { adminClient, project } = ctx

  // Not while a build is running. The operator may have started the redeploy
  // FOR these requests; closing them now would email the client that their
  // change shipped, and a build that then fails would make that a lie. The
  // deploy watcher resolves them itself when it succeeds.
  if (project.status === 'deploying') {
    return res.status(409).json({
      error: 'wrong_status',
      message: 'A build is running. It closes these itself if it succeeds — wait for it to finish.',
    })
  }

  // Pre-launch the project sits in `changes_requested`, where the portal tells
  // the client we are still working. The email below says the opposite, so the
  // status moves back to the reviewable state or the two contradict each other.
  const target = project.status === 'changes_requested' && project.preview_url
    ? 'preview_ready'
    : project.status

  // Claim the row at the status we read, BEFORE closing anything. The
  // `deploying` check above is a check-then-act: a build starting in between
  // would otherwise let this close requests that build may yet fail to ship,
  // with the client already told they were done. A same-status CAS is a real
  // claim — it matches nothing once another writer has moved the row.
  const claimed = await casStatus(adminClient, project, project.status, {
    status: target,
    ...(target === project.status ? {} : { notified_status: target, progress_message: null }),
  })
  if (!claimed) {
    return res.status(409).json({ error: 'conflict', message: 'This project just changed — reload and try again.' })
  }

  const ids = Array.isArray(req.body?.revision_ids) ? req.body.revision_ids.map(String) : null
  const resolved = await resolveOpenRevisions(adminClient, project.id, { ids })
  if (resolved === 0) {
    return res.status(200).json({ project_id: project.id, resolved: 0, status: target, message: 'Nothing was open.' })
  }

  // Clicking this IS the operator saying the work is done, so the client is
  // told. Staying silent would leave them waiting on something already shipped.
  await emitNotification(adminClient, 'website.changes_published',
    notifyPayload(project, { liveUrl: project.live_url, previewUrl: project.preview_url, count: resolved }))
  return res.status(200).json({ project_id: project.id, resolved, status: target })
}

// POST ?action=attach-domain — admin. Body: { project_id, domain }.
//
// Attaching a domain and a domain resolving are two different events: Vercel
// accepts the domain immediately, but serves the site only once DNS points at
// it. This action is therefore re-runnable — the first call returns the DNS
// records to add, and a later call (after the operator has added them) finds the
// domain verified and takes the site live.
async function attachSiteDomain(req, res) {
  const ctx = await websiteProjectCtx(req, res, req.body?.project_id, { adminOnly: true })
  if (!ctx) return
  const { adminClient, project } = ctx

  const { domain, error: domErr } = normalizeDomain(req.body?.domain)
  if (domErr) return res.status(400).json({ error: 'bad_request', message: domErr })

  if (!canAttachDomainFrom(project.status)) {
    return res.status(409).json({ error: 'wrong_status', message: `Attach a domain after the client approves — status is: ${project.status}` })
  }
  if (!project.vercel_project_id) {
    return res.status(409).json({ error: 'not_deployed', message: 'This site has no Vercel project yet.' })
  }

  const cfg = await vercelConfig({ fresh: true })
  if (!cfg.configured) {
    return res.status(409).json({ error: 'vercel_not_configured', message: 'No Vercel API token is configured.' })
  }

  let state
  try {
    await attachDomain(project.vercel_project_id, domain, cfg)
    state = await projectDomain(project.vercel_project_id, domain, cfg)
  } catch (e) {
    // A domain already in use on another project is the common case here. It is
    // an operator problem, not a project failure, so the project keeps its
    // status and the client is told nothing.
    return res.status(502).json({ error: 'domain_attach_failed', message: e?.message || String(e) })
  }

  if (!state?.verified) {
    // live_url stays unset on purpose: a stored URL shows up in the client's
    // portal, and a link to a domain still pointing at their old host is worse
    // than no link at all.
    return res.status(200).json({
      project_id: project.id, status: project.status, domain, verified: false,
      verification: state?.verification || [],
      message: 'Domain attached. Add the DNS records at the client’s registrar, then run this again to take the site live.',
    })
  }

  const liveUrl = `https://${domain}`
  // "Re-check" on an already-live project reaches the same CAS (live -> live),
  // which succeeds. Without this the operator confirming DNS a second time
  // would send the client another "your site is live" email.
  const alreadyAnnounced = project.status === 'live' && project.live_url === liveUrl
  const won = await casStatus(adminClient, project, project.status, {
    status: 'live', live_url: liveUrl, notified_status: 'live', progress_message: null, error: null,
  })
  if (won && !alreadyAnnounced) {
    await emitNotification(adminClient, 'website.live', notifyPayload(project, { liveUrl }))
  }
  return res.status(200).json({
    project_id: project.id, status: 'live', domain, verified: true, live_url: liveUrl,
    notified: Boolean(won && !alreadyAnnounced),
  })
}

// GET ?action=cron-website-deploy-watch — advance every running build.
//
// Why a cron and not just the admin UI poll: a Vercel build takes minutes, and
// nobody is required to sit on the page while it runs. Without this, a build
// that finished after the operator closed the tab would leave the project stuck
// in `deploying` and the client never emailed.
async function cronWebsiteDeployWatch(req, res) {
  if (!requireCron(req, res)) return
  const cfg = await vercelConfig()
  if (!cfg.configured) return res.status(200).json({ ok: true, configured: false, advanced: 0 })

  const sb = createClient(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL, SERVICE_ROLE_KEY)
  const { data: running } = await sb.from('website_projects')
    .select(WEBSITE_PROJECT_FIELDS).eq('status', 'deploying').limit(20)

  const results = []
  for (const project of running || []) {
    try {
      const out = await advanceDeployment(sb, project, cfg)
      if (out.changed) results.push({ id: project.id, status: out.status })
    } catch (e) {
      console.error('[cron-website-deploy-watch]', project.id, e?.message || e)
    }
  }
  return res.status(200).json({ ok: true, configured: true, advanced: results.length, results })
}

// POST ?action=approve-logo — picks one of the 3 logo variants and triggers
// the banner-generation phase. Callable by:
//   • the client that owns the kit (via /portal/brand-kit), or
//   • any admin in ADMIN_EMAILS (via /admin/clients/<id> → Brand Kit), so the
//     admin can move the flow forward on the client's behalf when needed.
async function approveLogo(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })

  const authHeader = req.headers.authorization
  if (!authHeader) return res.status(401).json({ error: 'unauthorized', message: 'Missing authorization header' })
  const m = /^Bearer\s+(.+)$/i.exec(authHeader)
  if (!m) return res.status(401).json({ error: 'unauthorized', message: 'Bearer token required' })

  const userClient = createClient(url, anonKey)
  const { data: { user: caller }, error: authErr } = await userClient.auth.getUser(m[1].trim())
  if (authErr || !caller) return res.status(401).json({ error: 'unauthorized', message: 'Invalid token' })

  const adminClient = createClient(url, SERVICE_ROLE_KEY)
  const { kit_id, approved_logo_key } = req.body || {}
  if (!kit_id) return res.status(400).json({ error: 'bad_request', message: 'kit_id required' })
  if (!APPROVABLE_LOGO_KEYS.includes(approved_logo_key)) {
    return res.status(400).json({ error: 'bad_request', message: `approved_logo_key must be one of ${APPROVABLE_LOGO_KEYS.join(', ')}` })
  }

  // Verify caller is either an admin OR the client that owns this kit.
  const adminEmails = (process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  const callerEmail = (caller.email || '').trim().toLowerCase()
  const isAdmin = callerEmail && adminEmails.includes(callerEmail)

  const { data: kit } = await adminClient
    .from('brand_kits')
    .select('id, status, client_id, assets, clients!inner(user_id)')
    .eq('id', kit_id).maybeSingle()
  if (!kit) return res.status(404).json({ error: 'not_found', message: 'Brand kit not found' })
  if (!isAdmin && kit.clients.user_id !== caller.id) {
    return res.status(403).json({ error: 'forbidden', message: 'Not your brand kit' })
  }
  if (kit.status !== 'awaiting_logo_approval') {
    return res.status(409).json({ error: 'wrong_status', message: `Kit is in status: ${kit.status}` })
  }
  const approvedRef = (kit.assets?.images || {})[approved_logo_key]
  if (!approvedRef?.public_url) {
    return res.status(409).json({ error: 'logo_missing', message: `Logo asset ${approved_logo_key} is not present in this kit` })
  }

  // Copy the chosen design into logo_primary (the canonical logo used as the
  // banner reference + by downstream consumers), then flip status. Derived marks
  // (icon + monochrome) are generated in the banners phase.
  const mergedAssets = {
    ...(kit.assets || {}),
    images: { ...((kit.assets || {}).images || {}), logo_primary: approvedRef },
  }
  const { error: updErr } = await adminClient
    .from('brand_kits')
    .update({
      approved_logo_asset_id: 'logo_primary',
      assets: mergedAssets,
      status: 'generating',
      progress_message: 'Logo approved — generating banners…',
      error: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', kit_id)
  if (updErr) return res.status(500).json({ error: 'update_failed', message: updErr.message })

  // Fire-and-forget invoke edge function in banners-only mode
  const invoke = await fetch(`${EDGE_FN}/generate-brand-kit`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kit_id, phase: 'banners' }),
  })
  if (!invoke.ok) {
    const txt = await invoke.text().catch(() => '')
    await adminClient.from('brand_kits').update({
      status: 'failed',
      error: `edge invoke failed: ${invoke.status}: ${txt.slice(0, 200)}`,
    }).eq('id', kit_id)
    return res.status(500).json({ error: 'invoke_failed', message: 'Banner-phase invocation failed' })
  }

  return res.status(200).json({ kit_id, approved_logo_key })
}

// POST ?action=blog-generate — admin-gated. Generates a blog article with Claude.
// Body: { topic, keywords?, tone?, length?, category? } → { title, excerpt, content }.
async function blogGenerate(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const { topic, keywords, tone, length, category } = req.body || {}
  if (!topic || !String(topic).trim()) return res.status(400).json({ error: 'bad_request', message: 'topic is required' })
  const apiKey = await getSetting('anthropic_api_key', 'ANTHROPIC_API_KEY')
  if (!apiKey) return res.status(400).json({ error: 'ai_not_configured', message: 'Anthropic API key is not configured' })
  const { system, user } = buildBlogPrompt({ topic: String(topic).trim(), keywords, tone, length, category })
  const { data, status } = await trackedClaude({
    apiKey,
    model: 'claude-sonnet-4-6',
    system,
    messages: [{ role: 'user', content: user }],
    params: { max_tokens: 8000 },
    eventProperties: { surface: 'blog-generate' },
  })
  if (status !== 200) return res.status(502).json({ error: 'ai_failed', message: data?.error || 'AI generation failed' })
  try {
    return res.status(200).json(parseBlogGeneration(extractText(data)))
  } catch (err) {
    return res.status(502).json({ error: 'ai_failed', message: err.message })
  }
}

// POST ?action=brand-autofill — admin-gated. Scrapes a website + reads the logo
// (Claude vision) to pre-fill the brand-kit intake fields.
// Body: { website_url?, logo_url? } → { business_description, industry, audience,
// color_preference, brand_colors{primary,secondary,accent}, imagery_direction,
// tagline_override, cta_override }.
async function brandAutofill(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const website_url = String(req.body?.website_url || '').trim()
  const logo_url = String(req.body?.logo_url || '').trim()
  if (!website_url && !logo_url) return res.status(400).json({ error: 'bad_request', message: 'Provide a website URL or a logo.' })

  // Best-effort scrape (fail-soft). SSRF-guarded, time-bounded, size-capped.
  let siteText = ''
  if (website_url && isSafePublicUrl(website_url)) {
    try {
      let current = website_url
      let resp = null
      for (let hop = 0; hop < 4; hop++) {
        if (!isSafePublicUrl(current)) break  // never fetch an internal address, even via redirect
        const r = await fetch(current, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HazeTechBot/1.0)' },
          signal: AbortSignal.timeout(8000),
          redirect: 'manual',
        })
        if (r.status >= 300 && r.status < 400) {
          const loc = r.headers.get('location')
          if (!loc) break
          current = new URL(loc, current).toString()  // resolve relative redirects; re-validated next loop
          continue
        }
        resp = r
        break
      }
      if (resp && resp.ok) {
        const ct = resp.headers.get('content-type') || ''
        if (/html|text/i.test(ct)) {
          const buf = await resp.arrayBuffer()
          // Cap raw body at 2 MB before decoding to avoid pathological pages.
          const html = new TextDecoder('utf-8').decode(buf.slice(0, 2 * 1024 * 1024))
          siteText = htmlToText(html)
        }
      }
    } catch { /* fail-soft — proceed with the logo */ }
  }
  if (!siteText && !logo_url) return res.status(400).json({ error: 'nothing_to_read', message: 'Could not read that website; upload a logo or use a valid public URL.' })

  const apiKey = await getSetting('anthropic_api_key', 'ANTHROPIC_API_KEY')
  if (!apiKey) return res.status(400).json({ error: 'ai_not_configured', message: 'Anthropic API key is not configured' })

  const { system, user } = buildAutofillPrompt({ siteText, hasLogo: !!logo_url })
  const content = [{ type: 'text', text: user }]
  if (logo_url) content.push({ type: 'image', source: { type: 'url', url: logo_url } })

  const { data, status } = await trackedClaude({
    apiKey,
    model: 'claude-sonnet-4-6',
    system,
    messages: [{ role: 'user', content }],
    params: { max_tokens: 1500 },
    eventProperties: { surface: 'brand-autofill' },
  })
  if (status !== 200) return res.status(502).json({ error: 'ai_failed', message: data?.error || 'AI autofill failed' })
  return res.status(200).json(parseBrandAutofill(extractText(data)))
}

// POST ?action=upload-asset — any logged-in user (admin or portal client) uploads
// an image file (base64) to R2; returns its public URL. Used by the brand-kit
// intake forms to accept a logo from the user's computer.
// Body: { filename, contentType, data } where data is base64 (may be a data: URL).
async function uploadAsset(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  const authHeader = req.headers.authorization || ''
  const m = /^Bearer\s+(.+)$/.exec(authHeader)
  if (!m) return res.status(401).json({ error: 'unauthorized' })
  const userClient = createClient(url, anonKey)
  const { data: { user }, error: authErr } = await userClient.auth.getUser(m[1].trim())
  if (authErr || !user) return res.status(401).json({ error: 'unauthorized' })

  if (!r2Configured()) return res.status(500).json({ error: 'storage_not_configured', message: 'File storage is not configured' })

  const { filename, contentType, data } = req.body || {}
  if (!data || typeof data !== 'string') return res.status(400).json({ error: 'bad_request', message: 'data (base64) is required' })
  const CT_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }
  const ext = CT_EXT[contentType]
  if (!ext) return res.status(400).json({ error: 'bad_request', message: 'Only PNG, JPG, WebP, or GIF images are allowed' })
  const b64 = data.includes(',') ? data.slice(data.indexOf(',') + 1) : data
  let buf
  try { buf = Buffer.from(b64, 'base64') } catch { return res.status(400).json({ error: 'bad_request', message: 'invalid file data' }) }
  if (buf.length === 0) return res.status(400).json({ error: 'bad_request', message: 'empty file' })
  if (buf.length > 3 * 1024 * 1024) return res.status(413).json({ error: 'too_large', message: 'File must be 3 MB or smaller' })
  try {
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const key = `brand-uploads/${ts}-${slugifyForKey(filename || 'logo')}.${ext}`
    const publicUrl = await uploadBuffer({ key, body: buf, contentType })
    return res.status(200).json({ url: publicUrl })
  } catch (err) {
    return res.status(500).json({ error: 'storage_failed', message: err.message })
  }
}

// POST ?action=blog-generate-cover — admin-gated. Generates a cover image with
// OpenAI gpt-image-2 and stores it in R2. Body: { title, category? } → { url }.
async function blogGenerateCover(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const { title, category } = req.body || {}
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'bad_request', message: 'title is required' })
  if (!r2Configured()) return res.status(500).json({ error: 'storage_not_configured', message: 'R2 storage is not configured' })
  const apiKey = await getSetting('openai_api_key', 'OPENAI_API_KEY')
  if (!apiKey) return res.status(400).json({ error: 'ai_not_configured', message: 'OpenAI API key is not configured' })
  const prompt = `A clean, modern, professional blog hero illustration for an article titled "${String(title).trim()}"${category ? ` in the ${category} category` : ''}. Tech / digital-agency aesthetic, abstract and on-brand, vibrant but tasteful. ABSOLUTELY NO text, words, letters, numbers, or logos anywhere in the image.`
  let imgRes
  try {
    imgRes = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-image-2', prompt, size: '1536x1024', n: 1 }),
    })
  } catch {
    return res.status(502).json({ error: 'image_failed', message: 'Image service unreachable' })
  }
  if (!imgRes.ok) {
    const t = await imgRes.text().catch(() => '')
    return res.status(502).json({ error: 'image_failed', message: `Image generation failed (${imgRes.status}): ${t.slice(0, 200)}` })
  }
  const json = await imgRes.json().catch(() => null)
  const b64 = json?.data?.[0]?.b64_json
  if (!b64) return res.status(502).json({ error: 'image_failed', message: 'No image returned by the model' })
  try {
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const url = await uploadBuffer({ key: buildBlogImageKey(String(title).trim(), ts), body: Buffer.from(b64, 'base64'), contentType: 'image/png' })
    return res.status(200).json({ url })
  } catch (err) {
    return res.status(500).json({ error: 'storage_failed', message: err.message })
  }
}

// GET ?action=download-asset&kit_id=…&asset_id=… — proxies a brand-kit asset
// and streams it back with Content-Disposition: attachment. We look up the
// URL from brand_kits.assets.images[asset_id] in the DB rather than accepting
// a raw URL, so:
//   1. There's no open-proxy risk regardless of which R2 bucket the asset
//      lives in (e.g. an admin-supplied existing_logo_url on a different bucket).
//   2. We don't need a hostname allowlist that goes stale as we add buckets.
// Needed because R2's pub-*.r2.dev URLs don't serve CORS and don't include
// Content-Disposition, so the browser ignores the <a download> attribute on
// cross-origin hrefs.
async function downloadAsset(req, res) {
  const kitId = (req.query?.kit_id || '').toString()
  const assetId = (req.query?.asset_id || '').toString()
  if (!kitId || !assetId) {
    return res.status(400).json({ error: 'bad_request', message: 'kit_id and asset_id required' })
  }

  const supabase = createClient(process.env.SUPABASE_URL, SERVICE_ROLE_KEY)
  const { data: row, error } = await supabase
    .from('brand_kits')
    .select('assets')
    .eq('id', kitId)
    .maybeSingle()
  if (error) return res.status(500).json({ error: 'db', message: error.message })
  if (!row)  return res.status(404).json({ error: 'not_found', message: 'kit not found' })

  const ref = row.assets?.images?.[assetId]
  const url = ref?.public_url
  if (!url) return res.status(404).json({ error: 'not_found', message: `asset ${assetId} not on this kit` })

  // Sanitize filename for Content-Disposition.
  const extMatch = url.match(/\.(png|jpe?g|webp|svg)(?:\?|$)/i)
  const ext = extMatch ? extMatch[1].toLowerCase() : 'png'
  const safeAssetId = assetId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'asset'
  const filename = `${safeAssetId}.${ext}`

  let upstream
  try { upstream = await fetch(url) }
  catch (err) { return res.status(502).json({ error: 'bad_gateway', message: `fetch failed: ${err.message}` }) }

  if (!upstream.ok) {
    return res.status(upstream.status).json({ error: 'upstream', message: `source returned ${upstream.status}` })
  }

  // 25 MB guard — brand-kit images shouldn't approach this. Prevents a misconfigured
  // existing_logo_url pointing at a giant file from blowing memory or bandwidth.
  const MAX_BYTES = 25 * 1024 * 1024
  const upstreamLen = parseInt(upstream.headers.get('content-length') || '0', 10)
  if (upstreamLen && upstreamLen > MAX_BYTES) {
    return res.status(413).json({ error: 'too_large', message: `asset is ${upstreamLen} bytes (max ${MAX_BYTES})` })
  }
  const ab = await upstream.arrayBuffer()
  if (ab.byteLength > MAX_BYTES) {
    return res.status(413).json({ error: 'too_large', message: `asset is ${ab.byteLength} bytes (max ${MAX_BYTES})` })
  }

  res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream')
  res.setHeader('Content-Length', ab.byteLength)
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  res.setHeader('Cache-Control', 'private, max-age=0, no-store')
  return res.status(200).end(Buffer.from(ab))
}

// ─── Haze Social Post external-API integration ───────────────────────────

const HSP_BASE = 'https://hazesocialpost.com/api/v1/external'

// POST ?action=hsp-proxy — admin-only proxy for the haze-social-post external
// API. The browser never sees the bearer key. requireAdmin gates every call.
// Body: { path: '/tenants/abc', method: 'GET'|'POST'|..., body?: any }
async function hspProxy(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const { path, method, body } = req.body || {}
  if (typeof path !== 'string' || !path.startsWith('/')) {
    return res.status(400).json({ error: 'bad_request', message: 'path must start with /' })
  }
  const m = (method || 'GET').toUpperCase()
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) {
    return res.status(400).json({ error: 'bad_request', message: `method ${m} not allowed` })
  }
  const apiKey = await getSetting('HSP_EXTERNAL_API_KEY', 'HSP_EXTERNAL_API_KEY')
  if (!apiKey) {
    return res.status(500).json({ error: 'not_configured', message: 'HSP_EXTERNAL_API_KEY not set; paste it in /admin/secrets' })
  }
  const upstream = await fetch(`${HSP_BASE}${path}`, {
    method: m,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: m === 'GET' || m === 'DELETE' ? undefined : JSON.stringify(body ?? {}),
  })
  const text = await upstream.text()
  res.status(upstream.status)
  res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json')
  return res.send(text)
}

// POST ?action=activate-social — one-shot wrapper that creates a sub-tenant
// User on haze-social-post for a client and pushes the latest brand kit.
// Idempotent: a re-activate just re-pushes the brand to the existing sub-tenant.
// Body: { client_id }
async function activateSocial(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const { adminClient } = ctx
  const { client_id } = req.body || {}
  if (!client_id) return res.status(400).json({ error: 'bad_request', message: 'client_id required' })

  const { data: client, error: clientErr } = await adminClient
    .from('clients').select('id, name, email, company, hsp_user_id').eq('id', client_id).single()
  if (clientErr || !client) return res.status(404).json({ error: 'not_found', message: 'client not found' })

  const apiKey = await getSetting('HSP_EXTERNAL_API_KEY', 'HSP_EXTERNAL_API_KEY')
  if (!apiKey) {
    return res.status(500).json({ error: 'not_configured', message: 'HSP_EXTERNAL_API_KEY not set; paste it in /admin/secrets' })
  }

  // 1. Create sub-tenant (or reuse if already activated). The external-API is
  //    idempotent on contact_email but we also short-circuit locally if
  //    hsp_user_id is already set on the client row.
  let tenantId = client.hsp_user_id
  if (!tenantId) {
    const createRes = await fetch(`${HSP_BASE}/tenants`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: client.company || client.name,
        contact_email: client.email,
        hts_client_id: client.id,
      }),
    })
    const createJson = await createRes.json().catch(() => ({}))
    if (!createRes.ok) {
      return res.status(createRes.status).json({ error: 'tenant_create_failed', message: createJson.message || `upstream ${createRes.status}` })
    }
    tenantId = createJson.id
    await adminClient.from('clients').update({ hsp_user_id: tenantId }).eq('id', client.id)
  }

  // 2. Push the latest brand kit (if one exists).
  const { data: kit } = await adminClient
    .from('brand_kits')
    .select('assets, inputs')
    .eq('client_id', client.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (kit?.assets) {
    const a = kit.assets || {}
    const i = kit.inputs || {}
    const brandBody = {
      business_name: i.business_name || client.company || client.name,
      business_description: i.business_description,
      industry: i.industry,
      audience: i.audience,
      vibe: i.vibe,
      voice_tone: a.voice_tone,
      inspirations: i.inspirations,
      color_palette: a.color_palette,
      logo_url: a?.images?.logo_primary?.public_url,
      tagline: a.tagline,
      cta: a.cta,
      bios: a.bios,
      hashtags: a.hashtags,
      content_pillars: a.content_pillars,
      imagery_direction: i.imagery_direction,
      // Discovery data → first-class HSP BrandProfile columns (keywords /
      // businessDescription / websiteUrl) that Haze Creator uses for hashtag
      // grounding + keyword-trend remakes, plus the IG page name / highlight
      // covers for reference.
      keywords: a.keywords,
      instagram_page_name: a.instagram_page_name,
      highlight_covers: a.highlight_covers,
      website_url: i.website_url,
    }
    const brandRes = await fetch(`${HSP_BASE}/tenants/${tenantId}/brand`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(brandBody),
    })
    if (!brandRes.ok) {
      const brandErr = await brandRes.json().catch(() => ({}))
      return res.status(brandRes.status).json({ error: 'brand_push_failed', message: brandErr.message || `upstream ${brandRes.status}`, tenant_id: tenantId })
    }

    // Sync the kit's image assets into the sub-tenant's library (idempotent).
    // Dedupe by URL — multiple logo variants often share one public_url.
    const images = a?.images || {}
    const seen = new Set()
    const libraryAssets = []
    for (const [key, val] of Object.entries(images)) {
      const url = val?.public_url || val?.url
      if (!url || seen.has(url)) continue
      seen.add(url)
      const isBanner = key.startsWith('banner')
      libraryAssets.push({
        url,
        type: 'image',
        description: isBanner ? `Brand banner (${key.replace('banner_', '')})` : `Brand logo (${key.replace('logo_', '').replace(/_/g, ' ')})`,
        tags: ['brand-kit', key],
      })
    }
    if (libraryAssets.length > 0) {
      // Best-effort: a library-sync failure must not fail activation/brand push.
      try {
        await fetch(`${HSP_BASE}/tenants/${tenantId}/assets`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ assets: libraryAssets }),
        })
      } catch (e) {
        console.error('[activate-social] library asset sync failed:', e?.message || e)
      }
    }
  }

  return res.status(200).json({ tenant_id: tenantId, brand_pushed: !!kit?.assets })
}

// POST ?action=portal-social — client-facing, read-mostly bridge to the
// client's OWN haze-social-post sub-tenant. Auth = the logged-in portal client;
// the tenant id is resolved server-side from their clients.hsp_user_id, never
// supplied by the caller. Body: { op, ...args }.
async function portalSocial(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })

  // 1. Authenticate the portal client from their Supabase session.
  const authHeader = req.headers.authorization || ''
  const m = /^Bearer\s+(.+)$/.exec(authHeader)
  if (!m) return res.status(401).json({ error: 'unauthorized' })
  const userClient = createClient(url, anonKey)
  const { data: { user: caller }, error: authErr } = await userClient.auth.getUser(m[1].trim())
  if (authErr || !caller) return res.status(401).json({ error: 'unauthorized' })

  // 2. Resolve THIS caller's client row + its sub-tenant id.
  const admin = createClient(url, SERVICE_ROLE_KEY)
  const { data: client } = await admin
    .from('clients').select('id, hsp_user_id').eq('user_id', caller.id).maybeSingle()
  if (!client) return res.status(403).json({ error: 'forbidden', message: 'no client for this user' })
  if (!client.hsp_user_id) return res.status(409).json({ error: 'not_activated', message: 'social media is not set up for your account yet' })
  const tid = client.hsp_user_id

  // 3. Resolve the integrator key and dispatch a fixed op against the OWN tenant.
  const apiKey = await getSetting('HSP_EXTERNAL_API_KEY', 'HSP_EXTERNAL_API_KEY')
  if (!apiKey) return res.status(500).json({ error: 'not_configured' })

  const { op, query } = req.body || {}
  const q = typeof query === 'string' && query.startsWith('?') ? query : ''
  let path, method
  switch (op) {
    case 'channels':     path = `/tenants/${tid}/connected-platforms`; method = 'GET'; break
    case 'engagement':   path = `/tenants/${tid}/engagement`;          method = 'GET'; break
    case 'plans':        path = `/tenants/${tid}/content-plans`;       method = 'GET'; break
    case 'posts':        path = `/tenants/${tid}/posts${q}`;           method = 'GET'; break
    case 'connect-link': path = `/tenants/${tid}/connect-links`;       method = 'POST'; break
    default: return res.status(400).json({ error: 'bad_request', message: `unknown op ${op}` })
  }

  const upstream = await fetch(`${HSP_BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify({}),
  })
  const text = await upstream.text()
  res.status(upstream.status)
  res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json')
  return res.send(text)
}

// POST ?action=start-brand-kit-self — client-facing self-serve brand kit trigger.
// Auth = logged-in portal client; client_id is resolved server-side. Gated to
// social clients (clients.hsp_user_id) and capped by a per-billing-cycle
// generation limit. Body: { inputs }. Mirrors the admin api/start-brand-kit.js.
async function startBrandKitSelf(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })

  // 1. Authenticate the portal client.
  const authHeader = req.headers.authorization || ''
  const m = /^Bearer\s+(.+)$/.exec(authHeader)
  if (!m) return res.status(401).json({ error: 'unauthorized' })
  const userClient = createClient(url, anonKey)
  const { data: { user: caller }, error: authErr } = await userClient.auth.getUser(m[1].trim())
  if (authErr || !caller) return res.status(401).json({ error: 'unauthorized' })

  // 2. Resolve THIS caller's client row + social-activation gate.
  const admin = createClient(url, SERVICE_ROLE_KEY)
  const { data: client } = await admin
    .from('clients').select('id, company, name, hsp_user_id').eq('user_id', caller.id).maybeSingle()
  if (!client) return res.status(403).json({ error: 'forbidden', message: 'no client for this user' })
  if (!client.hsp_user_id) return res.status(409).json({ error: 'not_activated', message: 'Social media is not set up for your account yet.' })

  // 3. Load this client's kits (newest first) for dedupe + limit.
  const { data: kits } = await admin
    .from('brand_kits').select('id, status, created_at').eq('client_id', client.id)
    .order('created_at', { ascending: false })

  // 4. Dedupe: block while a kit is in flight.
  const IN_FLIGHT = ['pending', 'generating', 'awaiting_logo_approval']
  if ((kits || []).some((k) => IN_FLIGHT.includes(k.status))) {
    return res.status(409).json({ error: 'in_progress', message: 'A brand kit is already being generated.' })
  }

  // 5. Per-cycle limit.
  const limitRaw = await getSetting('brand_kit_cycle_limit', null)
  const parsed = parseInt(limitRaw, 10)
  const limit = Number.isFinite(parsed) ? parsed : 2
  const { periodStart, resetsAt } = await resolveBillingPeriod(admin, client.id)
  const { allowed, used } = evaluateBrandKitLimit({ kits: kits || [], limit, periodStart })
  if (!allowed) {
    return res.status(409).json({
      error: 'limit_reached',
      message: `You've used all ${limit} brand-kit generations for this cycle${resetsAt ? `. Resets on ${new Date(resetsAt).toLocaleDateString()}` : ''}.`,
      used, limit, resets_at: resetsAt,
    })
  }

  // 6. Validate inputs (self-serve is always cold_start).
  const inputs = { ...(req.body?.inputs || {}), path: 'cold_start' }
  const v = validateBrandKitInputs(inputs)
  if (!v.ok) return res.status(400).json({ error: 'invalid_inputs', message: v.error })

  // 7. Insert the kit + fire the edge function (same contract as the admin trigger).
  const { data: row, error: insErr } = await admin
    .from('brand_kits')
    .insert({ client_id: client.id, source_audit_id: null, inputs, status: 'pending', progress_message: 'Queued…' })
    .select('id').single()
  if (insErr) return res.status(500).json({ error: 'db_error', message: insErr.message })

  try {
    const edgeUrl = `${process.env.SUPABASE_EDGE_FUNCTION_URL}/generate-brand-kit`
    const edgeRes = await fetch(edgeUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kit_id: row.id }),
    })
    if (!edgeRes.ok) console.error('start-brand-kit-self edge invoke non-ok:', edgeRes.status, await edgeRes.text())
  } catch (err) {
    console.error('start-brand-kit-self edge invoke failed:', err)
  }
  return res.status(200).json({ kit_id: row.id })
}

// Resolve the client's current billing-period window from their active
// subscription. subscriptions links to plans via stripe_price_id (there is no
// subscription_plan_id column). Falls back to a rolling 30-day window when there
// is no active subscription with a period end.
async function resolveBillingPeriod(admin, clientId) {
  const { data: subs } = await admin
    .from('subscriptions')
    .select('current_period_end, status, stripe_price_id')
    .eq('client_id', clientId)
    .in('status', ['active', 'trialing'])
    .order('current_period_end', { ascending: false })
    .limit(1)
  const sub = subs?.[0]
  if (sub?.current_period_end) {
    const end = new Date(sub.current_period_end)
    let months = 1
    if (sub.stripe_price_id) {
      const { data: plan } = await admin
        .from('subscription_plans').select('billing_cycle').eq('stripe_price_id', sub.stripe_price_id).maybeSingle()
      if (plan?.billing_cycle === 'annual') months = 12
    }
    const start = new Date(end)
    start.setMonth(start.getMonth() - months)
    return { periodStart: start, resetsAt: end.toISOString() }
  }
  const start = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  const resetsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
  return { periodStart: start, resetsAt }
}

// ─── Stripe ──────────────────────────────────────────────────────────────

// POST ?action=stripe-checkout — admin generates a Checkout Session URL for
// a client + plan. Lazily creates a Stripe Customer if missing, writes
// stripe_customer_id back to clients. Returns the Checkout URL for the
// admin to send to the client.
// Body: { client_id, subscription_plan_id }
async function stripeCheckout(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const { adminClient } = ctx

  const { client_id, subscription_plan_id } = req.body || {}
  if (!client_id || !subscription_plan_id) {
    return res.status(400).json({ error: 'bad_request', message: 'client_id and subscription_plan_id required' })
  }

  const { data: client, error: clientErr } = await adminClient
    .from('clients').select('id, name, email, stripe_customer_id').eq('id', client_id).maybeSingle()
  if (clientErr || !client) return res.status(404).json({ error: 'not_found', message: 'Client not found' })

  const { data: plan } = await adminClient
    .from('subscription_plans').select('stripe_price_id, name, billing_cycle').eq('id', subscription_plan_id).maybeSingle()
  if (!plan?.stripe_price_id) {
    return res.status(409).json({ error: 'price_not_synced', message: `Plan "${plan?.name ?? subscription_plan_id}" has no stripe_price_id. Run scripts/sync-stripe-catalog.mjs.` })
  }

  let stripe
  try { stripe = await getStripe() }
  catch (e) { return res.status(500).json({ error: 'stripe_config', message: e.message }) }

  const result = await createCheckoutSession({ adminClient, stripe, client, plan, planId: subscription_plan_id })
  return res.status(200).json(result)
}

// Shared between stripe-checkout (admin), public-checkout (anonymous post-signup),
// and portal-checkout (logged-in client). Lazy-creates the Stripe Customer and
// returns the Checkout Session URL.
async function createCheckoutSession({ adminClient, stripe, client, plan, planId, cancelUrl }) {
  let customerId = client.stripe_customer_id
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: client.email, name: client.name, metadata: { client_id: client.id },
    })
    customerId = customer.id
    await adminClient.from('clients').update({ stripe_customer_id: customerId }).eq('id', client.id)
  }

  // Stripe idempotency key buckets concurrent requests for the same
  // (client, price) into a single Checkout Session. 5-minute window catches
  // double-clicks / multi-tab races (sub-second) without breaking a genuine
  // cancel-and-retry, which typically takes longer than 5 minutes between
  // the user canceling in Stripe Customer Portal and clicking buy again.
  // Stripe Checkout Sessions and idempotency-cache entries both expire at 24h
  // so cross-day retries naturally get fresh sessions.
  const bucket = Math.floor(Date.now() / 300000)
  const idempotencyKey = `checkout-${client.id}-${plan.stripe_price_id}-${bucket}`

  const isOneTime = plan.billing_cycle === 'one-time'
  const session = await stripe.checkout.sessions.create({
    mode: isOneTime ? 'payment' : 'subscription',
    customer: customerId,
    line_items: [{ price: plan.stripe_price_id, quantity: 1 }],
    success_url: `${siteUrl()}/portal/dashboard?checkout=success`,
    cancel_url: cancelUrl || `${siteUrl()}/portal/dashboard?checkout=canceled`,
    metadata: { client_id: client.id, subscription_plan_id: planId },
  }, { idempotencyKey })

  return { url: session.url, customer_id: customerId }
}

// POST ?action=public-checkout — anonymous visitor on /pricing fills a quick
// form (name + email + password + chosen plan). We create the auth user +
// clients row first (so the lead is captured even if they abandon Stripe),
// then return a Stripe Checkout URL. The client can also log into /portal
// immediately with the password they just set.
// Body: { subscription_plan_id, name, email, password, company?, phone? }
async function publicCheckout(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })

  const { subscription_plan_id, name, email, password, company, phone, ref } = req.body || {}
  if (!subscription_plan_id || !name || !email || !password) {
    return res.status(400).json({ error: 'bad_request', message: 'subscription_plan_id, name, email, and password are required' })
  }
  if (String(password).length < 8) {
    return res.status(400).json({ error: 'weak_password', message: 'Password must be at least 8 characters' })
  }

  const adminClient = createClient(url, SERVICE_ROLE_KEY)

  // Validate the plan + pull product. Service role bypasses RLS, so we have to
  // enforce active=true on both the plan AND its product ourselves.
  const { data: plan } = await adminClient
    .from('subscription_plans')
    .select('id, name, billing_cycle, discount_percent, price, stripe_price_id, product_id, active, products:product_id(id, name, base_price, active)')
    .eq('id', subscription_plan_id).maybeSingle()
  if (!plan || !plan.active || !plan.products?.active) {
    return res.status(404).json({ error: 'plan_not_found', message: 'Subscription plan not found or inactive' })
  }
  if (!plan.stripe_price_id) {
    return res.status(409).json({ error: 'price_not_synced', message: `Plan "${plan.name}" has no stripe_price_id yet. Try again later.` })
  }

  // Reject if a client with that email already exists — surface a login prompt instead of duplicating.
  const { data: existing } = await adminClient
    .from('clients').select('id').eq('email', email).maybeSingle()
  if (existing) {
    return res.status(409).json({
      error: 'client_exists',
      message: 'An account with that email already exists. Sign in to add this product to your plan.',
      login_url: '/portal/login',
    })
  }

  // Create the Supabase auth user.
  const { data: authData, error: authErr } = await adminClient.auth.admin.createUser({
    email, password, email_confirm: true,
  })
  if (authErr) {
    return res.status(400).json({ error: 'auth_create_failed', message: authErr.message })
  }

  // Affiliate attribution: a referred prospect buying directly. Resolve the ref
  // code so the commission is awarded on first payment (via the Stripe webhook).
  let refAffiliateId = null
  const refRaw = String(ref || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
  if (refRaw) {
    const { data: aff } = await adminClient.from('affiliates').select('id').ilike('code', refRaw).eq('status', 'active').maybeSingle()
    refAffiliateId = aff?.id || null
  }

  // Insert clients row (denormalized product/terms for back-compat with legacy reads).
  // Plan-level price (set per-plan in /admin/products) wins over the legacy
  // product.base_price × discount fallback.
  const productName = plan.products?.name ?? null
  let computedPrice
  if (plan.price != null) {
    computedPrice = Number(plan.price)
  } else {
    const basePrice = Number(plan.products?.base_price ?? 0)
    const discount = Number(plan.discount_percent ?? 0)
    computedPrice = basePrice ? Number((basePrice * (1 - discount / 100)).toFixed(2)) : null
  }

  const { data: client, error: clientErr } = await adminClient
    .from('clients')
    .insert({
      user_id: authData.user.id,
      name, email,
      company: company || null,
      phone: phone || null,
      product_id: plan.product_id,
      subscription_plan_id: plan.id,
      product: productName,
      price: computedPrice,
      subscription_terms: plan.billing_cycle,
      referred_by_affiliate_id: refAffiliateId,
    })
    .select('id, name, email, stripe_customer_id')
    .single()

  if (clientErr) {
    // Roll back the auth user so re-submission isn't blocked by client_exists.
    await adminClient.auth.admin.deleteUser(authData.user.id).catch(e => console.error('rollback delete failed:', e))
    return res.status(500).json({ error: 'client_insert_failed', message: clientErr.message })
  }

  // From this point on any failure must roll back the auth user + client row,
  // otherwise a Stripe outage leaves a dead client_exists collision behind.
  async function rollback() {
    await adminClient.from('clients').delete().eq('id', client.id).catch(e => console.error('rollback client delete failed:', e))
    await adminClient.auth.admin.deleteUser(authData.user.id).catch(e => console.error('rollback auth delete failed:', e))
  }

  let stripe
  try { stripe = await getStripe() }
  catch (e) {
    await rollback()
    return res.status(500).json({ error: 'stripe_config', message: e.message })
  }

  let result
  try {
    result = await createCheckoutSession({
      adminClient, stripe, client, plan, planId: plan.id,
      cancelUrl: `${siteUrl()}/pricing?checkout=canceled`,
    })
  } catch (e) {
    console.error('public-checkout: createCheckoutSession failed:', e)
    await rollback()
    return res.status(502).json({ error: 'stripe_failed', message: 'Could not start checkout — please try again.' })
  }
  // Notify: welcome the new self-signup client + alert admin. Best-effort.
  await emitNotification(adminClient, 'client.created', {
    client: { id: client.id, name: client.name, email: client.email, company: company || null },
    source: 'self-signup',
  })
  // A new account at checkout is a sign-up (the purchase itself is sent by the
  // Stripe webhook once paid).
  await sendToHazeceo('new_lead', hazeceoEventId('hts-client', client.id), {
    name: client.name, email: client.email, phone, company,
    message: 'Created an account at checkout', page: `${siteUrl()}/pricing`,
    source: sourceFromRequest(req),
    request: checkoutRequest([plan], { referralCode: refRaw || undefined }),
  })
  return res.status(200).json({ ...result, client_id: client.id })
}

// POST ?action=portal-checkout — logged-in client clicks "Add to plan" on a
// product they don't yet have. Uses the session's user → client mapping (no
// client_id in body) and goes straight to a Stripe Checkout Session.
// Body: { subscription_plan_id }
async function portalCheckout(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })

  const authHeader = req.headers.authorization
  if (!authHeader) return res.status(401).json({ error: 'unauthorized', message: 'Missing authorization header' })
  const m = /^Bearer\s+(.+)$/i.exec(authHeader)
  if (!m) return res.status(401).json({ error: 'unauthorized', message: 'Bearer token required' })

  const userClient = createClient(url, anonKey)
  const { data: { user: caller }, error: authErr } = await userClient.auth.getUser(m[1].trim())
  if (authErr || !caller) return res.status(401).json({ error: 'unauthorized', message: 'Invalid token' })

  const { subscription_plan_id } = req.body || {}
  if (!subscription_plan_id) return res.status(400).json({ error: 'bad_request', message: 'subscription_plan_id required' })

  const adminClient = createClient(url, SERVICE_ROLE_KEY)

  const { data: client } = await adminClient
    .from('clients').select('id, name, email, stripe_customer_id').eq('user_id', caller.id).maybeSingle()
  if (!client) return res.status(404).json({ error: 'no_client', message: 'No client record for this user' })

  // Service role bypasses RLS — enforce active=true on plan + product ourselves
  // so a stale UUID for an archived plan can't be purchased.
  const { data: plan } = await adminClient
    .from('subscription_plans')
    .select('id, name, billing_cycle, stripe_price_id, active, products:product_id(active)')
    .eq('id', subscription_plan_id).maybeSingle()
  if (!plan || !plan.active || !plan.products?.active) {
    return res.status(404).json({ error: 'plan_not_found', message: 'Subscription plan not found or inactive' })
  }
  if (!plan.stripe_price_id) {
    return res.status(409).json({ error: 'price_not_synced', message: `Plan "${plan.name}" has no stripe_price_id yet.` })
  }

  // Block duplicate purchases for the same plan. The UI hides Active products,
  // but a retry / stale tab / direct POST could still land here.
  const { data: existingSub } = await adminClient
    .from('subscriptions')
    .select('id, status')
    .eq('client_id', client.id)
    .eq('stripe_price_id', plan.stripe_price_id)
    .in('status', ['active', 'trialing', 'past_due'])
    .maybeSingle()
  if (existingSub) {
    return res.status(409).json({
      error: 'already_subscribed',
      message: `You already have an active subscription for "${plan.name}".`,
      subscription_id: existingSub.id,
      status: existingSub.status,
    })
  }

  let stripe
  try { stripe = await getStripe() }
  catch (e) { return res.status(500).json({ error: 'stripe_config', message: e.message }) }

  let result
  try {
    result = await createCheckoutSession({
      adminClient, stripe, client, plan, planId: plan.id,
      cancelUrl: `${siteUrl()}/portal/services?checkout=canceled`,
    })
  } catch (e) {
    console.error('portal-checkout: createCheckoutSession failed:', e)
    return res.status(502).json({ error: 'stripe_failed', message: 'Could not start checkout — please try again.' })
  }
  return res.status(200).json(result)
}

// Multi-item Stripe Checkout Session — used by *-cart-checkout endpoints.
// Plans are validated by the caller; this helper assumes they're all active,
// have a stripe_price_id, and share a billing cycle.
async function createCartCheckoutSession({ adminClient, stripe, client, plans, cancelUrl }) {
  let customerId = client.stripe_customer_id
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: client.email, name: client.name, metadata: { client_id: client.id },
    })
    customerId = customer.id
    await adminClient.from('clients').update({ stripe_customer_id: customerId }).eq('id', client.id)
  }

  // Idempotency key: scoped to (client, sorted plan id set, 5-minute bucket).
  // Same as single-item createCheckoutSession but extended for the cart contents.
  const sortedIds = [...plans.map(p => p.id)].sort().join('+')
  const bucket = Math.floor(Date.now() / 300000)
  const idempotencyKey = `cart-${client.id}-${sortedIds}-${bucket}`

  const isOneTime = plans[0].billing_cycle === 'one-time'
  const session = await stripe.checkout.sessions.create({
    mode: isOneTime ? 'payment' : 'subscription',
    customer: customerId,
    line_items: plans.map(p => ({ price: p.stripe_price_id, quantity: 1 })),
    success_url: `${siteUrl()}/portal/dashboard?checkout=success`,
    cancel_url: cancelUrl || `${siteUrl()}/cart?checkout=canceled`,
    metadata: {
      client_id: client.id,
      subscription_plan_ids: sortedIds,
      cart_size: String(plans.length),
    },
  }, { idempotencyKey })

  return { url: session.url, customer_id: customerId }
}

// Load + validate a cart's plans from a list of plan ids. Returns either
// { plans } (valid, same billing cycle, all have stripe_price_id) or
// { error, status, ...details }.
async function loadAndValidateCart(adminClient, items) {
  if (!Array.isArray(items) || items.length === 0) {
    return { error: 'bad_request', status: 400, message: 'Cart is empty' }
  }
  const planIds = items.map(i => i?.plan_id).filter(Boolean)
  if (planIds.length === 0) {
    return { error: 'bad_request', status: 400, message: 'Cart contains no valid plan ids' }
  }

  const { data: plans } = await adminClient
    .from('subscription_plans')
    .select('id, name, billing_cycle, discount_percent, price, stripe_price_id, product_id, active, products:product_id(id, name, base_price, active)')
    .in('id', planIds)

  if (!plans || plans.length === 0) {
    return { error: 'plans_not_found', status: 404, message: 'No matching plans found' }
  }

  // Reject if any plan is inactive or its product is inactive.
  const inactive = plans.find(p => !p.active || !p.products?.active)
  if (inactive) {
    return { error: 'plan_inactive', status: 404, message: `Plan "${inactive.name}" is no longer available.` }
  }
  // Reject if any plan lacks a Stripe price.
  const noPrice = plans.find(p => !p.stripe_price_id)
  if (noPrice) {
    return { error: 'price_not_synced', status: 409, message: `Plan "${noPrice.name}" is not yet configured for checkout.` }
  }
  // Reject mixed billing cycles (Stripe Checkout can't mix mode='payment' and 'subscription').
  const cycles = Array.from(new Set(plans.map(p => p.billing_cycle)))
  if (cycles.length > 1) {
    return { error: 'mixed_cycles', status: 400, message: 'Cart contains a mix of one-time and recurring items. Check those out separately.' }
  }

  return { plans }
}

// POST ?action=public-cart-checkout — anonymous visitor checks out a cart of
// items. Mirrors publicCheckout but with multiple line_items. The first plan
// (by display_order) is denormalized into clients.product/price/subscription_terms
// for legacy compatibility; the rest are tracked via subscription rows.
// Body: { items: [{plan_id}, ...], name, email, password, company?, phone? }
async function publicCartCheckout(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })

  const { items, name, email, password, company, phone, ref } = req.body || {}
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'bad_request', message: 'name, email, and password are required' })
  }
  if (String(password).length < 8) {
    return res.status(400).json({ error: 'weak_password', message: 'Password must be at least 8 characters' })
  }

  const adminClient = createClient(url, SERVICE_ROLE_KEY)

  // Affiliate attribution for a referred direct purchase.
  let refAffiliateId = null
  const refRaw = String(ref || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
  if (refRaw) {
    const { data: aff } = await adminClient.from('affiliates').select('id').ilike('code', refRaw).eq('status', 'active').maybeSingle()
    refAffiliateId = aff?.id || null
  }

  const cartResult = await loadAndValidateCart(adminClient, items)
  if (cartResult.error) {
    return res.status(cartResult.status).json({ error: cartResult.error, message: cartResult.message })
  }
  // Sort by display_order so the "primary" denorm pick is deterministic.
  const plans = cartResult.plans.sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0))
  const primary = plans[0]

  // Reject existing-client emails — surface login prompt.
  const { data: existing } = await adminClient
    .from('clients').select('id').eq('email', email).maybeSingle()
  if (existing) {
    return res.status(409).json({
      error: 'client_exists',
      message: 'An account with that email already exists. Sign in to complete checkout.',
      login_url: '/portal/login',
    })
  }

  const { data: authData, error: authErr } = await adminClient.auth.admin.createUser({
    email, password, email_confirm: true,
  })
  if (authErr) return res.status(400).json({ error: 'auth_create_failed', message: authErr.message })

  // Denormalize the primary (cheapest-ranked-first) plan into legacy columns.
  let computedPrice
  if (primary.price != null) {
    computedPrice = Number(primary.price)
  } else {
    const basePrice = Number(primary.products?.base_price ?? 0)
    const discount = Number(primary.discount_percent ?? 0)
    computedPrice = basePrice ? Number((basePrice * (1 - discount / 100)).toFixed(2)) : null
  }

  const { data: client, error: clientErr } = await adminClient
    .from('clients')
    .insert({
      user_id: authData.user.id,
      name, email,
      company: company || null,
      phone: phone || null,
      product_id: primary.product_id,
      subscription_plan_id: primary.id,
      product: primary.products?.name ?? null,
      price: computedPrice,
      subscription_terms: primary.billing_cycle,
      referred_by_affiliate_id: refAffiliateId,
    })
    .select('id, name, email, stripe_customer_id')
    .single()

  if (clientErr) {
    await adminClient.auth.admin.deleteUser(authData.user.id).catch(e => console.error('rollback delete failed:', e))
    return res.status(500).json({ error: 'client_insert_failed', message: clientErr.message })
  }

  async function rollback() {
    await adminClient.from('clients').delete().eq('id', client.id).catch(e => console.error('rollback client delete failed:', e))
    await adminClient.auth.admin.deleteUser(authData.user.id).catch(e => console.error('rollback auth delete failed:', e))
  }

  let stripe
  try { stripe = await getStripe() }
  catch (e) {
    await rollback()
    return res.status(500).json({ error: 'stripe_config', message: e.message })
  }

  let result
  try {
    result = await createCartCheckoutSession({
      adminClient, stripe, client, plans,
      cancelUrl: `${siteUrl()}/cart?checkout=canceled`,
    })
  } catch (e) {
    console.error('public-cart-checkout: createCartCheckoutSession failed:', e)
    await rollback()
    return res.status(502).json({ error: 'stripe_failed', message: 'Could not start checkout — please try again.' })
  }
  // Notify: welcome the new self-signup client + alert admin. Best-effort.
  await emitNotification(adminClient, 'client.created', {
    client: { id: client.id, name: client.name, email: client.email, company: company || null },
    source: 'self-signup',
  })
  // A new account at checkout is a sign-up (the purchase itself is sent by the
  // Stripe webhook once paid).
  await sendToHazeceo('new_lead', hazeceoEventId('hts-client', client.id), {
    name: client.name, email: client.email, phone, company,
    message: 'Created an account at checkout', page: `${siteUrl()}/cart`,
    source: sourceFromRequest(req),
    request: checkoutRequest(plans, { referralCode: refRaw || undefined }),
  })
  return res.status(200).json({ ...result, client_id: client.id })
}

// POST ?action=portal-cart-checkout — logged-in client checks out a cart of
// items. Validates all plans, blocks any plan they already have an active
// sub for, then creates a single multi-item Stripe Checkout Session.
// Body: { items: [{plan_id}, ...] }
async function portalCartCheckout(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })

  const authHeader = req.headers.authorization
  if (!authHeader) return res.status(401).json({ error: 'unauthorized', message: 'Missing authorization header' })
  const m = /^Bearer\s+(.+)$/i.exec(authHeader)
  if (!m) return res.status(401).json({ error: 'unauthorized', message: 'Bearer token required' })

  const userClient = createClient(url, anonKey)
  const { data: { user: caller }, error: authErr } = await userClient.auth.getUser(m[1].trim())
  if (authErr || !caller) return res.status(401).json({ error: 'unauthorized', message: 'Invalid token' })

  const { items } = req.body || {}
  const adminClient = createClient(url, SERVICE_ROLE_KEY)

  const { data: client } = await adminClient
    .from('clients').select('id, name, email, stripe_customer_id').eq('user_id', caller.id).maybeSingle()
  if (!client) return res.status(404).json({ error: 'no_client', message: 'No client record for this user' })

  const cartResult = await loadAndValidateCart(adminClient, items)
  if (cartResult.error) {
    return res.status(cartResult.status).json({ error: cartResult.error, message: cartResult.message })
  }
  const plans = cartResult.plans

  // Block if the client already has an active sub matching any cart plan.
  const priceIds = plans.map(p => p.stripe_price_id)
  const { data: existingSubs } = await adminClient
    .from('subscriptions')
    .select('id, status, stripe_price_id')
    .eq('client_id', client.id)
    .in('stripe_price_id', priceIds)
    .in('status', ['active', 'trialing', 'past_due'])
  if (existingSubs && existingSubs.length > 0) {
    const conflict = plans.find(p => existingSubs.some(s => s.stripe_price_id === p.stripe_price_id))
    return res.status(409).json({
      error: 'already_subscribed',
      message: `You already have an active subscription for "${conflict?.name}". Remove it from your cart.`,
      conflict_plan_id: conflict?.id,
    })
  }

  let stripe
  try { stripe = await getStripe() }
  catch (e) { return res.status(500).json({ error: 'stripe_config', message: e.message }) }

  let result
  try {
    result = await createCartCheckoutSession({
      adminClient, stripe, client, plans,
      cancelUrl: `${siteUrl()}/cart?checkout=canceled`,
    })
  } catch (e) {
    console.error('portal-cart-checkout: createCartCheckoutSession failed:', e)
    return res.status(502).json({ error: 'stripe_failed', message: 'Could not start checkout — please try again.' })
  }
  return res.status(200).json(result)
}

// POST ?action=stripe-portal — client clicks "Manage subscription" in their
// portal; we generate a Stripe Billing Portal session and return the URL.
// Body: {} — caller is identified by their JWT.
async function stripePortal(req, res) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!SERVICE_ROLE_KEY) return res.status(500).json({ error: 'config_error', message: 'Service role key not configured' })

  const authHeader = req.headers.authorization
  if (!authHeader) return res.status(401).json({ error: 'unauthorized', message: 'Missing authorization header' })
  const m = /^Bearer\s+(.+)$/i.exec(authHeader)
  if (!m) return res.status(401).json({ error: 'unauthorized', message: 'Bearer token required' })

  const userClient = createClient(url, anonKey)
  const { data: { user: caller }, error: authErr } = await userClient.auth.getUser(m[1].trim())
  if (authErr || !caller) return res.status(401).json({ error: 'unauthorized', message: 'Invalid token' })

  const adminClient = createClient(url, SERVICE_ROLE_KEY)
  const { data: client } = await adminClient
    .from('clients').select('id, stripe_customer_id').eq('user_id', caller.id).maybeSingle()
  if (!client?.stripe_customer_id) {
    return res.status(409).json({ error: 'no_customer', message: 'No Stripe customer linked. Complete checkout first.' })
  }

  let stripe
  try { stripe = await getStripe() }
  catch (e) { return res.status(500).json({ error: 'stripe_config', message: e.message }) }

  const session = await stripe.billingPortal.sessions.create({
    customer: client.stripe_customer_id,
    return_url: `${siteUrl()}/portal/dashboard`,
  })
  return res.status(200).json({ url: session.url })
}

// POST ?action=stripe-send-invoice — admin clicks "Send via Stripe" on a
// pending invoice row. Creates a Stripe Invoice + Item from our DB row,
// finalizes, sends (Stripe emails the hosted payment link).
// Body: { invoice_id }
async function stripeSendInvoice(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return
  const { adminClient } = ctx

  const { invoice_id } = req.body || {}
  if (!invoice_id) return res.status(400).json({ error: 'bad_request', message: 'invoice_id required' })

  const { data: inv, error: invErr } = await adminClient
    .from('invoices').select('*').eq('id', invoice_id).maybeSingle()
  if (invErr || !inv) return res.status(404).json({ error: 'not_found', message: 'Invoice not found' })
  if (inv.status === 'paid') return res.status(409).json({ error: 'already_paid' })
  if (inv.stripe_invoice_id) return res.status(409).json({ error: 'already_sent', stripe_invoice_id: inv.stripe_invoice_id })

  const { data: client } = await adminClient
    .from('clients').select('id, name, email, stripe_customer_id').eq('id', inv.client_id).maybeSingle()
  if (!client) return res.status(404).json({ error: 'client_not_found' })

  let stripe
  try { stripe = await getStripe() }
  catch (e) { return res.status(500).json({ error: 'stripe_config', message: e.message }) }

  // Lazy-create customer
  let customerId = client.stripe_customer_id
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: client.email, name: client.name, metadata: { client_id: client.id },
    })
    customerId = customer.id
    await adminClient.from('clients').update({ stripe_customer_id: customerId }).eq('id', client.id)
  }

  // Create draft invoice → add item → finalize → send (Stripe emails payment link)
  const stripeInvoice = await stripe.invoices.create({
    customer: customerId,
    collection_method: 'send_invoice',
    days_until_due: 14,
    description: inv.description || inv.invoice_number || `Invoice ${inv.id}`,
    metadata: { invoice_id: inv.id, client_id: client.id },
  })
  await stripe.invoiceItems.create({
    customer: customerId,
    invoice: stripeInvoice.id,
    amount: Math.round(Number(inv.amount) * 100), // cents
    currency: 'usd',
    description: inv.description || inv.invoice_number || `Invoice ${inv.id}`,
  })
  const finalized = await stripe.invoices.finalizeInvoice(stripeInvoice.id)
  await stripe.invoices.sendInvoice(finalized.id)

  await adminClient.from('invoices').update({
    stripe_invoice_id: finalized.id,
    stripe_payment_link: finalized.hosted_invoice_url,
  }).eq('id', inv.id)

  return res.status(200).json({
    stripe_invoice_id: finalized.id,
    payment_link: finalized.hosted_invoice_url,
  })
}

// POST ?action=stripe-test — admin clicks "Test connection" in Settings.
// Hits Stripe with the saved key + reports back what it resolves to so
// the user knows the creds are good and which mode (test vs live) they are
// using before they wire up checkout. Doesn't write anything.
async function stripeTest(req, res) {
  const ctx = await requireAdmin(req, res)
  if (!ctx) return

  let stripe
  try { stripe = await getStripe() }
  catch (e) { return res.status(400).json({ ok: false, error: 'no_secret', message: e.message }) }

  const secret = await getSetting('stripe_secret_key', 'STRIPE_SECRET_KEY')
  const isTestKey = !!secret && secret.startsWith('sk_test_')

  try {
    const [account, products] = await Promise.all([
      stripe.accounts.retrieve(),
      stripe.products.list({ limit: 1, active: true }),
    ])
    return res.status(200).json({
      ok: true,
      account_name:  account.business_profile?.name || account.settings?.dashboard?.display_name || account.id,
      account_email: account.email,
      account_id:    account.id,
      key_mode:      isTestKey ? 'test' : 'live',
      products_in_stripe: products.data.length, // 0 = none yet, sample only
    })
  } catch (e) {
    return res.status(400).json({ ok: false, error: 'stripe_call_failed', message: e.message })
  }
}
