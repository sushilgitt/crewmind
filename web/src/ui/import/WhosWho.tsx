import { useEffect, useState } from 'react'
import { ahead, known } from '../../data/ahead.js'
import type { Person } from '../../data/importPlan.js'
import { IMPORT_FROM as W } from '../../words/importFrom.js'
import { Hairline, Select } from '../kit.jsx'

/**
 * Who's who.
 *
 * The source's people, each with how many tasks are theirs, and beside
 * each who they are here: somebody who has joined this workspace, or
 * *Nobody — keep the name*. Never an agent (an import wakes no agent), and
 * nobody is added to the workspace. Nobody is matched by name: a name in
 * another product is whatever its person typed. One the source gives an
 * email for, and whose email is somebody's here, comes chosen — the
 * caller says so in `value`.
 */
type Member = { actor_id: string; name: string; agent?: boolean; joined_at?: string | null }

const offered = (people: Member[] | undefined) => (people ?? []).filter((p) => !p.agent && p.joined_at)

export function WhosWho({
  people,
  value,
  onChange,
}: {
  people: Person[]
  value: Record<string, string>
  onChange: (next: Record<string, string>) => void
}) {
  const [members, setMembers] = useState<Member[]>(() => offered(known<{ people: Member[] }>('/people')?.people))
  useEffect(() => {
    void ahead<{ people: Member[] }>('/people')
      .then((r) => setMembers(offered(r.people)))
      .catch(() => {})
  }, [])
  if (!people.length) return null
  const options = [{ id: '', label: W.nobody }, ...members.map((m) => ({ id: m.actor_id, label: m.name }))]
  return (
    <div data-testid="whos-who" className="flex flex-col">
      <Hairline inset={16} />
      <div className="flex flex-col gap-1 px-4 py-3">
        <span className="text-base text-ink">{W.whosWho}</span>
        <span className="text-sm text-ink-3">{W.whosWhoHint}</span>
      </div>
      {people.map((p) => (
        <div key={p.key} data-testid={`whos-who-${p.key}`} className="flex min-h-[44px] items-center gap-3 px-4">
          <span className="min-w-px flex-1 truncate text-base text-ink">{p.name}</span>
          <span className="text-sm tabular-nums text-ink-3">{W.tasks(p.tasks)}</span>
          <Select<string>
            label={W.whoIs(p.name)}
            testId={`whos-who-pick-${p.key}`}
            value={value[p.key] ?? ''}
            options={options}
            onPick={(id) => {
              const next = { ...value }
              if (id) next[p.key] = id
              else delete next[p.key]
              onChange(next)
            }}
          />
        </div>
      ))}
    </div>
  )
}
