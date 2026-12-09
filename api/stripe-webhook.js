// api/stripe-webhook.js
// Stripe sends signed events here. Body must be the raw bytes for signature
// verification, so we disable Vercel's bodyParser at the file level — the
// reason this lives in its own file rather than under api/website.js.
import { createClient } from '@supabase/supabase-js'
import { getStripe, getWebhookSecret } from './_lib/stripe.js'
import { emitNotification } from './_lib/notifications.js'
import { awardCommissionIfReferred } from './_lib/affiliate-commissions.js'
import { hazeceoEventId, sendToHazeceo } from './_lib/hazeceo.js'
import { oneTimePurchase, subscriptionFromStripe } from './_lib/lead-details.js'

export const config = { api: { bodyParser: false } }

async function readRawBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  return Buffer.concat(chunks)
}

function adminClient() {
  return createClient(
    process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
  )
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'method_not_allowed' })
  }

  const sig = req.headers['stripe-signature']
  if (!sig) return res.status(400).json({ error: 'missing_signature' })

  let stripe, secret, raw
  try {
    [stripe, secret, raw] = await Promise.all([getStripe(), getWebhookSecret(), readRawBody(req)])
  } catch (e) {
    console.error('webhook setup failed:', e)
    // 500 → Stripe retries
    return res.status(500).json({ error: 'config_error', message: e.message })
  }
  if (!secret) {
    console.error('webhook: STRIPE_WEBHOOK_SECRET not configured')
    return res.status(500).json({ error: 'webhook_secret_missing' })
  }

  let event
  try {
    event = stripe.webhooks.constructEvent(raw, sig, secret)
  } catch (e) {
    return res.status(400).json({ error: 'bad_signature', message: e.message })
  }

  const sb = adminClient()
  // A paid purchase → HAZECEO "new_customer" (live-mode events only, never test
  // payments). The event id is the Stripe object id, so a redelivery is a
  // duplicate HAZECEO ignores. Never throws.
  // `subscription` is built from the event object only (no extra Stripe calls).
  const toHazeceo = (id, c, message, subscription) => event.livemode
    ? sendToHazeceo('new_customer', id, { name: c?.name, email: c?.email, phone: c?.phone, company: c?.company, message, page: 'https://www.hazetechsolutions.com/', subscription })
    : null
  // Our own catalog names for the bought plan(s): a database read, not Stripe.
  const planLabel = async (planIds) => {
    const ids = String(planIds || '').split('+').map((s) => s.trim()).filter(Boolean).slice(0, 10)
    if (!event.livemode || !ids.length) return ''
    try {
      const { data } = await sb.from('subscription_plans').select('name, products:product_id(name)').in('id', ids)
      return (data || []).map((p) => [p.products?.name, p.name].filter(Boolean).join(' – ')).filter(Boolean).join(', ')
    } catch { return '' }
  }
  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object
        // Subscription mode: link the new sub to the client via metadata
        const clientId = session.metadata?.client_id
        if (session.mode === 'subscription' && session.subscription && clientId) {
          const sub = await stripe.subscriptions.retrieve(session.subscription)
          // Was this subscription already recorded? (webhook redelivery guard)
          const { data: priorSub } = await sb.from('subscriptions').select('id').eq('stripe_subscription_id', sub.id).maybeSingle()
          const { error: subErr } = await sb.from('subscriptions').upsert({
            client_id: clientId,
            stripe_customer_id: sub.customer,
            stripe_subscription_id: sub.id,
            stripe_price_id: sub.items.data[0]?.price?.id ?? null,
            status: sub.status,
            current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
            cancel_at_period_end: sub.cancel_at_period_end,
            updated_at: new Date().toISOString(),
          }, { onConflict: 'stripe_subscription_id' })
          // Also stamp the customer id back onto the client if missing
          await sb.from('clients').update({ stripe_customer_id: sub.customer })
            .eq('id', clientId).is('stripe_customer_id', null)
          // Notify only on first creation (skip redeliveries). Best-effort.
          if (!priorSub) {
            const { data: subClient } = await sb.from('clients').select('id, name, email, phone, company').eq('id', clientId).maybeSingle()
            await emitNotification(sb, 'subscription.created', {
              clientId,
              clientName: subClient?.name,
              clientEmail: subClient?.email,
              planName: sub.items.data[0]?.price?.nickname || undefined,
            })
            // Only once the subscription is saved and actually paid: an async
            // payment method completes checkout unpaid, and a free trial pays nothing.
            if (!subErr && session.payment_status === 'paid') await toHazeceo(hazeceoEventId('hts-sub', sub.id), subClient,
              `Started a subscription${sub.items.data[0]?.price?.nickname ? `: ${sub.items.data[0].price.nickname}` : ''}`,
              subscriptionFromStripe(sub, { plan: await planLabel(session.metadata?.subscription_plan_id || session.metadata?.subscription_plan_ids) }))
            // Affiliate commission on first subscription (idempotent; never throws).
            const firstAmount = sub.items.data[0]?.price?.unit_amount ?? null
            if (firstAmount > 0) {
              await awardCommissionIfReferred(sb, {
                clientId,
                baseAmountCents: firstAmount,
                sourceTable: 'subscriptions',
                sourceId: sub.id,
                eventKey: `first_payment:subscription:${sub.id}`,
              })
            }
          }
        }
        // One-time purchase (one-time plan or cart): no subscription row, so
        // this is the only place it is confirmed paid.
        if (session.mode === 'payment' && session.payment_status === 'paid' && clientId) {
          const { data: buyer } = await sb.from('clients').select('id, name, email, phone, company').eq('id', clientId).maybeSingle()
          await toHazeceo(hazeceoEventId('hts-checkout', session.id), buyer,
            `One-time purchase${session.amount_total != null ? `: $${(session.amount_total / 100).toFixed(2)}` : ''}`,
            oneTimePurchase({
              amountCents: session.amount_total, currency: session.currency, paidAt: event.created,
              product: await planLabel(session.metadata?.subscription_plan_id || session.metadata?.subscription_plan_ids),
            }))
        }
        break
      }

      case 'customer.subscription.updated': {
        const sub = event.data.object
        await sb.from('subscriptions').update({
          status: sub.status,
          stripe_price_id: sub.items.data[0]?.price?.id ?? null,
          current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
          cancel_at_period_end: sub.cancel_at_period_end,
          updated_at: new Date().toISOString(),
        }).eq('stripe_subscription_id', sub.id)
        break
      }

      case 'customer.subscription.deleted': {
        const sub = event.data.object
        await sb.from('subscriptions').update({
          status: 'canceled',
          cancel_at_period_end: true,
          updated_at: new Date().toISOString(),
        }).eq('stripe_subscription_id', sub.id)
        break
      }

      case 'invoice.paid': {
        const inv = event.data.object
        // One-off invoices we sent: link by stripe_invoice_id. Guard on the
        // current status (.neq paid + .select) so Stripe webhook redeliveries
        // only flip — and only notify — on the FIRST transition to paid.
        const { data: transitioned } = await sb.from('invoices').update({
          status: 'paid',
          paid_date: new Date((inv.status_transitions?.paid_at ?? inv.created) * 1000).toISOString().slice(0, 10),
        }).eq('stripe_invoice_id', inv.id).neq('status', 'paid').select('id')
        // Notify only for a tracked invoice that just became paid. Best-effort.
        if (transitioned && transitioned.length > 0) {
          const { data: payer } = await sb.from('clients').select('id, name, email, phone, company').eq('stripe_customer_id', inv.customer).maybeSingle()
          await emitNotification(sb, 'invoice.paid', {
            clientId: payer?.id,
            clientName: payer?.name,
            clientEmail: payer?.email,
            amount: inv.amount_paid != null ? (inv.amount_paid / 100).toFixed(2) : undefined,
          })
          await toHazeceo(hazeceoEventId('hts-invoice', inv.id), payer,
            `Paid an invoice${inv.amount_paid != null ? `: $${(inv.amount_paid / 100).toFixed(2)}` : ''}`,
            oneTimePurchase({
              amountCents: inv.amount_paid, currency: inv.currency,
              paidAt: inv.status_transitions?.paid_at ?? inv.created,
              product: inv.lines?.data?.[0]?.description || inv.description || 'Invoice',
            }))
          // Affiliate commission on first paid invoice (idempotent; never throws).
          if (payer?.id && inv.amount_paid > 0) {
            await awardCommissionIfReferred(sb, {
              clientId: payer.id,
              baseAmountCents: inv.amount_paid,
              sourceTable: 'invoices',
              sourceId: inv.id,
              eventKey: `first_payment:invoice:${inv.id}`,
            })
          }
        }
        break
      }

      case 'invoice.payment_failed': {
        const inv = event.data.object
        await sb.from('invoices').update({
          status: 'overdue',
        }).eq('stripe_invoice_id', inv.id)
        // Optional: log to audit_log here
        break
      }

      default:
        // Unhandled event types — ack with 200 so Stripe doesn't retry
        break
    }
    return res.status(200).json({ received: true })
  } catch (e) {
    console.error(`webhook handler ${event.type} failed:`, e)
    // Return 500 so Stripe retries
    return res.status(500).json({ error: 'handler_error', message: e.message })
  }
}
