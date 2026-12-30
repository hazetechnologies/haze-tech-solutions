import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { REELS, reelStill } from '../data/reels'
import { YOUTUBE_VIDEOS } from '../data/youtubeVideos'
import { trackCta } from '../lib/telemetry'

const TEASERS = REELS.slice(0, 4)

// Homepage teaser for /social-media-examples. These are our own brands, so it
// stays visibly apart from the client case studies above it.
export default function ReelStrip() {
  return (
    <div className="flex flex-col lg:flex-row lg:items-center gap-8 lg:gap-14">
      <div className="lg:w-80 shrink-0">
        <h3 className="font-display font-bold text-2xl text-text-main m-0 leading-snug">Social videos you can watch</h3>
        <p className="text-muted mt-3 mb-6 leading-relaxed">
          {YOUTUBE_VIDEOS.length} YouTube videos and {REELS.length} short vertical videos, made for the brands we run ourselves.
        </p>
        <Link to="/social-media-examples" onClick={() => trackCta('portfolio-watch-reels', 'portfolio')} className="btn-secondary inline-flex items-center gap-2 no-underline">
          Watch the videos <ArrowRight size={16} aria-hidden="true" />
        </Link>
      </div>
      <Link
        to="/social-media-examples"
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => trackCta('portfolio-reel-stills', 'portfolio')}
        className="grid grid-cols-4 gap-2 sm:gap-4 flex-1 min-w-0"
      >
        {TEASERS.map((reel) => (
          <img key={reel.slug} src={reelStill(reel)} alt="" width="540" height="960" loading="lazy" className="block w-full h-auto rounded-lg sm:rounded-xl" />
        ))}
      </Link>
    </div>
  )
}
