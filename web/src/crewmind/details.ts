/*
 * Who CrewMind is, for the pages that have to say so — the terms, the
 * privacy policy, the refund policy and the foot of the site.
 */
const email = 'hello@crewmind.us'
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
  /** The US state whose law the terms are read under: the one the LLC is registered in. Empty until it is known: the terms then name none. */
  state: '',
  /** Where the source of the version we run is. Its license (LICENSE, section 13) has us offer it to whoever uses the site: the licenses page links it, and the foot of the site links that page. */
  source: 'https://github.com/sushilgitt/crewmind',
  /** The day these documents last changed. */
  updated: '24 December 2026',
}
