import { fit, kindOf, plain, safeLink, type Comment, type Issue, type Person, type Plan, type Said, type State } from './importPlan.js'

/**
 * A Trello board's JSON export, read in this browser.
 *
 * Board menu → Share → Export as JSON: the board as one object, with its
 * `lists`, `cards`, `labels`, `members`, `checklists` and its last thousand
 * `actions` (Trello's cap — comments older than those are not in it). The
 * file is somebody else's text: every field is read for what it should be
 * and nothing else, every id stays Trello's and becomes ours only as an
 * origin, and the words are data — links only to web and mail addresses.
 * Nothing here touches the network, so it is tested as it is.
 */

/** 200 MB a file and 20 000 cards a board (`more-imports.md`, "Limits"). */
export const MOST_BYTES = 200 * 1024 * 1024
export const MOST_CARDS = 20_000
/** Trello's export holds this many actions and no more. */
export const ACTIONS_CAP = 1000

export type Read = { ok: true; plan: Plan; archived: number; comments: number } | { ok: false; why: 'shape' | 'cards' }

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : '')
/* Trello's ids: 24 hex characters. One that is not is not a thing of this board. */
const TRELLO_ID = /^[0-9a-f]{24}$/
const idOf = (v: unknown): string | null => (typeof v === 'string' && TRELLO_ID.test(v) ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
/* A moment Trello wrote, kept only when it is one. */
const moment = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.length > 40) return null
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}
/* A Trello id starts with the second it was made. */
const madeAt = (id: string): string => {
  const s = Number.parseInt(id.slice(0, 8), 16)
  return new Date(Number.isFinite(s) && s > 0 ? s * 1000 : Date.now()).toISOString()
}

/** Is this a board's export at all: an object with a board's id, its lists and cards. */
export function isBoard(raw: unknown): boolean {
  const b = obj(raw)
  return Boolean(b && idOf(b.id) && Array.isArray(b.lists) && Array.isArray(b.cards))
}

/**
 * The board read into what the import doors take. `archived` is *Bring
 * archived cards*: off, a closed card or a card in a closed list stays
 * behind; on, they come into a done list named *Archived*.
 */
