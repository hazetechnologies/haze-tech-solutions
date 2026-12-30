import { useEffect } from 'react'
import Navbar from './components/Navbar'
import Hero from './components/Hero'
import Services from './components/Services'
import Portfolio from './components/Portfolio'
import About from './components/About'
import Contact from './components/Contact'
import LatestBlog from './components/LatestBlog'
import Footer from './components/Footer'
import ChatWidget from './components/ChatWidget'
import { useHashScroll } from './lib/useHashScroll'
import { SITE_TITLE } from './lib/siteTitle'

export default function MainSite() {
  useHashScroll()
  useEffect(() => { document.title = SITE_TITLE }, [])

  return (
    <div className="min-h-screen bg-background text-text-main font-body">
      <Navbar />
      <main>
        <Hero />
        <Services />
        <Portfolio />
        <About />
        <Contact />
        <LatestBlog />
      </main>
      <Footer />
      <ChatWidget />
    </div>
  )
}
