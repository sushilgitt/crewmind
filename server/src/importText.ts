/**
 * Jira's and Asana's rich text, as Markdown.
 *
 * Each is written out as Markdown and read by the one parser of outside
 * text (`mcp/markdown.ts`), rather than turned into the editor's document
 * here: one reader decides what a link may point at and what a file is, not
 * three. Both walks are a single pass with a budget — this is somebody
 * else's text, and nothing in it may cost more than its length.
 */

/* `encodeURIComponent` leaves brackets as they are, and a `)` ends a Markdown link. */
const escapeHref = (href: string) => href.replace(/[()\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
const safe = (href: unknown): href is string => typeof href === 'string' && href.length <= 2000 && /^(https?:|mailto:)/i.test(href)

type Adf = {
  type?: unknown
  text?: unknown
  attrs?: Record<string, unknown>
  marks?: { type?: unknown; attrs?: Record<string, unknown> }[]
  content?: unknown
}

/**
 * Atlassian's document JSON — Jira's descriptions and comments — as
 * Markdown. What it carries that has no place here (a panel's colour, a
 * layout's columns) gives up its words and keeps them; pictures are left
 * out, since an issue's attachments come as files of their own.
 */
export function adfToMarkdown(doc: unknown): string {
  let budget = 100_000
  const kids = (n: Adf): Adf[] => (Array.isArray(n.content) ? (n.content as Adf[]) : [])

  const inline = (nodes: Adf[], depth: number): string => {
    let out = ''
    for (const n of nodes) {
      if (--budget < 0 || depth > 40 || !n || typeof n !== 'object') break
      switch (n.type) {
        case 'text': {
          let t = typeof n.text === 'string' ? n.text.replace(/\n/g, ' ') : ''
          if (!t) break
          let href: string | null = null
          for (const m of Array.isArray(n.marks) ? n.marks.slice(0, 10) : []) {
            if (m?.type === 'code') t = `\`${t.replace(/`/g, '')}\``
            else if (m?.type === 'strong') t = `**${t}**`
            else if (m?.type === 'em') t = `*${t}*`
            else if (m?.type === 'strike') t = `~~${t}~~`
            else if (m?.type === 'link' && safe(m.attrs?.href)) href = m.attrs!.href as string
          }
          out += href ? `[${t.replace(/[[\]]/g, '')}](${escapeHref(href)})` : t
          break
        }
        case 'hardBreak':
          out += '\n'
          break
        case 'mention':
        case 'emoji':
        case 'status': {
          const t = n.attrs?.text ?? n.attrs?.shortName
          if (typeof t === 'string') out += t.slice(0, 200)
          break
        }
        case 'inlineCard': {
          const url = n.attrs?.url
          if (safe(url)) out += url
          break
        }
        case 'date': {
          const ms = Number(n.attrs?.timestamp)
          if (Number.isFinite(ms)) out += new Date(ms).toISOString().slice(0, 10)
          break
        }
        default:
          out += inline(kids(n), depth + 1)
      }
    }
    return out
  }

  /* Written out no longer than the body that keeps it: past the cut, nothing more is built. */
  let size = 0
  const blocks = (nodes: Adf[], depth: number): string[] => {
    const out: string[] = []
    for (const n of nodes) {
      if (--budget < 0 || depth > 40 || size > 400_000 || !n || typeof n !== 'object') break
      switch (n.type) {
        case 'paragraph': {
          const t = inline(kids(n), depth + 1)
          size += t.length
          if (t.trim()) out.push(t)
          break
        }
        case 'heading': {
          const level = Math.min(Math.max(Number(n.attrs?.level) || 1, 1), 6)
          out.push(`${'#'.repeat(level)} ${inline(kids(n), depth + 1)}`)
          break
        }
        case 'bulletList':
        case 'orderedList':
        case 'taskList':
        case 'decisionList': {
          let at = 0
          const lines: string[] = []
          for (const item of kids(n)) {
            at += 1
            const mark = n.type === 'orderedList' ? `${at}.` : '-'
            const inner =
              item?.type === 'taskItem' || item?.type === 'decisionItem' ? [inline(kids(item), depth + 2)] : blocks(kids(item), depth + 2)
            const [first = '', ...rest] = inner.join('\n').split('\n')
            lines.push(`${mark} ${first}`, ...rest.map((l) => `  ${l}`))
          }
          if (lines.length) out.push(lines.join('\n'))
          break
        }
        case 'codeBlock': {
          const t = kids(n)
            .map((c) => (typeof c?.text === 'string' ? c.text : ''))
            .join('')
            .replace(/```/g, "'''")
          out.push(`\`\`\`\n${t}\n\`\`\``)
          break
        }
        case 'blockquote':
          out.push(
            blocks(kids(n), depth + 1)
              .join('\n\n')
              .split('\n')
              .map((l) => `> ${l}`)
              .join('\n'),
          )
          break
        case 'rule':
          out.push('---')
          break
        case 'table': {
          /* Fifty columns and a thousand rows: a row is padded to the
             widest, and one wide row must not widen ten thousand. */
          const rows = kids(n)
            .slice(0, 1000)
            .map((row) =>
              kids(row)
                .slice(0, 50)
                .map((cell) => {
                  budget -= 1
                  return blocks(kids(cell), depth + 3)
                    .join(' ')
                    .replace(/\n/g, ' ')
                    .replace(/\|/g, '/')
                }),
            )
          if (!rows.length) break
          const width = rows.reduce((w, r) => Math.max(w, r.length), 1)
          const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`
          out.push([line(rows[0]!), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n'))
          size += out[out.length - 1]!.length
          break
        }
        case 'mediaSingle':
        case 'mediaGroup':
        case 'media':
          break
        case 'blockCard':
        case 'embedCard': {
          const url = n.attrs?.url
          if (safe(url)) out.push(url)
          break
        }
        default:
          out.push(...blocks(kids(n), depth + 1))
      }
    }
    return out
  }

  if (!doc || typeof doc !== 'object') return typeof doc === 'string' ? doc : ''
  return blocks(kids(doc as Adf), 0).join('\n\n')
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    }
    return ENTITY[e.toLowerCase()] ?? all
  })

/**
 * Asana's rich notes as Markdown. Asana writes a small set of tags
 * — and these are read; any other tag is
 * dropped and its words kept. No tag is ever taken as HTML.
 */
export function asanaHtmlToMarkdown(html: string): string {
  const text = html.slice(0, 400_000)
  const out: string[] = []
  const lists: ('ul' | 'ol')[] = []
  const counts: number[] = []
  let line = ''
  let pre = false
  let link: string | null = null
  let quote = false

  const end = () => {
    if (line.trim()) out.push(quote ? `> ${line}` : line)
    line = ''
  }
  const words = (s: string) => {
    const t = decode(s)
    if (pre) {
      line += t
      return
    }
    const parts = t.split('\n')
    parts.forEach((p, i) => {
      if (i > 0) end()
      line += p
    })
  }

  let i = 0
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    if (lt === -1) {
      words(text.slice(i))
      break
    }
    if (lt > i) words(text.slice(i, lt))
    const gt = text.indexOf('>', lt)
    if (gt === -1) {
      words(text.slice(lt))
      break
    }
    const tag = text.slice(lt + 1, gt)
    i = gt + 1
    const closing = tag.startsWith('/')
    const name = (closing ? tag.slice(1) : tag).split(/[\s/]/, 1)[0]!.toLowerCase()
    switch (name) {
      case 'strong':
      case 'b':
        line += '**'
        break
      case 'em':
      case 'i':
        line += '*'
        break
      case 's':
      case 'strike':
        line += '~~'
        break
      case 'code':
        if (!pre) line += '`'
        break
      case 'a':
        if (closing) {
          if (link) line += `](${escapeHref(link)})`
          link = null
        } else {
          const href = /href="([^"]{0,2000})"/.exec(tag)?.[1]
          const h = href ? decode(href) : null
          link = safe(h) ? h : null
          if (link) line += '['
        }
        break
      case 'h1':
      case 'h2':
        end()
        if (!closing) line = name === 'h1' ? '# ' : '## '
        break
      case 'ul':
      case 'ol':
        end()
        if (closing) {
          lists.pop()
          counts.pop()
        } else if (lists.length < 10) {
          lists.push(name)
          counts.push(0)
        }
        break
      case 'li':
        end()
        if (!closing && lists.length) {
          const at = lists.length - 1
          counts[at] = (counts[at] ?? 0) + 1
          line = `${'  '.repeat(at)}${lists[at] === 'ol' ? `${counts[at]}.` : '-'} `
        }
        break
      case 'pre':
        end()
        pre = !closing
        out.push('```')
        break
      case 'blockquote':
        end()
        quote = !closing
        break
      case 'hr':
        end()
        out.push('---')
        break
      default:
        break
    }
  }
  end()
  /* Lines of a list or a block of code stay together; anything else is a
     paragraph of its own. */
  const joined: string[] = []
  let inCode = false
  let wasList = false
  for (const l of out) {
    const list = !inCode && /^\s*(-|\d+\.) /.test(l)
    if (joined.length && (inCode || (list && wasList))) joined[joined.length - 1] += `\n${l}`
    else joined.push(l)
    if (l === '```') inCode = !inCode
    wasList = list
  }
  return joined.join('\n\n')
}

