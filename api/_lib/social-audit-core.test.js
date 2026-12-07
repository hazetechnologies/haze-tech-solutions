// Regression tests for F-0241 (the free social audit had no limits: every
// public call started a paid AI audit) and F-0242 (the status endpoint gave the
// full report to anyone holding the audit UUID).
import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import {
  SOCIAL_AUDIT_LIMITS, VIEW_TOKEN_TTL_MS, auditedHandles, handleSocialAuditStatus,
  handleStartSocialAudit, normalizeHandle,
} from './social-audit-core.js'
import { hashReportToken, newReportToken } from './report-token.js'

const inputsFor = (ig = 'acme', yt = null) => ({
  name: 'Ana', email: 'ana@example.com', business_name: 'Acme',
  platforms: {
    ...(ig ? { instagram: { self: ig, competitors: [] } } : {}),
    ...(yt ? { youtube: { self: yt, competitors: [] } } : {}),
  },
  audience: 'bakers', goal: 'Leads', challenge: 'reach',
})

// A fake world with a sliding-window-free limiter (per-bucket counters),
// recording every side effect and every paid run.
function world({ budgets = {}, limiterDown = false, tokenStoreDown = false } = {}) {
  const state = { hits: {}, leads: 0, audits: [], tokens: {}, failed: [], invoked: [] }
  let n = 0
  const deps = {
    checkLimits: async (limits) => {
      for (const l of limits) {
        if (limiterDown) return { outcome: 'error', bucket: l.bucket }
        const k = `${l.bucket}|${l.subject}`
        const cap = budgets[l.bucket] ?? l.limit
        if ((state.hits[k] || 0) >= cap) return { outcome: 'limited', bucket: l.bucket }
        state.hits[k] = (state.hits[k] || 0) + 1
      }
      return { outcome: 'ok' }
    },
    resolveLead: async () => { state.leads++; return 'lead-1' },
    insertAudit: async (leadId, inputs) => {
      const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
      state.audits.push({ id, leadId, inputs })
      return id
    },
    saveViewToken: async (auditId, hash, expiresAt) => {
      if (tokenStoreDown) return false
      state.tokens[auditId] = { hash, expiresAt }
      return true
    },
    markFailed: async (auditId) => { state.failed.push(auditId) },
    invokeAudit: async (auditId) => { state.invoked.push(auditId) },
    now: () => Date.parse('2026-12-06T00:00:00Z'),
  }
  return { state, deps }
}

const start = (deps, body, ip = '203.0.113.9') => handleStartSocialAudit({ body, ip, deps })

Deno.test('F-0241: per-IP hourly cap — call N+1 from one IP is refused with no side effects', async () => {
  const { state, deps } = world()
  const N = SOCIAL_AUDIT_LIMITS.perIpHour.limit
  for (let i = 0; i < N; i++) {
    assertEquals((await start(deps, { inputs: inputsFor(`handle${i}`) })).status, 200)
  }
  const over = await start(deps, { inputs: inputsFor('another') })
  assertEquals(over.status, 429)
  assertEquals(state.invoked.length, N)
  assertEquals(state.audits.length, N)
  assertEquals(state.leads, N) // no lead row / email / nurture webhook for the refused call
})

Deno.test('F-0241: per-handle daily cap holds across IPs and handle spellings', async () => {
  const { state, deps } = world()
  const N = SOCIAL_AUDIT_LIMITS.perHandleDay.limit
  const spellings = ['@Acme', 'https://www.instagram.com/acme/', 'ACME', 'acme?igsh=x']
  for (let i = 0; i < N; i++) {
    assertEquals((await start(deps, { inputs: inputsFor(spellings[i]) }, `198.51.100.${i}`)).status, 200)
  }
  const over = await start(deps, { inputs: inputsFor(spellings[N]) }, '198.51.100.200')
  assertEquals(over.status, 429)
  assertEquals(state.invoked.length, N)
})

Deno.test('F-0241: site-wide daily cap — run N+1 from fresh IPs and handles is refused', async () => {
  const { state, deps } = world()
  const N = SOCIAL_AUDIT_LIMITS.globalDay.limit
  for (let i = 0; i < N; i++) {
    assertEquals((await start(deps, { inputs: inputsFor(`h${i}`) }, `10.0.${i}.1`)).status, 200)
  }
  const over = await start(deps, { inputs: inputsFor('fresh') }, '10.9.9.9')
  assertEquals(over.status, 429)
  assertEquals(state.invoked.length, N)
})

Deno.test('F-0241: limiter down (migration missing) fails closed — no lead, no audit, no paid run', async () => {
  const { state, deps } = world({ limiterDown: true })
  const r = await start(deps, { inputs: inputsFor() })
  assertEquals(r.status, 503)
  assertEquals(state.leads, 0)
  assertEquals(state.audits.length, 0)
  assertEquals(state.invoked.length, 0)
})

