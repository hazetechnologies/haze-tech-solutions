const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

// Homepage sections (#services, #contact ...) only exist on the homepage. From any
// other page, go to the homepage first; useHashScroll finishes the job there.
// Components that only live on the homepage can leave navigate out.
export function goToSection(hash, navigate) {
  const el = document.querySelector(hash)
  if (el) el.scrollIntoView({ behavior: calm() ? 'instant' : 'smooth' })
  else navigate?.(`/${hash}`)
}
