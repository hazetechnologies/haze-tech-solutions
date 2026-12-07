// supabase/functions/generate-social-audit/lib/claim-audit.ts
//
// Each social_audits row may be processed (and paid for) exactly once
// (F-0241 review). The function's URL is public and the gateway accepts the
// browser-visible anon JWT, so without this anyone holding an audit id could
// re-POST it and re-run the platform fetches + OpenAI call outside the
// per-IP / per-handle / site-wide caps in /api/start-social-audit. Rows are
// only created by that capped endpoint, so "one paid run per row" makes those
// caps the real ceiling.
//
// One conditional UPDATE moves the row from 'pending' to 'fetching'; only the
// caller that wins it gets the inputs back.

type Claimable = {
  from: (t: string) => any
}

export async function claimPendingAudit(
  supabase: Claimable,
  auditId: string,
): Promise<{ inputs: unknown } | null> {
  const { data, error } = await supabase
    .from('social_audits')
    .update({ status: 'fetching', progress_message: 'Fetching platform data…' })
    .eq('id', auditId)
    .eq('status', 'pending')
    .select('inputs')
  if (error) {
    console.error('claim audit failed:', error.message ?? error)
    return null
  }
  if (!Array.isArray(data) || data.length !== 1) return null
  return { inputs: data[0].inputs }
}
