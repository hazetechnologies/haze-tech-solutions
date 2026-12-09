// src/lib/firstTouch.js — records where a visitor first came from (utm tags,
// referrer, landing page, which ad network's click id) in a first-party cookie
// `hz_src`, kept 90 days and never overwritten. The server reads it from the
// request cookies on form, chat and checkout requests and forwards it to
// HAZECEO. No third-party script; a click id's VALUE is never stored, and the
// cookie holds no visitor id. A browser sending Global Privacy Control gets no
// cookie, and any earlier one is deleted.
import { SOURCE_COOKIE, SOURCE_MAX_AGE_S, buildFirstTouch } from '../../api/_lib/lead-details.js'

export function captureFirstTouch({ doc = globalThis.document, win = globalThis.window, nav = globalThis.navigator } = {}) {
  try {
    if (!doc || !win) return
    const hasCookie = String(doc.cookie || '').split(';').some((c) => c.trim().startsWith(`${SOURCE_COOKIE}=`))
    if (nav?.globalPrivacyControl === true) {
      if (hasCookie) doc.cookie = `${SOURCE_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax${win.location.protocol === 'https:' ? '; Secure' : ''}`
      return
    }
    if (hasCookie) return
    const src = buildFirstTouch({ href: win.location.href, referrer: doc.referrer })
    if (!src) return
    const secure = win.location.protocol === 'https:' ? '; Secure' : ''
    doc.cookie = `${SOURCE_COOKIE}=${encodeURIComponent(JSON.stringify(src))}; Max-Age=${SOURCE_MAX_AGE_S}; Path=/; SameSite=Lax${secure}`
  } catch { /* attribution is best-effort; never break the page */ }
}
