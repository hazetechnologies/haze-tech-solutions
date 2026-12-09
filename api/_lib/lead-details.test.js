import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import {
  SOURCE_COOKIE, buildFirstTouch, buildRequest, checkoutRequest, leadFormRequest, oneTimePurchase,
  hasGpcSignal, sanitizeSource, sanitizeSubscription, sourceFromCookieHeader, sourceFromRequest, subscriptionFromStripe,
} from './lead-details.js'
import { captureFirstTouch } from '../../src/lib/firstTouch.js'
import { forwardChatLead, sendToHazeceo, __resetChatLeadBrakeForTests } from './hazeceo.js'

const NOW = Date.UTC(2026, 11, 8, 14, 3, 0)
const ENV = { HAZECEO_SECRET: 'hzi_fake_test_secret_not_real', HAZECEO_SOURCE: '00000000-0000-0000-0000-000000000000.0123456789abcdef' }
const capture = () => {
  const sent = []
  return { sent, opts: { env: ENV, fetch: async (_u, init) => { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }) } } }
}
const cookieFor = (src) => `a=1; ${SOURCE_COOKIE}=${encodeURIComponent(JSON.stringify(src))}; b=2`

Deno.test('first touch: utm tags, external referrer, landing path, click id TYPE only', () => {
  const src = buildFirstTouch({
    href: 'https://www.hazetechsolutions.com/pricing?utm_source=google&utm_medium=cpc&utm_campaign=spring&gclid=SECRETVALUE123&token=abc#x',
    referrer: 'https://www.google.com/search?q=web+design', now: NOW,
  })
  assertEquals(src, {
    utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'spring',
    referrer: 'https://www.google.com/search',
    landing_page: '/pricing?utm_source=google&utm_medium=cpc&utm_campaign=spring',
    click_id: 'gclid', first_seen: '2026-12-08T14:03:00.000Z',
  })
  assertEquals(JSON.stringify(src).includes('SECRETVALUE123'), false)
  assertEquals(JSON.stringify(src).includes('token'), false)
})

Deno.test('first touch: own-site referrer ignored, direct visit still records landing + time', () => {
  assertEquals(buildFirstTouch({ href: 'https://www.hazetechsolutions.com/', referrer: 'https://hazetechsolutions.com/blog', now: NOW }),
    { landing_page: '/', first_seen: '2026-12-08T14:03:00.000Z' })
  assertEquals(buildFirstTouch({ href: 'https://www.hazetechsolutions.com/?fbclid=1&msclkid=2', referrer: '', now: NOW }).click_id, 'fbclid')
  assertEquals(buildFirstTouch({ href: 'not a url' }), null)
})

Deno.test('server: cookie parsed, junk ignored, strings capped at 300', () => {
  const good = { utm_source: 'facebook', referrer: 'https://l.facebook.com/l.php?u=x', landing_page: '/audit?utm_source=facebook&email=a@b.co', click_id: 'fbclid', first_seen: '2026-12-01T00:00:00Z' }
  assertEquals(sourceFromCookieHeader(cookieFor(good)), {
    utm_source: 'facebook', referrer: 'https://l.facebook.com/l.php', landing_page: '/audit?utm_source=facebook',
    click_id: 'fbclid', first_seen: '2026-12-01T00:00:00.000Z',
  })
  assertEquals(sourceFromCookieHeader(`${SOURCE_COOKIE}=%E0%A4%A`), null) // malformed URI encoding
  assertEquals(sourceFromCookieHeader(`${SOURCE_COOKIE}=not-json`), null)
  assertEquals(sourceFromCookieHeader(''), null)
  assertEquals(sourceFromCookieHeader(undefined), null)
  assertEquals(sourceFromCookieHeader('other=1'), null)
  const junk = sanitizeSource({
    utm_source: 'x'.repeat(1000), utm_medium: { nested: 1 }, referrer: 'javascript:alert(1)', landing_page: '//evil.example/x',
    click_id: 'ABC123', first_seen: 'yesterday', extra: 'dropped', utm_term: 'a\nb',
  })
  assertEquals(junk, { utm_source: 'x'.repeat(300), utm_term: 'a b' })
  assertEquals(sanitizeSource([1, 2]), null)
  assertEquals(sanitizeSource({ referrer: 'https://www.hazetechsolutions.com/x' }), null)
  assertEquals(sanitizeSource({ landing_page: 'https://evil.example/' }), null)
})

