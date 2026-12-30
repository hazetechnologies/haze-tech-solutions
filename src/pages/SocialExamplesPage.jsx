import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import Navbar from '../components/Navbar'
import Footer from '../components/Footer'
import ReelCard from '../components/ReelCard'
import ReelPlayer from '../components/ReelPlayer'
import { REELS, REEL_BRANDS } from '../data/reels'
import { SITE_TITLE } from '../lib/siteTitle'
import { trackCta, trackEvent } from '../lib/telemetry'

const ALL = 'All'

export default function SocialExamplesPage() {
  const [brand, setBrand] = useState(ALL)
  const [openSlug, setOpenSlug] = useState(null)

  useEffect(() => {
    document.title = 'Social Media Video Examples — Haze Tech Solutions'
    // Several pages set no title of their own and would keep this one.
    return () => { document.title = SITE_TITLE }
  }, [])

  const shown = brand === ALL ? REELS : REELS.filter((r) => r.brand === brand)
  const index = shown.findIndex((r) => r.slug === openSlug)

  const open = (reel) => {
    setOpenSlug(reel.slug)
    trackEvent('reel_opened', { reel: reel.slug, brand: reel.brand })
  }
  const step = (by) => open(shown[(index + by + shown.length) % shown.length])

  return (
    <div className="min-h-screen bg-background text-text-main font-body">
      <Navbar />
      <main className="max-w-6xl mx-auto px-5 sm:px-6 pt-28 pb-20">
        <header className="max-w-2xl">
          <h1 className="font-display font-black m-0" style={{ fontSize: 'clamp(1.9rem, 5vw, 3.1rem)', lineHeight: 1.12 }}>
            Social videos you can watch right here
          </h1>
          <p className="text-muted text-lg leading-relaxed mt-5 mb-0">
            {REELS.length} short vertical videos made for the brands we run ourselves. Each one is
            the size and length of an Instagram Reel, TikTok or YouTube Short. Pick one to play it with sound.
          </p>
        </header>

        <div role="group" aria-label="Show videos by brand" className="flex flex-wrap gap-2 mt-9 mb-8">
          {[ALL, ...REEL_BRANDS].map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={brand === b}
              onClick={() => setBrand(b)}
              className={`min-h-[44px] px-4 rounded-full text-sm font-semibold cursor-pointer border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                brand === b ? 'bg-primary text-background border-primary' : 'bg-transparent text-text-main border-white/20 hover:border-primary'
              }`}
            >
              {b}
            </button>
          ))}
        </div>

        <ul className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-8 sm:gap-x-6 sm:gap-y-10 list-none p-0 m-0">
          {shown.map((reel) => (
            <li key={reel.slug}><ReelCard reel={reel} onOpen={open} /></li>
          ))}
        </ul>

        <section className="mt-20 pt-12 border-t border-white/10 flex flex-col md:flex-row md:items-center gap-6 justify-between">
          <div className="max-w-xl">
            <h2 className="font-display font-bold text-2xl m-0">Want videos like these for your business?</h2>
            <p className="text-muted mt-3 mb-0 leading-relaxed">Start with a free look at your social media accounts.</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link to="/free-social-audit" onClick={() => trackCta('reels-free-social-audit', 'social-examples')} className="btn-primary">
              Get a free social audit <ArrowRight size={16} aria-hidden="true" />
            </Link>
            <Link to="/services/social-media" onClick={() => trackCta('reels-see-service', 'social-examples')} className="btn-secondary">
              See the service
            </Link>
          </div>
        </section>
      </main>
      <Footer />

      {index >= 0 && (
        <ReelPlayer reel={shown[index]} position={index + 1} total={shown.length} onStep={step} onClose={() => setOpenSlug(null)} />
      )}
    </div>
  )
}
