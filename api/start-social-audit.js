// api/start-social-audit.js — the free social-audit lead magnet.
// Public on purpose, but every accepted call starts a paid AI audit, so the
// limits (per IP, per handle, site-wide) and the view-token rules live in
// api/_lib/social-audit-core.js (Deno-tested, F-0241/F-0242). This file only
// wires them to Supabase, the lead CRM and the Edge Function.
import { createClient } from '@supabase/supabase-js'
import { sendLeadConfirmation } from './_lib/lead-confirm.js'
import { checkRateLimits, clientIp } from './_lib/rate-limit.js'
import { handleStartSocialAudit } from './_lib/social-audit-core.js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
)

// Find-or-create a leads row so audit submissions show up in the admin CRM.
// Best-effort: an audit still runs without a lead.
async function resolveLead(inputs, ref) {
  const inputEmail = typeof inputs.email === 'string' ? inputs.email.trim().toLowerCase().slice(0, 254) : ''
  if (!inputEmail) return null
  const name = typeof inputs.name === 'string' ? inputs.name.trim().slice(0, 200) : ''
  const businessName = typeof inputs.business_name === 'string' ? inputs.business_name.trim().slice(0, 200) : ''

  // Referral attribution for newly-created audit leads (validated, non-blocking).
  const refRaw = String(ref || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
  let refAffiliateId = null
  if (refRaw) {
    try {
      const { data: aff } = await supabase.from('affiliates').select('id').ilike('code', refRaw).eq('status', 'active').maybeSingle()
      refAffiliateId = aff?.id || null
    } catch (e) { console.error('ref lookup failed (non-fatal):', e?.message || e) }
  }

  const { data: existing, error: lookupErr } = await supabase
    .from('leads')
    .select('id')
    .eq('email', inputEmail)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (lookupErr) console.error('lead lookup error:', lookupErr)
  if (existing?.id) return existing.id

  const { data: insertedLead, error: insertErr } = await supabase
    .from('leads')
    .insert({
      name: name || null,
      email: inputEmail,
      business_name: businessName || null,
      service_interest: 'Social Media Marketing',
      source: 'free-social-audit',
      ref_code_raw: refRaw || null,
      referred_by_affiliate_id: refAffiliateId,
    })
    .select('id')
    .single()
  if (insertErr) {
    console.error('lead insert error:', insertErr)
    return null
  }
  // Branded "thanks, we'll be in touch" email to the prospect. Best-effort.
  sendLeadConfirmation(inputEmail, name).catch(e => console.error('lead confirmation email failed:', e?.message || e))
  // Fire-and-forget: nurture sequence
  fetch('https://n8n.srv934577.hstgr.cloud/webhook/lead-nurture', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email: inputEmail, service: 'Social Media Marketing' }),
  }).catch(err => console.error('lead-nurture trigger failed:', err))
  return insertedLead?.id || null
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const deps = {
    checkLimits: (limits) => checkRateLimits(supabase, limits),
    resolveLead,
    insertAudit: async (leadId, inputs) => {
      const { data, error } = await supabase
        .from('social_audits')
        .insert({ lead_id: leadId, inputs, status: 'pending', progress_message: 'Queued…' })
        .select('id')
        .single()
      if (error) { console.error('social_audits insert failed:', error.message); return null }
      return data?.id || null
    },
    saveViewToken: async (auditId, tokenHash, expiresAt) => {
      const { error } = await supabase.from('social_audit_view_tokens')
        .insert({ audit_id: auditId, token_hash: tokenHash, expires_at: expiresAt })
      if (error) { console.error('social audit view token insert failed:', error.message); return false }
      return true
    },
    markFailed: async (auditId, message) => {
      await supabase.from('social_audits').update({ status: 'failed', error: message }).eq('id', auditId)
    },
    // The Edge Function uses EdgeRuntime.waitUntil to do the long work in the
    // background and returns {ok:true} immediately, so awaiting here is safe (~1s).
    invokeAudit: async (auditId) => {
      const edgeRes = await fetch(`${process.env.SUPABASE_EDGE_FUNCTION_URL}/generate-social-audit`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ audit_id: auditId }),
      })
      if (!edgeRes.ok) console.error('Edge Function invoke non-ok:', edgeRes.status, await edgeRes.text())
    },
  }

  try {
    const out = await handleStartSocialAudit({ body: req.body, ip: clientIp(req), deps })
    return res.status(out.status).json(out.json)
  } catch (err) {
    console.error('start-social-audit error:', err)
    return res.status(500).json({ error: 'internal_error', message: 'Could not start your audit' })
  }
}
