import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDown } from 'lucide-react'
import Navbar from '../components/Navbar'
import Footer from '../components/Footer'
import ReelCard from '../components/ReelCard'
import VideoCard from '../components/VideoCard'
import ReelPlayer from '../components/ReelPlayer'
import VideoPlans from '../components/VideoPlans'
import { REELS, REEL_BRANDS } from '../data/reels'
import { YOUTUBE_VIDEOS } from '../data/youtubeVideos'
import { SITE_TITLE } from '../lib/siteTitle'
import { trackCta, trackEvent } from '../lib/telemetry'

const ALL = 'All'
const inBrand = (list, brand) => (brand === ALL ? list : list.filter((v) => v.brand === brand))

export default function SocialExamplesPage() {
  const [brand, setBrand] = useState(ALL)
  const [openSlug, setOpenSlug] = useState(null)
  const orderRef = useRef(null)
  const orderAfterClose = useRef(false)

  useEffect(() => {
    document.title = 'Social Media Video Examples — Haze Tech Solutions'
    // Several pages set no title of their own and would keep this one.
    return () => { document.title = SITE_TITLE }
  }, [])

  const goToOrder = () => {
    orderRef.current.scrollIntoView()
    orderRef.current.focus({ preventScroll: true })
  }
  // The player holds the focus and the page scroll until it is gone, so wait for that.
  useEffect(() => {
    if (openSlug || !orderAfterClose.current) return
    orderAfterClose.current = false
    goToOrder()
  }, [openSlug])

  const videos = inBrand(YOUTUBE_VIDEOS, brand)
  const reels = inBrand(REELS, brand).filter((r) => !r.news)
  const news = inBrand(REELS, brand).filter((r) => r.news)
  // Previous and next stay within the group the visitor opened.
  const group = [videos, reels, news].find((list) => list.some((v) => v.slug === openSlug)) ?? []
  const index = group.findIndex((v) => v.slug === openSlug)

  const open = (item) => {
    setOpenSlug(item.slug)
    trackEvent('reel_opened', { reel: item.slug, brand: item.brand })
  }
  const step = (by) => open(group[(index + by + group.length) % group.length])

  return (
    <div className="min-h-screen bg-background text-text-main font-body">
      <Navbar />
      <main className="max-w-6xl mx-auto px-5 sm:px-6 pt-28 pb-20">
        <header className="max-w-2xl">
          <h1 className="font-display font-black m-0" style={{ fontSize: 'clamp(1.9rem, 5vw, 3.1rem)', lineHeight: 1.12 }}>
            Social videos you can watch right here
          </h1>
          <p className="text-muted text-lg leading-relaxed mt-5 mb-0">
            {YOUTUBE_VIDEOS.length} YouTube videos and {REELS.length} short vertical videos, all made for the
            brands we run ourselves. Pick one to play it with sound.
          </p>
          <button type="button" onClick={() => { trackCta('videos-order-top', 'social-examples'); goToOrder() }} className="btn-primary mt-7">
            Order videos <ArrowDown size={16} aria-hidden="true" />
          </button>
        </header>

        <div role="group" aria-label="Show videos by brand" className="flex flex-wrap gap-2 mt-9 mb-12">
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

        {videos.length > 0 && (
          <section aria-labelledby="youtube-videos" className="mb-16">
            <h2 id="youtube-videos" className="font-display font-bold text-2xl m-0">YouTube videos</h2>
            <p className="text-muted mt-2 mb-7 leading-relaxed">Full-length videos from our brands&rsquo; own channels.</p>
            <ul className="grid grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-7 sm:gap-x-6 sm:gap-y-9 list-none p-0 m-0">
              {videos.map((video) => (
                <li key={video.slug}><VideoCard video={video} onOpen={open} /></li>
              ))}
            </ul>
          </section>
        )}

        {reels.length > 0 && (
          <section aria-labelledby="short-videos" className="mb-16">
            <h2 id="short-videos" className="font-display font-bold text-2xl m-0">Short vertical videos</h2>
            <p className="text-muted mt-2 mb-7 leading-relaxed">The size and length of an Instagram Reel, TikTok or YouTube Short.</p>
            <ul className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-8 sm:gap-x-6 sm:gap-y-10 list-none p-0 m-0">
              {reels.map((reel) => (
                <li key={reel.slug}><ReelCard reel={reel} onOpen={open} /></li>
              ))}
            </ul>
          </section>
        )}

        {news.length > 0 && (
          <section aria-labelledby="sports-news">
            <h2 id="sports-news" className="font-display font-bold text-2xl m-0">Sports news</h2>
            <p className="text-muted mt-2 mb-7 leading-relaxed max-w-2xl">
              News and commentary from Haze Sports, our own sports brand, made January 1, 2027. Not connected to or
              endorsed by the NFL, its teams or its players.
            </p>
            <ul className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-8 sm:gap-x-6 sm:gap-y-10 list-none p-0 m-0">
              {news.map((reel) => (
                <li key={reel.slug}><ReelCard reel={reel} onOpen={open} /></li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="order" className="mt-20 pt-12 border-t border-white/10">
          <h2 id="order" ref={orderRef} tabIndex={-1} className="font-display font-bold text-2xl m-0 scroll-mt-28 outline-none">Order videos for your business</h2>
          <p className="text-muted mt-2 mb-8 leading-relaxed max-w-2xl">
            Every plan includes short videos and graphics made for your brand each month. Pick one, create your account and pay securely with Stripe.
          </p>
          <VideoPlans />
          <p className="text-muted mt-8 mb-0 leading-relaxed">
            Need full-length YouTube videos, or something else?{' '}
            <a href="/#contact" onClick={() => trackCta('videos-contact', 'social-examples')} className="text-primary font-semibold">Tell us what you need</a>.
            {' '}Not sure yet?{' '}
            <Link to="/free-social-audit" onClick={() => trackCta('reels-free-social-audit', 'social-examples')} className="text-primary font-semibold">Get a free social audit</Link>{' '}
            or{' '}
            <Link to="/services/social-media" onClick={() => trackCta('reels-see-service', 'social-examples')} className="text-primary font-semibold">read about the service</Link>.
          </p>
        </section>
      </main>
      <Footer />

      {index >= 0 && (
        <ReelPlayer reel={group[index]} position={index + 1} total={group.length} onStep={step} onOrder={() => { orderAfterClose.current = true }} onClose={() => setOpenSlug(null)} />
      )}
    </div>
  )
}
