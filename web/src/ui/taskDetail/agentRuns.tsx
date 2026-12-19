import { useEffect, useState } from 'react'
import { RUNS as R } from '../../words/runs.js'
import { api } from '../../data/api.js'
import { recall, remember } from '../../data/memory.js'
import { type Run, cursorOf } from '../../data/runs.js'
import { GroupLabel, Hairline, Panel } from '../kit.jsx'
import { RunLine } from './runs.jsx'

type Page = { runs: Run[]; next_cursor?: string | null }

/**
 * An agent's runs across the projects the reader can see — its page,
 * For whoever may read its work (`agent.work.read`);
 * nothing at all for anybody else, or for an agent that never had a run.
 * Drawn from what was read last, so the page opens with it.
 */
export function AgentRuns({ agentId, onOpen }: { agentId: string; onOpen: (projectId: string, taskId: string) => void }) {
  const key = `agent-runs:${agentId}`
  const [page, setPage] = useState<Page | null>(() => recall<Page>(key))
  useEffect(() => {
    let alive = true
    setPage(recall<Page>(key))
    void api<Page>(`/agents/${agentId}/runs?limit=10`)
      .then((r) => {
        if (alive) setPage(remember(key, r))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [agentId, key])
  if (!page || page.runs.length === 0) return null
  const now = Date.now()
  return (
    <div className="mt-5" data-agent-runs>
      <GroupLabel>{R.agentRuns}</GroupLabel>
      <div className="mt-2">
        <Panel>
          {page.runs.map((r, i) => (
            <div key={r.id} className="contents">
              {i > 0 && <Hairline inset={16} />}
              <RunLine
                run={r}
                now={now}
                where={r.handle ? R.onTask(r.handle) : null}
                onPress={() => {
                  if (r.object_type === 'task' && r.project_id) onOpen(r.project_id, r.object_id)
                }}
              />
            </div>
          ))}
          {page.next_cursor && (
            <>
              <Hairline inset={16} />
              <button
                type="button"
                data-row
                onClick={async () => {
                  const last = page.runs[page.runs.length - 1]
                  if (!last) return
                  const more = await api<Page>(`/agents/${agentId}/runs?limit=20&cursor=${encodeURIComponent(cursorOf(last))}`).catch(
                    () => null,
                  )
                  if (more) setPage({ runs: [...page.runs, ...more.runs], next_cursor: more.next_cursor ?? null })
                }}
                className="flex h-10 items-center px-4 text-left text-sm text-accent"
              >
                {R.showMore}
              </button>
            </>
          )}
        </Panel>
      </div>
    </div>
  )
}