Deno.test('request: ≤15 plain fields, sensitive keys and card/SSN-shaped values never forwarded', () => {
  const fields = { ssn: '123-45-6789', date_of_birth: '1990-01-01', dob: 'x', password: 'p', card_number: '4242', bank_account: '1', routing_number: '2', credit_score: '700', drivers_license: 'D1', note: 'my card 4242 4242 4242 4242 and 123-45-6789', loan_type: 'SBA', amount_requested: '$50,000', nested: { a: 1 }, empty: '' }
  for (let i = 0; i < 20; i++) fields[`f${i}`] = `v${i}`
  const r = buildRequest({ form: 'contact', summary: 'Wants a site', fields })
  assertEquals(r.form, 'contact')
  assertEquals(Object.keys(r.fields).length, 15)
  for (const bad of ['ssn', 'date_of_birth', 'dob', 'password', 'card_number', 'bank_account', 'routing_number', 'credit_score', 'drivers_license', 'nested', 'empty']) assertEquals(bad in r.fields, false, bad)
  assertEquals(r.fields.note, 'my card [number removed] and [number removed]')
  assertEquals(r.fields.loan_type, 'SBA')
  assertEquals(r.fields.amount_requested, '$50,000')
  assertEquals(buildRequest({}), null)
  assertEquals(buildRequest(null), null)
})

Deno.test('request shapes for the contact form, website audit and checkout', () => {
  assertEquals(leadFormRequest({ source: 'contact', service_interest: 'Website build', business_name: 'Acme', message: 'hi', ref_code_raw: 'ABC' }),
    { form: 'contact', summary: 'Website build for Acme', fields: { service: 'Website build', industry: undefined, website: undefined, goals: undefined, repetitive_task: undefined, payment_process: undefined, vendor_process: undefined, referral_code: 'ABC' } })
  const audit = buildRequest(leadFormRequest({ source: 'audit', url: 'https://acme.co', overall_score: 61, seo_score: 40 }))
  assertEquals(audit, { form: 'audit', summary: 'Website audit for https://acme.co, overall score 61', fields: { website: 'https://acme.co', overall_score: '61', seo_score: '40' } })
  const co = buildRequest(checkoutRequest([
    { name: 'Monthly', billing_cycle: 'monthly', price: 49, products: { name: 'SEO' } },
    { name: 'Monthly', billing_cycle: 'monthly', price: '20.5', products: { name: 'Hosting' } },
  ], { referralCode: 'XYZ' }))
  assertEquals(co, { form: 'checkout', summary: 'Started checkout: SEO – Monthly, Hosting – Monthly (monthly)', fields: { items: 'SEO – Monthly, Hosting – Monthly', billing_cycle: 'monthly', item_count: '2', listed_price: '$69.50', referral_code: 'XYZ' } })
})

Deno.test('subscription from the Stripe objects already in hand', () => {
  const sub = {
    status: 'active', start_date: 1765200000, trial_end: null, canceled_at: null,
    items: { data: [
      { quantity: 1, price: { unit_amount: 4900, currency: 'usd', nickname: 'Pro', recurring: { interval: 'month' } } },
      { quantity: 2, price: { unit_amount: 1000, currency: 'usd', nickname: 'Seat', recurring: { interval: 'month' } } },
    ] },
  }
  assertEquals(subscriptionFromStripe(sub), { plan: 'Pro + Seat', status: 'active', amount: 69, currency: 'usd', interval: 'month', started_at: new Date(1765200000 * 1000).toISOString() })
  assertEquals(subscriptionFromStripe(sub, { plan: 'SEO – Monthly' }).plan, 'SEO – Monthly')
  assertEquals(subscriptionFromStripe({ status: 'trialing', trial_end: 1766000000, items: { data: [] } }), { status: 'trialing', trial_ends_at: new Date(1766000000 * 1000).toISOString() })
  assertEquals(oneTimePurchase({ amountCents: 129900, currency: 'USD', product: 'Website build', paidAt: 1765200000 }),
    { product: 'Website build', status: 'paid_once', amount: 1299, currency: 'usd', interval: 'once', started_at: new Date(1765200000 * 1000).toISOString() })
  assertEquals(sanitizeSubscription({ status: 'weird', amount: -5, currency: 'dollars', plan: { x: 1 } }), null)
  assertEquals(subscriptionFromStripe(null), null)
})

