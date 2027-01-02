import { useEffect, useRef, useState } from 'react'
import { X, ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react'
import { reelVideo, reelStill } from '../data/reels'
import { videoEmbed, videoPage } from '../data/youtubeVideos'
import { CREDITS_NOTE } from '../data/sportsCredits'
import { trackCta } from '../lib/telemetry'

const roundBtn = 'w-11 h-11 rounded-full flex items-center justify-center shrink-0 cursor-pointer text-text-main border border-white/20 bg-white/5 hover:bg-white/15 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary'

// The parent gives this a key per reel, so each reel starts with a clean state.
function ReelVideo({ reel }) {
  const [failed, setFailed] = useState(false)

  if (failed) {
    return (
      <div role="alert" className="reel-dialog-video flex flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-text-main m-0">This video did not load. Check your connection and try again.</p>
        <button type="button" className="btn-secondary" onClick={() => setFailed(false)}>Try again</button>
      </div>
    )
  }
  return (
    <video
      src={reelVideo(reel)}
      poster={reelStill(reel)}
      controls
      autoPlay
      playsInline
      onError={() => setFailed(true)}
      aria-label={`${reel.title}, ${reel.brand}`}
      className="reel-dialog-video"
    />
  )
}

// YouTube refuses to play in a page that hides its address, hence the referrer policy.
function YouTubeVideo({ video }) {
  return (
    <iframe
      src={videoEmbed(video)}
      title={`${video.title}, ${video.brand}`}
      allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
      className="reel-dialog-video"
    />
  )
}

// Full-size player for a reel or, when it has an `id`, a YouTube video. A native <dialog> gives us the focus trap, Escape and the
// return of focus to the card that opened it.
export default function ReelPlayer({ reel, position, total, onStep, onOrder, onClose }) {
  const dialogRef = useRef(null)
  const onYouTube = Boolean(reel.id)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog.open) dialog.showModal()
    const before = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    return () => {
      document.documentElement.style.overflow = before
      if (dialog.open) dialog.close()
    }
  }, [])

  const close = () => dialogRef.current.close()

  return (
    <dialog
      ref={dialogRef}
      // StrictMode closes and reopens the dialog on mount; ignore that late event.
      onClose={() => { if (!dialogRef.current?.open) onClose() }}
      onClick={(e) => { if (e.target === dialogRef.current) close() }}
      aria-labelledby="reel-title"
      className={`reel-dialog${onYouTube ? ' reel-dialog-wide' : ''}`}
    >
      <div className="reel-dialog-layout">
        <div className="reel-dialog-bar flex items-center gap-2">
          {total > 1 && (
            <>
              <button type="button" className={roundBtn} onClick={() => onStep(-1)} aria-label="Previous video"><ChevronLeft size={20} aria-hidden="true" /></button>
              <button type="button" className={roundBtn} onClick={() => onStep(1)} aria-label="Next video"><ChevronRight size={20} aria-hidden="true" /></button>
              <span className="text-muted text-sm" aria-live="polite">{position} of {total}</span>
            </>
          )}
          <button type="button" className={`${roundBtn} ml-auto`} onClick={close} aria-label="Close video"><X size={20} aria-hidden="true" /></button>
        </div>
        {onYouTube ? <YouTubeVideo key={reel.slug} video={reel} /> : <ReelVideo key={reel.slug} reel={reel} />}
        <div className="reel-dialog-text min-w-0">
          <p className="text-primary text-sm font-semibold m-0">{reel.brand}</p>
          <h2 id="reel-title" className="text-text-main text-xl font-semibold leading-snug mt-1 mb-3">{reel.title}</h2>
          <p className="text-muted text-sm leading-relaxed m-0">
            {!onYouTube && <><span className="text-text-main">{reel.look}.</span>{' '}</>}{reel.text}
          </p>
          {reel.note && <p className="text-muted text-sm leading-relaxed mt-2 mb-0">{reel.note}</p>}
          {onYouTube ? (
            <a href={videoPage(reel)} target="_blank" rel="noopener" className="inline-flex items-center gap-2 min-h-[44px] mt-2 text-sm font-semibold text-primary">
              Watch on YouTube <ExternalLink size={14} aria-hidden="true" />
            </a>
          ) : reel.words ? (
            <details key={reel.slug} className="mt-4 text-sm">
              <summary className="cursor-pointer text-text-main py-2">Read what the voice says</summary>
              <p className="text-muted leading-relaxed mt-1 mb-0">{reel.words}</p>
            </details>
          ) : (
            <p className="text-muted text-sm mt-4 mb-0">Music only, no voice.</p>
          )}
          {reel.credits && (
            <details key={`${reel.slug}-credits`} className="mt-1 text-sm">
              <summary className="cursor-pointer text-text-main py-2">Photo and film credits</summary>
              <ul className="list-none p-0 mt-1 mb-0 flex flex-col gap-3 text-muted leading-relaxed">
                {reel.credits.map((c) => (
                  <li key={c.url} className="break-words">
                    <a href={c.url} target="_blank" rel="noopener" className="text-primary">{c.what}</a>. {c.by},{' '}
                    <a href={c.licenseUrl} target="_blank" rel="noopener" className="text-primary">{c.license}</a>.
                  </li>
                ))}
              </ul>
              <p className="text-muted leading-relaxed mt-3 mb-0">{CREDITS_NOTE}</p>
            </details>
          )}
          {/* No plan sells full-length YouTube videos, so those go to the contact form. */}
          {onYouTube ? (
            <a href="/#contact" onClick={() => trackCta('videos-ask-from-player', 'social-examples', { reel: reel.slug })} className="btn-secondary no-underline mt-4 sm:mt-0 sm:ml-6">
              Ask about videos like this
            </a>
          ) : !reel.news && (
            <button type="button" onClick={() => { trackCta('videos-order-from-player', 'social-examples', { reel: reel.slug }); onOrder(); close() }} className="btn-primary mt-5">
              Order videos like this
            </button>
          )}
        </div>
      </div>
    </dialog>
  )
}
