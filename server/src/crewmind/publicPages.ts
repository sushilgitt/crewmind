import type { MiddlewareHandler } from 'hono'

/*
 * CrewMind's public pages, which a search engine may list. The app answers
 * every page address with `noindex` (`main.ts`), because its screens are a
 * sign-in to a crawler; these are drawn by the same app and are not. The
 * same addresses as `web/src/edition.front.tsx`. `/` never says it.
 */
const PUBLIC = /^\/(pricing|terms|privacy|refunds)\/?$/

export const listPublicPages: MiddlewareHandler = async (c, next) => {
  await next()
  if (PUBLIC.test(c.req.path)) c.header('x-robots-tag', undefined)
}
