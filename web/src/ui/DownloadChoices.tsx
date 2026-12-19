import type { DocFormat } from '../data/download.js'
import { DOCS as W } from '../words/docs.js'

/**
 * The three a written document is downloaded as.
 * A row's download menu and the document's own ⋯ menu draw the same.
 */
export function DownloadChoices({ onPick }: { onPick: (format: DocFormat) => void }) {
  return (
    <div role="menu" data-menu data-testid="download-choices" className="py-1">
      <span className="flex items-center px-3 text-sm text-ink-3" style={{ height: 'var(--row-h)' }}>
        {W.downloadAs}
      </span>
      {(
        [
          ['md', W.asMarkdown],
          ['pdf', W.asPdf],
          ['html', W.asHtml],
        ] as const
      ).map(([format, said]) => (
        <button
          key={format}
          role="menuitem"
          data-row
          data-testid={`download-${format}`}
          onClick={() => onPick(format)}
          className="flex w-full items-center gap-3 px-3 text-left text-base text-ink"
          style={{ height: 'var(--row-h)' }}
        >
          {said}
        </button>
      ))}
    </div>
  )
}
