import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, makeOwner, addPerson, makeProject, bearerFor } from './helpers.js'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { bodyHtml, fileNameOf } from '../src/docHtml.js'
import { exporting, openExports, takeExport } from '../src/http/limits.js'
import { markdown } from '../src/prompt.js'

/* A written document downloaded as Markdown or a page. */
after(async () => {
  await closeRealtime()
  await closeDb()
})

const as = (token: string) => (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
async function upload(token: string, path: string, name: string): Promise<string> {
  const form = new FormData()
  form.append('file', new File([png], name, { type: 'image/png' }))
  const r = await app.request(path, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form })
  assert.equal(r.status, 201, `${path} ${await r.clone().text()}`)
  return ((await r.json()) as { id: string }).id
}

const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) })
const p = (...content: unknown[]) => ({ type: 'paragraph', content })

const BODY = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [t('Goals')] },
    p(
      t('Ship '),
      t('this', [{ type: 'bold' }]),
      t(' and read '),
      t('the notes', [{ type: 'link', attrs: { href: 'https://example.com/a(b)' } }]),
    ),
    {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [p(t('one'))] },
        { type: 'listItem', content: [p(t('two'))] },
      ],
    },
    { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('const a = 1 < 2')] },
    { type: 'callout', attrs: { emoji: '💡', tone: 'blue' }, content: [p(t('Mind the step'))] },
    {
      type: 'details',
      content: [
        { type: 'detailsSummary', content: [t('More')] },
        { type: 'detailsContent', content: [p(t('Folded words'))] },
      ],
    },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableHeader', content: [p(t('Who'))] },
            { type: 'tableHeader', content: [p(t('What'))] },
          ],
        },
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [p(t('Sam'))] },
            { type: 'tableCell', content: [p(t('Design'))] },
          ],
        },
      ],
    },
  ],
}

test('a written document downloads as Markdown and as a page, named after it', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const project = await makeProject(ctx, workspaceId, 'Exports')
  const me = as(token)
  const made = await me('POST', `/api/projects/${project}/files`, { name: 'Q3: plan / "draft"', body: BODY })
  assert.equal(made.status, 201)
  const { id } = (await made.json()) as { id: string }

  const md = await me('GET', `/api/files/${id}/export?format=md`)
  assert.equal(md.status, 200)
  assert.equal(md.headers.get('content-type'), 'text/markdown; charset=utf-8')
  assert.equal(md.headers.get('content-disposition'), `attachment; filename="Q3 plan draft.md"; filename*=UTF-8''Q3%20plan%20draft.md`)
  assert.equal(md.headers.get('x-content-type-options'), 'nosniff')
  const said = await md.text()
  assert.ok(said.startsWith('# Q3: plan / "draft"\n\n## Goals\n'), said)
  assert.match(said, /Ship \*\*this\*\* and read \[the notes\]\(https:\/\/example\.com\/a%28b%29\)/)
  assert.match(said, /- one\n- two/)
  assert.match(said, /```ts\nconst a = 1 < 2\n```/)
  assert.match(said, /> 💡 Mind the step|> \[!TIP\]/)
  assert.match(said, /<details>\n<summary>More<\/summary>\n\nFolded words\n\n<\/details>/)
  assert.match(said, /\| Who \| What \|\n\| --- \| --- \|\n\| Sam \| Design \|/)

  const html = await me('GET', `/api/files/${id}/export?format=html`)
  assert.equal(html.status, 200)
  assert.equal(html.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.equal(
    html.headers.get('content-disposition'),
    `attachment; filename="Q3 plan draft.html"; filename*=UTF-8''Q3%20plan%20draft.html`,
  )
  assert.match(html.headers.get('content-security-policy') ?? '', /default-src 'none'/)
  const page = await html.text()
  assert.match(page, /^<!doctype html>/)
  assert.match(page, /<title>Q3: plan \/ &quot;draft&quot;<\/title>/)
  assert.match(page, /<h2>Goals<\/h2>/)
  assert.match(page, /<strong>this<\/strong>/)
  assert.match(page, /<a href="https:\/\/example\.com\/a\(b\)">the notes<\/a>/)
  assert.match(page, /<ul><li><p>one<\/p><\/li><li><p>two<\/p><\/li><\/ul>/)
  assert.match(page, /<pre><code class="language-ts">const a = 1 &lt; 2<\/code><\/pre>/)
  assert.match(page, /<div class="callout" data-tone="blue"><span class="callout-emoji">💡<\/span>/)
  assert.match(page, /<details open><summary>More<\/summary><div class="toggle-inside"><p>Folded words<\/p><\/div><\/details>/)
  assert.match(page, /<th><p>Who<\/p><\/th>/)
  assert.match(page, /<p class="facts">[^<]+ · version 1<\/p>/)

  /* Neither format, or none: said. */
  const odd = await me('GET', `/api/files/${id}/export?format=docx`)
  assert.equal(odd.status, 400)
  assert.equal((await me('GET', `/api/files/${id}/export`)).status, 400)
})

