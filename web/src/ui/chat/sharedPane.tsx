import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SharedInRoom } from '@tracker/shared-schema'
import { CHAT as W } from '../../words/chat.js'
import { MORE } from '../../data/words.js'
import { api } from '../../data/api.js'
import { recall, remember } from '../../data/memory.js'
import { fileLinks } from '../../data/files.js'
import { bytesSaid } from '../../data/bytes.js'
import { SHARED_KINDS, type SharedKind } from '../../data/route.js'
import { Icon } from '../glyphs.jsx'
import { PictureMark, whenLost } from '../pictureMark.jsx'
import { Segments } from '../kit.jsx'
import { Lightbox } from '../Doc.jsx'
import { clock, dayLabel } from './lines.jsx'

/**
 * What was shared in a room — its pictures and videos, its other files and
 * its links — beside the room where a thread would stand, and over it where
 * there is no beside.
 */

type Page = { items: SharedInRoom[]; next: string | null }

const key = (roomId: string, kind: SharedKind) => `room-shared:${roomId}:${kind}`
export const knownShared = (roomId: string, kind: SharedKind) => recall<Page>(key(roomId, kind))

/* One first page in flight per room and kind, shared by the hover that reads
   ahead and the pane that opens on it. */
const reading = new Map<string, Promise<Page>>()
export function readShared(roomId: string, kind: SharedKind): Promise<Page> {
  const k = key(roomId, kind)
  let r = reading.get(k)
  if (r) return r
  r = api<{ items: SharedInRoom[]; next_cursor: string | null }>(`/conversations/${roomId}/shared?kind=${kind}`)
    .then((a) => remember(k, { items: a.items, next: a.next_cursor }))
    .finally(() => reading.delete(k))
  reading.set(k, r)
  return r
}

/** Resolved when the kind's first page is in hand, or after 400 ms — so the
    pane opens with its list, not as a frame that fills a moment later. */
export function sharedReady(roomId: string, kind: SharedKind): Promise<void> {
  if (knownShared(roomId, kind)) return Promise.resolve()
  return Promise.race([
    readShared(roomId, kind).then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((r) => setTimeout(r, 400)),
  ])
}

const TAB: Record<SharedKind, string> = { media: W.sharedMedia, files: W.sharedFiles, links: W.sharedLinks }
const NONE: Record<SharedKind, string> = { media: W.noMedia, files: W.noFiles, links: W.noLinks }

