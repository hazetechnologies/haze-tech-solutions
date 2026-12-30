import { Play } from 'lucide-react'
import { reelStill } from '../data/reels'

// Shows only the still: no video is downloaded until the visitor opens it.
export default function ReelCard({ reel, onOpen }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(reel)}
      aria-label={`Play video: ${reel.title}. ${reel.brand}, ${reel.seconds} seconds`}
      className="group block w-full text-left bg-transparent border-0 p-0 cursor-pointer rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
    >
      <span className="relative block overflow-hidden rounded-xl bg-surface" style={{ aspectRatio: '9 / 16' }}>
        <img
          src={reelStill(reel)}
          alt=""
          width="540"
          height="960"
          loading="lazy"
          className="absolute inset-0 w-full h-full object-cover transition-transform duration-300 motion-safe:group-hover:scale-[1.03]"
        />
        <span className="absolute left-3 bottom-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-white" style={{ background: 'rgba(4,13,26,0.82)' }}>
          <Play size={12} fill="currentColor" aria-hidden="true" /> 0:{String(reel.seconds).padStart(2, '0')}
        </span>
      </span>
      <span className="block mt-3 text-text-main text-sm font-semibold leading-snug">{reel.look}</span>
      <span className="block mt-0.5 text-muted text-sm">{reel.brand}</span>
    </button>
  )
}
