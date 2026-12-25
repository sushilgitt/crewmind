import { lazy } from 'react'
import type { WebFront } from './editionShape.js'
import { SIZES, shot } from './crewmind/shots.js'

/*
 * CrewMind's public pages, in front of the app: the front page at `/` for
 * somebody not signed in, what it costs, the terms, the refund policy and the privacy policy —
 * read by anybody, with no account. Every other address is the app's.
 *
 * Fetched only by whoever opens one: this file is read before anything is
 * drawn, so the pages themselves stay out of it.
 */
const Landing = lazy(() => import('./crewmind/Landing.jsx').then((m) => ({ default: m.Landing })))
const Pricing = lazy(() => import('./crewmind/Pricing.jsx').then((m) => ({ default: m.Pricing })))
const Terms = lazy(() => import('./crewmind/Legal.jsx').then((m) => ({ default: m.Terms })))
const Refunds = lazy(() => import('./crewmind/Legal.jsx').then((m) => ({ default: m.Refunds })))
const Licenses = lazy(() => import('./crewmind/Legal.jsx').then((m) => ({ default: m.Licenses })))
const Privacy = lazy(() => import('./crewmind/Legal.jsx').then((m) => ({ default: m.Privacy })))

export const front: WebFront = {
  page(path, signedIn) {
    /* With or without a slash at the end. */
    const at = path.length > 1 ? path.replace(/\/+$/, '') : path
    /* The front page, for somebody with no session; signed in, `/` is the app. */
    if (at === '/' && !signedIn) return <Landing />
    if (at === '/pricing') return <Pricing signedIn={signedIn} />
    if (at === '/terms') return <Terms signedIn={signedIn} />
    if (at === '/refunds') return <Refunds signedIn={signedIn} />
    if (at === '/licenses') return <Licenses signedIn={signedIn} />
    if (at === '/privacy') return <Privacy signedIn={signedIn} />
    return null
  },
  /* Somebody arriving at the front page: its code and its first picture
     asked for now, beside each other, rather than one after the other once
     the page has been drawn. */
  boot(path, signedIn) {
    if (path !== '/' || signedIn) return
    void import('./crewmind/Landing.jsx')
    const first = shot('board')
    const link = document.createElement('link')
    link.rel = 'preload'
    link.as = 'image'
    link.href = first.src
    link.imageSrcset = first.srcSet
    link.imageSizes = SIZES.wide
    link.fetchPriority = 'high'
    document.head.append(link)
  },
  away: () => null,
}
