import { useEffect, useState } from 'react'
import type { Asked } from '../../data/newTaskLink.js'
import type { Route } from '../../data/route.js'
import type { Project } from './model.js'

/** A link's words for the new-task window, and the project it may name. */
export type AskedTask = { asked: Asked; projectId: string | null }

/**
 * A new task from a link.
 *
 * The address that asks (`/:ws/:project/tasks/new?…`, `/new?…`) is read
 * once the projects are known, the window opened with its words in it, and
 * the address settled with `replace` on the screen under the window: the
 * project's tasks, or My Tasks. Back then leaves, rather than opening the
 * window again, and a reload opens nothing.
 *
 * Nothing is made here. The window is filled and the person presses
 * Create, or does not. The project the link names is kept only when this person may
 * make tasks in it — the server's own answer on the row, `can` — and the
 * window opens without it otherwise.
 */
export function useAskedTask({
  route,
  replace,
  projects,
  loaded,
  setMaking,
}: {
  route: Route
  replace: (r: Route) => void
  projects: Project[]
  /** Whether the projects have been read: a cold link waits for them. */
  loaded: boolean
  /** Opens the new-task window. */
  setMaking: (open: boolean) => void
}): { asked: AskedTask | null; done: () => void } {
  const [asked, setAsked] = useState<AskedTask | null>(null)
  useEffect(() => {
    if ((route.view !== 'my' && route.view !== 'projects') || !route.making || !loaded) return
    const making = route.making
    const id = route.view === 'projects' ? route.projectId : undefined
    const project = id ? projects.find((p) => p.id === id) : undefined
    const may = Boolean(project?.can?.includes('task.create'))
    setAsked({ asked: making, projectId: may && project ? project.id : null })
    setMaking(true)
    /* Under it, the project's tasks when this person can see the project,
       and My Tasks when they cannot — a link must not say a project they
       are not on exists. */
    replace(project ? { view: 'projects', projectId: project.id, tool: 'tasks' } : { view: 'my' })
  }, [route, projects, loaded, replace, setMaking])
  return { asked, done: () => setAsked(null) }
}
