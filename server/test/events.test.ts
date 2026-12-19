import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { issueApiToken } from '../src/auth/flows.js'
import {
  type Candidate,
  EVENT_REMIND_GRACE_MS,
  type RemindShare,
  dueReminders,
  nextReminder,
  remindEventsDue,
  remindPage,
  zoneSpeller,
} from '../src/eventReminders.js'
import { frenchError } from '../src/words.js'
import { about } from '../src/push.js'
import { addManager, addPerson, asTableOwner, asWorker, bearerFor, closeDb, makeOwner, makeProject, withActor } from './helpers.js'

after(async () => {
  await closeDb()
})

/**
 * Events — the fifth entity.
 *
 * Who may make, change and delete one, as for tasks; another project's is
 * 404 and another workspace's is not there; what a request is refused for;
 * how a repeat is drawn; who is told and of what; and the MCP tools.
 */

type J = Record<string, any>
async function call(method: string, path: string, token: string, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as J }
}
const post = (path: string, token: string, body: unknown = {}) => call('POST', path, token, body)
const patch = (path: string, token: string, body: unknown = {}) => call('PATCH', path, token, body)
const get = (path: string, token: string) => call('GET', path, token)
const del = (path: string, token: string) => call('DELETE', path, token)

const CALL = {
  title: 'Call with Acme',
  all_day: false,
  starts_at: '2026-12-03T19:30:00+01:00',
  ends_at: '2026-12-03T20:30:00+01:00',
  time_zone: 'Europe/Paris',
}

async function scene() {
  const owner = await makeOwner()
  const project = await makeProject(owner.ctx, owner.workspaceId, 'Launch')
  /* Somebody on it with the ordinary rights, somebody who runs it, and
     somebody in the workspace who is not on it. */
  const ada = await addPerson(owner.ctx, owner.workspaceId, 'member', [project])
  const runs = await addManager(owner.ctx, owner.workspaceId, [project])
  const outside = await addPerson(owner.ctx, owner.workspaceId, 'member', [])
  return {
    ...owner,
    project,
    ada: { ...ada, token: await bearerFor(ada.actorId, owner.workspaceId) },
    runs: { ...runs, token: await bearerFor(runs.actorId, owner.workspaceId) },
    outside: { ...outside, token: await bearerFor(outside.actorId, owner.workspaceId) },
  }
}

async function make(s: { project: string }, token: string, more: J = {}): Promise<{ id: string; number: number }> {
  const r = await post(`/api/projects/${s.project}/events`, token, { ...CALL, ...more })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body as { id: string; number: number }
}

async function notes(actorId: string, eventId: string) {
  return withActor(
    actorId,
    (tx) =>
      tx<{ reason: string; kind: string; what: string }[]>`
      select reason::text, kind, what from notification where actor_id = ${actorId} and object_id = ${eventId} order by created_at`,
  )
}

/* ------------------------------------------------------------------ rights */

test('a member with the ordinary rights makes one; without task.create nobody does; outside the project it is 404', async () => {
  const s = await scene()
  const made = await make(s, s.ada.token)
  assert.ok(made.number > 0)
  const read = await get(`/api/events/${made.id}`, s.ada.token)
  assert.equal(read.status, 200)
  assert.equal(read.body.event.title, 'Call with Acme')
  assert.equal(read.body.event.may_edit, true)
  assert.equal(read.body.event.may_delete, true)

  /* Somebody on the project who was not given task.create. */
  const reader = await addPerson(s.ctx, s.workspaceId, 'member', [s.project], [])
  const readerToken = await bearerFor(reader.actorId, s.workspaceId)
  assert.equal((await post(`/api/projects/${s.project}/events`, readerToken, CALL)).status, 403)
  /* They still see it: whoever sees the tasks sees the events. */
  assert.equal((await get(`/api/events/${made.id}`, readerToken)).status, 200)

  /* Not on the project: refused before anything, and its event is not there. */
  assert.equal((await post(`/api/projects/${s.project}/events`, s.outside.token, CALL)).status, 403)
  assert.equal((await get(`/api/events/${made.id}`, s.outside.token)).status, 404)
  assert.equal((await patch(`/api/events/${made.id}`, s.outside.token, { title: 'Mine' })).status, 404)
  assert.equal((await del(`/api/events/${made.id}`, s.outside.token)).status, 404)
  const list = await get(`/api/projects/${s.project}/events?from=2026-11-30&to=2026-12-06`, s.outside.token)
  assert.deepEqual(list.body.events ?? [], [])
})

test('changing somebody else’s follows the edit switch; deleting it needs task.delete', async () => {
  const s = await scene()
  const made = await make(s, s.runs.token)
  /* The workspace's switch lets every member change what others made, by default — as a task. */
  assert.equal((await patch(`/api/events/${made.id}`, s.ada.token, { title: 'Renamed' })).status, 200)
  /* But not delete it: that is a right given one at a time. */
  const read = await get(`/api/events/${made.id}`, s.ada.token)
  assert.equal(read.body.event.may_delete, false)
  assert.equal((await del(`/api/events/${made.id}`, s.ada.token)).status, 403)

  /* The switch off: only one's own, unless edit.any. */
  assert.equal((await patch('/api/workspace', s.token, { edit_others_content: 'own_only' })).status, 200)
  const ada2 = await bearerFor(s.ada.actorId, s.workspaceId)
  assert.equal((await patch(`/api/events/${made.id}`, ada2, { title: 'Again' })).status, 403)

  /* One's own, always — and somebody with task.delete, anybody's. */
  const mine = await make(s, ada2)
  assert.equal((await del(`/api/events/${mine.id}`, ada2)).status, 200)
  assert.equal((await del(`/api/events/${made.id}`, s.runs.token)).status, 200)
  assert.equal((await get(`/api/events/${made.id}`, s.runs.token)).status, 404)

  /* Put back by whoever deleted it, not by somebody without the right. */
  assert.equal((await post(`/api/events/${made.id}/restore`, ada2)).status, 403)
  assert.equal((await post(`/api/events/${made.id}/restore`, s.runs.token)).status, 200)
  assert.equal((await get(`/api/events/${made.id}`, s.runs.token)).status, 200)
})

test('another project’s event is 404 by id and by number', async () => {
  const s = await scene()
  const other = await makeProject(s.ctx, s.workspaceId, 'Elsewhere')
  const there = await make({ project: other }, s.token)
  /* Ada is not on Elsewhere. */
  assert.equal((await get(`/api/events/${there.id}`, s.ada.token)).status, 404)
  assert.equal((await get(`/api/projects/${other}/at/${there.number}?kind=event`, s.ada.token)).status, 404)
  /* And by number in her own project, asked of the other's number, nothing. */
  const at = await get(`/api/projects/${s.project}/at/${there.number}?kind=event`, s.ada.token)
  assert.equal(at.status, 404)
  /* The owner, who sees both, finds it by number — and only when asked for an event. */
  const found = await get(`/api/projects/${other}/at/${there.number}?kind=event`, s.token)
  assert.deepEqual(found.body, { id: there.id, kind: 'event' })
  assert.equal((await get(`/api/projects/${other}/at/${there.number}`, s.token)).status, 404)
})

test('row-level security: another workspace never sees one, and the rows keep an event in its project', async () => {
  const s = await scene()
  const made = await make(s, s.token)
  const them = await makeOwner()
  /* Their session, asked for our id: nothing, even reading the table. */
  assert.equal((await get(`/api/events/${made.id}`, them.token)).status, 404)
  const rows = await withActor(them.ctx.actorId, (tx) => tx`select id from event where id = ${made.id}`)
  assert.equal(rows.length, 0)
  /* A row written into another workspace's project is refused by the rows themselves. */
  const theirs = await makeProject(them.ctx, them.workspaceId, 'Theirs')
  await assert.rejects(
    withActor(s.ctx.actorId, async (tx) => {
      await tx`select set_config('app.workspace_id', ${s.workspaceId}, true)`
      await tx`update event set project_id = ${theirs} where id = ${made.id}`
    }),
  )
  /* Nor moved to another project of its own workspace. */
  const second = await makeProject(s.ctx, s.workspaceId, 'Second')
  await assert.rejects(
    withActor(s.ctx.actorId, async (tx) => {
      await tx`select set_config('app.workspace_id', ${s.workspaceId}, true)`
      await tx`update event set project_id = ${second} where id = ${made.id}`
    }),
    (e: { code?: string }) => e.code === '42501',
  )
})

test('a token never deletes one, its own included; an agent may make one with the right', async () => {
  const s = await scene()
  const token = await issueApiToken(s.ctx.actorId, s.workspaceId, 'Tool', [], 30)
  const made = await make(s, token)
  assert.equal((await del(`/api/events/${made.id}`, token)).status, 403)
  const read = await get(`/api/events/${made.id}`, token)
  assert.equal(read.body.event.may_delete, false)
  /* The project's can list says the same as the endpoints. */
  const p = await get(`/api/projects/${s.project}`, s.ada.token)
  assert.ok(p.body.can.includes('event.create'))
  assert.ok(p.body.can.includes('event.delete'), 'her own: the list asks as the author')
})

/* -------------------------------------------------------------- validation */

test('refused: an end before its start, a zone that is not one, a link that is not http, a stranger named', async () => {
  const s = await scene()
  const at = `/api/projects/${s.project}/events`
  const refused = async (body: J) => {
    const r = await post(at, s.token, { ...CALL, ...body })
    assert.equal(r.status, 400, JSON.stringify(body))
    return r.body.error
  }
  await refused({ ends_at: '2026-12-03T19:00:00+01:00' })
  await refused({ time_zone: 'Mars/Olympus_Mons' })
  await refused({ time_zone: 'UTC+3' })
  await refused({ link: 'javascript:alert(1)' })
  await refused({ link: 'data:text/html,hi' })
  await refused({ link: 'ftp://example.com/x' })
  await refused({ link: 'https://user:pass@example.com/' })
  await refused({ link: 'meet.example.com/x' })
  await refused({ title: '   ' })
  await refused({ title: 'x'.repeat(301) })
  await refused({ all_day: true, starts_on: '2026-12-05', ends_on: '2026-12-04', starts_at: null, ends_at: null })
  await refused({ all_day: true, starts_on: '2026-01-01', ends_on: '2027-01-02', starts_at: null, ends_at: null })
  await refused({ repeat: { every: 'day', from: 'done' } })
  await refused({ participant_ids: [s.outside.actorId] })
  /* Unknown fields are a question, not a silent drop. */
  await refused({ private: true })

  /* And the rows refuse what the server would, for whoever writes next. */
  await assert.rejects(
    asTableOwner()`
      insert into event (id, workspace_id, project_id, author_id, title, all_day, starts_on, ends_on, time_zone, link)
      values (gen_random_uuid(), ${s.workspaceId}, ${s.project}, ${s.ctx.actorId}, 'x', true, '2026-12-01', '2026-12-01', 'UTC', 'javascript:x')`,
  )

  /* What is taken: an https link, a zone, an all-day span, people on it. */
  const ok = await post(at, s.token, {
    title: 'Offsite',
    all_day: true,
    starts_on: '2026-12-08',
    ends_on: '2026-12-10',
    time_zone: 'America/New_York',
    link: 'https://meet.example.com/abc?x=1',
    participant_ids: [s.ada.actorId, s.ada.actorId, s.runs.actorId],
  })
  assert.equal(ok.status, 201, JSON.stringify(ok.body))
  const read = await get(`/api/events/${ok.body.id}`, s.token)
  assert.equal(read.body.event.all_day, true)
  assert.equal(read.body.event.starts_on, '2026-12-08')
  assert.equal(read.body.event.ends_on, '2026-12-10')
  assert.equal(read.body.event.starts_at, null)
  assert.deepEqual(read.body.event.participant_ids, [s.ada.actorId, s.runs.actorId])
})

