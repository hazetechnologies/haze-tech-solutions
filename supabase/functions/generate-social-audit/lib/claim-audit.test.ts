// supabase/functions/generate-social-audit/lib/claim-audit.test.ts
// F-0241 review: a direct POST to the public Edge Function must not re-run
// (re-pay for) an audit that already ran.
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { claimPendingAudit } from './claim-audit.ts'

// A one-table fake that honours .eq() filters on update().select().
function fakeDb(rows: Record<string, { status: string; inputs: unknown }>, failWith?: string) {
  return {
    from: (_t: string) => ({
      update: (patch: { status: string }) => {
        const filters: Record<string, string> = {}
        const q = {
          eq: (col: string, val: string) => { filters[col] = val; return q },
          select: async (_cols: string) => {
            if (failWith) return { data: null, error: { message: failWith } }
            const row = rows[filters.id]
            if (!row || (filters.status && row.status !== filters.status)) return { data: [], error: null }
            row.status = patch.status
            return { data: [{ inputs: row.inputs }], error: null }
          },
        }
        return q
      },
    }),
  }
}

Deno.test('a pending audit is claimed once; a replay of the same id is refused', async () => {
  const rows = { a1: { status: 'pending', inputs: { goal: 'Leads' } } }
  const db = fakeDb(rows)
  assertEquals(await claimPendingAudit(db, 'a1'), { inputs: { goal: 'Leads' } })
  assertEquals(rows.a1.status, 'fetching')
  assertEquals(await claimPendingAudit(db, 'a1'), null)
})

Deno.test('completed, failed and missing audits are never claimed', async () => {
  const rows = { c: { status: 'completed', inputs: {} }, f: { status: 'failed', inputs: {} } }
  const db = fakeDb(rows)
  assertEquals(await claimPendingAudit(db, 'c'), null)
  assertEquals(await claimPendingAudit(db, 'f'), null)
  assertEquals(await claimPendingAudit(db, 'nope'), null)
  assertEquals(rows.c.status, 'completed')
})

Deno.test('a database error claims nothing', async () => {
  assertEquals(await claimPendingAudit(fakeDb({}, 'boom'), 'a1'), null)
})
