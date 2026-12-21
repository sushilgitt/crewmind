/*
 * Who CrewMind is, for the pages that have to say so — the terms, the
 * privacy policy and the foot of the site.
 *
 * Anything left in [square brackets] is still to be filled in, and is shown
 * on the public pages exactly as written here.
 */
const email = ''
const phone = '+1 (659) 229-0232'

export const DETAILS = {
  product: 'CrewMind',
  site: 'crewmind.us',
  /** The company that offers the service and is party to the terms. */
  company: 'Bluebarn Deals LLC',
  /** Its registered address. */
  address: '9169 W State St, #1384, Garden City, ID 83714, USA',
  /** Customer Care's telephone. */
  phone,
  /** The same, as a `tel:` link dials it. */
  dial: '+16592290232',
  /** Where questions about the terms, privacy and billing go. Empty until there is one: the pages then give the telephone alone. */
  email,
  /** How the documents say to reach us: “… : {reach}.” and “To use any of these, {ask}.” */
  reach: email ? `${email}, or Customer Care on ${phone}` : `Customer Care on ${phone}`,
  ask: email ? `write to ${email} or call Customer Care on ${phone}` : `call Customer Care on ${phone}`,
  /** Whose law the terms are read under, and where a dispute is heard. */
  law: '[state or country of governing law]',
  /** The day these documents last changed. */
  updated: '21 December 2026',
}
