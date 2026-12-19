import type { TaskTemplate } from '@tracker/shared-schema'
import { useEffect, useState } from 'react'
import { api } from './api.js'
import { recall, remember } from './memory.js'

/**
 * A project's task templates.
 *
 * Kept by project (`data/memory.ts`), so the new-task window's menu is drawn
 * with them the first time it opens, and read again in place whenever the
 * window opens for a project. Saving one from a task's menu puts it in what
 * is kept, so the next window has it without asking.
 */

export type { TaskTemplate }

const key = (projectId: string) => `task-templates:${projectId}`

/** Who is drawing a project's templates, told when they change here. */
const watchers = new Map<string, Set<(t: TaskTemplate[]) => void>>()

function keep(projectId: string, templates: TaskTemplate[]): TaskTemplate[] {
  remember(key(projectId), templates)
  for (const tell of watchers.get(projectId) ?? []) tell(templates)
  return templates
}

/** Read ahead — on the window opening, or on a pointer over the menu. */
export function readTemplates(projectId: string): Promise<TaskTemplate[]> {
  return api<{ templates: TaskTemplate[] }>(`/projects/${projectId}/task-templates`)
    .then((r) => keep(projectId, r.templates))
    .catch(() => recall<TaskTemplate[]>(key(projectId)) ?? [])
}

/** A project's templates: what was kept first, the server's answer in place. */
export function useTemplates(projectId: string): TaskTemplate[] {
  const [templates, setTemplates] = useState<TaskTemplate[]>(() => (projectId ? (recall<TaskTemplate[]>(key(projectId)) ?? []) : []))
  useEffect(() => {
    setTemplates(projectId ? (recall<TaskTemplate[]>(key(projectId)) ?? []) : [])
    if (!projectId) return
    let live = true
    const tell = (t: TaskTemplate[]) => live && setTemplates(t)
    const set = watchers.get(projectId) ?? new Set()
    set.add(tell)
    watchers.set(projectId, set)
    void readTemplates(projectId)
    return () => {
      live = false
      set.delete(tell)
    }
  }, [projectId])
  return templates
}

/** Save as template, from a task's menu: the copy, newest first in the menu. */
export async function saveAsTemplate(taskId: string): Promise<TaskTemplate> {
  const saved = await api<TaskTemplate>(`/tasks/${taskId}/template`, { method: 'POST', body: '{}' })
  const had = recall<TaskTemplate[]>(key(saved.project_id)) ?? []
  keep(saved.project_id, [saved, ...had.filter((t) => t.id !== saved.id)])
  return saved
}

/** Renamed in the menu: in place at once, the server's answer after. */
export async function renameTemplate(t: TaskTemplate, title: string): Promise<void> {
  const had = recall<TaskTemplate[]>(key(t.project_id)) ?? []
  keep(
    t.project_id,
    had.map((x) => (x.id === t.id ? { ...x, title } : x)),
  )
  try {
    const saved = await api<TaskTemplate>(`/task-templates/${t.id}`, { method: 'PATCH', body: JSON.stringify({ title }) })
    const now = recall<TaskTemplate[]>(key(t.project_id)) ?? []
    keep(
      t.project_id,
      now.map((x) => (x.id === t.id ? saved : x)),
    )
  } catch {
    keep(t.project_id, had)
  }
}

/** Deleted from the menu, through the delete every task has: gone at once,
    and back if the server refused. */
export async function deleteTemplate(t: TaskTemplate): Promise<void> {
  const had = recall<TaskTemplate[]>(key(t.project_id)) ?? []
  keep(
    t.project_id,
    had.filter((x) => x.id !== t.id),
  )
  try {
    await api(`/tasks/${t.id}`, { method: 'DELETE' })
  } catch {
    keep(t.project_id, had)
  }
}