test('what a body says comes out of the page as words, never as markup', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const project = await makeProject(ctx, workspaceId, 'Hostile')
  const me = as(token)
  const evil = {
    type: 'doc',
    content: [
      p(t('<script>alert(1)</script>')),
      p(t('click', [{ type: 'link', attrs: { href: 'javascript:alert(2)' } }])),
      p(t('quoted', [{ type: 'link', attrs: { href: 'https://example.com/"><script>alert(3)</script>' } }])),
      { type: 'callout', attrs: { emoji: '<img src=x onerror=alert(4)>', tone: '"><script>' }, content: [p(t('x'))] },
      { type: 'codeBlock', attrs: { language: '"><script>alert(5)</script>' }, content: [t('</code><script>alert(6)</script>')] },
      {
        type: 'attachment',
        attrs: { fileId: '00000000-0000-0000-0000-000000000000', name: '"><img src=x onerror=alert(7)>', kind: 'image' },
      },
      { type: 'mention', attrs: { label: '<b>Sam</b>' } },
    ],
  }
  const { id } = (await (
    await me('POST', `/api/projects/${project}/files`, { name: '</title><script>alert(8)</script>', body: evil })
  ).json()) as {
    id: string
  }
  const html = await me('GET', `/api/files/${id}/export?format=html`)
  assert.equal(html.status, 200)
  const page = await html.text()
  assert.doesNotMatch(page, /<script/i)
  assert.doesNotMatch(page, /<img/i)
  assert.doesNotMatch(page, /javascript:/i)
  assert.doesNotMatch(page, /<b>/)
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  /* A link that runs something is its words alone. */
  assert.match(page, /<p>click<\/p>/)
  assert.match(page, /<title>&lt;\/title&gt;&lt;script&gt;alert\(8\)&lt;\/script&gt;<\/title>/)

  /* And the same of the converter on its own, past anything the server takes in. */
  const raw = bodyHtml(
    {
      type: 'doc',
      content: [
        { type: 'weird', text: '<svg onload=x>' },
        { type: 'heading', attrs: { level: '"><x' }, content: [t('H')] },
      ],
    },
    () => null,
  )
  assert.equal(raw, '&lt;svg onload=x&gt;<h2>H</h2>')
})