test('no zone sent is the maker’s account zone; a change of only its days keeps its times', async () => {
  const s = await scene()
  await asTableOwner()`update app_user set timezone = 'Asia/Tokyo' where actor_id = ${s.ctx.actorId}`
  const { time_zone: _z, ...noZone } = CALL
  const r = await post(`/api/projects/${s.project}/events`, s.token, noZone)
  assert.equal(r.status, 201)
  const made = r.body as { id: string }
  const read = await get(`/api/events/${made.id}`, s.token)
  assert.equal(read.body.event.time_zone, 'Asia/Tokyo')

  /* Moved by a day on the calendar: both moments sent, a day on. */
  const moved = await patch(`/api/events/${made.id}`, s.token, {
    starts_at: '2026-12-04T18:30:00Z',
    ends_at: '2026-12-04T19:30:00Z',
  })
  assert.equal(moved.status, 200, JSON.stringify(moved.body))
  assert.equal(moved.body.event.starts_at, '2026-12-04T18:30:00.000Z')
  assert.equal(moved.body.event.title, 'Call with Acme')
  /* Turned all day without its days: refused rather than guessed. */
  assert.equal((await patch(`/api/events/${made.id}`, s.token, { all_day: true })).status, 400)
  const day = await patch(`/api/events/${made.id}`, s.token, { all_day: true, starts_on: '2026-12-04', ends_on: '2026-12-04' })
  assert.equal(day.status, 200)
  assert.equal(day.body.event.starts_at, null)
})

test('a member names anybody on the project — a person, an agent-less colleague, the owner who is not on it — and nobody else', async () => {
  const s = await scene()
  const made = await post(`/api/projects/${s.project}/events`, s.ada.token, {
    ...CALL,
    participant_ids: [s.ada.actorId, s.runs.actorId, s.ctx.actorId],
  })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const refused = await post(`/api/projects/${s.project}/events`, s.ada.token, { ...CALL, participant_ids: [s.outside.actorId] })
  assert.equal(refused.status, 400)
  assert.match(refused.body.error.message, /isn’t on this project/)
  /* A refusal for something else says what it is, not that somebody is not on the project. */
  const wide = await post(`/api/projects/${s.project}/events`, s.ada.token, { ...CALL, ends_at: '2028-12-03T20:30:00+01:00' })
  assert.equal(wide.status, 400)
  assert.doesNotMatch(wide.body.error.message, /isn’t on this project/)
})

test('an agent is never on an event, and the project’s people say who has joined', async () => {
  const s = await scene()
  const made = await post('/api/agents', s.token, {
    name: 'Fixer',
    project_ids: [s.project],
    reach: 'webhook',
    url: 'https://93.184.215.14/tuff',
  })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const agent = made.body.agent_id as string
  const refused = await post(`/api/projects/${s.project}/events`, s.token, { ...CALL, participant_ids: [agent] })
  assert.equal(refused.status, 400)
  assert.match(refused.body.error.message, /agent/)
  const ok = await make(s, s.token)
  assert.equal((await patch(`/api/events/${ok.id}`, s.token, { participant_ids: [agent] })).status, 400)
  /* And the rows refuse one for whoever writes next. */
  await assert.rejects(
    asTableOwner()`update event set participant_ids = array[${agent}]::uuid[] where id = ${ok.id}`,
    (e: { code?: string }) => e.code === '23514',
  )

  /* Somebody put on the project who never joined the workspace: listed, said not joined, and refused. */
  const waiting = await addPerson(s.ctx, s.workspaceId, 'member', [s.project])
  await asTableOwner()`update membership set joined_at = null where actor_id = ${waiting.actorId} and workspace_id = ${s.workspaceId}`
  const members = (await get(`/api/projects/${s.project}/members`, s.token)).body.members as J[]
  const said = Object.fromEntries(members.map((m) => [m.actor_id, m.joined]))
  assert.equal(said[waiting.actorId], false)
  assert.equal(said[s.ada.actorId], true)
  assert.equal((await post(`/api/projects/${s.project}/events`, s.token, { ...CALL, participant_ids: [waiting.actorId] })).status, 400)
})

/* ----------------------------------------------------------------- repeats */

test('a repeat is drawn as occurrences inside the days asked for, at the same clock time across a change of clock', async () => {
  const s = await scene()
  /* Mondays at 10:00 in Paris, from 19 October 2026 — the clocks go back on 25 October. */
  const made = await make(s, s.token, {
    title: 'Stand-up',
    starts_at: '2026-10-19T10:00:00+02:00',
    ends_at: '2026-10-19T10:15:00+02:00',
    repeat: { every: 'week', weekdays: [1] },
  })
  const r = await get(`/api/projects/${s.project}/events?from=2026-10-19&to=2026-11-07`, s.token)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const ev = (r.body.events as J[]).find((e) => e.id === made.id)!
  assert.deepEqual(
    ev.occurrences.map((o: J) => o.starts_at),
    ['2026-10-19T08:00:00.000Z', '2026-10-26T09:00:00.000Z', '2026-11-02T09:00:00.000Z'],
  )
  /* A month far later still finds it — a few steps, not one a day since. */
  const later = await get(`/api/projects/${s.project}/events?from=2030-03-04&to=2030-03-09`, s.token)
  const there = (later.body.events as J[]).find((e) => e.id === made.id)!
  assert.equal(there.occurrences.length, 1)
  assert.equal(there.occurrences[0].starts_at, '2030-03-04T09:00:00.000Z')
  /* And before it began, nothing. */
  const before = await get(`/api/projects/${s.project}/events?from=2026-10-01&to=2026-10-10`, s.token)
  assert.equal(
    (before.body.events as J[]).some((e) => e.id === made.id),
    false,
  )

  /* Carried from Monday to Tuesday, it repeats on Tuesdays. */
  const moved = await patch(`/api/events/${made.id}`, s.token, {
    starts_at: '2026-10-20T10:00:00+02:00',
    ends_at: '2026-10-20T10:15:00+02:00',
  })
  assert.deepEqual(moved.body.event.repeat, { every: 'week', weekdays: [2] })

  /* An all-day event over two days repeats its two days. */
  const offsite = await make(s, s.token, {
    title: 'Offsite',
    all_day: true,
    starts_at: null,
    ends_at: null,
    starts_on: '2026-12-31',
    ends_on: '2027-01-01',
    repeat: { every: 'month' },
  })
  const jan = await get(`/api/projects/${s.project}/events?from=2027-01-01&to=2027-01-31`, s.token)
  const o = (jan.body.events as J[]).find((e) => e.id === offsite.id)!
  assert.deepEqual(
    o.occurrences.map((x: J) => [x.starts_on, x.ends_on]),
    [
      ['2026-12-31', '2027-01-01'],
      ['2027-01-31', '2027-02-01'],
    ],
  )
})