Deno.test('payload builder: the blocks reach HAZECEO sanitized (mocked fetch)', async () => {
  const { sent, opts } = capture()
  const source = sourceFromCookieHeader(cookieFor({ utm_source: 'google', click_id: 'gclid', first_seen: '2026-12-01T00:00:00Z' }))
  assertEquals(await sendToHazeceo('new_customer', 'hts-sub-1', {
    email: 'buyer@acme.co', source,
    request: { form: 'checkout', summary: 's', fields: { ssn: '123-45-6789', plan: 'Pro' } },
    subscription: { plan: 'Pro', status: 'active', amount: 49, currency: 'usd', interval: 'month', secret: 'x' },
  }, opts), 'sent')
  assertEquals(sent[0].data, {
    email: 'buyer@acme.co',
    source: { utm_source: 'google', click_id: 'gclid', first_seen: '2026-12-01T00:00:00.000Z' },
    request: { form: 'checkout', summary: 's', fields: { plan: 'Pro' } },
    subscription: { plan: 'Pro', status: 'active', amount: 49, currency: 'usd', interval: 'month' },
  })
  // Absent blocks are simply left out.
  await sendToHazeceo('new_lead', 'hts-lead-2', { email: 'a@acme.co', source: null, request: undefined }, opts)
  assertEquals(sent[1].data, { email: 'a@acme.co' })
  // A raw, unchecked object is still sanitized.
  await sendToHazeceo('new_lead', 'hts-lead-3', { email: 'a@acme.co', source: { utm_source: 'a'.repeat(900), evil: 1 } }, opts)
  assertEquals(sent[2].data.source, { utm_source: 'a'.repeat(300) })
  assertEquals(new TextEncoder().encode(JSON.stringify(sent[0])).length < 16 * 1024, true)
})

Deno.test('free text: routing/account digits, birth dates and SSNs scrubbed; phones and recent dates kept', () => {
  const r = buildRequest({ summary: 'born 1990-01-01', fields: { goals: 'routing 021000021, dob 01/02/1985, ssn 123 45 6789, call 555-201-3344, launch 12/15/2026' } })
  assertEquals(r.summary, 'born [date removed]')
  assertEquals(r.fields.goals, 'routing [number removed], dob [date removed], ssn [number removed], call 555-201-3344, launch 12/15/2026')
  assertEquals(sanitizeSubscription({ product: 'Processing for SSN 123-45-6789' }).product, 'Processing for SSN [number removed]')
})

Deno.test('body stays under the 16 KB limit even with multibyte junk', async () => {
  const { sent, opts } = capture()
  const big = '😀'.repeat(300)
  const fields = {}
  for (let i = 0; i < 15; i++) fields[`f${i}`] = big
  const src = {}
  for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) src[k] = big
  await sendToHazeceo('new_lead', 'hts-lead-big', { email: 'a@acme.co', name: big, message: big.repeat(5), source: src, request: { form: 'contact', summary: big, fields } }, opts)
  const bytes = new TextEncoder().encode(JSON.stringify(sent[0])).length
  assertEquals(bytes <= 15 * 1024, true, String(bytes))
  assertEquals(sent[0].data.email, 'a@acme.co')
})

