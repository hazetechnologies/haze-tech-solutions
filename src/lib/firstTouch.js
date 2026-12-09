// src/lib/firstTouch.js — records where a visitor first came from (utm tags,
// referrer, landing page, which ad network's click id) in a first-party cookie
// `hz_src`, kept 90 days and never overwritten. The server reads it from the
// request cookies on form, chat and checkout requests and forwards it to
// HAZECEO. No third-party script; a click id's VALUE is never stored.
import { SOURCE_COOKIE, SOURCE_MAX_AGE_S, buildFirstTouch } from '../../api/_lib/lead-details.js'

export function captureFirstTouch() {
  try {
    if (typeof document === 'undefined') return
    if (document.cookie.split(';').some((c) => c.trim().startsWith(`${SOURCE_COOKIE}=`))) return
    const src = buildFirstTouch({ href: window.location.href, referrer: document.referrer })
    if (!src) return
    const secure = window.location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = `${SOURCE_COOKIE}=${encodeURIComponent(JSON.stringify(src))}; Max-Age=${SOURCE_MAX_AGE_S}; Path=/; SameSite=Lax${secure}`
  } catch { /* attribution is best-effort; never break the page */ }
}
