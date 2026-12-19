import { useEffect, useRef } from 'react'
import { MAKE, SAYS } from '../../data/words.js'
import { PROJECT_SAID as W } from '../../words/project.js'
import { api } from '../../data/api.js'
import { LinkDialog, GoingRows, FilesFilters, byRecent, fits, says, whoseFits, DocsRows, isImage, pinPressed } from '../Docs.jsx'
import { Toolbar, PageTitle, Popover, Find, EmptyState } from '../kit.jsx'
import { Icon, type IconName } from '../glyphs.jsx'
import { LABEL } from '../../data/tools.js'
import { type ProjectProps } from '../Project.jsx'
import { type ProjectFrame } from './useProjectFrame.js'
import { type ProjectContent } from './useProjectContent.js'
import { TemplateRows } from './templateRows.jsx'
import { RecentlyDeleted, readBin } from './recentlyDeleted.jsx'
import { DEEPEST_FOLDER, FolderNameDialog, FolderPath, FolderRow, MoveDialog, byPinThenName, levelsIn, pathTo, within } from './folders.jsx'
import { DOCS } from '../../words/docs.js'
import { type DocRow } from '../Docs.jsx'
import { type DragKit, DragCard, pickUp } from '../filesDrag.jsx'

/** The glyph a row is carried by in the hand. */
const iconOf = (f: DocRow): IconName =>
  f.kind === 'folder' ? 'folder' : f.kind === 'link' ? 'link' : f.kind === 'document' ? 'doc' : isImage(f) ? 'image' : 'clip'

/**
 * Files: one list of the place on the screen.
 * The top level or a folder, its folders first and then its files; or, with
 * a type or words set at the top, the whole project flat. Filters in one
 * row, Recently Deleted a place at the end of it, and rows picked up and
 * put in folders.
 */
