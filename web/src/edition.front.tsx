import { lazy } from 'react'
import type { WebFront } from './editionShape.js'

/*
 * CrewMind's public pages, in front of the app: the front page at `/` for
 * somebody not signed in, what it costs, the terms and the privacy policy —
 * read by anybody, with no account. Every other address is the app's.
 *
 * Fetched only by whoever opens one: this file is read before anything is
 * drawn, so the pages themselves stay out of it.
 */
const Landing = lazy(() => import('./crewmind/Landing.jsx').then((m) => ({ default: m.Landing })))
const Pricing = lazy(() => import('./crewmind/Pricing.jsx').then((m) => ({ default: m.Pricing })))
const Terms = lazy(() => import('./crewmind/Legal.jsx').then((m) => ({ default: m.Terms })))
const Privacy = lazy(() => import('./crewmind/Legal.jsx').then((m) => ({ default: m.Privacy })))

export const front: WebFront = {
  page(path, signedIn) {
    /* With or without a slash at the end. */
    const at = path.length > 1 ? path.replace(/\/+$/, '') : path
    /* The front page, for somebody with no session; signed in, `/` is the app. */
    if (at === '/' && !signedIn) return <Landing />
    if (at === '/pricing') return <Pricing signedIn={signedIn} />
    if (at === '/terms') return <Terms signedIn={signedIn} />
    if (at === '/privacy') return <Privacy signedIn={signedIn} />
    return null
  },
  boot: () => {},
  away: () => null,
}
