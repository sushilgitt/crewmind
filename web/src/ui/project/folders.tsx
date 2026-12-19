import { useState } from 'react'
import { Icon } from '../glyphs.jsx'
import { Dialog, Popover, TintRail, folderColor, notALogin } from '../kit.jsx'
import { LOCALE } from '../../data/words.js'
import { LABEL } from '../../data/tools.js'
import { DOCS as W } from '../../words/docs.js'
import { type DocRow, Slot } from '../Docs.jsx'
import { type DragKit, Grip, dropTarget } from '../filesDrag.jsx'

/**
 * Folders in a project's Files.
 *
 * A folder's row at the head of the list, the path at the head of a folder,
 * and the two small windows: a folder's name, and where to move something. All drawn from the project's folders, which
 * are held as one list (`useProjectContent`), so none of them waits on a
 * request to open.
 */

/** A folder at the top is level one; none deeper than this. */
export const DEEPEST_FOLDER = 4

export const byName = (a: DocRow, b: DocRow) => a.name.localeCompare(b.name, LOCALE, { numeric: true, sensitivity: 'base' })

/** The folders' order in the list: pinned first, the latest pin first, then
    the rest by name. */
export const byPinThenName = (a: DocRow, b: DocRow) =>
  a.pinned_at && b.pinned_at ? b.pinned_at.localeCompare(a.pinned_at) : a.pinned_at ? -1 : b.pinned_at ? 1 : byName(a, b)

/** The folders from the top down to this one, itself last. */
export function pathTo(id: string | null, byId: Map<string, DocRow>): DocRow[] {
  const out: DocRow[] = []
  let at = id ? byId.get(id) : undefined
  while (at && out.length < 16) {
    out.unshift(at)
    at = at.folder_id ? byId.get(at.folder_id) : undefined
  }
  return out
}

/** How many levels a folder brings with it: itself, and its deepest folder below. */
export function levelsIn(id: string, folders: DocRow[]): number {
  const under = folders.filter((f) => f.folder_id === id)
  return (
    1 +
    under.reduce(
      (most, f) =>
        Math.max(
          most,
          levelsIn(
            f.id,
            folders.filter((x) => x.id !== id),
          ),
        ),
      0,
    )
  )
}

/** A folder and everything inside it, by id. */
export function within(id: string, folders: DocRow[]): Set<string> {
  const out = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const f of folders)
      if (f.folder_id && out.has(f.folder_id) && !out.has(f.id)) {
        out.add(f.id)
        grew = true
      }
  }
  return out
}

/**
 * A folder as a row at the head of the list.
 * It opens its folder; its menu renames, moves and
 * deletes it; it is a target for a row dragged onto it and for files from
 * the desktop, and can itself be picked up and put in another folder.
 */
