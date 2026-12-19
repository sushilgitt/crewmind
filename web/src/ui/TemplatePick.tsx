import { useEffect, useRef, useState } from 'react'
import { MAKE } from '../data/words.js'
import { NEW as W } from '../words/new.js'
import { DOC_TEMPLATE } from '../words/docTemplates.js'
import { deleteTemplate, readTemplates, renameTemplate, type TaskTemplate } from '../data/taskTemplates.js'
import { Icon } from './glyphs.jsx'
import { Glass } from './Glass.jsx'
import { Fluid, Hairline, Over, inWindow, notALogin } from './kit.jsx'

/**
 * The new-task window's "New task ▾": the blank window, or one of the
 * project's templates.
 *
 * Managed where it is picked: each template's ⋯ opens its own two rows,
 * Rename and Delete, in the same menu. No settings screen.
 *
 * The menu is drawn with what was kept for the project (`useTemplates`),
 * read again on a pointer over the face, so it opens whole.
 */
export function TemplatePick({
  projectId,
  templates,
  value,
  onPick,
}: {
  projectId: string
  templates: TaskTemplate[]
  value: TaskTemplate | null
  onPick: (t: TaskTemplate | null) => void
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  /* The template whose ⋯ was pressed, and whether its name is being typed. */
  const [acting, setActing] = useState<TaskTemplate | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState('')
  const face = useRef<HTMLButtonElement>(null)
  /* A name is saved on Enter or on leaving the field — once, whichever
     comes first — and not at all after Escape. */
  const named = useRef(false)

  const close = () => {
    setAt(null)
    setActing(null)
    setRenaming(false)
  }

  useEffect(() => {
    if (!at) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      /* Back a step first: the name being typed, then the template's rows. */
      if (renaming) {
        named.current = true
        return setRenaming(false)
      }
      if (acting) return setActing(null)
      setAt(null)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [at, acting, renaming])

  /* The one chosen may have been renamed or deleted here. */
  const chosen = value ? (templates.find((t) => t.id === value.id) ?? value) : null
  const row = 'flex w-full items-center gap-3 px-3 text-left text-base'

  const rename = () => {
    if (named.current) return
    named.current = true
    const title = name.trim()
    if (acting && title && title !== acting.title) void renameTemplate(acting, title)
    setRenaming(false)
    setActing(null)
  }

  return (
    <>
      <button
        ref={face}
        type="button"
        data-testid="new-template-pick"
        data-template={chosen?.id ?? ''}
        aria-label={W.startFrom}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        data-control
        onPointerEnter={() => projectId && void readTemplates(projectId)}
        onClick={() => {
          if (at) return close()
          const box = face.current?.getBoundingClientRect()
          if (box) setAt({ x: box.left, y: box.bottom })
        }}
        className="flex h-7 max-w-[280px] min-w-px shrink items-center gap-2 rounded-lg px-2 text-ink-2 hover:bg-track"
        style={{ letterSpacing: 'var(--track-body)' }}
      >
        <span className="truncate">{chosen?.title ?? MAKE.newTask}</span>
        <Icon name="updown" size={12} className="text-ink-3" style={{ flexShrink: 0 }} />
      </button>
      {at && <Over onClose={close} />}
      {at && (
        <div
          data-over
          data-template-menu
          role="menu"
          className="fixed z-40"
          style={{ left: inWindow(at.x, 280), top: at.y + 8, width: 280 }}
        >
          <Glass radius={16} className="overflow-hidden py-1">
            {acting ? (
              /* One template's own rows: its name, Rename and Delete. */
              <div data-menu data-template-actions className="py-1">
                {renaming ? (
                  <input
                    {...notALogin}
                    autoFocus
                    data-testid="template-name"
                    aria-label={W.templateName}
                    placeholder={W.templateName}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onFocus={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        rename()
                      }
                    }}
                    onBlur={rename}
                    className="w-full bg-transparent px-3 text-base font-medium outline-none text-ink"
                    style={{ height: 'var(--row-h)' }}
                  />
                ) : (
                  <button
                    type="button"
                    data-row
                    onClick={() => setActing(null)}
                    className={`${row} font-medium text-ink`}
                    style={{ height: 'var(--row-h)' }}
                  >
                    <Icon name="chevL" size={14} className="text-ink-3" style={{ flexShrink: 0 }} />
                    <span className="min-w-px flex-1 truncate">{acting.title}</span>
                  </button>
                )}
                <Hairline inset={0} />
                {/* What the server says this person may do to it: their own,
                    or somebody else's with the right a task asks. */}
                {acting.can?.includes('rename') && (
                  <button
                    type="button"
                    role="menuitem"
                    data-row
                    data-testid="template-rename"
                    onClick={() => {
                      named.current = false
                      setName(acting.title)
                      setRenaming(true)
                    }}
                    className={`${row} text-ink`}
                    style={{ height: 'var(--row-h)' }}
                  >
                    <Icon name="compose" size={16} className="text-ink-2" />
                    {W.rename}
                  </button>
                )}
                {acting.can?.includes('delete') && (
                  <button
                    type="button"
                    role="menuitem"
                    data-row
                    data-testid="template-delete"
                    onClick={() => {
                      if (chosen?.id === acting.id) onPick(null)
                      void deleteTemplate(acting)
                      setActing(null)
                    }}
                    className={`${row} text-danger`}
                    style={{ height: 'var(--row-h)' }}
                  >
                    <Icon name="trash" size={16} />
                    {W.deleteTemplate}
                  </button>
                )}
              </div>
            ) : (
              <div className="relative max-h-[336px] overflow-y-auto py-1" data-fluid data-menu data-reads-down>
                <Fluid />
                <button
                  type="button"
                  role="menuitem"
                  data-row
                  data-testid="template-none"
                  onClick={() => {
                    close()
                    onPick(null)
                  }}
                  className={`${row} text-ink`}
                  style={{ height: 'var(--row-h)' }}
                >
                  <Icon name="plus" size={16} className="text-ink-2" />
                  <span className="min-w-px flex-1 truncate">{MAKE.newTask}</span>
                  {!chosen && <Icon name="check" size={14} className="text-ink-2" />}
                </button>
                <Hairline inset={0} />
                <div className="px-3 pt-2 pb-1 text-sm font-medium text-ink-3">{DOC_TEMPLATE.templates}</div>
                {templates.map((t) => (
                  <div key={t.id} data-template-row={t.id} className="group relative flex items-center">
                    <button
                      type="button"
                      role="menuitem"
                      data-row
                      data-testid="template-option"
                      onClick={() => {
                        close()
                        onPick(t)
                      }}
                      className={`${row} pr-12 text-ink`}
                      style={{ height: 'var(--row-h)' }}
                    >
                      <Icon name="copy" size={16} className="text-ink-2" />
                      <span className="min-w-px flex-1 truncate">{t.title}</span>
                      {chosen?.id === t.id && <Icon name="check" size={14} className="text-ink-2" />}
                    </button>
                    {(t.can?.length ?? 0) > 0 && (
                      <button
                        type="button"
                        data-testid="template-more"
                        aria-label={W.templateOptions(t.title)}
                        onClick={() => setActing(t)}
                        className="absolute right-2 flex size-8 items-center justify-center rounded-lg text-ink-3 hover:bg-track hover:text-ink"
                      >
                        <Icon name="ellipsis" size={16} />
                      </button>
                    )}
                  </div>
                ))}
                {templates.length === 0 && (
                  <div data-testid="no-templates" className="flex flex-col gap-1 px-3 pt-1 pb-2">
                    <span className="text-base text-ink-2">{W.noTemplates}</span>
                    <span className="text-sm text-ink-3">{W.noTemplatesHint}</span>
                  </div>
                )}
              </div>
            )}
          </Glass>
        </div>
      )}
    </>
  )
}