Deno.test('bad input is refused before any limiter hit or side effect', async () => {
  const { state, deps } = world()
  assertEquals((await start(deps, null)).status, 400)
  assertEquals((await start(deps, { inputs: [] })).status, 400)
  assertEquals((await start(deps, { inputs: inputsFor(null) })).status, 400)
  assertEquals((await start(deps, { inputs: { ...inputsFor(), challenge: 'x'.repeat(9000) } })).status, 413)
  assertEquals(Object.keys(state.hits).length, 0)
  assertEquals(state.audits.length, 0)
})

Deno.test('a client-supplied lead_id is ignored', async () => {
  const { state, deps } = world()
  await start(deps, { lead_id: '99999999-9999-4999-8999-999999999999', inputs: inputsFor() })
  assertEquals(state.audits[0].leadId, 'lead-1')
})

Deno.test('F-0242: start returns a view token; only its hash is stored, with a 30-day expiry', async () => {
  const { state, deps } = world()
  const r = await start(deps, { inputs: inputsFor() })
  assertEquals(r.status, 200)
  const { audit_id, view_token } = r.json
  assertEquals(state.tokens[audit_id].hash, hashReportToken(view_token))
  assert(!JSON.stringify(state.tokens).includes(view_token))
  assertEquals(Date.parse(state.tokens[audit_id].expiresAt), deps.now() + VIEW_TOKEN_TTL_MS)
})

Deno.test('F-0242: if the view token cannot be stored, the audit is not paid for', async () => {
  const { state, deps } = world({ tokenStoreDown: true })
  const r = await start(deps, { inputs: inputsFor() })
  assertEquals(r.status, 503)
  assertEquals(state.invoked.length, 0)
  assertEquals(state.failed.length, 1)
})

// --- status endpoint ---
const AUDIT_ID = '11111111-2222-4333-8444-555555555555'
const ROW = { status: 'completed', progress_message: 'Done', report_markdown: '# Report', error: null, updated_at: 't', inputs: { email: 'x' }, raw_data: {} }

function statusWorld({ token = newReportToken(), lookupDown = false } = {}) {
  const calls = { loads: 0 }
  const deps = {
    verifyViewToken: async (id, hash) => (lookupDown ? null : id === AUDIT_ID && hash === hashReportToken(token)),
    loadAudit: async (id) => { calls.loads++; return id === AUDIT_ID ? ROW : null },
  }
  return { token, calls, deps }
}

Deno.test('F-0242: the audit UUID alone (the old request) is refused and loads nothing', async () => {
  const { calls, deps } = statusWorld()
  const r = await handleSocialAuditStatus({ id: AUDIT_ID, token: undefined, deps })
  assertEquals(r.status, 401)
  assertEquals(calls.loads, 0)
})

Deno.test('F-0242: a wrong token is refused and loads nothing', async () => {
  const { calls, deps } = statusWorld()
  const r = await handleSocialAuditStatus({ id: AUDIT_ID, token: newReportToken(), deps })
  assertEquals(r.status, 403)
  assertEquals(calls.loads, 0)
})

Deno.test('the issued token returns the sanitized report', async () => {
  const { token, deps } = statusWorld()
  const r = await handleSocialAuditStatus({ id: AUDIT_ID, token, deps })
  assertEquals(r.status, 200)
  assertEquals(r.json.report_markdown, '# Report')
  assertEquals(Object.keys(r.json).sort(), ['error', 'progress_message', 'report_markdown', 'status', 'updated_at'])
})

Deno.test('an admin may read without a token; a token lookup failure fails closed', async () => {
  const { deps } = statusWorld()
  assertEquals((await handleSocialAuditStatus({ id: AUDIT_ID, isAdmin: true, deps })).status, 200)
  const down = statusWorld({ lookupDown: true })
  assertEquals((await handleSocialAuditStatus({ id: AUDIT_ID, token: down.token, deps: down.deps })).status, 503)
  assertEquals(down.calls.loads, 0)
})

Deno.test('malformed id is a 400', async () => {
  const { token, deps } = statusWorld()
  assertEquals((await handleSocialAuditStatus({ id: "1' or 1=1", token, deps })).status, 400)
})

Deno.test('normalizeHandle folds the common spellings of one account', () => {
  for (const s of ['@Acme', 'acme', 'https://instagram.com/acme/', 'www.instagram.com/acme?igsh=1']) {
    assertEquals(normalizeHandle(s), 'acme')
  }
  for (const s of ['https://www.youtube.com/@Acme', 'youtube.com/c/acme', '@acme#about']) {
    assertEquals(normalizeHandle(s), 'acme')
  }
  assertEquals(auditedHandles(inputsFor('Acme', '@AcmeTV')), ['instagram:acme', 'youtube:acmetv'])
})