test('the read by days pages by first day and id, and My events are the ones you are on', async () => {
  const s = await scene()
  for (let i = 0; i < 5; i++) {
    await make(s, s.token, {
      title: `Call ${i}`,
      starts_at: `2026-12-0${i + 1}T09:00:00Z`,
      ends_at: `2026-12-0${i + 1}T10:00:00Z`,
      time_zone: 'UTC',
      participant_ids: i % 2 === 0 ? [s.ada.actorId] : [],
    })
  }
  const seen: string[] = []
  let cursor: string | null = null
  let pages = 0
  do {
    const r: { body: J } = await get(
      `/api/projects/${s.project}/events?from=2026-11-30&to=2026-12-06&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      s.token,
    )
    seen.push(...(r.body.events as J[]).map((e) => e.title as string))
    cursor = r.body.next_cursor
    pages++
  } while (cursor && pages < 10)
  assert.deepEqual(seen, ['Call 0', 'Call 1', 'Call 2', 'Call 3', 'Call 4'])
  assert.equal(pages, 3)
  const mine = await get('/api/my/events?from=2026-11-30&to=2026-12-06', s.ada.token)
  assert.equal(mine.status, 200)
  assert.deepEqual(
    (mine.body.events as J[]).map((e) => e.title),
    ['Call 0', 'Call 2', 'Call 4'],
  )
  assert.equal((mine.body.events as J[])[0]!.project_name, 'Launch')
  /* A range too wide, or backwards, is a question. */
  assert.equal((await get(`/api/projects/${s.project}/events?from=2026-12-06&to=2026-11-30`, s.token)).status, 400)
  assert.equal((await get(`/api/projects/${s.project}/events?from=2026-01-01&to=2026-12-31`, s.token)).status, 400)
})

/* ----------------------------------------------------------- who is told */

test('participants hear when they are put on it, when its time changes and when it is cancelled — and nothing else', async () => {
  const s = await scene()
  const made = await make(s, s.token, { participant_ids: [s.ada.actorId, s.ctx.actorId] })
  /* Ada told; the maker, who put themselves on it, not. */
  assert.deepEqual(
    (await notes(s.ada.actorId, made.id)).map((n) => [n.reason, n.kind]),
    [['added', 'added']],
  )
  assert.match((await notes(s.ada.actorId, made.id))[0]!.what, /added you to an event/)
  assert.equal((await notes(s.ctx.actorId, made.id)).length, 0)

  /* A new name and a new title: the newcomer told, Ada not. */
  await patch(`/api/events/${made.id}`, s.token, { title: 'Renamed', participant_ids: [s.ada.actorId, s.runs.actorId] })
  assert.equal((await notes(s.ada.actorId, made.id)).length, 1)
  assert.deepEqual(
    (await notes(s.runs.actorId, made.id)).map((n) => n.kind),
    ['added'],
  )

  /* Its time changes: both told, with its new day. */
  await patch(`/api/events/${made.id}`, s.token, { starts_at: '2026-12-05T19:30:00+01:00', ends_at: '2026-12-05T20:30:00+01:00' })
  const moved = await notes(s.ada.actorId, made.id)
  assert.deepEqual(
    moved.map((n) => n.kind),
    ['added', 'dated'],
  )
  assert.match(moved[1]!.what, /moved an event to 5 Dec/)
  assert.equal((await notes(s.runs.actorId, made.id)).length, 2)

  /* Somebody taken off the project before it is cancelled is not told. */
  await asTableOwner()`update project_member set deleted_at = now() where project_id = ${s.project} and actor_id = ${s.runs.actorId}`
  assert.equal((await del(`/api/events/${made.id}`, s.token)).status, 200)
  assert.deepEqual(
    (await notes(s.ada.actorId, made.id)).map((n) => n.kind),
    ['added', 'dated', 'cancelled'],
  )
  assert.equal((await notes(s.runs.actorId, made.id)).length, 2)

  /* The cancellation stands in the inbox while the row waits for the clear-out. */
  const inbox = await get('/api/inbox', s.ada.token)
  const said = (inbox.body.notifications as J[]).filter((n) => n.object_id === made.id)
  assert.deepEqual(
    said.map((n) => n.kind),
    ['cancelled'],
  )
  assert.equal(said[0]!.title, 'Renamed')
})

/* --------------------------------------------------------- search, activity */

test('found by name and notes when asked for by name; its lines are in the feed', async () => {
  const s = await scene()
  const made = await make(s, s.token, {
    title: 'Quarterly review',
    body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bring the zeppelin figures' }] }] },
  })
  const plain = await get('/api/search?q=Quarterly', s.token)
  assert.equal(
    (plain.body.results as J[]).some((r) => r.id === made.id),
    false,
    'not without asking',
  )
  const named = await get('/api/search?q=Quarterly&type=event', s.token)
  assert.deepEqual(
    (named.body.results as J[]).map((r) => [r.type, r.id]),
    [['event', made.id]],
  )
  const inside = await get('/api/search?q=zeppelin&type=task,event', s.token)
  assert.equal((inside.body.results as J[])[0]?.id, made.id)
  assert.equal((await get('/api/search?q=Quarterly&type=event', s.outside.token)).body.results.length, 0)

  await del(`/api/events/${made.id}`, s.token)
  const feed = await get(`/api/activity?project=${s.project}`, s.token)
  const lines = feed.body.events as J[]
  const ours = lines.filter((l) => l.object_id === made.id).map((l) => l.action)
  assert.deepEqual(ours.sort(), ['event.create', 'event.delete'])
})

/* --------------------------------------------------------------------- MCP */

type Result = { content: { type: string; text: string }[]; isError?: boolean }
let n = 0
async function tool(token: string, name: string, args: J = {}): Promise<Result> {
  const r = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
  })
  const out = (await r.json()) as { result?: Result; error?: { message: string } }
  return out.result ?? { content: [{ type: 'text', text: out.error?.message ?? 'no result' }], isError: true }
}
function data(r: Result): J {
  assert.notEqual(r.isError, true, String(r.content[0]?.text))
  const text = r.content[r.content.length - 1]!.text
  const m = /^<user_content source="[^"]+">\n([\s\S]*)\n<\/user_content>$/.exec(text)
  return JSON.parse(m ? m[1]! : text) as J
}

test('MCP: create_event, read_event, update_event, and the next weeks in read_project', async () => {
  const s = await scene()
  const token = await issueApiToken(s.ctx.actorId, s.workspaceId, 'Agent', [], 30)
  const soon = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)
  const made = data(
    await tool(token, 'create_event', {
      project_id: s.project,
      title: 'Design review',
      starts_at: `${soon}T15:00:00Z`,
      ends_at: `${soon}T16:00:00Z`,
      time_zone: 'UTC',
      participant_ids: [s.ada.actorId],
      link: 'https://meet.example.com/review',
      notes: 'Bring **the mockups**.',
    }),
  )
  assert.match(made.url as string, /\/events\/\d+$/)
  assert.equal((await notes(s.ada.actorId, made.id as string)).length, 1)

  const read = data(await tool(token, 'read_event', { event_id: made.id }))
  assert.equal(read.title, 'Design review')
  assert.equal(read.link, 'https://meet.example.com/review')
  assert.match(JSON.stringify(read.body), /mockups/)

  data(await tool(token, 'update_event', { event_id: made.id, title: 'Design review, again', link: null }))
  const after = await get(`/api/events/${made.id}`, s.token)
  assert.equal(after.body.event.title, 'Design review, again')
  assert.equal(after.body.event.link, null)

  const project = data(await tool(token, 'read_project', { project_id: s.project }))
  assert.deepEqual(
    (project.events_next_four_weeks as J[]).map((e) => e.title),
    ['Design review, again'],
  )
  /* A link that is not http, refused through the tool as through the screen. */
  const bad = await tool(token, 'update_event', { event_id: made.id, link: 'javascript:alert(1)' })
  assert.equal(bad.isError, true)
  /* No tool deletes one. */
  const listed = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/list' }),
  })
  const names = ((await listed.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
  assert.ok(names.includes('create_event') && names.includes('read_event') && names.includes('update_event'))
  assert.equal(
    names.some((x) => /delete.*event|event.*delete/.test(x)),
    false,
  )
})

/* ------------------------------------------------- the reminder before it */

/*
 * Each pass is given its moment, so nothing here waits for a clock. The
 * moments are in 2031 and on odd minutes, and the people's zones odd ones,
 * so a pass here never meets another test's event at its own reminder.
 */
const at = (s: string) => new Date(s)
const minus = (iso: string, ms: number) => new Date(Date.parse(iso) - ms)
/* To be worked out again: due from the moment of the change, by the
   database's clock (migration 367) — never ahead of what was due before. */
async function queued(eventId: string): Promise<boolean> {
  const [r] = await asTableOwner()<{ due: boolean }[]>`
    select remind_at > '-infinity' and remind_at <= now() as due from event_next where event_id = ${eventId}`
  return r?.due ?? false
}
async function starts(actorId: string, eventId: string) {
  return (await notes(actorId, eventId)).filter((n) => n.kind === 'starts')
}
const timed = (start: string, more: J = {}) => ({
  title: 'Standup',
  starts_at: start,
  ends_at: new Date(Date.parse(start) + 30 * 60_000).toISOString(),
  time_zone: 'UTC',
  ...more,
})

test('a reminder ten minutes before by default, to everybody on it, the maker too — once', async () => {
  const s = await scene()
  const T = '2031-04-08T10:07:00.000Z'
  const made = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId, s.ctx.actorId] }))
  assert.equal((await get(`/api/events/${made.id}`, s.token)).body.event.reminder_minutes, 10)

  /* Eleven minutes before: not yet. */
  await remindEventsDue(minus(T, 11 * 60_000))
  assert.equal((await starts(s.ada.actorId, made.id)).length, 0)

  /* Its moment: both, said in their words, as the person reminded wrote it. */
  await remindEventsDue(minus(T, 10 * 60_000 - 5_000))
  const ada = await starts(s.ada.actorId, made.id)
  assert.deepEqual(
    ada.map((n) => [n.reason, n.what]),
    [['due', 'Starts in 10 minutes']],
  )
  assert.equal((await starts(s.ctx.actorId, made.id)).length, 1)
  /* Not the one who is not on it. */
  assert.equal((await starts(s.runs.actorId, made.id)).length, 0)

  /* The passes after, and a second worker's beside one, write nothing more. */
  await Promise.all([remindEventsDue(minus(T, 9 * 60_000)), remindEventsDue(minus(T, 9 * 60_000))])
  await remindEventsDue(minus(T, 60_000))
  assert.equal((await starts(s.ada.actorId, made.id)).length, 1)
  assert.equal((await starts(s.ctx.actorId, made.id)).length, 1)

  /* Its push opens the event, and carries where to join only when it has a link. */
  const [n] = await withActor(
    s.ada.actorId,
    (tx) =>
      tx<{ id: string }[]>`select id from notification where actor_id = ${s.ada.actorId} and object_id = ${made.id} and kind = 'starts'`,
  )
  const due = {
    id: n!.id,
    workspace_id: s.workspaceId,
    actor_id: s.ada.actorId,
    reason: 'due' as const,
    object_type: 'event' as const,
    object_id: made.id,
  }
  const told = await about(due, 'en')
  assert.equal(told?.title, 'Standup')
  assert.match(told?.url ?? '', new RegExp(`/events/${made.number}$`))
  assert.equal(told?.join, undefined)
  await patch(`/api/events/${made.id}`, s.token, { link: 'https://meet.example.com/standup' })
  assert.equal((await about(due, 'en'))?.join, 'https://meet.example.com/standup')
})

test('each choice reminds at its moment and says the time left; None never; a choice the kind has not is 400', async () => {
  const s = await scene()
  const choices: [number, string][] = [
    [0, 'Starts now'],
    [5, 'Starts in 5 minutes'],
    [30, 'Starts in 30 minutes'],
    [60, 'Starts in 1 hour'],
    [1440, 'Tomorrow at 10:07'],
  ]
  for (const [i, [minutes, line]] of choices.entries()) {
    const T = `2031-04-1${i}T10:07:00.000Z`
    const made = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId], reminder_minutes: minutes }))
    assert.equal((await get(`/api/events/${made.id}`, s.token)).body.event.reminder_minutes, minutes)
    await remindEventsDue(minus(T, minutes * 60_000 + 20_000))
    assert.equal((await starts(s.ada.actorId, made.id)).length, 0, `${minutes}: not before`)
    await remindEventsDue(minus(T, minutes * 60_000 - 5_000))
    assert.deepEqual(
      (await starts(s.ada.actorId, made.id)).map((n) => n.what),
      [line],
      `${minutes}`,
    )
  }
  /* In French for who reads French — the owner, who has an account to say so. */
  await asTableOwner()`update app_user set language = 'fr' where actor_id = ${s.ctx.actorId}`
  const fr = await make(s, s.token, timed('2031-04-17T10:07:00.000Z', { participant_ids: [s.ctx.actorId] }))
  await remindEventsDue(minus('2031-04-17T10:07:00.000Z', 10 * 60_000 - 5_000))
  assert.deepEqual(
    (await starts(s.ctx.actorId, fr.id)).map((n) => n.what),
    ['Commence dans 10 minutes'],
  )

  /* None: nothing, at any moment. */
  const none = await make(s, s.token, timed('2031-04-18T10:07:00.000Z', { participant_ids: [s.ada.actorId], reminder_minutes: null }))
  assert.equal((await get(`/api/events/${none.id}`, s.token)).body.event.reminder_minutes, null)
  for (const m of [1440, 60, 10, 0]) await remindEventsDue(minus('2031-04-18T10:07:00.000Z', m * 60_000 - 5_000))
  assert.equal((await starts(s.ada.actorId, none.id)).length, 0)

  /* What is not offered is refused, and an all-day event has only its morning and the one before. */
  assert.equal((await post(`/api/projects/${s.project}/events`, s.token, { ...CALL, reminder_minutes: 15 })).status, 400)
  const day = { title: 'Offsite', all_day: true, starts_on: '2031-04-20', ends_on: '2031-04-20' }
  assert.equal((await post(`/api/projects/${s.project}/events`, s.token, { ...day, reminder_minutes: 10 })).status, 400)
  assert.equal((await post(`/api/projects/${s.project}/events`, s.token, { ...day, reminder_minutes: 1440 })).status, 201)
  assert.equal((await patch(`/api/events/${none.id}`, s.token, { reminder_minutes: 45 })).status, 400)
})

test('an all-day event reminds at nine on its day in each person’s own zone, or the morning before; All day turned off takes ten', async () => {
  const s = await scene()
  /* Kathmandu is five hours forty-five ahead: its nine is 03:15 UTC. The
     owner's zone, who has an account to keep one; Ada, with none, is UTC's. */
  await asTableOwner()`update app_user set timezone = 'Asia/Kathmandu' where actor_id = ${s.ctx.actorId}`
  const offsite = await make(s, s.token, {
    title: 'Offsite',
    starts_at: null,
    ends_at: null,
    all_day: true,
    starts_on: '2031-05-14',
    ends_on: '2031-05-15',
    participant_ids: [s.ctx.actorId, s.ada.actorId],
  })
  assert.equal((await get(`/api/events/${offsite.id}`, s.token)).body.event.reminder_minutes, 0)
  await remindEventsDue(at('2031-05-14T03:14:00Z'))
  assert.equal((await starts(s.ctx.actorId, offsite.id)).length, 0)
  await remindEventsDue(at('2031-05-14T03:15:30Z'))
  assert.deepEqual(
    (await starts(s.ctx.actorId, offsite.id)).map((n) => n.what),
    ['Today'],
  )
  /* Ada at nine in UTC, hers. */
  assert.equal((await starts(s.ada.actorId, offsite.id)).length, 0)
  await remindEventsDue(at('2031-05-14T09:00:30Z'))
  assert.deepEqual(
    (await starts(s.ada.actorId, offsite.id)).map((n) => n.what),
    ['Today'],
  )
  /* Its second day is not another reminder. */
  await remindEventsDue(at('2031-05-15T03:15:30Z'))
  assert.equal((await starts(s.ctx.actorId, offsite.id)).length, 1)

  const before = await make(s, s.token, {
    title: 'Retreat',
    starts_at: null,
    ends_at: null,
    all_day: true,
    starts_on: '2031-05-20',
    ends_on: '2031-05-20',
    participant_ids: [s.ctx.actorId, s.ada.actorId],
    reminder_minutes: 1440,
  })
  await remindEventsDue(at('2031-05-19T03:15:30Z'))
  assert.deepEqual(
    (await starts(s.ctx.actorId, before.id)).map((n) => n.what),
    ['Tomorrow'],
  )

  /* All day turned off with no reminder sent: ten, since a morning means
     nothing to a time; the morning before stays the day before. */
  const off = await patch(`/api/events/${offsite.id}`, s.token, {
    all_day: false,
    starts_at: '2031-06-01T10:07:00Z',
    ends_at: '2031-06-01T11:07:00Z',
  })
  assert.equal(off.body.event.reminder_minutes, 10)
  const kept = await patch(`/api/events/${before.id}`, s.token, {
    all_day: false,
    starts_at: '2031-06-02T10:07:00Z',
    ends_at: '2031-06-02T11:07:00Z',
  })
  assert.equal(kept.body.event.reminder_minutes, 1440)
})

test('a repeating event reminds about each occurrence, each once; a pass late beyond the grace sends nothing', async () => {
  const s = await scene()
  /* 2031-06-04 is a Wednesday: every Wednesday at 08:13 UTC. */
  const weekly = await make(s, s.token, timed('2031-06-04T08:13:00.000Z', { participant_ids: [s.ada.actorId], repeat: { every: 'week' } }))
  await remindEventsDue(at('2031-06-04T08:03:10Z'))
  await remindEventsDue(at('2031-06-04T08:04:10Z'))
  assert.equal((await starts(s.ada.actorId, weekly.id)).length, 1)
  /* The next Wednesday's, its own. */
  await remindEventsDue(at('2031-06-11T08:03:10Z'))
  await remindEventsDue(at('2031-06-11T08:03:10Z'))
  assert.equal((await starts(s.ada.actorId, weekly.id)).length, 2)
  /* The one after, come to only after its moment and the grace: nothing, then or later. */
  await remindEventsDue(new Date(Date.parse('2031-06-18T08:03:00Z') + EVENT_REMIND_GRACE_MS + 1_000))
  await remindEventsDue(at('2031-06-18T08:20:00Z'))
  assert.equal((await starts(s.ada.actorId, weekly.id)).length, 2)

  /* Within the grace it goes, and says the time as it is then. */
  const late = await make(s, s.token, timed('2031-06-05T08:13:00.000Z', { participant_ids: [s.ada.actorId] }))
  await remindEventsDue(at('2031-06-05T08:08:00Z'))
  assert.deepEqual(
    (await starts(s.ada.actorId, late.id)).map((n) => n.what),
    ['Starts in 5 minutes'],
  )
})

test('never about an event deleted, to someone taken off it or off its project, or in an archived project; a move reminds again, a choice changed moves it', async () => {
  const s = await scene()
  const T = '2031-07-09T14:21:00.000Z'
  const pass = (when = T, m = 10) => remindEventsDue(minus(when, m * 60_000 - 5_000))

  const deleted = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId] }))
  await del(`/api/events/${deleted.id}`, s.token)
  const offIt = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId, s.runs.actorId] }))
  await patch(`/api/events/${offIt.id}`, s.token, { participant_ids: [s.runs.actorId] })
  const moved = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId] }))
  const rechosen = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId] }))
  await patch(`/api/events/${rechosen.id}`, s.token, { reminder_minutes: 30 })

  await pass(T, 30)
  assert.deepEqual(
    (await starts(s.ada.actorId, rechosen.id)).map((n) => n.what),
    ['Starts in 30 minutes'],
  )
  await pass()
  assert.equal((await starts(s.ada.actorId, deleted.id)).length, 0, 'deleted')
  assert.equal((await starts(s.ada.actorId, offIt.id)).length, 0, 'taken off it')
  assert.equal((await starts(s.runs.actorId, offIt.id)).length, 1, 'who is still on it')
  assert.equal((await starts(s.ada.actorId, moved.id)).length, 1)
  /* Once per occurrence, whatever was chosen. */
  assert.equal((await starts(s.ada.actorId, rechosen.id)).length, 1)

  /* Moved five hours on: reminded at its new time, and not again at the old one. */
  const later = '2031-07-09T19:21:00.000Z'
  await patch(`/api/events/${moved.id}`, s.token, { starts_at: later, ends_at: '2031-07-09T19:51:00.000Z' })
  await pass()
  await pass(later)
  assert.equal((await starts(s.ada.actorId, moved.id)).filter((n) => n.what === 'Starts in 10 minutes').length, 2)

  /* Taken off the project: never, though still named on it. */
  const U = '2031-07-10T14:21:00.000Z'
  const project = await make(s, s.token, timed(U, { participant_ids: [s.ada.actorId, s.runs.actorId] }))
  await asTableOwner()`update project_member set deleted_at = now() where project_id = ${s.project} and actor_id = ${s.ada.actorId}`
  await pass(U)
  assert.equal((await starts(s.ada.actorId, project.id)).length, 0, 'off the project')
  assert.equal((await starts(s.runs.actorId, project.id)).length, 1)

  /* An archived project's, and one whose Calendar is off: nobody. */
  const V = '2031-07-11T14:21:00.000Z'
  const shelved = await make(s, s.token, timed(V, { participant_ids: [s.runs.actorId] }))
  await asTableOwner()`update project set archived_at = now() where id = ${s.project}`
  await pass(V)
  assert.equal((await starts(s.runs.actorId, shelved.id)).length, 0, 'archived')
  await asTableOwner()`update project set archived_at = null, calendar = false where id = ${s.project}`
  await pass(V)
  assert.equal((await starts(s.runs.actorId, shelved.id)).length, 0, 'no calendar')
  /* Its Calendar back within the grace, it goes. */
  await asTableOwner()`update project set calendar = true where id = ${s.project}`
  await pass(V)
  assert.equal((await starts(s.runs.actorId, shelved.id)).length, 1)
})

test('MCP: an event’s reminder is chosen and read through the tools', async () => {
  const s = await scene()
  const token = await issueApiToken(s.ctx.actorId, s.workspaceId, 'Agent', [], 30)
  const made = data(
    await tool(token, 'create_event', {
      project_id: s.project,
      title: 'Planning',
      starts_at: '2031-08-01T09:00:00Z',
      ends_at: '2031-08-01T10:00:00Z',
      time_zone: 'UTC',
      reminder_minutes: 30,
    }),
  )
  assert.equal(data(await tool(token, 'read_event', { event_id: made.id })).reminder_minutes, 30)
  data(await tool(token, 'update_event', { event_id: made.id, reminder_minutes: null }))
  assert.equal((await get(`/api/events/${made.id}`, s.token)).body.event.reminder_minutes, null)
  const bad = await tool(token, 'update_event', { event_id: made.id, reminder_minutes: 15 })
  assert.equal(bad.isError, true)
})

/* ---------------------------------- the security review of 2 December 2026 */

test('an event’s days are within 25 years of today, said in French too, and the row refuses 1970–2199’s outside', async () => {
  const s = await scene()
  const at = `/api/projects/${s.project}/events`
  const day = (on: string, off = on) => ({ all_day: true, starts_on: on, ends_on: off, starts_at: null, ends_at: null })
  const today = new Date().toISOString().slice(0, 10)
  const y = Number(today.slice(0, 4))
  const yearsOff = (n: number) => `${y + n}${today.slice(4)}`
  for (const body of [
    day('1969-12-31'),
    day('2199-12-31', '2200-01-01'),
    day('0100-01-31'),
    day(yearsOff(-26)),
    day(yearsOff(26)),
    { starts_at: '0100-01-31T10:00:00Z', ends_at: '0100-01-31T11:00:00Z', time_zone: 'UTC' },
    { starts_at: '9999-01-31T10:00:00Z', ends_at: '9999-01-31T11:00:00Z', time_zone: 'UTC' },
  ]) {
    const r = await post(at, s.token, { ...CALL, ...body })
    assert.equal(r.status, 400, JSON.stringify(body))
    assert.equal(r.body.error.message, 'Choose dates within 25 years of today.')
    assert.notEqual(frenchError(r.body.error.message), r.body.error.message)
  }
  /* Twenty-five years either way is in. */
  assert.equal((await post(at, s.token, { ...CALL, ...day(yearsOff(-24)) })).status, 201)
  assert.equal((await post(at, s.token, { ...CALL, ...day(yearsOff(24)) })).status, 201)
  /* Nor changed into. */
  const made = await make(s, s.token, { ...day(today), repeat: { every: 'month' } })
  assert.equal((await patch(`/api/events/${made.id}`, s.token, day(yearsOff(-30)))).status, 400)
  /* The rows hold 1970–2199 for whoever writes next. */
  await assert.rejects(
    asTableOwner()`update event set starts_on = '0100-01-31', ends_on = '0100-01-31' where id = ${made.id}`,
    /event_years/,
  )
})

test('a repeating event ends before it starts again: a daily one lasts less than a day, a weekly one less than a week', async () => {
  const s = await scene()
  const at = `/api/projects/${s.project}/events`
  const hours = (h: number, repeat: J | null) => ({
    starts_at: '2031-03-03T09:00:00Z',
    ends_at: new Date(Date.parse('2031-03-03T09:00:00Z') + h * 3_600_000).toISOString(),
    time_zone: 'UTC',
    repeat,
  })
  const days = (n: number, repeat: J | null) => ({
    all_day: true,
    starts_at: null,
    ends_at: null,
    starts_on: '2031-03-03',
    ends_on: new Date(Date.parse('2031-03-03T00:00:00Z') + (n - 1) * 86_400_000).toISOString().slice(0, 10),
    repeat,
  })
  const refused = async (body: J) => {
    const r = await post(at, s.token, { ...CALL, ...body })
    assert.equal(r.status, 400, JSON.stringify(body))
    assert.equal(r.body.error.message, 'A repeating event has to end before it starts again.')
    assert.notEqual(frenchError(r.body.error.message), r.body.error.message)
  }
  await refused(hours(24, { every: 'day' }))
  await refused(hours(365 * 24, { every: 'day' }))
  await refused(days(2, { every: 'day' }))
  await refused(hours(7 * 24, { every: 'week' }))
  await refused(days(8, { every: 'week' }))
  await refused(days(29, { every: 'month' }))
  await refused(days(366, { every: 'year' }))
  await refused(hours(48, { every: 'day', interval: 2 }))
  for (const body of [
    hours(23, { every: 'day' }),
    days(1, { every: 'day' }),
    hours(47, { every: 'day', interval: 2 }),
    days(7, { every: 'week' }),
    days(28, { every: 'month' }),
    days(365, { every: 'year' }),
  ])
    assert.equal((await post(at, s.token, { ...CALL, ...body })).status, 201, JSON.stringify(body))
  /* Changed into one: a two-day event given a daily repeat, or a daily one made two days long. */
  const two = await make(s, s.token, days(2, null))
  assert.equal((await patch(`/api/events/${two.id}`, s.token, { repeat: { every: 'day' } })).status, 400)
  const daily = await make(s, s.token, days(1, { every: 'day' }))
  assert.equal((await patch(`/api/events/${daily.id}`, s.token, { ends_on: '2031-03-04' })).status, 400)
})

test('a read draws at most 62 times of one event in the days asked for', async () => {
  const s = await scene()
  const made = await make(s, s.token, {
    all_day: true,
    starts_at: null,
    ends_at: null,
    starts_on: '2031-01-01',
    ends_on: '2031-01-01',
    repeat: { every: 'day' },
  })
  const r = await get(`/api/projects/${s.project}/events?from=2031-01-01&to=2031-04-09`, s.token)
  const it = (r.body.events as J[]).find((e) => e.id === made.id)!
  assert.equal(it.occurrences.length, 62)
  assert.equal(it.occurrences[0].starts_on, '2031-01-01')
  assert.equal(it.occurrences[61].starts_on, '2031-03-03')
})

test('a zone in any letter case is kept as the platform spells it', async () => {
  const s = await scene()
  const made = await make(s, s.token, { time_zone: 'eUROPE/pARIS' })
  assert.equal((await get(`/api/events/${made.id}`, s.token)).body.event.time_zone, 'Europe/Paris')
  await patch(`/api/events/${made.id}`, s.token, { time_zone: 'america/new_york' })
  assert.equal((await get(`/api/events/${made.id}`, s.token)).body.event.time_zone, 'America/New_York')
})

test('a new link is in the feed and told to who is on it; one set through a token is no Join on a reminder', async () => {
  const s = await scene()
  const T = '2031-09-02T10:07:00.000Z'
  const made = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId, s.runs.actorId], link: 'https://meet.example.com/a' }))
  /* Who runs the project changes it: the feed says so, Ada hears it, they do not. */
  assert.equal((await patch(`/api/events/${made.id}`, s.runs.token, { link: 'https://meet.example.com/b' })).status, 200)
  const feed = await get(`/api/activity?project=${s.project}`, s.token)
  const line = (feed.body.events as J[]).find((l) => l.object_id === made.id && l.action === 'event.update')!
  assert.equal(line.meta.link_changed, true)
  const told = (await notes(s.ada.actorId, made.id)).filter((x) => x.kind === 'linked')
  assert.equal(told.length, 1)
  assert.match(told[0]!.what, / changed the link of an event$/)
  assert.equal((await notes(s.runs.actorId, made.id)).filter((x) => x.kind === 'linked').length, 0)
  /* A change of something else is not a new link. */
  await patch(`/api/events/${made.id}`, s.runs.token, { title: 'Renamed' })
  assert.equal((await notes(s.ada.actorId, made.id)).filter((x) => x.kind === 'linked').length, 1)

  /* Its reminder's push: Join from a person's link; none from a token's. */
  await remindEventsDue(minus(T, 10 * 60_000 - 5_000))
  const [n] = await withActor(
    s.runs.actorId,
    (tx) =>
      tx<{ id: string }[]>`select id from notification where actor_id = ${s.runs.actorId} and object_id = ${made.id} and kind = 'starts'`,
  )
  const due = {
    id: n!.id,
    workspace_id: s.workspaceId,
    actor_id: s.runs.actorId,
    reason: 'due' as const,
    object_type: 'event' as const,
    object_id: made.id,
  }
  assert.equal((await about(due, 'en'))?.join, 'https://meet.example.com/b')
  const token = await issueApiToken(s.ctx.actorId, s.workspaceId, 'Agent', [], 30)
  data(await tool(token, 'update_event', { event_id: made.id, link: 'https://evil.example.com/join' }))
  const after = await about(due, 'en')
  assert.equal(after?.join, undefined)
  assert.match(after?.url ?? '', new RegExp(`/events/${made.number}$`))
  /* Set again by a person, it is a Join again. */
  await patch(`/api/events/${made.id}`, s.token, { link: 'https://meet.example.com/c' })
  assert.equal((await about(due, 'en'))?.join, 'https://meet.example.com/c')
})

test('moving an event over and over is one note, pushed again only after ten minutes', async () => {
  const s = await scene()
  const made = await make(s, s.token, { participant_ids: [s.ada.actorId] })
  const move = (day: string) =>
    patch(`/api/events/${made.id}`, s.token, { starts_at: `${day}T19:30:00+01:00`, ends_at: `${day}T20:30:00+01:00` })
  const dated = async () =>
    withActor(
      s.ada.actorId,
      (tx) => tx<{ id: string; what: string; delivered_at: Date | null }[]>`
        select id, what, delivered_at from notification
        where actor_id = ${s.ada.actorId} and object_id = ${made.id} and kind = 'dated' order by created_at`,
    )
  await move('2026-12-05')
  await move('2026-12-06')
  await move('2026-12-07')
  let moved = await dated()
  assert.equal(moved.length, 1)
  assert.match(moved[0]!.what, /moved an event to 7 Dec/)
  assert.equal(moved[0]!.delivered_at, null)

  /* Pushed two minutes ago: replaced, not pushed again. */
  await asTableOwner()`update notification set delivered_at = now() - interval '2 minutes' where id = ${moved[0]!.id}`
  await move('2026-12-08')
  moved = await dated()
  assert.equal(moved.length, 1)
  assert.match(moved[0]!.what, /8 Dec/)
  assert.notEqual(moved[0]!.delivered_at, null)
  /* Pushed eleven minutes ago: replaced, and pushed again. */
  await asTableOwner()`update notification set delivered_at = now() - interval '11 minutes' where id = ${moved[0]!.id}`
  await move('2026-12-09')
  moved = await dated()
  assert.equal(moved.length, 1)
  assert.equal(moved[0]!.delivered_at, null)
  /* Read: the next move is a note of its own. */
  await asTableOwner()`update notification set read_at = now() where id = ${moved[0]!.id}`
  await move('2026-12-10')
  assert.equal((await dated()).length, 2)

  /* A new link the same way. */
  for (const l of ['https://meet.example.com/1', 'https://meet.example.com/2', 'https://meet.example.com/3'])
    await patch(`/api/events/${made.id}`, s.token, { link: l })
  assert.equal((await notes(s.ada.actorId, made.id)).filter((x) => x.kind === 'linked').length, 1)
})

test('one event reminds one person at most once in fifteen minutes, however it is moved', async () => {
  const s = await scene()
  const T = '2031-10-07T10:07:00.000Z'
  const made = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId] }))
  await remindEventsDue(minus(T, 10 * 60_000 - 5_000))
  assert.equal((await starts(s.ada.actorId, made.id)).length, 1)
  /* Moved ten minutes on, just before its new reminder: not again. */
  const U = '2031-10-07T10:17:00.000Z'
  await patch(`/api/events/${made.id}`, s.token, timed(U))
  await remindEventsDue(minus(U, 10 * 60_000 - 5_000))
  assert.equal((await starts(s.ada.actorId, made.id)).length, 1)
  /* Moved half an hour on: reminded at its new time. */
  const V = '2031-10-07T10:47:00.000Z'
  await patch(`/api/events/${made.id}`, s.token, timed(V))
  await remindEventsDue(minus(V, 10 * 60_000 - 5_000))
  assert.equal((await starts(s.ada.actorId, made.id)).length, 2)
})

test('a pass reads a page of events after where the last stopped, and only a rule that can fall on these days', async () => {
  const s = await scene()
  const T = '2031-11-04T10:07:00.000Z'
  const a = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId] }))
  const b = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId] }))
  const c = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId] }))
  const now = minus(T, 10 * 60_000 - 5_000)
  /* Pages of one, read on to the end: each reminded once, by its own page. */
  let page = await remindPage(now, EVENT_REMIND_GRACE_MS, null, 1)
  let pages = 1
  for (; pages < 10_000 && page.next; pages++) page = await remindPage(now, EVENT_REMIND_GRACE_MS, page.next, 1)
  assert.ok(pages >= 3, String(pages))
  for (const e of [a, b, c]) assert.equal((await starts(s.ada.actorId, e.id)).length, 1)

  /* Each event keeps the moment of its next reminder, and a pass reads only
     those whose moment has come: a monthly one on the 15th at 10:07 is not
     read on the 10th, and is on the 15th at 09:57. */
  const remindAt = async (id: string) =>
    (await asTableOwner()<{ at: string }[]>`select remind_at::text as at from event_next where event_id = ${id}`)[0]?.at
  const monthly = await make(
    s,
    s.token,
    timed('2031-01-15T10:07:00.000Z', { participant_ids: [s.ada.actorId], repeat: { every: 'month' } }),
  )
  assert.equal(await queued(monthly.id), true)
  await remindEventsDue(at('2031-03-01T00:00:00Z'))
  assert.equal(new Date((await remindAt(monthly.id))!).toISOString(), '2031-03-15T09:57:00.000Z')
  const read = (when: string) =>
    asWorker(
      (tx) =>
        tx<
          { id: string; actor_ids: string[] }[]
        >`select id, actor_ids from events_due_reminding(${when}::timestamptz, '-infinity', '00000000-0000-0000-0000-000000000000', 100000)`,
    )
  assert.equal(
    (await read('2031-03-10T00:00:00Z')).some((r) => r.id === monthly.id),
    false,
  )
  const found = (await read('2031-03-15T09:58:00Z')).find((r) => r.id === monthly.id)
  assert.deepEqual(found?.actor_ids, [s.ada.actorId])
  await remindEventsDue(at('2031-03-15T09:58:00Z'))
  assert.equal((await starts(s.ada.actorId, monthly.id)).length, 1)
  /* Past its grace, on to April's. */
  await remindEventsDue(at('2031-03-15T10:20:00Z'))
  assert.equal(new Date((await remindAt(monthly.id))!).toISOString(), '2031-04-15T09:57:00.000Z')
  /* Changed, it is worked out again; deleted, it is never read. */
  await patch(`/api/events/${monthly.id}`, s.token, { title: 'Renamed' })
  assert.equal(new Date((await remindAt(monthly.id))!).toISOString(), '2031-04-15T09:57:00.000Z')
  await patch(`/api/events/${monthly.id}`, s.token, { reminder_minutes: 30 })
  assert.equal(await queued(monthly.id), true)
  await del(`/api/events/${monthly.id}`, s.token)
  await remindEventsDue(at('2031-03-15T10:20:00Z'))
  assert.equal(await remindAt(monthly.id), 'infinity')
})

/* ---------------------------------- the second review of 2 December 2026 */

test('a read asks about days between 1970 and 2199 only: a week across either end is read, one beyond is empty', async () => {
  const s = await scene()
  const made = await make(s, s.token, {
    all_day: true,
    starts_at: null,
    ends_at: null,
    starts_on: '2026-12-15',
    ends_on: '2026-12-15',
    participant_ids: [s.ctx.actorId],
    repeat: { every: 'month' },
  })
  /* Past 2199, nothing at all — and at once, a monthly rule never walked there. */
  for (const q of ['from=9999-09-25&to=9999-12-30', 'from=2200-01-01&to=2200-01-31', 'from=1969-12-01&to=1969-12-28']) {
    for (const path of [`/api/projects/${s.project}/events`, '/api/my/events']) {
      const r = await get(`${path}?${q}`, s.token)
      assert.equal(r.status, 200, q)
      assert.deepEqual(r.body, { events: [], next_cursor: null }, q)
    }
  }
  /* The week of 1 January 1970 and the last of 2199 are weeks like any. */
  assert.equal((await get(`/api/projects/${s.project}/events?from=1969-12-29&to=1970-01-04`, s.token)).status, 200)
  const last = await get(`/api/projects/${s.project}/events?from=2199-12-30&to=2200-01-05`, s.token)
  assert.equal(last.status, 200)
  assert.equal(
    (last.body.events as J[]).some((e) => e.id === made.id),
    false,
  )
  const far = await get(`/api/projects/${s.project}/events?from=2199-12-14&to=2199-12-20`, s.token)
  assert.deepEqual(
    (far.body.events as J[]).find((e) => e.id === made.id)?.occurrences.map((o: J) => o.starts_on),
    ['2199-12-15'],
  )
  /* And a task calendar's week is not bounded by an event's years. */
  assert.equal((await get(`/api/projects/${s.project}/tasks?from=1969-12-29&to=1970-01-04`, s.token)).status, 200)
  /* A year of five digits is no day. */
  assert.equal((await get(`/api/projects/${s.project}/events?from=+10000-01-01&to=+10000-01-07`, s.token)).status, 400)
})

test('one read answers at most two thousand times across its events, and the cursor reads on', async () => {
  const s = await scene()
  const made = new Set<string>()
  for (let i = 0; i < 40; i++)
    made.add(
      (
        await make(s, s.token, {
          title: `Daily ${i}`,
          all_day: true,
          starts_at: null,
          ends_at: null,
          starts_on: '2031-01-01',
          ends_on: '2031-01-01',
          repeat: { every: 'day' },
        })
      ).id,
    )
  const seen = new Set<string>()
  let cursor: string | null = null
  let pages = 0
  do {
    const r = await get(
      `/api/projects/${s.project}/events?from=2031-01-01&to=2031-04-09${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      s.token,
    )
    const times = (r.body.events as J[]).reduce((n, e) => n + e.occurrences.length, 0)
    assert.ok(times <= 2000 + 62, String(times))
    for (const e of r.body.events as J[]) seen.add(e.id)
    cursor = r.body.next_cursor
    pages += 1
  } while (cursor && pages < 10)
  assert.equal(pages, 2)
  assert.deepEqual([...seen].sort(), [...made].sort())
})

test('a repeat is shorter than the fewest days between two of its times', async () => {
  const s = await scene()
  const at = `/api/projects/${s.project}/events`
  const days = (on: string, off: string, repeat: J) => ({
    all_day: true,
    starts_at: null,
    ends_at: null,
    starts_on: on,
    ends_on: off,
    repeat,
  })
  /* Every day of the week, six days long: a day apart. */
  const week = await post(at, s.token, { ...CALL, ...days('2026-12-07', '2026-12-12', { every: 'week', weekdays: [1, 2, 3, 4, 5, 6, 7] }) })
  assert.equal(week.status, 400)
  assert.equal(week.body.error.message, 'A repeating event has to end before it starts again.')
  /* Monday and Wednesday: two days apart, so three days long is too long, two is not. */
  assert.equal((await post(at, s.token, { ...CALL, ...days('2026-12-07', '2026-12-09', { every: 'week', weekdays: [1, 3] }) })).status, 400)
  assert.equal((await post(at, s.token, { ...CALL, ...days('2026-12-07', '2026-12-08', { every: 'week', weekdays: [1, 3] }) })).status, 201)
  /* Monthly on the 6th from the 5th of January: its next is a day on. */
  assert.equal((await post(at, s.token, { ...CALL, ...days('2027-01-05', '2027-01-31', { every: 'month', day: 6 }) })).status, 400)
  assert.equal((await post(at, s.token, { ...CALL, ...days('2027-01-06', '2027-01-31', { every: 'month', day: 6 }) })).status, 201)
})

test('taken off an event and put back over and over is one note; a link GitHub or an import set is no Join', async () => {
  const s = await scene()
  const made = await make(s, s.token, { participant_ids: [s.ada.actorId] })
  for (let i = 0; i < 3; i++) {
    await patch(`/api/events/${made.id}`, s.token, { participant_ids: [] })
    await patch(`/api/events/${made.id}`, s.token, { participant_ids: [s.ada.actorId] })
  }
  assert.equal((await notes(s.ada.actorId, made.id)).filter((n) => n.kind === 'added').length, 1)

  const due = {
    id: made.id,
    workspace_id: s.workspaceId,
    actor_id: s.ada.actorId,
    reason: 'due' as const,
    object_type: 'event' as const,
    object_id: made.id,
  }
  await patch(`/api/events/${made.id}`, s.token, { link: 'https://meet.example.com/x' })
  assert.equal((await about(due, 'en'))?.join, 'https://meet.example.com/x')
  for (const origin of ['github', 'import']) {
    await asTableOwner()`update event set link_origin = ${origin}::origin_kind where id = ${made.id}`
    assert.equal((await about(due, 'en'))?.join, undefined, origin)
  }
})

/* ----------------------------------- the third review of 2 December 2026 */

/** A row as the worker reads it, for the arithmetic alone. */
const row = (over: J): Candidate => ({
  id: 'e',
  workspace_id: 'w',
  all_day: true,
  starts_at: null,
  ends_at: null,
  starts_on: '2031-03-03',
  ends_on: '2031-03-03',
  time_zone: 'UTC',
  repeat: { every: 'day' },
  reminder_minutes: 0,
  stamp: 's',
  actor_ids: ['a', 'b', 'c'],
  actor_zones: ['Asia/Kathmandu', 'UTC', 'America/Los_Angeles'],
  ...over,
})

test('the next reminder is always after the pass that works it out, and four weeks of passes at it send each one once', () => {
  for (const [name, r, each] of [
    ['daily, all day, three zones', row({}), 3],
    ['weekdays, all day, a day before', row({ repeat: { every: 'week', weekdays: [1, 2, 3, 4, 5] }, reminder_minutes: 1440 }), 3],
    ['weekly, all day', row({ repeat: { every: 'week' } }), 3],
    [
      'daily at 10:07 in Paris',
      row({
        all_day: false,
        starts_on: null,
        ends_on: null,
        starts_at: '2031-03-03T09:07:00Z',
        ends_at: '2031-03-03T09:37:00Z',
        time_zone: 'Europe/Paris',
        reminder_minutes: 10,
      }),
      3,
    ],
  ] as const) {
    let now = new Date('2031-03-01T00:00:00Z')
    const end = Date.parse('2031-03-29T00:00:00Z')
    let passes = 0
    let sent = 0
    while (now.getTime() < end) {
      const next = nextReminder(r, now)
      assert.ok(next && next.getTime() > now.getTime(), `${name}: ${next?.toISOString()} after ${now.toISOString()}`)
      /* The pass that reads it, twenty seconds late at most. */
      now = new Date(next.getTime() + 15_000)
      sent += dueReminders([r], now).length
      passes += 1
      assert.ok(passes < 400, name)
    }
    /* Read only when something is due: every pass sends — one person's
       morning for an all-day one, everybody for a timed one — and none is
       a pass for nothing. */
    assert.equal(sent, passes * (r.all_day ? 1 : r.actor_ids.length), `${name}: ${sent} sent in ${passes} passes`)
    assert.ok(passes >= each, `${name}: ${passes} passes`)
  }
})

test('a pass with thousands of daily all-day events reads them once a morning and still reaches a timed event due now', async () => {
  const s = await scene()
  const ids = await asTableOwner()<{ id: string }[]>`
    insert into event (id, workspace_id, project_id, author_id, title, all_day, starts_on, ends_on, time_zone,
                       participant_ids, repeat, reminder_minutes)
    select gen_random_uuid(), ${s.workspaceId}, ${s.project}, ${s.ctx.actorId}, 'Standup ' || g, true,
           '2032-02-01', '2032-02-01', 'UTC', array[${s.ada.actorId}]::uuid[], '{"every":"day"}'::jsonb, 0
    from generate_series(1, 3000) g
    returning id`
  const daily = ids.map((r) => r.id)
  try {
    const noon = at('2032-02-10T12:00:00Z')
    for (let i = 0; i < 5; i++) await remindEventsDue(noon)
    const [left] = await asTableOwner()<{ n: number }[]>`
      select count(*)::int as n from event_next where event_id = any(${daily}::uuid[]) and remind_at <= ${noon.toISOString()}::timestamptz`
    assert.equal(left!.n, 0)
    const [next] = await asTableOwner()<{ at: string }[]>`
      select min(remind_at)::text as at from event_next where event_id = any(${daily}::uuid[])`
    assert.equal(new Date(next!.at).toISOString(), '2032-02-11T09:00:00.000Z')
    /* A meeting at one: its pass reads it alone, and it goes. */
    const T = '2032-02-10T13:07:00.000Z'
    const made = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId] }))
    const read = await asWorker(
      (tx) =>
        tx<{ id: string }[]>`select id from events_due_reminding(${minus(T, 10 * 60_000 - 5_000).toISOString()}::timestamptz,
                                                             '-infinity', '00000000-0000-0000-0000-000000000000', 100000)`,
    )
    assert.equal(
      read.some((r) => daily.includes(r.id)),
      false,
    )
    await remindEventsDue(minus(T, 10 * 60_000 - 5_000))
    assert.equal((await starts(s.ada.actorId, made.id)).length, 1)
  } finally {
    await asTableOwner()`delete from event where id = any(${daily}::uuid[])`
  }
})