export function FolderRow({
  f,
  where,
  onOpen,
  onRename,
  onMove,
  onDelete,
  mayEdit,
  mayDelete,
  onNear,
  drag,
  onWhere,
  onPin,
  onTint,
}: {
  f: DocRow
  /** The folder it is in, said under its name when the list is not that folder — words found it elsewhere. */
  where?: string | null | undefined
  onOpen: (f: DocRow) => void
  onRename: (f: DocRow) => void
  onMove: (f: DocRow) => void
  onDelete: (f: DocRow) => void
  mayEdit: (f: DocRow) => boolean
  mayDelete: (f: DocRow) => boolean
  /** The hand is on it: read it ahead, so it opens whole. */
  onNear?: ((id: string) => void) | undefined
  drag?: { kit: DragKit; begin: (f: DocRow, e: React.DragEvent) => void; end: () => void } | undefined
  onWhere?: ((id: string) => void) | undefined
  /** Pin it at the head of the folders, or let it go; absent for a reader. */
  onPin?: ((f: DocRow, pinned: boolean) => void) | undefined
  /** Give it a colour, or its own back with null — for whoever may rename it. */
  onTint?: ((f: DocRow, tint: number | null) => void) | undefined
}) {
  const pending = f.id.startsWith('pending:')
  const editable = !pending && mayEdit(f)
  const deletable = !pending && mayDelete(f)
  const target = pending ? {} : dropTarget(drag?.kit, f.id, f.name, f.mark_tint ?? null)
  /* The swatches, opened from the menu's Colour and hung where the menu was. */
  const [colouring, setColouring] = useState(false)
  const tintable = editable && Boolean(onTint)
  return (
    <div
      data-folder
      data-folder-id={f.id}
      data-row
      draggable={editable && Boolean(drag)}
      data-dragging={drag?.kit.held?.row?.id === f.id || undefined}
      onDragStart={(e) => drag?.begin(f, e)}
      onDragEnd={() => drag?.end()}
      {...target}
      onPointerEnter={() => onNear?.(f.id)}
      onPointerDown={() => onNear?.(f.id)}
      onClick={(e) => {
        if (pending || (e.target as Element).closest('button:not([data-open-folder]),a,input')) return
        onOpen(f)
      }}
      className="drop-target group flex cursor-pointer items-center gap-3 px-3 py-2"
    >
      {editable && drag && <Grip />}
      <span className="flex size-12 shrink-0 items-center justify-center" data-folder-tint={f.mark_tint ?? 'own'}>
        <Icon name="folder" size={32} style={{ color: folderColor(f.mark_tint) }} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col items-start gap-1 text-left">
        <button data-open-folder disabled={pending} className="w-full truncate text-left text-base text-ink">
          {f.name}
        </button>
        <span className="flex w-full min-w-0 items-center gap-1 text-sm text-ink-2">
          <span className="shrink-0">{W.folder}</span>
          {where && (
            <>
              <span className="shrink-0">{W.in}</span>
              <button
                data-file-folder
                onClick={() => f.folder_id && onWhere?.(f.folder_id)}
                className="flex min-w-0 shrink items-center gap-1 truncate text-left underline-offset-2 hover:underline"
              >
                <Icon name="folder" size={12} className="shrink-0" />
                <span className="truncate">{where}</span>
              </button>
            </>
          )}
        </span>
      </span>
      {/* The pin, as a file row's: under the pointer on a computer, always
          on a phone or a tablet, and standing, in the accent, once pinned.
          In the first of a file row's three slots, the second held empty —
          a folder has nothing to download — so every pin and every menu
          stands in one column: */}
      <Slot>
        {onPin && !pending && (
          <button
            data-testid="folder-pin"
            aria-pressed={Boolean(f.pinned_at)}
            aria-label={f.pinned_at ? W.unpinName(f.name) : W.pinName(f.name)}
            title={f.pinned_at ? W.unpin : W.pinToTop}
            onClick={() => onPin(f, !f.pinned_at)}
            className={`flex size-8 shrink-0 items-center justify-center rounded-full mouse:hover:bg-[var(--hover)] ${
              f.pinned_at ? '' : 'opacity-0 on-group-hover:opacity-100 focus-visible:opacity-100 max-[1023px]:opacity-100'
            }`}
            style={{ color: f.pinned_at ? 'var(--accent)' : 'var(--ink-3)' }}
          >
            <Icon name="pin" size={16} />
          </button>
        )}
      </Slot>
      <Slot />
      {!(editable || deletable) && <Slot />}
      {(editable || deletable) && (
        <span data-slot className="relative flex size-8 shrink-0 items-center justify-center" onClick={(e) => e.stopPropagation()}>
          {/* The swatches: a small panel of their own, hung where the menu
              hung, drawn whole. A press is the change, and closes it. */}
          {tintable && (
            /* Hung from the slot's foot and right edge, as the menu is. */
            <span className="absolute right-0 bottom-0 flex">
              <Popover
                label={null}
                open={colouring}
                onOpenChange={setColouring}
                width={392}
                align="right"
                fit
                panelLabel={W.colourFor(f.name)}
              >
                {(close) => (
                  <div data-testid="folder-colours" className="flex flex-col gap-2 p-2">
                    <span className="px-2 pt-1 text-sm text-ink-3">{W.folderColour}</span>
                    <TintRail
                      tint={f.mark_tint ?? null}
                      ownTintIcon="folder"
                      ownTint={folderColor(null)}
                      said={W.colourFor(f.name)}
                      ownSaid={W.defaultColour}
                      onTint={(tint) => {
                        close()
                        onTint?.(f, tint)
                      }}
                    />
                  </div>
                )}
              </Popover>
            </span>
          )}
          <Popover
            shape="bare"
            width={232}
            align="right"
            sheet={false}
            testId="folder-menu"
            said={W.moreFor(f.name)}
            label={
              <span className="flex size-8 items-center justify-center rounded-full text-ink-3 opacity-0 mouse:hover:bg-[var(--hover)] on-group-hover:opacity-100 group-focus-within:opacity-100 in-[[aria-expanded=true]]:opacity-100 max-[1023px]:opacity-100">
                <Icon name="ellipsis" size={16} />
              </span>
            }
          >
            {(close) => (
              <div role="menu" data-menu className="py-1">
                {editable &&
                  (
                    [
                      ['rename-folder', 'compose', W.rename, onRename],
                      ['move-folder', 'folder', W.moveTo, onMove],
                    ] as const
                  ).map(([testId, icon, said, act]) => (
                    <button
                      key={testId}
                      role="menuitem"
                      data-row
                      data-testid={testId}
                      onClick={() => {
                        close()
                        act(f)
                      }}
                      className="flex w-full items-center gap-3 px-3 text-left text-base text-ink"
                      style={{ height: 'var(--row-h)' }}
                    >
                      <Icon name={icon} size={16} />
                      {said}
                    </button>
                  ))}
                {tintable && (
                  <button
                    role="menuitem"
                    data-row
                    data-testid="colour-folder"
                    onClick={() => {
                      close()
                      setColouring(true)
                    }}
                    className="flex w-full items-center gap-3 px-3 text-left text-base text-ink"
                    style={{ height: 'var(--row-h)' }}
                  >
                    <span className="flex size-4 items-center justify-center">
                      <span className="size-3 rounded-full" style={{ background: folderColor(f.mark_tint) }} />
                    </span>
                    {W.colour}
                  </button>
                )}
                {deletable && (
                  <button
                    role="menuitem"
                    data-row
                    data-testid="delete-folder"
                    onClick={() => {
                      close()
                      onDelete(f)
                    }}
                    className="flex w-full items-center gap-3 px-3 text-left text-base text-danger"
                    style={{ height: 'var(--row-h)' }}
                  >
                    <Icon name="trash" size={16} />
                    {W.deleteFolder}
                  </button>
                )}
              </div>
            )}
          </Popover>
        </span>
      )}
    </div>
  )
}

