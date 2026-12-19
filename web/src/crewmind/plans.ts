/*
 * CrewMind's plans as people read them: a name, a price and what it holds.
 *
 * The keys and the ceilings are the database's (`plan_people`, `plan_bytes`
 * — migrations 067, 122 and 506) and the server's (`crewmind/ceilings.ts`);
 * what is written here must say the same numbers. The prices are only here:
 * change them in this file and the pricing page and the plan screen follow.
 */
export type PlanKey = 'solo' | 'team' | 'company' | 'unlimited'
export type Period = 'month' | 'year'

export type Plan = {
  key: PlanKey
  name: string
  /** One sentence on who it is for. */
  about: string
  /** US dollars a month, paid monthly; and a year, paid yearly. */
  month: number
  year: number
  people: string
  storage: string
  /** What it has, said as a list under the price. */
  points: string[]
}

export const CURRENCY = '$'

/* A year costs ten months. */
export const PLANS: readonly Plan[] = [
  {
    key: 'solo',
    name: 'Free',
    about: 'For trying CrewMind with one other person.',
    month: 0,
    year: 0,
    people: '2 people',
    storage: '250 MB of files',
    points: ['Projects, tasks, boards and timeline', 'Chat and documents', 'No AI agents or API tokens'],
  },
  {
    key: 'team',
    name: 'Team',
    about: 'For a team that works with AI agents.',
    month: 25,
    year: 250,
    people: 'Up to 25 people',
    storage: '25 GB of files',
    points: ['Everything in Free', 'AI agents, API tokens and connections', 'A public feedback page for each project'],
  },
  {
    key: 'company',
    name: 'Company',
    about: 'For several teams in one workspace.',
    month: 99,
    year: 990,
    people: 'Up to 100 people',
    storage: '100 GB of files',
    points: ['Everything in Team', 'Room for a hundred people'],
  },
  {
    key: 'unlimited',
    name: 'Unlimited',
    about: 'For a whole organization.',
    month: 249,
    year: 2490,
    people: 'As many people as you like',
    storage: '1 TB of files',
    points: ['Everything in Company', 'No ceiling on people'],
  },
]

/** A plan's place in the list: further along is up. */
export const rankOf = (key: string): number => PLANS.findIndex((p) => p.key === key)

export const planNamed = (key: string): Plan | undefined => PLANS.find((p) => p.key === key)

/** A price as it is written: "$25", and "$0" for the free plan. */
export const priceOf = (p: Plan, period: Period): string => `${CURRENCY}${period === 'year' ? p.year : p.month}`