test('a picture goes in as its address in CrewMind, and into the page as its bytes', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const project = await makeProject(ctx, workspaceId, 'Pictures')
  const me = as(token)
  const { id } = (await (
    await me('POST', `/api/projects/${project}/files`, { name: 'With a picture', body: { type: 'doc', content: [] } })
  ).json()) as {
    id: string
  }
  const pic = await upload(token, `/api/projects/${project}/uploads?into=${id}`, 'shot.png')
  const body = { type: 'doc', content: [p(t('Look:')), { type: 'attachment', attrs: { fileId: pic, name: 'shot.png', kind: 'image' } }] }
  assert.equal((await me('PATCH', `/api/files/${id}`, { body })).status, 200)
  const { file } = (await (await me('GET', `/api/files/${pic}`)).json()) as { file: { number: number } }

  const md = await (await me('GET', `/api/files/${id}/export?format=md`)).text()
  /* A link, not an image: the address is a page, and no signed link that dies in an hour. */
  assert.match(md, new RegExp(`\\n\\[shot\\.png\\]\\(http[^)]*/files/${file.number}\\)`))
  assert.doesNotMatch(md, /token=|blob\//)

  const page = await (await me('GET', `/api/files/${id}/export?format=html`)).text()
  assert.match(page, /<img src="data:image\/png;base64,iVBORw0KGgo[^"]*" alt="shot\.png">/)
  assert.match(page, new RegExp(`<figcaption><a href="http[^"]*/files/${file.number}">shot\\.png</a></figcaption>`))
  assert.doesNotMatch(page, /token=|blob\//)
})

test('only a written document downloads, and only for whoever may read it', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const project = await makeProject(ctx, workspaceId, 'Rights')
  const me = as(token)
  const make = async (b: unknown) => ((await (await me('POST', `/api/projects/${project}/files`, b)).json()) as { id: string }).id
  const folder = await make({ name: 'Brand', is_folder: true })
  const link = await make({ name: 'Site', url: 'https://example.com' })
  const up = await upload(token, `/api/projects/${project}/uploads`, 'logo.png')
  for (const [what, fid] of [
    ['folder', folder],
    ['link', link],
    ['upload', up],
  ] as const) {
    const r = await me('GET', `/api/files/${fid}/export?format=md`)
    assert.equal(r.status, 409, what)
    assert.equal(((await r.json()) as { error: { code: string } }).error.code, 'not_document', what)
  }

  /* A draft is its author's: somebody else on the project is told nothing is there. */
  const draft = await make({ name: 'Mine alone', body: { type: 'doc', content: [] }, audience: 'author' })
  const sam = await addPerson(ctx, workspaceId, 'member', [project])
  const theirs = as(await bearerFor(sam.actorId, workspaceId))
  assert.equal((await theirs('GET', `/api/files/${draft}/export?format=md`)).status, 404)
  const shared = await make({ name: 'Ours', body: { type: 'doc', content: [p(t('hello'))] } })
  const theirPage = await theirs('GET', `/api/files/${shared}/export?format=html`)
  assert.equal(theirPage.status, 200)
  /* Taken, so its place is given back for the tests after. */
  await theirPage.text()

  /* Not on the project: not there. */
  const away = await addPerson(ctx, workspaceId, 'member', [])
  assert.equal((await as(await bearerFor(away.actorId, workspaceId))('GET', `/api/files/${shared}/export?format=md`)).status, 404)

  /* Another workspace's, and one that never was. */
  const other = await makeOwner()
  assert.equal((await as(other.token)('GET', `/api/files/${shared}/export?format=md`)).status, 404)
  assert.equal((await me('GET', '/api/files/00000000-0000-0000-0000-000000000000/export?format=md')).status, 404)
  assert.equal((await me('GET', '/api/files/not-an-id/export?format=md')).status, 404)

  /* Deleted: gone. */
  assert.equal((await me('DELETE', `/api/files/${shared}`)).status < 300, true)
  assert.equal((await me('GET', `/api/files/${shared}/export?format=md`)).status, 404)

  /* Through a token, as reading it is. */
  const tok = (await (await me('POST', '/api/tokens', { name: 'Agent' })).json()) as { token: string }
  const kept = await make({ name: 'For the agent', body: { type: 'doc', content: [p(t('words'))] } })
  const viaToken = await as(tok.token)('GET', `/api/files/${kept}/export?format=md`)
  assert.equal(viaToken.status, 200)
  assert.match(await viaToken.text(), /^# For the agent\n\nwords\n$/)
})

test('a file name keeps what a file system takes', () => {
  assert.equal(fileNameOf('Q3: plan / "draft"', 'Untitled'), 'Q3 plan draft')
  assert.equal(fileNameOf('...hidden', 'Untitled'), 'hidden')
  assert.equal(fileNameOf('  \u0000 ', 'Untitled'), 'Untitled')
  assert.equal(fileNameOf('Сводка за неделю', 'Untitled'), 'Сводка за неделю')
  assert.equal(fileNameOf('x'.repeat(300), 'Untitled').length, 120)
})

/* The review of: a page holds its pictures in memory while it is made and sent. */
const html = async (me: ReturnType<typeof as>, id: string) => me('GET', `/api/files/${id}/export?format=html`)
async function docWith(token: string, project: string, name: string, pictures: { name: string; bytes: Buffer; type: string }[]) {
  const me = as(token)
  const { id } = (await (await me('POST', `/api/projects/${project}/files`, { name, body: { type: 'doc', content: [] } })).json()) as {
    id: string
  }
  const attachments = []
  for (const pic of pictures) {
    const form = new FormData()
    form.append('file', new File([new Uint8Array(pic.bytes)], pic.name, { type: pic.type }))
    const r = await app.request(`/api/projects/${project}/uploads?into=${id}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: form,
    })
    assert.equal(r.status, 201, await r.clone().text())
    const fid = ((await r.json()) as { id: string }).id
    attachments.push({ type: 'attachment', attrs: { fileId: fid, name: pic.name, kind: 'image' } })
  }
  assert.equal((await me('PATCH', `/api/files/${id}`, { body: { type: 'doc', content: [p(t('Look:')), ...attachments] } })).status, 200)
  return id
}
const embedded = (page: string) => [...page.matchAll(/<img src="data:image\/png;base64,/g)].length

test('one page at a time for a person and a few for everybody, refused with a wait', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const project = await makeProject(ctx, workspaceId, 'Held')
  const me = as(token)
  const id = await docWith(token, project, 'Held page', [{ name: 'a.png', bytes: png, type: 'image/png' }])
  const was = { ...exporting }
  try {
    /* This person has a page on its way: the next is refused, and says when to ask again. */
    const mine = takeExport(ctx.actorId)
    assert.ok(mine)
    const refused = await html(me, id)
    assert.equal(refused.status, 429)
    assert.ok(Number(refused.headers.get('retry-after')) > 0)
    const said = (await refused.json()) as { error: { code: string; message: string } }
    assert.equal(said.error.code, 'rate_limited')
    assert.match(said.error.message, /Try again/)
    /* Markdown holds no picture, and is not held back. */
    assert.equal((await me('GET', `/api/files/${id}/export?format=md`)).status, 200)
    mine()
    mine()
    assert.equal(openExports(), 0, 'given back once, however often it is called')

    /* Taken, the place is given back. */
    const ok = await html(me, id)
    assert.equal(ok.status, 200)
    assert.equal(openExports(), 1, 'held while the page is on its way')
    assert.equal(embedded(await ok.text()), 1)
    assert.equal(openExports(), 0)

    /* Dropped by the reader, given back too. */
    const dropped = await html(me, id)
    assert.equal(dropped.status, 200)
    assert.equal((await html(me, id)).status, 429)
    await dropped.body!.cancel()
    assert.equal(openExports(), 0)

    /* The server's own count, shortened: full with others' pages, this person is refused as well. */
    exporting.most = 2
    const a = takeExport('somebody')
    const b = takeExport('somebody else')
    assert.ok(a && b)
    assert.equal(takeExport('a third'), null)
    assert.equal((await html(me, id)).status, 429)
    a()
    const room = await html(me, id)
    assert.equal(room.status, 200)
    await room.text()
    b()

    /* Never taken: dropped after `holdMs`, and the place given back. */
    exporting.holdMs = 1
    const untaken = await html(me, id)
    assert.equal(untaken.status, 200)
    for (let i = 0; i < 500 && openExports() > 0; i++) await new Promise((done) => setTimeout(done, 10))
    assert.equal(openExports(), 0)
    exporting.holdMs = was.holdMs
    const later = await html(me, id)
    assert.equal(later.status, 200)
    await later.text()
  } finally {
    Object.assign(exporting, was)
  }
})

test('a page carries pictures till it holds enough, counting every byte read, a picture or not', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const project = await makeProject(ctx, workspaceId, 'Capped')
  const me = as(token)
  const was = { ...exporting }
  try {
    assert.equal(exporting.pictures, 10 * 1024 * 1024)
    /* Room for one: the first the body names is in the page, the second its link alone. */
    exporting.pictures = png.length
    const two = await docWith(token, project, 'Two pictures', [
      { name: 'one.png', bytes: png, type: 'image/png' },
      { name: 'two.png', bytes: png, type: 'image/png' },
    ])
    const page = await (await html(me, two)).text()
    assert.equal(embedded(page), 1)
    assert.match(page, /<img src="data:image\/png;base64,[^"]+" alt="one\.png">/)
    assert.match(page, /<p><a href="http[^"]*\/files\/\d+">two\.png<\/a><\/p>/)

    /* A file sent as a picture that is not one is read, and what was read counts. */
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><!--${'x'.repeat(200)}--></svg>`)
    exporting.pictures = svg.length + png.length - 1
    const mixed = await docWith(token, project, 'Not a picture first', [
      { name: 'drawing.svg', bytes: svg, type: 'image/svg+xml' },
      { name: 'after.png', bytes: png, type: 'image/png' },
    ])
    const second = await (await html(me, mixed)).text()
    assert.doesNotMatch(second, /<img/)
    assert.doesNotMatch(second, /svg\+xml/)
    /* With room for both, the picture is in. */
    exporting.pictures = svg.length + png.length
    assert.equal(embedded(await (await html(me, mixed)).text()), 1)
  } finally {
    Object.assign(exporting, was)
  }
})

