// api/social-audit-status/[id].js — the polling endpoint behind /audit/:id.
// Needs the view token /api/start-social-audit returned to the browser that
// started the audit (sent as the X-Audit-Token header), or an admin bearer
// (F-0242). Rules live in api/_lib/social-audit-core.js (Deno-tested).
import { createClient } from '@supabase/supabase-js'
import { requireAdmin } from '../_lib/require-admin.js'
import { handleSocialAuditStatus } from '../_lib/social-audit-core.js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
)

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  // The report is per-lead content: never let a shared cache keep it.
  res.setHeader('Cache-Control', 'private, no-store')

  // An Authorization header means "I am an admin": verify it or refuse.
  let isAdmin = false
  if (req.headers?.authorization) {
    const ctx = await requireAdmin(req, res)
    if (!ctx) return
    isAdmin = true
  }

  const rawToken = req.headers?.['x-audit-token']
  const token = Array.isArray(rawToken) ? rawToken[0] : rawToken
  const id = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id

  const deps = {
    verifyViewToken: async (auditId, tokenHash) => {
      const { data, error } = await supabase.from('social_audit_view_tokens')
        .select('audit_id')
        .eq('audit_id', auditId).eq('token_hash', tokenHash)
        .gt('expires_at', new Date().toISOString())
        .limit(1)
      if (error) { console.error('social audit view token lookup:', error.message); return null }
      return Array.isArray(data) && data.length === 1
    },
    loadAudit: async (auditId) => {
      const { data, error } = await supabase
        .from('social_audits')
        .select('status,progress_message,report_markdown,error,updated_at')
        .eq('id', auditId)
        .maybeSingle()
      if (error) { console.error('social audit lookup:', error.message); return null }
      return data
    },
  }

  try {
    const out = await handleSocialAuditStatus({ id, token, isAdmin, deps })
    return res.status(out.status).json(out.json)
  } catch (err) {
    console.error('social-audit-status error:', err)
    return res.status(500).json({ error: 'internal_error', message: 'Could not load audit status' })
  }
}
