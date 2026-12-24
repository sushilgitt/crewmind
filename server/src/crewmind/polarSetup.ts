import { z } from 'zod'
import { PRICES, Product, planOfProduct, polar, polarIsSandbox, polarToken, products, type Paid, type Period } from './polar.js'

/*
 * CrewMind's six paid products at Polar, made once for each Polar (the
 * sandbox and the real one), its settings, and the webhook when an address
 * is given:
 *
 *   tsx src/crewmind/polarSetup.ts [https://crewmind.us/hooks/polar]
 *
 * Run again it makes only what is missing. It never changes a price: a
 * product people already pay for is not this script's to alter.
 */
const NAMES: Record<Paid, string> = { team: 'Team', company: 'Company', unlimited: 'Unlimited' }
const HOLDS: Record<Paid, string> = {
  team: 'Up to 25 people, 25 GB of files, and AI agents.',
  company: 'Up to 100 people, 100 GB of files, and AI agents.',
  unlimited: 'As many people as you like, 1 TB of files, and AI agents.',
}

if (!polarToken()) {
  console.error('POLAR_ACCESS_TOKEN is not set.')
  process.exit(1)
}
console.log(`Polar: ${polarIsSandbox() ? 'the sandbox' : 'PRODUCTION'}`)

const have = await products()
for (const plan of Object.keys(PRICES) as Paid[]) {
  for (const period of ['month', 'year'] as Period[]) {
    const there = have.find((p) => {
      const is = planOfProduct(p)
      return is?.plan === plan && is.period === period
    })
    if (there) {
      console.log(`  there already: ${there.name}`)
      continue
    }
    const made = await polar('POST', '/products/', Product, {
      name: `CrewMind ${NAMES[plan]} (${period === 'year' ? 'yearly' : 'monthly'})`,
      description: `The ${NAMES[plan]} plan for one CrewMind workspace. ${HOLDS[plan]}`,
      recurring_interval: period,
      prices: [{ amount_type: 'fixed', price_amount: PRICES[plan][period], price_currency: 'usd' }],
      metadata: { crewmind_plan: plan, crewmind_period: period },
    })
    console.log(`  made: ${made.name}, $${PRICES[plan][period] / 100}`)
  }
}

/* Two settings of the organization CrewMind relies on. One person may pay
   for two workspaces, which Polar refuses until it is told; and a plan is
   changed in CrewMind, which knows how many people are here, and not on
   Polar's page for the card. */
const Bag = z.record(z.string(), z.unknown())
const Org = z.object({
  id: z.string(),
  name: z.string(),
  subscription_settings: Bag,
  customer_portal_settings: z.looseObject({ subscription: Bag }),
})
const { items: orgs } = await polar('GET', '/organizations/?limit=2', z.object({ items: z.array(Org) }))
const org = orgs[0]
if (!org || orgs.length > 1) throw new Error('The token should be one organization’s.')
if (org.subscription_settings.allow_multiple_subscriptions === true && org.customer_portal_settings.subscription.update_plan === false) {
  console.log(`  settings right already: ${org.name}`)
} else {
  await polar('PATCH', `/organizations/${org.id}`, Org, {
    subscription_settings: { ...org.subscription_settings, allow_multiple_subscriptions: true },
    customer_portal_settings: {
      ...org.customer_portal_settings,
      subscription: { ...org.customer_portal_settings.subscription, update_plan: false },
    },
  })
  console.log(`  settings changed: ${org.name} takes several subscriptions from one person, and plans are changed in CrewMind`)
}

const url = process.argv[2]
if (url) {
  const Hook = z.object({ url: z.string(), secret: z.string() })
  const { items } = await polar('GET', '/webhooks/endpoints?limit=100', z.object({ items: z.array(z.object({ url: z.string() })) }))
  if (items.some((h) => h.url === url)) console.log(`  webhook there already: ${url}`)
  else {
    const hook = await polar('POST', '/webhooks/endpoints', Hook, {
      url,
      format: 'raw',
      events: ['subscription.created', 'subscription.updated', 'subscription.canceled', 'subscription.revoked'],
    })
    console.log(`  webhook made: ${hook.url}\n  Put this in .env, and nowhere else:\n  POLAR_WEBHOOK_SECRET=${hook.secret}`)
  }
}
