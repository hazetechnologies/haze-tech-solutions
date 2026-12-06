import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { checkRateLimits, clientIp, hitRateLimit } from './rate-limit.js'

const fakeSb = (results) => {
  const calls = []
  return {
    calls,
    rpc: async (fn, args) => {
      calls.push({ fn, args })
      const r = results.shift()
      if (r instanceof Error) throw r
      return r
    },
  }
}

Deno.test('hitRateLimit maps true/false to ok/limited', async () => {
  const sb = fakeSb([{ data: true, error: null }, { data: false, error: null }])
  assertEquals(await hitRateLimit(sb, { bucket: 'b', subject: 's', limit: 2, windowSec: 60 }), 'ok')
  assertEquals(await hitRateLimit(sb, { bucket: 'b', subject: 's', limit: 2, windowSec: 60 }), 'limited')
  assertEquals(sb.calls[0], { fn: 'api_rate_limit_hit', args: { p_bucket: 'b', p_subject: 's', p_limit: 2, p_window_seconds: 60 } })
})

Deno.test('hitRateLimit reports error (callers fail closed) on rpc error, throw or junk', async () => {
  const sb = fakeSb([{ data: null, error: { message: 'function does not exist' } }, new Error('network'), { data: 'yes', error: null }])
  for (let i = 0; i < 3; i++) {
    assertEquals(await hitRateLimit(sb, { bucket: 'b', subject: 's', limit: 1, windowSec: 1 }), 'error')
  }
})

Deno.test('checkRateLimits stops at the first refusal', async () => {
  const sb = fakeSb([{ data: true, error: null }, { data: false, error: null }, { data: true, error: null }])
  const r = await checkRateLimits(sb, [
    { bucket: 'a', subject: 'x', limit: 1, windowSec: 1 },
    { bucket: 'b', subject: 'x', limit: 1, windowSec: 1 },
    { bucket: 'c', subject: 'x', limit: 1, windowSec: 1 },
  ])
  assertEquals(r, { outcome: 'limited', bucket: 'b' })
  assertEquals(sb.calls.length, 2)
})

Deno.test('clientIp takes the first forwarded address and never returns empty', () => {
  assertEquals(clientIp({ headers: { 'x-vercel-forwarded-for': '198.51.100.7, 10.0.0.1' } }), '198.51.100.7')
  assertEquals(clientIp({ headers: { 'x-forwarded-for': ['203.0.113.1'] } }), '203.0.113.1')
  assertEquals(clientIp({ headers: {} }), 'unknown')
  assertEquals(clientIp(undefined), 'unknown')
})