/**
 * Where a folder is: Files, and the folders down to this one, each a way
 * back up — and a place to drop a row, which moves it there. Recently
 * Deleted's head is the same path, one step long, with its own glyph.
 */
export function FolderPath({
  path,
  onTop,
  onOpen,
  drag,
  here: hereAs,
}: {
  /** From the top down to the open folder, itself last, each with its colour. */
  path: { id: string; name: string; mark_tint?: number | null | undefined }[]
  onTop: () => void
  onOpen: (id: string) => void
  drag?: DragKit | undefined
  /** The last step's glyph, when it is not a folder. */
  here?: { icon: 'trash'; name: string } | undefined
}) {
  const crumb = (target: string | null, label: string, go: () => void, tint: number | null = null) => (
    <button
      data-crumb={target ?? 'top'}
      onClick={go}
      {...dropTarget(drag, target, label, tint)}
      className="drop-target flex h-8 min-w-0 shrink items-center truncate rounded-full px-2 text-ink-2 mouse:hover:bg-[var(--hover)]"
    >
      <span className="truncate">{label}</span>
    </button>
  )
  const here = hereAs ?? path[path.length - 1]
  const hereTint = hereAs ? null : (path[path.length - 1]?.mark_tint ?? null)
  return (
    <nav aria-label={W.whereItIs} data-testid="folder-path" className="-ml-2 flex h-8 min-w-0 shrink-0 items-center gap-1 text-base">
      {crumb(null, LABEL.files ?? '', onTop)}
      {(hereAs ? path : path.slice(0, -1)).map((f) => (
        <span key={f.id} className="flex min-w-0 shrink items-center gap-1">
          <span aria-hidden className="text-ink-3">
            ›
          </span>
          {crumb(f.id, f.name, () => onOpen(f.id), f.mark_tint ?? null)}
        </span>
      ))}
      {here && (
        <span className="flex min-w-0 shrink-0 items-center gap-1">
          <span aria-hidden className="text-ink-3">
            ›
          </span>
          <span
            data-crumb-here
            data-folder-tint={hereAs ? undefined : (hereTint ?? 'own')}
            aria-current="page"
            className="flex min-w-0 items-center gap-2 truncate px-2 font-medium text-ink"
          >
            {hereAs ? (
              <Icon name={hereAs.icon} size={16} className="shrink-0 text-ink-2" />
            ) : (
              <Icon name="folder" size={16} className="shrink-0" style={{ color: folderColor(hereTint) }} />
            )}
            <span className="truncate">{here.name}</span>
          </span>
        </span>
      )}
    </nav>
  )
}

