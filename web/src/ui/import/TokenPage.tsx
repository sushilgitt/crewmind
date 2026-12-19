import type { Source } from '../../data/imports.js'
import { IMPORT_FROM as W } from '../../words/importFrom.js'
import { TOP_BAR } from '../../words/topBar.js'
import { Icon } from '../icons.jsx'

/**
 * The page where each product makes the key its import asks for, opened
 * in a new tab beside the field. Each is the product's own
 * address as its documentation gives it. Plane's lives under a workspace
 * whose address the person has not typed yet, so it is the reference's
 * page that says where the key is made. Trello is read from a file and
 * asks for no key.
 */
const PAGES: Partial<Record<Source, { href: string; said: string }>> = {
  linear: { href: 'https://linear.app/settings/account/security', said: W.makeKey },
  jira: { href: 'https://id.atlassian.com/manage-profile/security/api-tokens', said: W.makeToken },
  asana: { href: 'https://app.asana.com/0/my-apps', said: W.makeToken },
  plane: { href: 'https://developers.plane.so/api-reference/introduction', said: W.howToKey },
  clickup: { href: 'https://app.clickup.com/settings/apps', said: W.makeToken },
}

/** The panel's head: what it asks for, and the link to where that is made. */
export function KeyHead({ source, label }: { source: Source; label: string }) {
  const page = PAGES[source]
  const host = page ? new URL(page.href).host : ''
  return (
    <div className="flex items-baseline gap-3">
      <span className="min-w-px flex-1 text-base text-ink">{label}</span>
      {page && (
        <a
          data-testid="import-token-page"
          href={page.href}
          target="_blank"
          rel="noopener noreferrer"
          title={TOP_BAR.opensAt(host)}
          className="flex shrink-0 items-center gap-1 text-sm text-accent"
        >
          {page.said}
          <span className="sr-only">{TOP_BAR.opensAt(host)}</span>
          <Icon name="away" size={12} />
        </a>
      )}
    </div>
  )
}