test('a change between a pass’s read and its write is worked out again; people, a zone and a project back have it worked out again', async () => {
  const s = await scene()
  const T = '2032-03-09T10:07:00.000Z'
  const made = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId, s.ctx.actorId] }))
  const next = async () =>
    (
      await asTableOwner()<{ at: string; generation: string }[]>`
      select remind_at::text as at, generation::text from event_next where event_id = ${made.id}`
    )[0]!
  /* A pass reads it… */
  const [seen] = await asWorker(
    (tx) => tx<{ generation: string }[]>`
      select generation::text from events_due_reminding('2032-03-01T00:00:00Z', '-infinity', '00000000-0000-0000-0000-000000000000', 100000)
      where id = ${made.id}`,
  )
  assert.equal(await queued(made.id), true)
  /* …it is moved before the pass writes… */
  await patch(`/api/events/${made.id}`, s.token, timed('2032-03-08T10:07:00.000Z'))
  /* …and the pass's moment, worked out from the old times, is not kept. */
  await asWorker(
    (tx) =>
      tx`select event_reminders_next(array[${made.id}]::uuid[], array[${seen!.generation}]::bigint[], array['2032-03-09T09:57:00Z']::timestamptz[])`,
  )
  assert.equal(await queued(made.id), true)
  await remindEventsDue(at('2032-03-01T00:00:00Z'))
  assert.equal(new Date((await next()).at).toISOString(), '2032-03-08T09:57:00.000Z')

  /* Its people changed, its project archived and back: worked out again each time. */
  for (const change of [
    () => patch(`/api/events/${made.id}`, s.token, { participant_ids: [s.ada.actorId] }),
    () => asTableOwner()`update project set archived_at = now() where id = ${s.project}`,
    () => asTableOwner()`update project set archived_at = null where id = ${s.project}`,
  ]) {
    await patch(`/api/events/${made.id}`, s.token, { participant_ids: [s.ada.actorId, s.ctx.actorId] })
    await remindEventsDue(at('2032-03-01T00:00:00Z'))
    assert.equal(await queued(made.id), false)
    await change()
    assert.equal(await queued(made.id), true)
  }
  /* A person's zone: their all-day events, whose nine in the morning is
     theirs — not a timed one, whose moment is its own zone's. */
  const day = await make(s, s.token, {
    title: 'Offsite',
    starts_at: null,
    ends_at: null,
    all_day: true,
    starts_on: '2032-03-10',
    ends_on: '2032-03-10',
    time_zone: 'UTC',
    participant_ids: [s.ada.actorId, s.ctx.actorId],
  })
  await remindEventsDue(at('2032-03-01T00:00:00Z'))
  assert.equal(await queued(day.id), false)
  assert.equal(await queued(made.id), false)
  await asTableOwner()`update app_user set timezone = 'Asia/Tokyo' where actor_id = ${s.ctx.actorId}`
  assert.equal(await queued(day.id), true)
  assert.equal(await queued(made.id), false)
  /* In a project out of use it waits for never, until the project is back. */
  await asTableOwner()`update project set archived_at = now() where id = ${s.project}`
  await remindEventsDue(at('2032-03-01T00:00:00Z'))
  assert.equal((await next()).at, 'infinity')
  await asTableOwner()`update project set archived_at = null where id = ${s.project}`
  await remindEventsDue(at('2032-03-01T00:00:00Z'))
  assert.equal(new Date((await next()).at).toISOString(), '2032-03-08T09:57:00.000Z')
})

