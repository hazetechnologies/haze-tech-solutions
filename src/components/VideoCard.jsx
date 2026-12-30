import { Play } from 'lucide-react'
import { videoCover, videoLength } from '../data/youtubeVideos'

// Shows only our saved cover: YouTube is not contacted until the visitor opens it.
export default function VideoCard({ video, onOpen }) {
  const minutes = Math.floor(video.seconds / 60)
  return (
    <button
      type="button"
      onClick={() => onOpen(video)}
      aria-label={`Play YouTube video: ${video.title}. ${video.brand}, ${minutes} minutes ${video.seconds % 60} seconds`}
      className="group block w-full text-left bg-transparent border-0 p-0 cursor-pointer rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
    >
      <span className="relative block overflow-hidden rounded-xl bg-surface" style={{ aspectRatio: '16 / 9' }}>
        <img
          src={videoCover(video)}
          alt=""
          width="800"
          height="450"
          loading="lazy"
          className="absolute inset-0 w-full h-full object-cover transition-transform duration-300 motion-safe:group-hover:scale-[1.03]"
        />
        <span className="absolute right-2 bottom-2 sm:right-3 sm:bottom-3 inline-flex items-center gap-1.5 rounded-full px-2 py-1 sm:px-3 sm:py-1.5 text-xs font-semibold text-white" style={{ background: 'rgba(4,13,26,0.82)' }}>
          <Play size={12} fill="currentColor" aria-hidden="true" /> {videoLength(video)}
        </span>
      </span>
      <span className="block mt-3 text-text-main text-sm sm:text-base font-semibold leading-snug">{video.title}</span>
      <span className="block mt-1 text-muted text-sm">{video.brand}</span>
    </button>
  )
}
