import { useEffect, useState } from 'react'
import { api } from '../../data/api.js'
import { TASK_DETAIL as W } from '../../words/taskDetail.js'
import { Button, Dialog } from '../kit.jsx'
import { Icon } from '../glyphs.jsx'
import { put } from '../code.jsx'

/**
 * The task as a prompt, in a window to read it in and copy it from.
 *
 * It was put on the clipboard straight from the menu, unseen: somebody
 * handing a task to an agent could not tell what the agent would be told
 * until they pasted it somewhere, and could not take a part of it.
 */

type Read = { at: number; text: Promise<string>; done?: string; failed?: boolean }

/* One read a task, shared by the press that reads ahead and the window
   that shows it. Fresh for a few seconds only: the window shows what the
   agent would be given now, and a comment written a minute ago is in it. */
const reads = new Map<string, Read>()
const FRESH = 10_000

export function readPrompt(taskId: string): Read {
  const had = reads.get(taskId)
  if (had && !had.failed && Date.now() - had.at < FRESH) return had
  const read: Read = { at: Date.now(), text: Promise.resolve('') }
  read.text = api<{ text: string }>(`/tasks/${taskId}/prompt`).then(
    (r) => {
      read.done = r.text
      return r.text
    },
    (e: unknown) => {
      read.failed = true
      throw e
    },
  )
  read.text.catch(() => {})
  reads.set(taskId, read)
  return read
}

/**
 * Opened once its words are there, or after 400 ms without them — the
 * window opens whole when it can, and at its full height when it cannot,
 * so the words arriving fill it rather than grow it.
 */
export async function promptReady(taskId: string): Promise<void> {
  const read = readPrompt(taskId)
  await Promise.race([read.text.catch(() => {}), new Promise((r) => setTimeout(r, 400))])
}

export function PromptDialog({ taskId, handle, onClose }: { taskId: string; handle: string; onClose: () => void }) {
  const [read] = useState(() => readPrompt(taskId))
  const [text, setText] = useState<string | null>(read.done ?? null)
  const [failed, setFailed] = useState(Boolean(read.failed))
  const [copied, setCopied] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    read.text.then(
      (t) => live && setText(t),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [read])
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const copy = () => {
    if (text === null) return
    setSaid(null)
    void put(text).then((ok) => (ok ? setCopied(true) : setSaid(W.couldNotCopy)))
  }

  return (
    <Dialog
      title={W.promptTitle(handle)}
      testId="prompt-dialog"
      size="large"
      onClose={onClose}
      footer={
        <div className="flex flex-1 items-center justify-end gap-2">
          {/* In the footer, whose height is fixed, so a refusal does not
              move the words above it. */}
          <p role="alert" className="mr-auto min-w-0 truncate text-sm text-danger">
            {said}
          </p>
          {/* Focused when it opens: ⌘⌥P and Return is still one movement
              from the task to the clipboard. Never disabled, or the focus
              would have nowhere to land while the words are on their way;
              a press before they are there does nothing. */}
          <Button tone="primary" data-testid="prompt-copy" autoFocus aria-disabled={text === null} onClick={copy}>
            {/* Both words in one cell, the one not said hidden, so the
                button is as wide copied as not and does not move under
                the pointer. */}
            <span className="grid">
              <span className="col-start-1 row-start-1 text-center" style={{ visibility: copied ? 'hidden' : 'visible' }}>
                {W.promptCopy}
              </span>
              <span
                aria-hidden={!copied}
                className="col-start-1 row-start-1 inline-flex items-center justify-center gap-1"
                style={{ visibility: copied ? 'visible' : 'hidden' }}
              >
                <Icon name="check" size={16} />
                {W.promptCopied}
              </span>
            </span>
          </Button>
        </div>
      }
    >
      {/* Exactly what the agent is given, Markdown as it stands, so a part
          of it can be selected and copied as well as the whole. Flat and
          sunken, as a code block is: the words are content, and glass is
          not for content. The box keeps the
          window's height whatever it holds, and scrolls inside it. */}
      <div className="flex min-h-0 flex-1 flex-col px-4 pt-2 pb-4">
        {failed && text === null ? (
          <p className="text-base leading-5 text-ink-2">{W.promptFailed}</p>
        ) : (
          <pre
            data-testid="prompt-text"
            tabIndex={-1}
            className="min-h-0 flex-1 overflow-y-auto rounded-[var(--r-row)] bg-sunken px-4 py-3 text-sm leading-5 break-words whitespace-pre-wrap select-text text-ink"
            style={{ fontFamily: 'var(--font-mono)', scrollbarGutter: 'stable' }}
          >
            {text}
          </pre>
        )}
      </div>
    </Dialog>
  )
}
