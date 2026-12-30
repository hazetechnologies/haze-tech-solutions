import { useLayoutEffect } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'

// A link to another page opens it at the top. Back/forward keep the browser's own
// position, and /#section links are handled by useHashScroll.
export default function useScrollReset() {
  const { pathname, hash } = useLocation()
  const type = useNavigationType()

  useLayoutEffect(() => {
    if (type !== 'POP' && !hash) window.scrollTo({ top: 0, behavior: 'instant' })
    // Only a new page counts, not a change of hash or query on the same page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])
}