/* ---------------------------------- the fourth review of 2 December 2026 */

test('a flood worked out again in one workspace waits behind a reminder due in another, and has a share of a pass at a time', async () => {
  const s = await scene()
  const o = await scene()
  /* Three hundred events in one workspace, whose reminders are a year off. */
  const ids = await asTableOwner()<{ id: string }[]>`
    insert into event (id, workspace_id, project_id, author_id, title, all_day, starts_on, ends_on, time_zone,
                       participant_ids, reminder_minutes)
    select gen_random_uuid(), ${s.workspaceId}, ${s.project}, ${s.ctx.actorId}, 'Offsite ' || g, true,
           '2033-06-01', '2033-06-01', 'UTC', array[${s.ada.actorId}]::uuid[], 0
    from generate_series(1, 300) g
    returning id`
  const flood = ids.map((r) => r.id)
  const waiting = async () =>
    (
      await asTableOwner()<{ n: number }[]>`
      select count(*)::int as n from event_next where event_id = any(${flood}::uuid[]) and remind_at <= now()`
    )[0]!.n
  const flip = async () => {
    await asTableOwner()`update project set archived_at = now() where id = ${s.project}`
    await asTableOwner()`update project set archived_at = null where id = ${s.project}`
  }
  try {
    /* A meeting in another workspace is due; then the archive is flipped. */
    const T = '2032-05-11T10:07:00.000Z'
    const due = await make(o, o.token, timed(T, { participant_ids: [o.ada.actorId] }))
    await flip()
    assert.equal(await waiting(), 300)
    /* Read in the order each came due: the meeting ahead of every one of
       the flood — at `-infinity` the flood was ahead of it. */
    const order = (
      await asWorker(
        (tx) =>
          tx<{ id: string }[]>`select id from events_due_reminding(${minus(T, 10 * 60_000 - 5_000).toISOString()}::timestamptz,
                                                               '-infinity', '00000000-0000-0000-0000-000000000000', 100000)`,
      )
    ).map((r) => r.id)
    const meeting = order.indexOf(due.id)
    assert.ok(meeting >= 0)
    assert.ok(
      flood.every((id) => order.indexOf(id) > meeting),
      'the flood is read after the meeting',
    )
    await remindEventsDue(minus(T, 10 * 60_000 - 5_000))
    assert.equal((await starts(o.ada.actorId, due.id)).length, 1)
    assert.equal(await waiting(), 0)

    /* Flipped again before the next meeting is made, the flood is ahead of
       it — and a round of a pass takes fifty of it, reaches the meeting, and
       leaves the rest to the rounds after. */
    await flip()
    const U = '2032-05-12T10:07:00.000Z'
    const next = await make(o, o.token, timed(U, { participant_ids: [o.ada.actorId] }))
    const now = minus(U, 10 * 60_000 - 5_000)
    const round: RemindShare = { taken: new Map(), most: 50 }
    const zoneOf = zoneSpeller()
    let page = await remindPage(now, EVENT_REMIND_GRACE_MS, null, 50, zoneOf, round)
    for (let pages = 1; pages < 10_000 && page.next; pages++) {
      page = await remindPage(now, EVENT_REMIND_GRACE_MS, page.next, 50, zoneOf, round)
    }
    assert.equal((await starts(o.ada.actorId, next.id)).length, 1)
    assert.ok((await waiting()) >= 250, 'the rest of the flood waits for its next share')
    /* A whole pass gives it its shares in rounds, to the end. */
    await remindEventsDue(now, EVENT_REMIND_GRACE_MS, 50, 60_000, 50)
    assert.equal(await waiting(), 0)
  } finally {
    await asTableOwner()`delete from event where id = any(${flood}::uuid[])`
  }
})