export function filesList({
  canWrite,
  objectId,
  onNavigate,
  files,
  setFiles,
  answered,
  found,
  findSettled,
  more,
  readMore,
  shown,
  load,
  newDocument,
  doors,
  docsType,
  setDocsType,
  docsWhose,
  setDocsWhose,
  inBin,
  openBin,
  projectId,
  mayBin,
  meId,
  docsWords,
  setDocsWords,
  linking,
  setLinking,
  picker,
  going,
  dropping,
  setDropping,
  sendUp,
  putUp,
  putUpInto,
  stopUp,
  addLink,
  mayDelete,
  onDelete,
  mayEdit,
  folders,
  inFolder,
  folderId,
  place,
  folderGone,
  newFolder,
  renameFolder,
  pinFolder,
  tintFolder,
  moveWithUndo,
  dropFolder,
  nearFolder,
  naming,
  setNaming,
  moving,
  setMoving,
  dragging,
  setDragging,
  dragFrozen,
}: {
  /** Whether a row by this author is the reader's to change — rename, move. */
  mayEdit: (authorId: string | undefined) => boolean
  /** Whether a row by this author is the reader's to delete. */
  mayDelete: (authorId: string | undefined) => boolean
  onDelete: (f: { id: string; name: string }) => void
  /** Who is reading: whose rows are theirs. */
  meId: string
  projectId: string
  /** Whether Recently Deleted is offered: somebody who may delete anything here. */
  mayBin: boolean
} & Pick<ProjectProps, 'canWrite' | 'objectId'> &
  Pick<ProjectFrame, 'onNavigate' | 'shown'> &
  Pick<
    ProjectContent,
    | 'load'
    | 'files'
    | 'setFiles'
    | 'answered'
    | 'found'
    | 'findSettled'
    | 'more'
    | 'readMore'
    | 'newDocument'
    | 'doors'
    | 'docsType'
    | 'setDocsType'
    | 'docsWhose'
    | 'setDocsWhose'
    | 'inBin'
    | 'openBin'
    | 'docsWords'
    | 'setDocsWords'
    | 'linking'
    | 'setLinking'
    | 'picker'
    | 'going'
    | 'dropping'
    | 'setDropping'
    | 'sendUp'
    | 'putUp'
    | 'putUpInto'
    | 'stopUp'
    | 'addLink'
    | 'folders'
    | 'inFolder'
    | 'folderId'
    | 'place'
    | 'folderGone'
    | 'newFolder'
    | 'renameFolder'
    | 'pinFolder'
    | 'tintFolder'
    | 'moveWithUndo'
    | 'dropFolder'
    | 'nearFolder'
    | 'naming'
    | 'setNaming'
    | 'moving'
    | 'setMoving'
    | 'dragging'
    | 'setDragging'
    | 'dragFrozen'
  >): React.ReactNode {
  if (shown !== 'files' || objectId) return false
  /* The rows held for this place, type and whose, and what the server found
     for the words beyond them; narrowed here too, so a row drawn before the
     server has it lands where it belongs. */
  const held = files ?? []
  const pool = found ? [...held, ...found.filter((f) => !held.some((h) => h.id === f.id))] : held
  const listed = pool.filter((f) => f.kind !== 'folder')
  const words = docsWords.trim()
  const wordsLow = words.toLowerCase()
  /* The whole project, flat: a type or words set at the top level. */
  const flat = !inFolder && (docsType !== null || words !== '')
  const inPlace = listed.filter((f) => (inFolder ? f.folder_id === folderId : flat ? true : (f.folder_id ?? null) === null))
  const ofType = docsType ? inPlace.filter((f) => fits(f, docsType)) : inPlace
  const theirs = ofType.filter((f) => whoseFits(f, docsWhose, meId))
  const live = theirs.filter((f) => says(f, docsWords)).sort(byRecent)
  /* The project's folders: the ones here as the list's first rows, pinned
     first and then by name — a type set hides them; words at the top find
     them at any depth. */
  const allFolders = folders ?? []
  const byId = new Map(allFolders.map((f) => [f.id, f]))
  const liveFolders = docsType
    ? []
    : allFolders
        .filter(
          (f) =>
            (flat ? true : (f.folder_id ?? null) === (inFolder ? folderId : null)) &&
            (!wordsLow || f.name.toLowerCase().includes(wordsLow)),
        )
        .sort(byPinThenName)
  /* Nothing moves under the hand: while a row is held, the list is the one
     it was when the drag began. */
  if (dragging?.row) dragFrozen.current ??= { rows: live, folders: liveFolders }
  else dragFrozen.current = null
  const rows = dragFrozen.current?.rows ?? live
  const folderList = dragFrozen.current?.folders ?? liveFolders
  /* The path at the head of a folder: from the folders held, or from what
     its page said while they are still on their way. */
  const path = folderId && byId.has(folderId) ? pathTo(folderId, byId) : place ? [...place.path, place] : []
  const openFolder = (id: string) => {
    const f = byId.get(id)
    if (f?.number) onNavigate({ kind: `folder:${f.number}`, objectId: null })
  }
  const toTop = () => onNavigate({ kind: null, objectId: null })
  const mayChange = (f: DocRow) => canWrite && mayEdit(f.author_id)

  /* What may land where — a row anywhere but where it is, a folder nowhere
     inside itself nor past the fourth level; files from the desktop into
     any folder. */
  const takes = (target: string | null): boolean => {
    if (!dragging) return false
    if (!dragging.row) return target !== null || inFolder
    const r = dragging.row
    if (target === r.id || (r.folder_id ?? null) === target) return false
    if (r.kind === 'folder') {
      if (target && within(r.id, allFolders).has(target)) return false
      const depth = target ? pathTo(target, byId).length : 0
      if (depth + levelsIn(r.id, allFolders) > DEEPEST_FOLDER) return false
    }
    return true
  }
  const kit: DragKit = {
    held: dragging,
    takes,
    hover: (over) => setDragging((d) => d && { ...d, over }),
    drop: (target, dropped) => {
      const was = dragging
      setDragging(null)
      setDropping(false)
      if (dropped?.length) return putUpInto(dropped, target)
      const row = was?.row ? (byId.get(was.row.id) ?? pool.find((f) => f.id === was.row?.id)) : null
      if (row && mayChange(row)) moveWithUndo(row, target)
    },
  }
  const drag = canWrite
    ? {
        kit,
        begin: (f: DocRow, e: React.DragEvent) => {
          pickUp(e, f.id)
          const at = { x: e.clientX, y: e.clientY }
          const row = { id: f.id, name: f.name, kind: f.kind, folder_id: f.folder_id ?? null, icon: iconOf(f), tint: f.mark_tint ?? null }
          /* A frame later: a page changed under the row in the same task
             as its dragstart is a drag Chrome gives up on. */
          requestAnimationFrame(() => setDragging({ row, over: null, at }))
        },
        end: () => setDragging(null),
      }
    : undefined

  const emptyProject =
    answered &&
    !inBin &&
    !inFolder &&
    !docsType &&
    docsWhose === 'recent' &&
    !words &&
    going.length === 0 &&
    rows.length === 0 &&
    folderList.length === 0
  /* Every picture's copy for showing, for a pinned document's page: its
     own, which the page answers beside it, or a row's. */
  const thumbs = new Map(
    listed.flatMap((f) => [
      ...(f.thumb_url ? [[f.id, f.thumb_url] as const] : []),
      ...(f.preview?.picture && f.preview.picture_url ? [[f.preview.picture, f.preview.picture_url] as const] : []),
    ]),
  )
  const folderRows = folderList.map((f) => (
    <FolderRow
      key={f.id}
      f={f}
      where={flat && f.folder_id ? (byId.get(f.folder_id)?.name ?? null) : null}
      onWhere={openFolder}
      onOpen={(x) => openFolder(x.id)}
      onRename={(x) => setNaming({ folder: x })}
      onMove={setMoving}
      onDelete={(x) => {
        dropFolder(x.id)
        onDelete(x)
      }}
      mayEdit={mayChange}
      mayDelete={(x) => mayDelete(x.author_id)}
      onNear={nearFolder}
      drag={drag}
      /* Pinned by anybody who may add to the project, as a file is;
         coloured by whoever may rename it. */
      onPin={
        canWrite
          ? (x, pinned) => {
              pinPressed()
              void pinFolder(x, pinned)
            }
          : undefined
      }
      onTint={(x, tint) => void tintFolder(x, tint)}
    />
  ))
  return (
    <div
      data-foot
      className="reads flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto"
      /* Files dropped anywhere on Files go up, as chosen ones do; the page
         says it will take them while they are held over it. Over a
         folder's row they go into that folder instead. */
      data-dropping={(dropping && !dragging?.over) || undefined}
      onDragOver={(e) => {
        if (!canWrite || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDropping(true)
        if (!dragging) setDragging({ row: null, over: null, at: { x: e.clientX, y: e.clientY } })
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setDropping(false)
        if (dragging && !dragging.row) setDragging(null)
      }}
      onDrop={(e) => {
        if (!canWrite || !e.dataTransfer.files.length) return
        e.preventDefault()
        setDropping(false)
        setDragging(null)
        putUp(e.dataTransfer.files)
      }}
    >
      <Toolbar>
        <span className="mr-auto flex min-w-px items-center gap-3">
          <PageTitle>{LABEL.files}</PageTitle>
          {/* One way in for what Files holds — a document, a folder, a
              file, a link — beside its name, as the other tools make
              theirs. `docs/specs/docs.md`, "One way in". */}
          {canWrite && (
            <Popover
              shape="bare"
              width={264}
              sheet={false}
              testId="docs-add"
              said={W.addToDocs}
              label={
                <span data-control className="flex size-9 shrink-0 items-center justify-center rounded-full bg-track text-ink-2">
                  <Icon name="plusThin" size={15} />
                </span>
              }
            >
              {(close) => (
                <div role="menu" data-menu className="py-1">
                  {(
                    [
                      ['create-new-document', 'doc', MAKE.newDocument, () => void newDocument()],
                      /* Made where the screen is: in the open folder, or at the top. */
                      ['create-new-folder', 'folder', DOCS.newFolder, () => setNaming({ folder: null })],
                      ['upload-file', 'upload', W.uploadFile, () => picker.current?.click()],
                      ['create-add-link', 'link', MAKE.addLink, () => setLinking(true)],
                    ] as const
                  ).map(([testId, icon, said, act]) => (
                    <button
                      key={testId}
                      role="menuitem"
                      data-row
                      data-testid={testId}
                      onClick={() => {
                        close()
                        act()
                      }}
                      className="flex w-full items-center gap-3 px-3 text-left text-base text-ink"
                      style={{ height: 'var(--row-h)' }}
                    >
                      <Icon name={icon} size={16} className="text-ink-2" />
                      {said}
                    </button>
                  ))}
                  {/* Or from a shape. */}
                  <TemplateRows
                    onPick={(template) => {
                      close()
                      void newDocument(template)
                    }}
                  />
                </div>
              )}
            </Popover>
          )}
        </span>
        {/* Type and whose on the bar, left of the magnifier — the author's,
            2 December 2026: a row of their own under the bar was a second
            band of chrome for two chips. Not over an empty project, where
            they would narrow nothing, nor in the bin, which holds every type
            and everybody's. */}
        {!inBin && !emptyProject && (
          <FilesFilters
            type={docsType}
            onType={setDocsType}
            whose={docsWhose}
            onWhose={setDocsWhose}
            onBin={mayBin ? openBin : undefined}
            nearBin={mayBin ? () => void readBin(projectId).catch(() => {}) : undefined}
          />
        )}
        <Find value={docsWords} onChange={setDocsWords} label={W.findInDocs} testId="find-docs" />
        {/* Outside the menu, so it is there to be pressed when the menu
            has already gone. */}
        {canWrite && (
          <input
            ref={picker}
            type="file"
            multiple
            data-testid="upload"
            className="hidden"
            onChange={(e) => {
              putUp(e.target.files)
              e.target.value = ''
            }}
          />
        )}
        {linking && <LinkDialog onClose={() => setLinking(false)} onAdd={(url, name) => addLink(url, name)} />}
        {naming && (
          <FolderNameDialog
            title={naming.folder ? DOCS.renameFolder : DOCS.newFolder}
            initial={naming.folder?.name ?? ''}
            action={naming.folder ? DOCS.save : DOCS.create}
            onClose={() => setNaming(null)}
            onDone={(name) => {
              const was = naming.folder
              void (was ? renameFolder(was, name) : newFolder(name))
            }}
          />
        )}
        {moving && (
          <MoveDialog row={moving} folders={allFolders} onClose={() => setMoving(null)} onMove={(to) => moveWithUndo(moving, to)} />
        )}
      </Toolbar>

      <GoingRows going={going} onCancel={stopUp} onRetry={(key) => void sendUp(key)} />
      {emptyProject && (
        <EmptyState art="holder" title={SAYS.nothingHereYet}>
          {canWrite ? W.docsHint : W.docsWait}
        </EmptyState>
      )}

      {/* Where the list is: a folder's path, or the bin's. */}
      {inFolder && path.length > 0 && <FolderPath path={path} onTop={toTop} onOpen={openFolder} drag={canWrite ? kit : undefined} />}
      {inBin && <FolderPath path={[]} onTop={toTop} onOpen={openFolder} here={{ icon: 'trash', name: DOCS.recentlyDeleted }} />}
      {inBin && <RecentlyDeleted projectId={projectId} meId={meId} words={docsWords} onChanged={() => void load()} />}
      {inFolder && folderGone && <p className="text-base text-ink-3">{DOCS.folderGone}</p>}
      {inFolder &&
        answered &&
        !folderGone &&
        folderList.length === 0 &&
        rows.length === 0 &&
        going.length === 0 &&
        !words &&
        !docsType &&
        docsWhose === 'recent' && (
          <p data-testid="folder-empty" className="text-base text-ink-3">
            {DOCS.emptyFolder}
          </p>
        )}
      {!inBin && words !== '' && rows.length === 0 && folderList.length === 0 && findSettled && (
        <p data-testid="found-nothing" className="text-base text-ink-3">
          {W.noResults(words)}
        </p>
      )}
      {/* Said once the list has answered: a list not read yet is not a list
          with nothing in it. */}
      {!inBin && answered && !folderGone && !words && docsType && docsWhose === 'recent' && rows.length === 0 && (
        <p data-testid="none-of-type" className="text-base text-ink-3">
          {docsType === 'docs' ? W.noDocuments : docsType === 'images' ? W.noImages : docsType === 'links' ? W.noLinks : W.noFiles}
        </p>
      )}
      {!inBin && answered && !folderGone && !words && docsWhose !== 'recent' && rows.length === 0 && (
        <p data-testid="none-whose" className="text-base text-ink-3">
          {docsWhose === 'mine' ? W.noneMine : W.noneShared}
        </p>
      )}
      <DocsRows
        rows={inBin || folderGone ? [] : rows}
        folderRows={inBin || folderGone ? [] : folderRows}
        folders={inBin || folderGone ? [] : folderList}
        grid={docsType === 'images'}
        thumbs={thumbs}
        drag={drag}
        onOpen={(id) => onNavigate({ objectId: id })}
        onFolder={openFolder}
        mayDelete={(f) => !f.id.startsWith('pending:') && mayDelete(f.author_id)}
        onDelete={onDelete}
        onMove={canWrite ? setMoving : undefined}
        mayMove={mayChange}
        /* Where a row is filed, said when the list is wider than one
           place — a type or words over the whole project. */
        folderName={(id) => (!flat || !id ? null : (byId.get(id)?.name ?? null))}
        onOrigin={(f) => {
          if (f.origin_type === 'message' && f.origin_room) return doors?.openRoom?.(f.origin_room)
          if (f.origin_type === 'task' && f.origin_id) return onNavigate({ tool: 'tasks', objectId: f.origin_id })
          if (f.origin_type === 'post' && f.origin_id) return onNavigate({ tool: 'posts', objectId: f.origin_id })
        }}
        onPin={
          canWrite
            ? (id, pinned) => {
                /* At the head at once; the list is asked again after. */
                setFiles(
                  (had) =>
                    had &&
                    [...had.map((f) => (f.id === id ? { ...f, pinned_at: pinned ? new Date().toISOString() : null } : f))].sort((a, b) =>
                      (b.pinned_at ?? '').localeCompare(a.pinned_at ?? ''),
                    ),
                )
                void api(`/files/${id}/pin`, { method: 'PUT', body: JSON.stringify({ pinned }) })
                  .catch(() => {})
                  .finally(() => void load())
              }
            : undefined
        }
      />
      {/* The rest of a long list, read as its foot comes near — a screen
          and a half ahead, so the rows land below where the reader is. No
          spinner. */}
      {!inBin && more && <ReadsFurther onNear={readMore} />}
      {dragging && <DragCard held={dragging} />}
    </div>
  )
}

/** An empty line after the last row that asks for the next page as it nears the screen. */
function ReadsFurther({ onNear }: { onNear: () => void }) {
  const at = useRef<HTMLDivElement>(null)
  const near = useRef(onNear)
  near.current = onNear
  useEffect(() => {
    const el = at.current
    if (!el) return
    /* The column that scrolls, so "near" is measured in it. */
    const root = el.closest('[data-foot]')
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && near.current(), {
      root,
      rootMargin: '0px 0px 150% 0px',
    })
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  /* Each page that lands moves the line down; asked again while it is
     still within reach, so a short page does not leave the list stopped. */
  useEffect(() => {
    const el = at.current
    const root = el?.closest('[data-foot]')
    if (!el || !root) return
    const box = el.getBoundingClientRect()
    const view = root.getBoundingClientRect()
    if (box.top < view.bottom + view.height * 1.5) near.current()
  })
  /* Pulled up by the column's gap, so it takes no room of its own. */
  return <div ref={at} data-reads-further aria-hidden className="-mt-5 h-0 shrink-0" />
}
