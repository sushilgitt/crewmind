import { z } from 'zod'
import { PAY, PRICES, paddle, paddleIsSandbox, paddleKey, planOfPrice, type Paid, type Period } from './paddle.js'

/*
 * What CrewMind needs at Paddle, made once for each Paddle (the sandbox and
 * the real one): its three products with their six prices, and, when the
 * site's address is given, the webhook, the token the checkout page opens
 * with, and the default payment link:
 *
 *   tsx src/crewmind/paddleSetup.ts [https://crewmind.us]
 *
 * Run again it makes only what is missing. It never changes what a price
 * charges: one people already pay for is not this script's to alter.
 */
const NAMES: Record<Paid, string> = { team: 'Starter', company: 'Pro', unlimited: 'Advanced' }
/* In whole pounds, euros and Australian dollars. */
const LOCAL: Record<Paid, Record<Period, [gbp: number, eur: number, aud: number]>> = {
  team: { month: [8, 9, 15], year: [80, 90, 150] },
  company: { month: [32, 37, 59], year: [320, 370, 590] },
  unlimited: { month: [95, 110, 175], year: [950, 1100, 1750] },
}
const money = (cents: number, currency_code: string) => ({ amount: String(cents), currency_code })

if (!paddleKey()) {
  console.error('PADDLE_API_KEY is not set.')
  process.exit(1)
}
console.log(`Paddle: ${paddleIsSandbox() ? 'the sandbox' : 'LIVE'}`)

const Bag = z.record(z.string(), z.unknown()).nullable()
const Made = z.object({
  id: z.string(),
  billing_cycle: z.object({ interval: z.string() }).nullable(),
  quantity: z.object({ minimum: z.number(), maximum: z.number() }),
  custom_data: Bag,
})
const Product = z.object({ id: z.string(), name: z.string(), prices: z.array(Made).default([]) })

const have = await paddle('GET', '/products?status=active&include=prices&per_page=200', z.array(Product))
for (const plan of Object.keys(PRICES) as Paid[]) {
  const name = NAMES[plan]
  const product =
    have.find((p) => p.name === name) ??
    (await paddle('POST', '/products', Product, { name, tax_category: 'saas', description: `CrewMind ${name} plan` }))
  console.log(`  ${name}: ${product.id}`)
  for (const period of ['month', 'year'] as Period[]) {
    const by = period === 'year' ? 'yearly' : 'monthly'
    /* What the server knows a price by, and one plan to a workspace. */
    const ours = { custom_data: { crewmind_plan: plan, crewmind_period: period }, quantity: { minimum: 1, maximum: 1 } }
    const there = product.prices.find((p) => p.billing_cycle?.interval === period)
    if (there) {
      const known = planOfPrice(there)
      if (known?.plan !== plan || known.period !== period || there.quantity.maximum !== 1) {
        await paddle('PATCH', `/prices/${there.id}`, z.unknown(), ours)
      }
      console.log(`    ${by}, there already: ${there.id}`)
      continue
    }
    const [gbp, eur, aud] = LOCAL[plan][period]
    const made = await paddle('POST', '/prices', Made, {
      product_id: product.id,
      name: period === 'year' ? 'Yearly' : 'Monthly',
      description: `${name} ${by}`,
      billing_cycle: { interval: period, frequency: 1 },
      trial_period: { interval: 'day', frequency: 7 },
      unit_price: money(PRICES[plan][period], 'USD'),
      unit_price_overrides: [
        { country_codes: ['GB'], unit_price: money(gbp * 100, 'GBP') },
        { country_codes: ['IE'], unit_price: money(eur * 100, 'EUR') },
        { country_codes: ['AU'], unit_price: money(aud * 100, 'AUD') },
      ],
      ...ours,
    })
    console.log(`    ${by}, made: ${made.id}`)
  }
}

const site = process.argv[2]?.replace(/\/+$/, '')
if (site) {
  const url = `${site}/hooks/paddle`
  const Hook = z.object({ destination: z.string(), endpoint_secret_key: z.string() })
  const hooks = await paddle('GET', '/notification-settings', z.array(Hook))
  const hook =
    hooks.find((h) => h.destination === url) ??
    (await paddle('POST', '/notification-settings', Hook, {
      description: 'CrewMind plans',
      type: 'url',
      destination: url,
      api_version: 1,
      traffic_source: 'all',
      subscribed_events: ['created', 'activated', 'trialing', 'updated', 'past_due', 'paused', 'resumed', 'canceled'].map(
        (e) => `subscription.${e}`,
      ),
    }))
  const Token = z.object({ name: z.string(), token: z.string(), status: z.string() })
  const tokens = await paddle('GET', '/client-tokens', z.array(Token))
  const token =
    tokens.find((t) => t.name === 'CrewMind checkout' && t.status === 'active') ??
    (await paddle('POST', '/client-tokens', Token, { name: 'CrewMind checkout', description: `The checkout page, ${site}${PAY}` }))
  /* Last: a key that may not do this one has done the rest. */
  console.log(`  webhook: ${url}\n  Put these in .env, and nowhere else:`)
  console.log(`PADDLE_CLIENT_TOKEN=${token.token}\nPADDLE_WEBHOOK_SECRET=${hook.endpoint_secret_key}`)
  await paddle('PATCH', '/settings/checkout-url', z.unknown(), { default_url: `${site}${PAY}` })
  console.log(`  default payment link: ${site}${PAY}`)
}