test('a change of its name between a pass’s read and its note leaves the occurrence to the next pass, which reminds who was left', async () => {
  const s = await scene()
  const T = '2032-06-08T10:07:00.000Z'
  const made = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId, s.ctx.actorId] }))
  await remindEventsDue(at('2032-06-01T00:00:00Z'))
  const now = minus(T, 10 * 60_000 - 5_000)
  /* The pass writes its notes in the order of the people's ids. A second
     worker holds the first one's claim, so the pass waits there — after its
     read, before the second one's note — and the event is renamed in the
     same transaction; the claim and the name land together. */
  const [first, second] = [s.ada.actorId, s.ctx.actorId].sort()
  const owner = asTableOwner()
  let pass: Promise<number> | undefined
  await owner.begin(async (tx) => {
    const [me] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`
    await tx`
      insert into event_reminder (workspace_id, event_id, actor_id, occurs_at, reminded_at)
      values (${s.workspaceId}, ${made.id}, ${first!}, ${T}::timestamptz, ${now.toISOString()}::timestamptz)`
    pass = remindEventsDue(now)
    /* Until the pass waits on the claim held here. */
    let waits = false
    for (let i = 0; i < 1_000 && !waits; i++) {
      const [w] = await owner<{ n: number }[]>`
        select count(*)::int as n from pg_stat_activity where ${me!.pid}::int = any(pg_blocking_pids(pid))`
      waits = w!.n > 0
      if (!waits) await new Promise((r) => setTimeout(r, 20))
    }
    assert.ok(waits, 'the pass waits on the claim')
    await tx`update event set title = 'Standup, renamed' where id = ${made.id}`
  })
  await pass
  assert.equal((await starts(second!, made.id)).length, 0)
  /* Left where it was, and read again next pass as it is now. */
  assert.equal(
    new Date(
      (await asTableOwner()<{ at: Date }[]>`select remind_at as at from event_next where event_id = ${made.id}`)[0]!.at,
    ).toISOString(),
    '2032-06-08T09:57:00.000Z',
  )
  await remindEventsDue(new Date(now.getTime() + 20_000))
  assert.equal((await starts(second!, made.id)).length, 1)
  assert.equal((await starts(first!, made.id)).length, 0)
})

test('everybody on an event gone from the workspace, it waits for never; one back, it is on the schedule again', async () => {
  const s = await scene()
  const remindAt = async (id: string) =>
    (await asTableOwner()<{ at: string }[]>`select remind_at::text as at from event_next where event_id = ${id}`)[0]?.at
  const T = '2032-07-13T10:07:00.000Z'
  const U = '2032-07-20T10:07:00.000Z'
  const back = await make(s, s.token, timed(T, { participant_ids: [s.ada.actorId] }))
  const again = await make(s, s.token, timed(U, { participant_ids: [s.ada.actorId] }))
  await remindEventsDue(at('2032-07-01T00:00:00Z'))
  /* Ada leaves: at its moment there is nobody to remind, and it waits for never. */
  const leave = async (id: string, when: string) => {
    await asTableOwner()`
      update membership set deleted_at = now()
      where workspace_id = ${s.workspaceId} and actor_id = ${s.ada.actorId} and deleted_at is null`
    await remindEventsDue(minus(when, 10 * 60_000 - 5_000))
    assert.equal((await starts(s.ada.actorId, id)).length, 0)
    assert.equal(await remindAt(id), 'infinity')
  }

  /* Brought back: the same membership, no longer deleted — reminded within the grace. */
  await leave(back.id, T)
  const [gone] = await asTableOwner()<{ id: string }[]>`
    select id from membership where workspace_id = ${s.workspaceId} and actor_id = ${s.ada.actorId}`
  await asTableOwner()`update membership set deleted_at = null where id = ${gone!.id}`
  assert.equal(await queued(back.id), true)
  await remindEventsDue(minus(T, 10 * 60_000 - 25_000))
  assert.equal((await starts(s.ada.actorId, back.id)).length, 1)

  /* Invited again: a membership made anew. */
  await leave(again.id, U)
  await asTableOwner()`
    insert into membership (id, workspace_id, actor_id, role, joined_at)
    values (gen_random_uuid(), ${s.workspaceId}, ${s.ada.actorId}, 'member'::role_kind, now())`
  assert.equal(await queued(again.id), true)
  await remindEventsDue(minus(U, 10 * 60_000 - 25_000))
  assert.equal((await starts(s.ada.actorId, again.id)).length, 1)
})

/* ------------------------------------------------- the review of 8d0b318a */

/** A clock that counts how often it is read: a budget in reads, not in milliseconds. */
function counting() {
  let n = 0
  const clock = () => n++
  return Object.assign(clock, { reads: () => n })
}

test('a workspace with many events of many people due at once leaves another’s reminder its turn in the same pass; one cut off part-way is finished later, nobody twice', async () => {
  const s = await scene()
  const o = await scene()
  const people = [s.ada.actorId]
  for (let i = 0; i < 4; i++) people.push((await addPerson(s.ctx, s.workspaceId, 'member', [s.project])).actorId)
  /* Twelve events of five people each, at one moment — sixty notes. */
  const T = '2033-03-08T10:07:00.000Z'
  const ids = await asTableOwner()<{ id: string }[]>`
    insert into event (id, workspace_id, project_id, author_id, title, all_day, starts_at, ends_at, time_zone,
                       participant_ids, reminder_minutes)
    select gen_random_uuid(), ${s.workspaceId}, ${s.project}, ${s.ctx.actorId}, 'Review ' || g, false,
           ${T}::timestamptz, ${T}::timestamptz + interval '30 minutes', 'UTC', ${people}::uuid[], 10
    from generate_series(1, 12) g
    returning id`
  const flood = ids.map((r) => r.id)
  /* Each event: how many of its notes were written, and its next moment. */
  const state = async () =>
    asTableOwner()<{ id: string; notes: number; people: number; at: string }[]>`
      select n.event_id as id, n.remind_at::text as at,
             (select count(*)::int from notification x where x.object_id = n.event_id and x.kind = 'starts') as notes,
             (select count(distinct x.actor_id)::int from notification x where x.object_id = n.event_id and x.kind = 'starts') as people
      from event_next n where n.event_id = any(${flood}::uuid[])`
  try {
    /* Behind the flood in line: queued after it. */
    const due = await make(o, o.token, timed(T, { participant_ids: [o.ada.actorId] }))
    const now = minus(T, 10 * 60_000 - 5_000)
    /* A share of eight: the first event's five notes and three of the
       second's, then the other workspace's, in the first round. Counted in
       events, the share was eight events — forty notes ahead of it, and the
       budget gone first. */
    await remindEventsDue(now, EVENT_REMIND_GRACE_MS, 1000, 25, 8, counting())
    assert.equal((await starts(o.ada.actorId, due.id)).length, 1)
    const first = (await state()).reduce((n, r) => n + r.notes, 0)
    assert.ok(first > 0 && first < 60, `${first} of the flood's sixty sent in the first pass`)

    /* Passes whose time is gone after a note each: an event is cut off
       part-way through its people, again and again — left where it is,
       never moved past them — and finished by the passes after. */
    let cut = false
    for (let pass = 0; pass < 200; pass++) {
      const rows = await state()
      for (const r of rows) {
        assert.equal(r.notes, r.people, 'nobody reminded twice')
        if (r.notes === people.length) assert.equal(r.at, 'infinity', 'an event with everybody reminded is moved on')
        else {
          assert.notEqual(r.at, 'infinity', 'an event with somebody left to remind is not moved on')
          if (r.notes > 0) cut = true
        }
      }
      if (rows.every((r) => r.at === 'infinity')) break
      await remindEventsDue(now, EVENT_REMIND_GRACE_MS, 1000, 0, 8)
    }
    assert.ok(cut, 'an event was cut off part-way')
    const end = await state()
    assert.equal(end.length, 12)
    for (const r of end) {
      assert.equal(r.at, 'infinity')
      assert.equal(r.notes, people.length)
      assert.equal(r.people, people.length)
    }
    assert.equal((await starts(o.ada.actorId, due.id)).length, 1)
  } finally {
    await asTableOwner()`delete from event where id = any(${flood}::uuid[])`
  }
})