export function readBoard(raw: unknown, options: { archived?: boolean } = {}): Read {
  const b = obj(raw)
  const boardId = b ? idOf(b.id) : null
  if (!b || !boardId || !Array.isArray(b.lists) || !Array.isArray(b.cards)) return { ok: false, why: 'shape' }
  if (b.cards.length > MOST_CARDS) return { ok: false, why: 'cards' }

  /* People, by Trello's id: names and usernames, never an email. */
  const members = new Map<string, string>()
  for (const m of arr(b.members)) {
    const o = obj(m)
    const id = o ? idOf(o.id) : null
    if (!o || !id) continue
    members.set(id, (str(o.fullName).trim() || str(o.username).trim() || 'Trello member').slice(0, 200))
  }
  const said = (id: unknown, name?: unknown): Said | null => {
    const key = idOf(id)
    if (!key) return null
    return { key, name: members.get(key) ?? (str(name).trim() || 'Trello member'), email: null }
  }

  /* Lists in Trello's order, open ones; two of one name are two here. */
  type List = { id: string; name: string; pos: number; closed: boolean }
  const lists: List[] = []
  for (const l of arr(b.lists)) {
    const o = obj(l)
    const id = o ? idOf(o.id) : null
    if (!o || !id) continue
    lists.push({ id, name: str(o.name).trim() || 'Untitled list', pos: num(o.pos) ?? lists.length, closed: o.closed === true })
  }
  lists.sort((x, y) => x.pos - y.pos)
  const open = lists.filter((l) => !l.closed)
  const named = new Map<string, string>()
  const taken = new Set<string>()
  for (const l of open) {
    let name = l.name
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${l.name} (${n})`
    taken.add(name.toLowerCase())
    named.set(l.id, name)
  }
  const states: State[] = open.map((l, at) => ({ id: l.id, name: named.get(l.id)!, type: kindOf(l.name), position: at }))
  if (!states.length) states.push({ id: 'todo', name: 'To do', type: 'unstarted', position: 0 })
  const ARCHIVED = taken.has('archived') ? 'Archived in Trello' : 'Archived'

  /* Labels by id, as the board names them; one with no name by its colour. */
  const labels = new Map<string, string>()
  const labelName = (o: Obj | null): string | null => {
    if (!o) return null
    return (str(o.name).trim() || str(o.color, 40).trim().replace(/_/g, ' ') || null)?.slice(0, 200) ?? null
  }
  for (const l of arr(b.labels)) {
    const o = obj(l)
    const id = o ? idOf(o.id) : null
    const name = labelName(o)
    if (id && name) labels.set(id, name)
  }

  /* Checklists by card. */
  type Item = { id: string; name: string; pos: number; done: boolean; due: string | null; member: Said | null }
  const checklists = new Map<string, { pos: number; items: Item[] }[]>()
  for (const c of arr(b.checklists)) {
    const o = obj(c)
    const card = o ? idOf(o.idCard) : null
    if (!o || !card) continue
    const items: Item[] = []
    for (const i of arr(o.checkItems)) {
      const it = obj(i)
      const id = it ? idOf(it.id) : null
      if (!it || !id) continue
      items.push({
        id,
        name: str(it.name, 1000).trim() || 'Untitled item',
        pos: num(it.pos) ?? items.length,
        done: it.state === 'complete',
        due: moment(it.due),
        member: said(it.idMember),
      })
    }
    items.sort((x, y) => x.pos - y.pos)
    const all = checklists.get(card) ?? []
    all.push({ pos: num(o.pos) ?? all.length, items })
    checklists.set(card, all)
  }

  /* Comments and who made each card, from the actions — newest first in
     the file, oldest first here. */
  const comments = new Map<string, Comment[]>()
  const creators = new Map<string, Said>()
  const actions = arr(b.actions)
  for (const a of [...actions].reverse()) {
    const o = obj(a)
    const data = obj(o?.data)
    const card = idOf(obj(data?.card)?.id)
    if (!o || !data || !card) continue
    const who = said(o.idMemberCreator ?? obj(o.memberCreator)?.id, obj(o.memberCreator)?.fullName)
    if (o.type === 'commentCard' || o.type === 'copyCommentCard') {
      const text = str(data.text, 100_000)
      if (!text.trim()) continue
      const list = comments.get(card) ?? []
      list.push({ body: text, createdAt: moment(o.date) ?? madeAt(card), user: who ? { name: who.name, email: null } : null })
      comments.set(card, list)
    } else if (/^(createCard|copyCard|convertToCardFromCheckItem|emailCard)$/.test(String(o.type)) && who && !creators.has(card)) {
      creators.set(card, who)
    }
  }

  /* The cards to bring, in the board's order: by list, then by place. */
  type Card = { o: Obj; id: string; list: List | null; archived: boolean; pos: number }
  const at = new Map(lists.map((l, i) => [l.id, i]))
  const byId = new Map(lists.map((l) => [l.id, l]))
  const cards: Card[] = []
  let left = 0
  for (const c of b.cards) {
    const o = obj(c)
    const id = o ? idOf(o.id) : null
    if (!o || !id) continue
    const list = byId.get(str(o.idList, 40)) ?? null
    const archived = o.closed === true || !list || list.closed
    if (archived && !options.archived) {
      left++
      continue
    }
    cards.push({ o, id, list, archived, pos: num(o.pos) ?? 0 })
  }
  cards.sort(
    (x, y) => Number(x.archived) - Number(y.archived) || (at.get(x.list?.id ?? '') ?? 0) - (at.get(y.list?.id ?? '') ?? 0) || x.pos - y.pos,
  )
  if (cards.some((c) => c.archived)) states.push({ id: 'archived', name: ARCHIVED, type: 'completed', position: states.length })

  /* Its own number when every card brought has one of its own. */
  const shorts = cards.map((c) => num(c.o.idShort))
  const keep = shorts.every((n) => n !== null && Number.isInteger(n) && n >= 1 && n <= 10_000_000) && new Set(shorts).size === shorts.length
  const reserve = keep ? Math.max(0, ...(shorts as number[])) : 0

  const people = new Map<string, Person>()
  const count = (p: Said | null) => {
    if (!p?.key) return
    const known = people.get(p.key) ?? { key: p.key, name: p.name ?? 'Trello member', email: null, tasks: 0 }
    known.tasks++
    people.set(p.key, known)
  }
  const issues: Issue[] = []
  const report = { comments_capped: 0, files_withheld: 0 }
  let several = false
  let talked = 0
  for (const c of cards) {
    const o = c.o
    const state = c.archived ? ARCHIVED : named.get(c.list!.id)!
    const done = c.archived || states.find((s) => s.name === state)?.type === 'completed'
    const last = moment(o.dateLastActivity) ?? madeAt(c.id)
    const url = safeLink(o.shortUrl) ?? safeLink(o.url)
    const on = [
      ...new Set(
        arr(o.idMembers)
          .map(idOf)
          .filter((x): x is string => Boolean(x)),
      ),
    ].map((m) => said(m)!)
    if (on.length > 1) several = true
    for (const p of on) count(p)

    /* What has no field here is said in words: its number when the board
       is numbered here, and its files — uploaded ones by name, as Trello
       serves their bytes only with a key; links as links. */
    const lines: string[] = []
    if (!keep && num(o.idShort)) lines.push(url ? `[Card ${num(o.idShort)} in Trello](${url})` : `Card ${num(o.idShort)} in Trello.`)
    const desc = str(o.desc, 300_000)
    if (desc.trim()) lines.push(desc)
    const files: string[] = []
    for (const f of arr(o.attachments).slice(0, 100)) {
      const a = obj(f)
      if (!a) continue
      const name = plain((str(a.name, 200).trim() || str(a.fileName, 200).trim() || 'File').replace(/\s+/g, ' '))
      if (a.isUpload === true) {
        report.files_withheld++
        files.push(url ? `Attached in Trello: [${name}](${url})` : `Attached in Trello: ${name}`)
      } else {
        const link = safeLink(a.url)
        files.push(link ? `[${name}](${link})` : name)
      }
    }
    if (files.length) lines.push(files.map((f) => `- ${f}`).join('\n'))

    const cardLabels = new Set<string>()
    for (const l of arr(o.labels)) {
      const name = labelName(obj(l))
      if (name) cardLabels.add(name)
    }
    for (const l of arr(o.idLabels)) {
      const name = labels.get(str(l, 40))
      if (name) cardLabels.add(name)
    }

    const talk = comments.get(c.id) ?? []
    const { issue, left: dropped } = fit(
      {
        ...(keep ? { number: num(o.idShort)! } : {}),
        origin: c.id,
        title: str(o.name, 1000).trim() || 'Untitled card',
        body: lines.join('\n\n'),
        priority: 0,
        dueDate: moment(o.due),
        startDate: moment(o.start),
        createdAt: madeAt(c.id),
        completedAt: done ? last : null,
        state,
        assignee: on[0] ?? null,
        ...(on.length > 1 ? { assignees: on.slice(1) } : {}),
        creator: creators.get(c.id) ?? null,
        labels: [...cardLabels].slice(0, 60),
        cycle: null,
        parent: null,
        comments: talk,
      },
      'Trello',
    )
    report.comments_capped += dropped
    talked += talk.length - dropped
    issues.push(issue)

    /* A checklist is parts: each item a part of the card, done when
       ticked, in the card's list. */
    const boxes = (checklists.get(c.id) ?? []).sort((x, y) => x.pos - y.pos)
    for (const item of boxes.flatMap((l) => l.items)) {
      count(item.member)
      issues.push({
        origin: item.id,
        parentOrigin: c.id,
        title: item.name,
        body: '',
        priority: 0,
        dueDate: item.due,
        createdAt: madeAt(item.id),
        completedAt: item.done ? last : null,
        state,
        assignee: item.member,
        creator: null,
        labels: [],
        cycle: null,
        parent: null,
        comments: [],
      })
    }
  }

  return {
    ok: true,
    archived: left,
    comments: talked,
    plan: {
      team: { id: boardId, key: '', name: str(b.name).trim() || 'Trello board' },
      states,
      several,
      ...(keep && reserve ? { reserve } : {}),
      issues,
      people: [...people.values()].sort((x, y) => y.tasks - x.tasks || x.name.localeCompare(y.name)),
      left: {
        ...(actions.length >= ACTIONS_CAP ? { comments_older: 1 } : {}),
        ...(report.files_withheld ? { files_withheld: report.files_withheld } : {}),
        ...(report.comments_capped ? { comments_capped: report.comments_capped } : {}),
      },
    },
  }
}

/** How many cards the board brings — what Who's who and the line say. */
export const cardsOf = (plan: Plan): number => plan.issues.filter((i) => !i.parentOrigin).length
