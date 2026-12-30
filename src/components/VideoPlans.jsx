import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { effectivePrice } from '../lib/pricing'
import { trackCta } from '../lib/telemetry'
import PurchaseModal from './PurchaseModal'

// Social Media Starter, Growth and Pro. Ids, because names and order can be edited in the admin.
const PRODUCT_IDS = [
  'a2c5a996-997d-4a89-9838-16d1c2b41462',
  '570dbc41-ad4b-4b1f-8bc8-f6cdb6eb9c86',
  'c855faed-231f-43d8-8c00-d99293840fdf',
]

// Monthly only: checkout opens a subscription, and the annual Stripe prices of
// these products are one-time prices, which Stripe refuses there.
const monthlyPlan = (product) =>
  (product.subscription_plans || []).find((p) => p.active && p.billing_cycle === 'monthly' && p.stripe_price_id)

const features = (product) =>
  (product.description || '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('•')).map((l) => l.replace(/^•\s*/, ''))

export default function VideoPlans() {
  const [products, setProducts] = useState(null)
  const [chosen, setChosen] = useState(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { data, error } = await supabase
        .from('products')
        .select('id, name, description, base_price, subscription_plans(id, name, active, billing_cycle, discount_percent, price, stripe_price_id)')
        .eq('active', true)
        .in('id', PRODUCT_IDS)
      if (cancelled) return
      if (error) console.error('[VideoPlans] load failed:', error)
      setProducts(PRODUCT_IDS.map((id) => data?.find((p) => p.id === id)).filter((p) => p && monthlyPlan(p)))
    })()
    return () => { cancelled = true }
  }, [])

  if (!products) return <p role="status" className="text-muted m-0" style={{ minHeight: 420 }}>Loading the plans…</p>
  if (products.length === 0) {
    return (
      <div role="alert">
        <p className="text-text-main mt-0 mb-5">The plans did not load. Tell us what you need and we will reply with a price.</p>
        <a href="/#contact" onClick={() => trackCta('videos-plans-failed-contact', 'social-examples')} className="btn-primary no-underline">Contact us</a>
      </div>
    )
  }

  return (
    <>
      <ul className="grid lg:grid-cols-3 gap-5 list-none p-0 m-0">
        {products.map((product) => {
          const plan = monthlyPlan(product)
          const name = product.name.replace(/^.*?— ?/, '')
          return (
            <li key={product.id} className="flex flex-col rounded-2xl border border-white/15 bg-white/5 p-6">
              <h3 className="font-display font-bold text-lg m-0">{name}</h3>
              <p className="mt-3 mb-5">
                <span className="font-display font-bold text-3xl">${effectivePrice(plan, product).toLocaleString('en-US')}</span>
                <span className="text-muted"> a month</span>
              </p>
              <ul className="list-none p-0 m-0 mb-7 grid gap-2.5 text-sm leading-relaxed">
                {features(product).map((f) => (
                  <li key={f} className="flex gap-2.5"><Check size={16} className="text-primary shrink-0 mt-1" aria-hidden="true" /><span>{f}</span></li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => { trackCta('videos-order-plan', 'social-examples', { product_id: product.id, plan_id: plan.id }); setChosen({ product, plan }) }}
                className="btn-primary justify-center w-full mt-auto"
              >
                Order {name}
              </button>
            </li>
          )
        })}
      </ul>
      {chosen && <PurchaseModal product={chosen.product} plan={chosen.plan} onClose={() => setChosen(null)} />}
    </>
  )
}
