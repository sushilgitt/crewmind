import { useEffect } from 'react'
import { api } from '../../data/api.js'
import { isKey } from '../../data/keys.js'
import { layOrder } from '../../data/tools.js'

/**
 * Saving a project's order of tools, and taking a move back.
 *
 * Laid on the screen at once (`layOrder`), then one `PATCH` with the five
 * in their new order; refused, the old order comes back. ⌘Z takes the last
 * move back with another `PATCH`, while it is still the last thing done
 * here: a press anywhere else first lets it go, so ⌘Z on the board after a
 * card was moved there is the board's.
 */
let last: { projectId: string; prev: string[]; onChanged: (() => unknown) | undefined } | null = null

export async function saveOrder(projectId: string, next: string[], prev: string[], onChanged?: () => unknown): Promise<void> {
  layOrder(projectId, next)
  last = { projectId, prev, onChanged }
  try {
    await api(`/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify({ tool_order: next }) })
    await onChanged?.()
  } catch {
    layOrder(projectId, prev)
    last = null
  }
}

/** ⌘Z for the last move of the tools, heard before the board's own. */
export function useOrderUndo(): void {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!last || !isKey(e, 'z') || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return
      const el = e.target as HTMLElement | null
      if (el?.isContentEditable || (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return
      if (document.querySelector('[role="dialog"]')) return
      e.preventDefault()
      e.stopImmediatePropagation()
      const { projectId, prev, onChanged } = last
      last = null
      layOrder(projectId, prev)
      void api(`/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify({ tool_order: prev }) })
        .then(() => onChanged?.())
        .catch(() => {})
    }
    const press = (e: PointerEvent) => {
      if (!(e.target as HTMLElement | null)?.closest('[data-lift-list]')) last = null
    }
    window.addEventListener('keydown', key, { capture: true })
    window.addEventListener('pointerdown', press, { capture: true })
    return () => {
      window.removeEventListener('keydown', key, { capture: true })
      window.removeEventListener('pointerdown', press, { capture: true })
    }
  }, [])
}