/** A folder's name, asked for a new one or a new name. */
export function FolderNameDialog({
  title,
  initial,
  action,
  onClose,
  onDone,
}: {
  title: string
  initial: string
  action: string
  onClose: () => void
  onDone: (name: string) => void
}) {
  const [name, setName] = useState(initial)
  const go = () => {
    onDone(name.trim() || W.untitledFolder)
    onClose()
  }
  return (
    <Dialog
      title={title}
      testId="folder-name"
      onClose={onClose}
      footer={
        <div className="flex flex-1 items-center justify-end gap-2">
          <button onClick={onClose} className="h-8 px-3 text-base font-medium text-ink-2">
            {W.cancel}
          </button>
          <button
            data-testid="folder-name-done"
            onClick={go}
            className="flex h-8 items-center rounded-full px-4 text-base font-medium bg-accent text-on-accent"
          >
            {action}
          </button>
        </div>
      }
    >
      <label className="flex flex-col gap-1 px-4 pt-2 pb-4">
        <span className="text-sm text-ink-3">{W.folderName}</span>
        <input
          {...notALogin}
          autoFocus
          data-testid="folder-name-field"
          value={name}
          maxLength={300}
          placeholder={W.untitledFolder}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && go()}
          className="h-10 rounded-[var(--r-row)] px-3 text-base outline-none bg-sunken text-ink"
        />
      </label>
    </Dialog>
  )
}

/**
 * Where to move a row: the project's folders by their path, narrowed by a
 * field, with the top level first. Its list has a height of its own, so the
 * window is drawn whole and does not change size as the field narrows it.
 * Not offered: where it is already, a folder itself and anything inside it,
 * and a folder that would take a moved folder past the fourth level.
 */
export function MoveDialog({
  row,
  folders,
  onClose,
  onMove,
}: {
  row: DocRow
  folders: DocRow[]
  onClose: () => void
  onMove: (to: string | null) => void
}) {
  const [words, setWords] = useState('')
  const standing = folders.filter((f) => !f.id.startsWith('pending:'))
  const byId = new Map(standing.map((f) => [f.id, f]))
  const banned = row.kind === 'folder' ? within(row.id, standing) : new Set<string>()
  const brings = row.kind === 'folder' ? levelsIn(row.id, standing) : 0
  const entries = standing
    .map((f) => {
      const path = pathTo(f.id, byId)
      return { f, names: path.map((p) => p.name), depth: path.length }
    })
    .sort((a, b) => a.names.join('\u0000').localeCompare(b.names.join('\u0000'), LOCALE, { numeric: true, sensitivity: 'base' }))
  const w = words.trim().toLowerCase()
  const shown = w ? entries.filter((e) => e.names.join(' / ').toLowerCase().includes(w)) : entries
  const go = (to: string | null) => {
    onMove(to)
    onClose()
  }
  const entry = (key: string, to: string | null, names: string[], off: boolean, tint: number | null = null) => (
    <button
      key={key}
      role="menuitem"
      data-row
      data-testid="move-target"
      data-folder-id={to ?? 'top'}
      disabled={off}
      onClick={() => go(to)}
      className="flex w-full shrink-0 items-center gap-3 px-4 text-left text-base disabled:opacity-40"
      style={{ height: 'var(--row-h)' }}
    >
      <Icon name={to ? 'folder' : 'doc'} size={16} className="shrink-0" style={{ color: to ? folderColor(tint) : 'var(--ink-3)' }} />
      <span className="min-w-0 flex-1 truncate">
        {names.slice(0, -1).map((n, i) => (
          <span key={i} className="text-ink-3">{`${n} / `}</span>
        ))}
        <span className="text-ink">{names[names.length - 1]}</span>
      </span>
    </button>
  )
  return (
    <Dialog
      title={W.moveName(row.name)}
      testId="move-file"
      onClose={onClose}
      footer={
        <div className="flex flex-1 items-center justify-end gap-2">
          <button onClick={onClose} className="h-8 px-3 text-base font-medium text-ink-2">
            {W.cancel}
          </button>
        </div>
      }
    >
      <div className="flex flex-col gap-2 pt-2 pb-2">
        <div className="px-4">
          <input
            {...notALogin}
            autoFocus
            data-testid="move-find"
            value={words}
            placeholder={W.findFolder}
            onChange={(e) => setWords(e.target.value)}
            className="h-10 w-full rounded-[var(--r-row)] px-3 text-base outline-none bg-sunken text-ink"
          />
        </div>
        {/* A height of its own, so narrowing never resizes the window. */}
        <div role="menu" className="flex h-72 flex-col overflow-y-auto">
          {!w && entry('top', null, [`${LABEL.files ?? ''} · ${W.topLevel}`], (row.folder_id ?? null) === null)}
          {shown.map((e) =>
            entry(
              e.f.id,
              e.f.id,
              e.names,
              banned.has(e.f.id) || e.f.id === row.folder_id || e.depth + brings > DEEPEST_FOLDER,
              e.f.mark_tint ?? null,
            ),
          )}
          {w && shown.length === 0 && <p className="px-4 py-2 text-base text-ink-3">{W.noFolderMatches}</p>}
        </div>
      </div>
    </Dialog>
  )
}
