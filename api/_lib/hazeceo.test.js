import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import {
  HAZECEO_EVENTS_URL, __resetChatLeadBrakeForTests, buildHazeceoBody, chatLeadForwardAllowed, forwardChatLead,
  hazeceoData, hazeceoEventId, isInternalEmail, isPlausibleEmail, sendToHazeceo, signHazeceo,
} from './hazeceo.js'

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
  assertEquals(hazeceoData({ message: 'card 4242 4242 4242 4242 ok' }).message, 'card [number removed] ok')
})

Deno.test('event id helper', () => {
  assertEquals(hazeceoEventId('hts-lead', 'ab cd'), 'hts-lead-abcd')
  assertEquals(hazeceoEventId('x', 'y'.repeat(200)).length, 100)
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

Deno.test('chat lead brake: 4th lead from one IP and 31st overall in an hour are blocked', () => {
  __resetChatLeadBrakeForTests()
  const t = 1700000000000
  for (let i = 0; i < 3; i++) assertEquals(chatLeadForwardAllowed('198.51.100.1', t + i), true)
  assertEquals(chatLeadForwardAllowed('198.51.100.1', t + 3), false)
  // An hour later the IP may forward again.
  assertEquals(chatLeadForwardAllowed('198.51.100.1', t + 60 * 60_000 + 10), true)

  __resetChatLeadBrakeForTests()
  for (let i = 0; i < 30; i++) assertEquals(chatLeadForwardAllowed(`203.0.113.${i}`, t + i), true)
  assertEquals(chatLeadForwardAllowed('192.0.2.200', t + 31), false)
  __resetChatLeadBrakeForTests()
})

Deno.test('forwardChatLead: id chat-lead-<row>, only whitelisted fields, staff skipped, brake applied', async () => {
  __resetChatLeadBrakeForTests()
  const sent = []
  const opts = { env: ENV, fetch: async (_u, init) => { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }) } }
  const fields = { email: 'v@acme.co', phone: '555-201-3344', message: 'Left their details in the website chat', page: 'https://www.hazetechsolutions.com/', ip: '1.2.3.4', sessionId: 's' }
  assertEquals(await forwardChatLead('row-1', fields, '198.51.100.7', opts), 'sent')
  assertEquals(sent[0], { id: 'chat-lead-row-1', event: 'new_lead', data: { email: 'v@acme.co', phone: '555-201-3344', message: 'Left their details in the website chat', page: 'https://www.hazetechsolutions.com/' } })

  assertEquals(await forwardChatLead('row-2', { ...fields, email: 'Owner@HazeTechSolutions.com' }, '198.51.100.7', opts), 'skipped')
  assertEquals(await forwardChatLead('row-3', { ...fields, email: 'not-an-email' }, '198.51.100.7', opts), 'skipped')
  assertEquals(sent.length, 1)

  assertEquals(await forwardChatLead('row-4', fields, '198.51.100.7', opts), 'sent')
  assertEquals(await forwardChatLead('row-5', fields, '198.51.100.7', opts), 'sent')
  assertEquals(await forwardChatLead('row-6', fields, '198.51.100.7', opts), 'limited')
  assertEquals(sent.length, 3)
  assertEquals(isInternalEmail('a@hazetechsolutions.com'), true)
  assertEquals(isInternalEmail('a@example.com'), true)
  assertEquals(isInternalEmail('a@qa.test'), true)
  assertEquals(isInternalEmail('a@acme.co'), false)
  assertEquals(isInternalEmail('a@notexample.com'), false)
  assertEquals(isPlausibleEmail('a@b.co'), true)
  __resetChatLeadBrakeForTests()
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