/** A picture in Plane's words, by the asset it names — the caller fetches it, or names it. */
export const ASSET = (n: number) => `\u0000asset:${n}\u0000`

/**
 * Plane's rich text — a work item's `description_html`, a comment's
 * `comment_html` — as Markdown.
 *
 * Read are exactly the tags Plane's editor writes: paragraphs, headings,
 * lists and task lists, quotes, code, tables, links, pictures and mentions.
 * Any other tag gives up its words. Links keep only web and mail
 * addresses. A picture is never drawn from where it points: one Plane keeps
 * (`<image-component src="<asset id>">`) is said as `ASSET(n)`, its id in
 * `assets`, for the caller to bring as a file of the project or to name;
 * any other is a link to it. A mention is the person's name, by `mention`.
 * One pass, bounded by its length.
 */
export function planeHtmlToMarkdown(
  html: string,
  mention: (id: string) => string | null = () => null,
): { markdown: string; assets: string[] } {
  /* NUL is the asset marker's: from Plane's words it is nothing. */
  const text = html.slice(0, 400_000).replace(/\u0000/g, '')
  const assets: string[] = []
  const out: string[] = []
  type List = { kind: 'ul' | 'ol' | 'task'; n: number }
  const lists: List[] = []
  let line = ''
  /* What a line starts with that is not its words: a list's mark, a heading's. */
  let lead = ''
  let pre = false
  let link: string | null = null
  let quote = 0
  let table: string[][] | null = null
  let cell: string | null = null
  let budget = 200_000

  const indent = () => '  '.repeat(lists.length)
  const end = () => {
    if (line.trim()) out.push(`${'> '.repeat(quote)}${lead}${line.trim()}`)
    line = ''
    /* A list item's next paragraph is its continuation, under its mark. */
    lead = lists.length ? indent() : ''
  }
  const put = (s: string) => {
    if (cell !== null) cell += s
    else line += s
  }
  const words = (s: string) => {
    const t = decode(s)
    if (pre) {
      line += t.replace(/```/g, "'''")
      return
    }
    put(t.replace(/\s*\n\s*/g, ' '))
  }
  const attr = (tag: string, name: string) => {
    const m = new RegExp(`\\s${name}="([^"]{0,2000})"`, 'i').exec(tag)
    return m ? decode(m[1]!) : null
  }

  let i = 0
  while (i < text.length && --budget > 0) {
    const lt = text.indexOf('<', i)
    if (lt === -1) {
      words(text.slice(i))
      break
    }
    if (lt > i) words(text.slice(i, lt))
    const gt = text.indexOf('>', lt)
    if (gt === -1) {
      words(text.slice(lt))
      break
    }
    const tag = text.slice(lt + 1, gt)
    i = gt + 1
    const closing = tag.startsWith('/')
    const name = (closing ? tag.slice(1) : tag).split(/[\s/]/, 1)[0]!.toLowerCase()
    /* In code, every tag but its end is nothing. */
    if (pre && !(name === 'pre' && closing)) continue
    switch (name) {
      case 'strong':
      case 'b':
        put('**')
        break
      case 'em':
      case 'i':
        put('*')
        break
      case 's':
      case 'strike':
      case 'del':
        put('~~')
        break
      case 'code':
        put('`')
        break
      case 'br':
        if (cell !== null) cell += ' '
        else end()
        break
      case 'a':
        if (closing) {
          if (link) put(`](${escapeHref(link)})`)
          link = null
        } else {
          const h = attr(tag, 'href')
          link = safe(h) ? h : null
          if (link) put('[')
        }
        break
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        if (cell !== null) break
        end()
        if (!closing) lead = `${'#'.repeat(Number(name[1]))} `
        break
      case 'p':
      case 'div':
        if (cell !== null) {
          if (closing && cell.trim()) cell += ' '
          break
        }
        /* The first paragraph of a list item is on its mark's line. */
        if (!closing && !line.trim()) break
        end()
        break
      case 'ul':
      case 'ol':
        if (cell !== null) break
        end()
        if (closing) {
          lists.pop()
          /* A list ended is not the next list's start. */
          if (!lists.length) out.push('')
        } else if (lists.length < 10) lists.push({ kind: /data-type="taskList"/i.test(tag) ? 'task' : name, n: 0 })
        lead = lists.length ? indent() : ''
        break
      case 'li': {
        if (cell !== null) break
        end()
        const l = lists.at(-1)
        if (!closing && l) {
          l.n += 1
          const mark = l.kind === 'ol' ? `${l.n}.` : '-'
          /* There are no checkboxes here: what was ticked says so. */
          const done = l.kind === 'task' && /data-checked="true"/i.test(tag) ? '✓ ' : ''
          lead = `${'  '.repeat(lists.length - 1)}${mark} ${done}`
        }
        break
      }
      case 'blockquote':
        if (cell !== null) break
        end()
        quote = closing ? Math.max(0, quote - 1) : Math.min(quote + 1, 5)
        lead = ''
        break
      case 'pre':
        if (cell !== null) break
        if (closing) {
          if (line) out.push(line)
          line = ''
          out.push('```')
          pre = false
        } else {
          end()
          const lang = /language-([a-z0-9+#-]{1,20})/i.exec(text.slice(gt + 1, gt + 200))?.[1] ?? ''
          out.push(`\`\`\`${lang}`)
          pre = true
        }
        break
      case 'hr':
        if (cell !== null) break
        end()
        out.push('---')
        break
      case 'table':
        if (closing) {
          const rows = (table ?? []).filter((r) => r.length).slice(0, 1000)
          table = null
          cell = null
          if (rows.length) {
            const width = Math.min(
              rows.reduce((w, r) => Math.max(w, r.length), 1),
              50,
            )
            const row = (r: string[]) =>
              `| ${Array.from({ length: width }, (_, k) => (r[k] ?? '').replace(/\|/g, '/').trim()).join(' | ')} |`
            out.push([row(rows[0]!), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(row)].join('\n'))
          }
        } else if (!table) {
          end()
          table = []
        }
        break
      case 'tr':
        if (table && !closing && table.length < 1000) table.push([])
        break
      case 'td':
      case 'th':
        if (!table) break
        if (closing) {
          const r = table.at(-1)
          if (r && cell !== null && r.length < 50) r.push(cell)
          cell = null
        } else cell = ''
        break
      case 'image-component':
      case 'img': {
        if (closing) break
        const src = attr(tag, 'src')
        if (src && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(src)) {
          if (cell !== null || assets.length >= 20) break
          end()
          assets.push(src.toLowerCase())
          out.push(ASSET(assets.length - 1))
        } else if (safe(src) && /^https?:/i.test(src)) {
          const alt = (attr(tag, 'alt') ?? '').replace(/[[\]]/g, '').slice(0, 200)
          put(`[${alt || 'Picture'}](${escapeHref(src)})`)
        }
        break
      }
      case 'mention-component': {
        if (closing) break
        const who = attr(tag, 'entity_identifier')
        if (attr(tag, 'entity_name') === 'user_mention' && who) {
          const n = mention(who.toLowerCase())
          put(n ? `@${n.replace(/[[\]*_`]/g, '')}` : '@someone')
        }
        break
      }
      default:
        break
    }
  }
  if (pre) {
    if (line) out.push(line)
    line = ''
    out.push('```')
    pre = false
  }
  end()
  /* A list's lines and a block of code stay together; anything else is a
     paragraph of its own. */
  const joined: string[] = []
  let inCode = false
  let wasList = false
  for (const l of out) {
    if (l === '' && !inCode) {
      wasList = false
      continue
    }
    const list: boolean = !inCode && /^(> )*\s*(-|\d+\.) /.test(l)
    const under: boolean = !inCode && wasList && /^\s+\S/.test(l)
    if (joined.length && (inCode || (list && wasList) || under)) joined[joined.length - 1] += `\n${l}`
    else joined.push(l)
    if (l.startsWith('```')) inCode = !inCode
    wasList = list || under
  }
  return { markdown: joined.join('\n\n'), assets }
}