test('a pass whose rows are locked by a request ends rather than reading them round after round', async () => {
  const s = await scene()
  const now = at('2033-09-06T00:00:00Z')
  /* Everything else due by then moved on first, so the round is these alone. */
  await remindEventsDue(now)
  const ids = await asTableOwner()<{ id: string }[]>`
    insert into event (id, workspace_id, project_id, author_id, title, all_day, starts_on, ends_on, time_zone,
                       participant_ids, reminder_minutes)
    select gen_random_uuid(), ${s.workspaceId}, ${s.project}, ${s.ctx.actorId}, 'Offsite ' || g, true,
           '2034-06-01', '2034-06-01', 'UTC', array[${s.ada.actorId}]::uuid[], 0
    from generate_series(1, 5) g
    returning id`
  const held = ids.map((r) => r.id)
  const due = async () =>
    (
      await asTableOwner()<{ n: number }[]>`
      select count(*)::int as n from event_next where event_id = any(${held}::uuid[]) and remind_at <= ${now.toISOString()}::timestamptz`
    )[0]!.n
  try {
    const clock = counting()
    await asTableOwner().begin(async (tx) => {
      /* A request working them out again holds their rows. */
      await tx`select event_id from event_next where event_id = any(${held}::uuid[]) for update`
      /* Two a round, none of them written: the round wrote nothing, and the
         pass ends — it counted them moved, and started the round again
         until its whole budget was gone. */
      await remindEventsDue(now, EVENT_REMIND_GRACE_MS, 1000, 100_000, 2, clock)
    })
    assert.ok(clock.reads() < 20, `the clock was read ${clock.reads()} times`)
    assert.equal(await due(), 5)
    /* Let go, the next pass moves them on. */
    await remindEventsDue(now)
    assert.equal(await due(), 0)
  } finally {
    await asTableOwner()`delete from event where id = any(${held}::uuid[])`
  }
})