Deno.test('GPC server path: Sec-GPC: 1 means the cookie is not read and no source is sent', async () => {
  const cookie = cookieFor({ utm_source: 'google', first_seen: '2026-12-01T00:00:00Z' })
  assertEquals(sourceFromRequest({ headers: { cookie } }), { utm_source: 'google', first_seen: '2026-12-01T00:00:00.000Z' })
  assertEquals(sourceFromRequest({ headers: { cookie, 'sec-gpc': '1' } }), null)
  assertEquals(sourceFromRequest({ headers: { cookie, 'sec-gpc': ['1'] } }), null)
  assertEquals(hasGpcSignal({ headers: { 'sec-gpc': '0' } }), false)
  assertEquals(hasGpcSignal({}), false)
  const { sent, opts } = capture()
  await sendToHazeceo('new_lead', 'hts-lead-gpc', { email: 'a@acme.co', source: sourceFromRequest({ headers: { cookie, 'sec-gpc': '1' } }), request: { form: 'contact' } }, opts)
  assertEquals(sent[0].data, { email: 'a@acme.co', request: { form: 'contact' } })
})

function fakeBrowser({ gpc, cookie = '' } = {}) {
  const writes = []
  const doc = { referrer: 'https://www.google.com/', get cookie() { return cookie }, set cookie(v) { writes.push(v) } }
  const win = { location: { href: 'https://www.hazetechsolutions.com/?utm_source=google', protocol: 'https:' } }
  return { writes, env: { doc, win, nav: gpc === undefined ? {} : { globalPrivacyControl: gpc } } }
}

Deno.test('GPC browser path: no cookie is set, an existing one is deleted', () => {
  const off = fakeBrowser({ gpc: true })
  captureFirstTouch(off.env)
  assertEquals(off.writes, [])
  const existing = fakeBrowser({ gpc: true, cookie: `x=1; ${SOURCE_COOKIE}=abc` })
  captureFirstTouch(existing.env)
  assertEquals(existing.writes, [`${SOURCE_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax; Secure`])
  const on = fakeBrowser({})
  captureFirstTouch(on.env)
  assertEquals(on.writes.length, 1)
  assertEquals(on.writes[0].startsWith(`${SOURCE_COOKIE}=`), true)
  const kept = fakeBrowser({ gpc: false, cookie: `${SOURCE_COOKIE}=abc` })
  captureFirstTouch(kept.env)
  assertEquals(kept.writes, []) // never overwritten
})

Deno.test('cookie holds only the contract fields and no visitor id', () => {
  const src = buildFirstTouch({
    href: 'https://www.hazetechsolutions.com/audit/3f2c9a1e-5b7d-4c11-9a0e-2b6f8d4e1a90?utm_source=x&uid=123&email=a@b.co',
    referrer: 'https://news.example.org/a?id=99', now: NOW,
  })
  assertEquals(Object.keys(src).sort(), ['first_seen', 'landing_page', 'referrer', 'utm_source'])
  assertEquals(src.landing_page, '/audit/:id?utm_source=x')
  assertEquals(buildFirstTouch({ href: 'https://www.hazetechsolutions.com/sign/aB3dE5fG7hJ9kL1mN3pQ', now: NOW }).landing_page, '/sign/:id')
  assertEquals(buildFirstTouch({ href: 'https://www.hazetechsolutions.com/blog/top-10-seo-tips-for-2026', now: NOW }).landing_page, '/blog/top-10-seo-tips-for-2026')
  assertEquals(buildFirstTouch({ href: 'https://www.hazetechsolutions.com/r/ABC1234', now: NOW }).landing_page, '/r/ABC1234')
  assertEquals(sanitizeSource({ landing_page: '/u/someone%40acme.co' }).landing_page, '/u/:id')
})

Deno.test('chat lead forward carries source and request', async () => {
  __resetChatLeadBrakeForTests()
  const { sent, opts } = capture()
  assertEquals(await forwardChatLead('row-9', {
    email: 'v@acme.co', message: 'Left their details in the website chat',
    source: { utm_source: 'tiktok', click_id: 'ttclid' }, request: { form: 'chat', summary: 'Left their email in the website chat' },
  }, '198.51.100.9', opts), 'sent')
  assertEquals(sent[0].data.source, { utm_source: 'tiktok', click_id: 'ttclid' })
  assertEquals(sent[0].data.request, { form: 'chat', summary: 'Left their email in the website chat' })
  __resetChatLeadBrakeForTests()
})
