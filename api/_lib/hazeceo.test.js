import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { HAZECEO_EVENTS_URL, buildHazeceoBody, hazeceoData, hazeceoEventId, hazeceoPage, sendToHazeceo, signHazeceo } from './hazeceo.js'

const FAKE_SECRET = 'hzi_fake_test_secret_not_real'
const ENV = { HAZECEO_SECRET: FAKE_SECRET, HAZECEO_SOURCE: '00000000-0000-0000-0000-000000000000.0123456789abcdef' }

// Independent reference: Web Crypto HMAC-SHA256 over "v1:<ts>:<body>", UTF-8 key, hex.
async function referenceSig(secret, ts, body) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`v1:${ts}:${body}`))
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

Deno.test('signature matches the documented algorithm for a fixed timestamp and fake secret', async () => {
  const body = '{"id":"test-1","event":"new_lead","data":{"note":"hello from my app"}}'
  assertEquals(signHazeceo(FAKE_SECRET, '1700000000', body), await referenceSig(FAKE_SECRET, '1700000000', body))
})

Deno.test('payload carries only the whitelisted fields, single-line and capped', () => {
  const body = JSON.parse(buildHazeceoBody('new_lead', 'hts-lead-1', {
    lead_id: 'hts-lead-1', name: '  Jordan\nLee ', email: 'j@example.com', company: '', message: 'a'.repeat(2000),
    password: 'nope', ip: '1.2.3.4', page: 'https://www.hazetechsolutions.com/contact',
  }))
  assertEquals(Object.keys(body), ['id', 'event', 'data'])
  assertEquals(body.data.name, 'Jordan Lee')
  assertEquals(body.data.message.length, 1500)
  assertEquals('company' in body.data, false)
  assertEquals('password' in body.data, false)
  assertEquals('ip' in body.data, false)
  assertEquals(hazeceoData({ phone: null }), {})
})

Deno.test('event id and page helpers', () => {
  assertEquals(hazeceoEventId('hts-lead', 'ab cd'), 'hts-lead-abcd')
  assertEquals(hazeceoEventId('x', 'y'.repeat(200)).length, 100)
  assertEquals(hazeceoPage('https://www.hazetechsolutions.com/contact?ref=ABC#top'), 'https://www.hazetechsolutions.com/contact')
  assertEquals(hazeceoPage('javascript:alert(1)'), undefined)
  assertEquals(hazeceoPage('not a url'), undefined)
})

Deno.test('sends a signed request with the documented headers', async () => {
  let seen
  const out = await sendToHazeceo('new_lead', 'hts-lead-42', { name: 'A', email: 'a@example.com' }, {
    env: ENV, now: () => 1700000000000,
    fetch: async (url, init) => { seen = { url, init }; return new Response('{"ok":true}', { status: 200 }) },
  })
  assertEquals(out, 'sent')
  assertEquals(seen.url, HAZECEO_EVENTS_URL)
  assertEquals(seen.init.headers['X-Haze-Source'], ENV.HAZECEO_SOURCE)
  assertEquals(seen.init.headers['X-Haze-Timestamp'], '1700000000')
  assertEquals(seen.init.headers['X-Haze-Signature'], `v1=${await referenceSig(FAKE_SECRET, '1700000000', seen.init.body)}`)
  assertEquals(JSON.parse(seen.init.body), { id: 'hts-lead-42', event: 'new_lead', data: { name: 'A', email: 'a@example.com' } })
})

Deno.test('skipped without env, never throws on failure or timeout', async () => {
  let called = false
  assertEquals(await sendToHazeceo('new_lead', 'x', {}, { env: {}, fetch: async () => { called = true } }), 'skipped')
  assertEquals(called, false)
  assertEquals(await sendToHazeceo('new_lead', 'x', {}, { env: ENV, fetch: async () => { throw new Error('down') } }), 'failed')
  assertEquals(await sendToHazeceo('new_lead', 'x', {}, { env: ENV, fetch: async () => new Response('', { status: 401 }) }), 'failed')
  const hang = (_u, init) => new Promise((_r, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('t', 'AbortError'))))
  assertEquals(await sendToHazeceo('new_lead', 'x', {}, { env: ENV, fetch: hang, timeoutMs: 20 }), 'failed')
})