export function SharedPane({
  roomId,
  roomName,
  kind,
  beside,
  onKind,
  onClose,
  onReach,
}: {
  roomId: string
  roomName: string
  kind: SharedKind
  /** Beside the room, or over it where there is no beside. */
  beside: boolean
  /** Another tab: a step in the address. */
  onKind: (kind: SharedKind) => void
  onClose: () => void
  /** The room opened at the message a row came in. */
  onReach: (item: SharedInRoom) => void
}) {
  /* Opened on what this tab held last; the server's first page replaces it
     in place. */
  const [page, setPage] = useState<Page | null>(() => knownShared(roomId, kind))
  const [looking, setLooking] = useState<{ at: number; url: string; quick: string | null } | null>(null)
  const more = useRef(false)
  const sheet = useRef<HTMLDivElement>(null)
  const marker = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setPage(knownShared(roomId, kind))
    setLooking(null)
    let alive = true
    void readShared(roomId, kind)
      .then((p) => {
        if (!alive) return
        setPage(p)
        /* The other two tabs read ahead once this one has come, so a tab
           pressed is drawn at once. */
        for (const k of SHARED_KINDS) if (k !== kind && !knownShared(roomId, k)) void readShared(roomId, k).catch(() => {})
      })
      .catch(() => alive && setPage((p) => p ?? { items: [], next: null }))
    return () => {
      alive = false
    }
  }, [roomId, kind])

  /* Scrolling reads further: a marker after the last row asks for the next
     page when it comes within a screen and a half of being seen. Added below
     what is on the screen; nothing above moves. */
  useEffect(() => {
    const at = marker.current
    if (!at || !page?.next) return
    const watch = new IntersectionObserver(
      (seen) => {
        if (!seen.some((e) => e.isIntersecting) || more.current || !page.next) return
        more.current = true
        const asked = page.next
        void api<{ items: SharedInRoom[]; next_cursor: string | null }>(
          `/conversations/${roomId}/shared?kind=${kind}&cursor=${encodeURIComponent(asked)}`,
        )
          .then((a) =>
            setPage((p) => {
              if (!p || p.next !== asked) return p
              const had = new Set(p.items.map((i) => i.id))
              return remember(key(roomId, kind), { items: [...p.items, ...a.items.filter((i) => !had.has(i.id))], next: a.next_cursor })
            }),
          )
          .catch(() => {})
          .finally(() => {
            more.current = false
          })
      },
      { root: sheet.current, rootMargin: '0px 0px 150% 0px' },
    )
    watch.observe(at)
    return () => watch.disconnect()
  }, [page, roomId, kind])

  const items = page?.items ?? []
  const media = kind === 'media' ? items : []

  async function show(at: number) {
    const it = media[at]
    if (!it?.file) return
    /* Paging turns at once, on the tile's copy, and the original comes in
       over it — as Docs' lightbox does. */
    if (looking && it.file.thumb_url) setLooking({ at, url: it.file.thumb_url, quick: it.file.thumb_url })
    const links = await fileLinks(it.file.id).catch(() => null)
    if (links)
      setLooking((now) => (now && now.at !== at ? now : { at, url: links.url, quick: links.display ?? it.file?.thumb_url ?? null }))
  }

  const when = (it: SharedInRoom) => W.sharedBy(it.author_name, `${dayLabel(it.created_at)}, ${clock(it.created_at)}`)

  return (
    <div
      data-shared
      data-shared-kind={kind}
      className={`flex min-h-0 min-w-px flex-col ${beside ? 'shrink-0' : 'flex-1'}`}
      style={beside ? { width: 'var(--thread-w, 360px)' } : undefined}
    >
      {/* The head a thread has: the title and the room, and × beside the
          room; over the room, the whole head is the way back. */}
      <div data-shared-head className={`flex h-8 shrink-0 items-center gap-2 pt-4 pb-2 box-content ${beside ? 'pl-3' : ''}`}>
        {beside ? (
          <>
            <span className="shrink-0 text-base font-medium text-ink">{W.shared}</span>
            <span className="min-w-px truncate text-base text-ink-3">{roomName}</span>
            <button
              type="button"
              data-testid="close-shared"
              aria-label={W.closeShared}
              title={W.closeShared}
              onClick={onClose}
              className="ml-auto flex size-8 shrink-0 items-center justify-center rounded-full transition-colors mouse:hover:bg-[var(--hover)] text-ink-2"
            >
              <Icon name="close" size={16} />
            </button>
          </>
        ) : (
          <button
            type="button"
            data-testid="close-shared"
            aria-label={MORE.backToTheChannel}
            title={MORE.backToTheChannel}
            onClick={onClose}
            className="-ml-2 flex h-8 min-w-px items-center gap-2 rounded-full pr-3 pl-2 transition-colors mouse:hover:bg-[var(--hover)]"
          >
            <span className="flex size-6 shrink-0 items-center justify-center text-ink-2">
              <Icon name="chevL" size={16} />
            </span>
            <span className="shrink-0 text-base font-medium text-ink">{W.shared}</span>
            <span className="min-w-px truncate text-base text-ink-3">{roomName}</span>
          </button>
        )}
      </div>
      <div className={`shrink-0 pb-2 ${beside ? 'pl-3' : ''}`}>
        <Segments
          fill
          items={SHARED_KINDS.map((k) => ({ key: k, label: TAB[k], testId: `shared-tab-${k}` }))}
          value={kind}
          onPick={onKind}
        />
      </div>
      <div
        ref={sheet}
        data-shared-list
        className={`flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pb-4 ${beside ? 'pl-3' : ''}`}
      >
        {page && items.length === 0 && (
          <div data-testid="shared-empty" className="flex flex-col items-center gap-1 px-4 pt-12 text-center">
            <span className="text-base font-medium text-ink">{NONE[kind]}</span>
            <span className="text-sm text-ink-3">{W.sharedHint}</span>
          </div>
        )}
        {kind === 'media' && items.length > 0 && (
          /* Three to a row, each square and filled by its picture: the room
             is there before the bytes are, so nothing moves as they land. */
          <div className="grid grid-cols-3 gap-1">
            {items.map((it, i) => (
              <button
                key={it.id}
                type="button"
                data-shared-item={it.id}
                aria-label={it.file?.name ?? ''}
                title={when(it)}
                onClick={() => void show(i)}
                className="relative aspect-square overflow-hidden bg-track"
                style={{ borderRadius: 'var(--r-row)' }}
              >
                <MediaTile file={it.file} />
              </button>
            ))}
          </div>
        )}
        {kind !== 'media' &&
          items.map((it) => (
            <div
              key={it.id}
              data-shared-item={it.id}
              className="group flex items-center gap-1 rounded-[var(--r-row)] mouse:hover:bg-[var(--hover)]"
            >
              {/* The row is the way to the message it came in. */}
              <button
                type="button"
                data-shared-go={it.message_id}
                title={W.showInChat}
                onClick={() => onReach(it)}
                className="flex min-w-px flex-1 items-center gap-3 px-2 py-2 text-left"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-[var(--r-row)] bg-track text-ink-2">
                  <Icon name={kind === 'links' ? 'globe' : 'doc'} size={16} />
                </span>
                <span className="flex min-w-px flex-1 flex-col gap-1">
                  <span className="truncate text-base text-ink">{it.link ? (it.link.title ?? it.link.url) : it.file?.name}</span>
                  <span className="truncate text-sm text-ink-3">
                    {it.link
                      ? it.link.title
                        ? `${it.link.url.replace(/^https?:\/\//, '')} · ${when(it)}`
                        : when(it)
                      : `${typeof it.file?.size_bytes === 'number' ? `${bytesSaid(it.file.size_bytes)} · ` : ''}${when(it)}`}
                  </span>
                </span>
              </button>
              {it.link && (
                /* The address itself, in a new tab — beside the row, so
                   the row stays the way to the message. */
                <a
                  href={it.link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={W.openLink}
                  title={W.openLink}
                  className="mr-1 flex size-8 shrink-0 items-center justify-center rounded-full text-ink-2 transition-colors mouse:hover:bg-[var(--hover)]"
                >
                  <Icon name="link" size={16} />
                </a>
              )}
            </div>
          ))}
        <div ref={marker} aria-hidden className="h-px shrink-0" />
      </div>
      {looking && media[looking.at]?.file && (
        <Lightbox
          url={looking.url}
          quick={looking.quick}
          name={media[looking.at]!.file!.name}
          kind={media[looking.at]!.file!.content_type?.startsWith('video/') ? 'video' : 'image'}
          counter={media.length > 1 ? `${looking.at + 1} / ${media.length}` : undefined}
          onPrev={looking.at > 0 ? () => void show(looking.at - 1) : undefined}
          onNext={looking.at < media.length - 1 ? () => void show(looking.at + 1) : undefined}
          onClose={() => setLooking(null)}
        />
      )}
    </div>
  )
}

/*
 * One tile's picture, or its mark where there is none to draw — a video, a
 * picture too big for a thumbnail, or one that will not load: a phone's
 * HEIC this browser does not read, bytes a rebuilt disk lost. That showed
 * the browser's broken frame; it is hidden the moment it fails, and a new
 * address from the server is tried afresh. `pictureMark.tsx`.
 */
function MediaTile({ file }: { file: SharedInRoom['file'] }) {
  const url = file?.thumb_url ?? null
  const [lost, setLost] = useState<string | null>(null)
  const pic = useRef<HTMLImageElement>(null)
  /* Drawn with an address that had already failed — `whenLost`. */
  useLayoutEffect(() => {
    if (url) whenLost(pic.current, () => setLost(url))
  }, [url])
  if (url && lost !== url)
    return (
      <img
        ref={pic}
        src={url}
        alt=""
        loading="lazy"
        className="absolute inset-0 size-full object-cover"
        onError={(e) => {
          e.currentTarget.style.visibility = 'hidden'
          setLost(url)
        }}
      />
    )
  return <PictureMark name={file?.name ?? ''} video={Boolean(file?.content_type?.startsWith('video/'))} />
}