test('a heading of any level downloads, and a link that runs is its words alone in the Markdown', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const project = await makeProject(ctx, workspaceId, 'Odd bodies')
  const me = as(token)
  const body = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: -5 }, content: [t('Low')] },
      { type: 'heading', attrs: { level: 40 }, content: [t('High')] },
      p(
        t('run', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]),
        t(' '),
        t('spaced', [{ type: 'link', attrs: { href: '  JavaScript:alert(2)' } }]),
        t(' '),
        t('data', [{ type: 'link', attrs: { href: 'data:text/html,<script>alert(3)</script>' } }]),
        t(' '),
        t('web', [{ type: 'link', attrs: { href: 'https://example.com/x' } }]),
        t(' '),
        t('mail', [{ type: 'link', attrs: { href: 'mailto:sam@example.com' } }]),
      ),
    ],
  }
  const made = await me('POST', `/api/projects/${project}/files`, { name: 'Odd', body })
  assert.equal(made.status, 201, await made.clone().text())
  const { id } = (await made.json()) as { id: string }
  const md = await me('GET', `/api/files/${id}/export?format=md`)
  assert.equal(md.status, 200)
  const said = await md.text()
  assert.match(
    said,
    /^# Odd\n\n## Low\n\n###### High\n\nrun spaced data \[web\]\(https:\/\/example\.com\/x\) \[mail\]\(mailto:sam@example\.com\)\n$/,
  )
  assert.doesNotMatch(said, /javascript:|data:/i)
  assert.equal((await me('GET', `/api/files/${id}/export?format=html`)).status, 200)

  /* What an agent reads keeps the address as written: text, never a link in the app. */
  assert.match(
    markdown(body, () => null, []),
    /\[run\]\(javascript:alert%281%29\)/,
  )
  /* And the converter on its own never asks for fewer than one hash. */
  assert.equal(
    markdown({ type: 'doc', content: [{ type: 'heading', attrs: { level: -5 }, content: [t('x')] }] }, () => null, []),
    '### x',
  )
})

test('a document is downloaded only from a session of its own workspace', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const project = await makeProject(ctx, workspaceId, 'Bounded')
  const me = as(token)
  const { id } = (await (
    await me('POST', `/api/projects/${project}/files`, { name: 'Ours alone', body: { type: 'doc', content: [p(t('here'))] } })
  ).json()) as { id: string }
  assert.equal((await me('GET', `/api/files/${id}/export?format=md`)).status, 200)
  /* The same person, in a second workspace of theirs: the first one's document is not there. */
  const made = await app.request('/api/workspaces', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-api-version': '1' },
    body: JSON.stringify({ name: `Second ${Date.now()}` }),
  })
  assert.equal(made.status, 201, await made.clone().text())
  const second = as(((await made.json()) as { access_token: string }).access_token)
  for (const format of ['md', 'html']) assert.equal((await second('GET', `/api/files/${id}/export?format=${format}`)).status, 404, format)
})
