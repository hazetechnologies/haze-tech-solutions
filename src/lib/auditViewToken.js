// The view token /api/start-social-audit returns (F-0242). /api/social-audit-status
// needs it as the X-Audit-Token header. Kept per audit in this browser's
// localStorage so the results page survives a reload; storage can be blocked
// (private mode), so every access is guarded and the router state is the fallback.
const KEY = (auditId) => `hts_audit_view_token:${auditId}`

export function saveAuditViewToken(auditId, token) {
  if (!auditId || !token) return
  try { localStorage.setItem(KEY(auditId), token) } catch { /* storage blocked */ }
}

export function loadAuditViewToken(auditId) {
  if (!auditId) return null
  try { return localStorage.getItem(KEY(auditId)) } catch { return null }
}