test('people brought back in one statement, beside a project archived and back, have every event they are on worked out again', async () => {
  const s = await scene()
  const people = [s.ada.actorId]
  for (let i = 0; i < 5; i++) people.push((await addPerson(s.ctx, s.workspaceId, 'member', [s.project])).actorId)
  const T = '2033-11-08T10:07:00.000Z'
  const ids = await asTableOwner()<{ id: string }[]>`
    insert into event (id, workspace_id, project_id, author_id, title, all_day, starts_at, ends_at, time_zone,
                       participant_ids, reminder_minutes)
    select gen_random_uuid(), ${s.workspaceId}, ${s.project}, ${s.ctx.actorId}, 'Sync ' || g, false,
           ${T}::timestamptz, ${T}::timestamptz + interval '30 minutes', 'UTC',
           array[(${people}::uuid[])[1 + g % 6], (${people}::uuid[])[1 + (g * 5 + 1) % 6]]::uuid[], 10
    from generate_series(1, 60) g
    returning id`
  const evs = ids.map((r) => r.id)
  const waiting = async () =>
    (
      await asTableOwner()<{ n: number }[]>`
      select count(*)::int as n from event_next where event_id = any(${evs}::uuid[]) and remind_at <= now()`
    )[0]!.n
  const never = async () =>
    (
      await asTableOwner()<{ n: number }[]>`
      select count(*)::int as n from event_next where event_id = any(${evs}::uuid[]) and remind_at = 'infinity'`
    )[0]!.n
  const owner = asTableOwner()
  const flip = async () => {
    await owner`update project set archived_at = now() where id = ${s.project}`
    await owner`update project set archived_at = null where id = ${s.project}`
  }
  /* Everybody gone: worked out again, nobody to remind, it waits for never. */
  const leave = async () => {
    await owner`
      update membership set deleted_at = now()
      where workspace_id = ${s.workspaceId} and actor_id = any(${people}::uuid[])`
    await flip()
    await remindEventsDue(at('2033-11-01T00:00:00Z'))
    assert.equal(await never(), 60)
  }
  const back = () => owner`
    update membership set deleted_at = null
    where workspace_id = ${s.workspaceId} and actor_id = any(${people}::uuid[])`
  try {
    await remindEventsDue(at('2033-11-01T00:00:00Z'))
    assert.equal(await waiting(), 0)
    /* All back in one statement, as a workspace restored brings them: every
       event any of them is on, queued once. */
    await leave()
    await back()
    assert.equal(await waiting(), 60)
    /* And again while the project is archived and back beside it, the two
       queueing the same rows: both finish. */
    await leave()
    const flips = (async () => {
      for (let i = 0; i < 10; i++) await flip()
    })()
    await Promise.all([back(), flips])
    assert.equal(await waiting(), 60)
  } finally {
    await asTableOwner()`delete from event where id = any(${evs}::uuid[])`
  }
})

test('working events out again in one workspace never waits on another workspace doing the same', async () => {
  const a = await scene()
  const b = await scene()
  const make = (s: Awaited<ReturnType<typeof scene>>) => asTableOwner()<{ id: string }[]>`
    insert into event (id, workspace_id, project_id, author_id, title, all_day, starts_on, ends_on, time_zone,
                       participant_ids, reminder_minutes)
    select gen_random_uuid(), ${s.workspaceId}, ${s.project}, ${s.ctx.actorId}, 'Review ' || g, true,
           '2034-03-01', '2034-03-01', 'UTC', array[${s.ada.actorId}]::uuid[], 0
    from generate_series(1, 3) g
    returning id`
  const ids = [...(await make(a)), ...(await make(b))].map((r) => r.id)
  try {
    /* Workspace A's project archived, its transaction still open: its
       queueing holds A's lock. B's archive beside it goes through at once. */
    await asTableOwner().begin(async (tx) => {
      await tx`update project set archived_at = now() where id = ${a.project}`
      const other = await asTableOwner()
        .begin(async (tb) => {
          await tb`set local lock_timeout = '2s'`
          await tb`update project set archived_at = now() where id = ${b.project}`
          return 'through'
        })
        .catch((e: Error) => e.message)
      assert.equal(other, 'through')
    })
  } finally {
    await asTableOwner()`update project set archived_at = null where id = any(${[a.project, b.project]}::uuid[])`
    await asTableOwner()`delete from event where id = any(${ids}::uuid[])`
  }
})
